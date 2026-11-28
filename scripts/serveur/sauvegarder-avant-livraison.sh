#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Sauvegarde de la base JUSTE AVANT une livraison
#
#  Usage : sauvegarder-avant-livraison.sh <version livrée> [fichier secrets]
#          (secrets par défaut : /opt/pj-secrets.env — DATABASE_URL y est lue)
#
#  Exécuté SUR LE SERVEUR par installer.sh (zip DSI) et par deploy.sh, avant
#  les migrations et avant l'installation. La sauvegarde nocturne (2 h) ne
#  suffit pas : restaurer celle de la nuit ferait perdre les saisies de la
#  journée. Celle-ci fige la base à l'instant de la livraison.
#
#  Écrit /opt/backups/pj-db/avant-livraison-<version>-<date>.dump (format
#  personnalisé pg_dump, chmod 600) ; garde les 10 plus récentes de ce type
#  (les sauvegardes nocturnes ne sont pas touchées). Une sauvegarde vide ou
#  trop petite est une erreur : la livraison ne doit pas continuer.
#
#  Restauration (le cas échéant, application arrêtée) :
#    pg_restore --clean --if-exists -d "$DATABASE_URL" <fichier>.dump
#
#  Codes de sortie : 0 sauvegarde faite et vérifiée ; 1 échec.
#  N'affiche jamais DATABASE_URL. Compatible Bash 3.2.
#  Variables pour les tests locaux uniquement : PJ_BACKUP_DIR, PJ_BACKUP_MIN_SIZE.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

VERSION="${1:-}"
SECRETS_FILE="${2:-/opt/pj-secrets.env}"
DOSSIER="${PJ_BACKUP_DIR:-/opt/backups/pj-db}"
TAILLE_MIN="${PJ_BACKUP_MIN_SIZE:-2000}"
A_GARDER=10

echec() { echo "  ❌ $1" >&2; echo "     Livraison interrompue : rien n'a été modifié." >&2; exit 1; }

[[ "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || echec "Version invalide : « ${VERSION} »."
[ -f "${SECRETS_FILE}" ] || echec "${SECRETS_FILE} introuvable."
DB_URL="$(grep -E '^DATABASE_URL=' "${SECRETS_FILE}" | tail -n 1 | cut -d= -f2- | tr -d "\"'\r")"
[ -n "${DB_URL}" ] || echec "DATABASE_URL absente de ${SECRETS_FILE}."
command -v pg_dump >/dev/null 2>&1 || echec "pg_dump introuvable (paquet postgresql-client)."

mkdir -p "${DOSSIER}" || echec "Impossible de créer ${DOSSIER}."
chmod 700 "${DOSSIER}" 2>/dev/null || true
FICHIER="${DOSSIER}/avant-livraison-${VERSION}-$(date +%Y%m%d-%H%M%S).dump"
ERR="$(mktemp)"
trap 'rm -f "${ERR}"' EXIT

( umask 077; PGCONNECT_TIMEOUT=10 pg_dump --format=custom --no-owner --file="${FICHIER}" "${DB_URL}" ) 2>"${ERR}" \
  || { rm -f "${FICHIER}"; echec "pg_dump en échec : $(sed -E 's#[a-z]+://[^[:space:]]*#<url masquée>#g' "${ERR}" | head -n 3 | tr '\n' ' ')"; }

TAILLE="$(wc -c < "${FICHIER}" | tr -d ' ')"
if [ "${TAILLE}" -lt "${TAILLE_MIN}" ]; then
  rm -f "${FICHIER}"
  echec "Sauvegarde anormalement petite (${TAILLE} octets) : base vide ou dump incomplet."
fi
# Le fichier doit être relisible par pg_restore (sinon il ne servirait à rien).
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "${FICHIER}" >/dev/null 2>"${ERR}" || { rm -f "${FICHIER}"; echec "Sauvegarde illisible par pg_restore."; }
fi
chmod 600 "${FICHIER}"

# Rotation : seulement les sauvegardes « avant-livraison », les plus anciennes.
ls -1t "${DOSSIER}"/avant-livraison-*.dump 2>/dev/null | tail -n +$((A_GARDER + 1)) | while IFS= read -r ancien; do
  rm -f "${ancien}"
done

echo "  💾 Base sauvegardée avant livraison : ${FICHIER} ($((TAILLE / 1024)) Ko)"
exit 0
