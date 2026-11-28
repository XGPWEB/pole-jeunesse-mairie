#!/usr/bin/env bash
# Tests locaux de scripts/serveur/appliquer-migrations.sh sur une base PostgreSQL
# JETABLE (pole_jeunesse_test_migrations), créée puis détruite ici.
# Aucun accès distant. Usage : bash scripts/test-appliquer-migrations.sh
# Connexion : variables PG* habituelles ; par défaut l'utilisateur courant sur
# localhost:5432. Compatible Bash 3.2.
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${DIR}/serveur/appliquer-migrations.sh"
TMP="$(mktemp -d)"
HOTE="${PGHOST:-localhost}"
PORT="${PGPORT:-5432}"
UTILISATEUR="${PGUSER:-${USER}}"
case "${HOTE}" in
  localhost|127.0.0.1|::1) ;;
  *) echo "❌ REFUS : PGHOST='${HOTE}' n'est pas local." >&2; exit 1 ;;
esac
if [ -n "${PGPASSWORD:-}" ]; then IDENT="${UTILISATEUR}:${PGPASSWORD}"; else IDENT="${UTILISATEUR}"; fi
BASE="pole_jeunesse_test_migrations"
URL="postgresql://${IDENT}@${HOTE}:${PORT}/${BASE}"
nettoyer() { dropdb --if-exists "${BASE}" >/dev/null 2>&1; rm -rf "${TMP}"; }
trap nettoyer EXIT
pg_isready -q -h "${HOTE}" -p "${PORT}" || { echo "❌ Aucun PostgreSQL local joignable." >&2; exit 1; }

PASS=0; FAIL=0
ok()  { PASS=$((PASS + 1)); echo "  ✅ $1"; }
ko()  { FAIL=$((FAIL + 1)); echo "  ❌ $1"; }
sql() { psql "${URL}" -X -Atq -c "$1" 2>/dev/null; }
lancer() { # lancer <dossier> [options…] → code dans CODE, sortie dans SORTIE
  SORTIE="$(bash "${SCRIPT}" "$1" "${TMP}/secrets.env" "${@:2}" 2>&1)"; CODE=$?
}
attendre() { # attendre <code attendu> <libellé>
  if [ "${CODE}" -eq "$1" ]; then ok "$2"; else ko "$2 (code ${CODE}, attendu $1) : ${SORTIE}"; fi
}

dropdb --if-exists "${BASE}" >/dev/null 2>&1
createdb "${BASE}" || { echo "❌ création de ${BASE}" >&2; exit 1; }
printf 'DATABASE_URL=%s\n' "${URL}" > "${TMP}/secrets.env"
M="${TMP}/migrations"; mkdir -p "${M}"
# Une table « saisie » qui représente les données des agents.
sql "CREATE TABLE jeunes (id serial PRIMARY KEY, nom text NOT NULL); INSERT INTO jeunes (nom) VALUES ('Alice'), ('Bilal')" >/dev/null

echo "Dossier vide, simulation sur base neuve"
lancer "${M}" --simulation;  attendre 0 "simulation : rien à appliquer"
[ -z "$(sql "SELECT to_regclass('public.pj_migrations')")" ] && ok "simulation : table de suivi non créée" || ko "simulation a écrit en base"
lancer "${M}";               attendre 0 "dossier vide : base à jour"
[ -n "$(sql "SELECT to_regclass('public.pj_migrations')")" ] && ok "table pj_migrations créée" || ko "table pj_migrations absente"

echo "Deux migrations, dans l'ordre"
cat > "${M}/2026-12-02-telephone.sql" <<'EOF'
ALTER TABLE jeunes ADD COLUMN IF NOT EXISTS telephone text;
EOF
cat > "${M}/2026-12-01-statut.sql" <<'EOF'
ALTER TABLE jeunes ADD COLUMN IF NOT EXISTS statut text NOT NULL DEFAULT 'actif';
EOF
echo "à ignorer" > "${M}/LISEZ-MOI.md"
lancer "${M}" --simulation
case "${SORTIE}" in *2026-12-01-statut.sql*2026-12-02-telephone.sql*) ok "simulation : les deux, dans l'ordre des dates" ;; *) ko "simulation : ${SORTIE}" ;; esac
lancer "${M}";               attendre 0 "application des deux migrations"
[ "$(sql "SELECT string_agg(nom, ',' ORDER BY appliquee_le, nom) FROM pj_migrations")" = "2026-12-01-statut.sql,2026-12-02-telephone.sql" ] && ok "enregistrées dans l'ordre" || ko "ordre d'enregistrement"
[ "$(sql "SELECT count(*) FROM jeunes WHERE statut = 'actif'")" = "2" ] && ok "les saisies existantes sont conservées et complétées" || ko "saisies existantes abîmées"
lancer "${M}";               attendre 0 "relance : rien à refaire"
case "${SORTIE}" in *"Base à jour"*) ok "relance : « base à jour »" ;; *) ko "relance : ${SORTIE}" ;; esac

echo "Migration en erreur"
cat > "${M}/2026-12-03-ok.sql" <<'EOF'
CREATE TABLE IF NOT EXISTS sorties_test (id serial PRIMARY KEY);
EOF
cat > "${M}/2026-12-04-casse.sql" <<'EOF'
CREATE TABLE IF NOT EXISTS moitie_faite (id serial PRIMARY KEY);
ALTER TABLE table_qui_n_existe_pas ADD COLUMN x int;
EOF
cat > "${M}/2026-12-05-apres.sql" <<'EOF'
CREATE TABLE IF NOT EXISTS jamais_tentee (id serial PRIMARY KEY);
EOF
lancer "${M}";               attendre 1 "migration en erreur : arrêt"
[ -n "$(sql "SELECT to_regclass('public.sorties_test')")" ] && ok "la migration précédente reste appliquée" || ko "migration précédente perdue"
[ -z "$(sql "SELECT to_regclass('public.moitie_faite')")" ] && ok "rien de la migration fautive n'est appliqué" || ko "migration fautive à moitié appliquée"
[ "$(sql "SELECT count(*) FROM pj_migrations WHERE nom = '2026-12-04-casse.sql'")" = "0" ] && ok "migration fautive non enregistrée" || ko "migration fautive enregistrée"
[ -z "$(sql "SELECT to_regclass('public.jamais_tentee')")" ] && ok "les suivantes ne sont pas tentées" || ko "une migration suivante a été appliquée"
rm -f "${M}/2026-12-04-casse.sql" "${M}/2026-12-05-apres.sql"

echo "Migration livrée puis modifiée"
echo "-- retouche" >> "${M}/2026-12-01-statut.sql"
lancer "${M}";               attendre 1 "migration déjà appliquée et modifiée : refus"
case "${SORTIE}" in *"a été modifiée"*) ok "message explicite" ;; *) ko "message : ${SORTIE}" ;; esac
sed -i.bak '$d' "${M}/2026-12-01-statut.sql"; rm -f "${M}"/*.bak

echo "Nom invalide"
echo "SELECT 1;" > "${M}/Migration Speciale.sql"
lancer "${M}";               attendre 1 "nom de fichier invalide : refus"
rm -f "${M}/Migration Speciale.sql"

echo "Base inaccessible"
printf 'DATABASE_URL=postgresql://%s@%s:%s/pole_jeunesse_test_absente_xyz\n' "${IDENT}" "${HOTE}" "${PORT}" > "${TMP}/secrets.env"
lancer "${M}";               attendre 2 "base inaccessible : code 2"
case "${SORTIE}" in *"${IDENT}@"*|*"postgresql://"*) ko "l'URL de connexion apparaît dans la sortie" ;; *) ok "l'URL de connexion n'apparaît pas" ;; esac

echo ""
echo "appliquer-migrations : ${PASS} réussi(s), ${FAIL} échec(s)"
[ "${FAIL}" -eq 0 ]
