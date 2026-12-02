#!/usr/bin/env bash
set -Eeuo pipefail

APP_DIR="/opt/zkteco-biotime-reporting"
EXPECTED_DATA_DIR="/var/lib/zkteco-biotime-reporting"
DATA_DIR="$EXPECTED_DATA_DIR"
ENV_FILE="/etc/zkteco-biotime-reporting.env"
SERVICE_USER="biotime-reporting"
APP_SERVICE="zkteco-biotime-reporting-app"
WORKER_SERVICE="zkteco-biotime-reporting-worker"
REPOSITORY="https://github.com/overhang1275/zkteco-biotime-reporting.git"
STAGE_DIR=""
PREVIOUS_DIR=""
SERVICES_STOPPED=false
SWAPPED=false
BACKUP_DIR="sin respaldo de actualización"

fail() {
  printf 'ERROR: %s\n' "$1" >&2
  exit 1
}

rollback_on_error() {
  local status=$?
  trap - ERR
  if [[ "$SWAPPED" == true && -d "$PREVIOUS_DIR" ]]; then
    systemctl stop "$WORKER_SERVICE" "$APP_SERVICE" || true
    local failed_dir="${APP_DIR}.failed-$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$APP_DIR" "$failed_dir" || true
    mv "$PREVIOUS_DIR" "$APP_DIR" || true
    chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR" || true
  fi
  if [[ "$SERVICES_STOPPED" == true ]]; then
    systemctl start "$APP_SERVICE" "$WORKER_SERVICE" || true
  fi
  if [[ -n "$STAGE_DIR" && "$STAGE_DIR" == /opt/.zkteco-biotime-reporting-update.* && -d "$STAGE_DIR" ]]; then
    rm -rf -- "$STAGE_DIR"
  fi
  printf 'Actualización fallida. Si el respaldo terminó, está en: %s\n' "${BACKUP_DIR:-no disponible}" >&2
  exit "$status"
}
trap rollback_on_error ERR

[[ "$EUID" -eq 0 ]] || fail "Ejecuta este actualizador como root dentro del LXC."
[[ -d "$APP_DIR/.git" && ! -L "$APP_DIR" ]] || fail "No existe una instalación Git segura en $APP_DIR."
[[ -d "$DATA_DIR/database" ]] || fail "No existe el directorio de datos esperado: $DATA_DIR."
[[ -f "$ENV_FILE" ]] || fail "No existe $ENV_FILE; termina la instalación antes de actualizar."
id "$SERVICE_USER" >/dev/null 2>&1 || fail "No existe el usuario de servicio $SERVICE_USER."
HAS_APP_SERVICE=false
HAS_WORKER_SERVICE=false
systemctl cat "$APP_SERVICE" >/dev/null 2>&1 && HAS_APP_SERVICE=true
systemctl cat "$WORKER_SERVICE" >/dev/null 2>&1 && HAS_WORKER_SERVICE=true
[[ "$HAS_APP_SERVICE" == "$HAS_WORKER_SERVICE" ]] || fail "Solo existe uno de los servicios; revisa la instalación antes de actualizar."
[[ "$(stat -c '%U' "$ENV_FILE")" == root ]] || fail "$ENV_FILE debe pertenecer a root."
[[ "$(stat -c '%a' "$ENV_FILE")" == 600 ]] || fail "$ENV_FILE debe tener permisos 600."

set -a
# The installer owns this root-only environment file.
. "$ENV_FILE"
set +a

[[ "${DATA_DIR:-}" == "$EXPECTED_DATA_DIR" ]] || fail "DATA_DIR no coincide con la ruta de esta instalación."
[[ -n "${APP_ORIGIN:-}" && -n "${AUTH_SECRET:-}" && -n "${SETUP_SECRET:-}" && -n "${CREDENTIAL_ENCRYPTION_KEY:-}" ]] || fail "Faltan variables requeridas en $ENV_FILE."

if [[ -r /dev/tty ]]; then
  current_superuser="${BIOTIME_ALLOW_SUPERUSER:-false}"
  prompt_default="s/N"
  [[ "$current_superuser" == true ]] && prompt_default="S/n"
  read -r -p "¿La aplicación usará una cuenta superusuario de BioTime? [$prompt_default]: " SUPERUSER_ANSWER </dev/tty
  if [[ "$SUPERUSER_ANSWER" =~ ^[sS]([iI])?$ ]]; then
    BIOTIME_ALLOW_SUPERUSER=true
  elif [[ "$SUPERUSER_ANSWER" =~ ^[nN]([oO])?$ ]]; then
    BIOTIME_ALLOW_SUPERUSER=false
  fi
  if grep -q '^BIOTIME_ALLOW_SUPERUSER=' "$ENV_FILE"; then
    sed -i "s/^BIOTIME_ALLOW_SUPERUSER=.*/BIOTIME_ALLOW_SUPERUSER=$BIOTIME_ALLOW_SUPERUSER/" "$ENV_FILE"
  else
    printf '\nBIOTIME_ALLOW_SUPERUSER=%s\n' "$BIOTIME_ALLOW_SUPERUSER" >>"$ENV_FILE"
  fi
  chmod 0600 "$ENV_FILE"
fi

if [[ "$HAS_APP_SERVICE" == false ]]; then
  printf 'Retomando la instalación incompleta existente\n'
  if [[ -n "$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" status --porcelain --untracked-files=no)" ]]; then
    fail "Hay cambios locales en el código; no se sobrescribirán."
  fi
  git -c safe.directory="$APP_DIR" -C "$APP_DIR" fetch --depth=1 origin +main:refs/remotes/origin/main
  git -c safe.directory="$APP_DIR" -C "$APP_DIR" reset --hard origin/main
  chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
  runuser -u "$SERVICE_USER" -- env NODE_ENV=production PORT="${PORT:-3000}" DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
    NEXTAUTH_URL="${NEXTAUTH_URL:-$APP_ORIGIN}" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
    CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm ci --include=dev --prefix "$APP_DIR" --no-audit --no-fund
  runuser -u "$SERVICE_USER" -- env NODE_ENV=production PORT="${PORT:-3000}" DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
    NEXTAUTH_URL="${NEXTAUTH_URL:-$APP_ORIGIN}" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
    CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm run build --prefix "$APP_DIR"
  runuser -u "$SERVICE_USER" -- env DATA_DIR="$DATA_DIR" npm run db:migrate --prefix "$APP_DIR"
  APP_DIR="$APP_DIR" SERVICE_USER="$SERVICE_USER" ENV_FILE="$ENV_FILE" bash "$APP_DIR/install/configure-systemd.sh"
  healthy=false
  for attempt in {1..30}; do
    if curl --fail --silent "http://127.0.0.1:${PORT:-3000}/api/v1/health" >/dev/null; then
      healthy=true
      break
    fi
    sleep 2
  done
  [[ "$healthy" == true ]] || fail "La aplicación no respondió al chequeo de salud; revisa systemctl status y journalctl."
  systemctl is-active --quiet "$WORKER_SERVICE"
  printf 'Instalación incompleta finalizada. Configura la aplicación en %s/setup\n' "$APP_ORIGIN"
  printf 'Consulta SETUP_SECRET en %s.\n' "$ENV_FILE"
  exit 0
fi

if [[ -n "$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" status --porcelain --untracked-files=no)" ]]; then
  fail "Hay cambios locales en el código. Resuélvelos antes de actualizar."
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BACKUP_DIR="/var/backups/zkteco-biotime-reporting/${STAMP}-$(openssl rand -hex 4)"
install -d -o "$SERVICE_USER" -g "$SERVICE_USER" -m 0700 "$(dirname "$BACKUP_DIR")"
printf 'Creando respaldo verificado en %s\n' "$BACKUP_DIR"
runuser -u "$SERVICE_USER" -- env DATA_DIR="$DATA_DIR" CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" \
  npm run backup --prefix "$APP_DIR" -- --output "$BACKUP_DIR"

STAGE_DIR="$(mktemp -d /opt/.zkteco-biotime-reporting-update.XXXXXX)"
chown "$SERVICE_USER:$SERVICE_USER" "$STAGE_DIR"
printf 'Descargando la versión actual desde GitHub\n'
git clone --quiet --depth 1 --branch main --single-branch "$REPOSITORY" "$STAGE_DIR"
chown -R "$SERVICE_USER:$SERVICE_USER" "$STAGE_DIR"

runuser -u "$SERVICE_USER" -- env NODE_ENV=production PORT="${PORT:-3000}" DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
  NEXTAUTH_URL="${NEXTAUTH_URL:-$APP_ORIGIN}" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
  CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm ci --include=dev --prefix "$STAGE_DIR" --no-audit --no-fund
runuser -u "$SERVICE_USER" -- env NODE_ENV=production PORT="${PORT:-3000}" DATA_DIR="$DATA_DIR" APP_ORIGIN="$APP_ORIGIN" \
  NEXTAUTH_URL="${NEXTAUTH_URL:-$APP_ORIGIN}" AUTH_SECRET="$AUTH_SECRET" SETUP_SECRET="$SETUP_SECRET" \
  CREDENTIAL_ENCRYPTION_KEY="$CREDENTIAL_ENCRYPTION_KEY" npm run build --prefix "$STAGE_DIR"

PREVIOUS_DIR="${APP_DIR}.previous-$STAMP"
SERVICES_STOPPED=true
systemctl stop "$WORKER_SERVICE" "$APP_SERVICE"
runuser -u "$SERVICE_USER" -- env DATA_DIR="$DATA_DIR" npm run db:migrate --prefix "$STAGE_DIR"
mv "$APP_DIR" "$PREVIOUS_DIR"
SWAPPED=true
mv "$STAGE_DIR" "$APP_DIR"
STAGE_DIR=""
chown -R "$SERVICE_USER:$SERVICE_USER" "$APP_DIR"
systemctl start "$APP_SERVICE" "$WORKER_SERVICE"

for attempt in {1..30}; do
  if curl --fail --silent --show-error "http://127.0.0.1:${PORT:-3000}/api/v1/health" >/dev/null; then
    break
  fi
  if [[ "$attempt" -eq 30 ]]; then
    printf 'El endpoint de salud no respondió después de actualizar.\n' >&2
    false
  fi
  sleep 2
done
systemctl is-active --quiet "$WORKER_SERVICE"
SERVICES_STOPPED=false
trap - ERR

printf 'Actualización completada. Código anterior: %s\n' "$PREVIOUS_DIR"
printf 'Respaldo de datos: %s\n' "$BACKUP_DIR"
printf 'Revisión instalada: %s\n' "$(git -c safe.directory="$APP_DIR" -C "$APP_DIR" rev-parse --short=12 HEAD)"
