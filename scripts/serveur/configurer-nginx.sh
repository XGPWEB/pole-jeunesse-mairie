#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Pôle Jeunesse — Configuration Nginx et PM2 (après l'installation)
#
#  Exécuté SUR LE SERVEUR, en root, une fois la nouvelle version en service :
#    - par deploy.sh depuis le Mac (ssh "bash -s" < ce fichier) ;
#    - par installer.sh du paquet de livraison (zip remis à la DSI).
#  Domaine et certificat lus dans /opt/pj-secrets.env (APP_BASE_URL,
#  SSL_CERTIFICAT / SSL_CLE). Configuration précédente rétablie si nginx -t
#  refuse la nouvelle. Contenu sorti tel quel de deploy.sh.
# ─────────────────────────────────────────────────────────────────────────────
set -e

# Redémarrage automatique de PM2 au démarrage du serveur
pm2 startup systemd -u root --hp /root 2>/dev/null | tail -1 | bash 2>/dev/null || true

# Configurer Nginx — conserver la config SSL si elle existe déjà
if command -v nginx &>/dev/null; then
  # Domaine du site, tiré de APP_BASE_URL (déjà validée par check-deploy-secrets.sh ;
  # revalidée ici car il est injecté dans la configuration Nginx).
  APP_BASE_URL=$(sed -n 's/^APP_BASE_URL=//p' /opt/pj-secrets.env | tail -n 1 | tr -d "\"'\r")
  DOMAINE="${APP_BASE_URL#https://}"
  if ! [[ "$DOMAINE" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
    echo "APP_BASE_URL invalide dans /opt/pj-secrets.env : configuration Nginx non modifiée" >&2
    exit 1
  fi
  # Certificat : celui fourni par la mairie si SSL_CERTIFICAT et SSL_CLE sont
  # renseignés dans /opt/pj-secrets.env (chemins absolus, contrôlés par
  # check-deploy-secrets.sh), sinon celui de Let's Encrypt pour le domaine.
  SSL_CERTIFICAT=$(sed -n 's/^SSL_CERTIFICAT=//p' /opt/pj-secrets.env | tail -n 1 | tr -d "\"'\r")
  SSL_CLE=$(sed -n 's/^SSL_CLE=//p' /opt/pj-secrets.env | tail -n 1 | tr -d "\"'\r")
  if [ -n "$SSL_CERTIFICAT" ] || [ -n "$SSL_CLE" ]; then
    for chemin in "$SSL_CERTIFICAT" "$SSL_CLE"; do
      if ! [[ "$chemin" =~ ^/[A-Za-z0-9._/-]+$ ]] || [ ! -r "$chemin" ]; then
        echo "SSL_CERTIFICAT / SSL_CLE invalides ou illisibles : configuration Nginx non modifiée" >&2
        exit 1
      fi
    done
    ORIGINE_CERT="certificat fourni"
  else
    SSL_CERTIFICAT="/etc/letsencrypt/live/$DOMAINE/fullchain.pem"
    SSL_CLE="/etc/letsencrypt/live/$DOMAINE/privkey.pem"
    ORIGINE_CERT="Let's Encrypt"
  fi
  # Options TLS de certbot si elles existent, sinon réglages équivalents.
  if [ -f /etc/letsencrypt/options-ssl-nginx.conf ] && [ -f /etc/letsencrypt/ssl-dhparams.pem ]; then
    MARQUE_RETIREE="__TLS_INTEGRE__"; MARQUE_GARDEE="__TLS_CERTBOT__"
  else
    MARQUE_RETIREE="__TLS_CERTBOT__"; MARQUE_GARDEE="__TLS_INTEGRE__"
  fi
  CONF=/etc/nginx/sites-available/pole-jeunesse
  # Copie de la configuration en place : rétablie si la nouvelle est refusée par nginx -t.
  [ -f "$CONF" ] && cp -p "$CONF" "$CONF.precedente"
  # Ne réécrire la config QUE si le certificat existe
  if [ -f "$SSL_CERTIFICAT" ]; then
    cat > /etc/nginx/sites-available/pole-jeunesse << 'NGINX_EOF'
# HTTP — tout redirect vers https://__DOMAINE__ (y compris accès par IP)
server {
    listen 80 default_server;
    server_name _;
    return 301 https://__DOMAINE__$request_uri;
}

# HTTPS — catch-all : redirige les accès par IP vers le domaine
server {
    listen 443 ssl http2 default_server;
    server_name _;

    ssl_certificate __CERTIFICAT__;
    ssl_certificate_key __CLE__;
    include /etc/letsencrypt/options-ssl-nginx.conf; # __TLS_CERTBOT__
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem; # __TLS_CERTBOT__
    ssl_protocols TLSv1.2 TLSv1.3; # __TLS_INTEGRE__
    ssl_prefer_server_ciphers off; # __TLS_INTEGRE__
    ssl_session_cache shared:pj_ssl:10m; # __TLS_INTEGRE__
    ssl_session_timeout 1d; # __TLS_INTEGRE__
    ssl_session_tickets off; # __TLS_INTEGRE__

    return 301 https://__DOMAINE__$request_uri;
}

# HTTPS — domaine principal
server {
    listen 443 ssl http2;
    server_name __DOMAINE__ www.__DOMAINE__;

    ssl_certificate __CERTIFICAT__;
    ssl_certificate_key __CLE__;
    include /etc/letsencrypt/options-ssl-nginx.conf; # __TLS_CERTBOT__
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem; # __TLS_CERTBOT__
    ssl_protocols TLSv1.2 TLSv1.3; # __TLS_INTEGRE__
    ssl_prefer_server_ciphers off; # __TLS_INTEGRE__
    ssl_session_cache shared:pj_ssl:10m; # __TLS_INTEGRE__
    ssl_session_timeout 1d; # __TLS_INTEGRE__
    ssl_session_tickets off; # __TLS_INTEGRE__

    client_max_body_size 10M;

    # ── Headers de sécurité ───────────────────────────────────────────────────
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;
    add_header X-Frame-Options "DENY" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header Permissions-Policy "geolocation=(), microphone=(), camera=(), payment=()" always;

    # ── Applications tierces hébergées sur ce domaine (ex : LE HUB sous /lehub) ─
    # Chaque app pose son propre fichier dans /etc/nginx/extra-locations/.
    # Ce deploy.sh réécrit le présent fichier à chaque déploiement, MAIS ne touche
    # jamais au contenu de extra-locations/ : les autres apps sont donc protégées.
    # Le joker *.conf est volontaire — nginx tolère qu'aucun fichier ne corresponde.
    include /etc/nginx/extra-locations/*.conf;

    # Servir les fichiers statiques du dossier public/ directement (Next.js standalone ne les sert pas)
    location ~* \.(png|jpg|jpeg|gif|ico|svg|webp|woff|woff2|ttf|eot|otf)$ {
        root /opt/pole-jeunesse-admin/apps/admin/public;
        try_files $uri @nextjs;
        expires 30d;
        add_header Cache-Control "public, max-age=2592000";
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header x-middleware-subrequest "";
        proxy_cache_bypass $http_upgrade;
    }

    location @nextjs {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header x-middleware-subrequest "";
    }
}
NGINX_EOF
    # Le gabarit ci-dessus est entre apostrophes (aucune variable développée,
    # les $uri/$host restent pour Nginx) : on y place le domaine ensuite.
    # « | » comme séparateur : les chemins contiennent des « / » (caractères
    # contrôlés plus haut, aucun « | » possible).
    sed -i -e "s|__DOMAINE__|${DOMAINE}|g" -e "s|__CERTIFICAT__|${SSL_CERTIFICAT}|g" -e "s|__CLE__|${SSL_CLE}|g" \
      -e "/# ${MARQUE_RETIREE}\$/d" -e "s| # ${MARQUE_GARDEE}\$||" "$CONF"
    echo "Config Nginx HTTPS pour ${DOMAINE} (${ORIGINE_CERT}) ✅"
  else
    # Pas de certificat → config HTTP basique (premier déploiement, avant certbot
    # ou avant l'installation du certificat de la mairie)
    cat > /etc/nginx/sites-available/pole-jeunesse << 'NGINX_EOF'
server {
    listen 80;
    server_name _;
    client_max_body_size 10M;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
NGINX_EOF
    echo "Config Nginx HTTP appliquée (SSL non détecté) ✅"
  fi

  ln -sf /etc/nginx/sites-available/pole-jeunesse /etc/nginx/sites-enabled/pole-jeunesse
  rm -f /etc/nginx/sites-enabled/default 2>/dev/null || true
  if nginx -t; then
    systemctl reload nginx
    rm -f "$CONF.precedente"
  else
    echo "nginx -t refuse la nouvelle configuration : la précédente est rétablie" >&2
    if [ -f "$CONF.precedente" ]; then mv -f "$CONF.precedente" "$CONF"; else rm -f "$CONF"; fi
    exit 1
  fi
fi

# Nettoyer
rm -f /tmp/pj-admin-deploy.tar.gz /tmp/pj-admin-static.tar.gz /tmp/pj-admin-data.tar.gz

echo ""
echo "=== Status PM2 ==="
pm2 status

