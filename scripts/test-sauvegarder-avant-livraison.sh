#!/usr/bin/env bash
# Tests locaux de scripts/serveur/sauvegarder-avant-livraison.sh sur une base
# PostgreSQL JETABLE (pole_jeunesse_test_sauvegarde*), détruite ensuite.
# Aucun accès distant. Usage : bash scripts/test-sauvegarder-avant-livraison.sh
set -uo pipefail
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="${DIR}/serveur/sauvegarder-avant-livraison.sh"
TMP="$(mktemp -d)"
HOTE="${PGHOST:-localhost}"; PORT="${PGPORT:-5432}"; UTILISATEUR="${PGUSER:-${USER}}"
case "${HOTE}" in localhost|127.0.0.1|::1) ;; *) echo "❌ REFUS : PGHOST non local." >&2; exit 1 ;; esac
if [ -n "${PGPASSWORD:-}" ]; then IDENT="${UTILISATEUR}:${PGPASSWORD}"; else IDENT="${UTILISATEUR}"; fi
B="pole_jeunesse_test_sauvegarde"; R="${B}_restauree"
nettoyer() { dropdb --if-exists "${B}" >/dev/null 2>&1; dropdb --if-exists "${R}" >/dev/null 2>&1; rm -rf "${TMP}"; }
trap nettoyer EXIT
pg_isready -q -h "${HOTE}" -p "${PORT}" || { echo "❌ Aucun PostgreSQL local joignable." >&2; exit 1; }

PASS=0; FAIL=0
ok() { PASS=$((PASS + 1)); echo "  ✅ $1"; }
ko() { FAIL=$((FAIL + 1)); echo "  ❌ $1"; }
export PJ_BACKUP_DIR="${TMP}/sauvegardes"

dropdb --if-exists "${B}" >/dev/null 2>&1; createdb "${B}" || exit 1
psql -Xq -d "${B}" -c "CREATE TABLE jeunes (id serial PRIMARY KEY, nom text); INSERT INTO jeunes (nom) SELECT 'jeune ' || g FROM generate_series(1, 500) g" || exit 1
printf 'DATABASE_URL=postgresql://%s@%s:%s/%s\n' "${IDENT}" "${HOTE}" "${PORT}" "${B}" > "${TMP}/secrets.env"

SORTIE="$(bash "${SCRIPT}" 2.15.0 "${TMP}/secrets.env" 2>&1)"; CODE=$?
[ "${CODE}" -eq 0 ] && ok "sauvegarde réussie" || ko "sauvegarde : ${SORTIE}"
F="$(ls -1 "${PJ_BACKUP_DIR}"/avant-livraison-2.15.0-*.dump 2>/dev/null | head -n 1)"
[ -n "${F}" ] && ok "fichier nommé d'après la version" || ko "fichier absent"
# GNU stat (Linux, CI) d'abord : sous Linux, « stat -f » ne plante pas mais
# décrit le système de fichiers, ce qui masquait le repli. BSD stat (macOS)
# refuse -c et passe au repli.
DROITS="$(stat -c '%a' "${F}" 2>/dev/null || stat -f '%Lp' "${F}")"
[ "${DROITS}" = "600" ] && ok "fichier en chmod 600" || ko "droits du fichier (${DROITS})"
case "${SORTIE}" in *"postgresql://"*) ko "l'URL apparaît dans la sortie" ;; *) ok "l'URL n'apparaît pas dans la sortie" ;; esac
createdb "${R}" && pg_restore -d "${R}" "${F}" 2>/dev/null
[ "$(psql -XAtq -d "${R}" -c 'SELECT count(*) FROM jeunes')" = "500" ] && ok "restauration complète (500 lignes)" || ko "restauration"

for i in 1 2 3 4 5 6 7 8 9 10 11; do touch -t "2026010${i:0:1}0000" "${PJ_BACKUP_DIR}/avant-livraison-1.0.${i}-ancien.dump" 2>/dev/null || touch "${PJ_BACKUP_DIR}/avant-livraison-1.0.${i}-ancien.dump"; done
touch -t 202601010000 "${PJ_BACKUP_DIR}/pj-db-nocturne.sql.gz"
bash "${SCRIPT}" 2.15.1 "${TMP}/secrets.env" >/dev/null 2>&1
[ "$(ls -1 "${PJ_BACKUP_DIR}"/avant-livraison-*.dump | wc -l | tr -d ' ')" = "10" ] && ok "rotation : 10 sauvegardes avant-livraison gardées" || ko "rotation"
ls "${PJ_BACKUP_DIR}"/avant-livraison-2.15.1-*.dump >/dev/null 2>&1 && ok "la plus récente est gardée" || ko "la plus récente a été supprimée"
[ -f "${PJ_BACKUP_DIR}/pj-db-nocturne.sql.gz" ] && ok "les sauvegardes nocturnes ne sont pas touchées" || ko "sauvegarde nocturne supprimée"

bash "${SCRIPT}" 2.15 "${TMP}/secrets.env" >/dev/null 2>&1 && ko "version invalide acceptée" || ok "version invalide refusée"
printf 'DATABASE_URL=postgresql://%s@%s:%s/pole_jeunesse_test_absente_xyz\n' "${IDENT}" "${HOTE}" "${PORT}" > "${TMP}/absente.env"
AVANT="$(ls -1 "${PJ_BACKUP_DIR}" | wc -l)"
bash "${SCRIPT}" 2.15.2 "${TMP}/absente.env" >/dev/null 2>&1 && ko "base absente acceptée" || ok "base inaccessible : échec"
[ "$(ls -1 "${PJ_BACKUP_DIR}" | wc -l)" = "${AVANT}" ] && ok "aucun fichier partiel laissé" || ko "fichier partiel laissé"
PJ_BACKUP_MIN_SIZE=100000000 bash "${SCRIPT}" 2.15.3 "${TMP}/secrets.env" >/dev/null 2>&1 && ko "sauvegarde trop petite acceptée" || ok "sauvegarde trop petite : échec"

echo ""
echo "sauvegarder-avant-livraison : ${PASS} réussi(s), ${FAIL} échec(s)"
[ "${FAIL}" -eq 0 ]
