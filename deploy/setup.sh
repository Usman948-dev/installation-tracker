#!/usr/bin/env bash
# First-time setup on the VPS. Run as root:  bash deploy/setup.sh
# Safe to run again. It does not touch your Caddyfile or other services.
set -euo pipefail
APP=/opt/installation-tracker
PORT="${PORT:-8091}"
[ "$(id -u)" = 0 ] || { echo "Run this as root."; exit 1; }
[ "$(cd "$(dirname "$0")/.." && pwd)" = "$APP" ] || { echo "The project must be in $APP"; exit 1; }
cd "$APP"

if ! systemctl is-active --quiet tracker && ss -ltn | grep -qE ":$PORT\s"; then
  echo "Port $PORT is already in use. Run again with another one:  PORT=8095 bash deploy/setup.sh"; exit 1
fi

apt-get update -q
apt-get install -y -q python3-venv curl
id tracker >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin tracker
[ -d .venv ] || python3 -m venv .venv
.venv/bin/pip install -q -r requirements.txt

if [ ! -f .env ]; then
  while true; do
    read -rsp "Choose an admin password (6+ characters, no ' mark): " PW; echo
    [ "${#PW}" -ge 6 ] && [[ "$PW" != *\'* ]] && break
    echo "Not accepted, try again."
  done
  SECRET=$(python3 -c 'import secrets; print(secrets.token_hex(32))')
  (umask 077; printf "ADMIN_USERNAME=admin\nADMIN_PASSWORD='%s'\nSECRET_KEY=%s\nTOKEN_DAYS=30\nTZ_NAME=Asia/Karachi\n" "$PW" "$SECRET" > .env)
fi

mkdir -p data
chown -R tracker:tracker data
chmod 700 data

# If Caddy runs in Docker, listen on its network gateway: Caddy can reach it, the internet cannot.
HOST=127.0.0.1
CADDY=""
if command -v docker >/dev/null; then
  CADDY=$(docker ps --filter publish=443 --format '{{.Names}}' | head -n1)
  if [ -n "$CADDY" ]; then
    HOST=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.Gateway}} {{end}}' "$CADDY" | awk '{print $1}')
    [ -n "$HOST" ] || { echo "Could not find the Docker gateway of $CADDY"; exit 1; }
  fi
fi

sed -e "s/__HOST__/$HOST/" -e "s/__PORT__/$PORT/" deploy/tracker.service > /etc/systemd/system/tracker.service
systemctl daemon-reload
systemctl enable -q tracker
systemctl restart tracker

for _ in $(seq 1 20); do curl -fs "http://$HOST:$PORT/" >/dev/null && break; sleep 1; done
curl -fs "http://$HOST:$PORT/" >/dev/null || { journalctl -u tracker -n 30 --no-pager; exit 1; }

echo
echo "OK: the app is running on $HOST:$PORT"
if [ -n "$CADDY" ]; then
  echo "Caddy container: $CADDY"
  echo "Add this block to your Caddyfile (use your own domain):"
  printf '\ntracker.example.com {\n    reverse_proxy %s:%s\n}\n' "$HOST" "$PORT"
else
  echo "No Docker web server found on port 443. See 'Without Docker' in DEPLOY.md."
fi
