#!/usr/bin/env bash

source /dev/stdin <<<"$FUNCTIONS_FILE_PATH"
color
catch_errors
setting_up_container
network_check
update_os

APP_DIR="/opt/zkteco-biotime-reporting"
DATA_DIR="/var/lib/zkteco-biotime-reporting"
ENV_FILE="/etc/zkteco-biotime-reporting.env"
SERVICE_USER="biotime-reporting"
REPOSITORY="https://github.com/overhang1275/zkteco-biotime-reporting.git"

msg_info "Instalando dependencias del sistema"
$STD apt-get install -y ca-certificates curl git openssl build-essential python3
curl -fsSL https://deb.nodesource.com/setup_24.x -o /tmp/nodesource_setup.sh
bash /tmp/nodesource_setup.sh
rm -f /tmp/nodesource_setup.sh
$STD apt-get install -y nodejs
node --version | grep -Eq '^v24\.'
msg_ok "Node.js 24 instalado"

msg_info "Descargando la aplicación"
if id "$SERVICE_USER" >/dev/null 2>&1; then
  msg_error "El usuario de servicio ya existe; revisa la instalación anterior antes de continuar."
  exit 1
fi
useradd --system --home-dir "$APP_DIR" --create-home --shell /usr/sbin/nologin "$SERVICE_USER"
git clone --depth 1 --branch main --single-branch "$REPOSITORY" "$APP_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 \
  "$DATA_DIR" "$DATA_DIR/database" "$DATA_DIR/assets" "$DATA_DIR/reports" "$DATA_DIR/temp"
msg_ok "Aplicación descargada"

read -r -p "Origen público HTTPS (ej. https://reportes.empresa.mx): " APP_ORIGIN </dev/tty
APP_ORIGIN="$(node "${APP_DIR}/install/validate-app-origin.mjs" "$APP_ORIGIN")"

AUTH_SECRET="$(openssl rand -hex 48)"
SETUP_SECRET="$(openssl rand -hex 48)"
CREDENTIAL_ENCRYPTION_KEY="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')"
cat >"$ENV_FILE" <<EOF
NODE_ENV=production
PORT=3000
DATA_DIR=$DATA_DIR
APP_ORIGIN=$APP_ORIGIN
NEXTAUTH_URL=$APP_ORIGIN
AUTH_SECRET=$AUTH_SECRET
SETUP_SECRET=$SETUP_SECRET
CREDENTIAL_ENCRYPTION_KEY=$CREDENTIAL_ENCRYPTION_KEY
BIOTIME_ALLOW_SUPERUSER_SETUP=false
BIOTIME_ALLOW_PUBLIC_SCHEMA_CREATE_SETUP=false
EOF
chmod 0600 "$ENV_FILE"

msg_info "Compilando e inicializando SQLite"
runuser -u "$SERVICE_USER" -- env \
  NODE_ENV=production PORT=3000 DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
  NEXTAUTH_URL="$APP_ORIGIN" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
  CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm ci --prefix "$APP_DIR" --no-audit --no-fund
runuser -u "$SERVICE_USER" -- env \
  NODE_ENV=production PORT=3000 DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
  NEXTAUTH_URL="$APP_ORIGIN" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
  CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm run build --prefix "$APP_DIR"
runuser -u "$SERVICE_USER" -- env DATA_DIR="$DATA_DIR" npm run db:migrate --prefix "$APP_DIR"
msg_ok "Aplicación compilada y SQLite inicializado"

msg_info "Configurando servicios systemd"
cat >/etc/systemd/system/zkteco-biotime-reporting-app.service <<EOF
[Unit]
Description=ZKTeco BioTime Reporting web app
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/npm run start -- --hostname 0.0.0.0
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0027
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF

cat >/etc/systemd/system/zkteco-biotime-reporting-worker.service <<EOF
[Unit]
Description=ZKTeco BioTime Reporting worker
After=network-online.target zkteco-biotime-reporting-app.service
Wants=network-online.target

[Service]
Type=simple
User=$SERVICE_USER
Group=$SERVICE_USER
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=/usr/bin/npm run worker
Restart=on-failure
RestartSec=5
TimeoutStopSec=30
UMask=0027
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now zkteco-biotime-reporting-app zkteco-biotime-reporting-worker
msg_ok "Servicios web y worker activos"

motd_ssh
customize
cleanup_lxc

echo
echo "Termina de configurar el proxy HTTPS para: $APP_ORIGIN"
echo "Después abre: $APP_ORIGIN/setup"
echo "Consulta el secreto inicial con: grep '^SETUP_SECRET=' $ENV_FILE"
echo "Limita el puerto 3000 para que solo acceda tu proxy HTTPS."
