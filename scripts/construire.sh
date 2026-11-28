#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Tests unitaires, build et archives de l'application (sur le Mac)
#
#  Usage : bash scripts/construire.sh <dossier de sortie>
#
#  Produit dans <dossier de sortie> :
#    pj-admin-deploy.tar.gz   application Next.js (standalone), sans src/data
#    pj-admin-static.tar.gz   fichiers statiques (.next/static)
#    pj-admin-data.tar.gz     src/data (textes RGPD…) s'il existe
#  Utilisé par deploy.sh (dossier /tmp) et par scripts/preparer-livraison.sh
#  (zip remis à la DSI) : les deux livrent donc exactement la même construction.
#  S'arrête si un test échoue ou si le Node du poste n'est pas celui de .nvmrc.
#  Contenu sorti tel quel de deploy.sh (étapes 0 à 2).
# ─────────────────────────────────────────────────────────────────────────────
set -e

LOCAL_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ADMIN_DIR="$LOCAL_ROOT/apps/admin"
NODE_MAJEUR="$(tr -d '[:space:]' < "$LOCAL_ROOT/.nvmrc")"
SORTIE="${1:-}"
[ -n "$SORTIE" ] || { echo "Usage : bash scripts/construire.sh <dossier de sortie>" >&2; exit 1; }
mkdir -p "$SORTIE"
SORTIE="$(cd "$SORTIE" && pwd)"
rm -f "$SORTIE"/pj-admin-deploy.tar.gz "$SORTIE"/pj-admin-static.tar.gz "$SORTIE"/pj-admin-data.tar.gz
# Build depuis un dossier .next vide : un « next dev » précédent y laisse des
# types générés (.next/dev/types) pour des pages d'une autre version, que le
# contrôle de types du build refuse.
rm -rf "$ADMIN_DIR/.next"

GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; NC='\033[0m'

# ── 0. Tests unitaires — bloque le déploiement si échec ──────────────────────
echo -e "${YELLOW}[0/5] Tests unitaires...${NC}"
cd "$ADMIN_DIR"
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh" && nvm use "$(cat "$LOCAL_ROOT/.nvmrc")" --silent 2>/dev/null || true
if ! npm test; then
  echo -e "${RED}  ❌ Tests unitaires en échec : rien n'est construit.${NC}"
  exit 1
fi
echo -e "${GREEN}    ✅ Tous les tests passent${NC}"
echo ""

# ── 1. Build local ────────────────────────────────────────────────────────────
echo -e "${YELLOW}[1/5] Build Next.js en cours...${NC}"
export NVM_DIR="$HOME/.nvm"
[ -s "$NVM_DIR/nvm.sh" ] && source "$NVM_DIR/nvm.sh" && nvm use "$(cat "$LOCAL_ROOT/.nvmrc")" --silent 2>/dev/null || true

cd "$ADMIN_DIR"
NEXT_BIN="node_modules/.bin/next"
[ -f "$NEXT_BIN" ] || NEXT_BIN="$LOCAL_ROOT/node_modules/.bin/next"
# Node du PATH (celui que nvm vient de sélectionner), plus /usr/local/bin/node
# en dur : sur ce poste c'est un Node 18, que Next 16 refuse (>= 20.9 requis).
# Le contrôle de version donne un message clair au lieu d'un build en échec.
NODE_BIN="$(command -v node || true)"
if [ -z "${NODE_BIN}" ]; then
  echo -e "${RED}  ❌ node introuvable dans le PATH — build impossible.${NC}"
  exit 1
fi
# Le build se fait avec la branche majeure de Node fixée dans .nvmrc, la même
# que celle du serveur (contrôlée au pré-contrôle « Node du VPS »).
if [ "$("${NODE_BIN}" -p 'process.versions.node.split(".")[0]')" != "${NODE_MAJEUR}" ]; then
  echo -e "${RED}  ❌ Node $("${NODE_BIN}" -v) (${NODE_BIN}) : le build doit utiliser Node ${NODE_MAJEUR} (.nvmrc). nvm install ${NODE_MAJEUR} && nvm use ${NODE_MAJEUR}, puis relancer.${NC}"
  exit 1
fi
"${NODE_BIN}" "$NEXT_BIN" build

echo -e "${GREEN}    ✅ Build terminé${NC}"

# ── Copier nodemailer dans le standalone (non inclus automatiquement) ─────────
echo -e "${YELLOW}  → Copie de nodemailer dans le standalone...${NC}"
mkdir -p "$ADMIN_DIR/.next/standalone/node_modules"
# nodemailer peut être dans node_modules local ou à la racine du monorepo
NODEMAILER_SRC=""
[ -d "$ADMIN_DIR/node_modules/nodemailer" ] && NODEMAILER_SRC="$ADMIN_DIR/node_modules/nodemailer"
[ -z "$NODEMAILER_SRC" ] && [ -d "$LOCAL_ROOT/node_modules/nodemailer" ] && NODEMAILER_SRC="$LOCAL_ROOT/node_modules/nodemailer"
if [ -n "$NODEMAILER_SRC" ]; then
  cp -r "$NODEMAILER_SRC" "$ADMIN_DIR/.next/standalone/node_modules/nodemailer"
  echo -e "${GREEN}  ✅ nodemailer inclus${NC}"
else
  echo -e "${RED}  ⚠️  nodemailer introuvable — emails désactivés${NC}"
fi
echo ""

# ── 2. Préparer l'archive ─────────────────────────────────────────────────────
echo -e "${YELLOW}[2/5] Préparation du paquet de déploiement...${NC}"
cd "$ADMIN_DIR"

# Copier le dossier public/ dans le standalone (Next.js ne le fait pas automatiquement)
if [ -d "$ADMIN_DIR/public" ]; then
  cp -r "$ADMIN_DIR/public" "$ADMIN_DIR/.next/standalone/public"
  # server.js tourne depuis apps/admin et Nginx sert les images depuis
  # apps/admin/public : sans cette seconde copie, un fichier ajouté à public/
  # n'arrivait jamais à l'endroit où il est réellement servi.
  mkdir -p "$ADMIN_DIR/.next/standalone/apps/admin"
  rm -rf "$ADMIN_DIR/.next/standalone/apps/admin/public"
  cp -r "$ADMIN_DIR/public" "$ADMIN_DIR/.next/standalone/apps/admin/public"
  echo -e "${GREEN}  ✅ Dossier public/ inclus dans le standalone${NC}"
fi

# Créer une archive complète du standalone
# On exclut src/data pour ne JAMAIS écraser les données de production
tar -czf "$SORTIE"/pj-admin-deploy.tar.gz \
  --exclude="*.log" \
  --exclude=".DS_Store" \
  --exclude="apps/admin/src/data" \
  -C .next/standalone .

# Ajouter les fichiers statiques et public séparément
tar -czf "$SORTIE"/pj-admin-static.tar.gz \
  -C .next static

# Ajouter les données JSON (si le dossier existe)
if [ -d "src/data" ]; then
  tar -czf "$SORTIE"/pj-admin-data.tar.gz -C src data
fi

echo -e "${GREEN}    ✅ Paquets prêts${NC}"
echo ""

