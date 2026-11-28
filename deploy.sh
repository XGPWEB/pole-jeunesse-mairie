#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Script de déploiement VPS
#  Usage : bash ~/app-pole-jeunesse/deploy.sh
#
#  Config VPS (VPS_IP / VPS_USER / SSH_KEY) : ce script charge ces variables
#  depuis `deploy.env` à la racine du repo s'il existe (non versionné — voir
#  .gitignore). Pour le créer : cp deploy.env.example deploy.env, puis
#  renseigner les vraies valeurs. En l'absence de deploy.env, les valeurs
#  codées en dur ci-dessous sont utilisées en repli.
# ─────────────────────────────────────────────────────────────────────────────

set -e

LOCAL_ROOT="$(cd "$(dirname "$0")" && pwd)"

VPS_USER="root"
VPS_DIR="/opt/pole-jeunesse-admin"

# Adresse du serveur et clé SSH : uniquement dans deploy.env (non versionné).
if [ ! -f "$LOCAL_ROOT/deploy.env" ]; then
  echo "❌ deploy.env absent : cp deploy.env.example deploy.env, puis renseigner VPS_IP et SSH_KEY." >&2
  exit 1
fi
set -a
source "$LOCAL_ROOT/deploy.env"
set +a
: "${VPS_IP:?VPS_IP manquant dans deploy.env}"
: "${SSH_KEY:?SSH_KEY manquant dans deploy.env}"

ADMIN_DIR="$LOCAL_ROOT/apps/admin"

# ── Couleurs ──────────────────────────────────────────────────────────────────
GREEN='\033[0;32m'; BLUE='\033[0;34m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'

echo ""
echo -e "${BLUE}╔══════════════════════════════════════════════╗${NC}"
echo -e "${BLUE}║   Pôle Jeunesse — Déploiement VPS            ║${NC}"
echo -e "${BLUE}╚══════════════════════════════════════════════╝${NC}"
echo ""

SSH_OPTS="-i $SSH_KEY -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15"

# Adresse publique du site : lue sur le serveur (APP_BASE_URL de
# /opt/pj-secrets.env), jamais écrite dans ce script. Sert aux messages
# ci-dessous ; Nginx et la supervision la relisent eux-mêmes sur le serveur.
# Sa validité est contrôlée par scripts/check-deploy-secrets.sh.
lire_adresse_vps() {
  ssh $SSH_OPTS $VPS_USER@$VPS_IP "sed -n 's/^APP_BASE_URL=//p' /opt/pj-secrets.env 2>/dev/null | tail -n 1" 2>/dev/null \
    | tr -d "\"'\r" || true
}

# ── Retour arrière manuel : bash deploy.sh --retour-arriere ──────────────────
# Remet en service la version précédente conservée sur le serveur, avec sa
# configuration, sans rien construire ni transférer. À utiliser quand une
# version livrée démarre correctement mais se révèle mauvaise à l'usage.
if [ "${1:-}" = "--retour-arriere" ]; then
  echo -e "${YELLOW}Retour arrière vers la version précédente...${NC}"
  set +e
  ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s -- --retour-arriere" < "$LOCAL_ROOT/scripts/deploy-release.sh"
  CODE_RETOUR=$?
  set -e
  if [ "${CODE_RETOUR}" -eq 0 ]; then
    echo -e "${GREEN}  ✅ Version précédente en service, identité vérifiée. Contrôle : $(lire_adresse_vps)/api/health${NC}"
  elif [ "${CODE_RETOUR}" -eq 1 ]; then
    echo -e "${RED}  ❌ Retour arrière NON effectué : c'est toujours la version de départ qui est en service (voir le message ci-dessus).${NC}"
  else
    echo -e "${RED}  🚨 Site à vérifier tout de suite (code ${CODE_RETOUR}) : voir README, section « Retour arrière ».${NC}"
  fi
  exit "${CODE_RETOUR}"
fi

# ── Pré-contrôle des secrets du VPS — AVANT tests, build, transfert et redémarrage ─
# Sans JWT_SECRET utilisable sur le VPS, le déploiement ne doit même pas
# commencer : auparavant un simple avertissement était affiché et PM2 démarrait
# avec le gabarit du fichier ecosystem comme secret (valeur publique → JWT
# forgeables). Le contrôle vit dans scripts/check-deploy-secrets.sh pour être
# testable en local (scripts/test-check-deploy-secrets.sh).
check_vps_secrets() {
  ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s -- /opt/pj-secrets.env" < "$LOCAL_ROOT/scripts/check-deploy-secrets.sh"
}
echo -e "${YELLOW}[pré-contrôle] Secrets du VPS...${NC}"
if ! check_vps_secrets; then
  echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
  echo -e "${RED}║   ❌ DÉPLOIEMENT ANNULÉ — secrets invalides  ║${NC}"
  echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
  exit 1
fi

# ── Pré-contrôle du schéma de la base cible ───────────────────────────────────
# Le code déployé lit des colonnes créées par des migrations appliquées à la
# main (animateurs.session_version, sorties_participants.ordre…). Sur un ancien
# schéma, l'application démarrerait puis répondrait 500 partout. Contrôle en
# LECTURE SEULE (scripts/check-deploy-schema.sh) : aucune migration n'est
# appliquée par ce script, il s'arrête et indique lesquelles appliquer.
check_vps_schema() {
  ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s -- /opt/pj-secrets.env" < "$LOCAL_ROOT/scripts/check-deploy-schema.sh"
}
# Migrations de apps/admin/migrations/ (mêmes scripts que le zip remis à la
# DSI) : copiées dans /tmp/pj-migrations sur le VPS, puis listées ou appliquées.
envoyer_migrations() {
  tar -C "$LOCAL_ROOT/apps/admin/migrations" -cf - . \
    | ssh $SSH_OPTS $VPS_USER@$VPS_IP "rm -rf /tmp/pj-migrations && mkdir -m 700 /tmp/pj-migrations && tar -xf - -C /tmp/pj-migrations"
}
migrations_vps() {  # migrations_vps [--simulation]
  ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s -- /tmp/pj-migrations /opt/pj-secrets.env $*" < "$LOCAL_ROOT/scripts/serveur/appliquer-migrations.sh"
}
# ── Pré-contrôle de Node sur le VPS ───────────────────────────────────────────
# Le serveur doit déjà tourner sur la branche majeure de .nvmrc, celle du build.
# deploy.sh ne change jamais Node : voir PROCEDURE-NODE.md.
NODE_MAJEUR="$(tr -d '[:space:]' < "$LOCAL_ROOT/.nvmrc")"
echo -e "${YELLOW}[pré-contrôle] Node du VPS...${NC}"
NODE_VPS="$(ssh $SSH_OPTS $VPS_USER@$VPS_IP 'node --version 2>/dev/null' || true)"
if [ "${NODE_VPS%%.*}" != "v${NODE_MAJEUR}" ]; then
  echo -e "${RED}  ❌ Node du VPS : ${NODE_VPS:-absent} ; attendu : v${NODE_MAJEUR} (.nvmrc).${NC}"
  echo -e "${RED}     Mettre Node à jour SÉPARÉMENT, avant la livraison : PROCEDURE-NODE.md.${NC}"
  echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
  echo -e "${RED}║   ❌ DÉPLOIEMENT ANNULÉ — Node du VPS        ║${NC}"
  echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
  exit 1
fi
echo -e "  ⚙️  Node du VPS : ${NODE_VPS}"

echo -e "${YELLOW}[pré-contrôle] Schéma de la base...${NC}"
envoyer_migrations
if ! check_vps_schema; then
  # Un schéma incomplet est attendu si cette livraison apporte des migrations :
  # elles seront appliquées (après sauvegarde) avant le contrôle définitif.
  EN_ATTENTE="$(migrations_vps --simulation 2>&1 || true)"
  echo "${EN_ATTENTE}"
  if grep -q "à appliquer" <<<"${EN_ATTENTE}"; then
    echo -e "${YELLOW}  ⚠️  Schéma à compléter par les migrations ci-dessus (appliquées avant l'installation).${NC}"
  else
    echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
    echo -e "${RED}║   ❌ DÉPLOIEMENT ANNULÉ — schéma incompatible║${NC}"
    echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
    exit 1
  fi
fi
echo ""

# ── Version et commit attendus sur le serveur ────────────────────────────────
# Relevés AVANT le build, comme le fait next.config.js : ce sont eux que
# /api/health devra annoncer pour que la livraison soit considérée réussie.
VERSION_ATTENDUE="$(tr -d '[:space:]' < "$LOCAL_ROOT/VERSION")"
COMMIT_ATTENDU="$(git -C "$LOCAL_ROOT" rev-parse --short HEAD 2>/dev/null || true)"
if [ -z "${VERSION_ATTENDUE}" ] || [ -z "${COMMIT_ATTENDU}" ]; then
  echo -e "${RED}  ❌ Version (fichier VERSION) ou commit Git introuvable : impossible de vérifier ce qui sera livré.${NC}"
  exit 1
fi
# Même règle que next.config.js : next-env.d.ts, régénéré par Next à chaque
# lancement, ne rend pas le build « modifié ».
if [ -n "$(git -C "$LOCAL_ROOT" status --porcelain -- . ':(top,exclude)apps/admin/next-env.d.ts' 2>/dev/null)" ]; then
  echo -e "${YELLOW}  ⚠️  Fichiers non commités : le build portera le commit ${COMMIT_ATTENDU}-modifié.${NC}"
fi
echo -e "  Version à livrer : ${VERSION_ATTENDUE} (commit ${COMMIT_ATTENDU})"
echo ""

# ── 0 à 2. Tests unitaires, build et archives (communs avec le zip DSI) ──────
# scripts/construire.sh produit pj-admin-deploy.tar.gz, pj-admin-static.tar.gz
# (et pj-admin-data.tar.gz) dans le dossier indiqué ; il s'arrête si un test
# échoue ou si le Node du poste n'est pas celui de .nvmrc.
if ! bash "$LOCAL_ROOT/scripts/construire.sh" /tmp; then
  echo ""
  echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
  echo -e "${RED}║   ❌ DÉPLOIEMENT ANNULÉ — tests ou build     ║${NC}"
  echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
  exit 1
fi
echo ""

# ── 3. Préparer le VPS ───────────────────────────────────────────────────────
echo -e "${YELLOW}[3/5] Configuration du VPS...${NC}"
ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s" < "$LOCAL_ROOT/scripts/serveur/configurer-serveur.sh"

echo -e "${GREEN}    ✅ VPS configuré${NC}"
echo ""

# ── 4. Uploader les fichiers ──────────────────────────────────────────────────
echo -e "${YELLOW}[4/5] Upload vers le VPS...${NC}"

# Envoi d'une archive, capable de REPRENDRE après une coupure.
# Le 2026-10-07, l'envoi de l'archive principale (18 Mo) par scp a été coupé
# en route à chaque tentative (« ssh_packet_write_poll: Result too large », un
# travers connu du client SSH de macOS), et chaque relance repartait de zéro.
# rsync --partial reprend là où l'envoi s'est arrêté ; les tentatives sont
# espacées pour ne pas multiplier les connexions. L'empreinte du fichier reçu
# est comparée à celle du fichier local : une archive tronquée ne passe pas.
# Un échec ici survient AVANT toute installation : le site n'est pas touché.
empreinte_locale() {
  if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1; else sha256sum "$1" | cut -d' ' -f1; fi
}
envoyer() {  # envoyer <fichier local> → /tmp/<même nom> sur le VPS
  local fichier="$1" nom tentative=1 attendue recue
  nom="$(basename "${fichier}")"
  attendue="$(empreinte_locale "${fichier}")"
  while [ "${tentative}" -le 6 ]; do
    if command -v rsync >/dev/null 2>&1; then
      rsync --partial --inplace -e "ssh $SSH_OPTS -o ServerAliveInterval=5 -o ServerAliveCountMax=3" "${fichier}" "$VPS_USER@$VPS_IP:/tmp/${nom}" 2>/dev/null || true
    else
      scp $SSH_OPTS "${fichier}" "$VPS_USER@$VPS_IP:/tmp/" 2>/dev/null || true
    fi
    recue="$(ssh $SSH_OPTS $VPS_USER@$VPS_IP "sha256sum /tmp/${nom} 2>/dev/null | cut -d' ' -f1" 2>/dev/null || true)"
    if [ -n "${attendue}" ] && [ "${recue}" = "${attendue}" ]; then
      echo "    ✓ ${nom} envoyé et vérifié"
      return 0
    fi
    echo -e "${YELLOW}    … ${nom} : envoi interrompu (tentative ${tentative}/6), reprise dans 8 s${NC}"
    tentative=$((tentative + 1))
    sleep 8
  done
  echo -e "${RED}  ❌ ${nom} n'a pas pu être envoyé intact après 6 tentatives.${NC}"
  echo "     Rien n'a été installé : la version en service n'est pas touchée. Vérifier la connexion, puis relancer."
  return 1
}

# Upload standalone app
envoyer /tmp/pj-admin-deploy.tar.gz
envoyer /tmp/pj-admin-static.tar.gz

# Upload données JSON seulement si le fichier n'existe pas sur le VPS
if [ -f /tmp/pj-admin-data.tar.gz ]; then
  envoyer /tmp/pj-admin-data.tar.gz
fi

echo -e "${GREEN}    ✅ Upload terminé${NC}"

# ── Upload configuration SMTP ──────────────────────────────────────────────────
if [ -f "$ADMIN_DIR/.env.local" ]; then
  echo -e "${YELLOW}  → Upload configuration SMTP...${NC}"
  scp $SSH_OPTS "$ADMIN_DIR/.env.local" $VPS_USER@$VPS_IP:/opt/pj-smtp.env
  ssh $SSH_OPTS $VPS_USER@$VPS_IP "chmod 600 /opt/pj-smtp.env"
  echo -e "${GREEN}  ✅ Secrets SMTP uploadés${NC}"
fi
echo ""

# ── Créer/s'assurer que le fichier secrets existe sur le VPS ──────────────────
# DATABASE_URL est stockée dans /opt/pj-secrets.env (jamais dans le code)
# ⚠️ Aucun secret n'est écrit en dur ici. Le fichier /opt/pj-secrets.env doit être
# créé manuellement sur le VPS (chmod 600) avec au minimum :
#   DATABASE_URL=postgresql://<user>:<password>@localhost:5432/<base>
#   JWT_SECRET=<chaîne aléatoire longue>
#   APP_BASE_URL=https://<adresse du site>   (sans « / » final)
#   IDFM_API_KEY=<clé API IDFM>
# et, si la DSI fournit le certificat (sinon Let's Encrypt) :
#   SSL_CERTIFICAT=/chemin/fullchain.pem  SSL_CLE=/chemin/privkey.pem
# Second passage juste avant l'extraction et le redémarrage : le fichier a pu
# être modifié pendant le build, et c'est la dernière étape sans effet sur le VPS.
if ! check_vps_secrets; then
  echo -e "${RED}  ❌ DÉPLOIEMENT ANNULÉ — secrets invalides (aucune extraction ni redémarrage effectués)${NC}"
  exit 1
fi
# Sauvegarde de la base puis migrations, juste avant l'installation.
echo -e "${YELLOW}  → Sauvegarde de la base et migrations...${NC}"
if ! ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s -- ${VERSION_ATTENDUE} /opt/pj-secrets.env" < "$LOCAL_ROOT/scripts/serveur/sauvegarder-avant-livraison.sh"; then
  echo -e "${RED}  ❌ DÉPLOIEMENT ANNULÉ — sauvegarde de la base impossible (rien n'a été modifié)${NC}"
  exit 1
fi
envoyer_migrations
if ! migrations_vps; then
  echo -e "${RED}  ❌ DÉPLOIEMENT ANNULÉ — migration en erreur (la migration fautive n'est pas appliquée ; version en service inchangée)${NC}"
  exit 1
fi
if ! check_vps_schema; then
  echo -e "${RED}  ❌ DÉPLOIEMENT ANNULÉ — schéma incompatible (aucune extraction ni redémarrage effectués)${NC}"
  exit 1
fi

# ── 5. Déployer sur le VPS ────────────────────────────────────────────────────
echo -e "${YELLOW}[5/5] Déploiement et démarrage...${NC}"
# L'installation sur le serveur est faite par scripts/deploy-release.sh, exécuté
# là-bas : la nouvelle version est préparée dans un répertoire distinct,
# vérifiée (santé + version + commit attendus), et le script revient seul à la
# version précédente si elle ne répond pas (audit du 2026-10-07, constat A6).
set +e
ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s -- ${VERSION_ATTENDUE} ${COMMIT_ATTENDU}" < "$LOCAL_ROOT/scripts/deploy-release.sh"
CODE_RELEASE=$?
set -e
case "${CODE_RELEASE}" in
  0) ;;
  1)
    echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
    echo -e "${RED}║   ❌ DÉPLOIEMENT ANNULÉ avant toute bascule  ║${NC}"
    echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
    echo "  La version en service n'a pas été touchée."
    exit 1 ;;
  2)
    echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
    echo -e "${RED}║   ❌ VERSION DÉFAILLANTE — retour arrière OK ║${NC}"
    echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
    echo "  La version ${VERSION_ATTENDUE} n'a pas démarré correctement ; la version précédente est de nouveau en service."
    echo "  Ne pas taguer ${VERSION_ATTENDUE}. Corriger, puis relancer le déploiement."
    exit 1 ;;
  *)
    echo -e "${RED}╔══════════════════════════════════════════════╗${NC}"
    echo -e "${RED}║   🚨 SITE À VÉRIFIER — intervention requise  ║${NC}"
    echo -e "${RED}╚══════════════════════════════════════════════╝${NC}"
    echo "  La nouvelle version n'a pas été confirmée et le retour arrière n'a pas pu l'être non plus (code ${CODE_RELEASE})."
    echo "  Aucune version n'a été renommée ni supprimée ; le message ci-dessus dit laquelle répond réellement."
    echo "  Vérifier tout de suite : ssh ${VPS_USER}@${VPS_IP} 'pm2 status ; ls -l /opt/pole-jeunesse-admin /opt/pj-releases'"
    echo "  Procédure manuelle : README, section « Retour arrière »."
    exit 1 ;;
esac

ssh $SSH_OPTS $VPS_USER@$VPS_IP "bash -s" < "$LOCAL_ROOT/scripts/serveur/configurer-nginx.sh"

echo ""
echo -e "${GREEN}╔══════════════════════════════════════════════╗${NC}"
echo -e "${GREEN}║   ✅ DÉPLOIEMENT TERMINÉ                     ║${NC}"
echo -e "${GREEN}╚══════════════════════════════════════════════╝${NC}"
echo ""
ADRESSE_SITE="$(lire_adresse_vps)"
echo -e "  🌐 Dashboard admin    : ${BLUE}${ADRESSE_SITE}/admin${NC}"
echo -e "  📱 URL animateurs     : ${BLUE}${ADRESSE_SITE}/animateur${NC}"
echo ""

# Nettoyage local
rm -f /tmp/pj-admin-deploy.tar.gz /tmp/pj-admin-static.tar.gz /tmp/pj-admin-data.tar.gz
