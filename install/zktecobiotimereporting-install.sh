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
RESUMING_INSTALL="false"
if id "$SERVICE_USER" >/dev/null 2>&1; then
  if [[ -d "$APP_DIR/.git" && -f "$ENV_FILE" ]] \
    && ! systemctl cat zkteco-biotime-reporting-app >/dev/null 2>&1 \
    && ! systemctl cat zkteco-biotime-reporting-worker >/dev/null 2>&1; then
    msg_info "Reanudando la instalación incompleta; se conserva su configuración."
    RESUMING_INSTALL="true"
    if [[ -n "$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" status --porcelain --untracked-files=no)" ]]; then
      msg_error "Hay cambios locales en el código; no se sobrescribirán."
      exit 1
    fi
    git -c safe.directory="$APP_DIR" -C "$APP_DIR" fetch --depth=1 origin +main:refs/remotes/origin/main
    git -c safe.directory="$APP_DIR" -C "$APP_DIR" reset --hard origin/main
  else
    msg_error "Ya existe una instalación completa o incompleta no reconocida. Para instalaciones completas usa install/update-zktecobiotimereporting.sh."
    exit 1
  fi
else
  if [[ -e "$APP_DIR" ]]; then
    msg_error "Existe $APP_DIR sin el usuario de servicio; no se modificará."
    exit 1
  fi
  useradd --system --user-group --home-dir "$APP_DIR" --no-create-home --shell /usr/sbin/nologin "$SERVICE_USER"
  git clone --depth 1 --branch main --single-branch "$REPOSITORY" "$APP_DIR"
fi
APP_REVISION="$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" rev-parse --short=12 HEAD)"
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0750 \
  "$DATA_DIR" "$DATA_DIR/database" "$DATA_DIR/assets" "$DATA_DIR/reports" "$DATA_DIR/temp"
for component in button badge card field input; do
  if ! runuser -u "$SERVICE_USER" -- test -r "$APP_DIR/src/components/ui/$component.tsx"; then
    msg_error "El checkout $APP_REVISION está incompleto: falta src/components/ui/$component.tsx"
    exit 1
  fi
done
msg_ok "Aplicación descargada (revisión $APP_REVISION; componentes shadcn verificados)"

if [[ "$RESUMING_INSTALL" == true ]]; then
  [[ "$(stat -c '%a' "$ENV_FILE")" == 600 ]] || chmod 0600 "$ENV_FILE"
  set -a
  . "$ENV_FILE"
  set +a
  ALLOW_SUPERUSER="${BIOTIME_ALLOW_SUPERUSER:-false}"
else
  read -r -p "Origen público HTTPS (ej. https://reportes.empresa.mx): " APP_ORIGIN </dev/tty
  ALLOW_SUPERUSER="false"
  read -r -p "¿La aplicación usará una cuenta superusuario de BioTime? [s/N]: " SUPERUSER_ANSWER </dev/tty
  if [[ "$SUPERUSER_ANSWER" =~ ^[sS]([iI])?$ ]]; then
    ALLOW_SUPERUSER="true"
  fi
fi
APP_ORIGIN="$(node "${APP_DIR}/install/validate-app-origin.mjs" "$APP_ORIGIN")"

if [[ "$RESUMING_INSTALL" != true ]]; then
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
BIOTIME_ALLOW_SUPERUSER=$ALLOW_SUPERUSER
BIOTIME_ALLOW_PUBLIC_SCHEMA_CREATE_SETUP=false
EOF
  chmod 0600 "$ENV_FILE"
fi

msg_info "Compilando e inicializando SQLite"
runuser -u "$SERVICE_USER" -- env \
  NODE_ENV=production PORT=3000 DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
  NEXTAUTH_URL="$APP_ORIGIN" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
  CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm ci --include=dev --prefix "$APP_DIR" --no-audit --no-fund
$STD runuser -u "$SERVICE_USER" -- env \
  NODE_ENV=production PORT=3000 DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
  NEXTAUTH_URL="$APP_ORIGIN" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
  CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm run build --prefix "$APP_DIR"
runuser -u "$SERVICE_USER" -- env DATA_DIR="$DATA_DIR" npm run db:migrate --prefix "$APP_DIR"
msg_ok "Aplicación compilada y SQLite inicializado"

msg_info "Configurando servicios systemd"
APP_DIR="$APP_DIR" SERVICE_USER="$SERVICE_USER" ENV_FILE="$ENV_FILE" bash "$APP_DIR/install/configure-systemd.sh"
msg_ok "Servicios web y worker activos"

motd_ssh
customize
cleanup_lxc

echo
echo "Termina de configurar el proxy HTTPS para: $APP_ORIGIN"
echo "Después abre: $APP_ORIGIN/setup"
echo "Consulta el secreto inicial con: grep '^SETUP_SECRET=' $ENV_FILE"
echo "Limita el puerto 3000 para que solo acceda tu proxy HTTPS."
