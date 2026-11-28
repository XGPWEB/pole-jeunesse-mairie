#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Application des migrations de la base, dans l'ordre
#
#  Usage : appliquer-migrations.sh <dossier des migrations> [fichier secrets] [--simulation]
#          (secrets par défaut : /opt/pj-secrets.env — DATABASE_URL y est lue)
#
#  Exécuté SUR LE SERVEUR par installer.sh (paquet de livraison remis à la DSI)
#  et par deploy.sh, APRÈS la sauvegarde de la base et AVANT l'installation de
#  la nouvelle version.
#
#  Principe :
#    - une migration = un fichier AAAA-MM-JJ-nom.sql de apps/admin/migrations/,
#      appliqué une seule fois, par ordre de nom ;
#    - la table pj_migrations garde le nom, l'empreinte SHA-256 et la date de
#      chaque migration appliquée ;
#    - chaque migration et son enregistrement passent dans UNE transaction :
#      une migration en erreur ne laisse rien à moitié fait, et les suivantes
#      ne sont pas tentées ;
#    - une migration déjà appliquée dont le fichier a changé arrête tout (on ne
#      corrige jamais une migration livrée : on en écrit une nouvelle).
#
#  Les migrations ne font qu'AJOUTER (tables, colonnes, index) et sont écrites
#  pour pouvoir être rejouées sans dommage (IF NOT EXISTS…) : les saisies
#  existantes ne sont ni supprimées ni modifiées, et la version précédente de
#  l'application reste utilisable pour un retour arrière.
#
#  Codes de sortie : 0 base à jour ; 1 migration en erreur ou refusée (rien de
#  la migration fautive n'est appliqué) ; 2 contrôle impossible (base
#  inaccessible, psql absent, secrets manquants).
#  N'affiche jamais DATABASE_URL. Compatible Bash 3.2 (tests sous macOS).
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

DOSSIER="${1:-}"
SECRETS_FILE="/opt/pj-secrets.env"
SIMULATION=0
shift || true
for arg in "$@"; do
  case "${arg}" in
    --simulation) SIMULATION=1 ;;
    *) SECRETS_FILE="${arg}" ;;
  esac
done

arret() { local code="$1"; shift; for l in "$@"; do echo "  ❌ ${l}" >&2; done; exit "${code}"; }

[ -n "${DOSSIER}" ] && [ -d "${DOSSIER}" ] || arret 2 "Dossier des migrations introuvable : ${DOSSIER:-<vide>}"

read_secret() {
  local key="$1" line
  line="$(grep -E "^${key}=" "$SECRETS_FILE" | tail -n 1 || true)"
  line="${line#*=}"
  line="${line%$'\r'}"
  line="${line#\"}"; line="${line%\"}"
  line="${line#\'}"; line="${line%\'}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  printf '%s' "$line"
}

[ -f "${SECRETS_FILE}" ] || arret 2 "${SECRETS_FILE} introuvable."
DB_URL="$(read_secret DATABASE_URL)"
[ -n "${DB_URL}" ] || arret 2 "DATABASE_URL absente ou vide dans ${SECRETS_FILE}."
command -v psql >/dev/null 2>&1 || arret 2 "psql introuvable (paquet postgresql-client)."

empreinte() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
masquer() { sed -E 's#[a-z]+://[^[:space:]]*#<url masquée>#g' "$1" | head -n 5; }

ERR="$(mktemp)"
trap 'rm -f "${ERR}"' EXIT
psql_q() { PGCONNECT_TIMEOUT=10 psql "${DB_URL}" -X -Atq -v ON_ERROR_STOP=1 "$@" 2>"${ERR}"; }

# Table de suivi (création idempotente ; en simulation, seulement lue).
if [ "${SIMULATION}" -eq 0 ]; then
  psql_q -c "CREATE TABLE IF NOT EXISTS pj_migrations (
               nom          text PRIMARY KEY,
               empreinte    text NOT NULL,
               appliquee_le timestamptz NOT NULL DEFAULT now()
             )" >/dev/null \
    || arret 2 "Base inaccessible : $(masquer "${ERR}" | tr '\n' ' ')"
fi
DEJA=""
if ! DEJA="$(psql_q -c "SELECT nom || '|' || empreinte FROM pj_migrations ORDER BY nom" 2>/dev/null)"; then
  if [ "${SIMULATION}" -eq 1 ] && psql_q -c "SELECT 1" >/dev/null; then
    DEJA=""   # table pas encore créée : aucune migration appliquée
  else
    arret 2 "Base inaccessible : $(masquer "${ERR}" | tr '\n' ' ')"
  fi
fi

A_APPLIQUER=0; APPLIQUEES=0
# Ordre de nom (le préfixe AAAA-MM-JJ donne l'ordre chronologique).
LISTE="$(ls -1 "${DOSSIER}" 2>/dev/null | LC_ALL=C sort)"
while IFS= read -r fichier; do
  [ -n "${fichier}" ] || continue
  case "${fichier}" in *.sql) ;; *) continue ;; esac
  # Nom strict : il est inscrit tel quel dans la base.
  if ! [[ "${fichier}" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9-]+\.sql$ ]]; then
    arret 1 "Nom de migration invalide : ${fichier} (attendu : AAAA-MM-JJ-nom.sql, minuscules)."
  fi
  chemin="${DOSSIER}/${fichier}"
  e="$(empreinte "${chemin}")"
  connue="$(printf '%s\n' "${DEJA}" | grep -E "^${fichier//./\\.}\|" | head -n 1 | cut -d'|' -f2)"
  if [ -n "${connue}" ]; then
    if [ "${connue}" != "${e}" ]; then
      arret 1 "La migration ${fichier}, déjà appliquée, a été modifiée depuis." \
        "Une migration livrée ne se corrige pas : écrire une nouvelle migration."
    fi
    continue
  fi
  A_APPLIQUER=$((A_APPLIQUER + 1))
  if [ "${SIMULATION}" -eq 1 ]; then echo "  • à appliquer : ${fichier}"; continue; fi
  if PGCONNECT_TIMEOUT=10 psql "${DB_URL}" -X -q -v ON_ERROR_STOP=1 --single-transaction \
       -f "${chemin}" \
       -c "INSERT INTO pj_migrations (nom, empreinte) VALUES ('${fichier}', '${e}')" >/dev/null 2>"${ERR}"; then
    APPLIQUEES=$((APPLIQUEES + 1))
    echo "  ✅ migration appliquée : ${fichier}"
  else
    arret 1 "Migration ${fichier} en erreur : rien de cette migration n'a été appliqué (transaction annulée)." \
      "Détail : $(masquer "${ERR}" | tr '\n' ' ')" \
      "Les migrations suivantes n'ont pas été tentées."
  fi
done <<EOF_LISTE
${LISTE}
EOF_LISTE

if [ "${SIMULATION}" -eq 1 ]; then
  [ "${A_APPLIQUER}" -gt 0 ] || echo "  ✅ Base à jour : aucune migration à appliquer"
else
  [ "${APPLIQUEES}" -gt 0 ] || echo "  ✅ Base à jour : aucune migration à appliquer"
fi
exit 0
