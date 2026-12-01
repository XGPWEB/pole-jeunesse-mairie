#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Initialisation d'une base NEUVE (première installation)
#
#  Usage (en root, dans le dossier du zip, AVANT le premier installer.sh) :
#    sudo bash serveur/initialiser-base-neuve.sh <premier-admin-….txt> --simulation
#    sudo bash serveur/initialiser-base-neuve.sh <premier-admin-….txt>
#  Secrets lus dans /opt/pj-secrets.env (DATABASE_URL), ou dans le fichier
#  donné en argument supplémentaire.
#
#  Sur une base PostgreSQL VIDE (créée par la DSI, sans aucune table) :
#    1. crée le schéma de référence (serveur/schema/init-db.sql et les
#       migrations d'octobre 2026 qu'il inclut) ;
#    2. crée la structure (Nogent-sur-Marne) et ses quatre espaces ;
#    3. crée le premier compte administrateur, décrit par le fichier préparé
#       sur le Mac du développeur (scripts/preparer-premier-admin.sh) : ce
#       fichier ne contient que le hash du mot de passe, jamais le mot de passe.
#  Ensuite : sudo bash installer.sh (migrations suivantes, application).
#
#  Garde-fous :
#    - REFUSE toute base qui contient déjà une table : ce script ne modifie ni
#      ne supprime jamais rien ; pour une base existante, c'est installer.sh ;
#    - --simulation : contrôles seuls (fichier, connexion, base vide) ;
#    - n'affiche jamais DATABASE_URL ni le hash.
#  Codes de sortie : 0 base initialisée (ou simulation réussie) ; 1 refus ou
#  erreur ; 2 contrôle impossible (secrets, psql, base inaccessible).
#  Compatible Bash 3.2 (tests sous macOS).
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

ICI="$(cd "$(dirname "$0")" && pwd)"
SCHEMA="${ICI}/schema/init-db.sql"
FICHIER_COMPTE=""
SECRETS_FILE="/opt/pj-secrets.env"
SIMULATION=0
for arg in "$@"; do
  case "${arg}" in
    --simulation) SIMULATION=1 ;;
    *) if [ -z "${FICHIER_COMPTE}" ]; then FICHIER_COMPTE="${arg}"; else SECRETS_FILE="${arg}"; fi ;;
  esac
done

arret() { local code="$1"; shift; for l in "$@"; do echo "  ❌ ${l}" >&2; done; exit "${code}"; }
ok() { echo "  ✅ $*"; }

echo "── Pôle Jeunesse : initialisation d'une base neuve$([ "${SIMULATION}" -eq 1 ] && echo ' (SIMULATION)') ──"

# ── 1. Fichier du compte ────────────────────────────────────────────────────
[ -n "${FICHIER_COMPTE}" ] || arret 1 "Usage : $0 <premier-admin-….txt> [--simulation]"
[ -f "${FICHIER_COMPTE}" ] || arret 1 "Fichier du compte introuvable : ${FICHIER_COMPTE}"
[ -f "${SCHEMA}" ] || arret 2 "Schéma de référence absent du paquet : ${SCHEMA}"

valeur() {  # valeur <clé> : dernière valeur de la clé dans le fichier du compte
  local ligne
  ligne="$(grep -E "^$1=" "${FICHIER_COMPTE}" | tail -n 1 || true)"
  ligne="${ligne#*=}"
  printf '%s' "${ligne%$'\r'}"
}
IDENTIFIANT="$(valeur identifiant)"
PRENOM="$(valeur prenom)"
NOM="$(valeur nom)"
EMAIL="$(valeur email)"
HASH="$(valeur hash)"
[[ "${IDENTIFIANT}" =~ ^[A-Za-z0-9._-]{3,60}$ ]] || arret 1 "Fichier du compte : identifiant absent ou invalide."
NOM_VALIDE='^[^=[:cntrl:]]{1,120}$'  # accents compris, quelle que soit la locale du serveur
[[ "${PRENOM}" =~ ${NOM_VALIDE} ]] || arret 1 "Fichier du compte : prénom absent ou invalide."
[[ "${NOM}" =~ ${NOM_VALIDE} ]] || arret 1 "Fichier du compte : nom absent ou invalide."
[[ "${EMAIL}" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$ ]] || arret 1 "Fichier du compte : e-mail absent ou invalide."
FORMAT_HASH='^\$2[aby]\$1[0-2]\$[./A-Za-z0-9]{53}$'
[[ "${HASH}" =~ ${FORMAT_HASH} ]] || arret 1 "Fichier du compte : hash du mot de passe absent ou invalide (refaire le fichier sur le Mac)."
ok "Compte à créer : ${IDENTIFIANT} (${PRENOM} ${NOM}, ${EMAIL})"

# ── 2. Connexion et base vide ───────────────────────────────────────────────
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

ERR="$(mktemp)"
trap 'rm -f "${ERR}"' EXIT
masquer() { sed -E 's#[a-z]+://[^[:space:]]*#<url masquée>#g' "${ERR}" | head -n 8 >&2; }
psql_q() { PGCONNECT_TIMEOUT=10 psql "${DB_URL}" -X -Atq -v ON_ERROR_STOP=1 "$@" 2>"${ERR}"; }

if ! TABLES="$(psql_q -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'")"; then
  masquer; arret 2 "Base de données inaccessible (voir DATABASE_URL de ${SECRETS_FILE})."
fi
if [ "${TABLES}" != "0" ]; then
  arret 1 "La base contient déjà ${TABLES} table(s) : ce script ne sert qu'à une PREMIÈRE installation, sur une base vide." \
          "Rien n'a été modifié. Pour une base existante, lancer seulement : sudo bash installer.sh"
fi
ok "Base vide et accessible"

if [ "${SIMULATION}" -eq 1 ]; then
  echo ""
  echo "  Simulation terminée : rien n'a été modifié. Relancer sans --simulation pour initialiser la base."
  exit 0
fi

# ── 3. Schéma de référence ──────────────────────────────────────────────────
# -f (et non l'entrée standard) : init-db.sql inclut les migrations 2026-10
# par \ir, résolu par rapport à son propre dossier.
if ! PGCONNECT_TIMEOUT=10 psql "${DB_URL}" -X -q -v ON_ERROR_STOP=1 -f "${SCHEMA}" >/dev/null 2>"${ERR}"; then
  masquer
  arret 1 "Création du schéma interrompue : la base est partiellement initialisée." \
          "La DSI recrée la base vide (DROP DATABASE / CREATE DATABASE, même propriétaire), puis relance ce script." \
          "Transmettre le message ci-dessus au développeur."
fi
ok "Schéma créé ($(psql_q -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'") tables)"

# ── 4. Structure, espaces et premier compte, en une transaction ─────────────
# Les valeurs passent par des variables psql (:'…') : aucune interpolation
# shell dans le SQL.
if ! PGCONNECT_TIMEOUT=10 psql "${DB_URL}" -X -q -v ON_ERROR_STOP=1 -1 \
     -v identifiant="${IDENTIFIANT}" -v prenom="${PRENOM}" -v nom="${NOM}" \
     -v email="${EMAIL}" -v hash="${HASH}" >/dev/null 2>"${ERR}" <<'SQL'
INSERT INTO tenants (id, nom) VALUES ('nogent', 'Nogent-sur-Marne') ON CONFLICT (id) DO NOTHING;

INSERT INTO espaces (id, nom, tranche_age, couleur, statut, tenant_id) VALUES
  ('collegiens', 'Collégiens', '11-15 ans', 'purple', 'actif', 'nogent'),
  ('lyceens',    'Lycéens',    '15-18 ans', 'navy',   'actif', 'nogent'),
  ('pij',        'PIJ',        'Tous âges', 'cyan',   'actif', 'nogent'),
  ('clas',       'CLAS',       'Scolarité', 'green',  'actif', 'nogent')
ON CONFLICT (id) DO NOTHING;

INSERT INTO animateurs (id, nom, prenom, email, username, statut, role, password_hash,
                        espace_assigne, tenant_id, gere_droits, rubriques)
VALUES ('admin-' || md5(clock_timestamp()::text || random()::text),
        :'nom', :'prenom', :'email', :'identifiant', 'actif', 'admin', :'hash',
        'Tous', 'nogent', TRUE, NULL);
SQL
then
  masquer
  arret 1 "Création du compte interrompue (rien de cette étape n'est enregistré ; le schéma, lui, est en place)." \
          "Transmettre le message ci-dessus au développeur."
fi

ADMINS="$(psql_q -c "SELECT count(*) FROM animateurs WHERE role = 'admin' AND statut = 'actif'")"
[ "${ADMINS}" = "1" ] || arret 1 "Contrôle final : ${ADMINS:-?} compte(s) administrateur(s) actif(s) au lieu de 1."
ok "Structure Nogent-sur-Marne, 4 espaces et compte administrateur « ${IDENTIFIANT} » créés"

echo ""
echo "  ✅ Base initialisée. Étape suivante, dans ce même dossier :"
echo "       sudo bash installer.sh --simulation"
echo "       sudo bash installer.sh"
echo "     Puis supprimer le fichier du compte : rm ${FICHIER_COMPTE}"
