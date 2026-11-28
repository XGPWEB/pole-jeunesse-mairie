#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Installation d'une version, à partir du paquet de livraison
#
#  À lancer SUR LE SERVEUR, en root, depuis le dossier décompressé du zip :
#
#    sudo bash installer.sh --simulation   # contrôles seuls, rien n'est modifié
#    sudo bash installer.sh                # installation
#    sudo bash installer.sh --retour-arriere   # revenir à la version précédente
#
#  Étapes de l'installation (chacune arrête tout en cas de problème) :
#    1. intégrité du paquet (SHA256SUMS) et outils du serveur (Node, PM2, psql…) ;
#    2. réglages du serveur (/opt/pj-secrets.env) ;
#    3. SAUVEGARDE de la base, juste avant toute modification ;
#    4. migrations de la base (ajouts seulement : les saisies sont conservées) ;
#    5. contrôle du schéma attendu par la nouvelle version ;
#    6. configuration du serveur (sauvegarde nocturne, supervision, msmtp) ;
#    7. installation de la nouvelle version À CÔTÉ de l'actuelle, vérification,
#       bascule — retour AUTOMATIQUE à la version précédente si elle ne répond pas ;
#    8. configuration Nginx (rétablie si refusée par nginx -t).
#
#  Les données saisies (base PostgreSQL, /opt/pj-shared/data) et les réglages
#  (/opt/pj-secrets.env, /opt/pj-smtp.env) ne sont jamais remplacés.
#  Journal complet : /var/log/pj-livraisons.log
#
#  Codes de sortie : 0 version installée et vérifiée ; 1 arrêt AVANT toute
#  bascule (la version en service n'a pas changé) ; 2 nouvelle version
#  défaillante, retour arrière automatique réussi ; 3 intervention requise.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MODE="${1:-}"
case "${MODE}" in ""|--simulation|--retour-arriere) ;;
  *) echo "Usage : sudo bash installer.sh [--simulation | --retour-arriere]" >&2; exit 1 ;; esac

SECRETS="${PJ_SECRETS:-/opt/pj-secrets.env}"
JOURNAL="${PJ_JOURNAL_LIVRAISONS:-/var/log/pj-livraisons.log}"
S="${ICI}/serveur"

[ "$(id -u)" -eq 0 ] || { echo "❌ À lancer en root : sudo bash installer.sh ${MODE}" >&2; exit 1; }

# Tout ce qui s'affiche est aussi écrit dans le journal des livraisons : le
# script se relance lui-même à travers tee (de façon synchrone : chaque message
# est écrit avant la fin, et le code de sortie est conservé).
if [ -z "${PJ_INSTALLER_JOURNALISE:-}" ]; then
  touch "${JOURNAL}" 2>/dev/null && chmod 600 "${JOURNAL}" 2>/dev/null
  PJ_INSTALLER_JOURNALISE=1 bash "${BASH_SOURCE[0]}" "$@" 2>&1 | tee -a "${JOURNAL}"
  exit "${PIPESTATUS[0]}"
fi

lire() { grep -E "^$1=" "${ICI}/VERSION" | head -n 1 | cut -d= -f2-; }
VERSION="$(lire version)"; COMMIT="$(lire commit)"; NODE_MAJEUR="$(lire node)"

titre() { echo ""; echo "── $* ──"; }
arret() { # arret <code> <message…>
  local code="$1"; shift
  echo ""; for l in "$@"; do echo "❌ ${l}"; done
  [ "${code}" -ne 1 ] || echo "   La version en service n'a pas été modifiée."
  echo "   Journal : ${JOURNAL}"
  exit "${code}"
}

echo ""
echo "════════════════════════════════════════════════════════════"
echo "  Pôle Jeunesse ${VERSION:-?} (commit ${COMMIT:-?}) — $(date '+%d/%m/%Y %H:%M')"
case "${MODE}" in
  --simulation)     echo "  SIMULATION : contrôles seuls, rien n'est modifié" ;;
  --retour-arriere) echo "  RETOUR ARRIÈRE vers la version précédente" ;;
  *)                echo "  INSTALLATION" ;;
esac
echo "════════════════════════════════════════════════════════════"

# ── Retour arrière : la version précédente, conservée sur le serveur ─────────
if [ "${MODE}" = "--retour-arriere" ]; then
  bash "${S}/deploy-release.sh" --retour-arriere; CODE=$?
  case "${CODE}" in
    0) echo ""; echo "✅ Version précédente en service et vérifiée."
       echo "   La base n'est pas modifiée par un retour arrière (les migrations ne font qu'ajouter)." ;;
    1) arret 1 "Retour arrière non effectué (voir ci-dessus)." ;;
    *) arret 3 "Retour arrière non confirmé : intervention requise (pm2 status ; ls -l /opt/pole-jeunesse-admin /opt/pj-releases)." ;;
  esac
  exit 0
fi

# ── 1. Paquet et serveur ──────────────────────────────────────────────────────
titre "1. Paquet et outils du serveur"
[[ "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && [ -n "${COMMIT}" ] && [ -n "${NODE_MAJEUR}" ] \
  || arret 1 "Fichier VERSION du paquet absent ou invalide."
command -v sha256sum >/dev/null 2>&1 || arret 1 "sha256sum introuvable (paquet coreutils)."
( cd "${ICI}" && sha256sum --quiet -c SHA256SUMS ) || arret 1 "Paquet incomplet ou modifié : SHA256SUMS ne correspond pas." \
  "Retélécharger le zip et vérifier son empreinte avec celle communiquée à part."
echo "  ✅ Paquet intact (SHA256SUMS)"
MANQUE=""
for outil in node pm2 psql pg_dump pg_restore curl tar; do
  command -v "${outil}" >/dev/null 2>&1 || MANQUE="${MANQUE} ${outil}"
done
[ -z "${MANQUE}" ] || arret 1 "Outils manquants sur le serveur :${MANQUE}" "Voir MIGRATION-SERVEUR-MAIRIE.md, section « Préparer le serveur »."
NODE_SERVEUR="$(node --version 2>/dev/null)"
[ "${NODE_SERVEUR%%.*}" = "v${NODE_MAJEUR}" ] \
  || arret 1 "Node du serveur : ${NODE_SERVEUR:-absent} ; cette version demande Node ${NODE_MAJEUR}." \
       "Mettre Node à jour séparément, avant la livraison (PROCEDURE-NODE.md)."
echo "  ✅ Node ${NODE_SERVEUR}, PM2, client PostgreSQL présents"
command -v nginx >/dev/null 2>&1 || echo "  ⚠️  Nginx absent : la configuration du site web ne sera pas posée."

# ── 2. Réglages ───────────────────────────────────────────────────────────────
titre "2. Réglages du serveur (${SECRETS})"
bash "${S}/check-deploy-secrets.sh" "${SECRETS}" || arret 1 "Réglages incomplets ou invalides dans ${SECRETS}."

# ── Simulation : ce qui serait fait ───────────────────────────────────────────
if [ "${MODE}" = "--simulation" ]; then
  titre "Migrations qui seraient appliquées"
  bash "${S}/appliquer-migrations.sh" "${ICI}/migrations" "${SECRETS}" --simulation || arret 1 "Contrôle des migrations impossible."
  titre "Schéma actuel"
  if bash "${S}/check-deploy-schema.sh" "${SECRETS}"; then :; else
    echo "  ℹ️  Normal si des migrations sont listées ci-dessus : elles seront appliquées avant ce contrôle."
  fi
  echo ""
  echo "✅ Simulation terminée : rien n'a été modifié. Pour installer : sudo bash installer.sh"
  exit 0
fi

# ── 3. Sauvegarde ─────────────────────────────────────────────────────────────
titre "3. Sauvegarde de la base"
bash "${S}/sauvegarder-avant-livraison.sh" "${VERSION}" "${SECRETS}" || arret 1 "Sauvegarde impossible : installation arrêtée avant toute modification."

# ── 4. Migrations ─────────────────────────────────────────────────────────────
titre "4. Migrations de la base"
bash "${S}/appliquer-migrations.sh" "${ICI}/migrations" "${SECRETS}" \
  || arret 1 "Migration en erreur : la migration fautive n'a pas été appliquée." \
       "Les migrations précédentes, s'il y en a, sont appliquées ; la version actuelle continue de fonctionner avec elles." \
       "Transmettre le journal au développeur."

# ── 5. Schéma ─────────────────────────────────────────────────────────────────
titre "5. Schéma attendu par la version ${VERSION}"
bash "${S}/check-deploy-schema.sh" "${SECRETS}" || arret 1 "Schéma de la base incompatible avec cette version."

# ── 6. Configuration du serveur ───────────────────────────────────────────────
titre "6. Configuration du serveur (sauvegardes, supervision)"
bash "${S}/configurer-serveur.sh" || arret 1 "Configuration du serveur en échec."

# ── 7. Installation et bascule ────────────────────────────────────────────────
titre "7. Installation de la version ${VERSION}"
PJ_TMP="${ICI}/application" bash "${S}/deploy-release.sh" "${VERSION}" "${COMMIT}"; CODE=$?
case "${CODE}" in
  0) ;;
  1) arret 1 "Installation annulée avant la bascule." ;;
  2) echo ""
     echo "❌ La version ${VERSION} n'a pas démarré correctement : la version précédente a été remise en service automatiquement."
     echo "   Le site fonctionne. Transmettre le journal au développeur : ${JOURNAL}"
     exit 2 ;;
  *) arret 3 "INTERVENTION REQUISE : ni la nouvelle version ni la précédente n'ont pu être confirmées." \
       "Vérifier : pm2 status ; ls -l /opt/pole-jeunesse-admin /opt/pj-releases" ;;
esac

# ── 8. Nginx ──────────────────────────────────────────────────────────────────
titre "8. Configuration du site web (Nginx)"
if command -v nginx >/dev/null 2>&1; then
  bash "${S}/configurer-nginx.sh" || echo "  ⚠️  Configuration Nginx refusée : la précédente a été conservée (voir ci-dessus). L'application est installée."
fi

ADRESSE="$(sed -n 's/^APP_BASE_URL=//p' "${SECRETS}" | tail -n 1 | tr -d "\"'\r")"
echo ""
echo "════════════════════════════════════════════════════════════"
echo "  ✅ Pôle Jeunesse ${VERSION} installé et vérifié"
echo "     Site : ${ADRESSE}"
echo "     Retour arrière si besoin : sudo bash installer.sh --retour-arriere"
echo "════════════════════════════════════════════════════════════"
exit 0
