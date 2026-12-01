#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Fabrication du paquet de livraison remis à la DSI (sur le Mac)
#
#  Usage : bash scripts/preparer-livraison.sh [--remplacer]
#          (--remplacer : refabriquer un paquet de même version déjà présent ;
#           son empreinte change, celle déjà communiquée ne vaut plus)
#
#  Produit livraisons/pole-jeunesse-<version>.zip (dossier non versionné) :
#    installer.sh, LISEZ-MOI.txt, VERSION, SHA256SUMS,
#    application/  (construite par scripts/construire.sh, comme deploy.sh),
#    migrations/   (apps/admin/migrations/*.sql),
#    serveur/      (contrôles, sauvegarde, migrations, installation, Nginx).
#  Affiche l'empreinte SHA-256 du zip, à communiquer à la DSI par un autre
#  canal que le zip lui-même.
#
#  Refuse de construire depuis un dépôt modifié : le zip doit correspondre
#  exactement à un commit publié (celui que l'application annoncera).
#  Ne contient aucun secret ni aucune donnée.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

RACINE="$(cd "$(dirname "$0")/.." && pwd)"
cd "${RACINE}"
REMPLACER=0
case "${1:-}" in "") ;; --remplacer) REMPLACER=1 ;; *) echo "Usage : bash scripts/preparer-livraison.sh [--remplacer]" >&2; exit 1 ;; esac

VERSION="$(tr -d '[:space:]' < VERSION)"
COMMIT="$(git rev-parse --short HEAD)"
NODE_MAJEUR="$(tr -d '[:space:]' < .nvmrc)"
[[ "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "❌ VERSION invalide : ${VERSION}" >&2; exit 1; }

# next-env.d.ts est régénéré par Next à chaque « dev » ou « build » (même
# règle que next.config.js, qui en tire le commit annoncé par l'application).
PROPRE=(-- . ':(top,exclude)apps/admin/next-env.d.ts')
if [ -n "$(git status --porcelain "${PROPRE[@]}")" ]; then
  echo "❌ Le dépôt contient des modifications non validées : valider (commit) avant de préparer une livraison." >&2
  git status --short "${PROPRE[@]}" >&2
  exit 1
fi
BRANCHE="$(git rev-parse --abbrev-ref HEAD)"
if [ "${BRANCHE}" != "main" ]; then
  echo "⚠️  Branche ${BRANCHE} (et non main) : la livraison ne correspondra pas à main."
fi
if git fetch -q origin main 2>/dev/null && [ "$(git rev-parse HEAD)" != "$(git rev-parse origin/main)" ]; then
  echo "⚠️  Le commit ${COMMIT} n'est pas celui de main sur GitHub."
fi
git rev-parse -q --verify "refs/tags/v${VERSION}" >/dev/null \
  || echo "ℹ️  Pas encore de tag v${VERSION} : pensez à le poser (git tag v${VERSION} && git push origin v${VERSION})."

NOM="pole-jeunesse-${VERSION}"
SORTIE="${RACINE}/livraisons"
# Un paquet déjà fabriqué a pu être envoyé avec son empreinte : ne jamais
# l'écraser par mégarde (une nouvelle fabrication change l'empreinte).
if [ -f "${SORTIE}/${NOM}.zip" ] && [ "${REMPLACER}" -eq 0 ]; then
  echo "❌ ${SORTIE}/${NOM}.zip existe déjà : il a peut-être été envoyé avec son empreinte." >&2
  echo "   Pour le refabriquer quand même (nouvelle empreinte) : bash scripts/preparer-livraison.sh --remplacer" >&2
  exit 1
fi
TRAVAIL="$(mktemp -d)"
trap 'rm -rf "${TRAVAIL}"' EXIT
P="${TRAVAIL}/${NOM}"
mkdir -p "${P}/application" "${P}/serveur" "${P}/migrations" "${SORTIE}"

echo "── Construction de l'application (tests unitaires, build) ──"
bash scripts/construire.sh "${P}/application"

echo "── Assemblage du paquet ──"
cp scripts/livraison/installer.sh "${P}/installer.sh"
for f in check-deploy-secrets.sh check-deploy-schema.sh deploy-release.sh; do cp "scripts/${f}" "${P}/serveur/"; done
cp scripts/serveur/*.sh "${P}/serveur/"
# Schéma de référence pour une première installation sur base vide
# (serveur/initialiser-base-neuve.sh) : init-db.sql et les migrations 2026-10
# qu'il inclut par \ir, résolues par rapport à son dossier.
mkdir -p "${P}/serveur/schema"
cp apps/admin/scripts/init-db.sql apps/admin/scripts/migration-*-2026-10.sql "${P}/serveur/schema/"
if ls apps/admin/migrations/*.sql >/dev/null 2>&1; then cp apps/admin/migrations/*.sql "${P}/migrations/"; fi
cp apps/admin/migrations/LISEZ-MOI.md "${P}/migrations/"
printf 'version=%s\ncommit=%s\nnode=%s\ndate=%s\n' "${VERSION}" "${COMMIT}" "${NODE_MAJEUR}" "$(date '+%Y-%m-%d %H:%M')" > "${P}/VERSION"
sed -e "s/__VERSION__/${VERSION}/g" -e "s/__COMMIT__/${COMMIT}/g" -e "s/__NODE__/${NODE_MAJEUR}/g" \
    -e "s/__DATE__/$(date '+%d\/%m\/%Y')/g" scripts/livraison/LISEZ-MOI.txt > "${P}/LISEZ-MOI.txt"
chmod 755 "${P}/installer.sh" "${P}"/serveur/*.sh

# Aucun secret ne doit partir : garde-fou sur les noms de fichiers sensibles.
if find "${P}" \( -name '.env*' -o -name 'deploy.env' -o -name '*.pem' -o -name '*.key' -o -name 'pj-secrets*' \) | grep -q .; then
  echo "❌ Fichier sensible détecté dans le paquet : livraison annulée." >&2
  find "${P}" \( -name '.env*' -o -name 'deploy.env' -o -name '*.pem' -o -name '*.key' -o -name 'pj-secrets*' \) >&2
  exit 1
fi

( cd "${P}" && find . -type f ! -name SHA256SUMS | LC_ALL=C sort | sed 's#^\./##' | while IFS= read -r f; do
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "${f}"; else shasum -a 256 "${f}"; fi
  done > SHA256SUMS )

ZIP="${SORTIE}/${NOM}.zip"
rm -f "${ZIP}"
( cd "${TRAVAIL}" && zip -q -r -X "${ZIP}" "${NOM}" )
if command -v sha256sum >/dev/null 2>&1; then EMPREINTE="$(sha256sum "${ZIP}" | cut -d' ' -f1)"; else EMPREINTE="$(shasum -a 256 "${ZIP}" | cut -d' ' -f1)"; fi
MIGRATIONS="$(find "${P}/migrations" -name '*.sql' | wc -l | tr -d ' ')"

echo ""
echo "✅ Paquet prêt : ${ZIP} ($(du -h "${ZIP}" | cut -f1 | tr -d ' '))"
echo "   Version ${VERSION}, commit ${COMMIT}, Node ${NODE_MAJEUR}, ${MIGRATIONS} migration(s) incluse(s)"
echo "   Empreinte SHA-256 à communiquer à la DSI (par un autre canal que le zip) :"
echo "   ${EMPREINTE}"
