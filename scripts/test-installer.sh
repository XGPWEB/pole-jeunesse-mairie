#!/usr/bin/env bash
# Banc d'essai LOCAL de l'installation par le zip remis à la DSI.
#
# Prend un VRAI paquet (livraisons/pole-jeunesse-<version>.zip, fabriqué par
# scripts/preparer-livraison.sh), le décompresse et lance son installer.sh avec
# la VRAIE application et une VRAIE base PostgreSQL jetable
# (pole_jeunesse_test_installer), dans un répertoire temporaire :
#   - un faux PM2 (celui de scripts/test-deploy-release.sh) démarre le vrai
#     server.js de Next ; /api/health doit annoncer version, commit et release ;
#   - les deux scripts qui écrivent dans /opt/scripts, crontab et Nginx
#     (configurer-serveur.sh, configurer-nginx.sh) sont remplacés par des
#     témoins : ils sont identiques aux blocs de deploy.sh en service.
#
# Établit : simulation sans effet ; refus d'un paquet modifié ; sauvegarde
# avant modification ; migrations appliquées sans perte des saisies ; arrêt
# sur migration en erreur sans toucher à la version en service ; installation
# vérifiée ; retour arrière.  N'établit PAS : vrai PM2, systemd, Nginx, Linux.
#
# Usage : bash scripts/test-installer.sh [chemin du zip]   (PJ_TEST_PORT pour le port)
set -uo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RACINE_DEPOT="$(cd "${DIR}/.." && pwd)"
ZIP="${1:-$(ls -1t "${RACINE_DEPOT}"/livraisons/pole-jeunesse-*.zip 2>/dev/null | head -n 1)}"
[ -n "${ZIP}" ] && [ -f "${ZIP}" ] || { echo "❌ Aucun paquet : lancer d'abord bash scripts/preparer-livraison.sh" >&2; exit 1; }
PORT="${PJ_TEST_PORT:-3198}"
HOTE="${PGHOST:-localhost}"; PGPORT_="${PGPORT:-5432}"; UTILISATEUR="${PGUSER:-${USER}}"
case "${HOTE}" in localhost|127.0.0.1|::1) ;; *) echo "❌ REFUS : PGHOST non local." >&2; exit 1 ;; esac
if [ -n "${PGPASSWORD:-}" ]; then IDENT="${UTILISATEUR}:${PGPASSWORD}"; else IDENT="${UTILISATEUR}"; fi
BASE="pole_jeunesse_test_installer"
URL="postgresql://${IDENT}@${HOTE}:${PGPORT_}/${BASE}"
pg_isready -q -h "${HOTE}" -p "${PGPORT_}" || { echo "❌ Aucun PostgreSQL local joignable." >&2; exit 1; }
if curl -s -o /dev/null -m 2 "http://127.0.0.1:${PORT}/"; then echo "❌ Port ${PORT} occupé (PJ_TEST_PORT)." >&2; exit 1; fi

T="$(mktemp -d)"; T="$(cd "${T}" && pwd -P)"
PM2_DIR="${T}/pm2"; FAUX="${T}/bin"; mkdir -p "${PM2_DIR}" "${FAUX}" "${T}/opt"
arreter() { [ -f "${PM2_DIR}/pid" ] && kill "$(cat "${PM2_DIR}/pid")" 2>/dev/null; true; }
nettoyer() { arreter; dropdb --if-exists "${BASE}" >/dev/null 2>&1; rm -rf "${T}"; }
trap nettoyer EXIT

PASS=0; FAIL=0
ok() { PASS=$((PASS + 1)); echo "  ✅ $1"; }
ko() { FAIL=$((FAIL + 1)); echo "  ❌ $1"; }
sql() { psql "${URL}" -X -Atq -c "$1" 2>/dev/null; }
sante() { curl -s -m 3 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null | python3 -c "import json,sys
try: print(json.load(sys.stdin).get('$1',''))
except Exception: print('')"; }

# ── Faux PM2 (repris de test-deploy-release.sh) et outils de remplacement ────
sed -n "/^cat > \"\${T}\/faux-pm2.js\" << 'JS'$/,/^JS$/p" "${DIR}/test-deploy-release.sh" | sed '1d;$d' > "${T}/faux-pm2.js"
[ -s "${T}/faux-pm2.js" ] || { echo "❌ faux PM2 introuvable dans test-deploy-release.sh" >&2; exit 1; }
export FAUX_PM2_DIR="${PM2_DIR}"
printf '#!/usr/bin/env bash\nexec node %s "$@"\n' "${T}/faux-pm2.js" > "${FAUX}/pm2"
printf '#!/usr/bin/env bash\nexit 0\n' > "${FAUX}/nginx"
printf '#!/usr/bin/env bash\n[ "${1:-}" = "-u" ] && { echo 0; exit 0; }\nexec /usr/bin/id "$@"\n' > "${FAUX}/id"
if ! command -v sha256sum >/dev/null 2>&1; then printf '#!/usr/bin/env bash\nexec shasum -a 256 "$@"\n' > "${FAUX}/sha256sum"; fi
chmod +x "${FAUX}"/*
export PATH="${FAUX}:${PATH}"

# ── Base jetable : schéma complet + des « saisies » d'agents ─────────────────
dropdb --if-exists "${BASE}" >/dev/null 2>&1; createdb "${BASE}" || exit 1
psql -X -q -v ON_ERROR_STOP=1 -d "${BASE}" -f "${RACINE_DEPOT}/apps/admin/scripts/init-db.sql" >/dev/null 2>"${T}/init.err" \
  || { cat "${T}/init.err" >&2; exit 1; }
sql "CREATE TABLE saisies_agents (id serial PRIMARY KEY, texte text NOT NULL); INSERT INTO saisies_agents (texte) SELECT 'saisie ' || g FROM generate_series(1, 250) g" >/dev/null
JWT="$(openssl rand -base64 48 | tr -d '\n')"
printf 'DATABASE_URL=%s\nJWT_SECRET=%s\nAPP_BASE_URL=https://polejeunesse.exemple.test\n' "${URL}" "${JWT}" > "${T}/secrets.env"
: > "${T}/smtp.env"

# ── Paquet décompressé, deux scripts système remplacés par des témoins ───────
python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "${ZIP}" "${T}/paquet"
P="$(ls -d "${T}"/paquet/pole-jeunesse-* | head -n 1)"
VERSION="$(sed -n 's/^version=//p' "${P}/VERSION")"; COMMIT="$(sed -n 's/^commit=//p' "${P}/VERSION")"
resigner() { ( cd "${P}" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##' | while IFS= read -r f; do sha256sum "${f}"; done > SHA256SUMS ); }
for s in configurer-serveur configurer-nginx; do
  printf '#!/usr/bin/env bash\necho "  (témoin) %s.sh appelé"\necho %s >> "%s/temoins"\n' "${s}" "${s}" "${T}" > "${P}/serveur/${s}.sh"
done
resigner

export PJ_RACINE="${T}/opt" PJ_PORT="${PORT}" PJ_PM2="node ${T}/faux-pm2.js" PJ_SECRETS="${T}/secrets.env" \
       PJ_SMTP="${T}/smtp.env" PJ_DELAI_SANTE=60 PJ_JOURNAL_LIVRAISONS="${T}/livraisons.log" PJ_BACKUP_DIR="${T}/sauvegardes"
installer() { CODE=0; bash "${P}/installer.sh" "$@" > "${T}/sortie" 2>&1 || CODE=$?; }
attendre() { if [ "${CODE}" -eq "$1" ]; then ok "$2"; else ko "$2 (code ${CODE}, attendu $1)"; tail -n 25 "${T}/sortie" | sed 's/^/      /'; fi; }

echo "Paquet ${VERSION} (commit ${COMMIT})"
echo "1. Simulation"
installer --simulation; attendre 0 "simulation réussie"
[ ! -d "${T}/opt/pj-releases" ] && ok "simulation : rien d'installé" || ko "simulation : une version a été installée"
[ ! -d "${T}/sauvegardes" ] && ok "simulation : aucune sauvegarde ni écriture" || ko "simulation : sauvegarde faite"

echo "2. Paquet modifié"
cp "${P}/serveur/deploy-release.sh" "${T}/deploy-release.sauve"
echo "# ajout" >> "${P}/serveur/deploy-release.sh"
installer; attendre 1 "paquet modifié : refusé"
grep -q "SHA256SUMS ne correspond pas" "${T}/sortie" && ok "message d'intégrité explicite" || ko "message d'intégrité"
cp "${T}/deploy-release.sauve" "${P}/serveur/deploy-release.sh"

echo "3. Installation"
installer; attendre 0 "installation réussie"
[ "$(sante version)" = "${VERSION}" ] && ok "/api/health annonce ${VERSION}" || ko "/api/health : version $(sante version)"
[ "$(sante db)" = "ok" ] && ok "l'application installée joint la base" || ko "base : $(sante db)"
ls "${T}/sauvegardes"/avant-livraison-"${VERSION}"-*.dump >/dev/null 2>&1 && ok "sauvegarde faite avant l'installation" || ko "pas de sauvegarde"
[ "$(sql 'SELECT count(*) FROM saisies_agents')" = "250" ] && ok "saisies des agents intactes (250)" || ko "saisies modifiées"
[ -n "$(sql "SELECT to_regclass('public.pj_migrations')")" ] && ok "suivi des migrations en place" || ko "pj_migrations absente"
[ "$(grep -c . "${T}/temoins" 2>/dev/null)" = "2" ] && ok "configuration serveur et Nginx appelées" || ko "témoins : $(cat "${T}/temoins" 2>/dev/null | tr '\n' ' ')"
grep -q "installé et vérifié" "${T}/sortie" && ok "message final de réussite" || ko "message final"
[ -s "${T}/livraisons.log" ] && ok "journal des livraisons écrit" || ko "journal absent"
grep -qF "${JWT}" "${T}/livraisons.log" "${T}/sortie" && ko "le secret JWT apparaît dans le journal" || ok "aucun secret dans le journal"
RELEASE1="$(sante release)"

echo "4. Nouvelle livraison avec une migration"
cat > "${P}/migrations/2026-12-01-commentaire-saisie.sql" <<'EOF'
ALTER TABLE saisies_agents ADD COLUMN IF NOT EXISTS commentaire text NOT NULL DEFAULT '';
EOF
resigner
sleep 1
installer; attendre 0 "réinstallation avec migration réussie"
[ "$(sql "SELECT count(*) FROM pj_migrations WHERE nom = '2026-12-01-commentaire-saisie.sql'")" = "1" ] && ok "migration appliquée et enregistrée" || ko "migration non enregistrée"
[ "$(sql "SELECT count(*) FROM saisies_agents WHERE commentaire = ''")" = "250" ] && ok "les 250 saisies conservées, colonne ajoutée" || ko "saisies après migration"
[ "$(ls -1 "${T}/sauvegardes"/avant-livraison-*.dump | wc -l | tr -d ' ')" = "2" ] && ok "une sauvegarde par livraison" || ko "nombre de sauvegardes"
RELEASE2="$(sante release)"
[ -n "${RELEASE2}" ] && [ "${RELEASE2}" != "${RELEASE1}" ] && ok "nouvelle release en service" || ko "release inchangée"

echo "5. Migration en erreur"
cat > "${P}/migrations/2026-12-02-casse.sql" <<'EOF'
ALTER TABLE table_absente ADD COLUMN x int;
EOF
resigner
installer; attendre 1 "migration en erreur : installation arrêtée"
[ "$(sante release)" = "${RELEASE2}" ] && ok "la version en service n'a pas changé" || ko "version en service modifiée"
[ "$(sql 'SELECT count(*) FROM saisies_agents')" = "250" ] && ok "saisies intactes après l'échec" || ko "saisies après échec"
rm -f "${P}/migrations/2026-12-02-casse.sql"; resigner

echo "6. Retour arrière"
installer --retour-arriere; attendre 0 "retour arrière réussi"
[ "$(sante release)" = "${RELEASE1}" ] && ok "la version précédente répond de nouveau" || ko "release après retour : $(sante release)"
[ "$(sql "SELECT count(*) FROM saisies_agents WHERE commentaire = ''")" = "250" ] && ok "la version précédente fonctionne avec la base migrée" || ko "base après retour"

echo ""
echo "installer : ${PASS} réussi(s), ${FAIL} échec(s)"
[ "${FAIL}" -eq 0 ]
