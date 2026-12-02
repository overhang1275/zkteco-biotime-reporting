#!/usr/bin/env bash
set -Eeuo pipefail

[[ "$EUID" -eq 0 ]] || { printf 'Ejecuta la configuración de servicios como root.\n' >&2; exit 1; }
: "${APP_DIR:?Falta APP_DIR}"
: "${SERVICE_USER:?Falta SERVICE_USER}"
: "${ENV_FILE:?Falta ENV_FILE}"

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
