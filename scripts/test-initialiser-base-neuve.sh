#!/usr/bin/env bash
# Tests locaux de la première installation sur base vide :
#   scripts/preparer-premier-admin.sh   (Mac : fichier du compte, hash seulement)
#   scripts/serveur/initialiser-base-neuve.sh (serveur : schéma + premier compte)
# sur une base PostgreSQL JETABLE (pole_jeunesse_test_init), créée puis détruite
# ici. Le script serveur est lancé depuis une copie de la disposition du zip
# (serveur/ et serveur/schema/). Aucun accès distant.
# Usage : bash scripts/test-initialiser-base-neuve.sh. Compatible Bash 3.2.
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RACINE="$(cd "${DIR}/.." && pwd)"
TMP="$(mktemp -d)"
HOTE="${PGHOST:-localhost}"
PORT="${PGPORT:-5432}"
UTILISATEUR="${PGUSER:-${USER}}"
case "${HOTE}" in
  localhost|127.0.0.1|::1) ;;
  *) echo "❌ REFUS : PGHOST='${HOTE}' n'est pas local." >&2; exit 1 ;;
esac
if [ -n "${PGPASSWORD:-}" ]; then IDENT="${UTILISATEUR}:${PGPASSWORD}"; else IDENT="${UTILISATEUR}"; fi
BASE="pole_jeunesse_test_init"
URL="postgresql://${IDENT}@${HOTE}:${PORT}/${BASE}"
nettoyer() { dropdb --if-exists "${BASE}" >/dev/null 2>&1; rm -rf "${TMP}"; }
trap nettoyer EXIT
pg_isready -q -h "${HOTE}" -p "${PORT}" || { echo "❌ Aucun PostgreSQL local joignable." >&2; exit 1; }

PASS=0; FAIL=0
ok()  { PASS=$((PASS + 1)); echo "  ✅ $1"; }
ko()  { FAIL=$((FAIL + 1)); echo "  ❌ $1"; }
sql() { psql "${URL}" -X -Atq -c "$1" 2>/dev/null; }
verifier() { if [ "$2" = "$3" ]; then ok "$1"; else ko "$1 (obtenu « $2 », attendu « $3 »)"; fi; }

# Disposition du zip : serveur/initialiser-base-neuve.sh et serveur/schema/.
mkdir -p "${TMP}/paquet/serveur/schema"
cp "${DIR}/serveur/initialiser-base-neuve.sh" "${TMP}/paquet/serveur/"
cp "${RACINE}/apps/admin/scripts/init-db.sql" "${RACINE}"/apps/admin/scripts/migration-*-2026-10.sql "${TMP}/paquet/serveur/schema/"
SCRIPT="${TMP}/paquet/serveur/initialiser-base-neuve.sh"
printf 'DATABASE_URL=%s\n' "${URL}" > "${TMP}/secrets.env"
lancer() { SORTIE="$(bash "${SCRIPT}" "$@" "${TMP}/secrets.env" 2>&1)"; CODE=$?; }

echo "1. Fichier du compte préparé sur le Mac"
MDP='Mot-de-passe-de-test-2026'
mkdir -p "${TMP}/livraisons"
# Réponses : identifiant, prénom, nom, e-mail, mot de passe (×2 : un essai trop court, puis le bon).
printf 'test.admin\nJérôme\nD'"'"'Artagnan-Gérin\njerome@example.org\ncourt\ncourt\n%s\n%s\n' "${MDP}" "${MDP}" \
  | PJ_SORTIE_PREMIER_ADMIN="${TMP}/livraisons" bash "${DIR}/preparer-premier-admin.sh" > "${TMP}/preparer.log" 2>&1
COMPTE="${TMP}/livraisons/premier-admin-test.admin.txt"
if [ -f "${COMPTE}" ]; then ok "fichier écrit"; else ko "fichier absent : $(cat "${TMP}/preparer.log")"; fi
if grep -q "${MDP}" "${COMPTE}" "${TMP}/preparer.log" 2>/dev/null; then ko "le mot de passe apparaît en clair"; else ok "aucun mot de passe en clair"; fi
grep -q '^hash=\$2[aby]\$10\$' "${COMPTE}" && ok "hash bcrypt présent" || ko "hash bcrypt absent"
DROITS="$(ls -l "${COMPTE}" | cut -c1-10)"
verifier "fichier lisible du seul propriétaire" "${DROITS}" "-rw-------"

dropdb --if-exists "${BASE}" >/dev/null 2>&1
createdb "${BASE}" || { echo "❌ création de ${BASE}" >&2; exit 1; }

echo "2. Refus avant toute écriture"
grep -v '^hash=' "${COMPTE}" > "${TMP}/sans-hash.txt"
lancer "${TMP}/sans-hash.txt"
verifier "fichier sans hash : refus" "${CODE}" "1"
lancer "${TMP}/absent.txt"
verifier "fichier absent : refus" "${CODE}" "1"
verifier "base toujours vide" "$(sql "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")" "0"

echo "3. Simulation"
lancer "${COMPTE}" --simulation
verifier "simulation réussie" "${CODE}" "0"
verifier "simulation : rien d'écrit" "$(sql "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")" "0"

echo "4. Initialisation"
lancer "${COMPTE}"
verifier "initialisation réussie" "${CODE}" "0"
[ "${CODE}" -eq 0 ] || echo "${SORTIE}" | sed 's/^/      /'
case "${SORTIE}" in *"\$2"*|*postgresql://*) ko "la sortie montre le hash ou l'adresse de la base" ;; *) ok "ni hash ni adresse de la base dans la sortie" ;; esac
verifier "compte admin actif, gère les droits, accès complet" \
  "$(sql "SELECT username || '|' || prenom || '|' || nom || '|' || email || '|' || role || '|' || gere_droits || '|' || (rubriques IS NULL) || '|' || session_version FROM animateurs")" \
  "test.admin|Jérôme|D'Artagnan-Gérin|jerome@example.org|admin|true|true|0"
verifier "structure et espaces" "$(sql "SELECT (SELECT string_agg(id, ',') FROM tenants) || '|' || (SELECT string_agg(id, ',' ORDER BY id) FROM espaces)")" "nogent|clas,collegiens,lyceens,pij"
HASH_BASE="$(sql "SELECT password_hash FROM animateurs")"
if (cd "${RACINE}" && P="${MDP}" H="${HASH_BASE}" node -e "process.exit(require('bcryptjs').compareSync(process.env.P, process.env.H) ? 0 : 1)"); then
  ok "le mot de passe saisi sur le Mac ouvre le compte"
else
  ko "le mot de passe ne correspond pas au hash enregistré"
fi

echo "5. La base convient à l'installation"
if bash "${DIR}/check-deploy-schema.sh" "${TMP}/secrets.env" >/dev/null 2>&1; then ok "schéma accepté par le contrôle du déploiement"; else ko "schéma refusé par check-deploy-schema.sh"; fi
if bash "${DIR}/serveur/appliquer-migrations.sh" "${RACINE}/apps/admin/migrations" "${TMP}/secrets.env" >/dev/null 2>&1; then ok "migrations de la version appliquées ensuite"; else ko "migrations en erreur après initialisation"; fi

echo "6. Jamais deux fois"
AVANT="$(sql "SELECT count(*) FROM animateurs")"
lancer "${COMPTE}"
verifier "base non vide : refus" "${CODE}" "1"
case "${SORTIE}" in *"installer.sh"*) ok "le refus renvoie vers installer.sh" ;; *) ko "message de refus : ${SORTIE}" ;; esac
verifier "aucun compte ajouté" "$(sql "SELECT count(*) FROM animateurs")" "${AVANT}"

echo ""
echo "initialiser-base-neuve : ${PASS} réussi(s), ${FAIL} échec(s)"
[ "${FAIL}" -eq 0 ]
