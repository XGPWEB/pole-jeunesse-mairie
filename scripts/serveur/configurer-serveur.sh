#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Configuration du serveur (à chaque livraison)
#
#  Exécuté SUR LE SERVEUR, en root, avant l'installation de la version :
#    - par deploy.sh depuis le Mac (ssh "bash -s" < ce fichier) ;
#    - par installer.sh du paquet de livraison (zip remis à la DSI).
#  Installe ou met à jour : sauvegarde nocturne de la base (2 h), supervision
#  (toutes les 5 min), contrôle de la copie NAS, configuration msmtp, cron.
#  Ne touche ni à la base ni aux données. Contenu sorti tel quel de deploy.sh.
# ─────────────────────────────────────────────────────────────────────────────
set -e

# Node n'est JAMAIS installé ni mis à jour ici : changer de runtime pendant une
# livraison ferait tourner le retour arrière sur une combinaison jamais
# essayée. La branche de Node du serveur est vérifiée au pré-contrôle et se
# change par scripts/mettre-a-jour-node.sh (PROCEDURE-NODE.md).

# Installer PM2 si absent
if ! command -v pm2 &>/dev/null; then
  echo "Installation de PM2..."
  npm install -g pm2
fi

# Créer les répertoires nécessaires. /opt/pole-jeunesse-admin n'est PAS créé
# ici : c'est le lien vers la version en service, géré par deploy-release.sh.
mkdir -p /opt/backups/pj-db
mkdir -p /opt/scripts

# ── Script de sauvegarde DB ────────────────────────────────────────────────────
cat > /opt/scripts/backup-db.sh << 'BACKUP_SCRIPT'
#!/bin/bash
# Sauvegarde PostgreSQL ET données sur disque — Pôle Jeunesse
#
# Deux archives par passage, dans le même répertoire :
#   pj-AAAAMMJJ-HHMMSS.sql.gz        dump de la base
#   pj-data-AAAAMMJJ-HHMMSS.tar.gz   fichiers écrits sur disque par l'application
#                                    (/opt/pj-shared/data : archives CAF…)
# Jusqu'au 2026-10-07 seule la base était sauvegardée : les archives CAF
# n'existaient qu'en un exemplaire, sur le disque du serveur.
#
# Les chemins se surchargent par variables d'environnement pour les tests
# locaux (scripts/test-backup-db.sh) ; en production les valeurs par défaut
# s'appliquent.
# pipefail est ESSENTIEL : sans lui, l'échec de pg_dump dans le pipe est masqué
# par le code de retour de gzip (toujours 0), ce qui produisait une archive vide
# journalisée « OK », puis la purge supprimait les sauvegardes saines.
set -euo pipefail

LOG="${PJ_BACKUP_LOG:-/var/log/pj-backup.log}"
BACKUP_DIR="${PJ_BACKUP_DIR:-/opt/backups/pj-db}"
MIN_SIZE="${PJ_BACKUP_MIN_SIZE:-100000}"
SECRETS="${PJ_SECRETS:-/opt/pj-secrets.env}"
DATA_DIR="${PJ_DATA_DIR:-/opt/pj-shared/data}"

log() { echo "$(date '+%Y-%m-%d %H:%M') — $*" >> "$LOG"; }

# Signale l'échec au journal de monitoring de l'application (page Monitoring),
# en plus du courriel ci-dessous. Sans secret configuré, ou si l'application
# est arrêtée, cet appel ne fait rien : le courriel reste le canal de secours.
signaler_monitoring() {
  local secret
  secret=$(grep '^INTERNAL_MONITORING_SECRET=' "$SECRETS" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'")
  [ -n "${secret}" ] || return 0
  python3 - "$1" "$2" << 'PYJSON' | curl -s -m 10 -o /dev/null -X POST http://127.0.0.1:3000/api/monitoring/internal-report -H "X-Internal-Secret: ${secret}" -H 'Content-Type: application/json' --data-binary @- || true
import json, sys
print(json.dumps({"type": sys.argv[1], "message": sys.argv[2]}))
PYJSON
}

alerte() {
  log "ÉCHEC — $1"
  signaler_monitoring "Sauvegarde de la base en échec" "$1"
  if command -v msmtp &>/dev/null && [ -f /etc/msmtprc ]; then
    DEST=$(grep '^MAIL_ADMIN=' /opt/pj-smtp.env 2>/dev/null | cut -d= -f2 | tr -d '"' | tr -d "'")
    EXP=$(grep -E '^(MAIL_FROM|SMTP_USER)=' /opt/pj-smtp.env 2>/dev/null | sort | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'")
    if [ -z "$DEST" ]; then
      log "MAIL_ADMIN absent de /opt/pj-smtp.env : alerte non envoyée par courriel"
    else
    {
      echo "To: $DEST"
      echo "From: ${EXP:-$DEST}"
      echo "Subject: [ALERTE] Pole Jeunesse — sauvegarde BDD en echec"
      echo ""
      echo "La sauvegarde de la base a echoue : $1"
      echo "Heure : $(date '+%d/%m/%Y %H:%M')"
      echo ""
      echo "Les sauvegardes existantes N'ONT PAS ete purgees."
    } | msmtp "$DEST" 2>> "$LOG" || true
    fi
  fi
  exit 1
}

if [ -f "$SECRETS" ]; then
  DB_URL=$(grep '^DATABASE_URL=' "$SECRETS" | cut -d= -f2- | tr -d '"' | tr -d "'")
fi
DB_URL="${DB_URL:-postgresql://pj_admin@localhost:5432/pole_jeunesse}"

STAMP="$(date +%Y%m%d-%H%M%S)"
FILENAME="pj-$STAMP.sql.gz"
TMP="$BACKUP_DIR/.tmp-$FILENAME"

pg_dump "$DB_URL" | gzip > "$TMP" || { rm -f "$TMP"; alerte 'pg_dump ou gzip a echoue'; }

SIZE_BYTES=$(wc -c < "$TMP" 2>/dev/null | tr -d ' ' || echo 0)
[ "$SIZE_BYTES" -gt "$MIN_SIZE" ] || { rm -f "$TMP"; alerte "archive trop petite (${SIZE_BYTES} octets)"; }
gunzip -t "$TMP" 2>/dev/null || { rm -f "$TMP"; alerte 'archive gzip corrompue'; }

mv "$TMP" "$BACKUP_DIR/$FILENAME"
SIZE=$(du -sh "$BACKUP_DIR/$FILENAME" | cut -f1)
log "OK — $FILENAME ($SIZE)"

# ── Données sur disque de l'application ──────────────────────────────────────
# Le dump ci-dessus est déjà en place : un échec ici alerte et s'arrête AVANT
# la purge, sans rien retirer des sauvegardes existantes.
DATA_FILE="pj-data-$STAMP.tar.gz"
if [ -d "$DATA_DIR" ] && [ -n "$(find "$DATA_DIR" -type f -print -quit 2>/dev/null)" ]; then
  DATA_TMP="$BACKUP_DIR/.tmp-$DATA_FILE"
  ERR_TAR="$BACKUP_DIR/.tmp-tar-$STAMP.err"
  # Un répertoire illisible ferait compter (et archiver) moins de fichiers
  # qu'il n'y en a, sans que rien ne le montre : c'est un échec.
  N_SOURCE=$(find "$DATA_DIR" -type f 2>>"$LOG" | wc -l | tr -d ' ') \
    || alerte 'donnees sur disque illisibles en partie (find en erreur) : aucune archive faite'
  # Lisible par root seul : ces fichiers contiennent des données personnelles.
  CODE_TAR=0
  ( umask 077; tar -czf "$DATA_TMP" -C "$(dirname "$DATA_DIR")" "$(basename "$DATA_DIR")" ) 2>"$ERR_TAR" || CODE_TAR=$?
  cat "$ERR_TAR" >> "$LOG" 2>/dev/null || true
  # Seul écart toléré : code 1 parce qu'un fichier a changé pendant la lecture
  # (l'application peut écrire à cet instant). L'archive reste utilisable et
  # elle est contrôlée ci-dessous. Tout autre code ou message est un échec.
  if [ "$CODE_TAR" -eq 1 ] && [ -s "$ERR_TAR" ] && ! grep -qv 'changed as we read it' "$ERR_TAR"; then
    CODE_TAR=0
  fi
  rm -f "$ERR_TAR"
  [ "$CODE_TAR" -eq 0 ] || { rm -f "$DATA_TMP"; alerte "archive des donnees sur disque en echec (tar code $CODE_TAR)"; }
  N_ARCHIVE=$(tar -tzf "$DATA_TMP" 2>/dev/null | grep -vc '/$' || true)
  [ "${N_ARCHIVE:-0}" -ge 1 ] && [ "${N_ARCHIVE:-0}" -ge "$N_SOURCE" ] \
    || { rm -f "$DATA_TMP"; alerte "archive des donnees sur disque incomplete (${N_ARCHIVE:-0} fichier(s) archives pour $N_SOURCE sur disque)"; }
  chmod 600 "$DATA_TMP"
  mv "$DATA_TMP" "$BACKUP_DIR/$DATA_FILE"
  log "OK — $DATA_FILE ($N_ARCHIVE fichier(s), $(du -sh "$BACKUP_DIR/$DATA_FILE" | cut -f1))"
else
  log "donnees sur disque : rien a archiver ($DATA_DIR absent ou vide)"
fi

# Purge UNIQUEMENT apres un dump valide et une archive de donnees aboutie
find "$BACKUP_DIR" -name '*.sql.gz' -mtime +7 -delete
find "$BACKUP_DIR" -name 'pj-data-*.tar.gz' -mtime +7 -delete
COUNT=$(ls -1 "$BACKUP_DIR"/*.sql.gz 2>/dev/null | wc -l | tr -d ' ')
COUNT_DATA=$(ls -1 "$BACKUP_DIR"/pj-data-*.tar.gz 2>/dev/null | wc -l | tr -d ' ')
log "$COUNT sauvegarde(s) de base et $COUNT_DATA archive(s) de donnees conservee(s)"

# ── Copie hors du serveur (facultative) ──────────────────────────────────────
# SAUVEGARDE_COPIE_DIR (dans /opt/pj-secrets.env) : dossier fourni par la DSI,
# monté depuis un autre stockage (partage réseau…). Les archives de la nuit y
# sont copiées puis vérifiées ; 30 jours y sont gardés. Sans ce réglage, rien
# n'est copié : la copie hors serveur est alors à la charge de la sauvegarde de
# la DSI (/opt/backups/pj-db). Un échec de copie alerte, mais les sauvegardes
# locales de la nuit sont déjà faites et ne sont pas touchées.
# « || true » : réglage absent = grep sans résultat, ce n'est pas une erreur
# (set -e et pipefail arrêteraient sinon le script après une sauvegarde réussie).
COPIE_DIR=$(grep '^SAUVEGARDE_COPIE_DIR=' "$SECRETS" 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'" | tr -d '\r' || true)
COPIE_JOURS="${PJ_COPIE_JOURS:-30}"
if [ -n "$COPIE_DIR" ]; then
  [[ "$COPIE_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] || alerte "SAUVEGARDE_COPIE_DIR invalide : copie hors serveur non faite (sauvegardes locales OK)"
  [ -d "$COPIE_DIR" ] && [ -w "$COPIE_DIR" ] || alerte "copie hors serveur impossible : $COPIE_DIR absent, non monte ou non inscriptible (sauvegardes locales OK)"
  for f in "$BACKUP_DIR/$FILENAME" "$BACKUP_DIR/$DATA_FILE"; do
    [ -f "$f" ] || continue
    nom="$(basename "$f")"
    ( umask 077; cp "$f" "$COPIE_DIR/.tmp-$nom" ) 2>>"$LOG" \
      || { rm -f "$COPIE_DIR/.tmp-$nom"; alerte "copie hors serveur en echec pour $nom (sauvegardes locales OK)"; }
    if ! cmp -s "$f" "$COPIE_DIR/.tmp-$nom"; then
      rm -f "$COPIE_DIR/.tmp-$nom"; alerte "copie hors serveur differente de l'original pour $nom (sauvegardes locales OK)"
    fi
    mv "$COPIE_DIR/.tmp-$nom" "$COPIE_DIR/$nom"
  done
  find "$COPIE_DIR" -maxdepth 1 -name 'pj-*.sql.gz' -mtime +"$COPIE_JOURS" -delete 2>>"$LOG" || true
  find "$COPIE_DIR" -maxdepth 1 -name 'pj-data-*.tar.gz' -mtime +"$COPIE_JOURS" -delete 2>>"$LOG" || true
  log "OK — copie hors serveur vers $COPIE_DIR ($(ls -1 "$COPIE_DIR"/pj-*.sql.gz 2>/dev/null | wc -l | tr -d ' ') sauvegarde(s) de base)"
fi
BACKUP_SCRIPT
chmod +x /opt/scripts/backup-db.sh

# ── Script de monitoring ───────────────────────────────────────────────────────
cat > /opt/scripts/check-health.sh << 'MONITOR_SCRIPT'
#!/bin/bash
LOG=/var/log/pj-health.log
# Adresse publique lue à chaque passage (APP_BASE_URL de /opt/pj-secrets.env).
BASE=$(sed -n 's/^APP_BASE_URL=//p' /opt/pj-secrets.env 2>/dev/null | tail -n 1 | tr -d "\"'\r")
if [ -z "$BASE" ]; then
  echo "$(date '+%Y-%m-%d %H:%M') — APP_BASE_URL absente de /opt/pj-secrets.env : contrôle impossible" >> "$LOG"
  exit 1
fi
URL="${BASE}/api/health"
COOLDOWN_FILE=/tmp/pj-alert-sent

# Vérifier l'état
HTTP_CODE=$(curl -sf -o /dev/null -w "%{http_code}" --max-time 10 "$URL" 2>/dev/null || echo "000")

if [ "$HTTP_CODE" = "200" ]; then
  # App up : supprimer le cooldown si présent (prêt pour alerter à nouveau)
  rm -f "$COOLDOWN_FILE"
  exit 0
fi

# App down
echo "$(date '+%Y-%m-%d %H:%M') — ALERTE HTTP $HTTP_CODE" >> "$LOG"

# Anti-spam : une seule alerte toutes les 30 min
if [ -f "$COOLDOWN_FILE" ]; then
  LAST=$(cat "$COOLDOWN_FILE")
  NOW=$(date +%s)
  if [ $((NOW - LAST)) -lt 1800 ]; then exit 0; fi
fi
date +%s > "$COOLDOWN_FILE"

# Envoyer alerte email via msmtp (si disponible)
if command -v msmtp &>/dev/null && [ -f /etc/msmtprc ]; then
  MAIL_DEST=$(grep '^MAIL_ADMIN=' /opt/pj-smtp.env 2>/dev/null | cut -d= -f2 | tr -d '"' | tr -d "'")
  EXP=$(grep -E '^(MAIL_FROM|SMTP_USER)=' /opt/pj-smtp.env 2>/dev/null | sort | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'")
  if [ -z "$MAIL_DEST" ]; then
    echo "$(date '+%Y-%m-%d %H:%M') — MAIL_ADMIN absent de /opt/pj-smtp.env : alerte non envoyée par courriel" >> "$LOG"
  else
  {
    echo "To: $MAIL_DEST"
    echo "From: ${EXP:-$MAIL_DEST}"
    echo "Subject: [ALERTE] Pôle Jeunesse — App inaccessible (HTTP $HTTP_CODE)"
    echo ""
    echo "Le serveur Pôle Jeunesse ne répond pas."
    echo "URL: $URL"
    echo "Code HTTP: $HTTP_CODE"
    echo "Heure: $(date '+%d/%m/%Y %H:%M')"
    echo ""
    echo "Vérifiez sur le serveur : pm2 status"
  } | msmtp "$MAIL_DEST" 2>> "$LOG" || true
  fi
fi
MONITOR_SCRIPT
chmod +x /opt/scripts/check-health.sh

# ── Script de surveillance de la copie NAS ────────────────────────────────────
# L'acces au module rsync pj-backups est restreint a la plage IP de la box.
# Celle-ci etant dynamique, un changement hors plage couperait la copie
# hors-site SANS SIGNAL. Ce controle transforme la panne silencieuse en alerte.
cat > /opt/scripts/check-nas-pull.sh << 'NAS_SCRIPT'
#!/bin/bash
set -uo pipefail
LOG=/var/log/pj-nas-pull.log
RSYNCD_LOG=/var/log/rsyncd.log
SEUIL_HEURES=36
COOLDOWN=/tmp/pj-nas-alert-sent

log() { echo "$(date '+%Y-%m-%d %H:%M') — $*" >> "$LOG"; }
[ -f "$RSYNCD_LOG" ] || { log 'rsyncd.log introuvable'; exit 1; }

DERNIER=$(grep 'rsync on pj-backups' "$RSYNCD_LOG" 2>/dev/null | tail -1 | awk '{print $1" "$2}')
if [ -z "$DERNIER" ]; then
  MSG='aucun pull du NAS trouve dans le journal'
else
  TS=$(date -d "$(echo "$DERNIER" | tr '/' '-')" +%s 2>/dev/null || echo 0)
  HEURES=$(( ($(date +%s) - TS) / 3600 ))
  if [ "$HEURES" -le "$SEUIL_HEURES" ]; then
    log "OK — dernier pull il y a ${HEURES}h"; rm -f "$COOLDOWN"; exit 0
  fi
  MSG="aucun pull du NAS depuis ${HEURES}h (dernier : $DERNIER)"
fi

log "ALERTE — $MSG"
if [ -f "$COOLDOWN" ]; then
  LAST=$(cat "$COOLDOWN"); [ $(( $(date +%s) - LAST )) -lt 86400 ] && exit 0
fi
date +%s > "$COOLDOWN"

# Même signalement que la sauvegarde : journal de monitoring de l'application,
# en plus du courriel (sans effet si le secret n'est pas configuré).
MON_SECRET=$(grep '^INTERNAL_MONITORING_SECRET=' /opt/pj-secrets.env 2>/dev/null | tail -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'")
if [ -n "${MON_SECRET}" ]; then
  python3 - "$MSG" << 'PYJSON' | curl -s -m 10 -o /dev/null -X POST http://127.0.0.1:3000/api/monitoring/internal-report -H "X-Internal-Secret: ${MON_SECRET}" -H 'Content-Type: application/json' --data-binary @- || true
import json, sys
print(json.dumps({"type": "Copie NAS interrompue", "message": sys.argv[1]}))
PYJSON
fi

if command -v msmtp &>/dev/null && [ -f /etc/msmtprc ]; then
  DEST=$(grep '^MAIL_ADMIN=' /opt/pj-smtp.env 2>/dev/null | cut -d= -f2 | tr -d '"' | tr -d "'")
  EXP=$(grep -E '^(MAIL_FROM|SMTP_USER)=' /opt/pj-smtp.env 2>/dev/null | sort | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'")
  if [ -z "$DEST" ]; then
    log 'MAIL_ADMIN absent de /opt/pj-smtp.env : alerte non envoyée par courriel'
  else
  {
    echo "To: $DEST"
    echo "From: ${EXP:-$DEST}"
    echo 'Subject: [ALERTE] Sauvegarde NAS interrompue'
    echo ''
    echo "La copie hors-site ne se fait plus : $MSG"
    echo ''
    echo 'Cause probable : l IP publique de la box a change et n est plus'
    echo 'dans la plage autorisee (hosts allow) du module rsync pj-backups.'
    echo 'Ajuster /etc/rsyncd.conf puis : systemctl restart rsync'
  } | msmtp "$DEST" 2>> "$LOG" || true
  fi
fi
NAS_SCRIPT
chmod +x /opt/scripts/check-nas-pull.sh

# ── Configurer msmtp pour les alertes email ────────────────────────────────────
if [ -f /opt/pj-smtp.env ]; then
  python3 - << 'MSMTP_PY'
import os, re
try:
    env = {}
    with open('/opt/pj-smtp.env', 'r') as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line: continue
            k, _, v = line.partition('=')
            env[k.strip()] = v.strip().strip('"').strip("'")
    if not env.get('SMTP_HOST'): raise ValueError('SMTP_HOST manquant')
    tls_starttls = 'on' if env.get('SMTP_SECURE', 'false').lower() != 'true' else 'off'
    tls_on = 'on' if env.get('SMTP_SECURE', 'false').lower() == 'true' else 'off'
    # La directive `from` de msmtp attend une ADRESSE NUE. MAIL_FROM est au
    # format d'affichage ("Pôle Jeunesse Nogent <x@y.fr>") : le passer tel quel
    # faisait rejeter TOUS les envois par le serveur SMTP (501), donc toutes les
    # alertes de supervision échouaient silencieusement. Le nom d'affichage doit
    # figurer dans l'en-tête From: du message, pas dans l'enveloppe SMTP.
    import re as _re
    _mail_from = env.get('MAIL_FROM', '') or env.get('SMTP_USER', '')
    _m = _re.search(r'<([^>]+)>', _mail_from)
    envelope_from = _m.group(1) if _m else _mail_from.strip()
    cfg = f"""account default
host {env.get('SMTP_HOST', 'smtp.gmail.com')}
port {env.get('SMTP_PORT', '587')}
tls {tls_on}
tls_starttls {tls_starttls}
auth on
user {env.get('SMTP_USER', '')}
password {env.get('SMTP_PASS', '')}
from {envelope_from}
logfile /var/log/msmtp.log
"""
    with open('/etc/msmtprc', 'w') as f: f.write(cfg)
    os.chmod('/etc/msmtprc', 0o600)
    print('  📧 msmtp configuré')
except Exception as e:
    print(f'  ⚠️  msmtp non configuré : {e}')
MSMTP_PY
  # Installer msmtp si absent
  if ! command -v msmtp &>/dev/null; then
    apt-get install -y msmtp -qq 2>/dev/null && echo '  📦 msmtp installé' || true
  fi
fi

# ── Enregistrer les cron jobs ─────────────────────────────────────────────────
# Backup DB à 2h chaque nuit
(crontab -l 2>/dev/null | grep -v 'backup-db.sh'; echo "0 2 * * * /opt/scripts/backup-db.sh") | crontab -
# Health check toutes les 5 minutes
(crontab -l 2>/dev/null | grep -v 'check-health.sh'; echo "*/5 * * * * /opt/scripts/check-health.sh") | crontab -
# Controle quotidien de la copie NAS (apres le pull de 1h) — seulement si ce
# serveur est configuré pour qu'un NAS vienne chercher les sauvegardes (module
# rsync [pj-backups]). Sans NAS (serveur de la mairie : la copie hors serveur
# est faite par la DSI), le contrôle n'aurait rien à vérifier : il est retiré.
if grep -qs '^\[pj-backups\]' /etc/rsyncd.conf; then
  (crontab -l 2>/dev/null | grep -v 'check-nas-pull.sh'; echo "30 9 * * * /opt/scripts/check-nas-pull.sh") | crontab -
  echo "  ⏰ Cron jobs configurés (backup 2h, monitoring /5min, contrôle copie NAS 9h30)"
else
  (crontab -l 2>/dev/null | grep -v 'check-nas-pull.sh') | crontab - || true
  echo "  ⏰ Cron jobs configurés (backup 2h, monitoring /5min) — pas de NAS : contrôle de copie NAS non installé"
fi

echo "VPS prêt."
