#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Préparation du PREMIER compte administrateur (sur le Mac)
#
#  Pour une installation sur une base VIDE (nouveau serveur) : la DSI crée la
#  base avec serveur/initialiser-base-neuve.sh, qui a besoin d'un compte
#  administrateur pour que quelqu'un puisse se connecter.
#
#  Ce script demande identifiant, prénom, nom, e-mail et mot de passe (saisi
#  masqué, deux fois), et écrit livraisons/premier-admin-<identifiant>.txt.
#  Le mot de passe est haché ICI (bcrypt, comme l'application) : le fichier ne
#  contient QUE le hash, jamais le mot de passe. La DSI ne le connaît donc
#  jamais. Le fichier reste à transmettre par un canal interne (ticket), et à
#  supprimer après usage.
#
#  Usage : bash scripts/preparer-premier-admin.sh
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

RACINE="$(cd "$(dirname "$0")/.." && pwd)"
SORTIE="${PJ_SORTIE_PREMIER_ADMIN:-${RACINE}/livraisons}"  # surchargé par les tests

demander() {  # demander <question> <défaut> <regex> <message d'erreur>
  local reponse
  while true; do
    read -rp "$1${2:+ [$2]} : " reponse
    reponse="${reponse:-$2}"
    if [[ "${reponse}" =~ $3 ]]; then printf '%s' "${reponse}"; return; fi
    echo "  ⚠️  $4" >&2
  done
}

echo "Premier compte administrateur du Pôle Jeunesse"
echo "(le mot de passe ne quitte pas ce Mac : seul son hash est écrit)"
echo ""
IDENTIFIANT="$(demander "Identifiant de connexion" "xavier.gerinette" '^[A-Za-z0-9._-]{3,60}$' "lettres, chiffres, point, tiret ; 3 à 60 caractères")"
PRENOM="$(demander "Prénom" "Xavier" "^[^=[:cntrl:]]{1,120}$" "60 caractères au plus")"
NOM="$(demander "Nom" "GERINETTE" "^[^=[:cntrl:]]{1,120}$" "60 caractères au plus")"
EMAIL="$(demander "E-mail (mot de passe oublié, alertes)" "x.gerinette@ville-nogentsurmarne.fr" '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' "adresse e-mail invalide")"

while true; do
  read -rsp "Mot de passe (12 caractères minimum) : " P1; echo
  read -rsp "Confirmez : " P2; echo
  if [ "${P1}" != "${P2}" ]; then echo "  ⚠️  Les deux saisies diffèrent." >&2; continue; fi
  if [ "${#P1}" -lt 12 ]; then echo "  ⚠️  12 caractères minimum." >&2; continue; fi
  break
done

HASH="$(cd "${RACINE}" && P="${P1}" node -e "process.stdout.write(require('bcryptjs').hashSync(process.env.P, 10))")"
unset P1 P2
FORMAT_HASH='^\$2[aby]\$10\$[./A-Za-z0-9]{53}$'
[[ "${HASH}" =~ ${FORMAT_HASH} ]] || { echo "❌ Hash inattendu, abandon." >&2; exit 1; }

mkdir -p "${SORTIE}"
FICHIER="${SORTIE}/premier-admin-${IDENTIFIANT}.txt"
( umask 077
  {
    echo "# Pôle Jeunesse — premier compte administrateur, préparé le $(date '+%d/%m/%Y')"
    echo "# À utiliser une seule fois : sudo bash serveur/initialiser-base-neuve.sh <ce fichier>"
    echo "# Ne contient pas le mot de passe (hash bcrypt seulement). À supprimer après usage."
    echo "identifiant=${IDENTIFIANT}"
    echo "prenom=${PRENOM}"
    echo "nom=${NOM}"
    echo "email=${EMAIL}"
    echo "hash=${HASH}"
  } > "${FICHIER}" )

echo ""
echo "✅ Fichier prêt : ${FICHIER}"
echo "   À joindre au ticket de la DSI avec le zip de la version, pour la première installation."
echo "   Connexion ensuite avec l'identifiant « ${IDENTIFIANT} » et ce mot de passe."
