#!/usr/bin/env bash
# Install the Critical Instant read-only demo on a fresh Ubuntu 24.04 VPS.
# Run on the VPS from a clone of the repository:
#   sudo ./deploy/install.sh demo.yourdomain.com
# Uses only Ubuntu's own packages (docker.io, caddy). Idempotent: re-run to update.
set -euo pipefail

DOMAIN=${1:?usage: sudo ./deploy/install.sh <domain>}
cd "$(dirname "$0")/.."

if [ "$(id -u)" -ne 0 ]; then echo "run with sudo" >&2; exit 1; fi
. /etc/os-release
if [ "${VERSION_ID:-}" != "24.04" ]; then echo "warning: tested for Ubuntu 24.04, found ${PRETTY_NAME:-unknown}" >&2; fi

echo "[1/5] packages"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker.io caddy ufw >/dev/null

echo "[2/5] firewall (ssh, http, https only)"
ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

echo "[3/5] build image"
docker build -q -t critical-instant .

echo "[4/5] (re)start container on 127.0.0.1:8787"
docker rm -f instant >/dev/null 2>&1 || true
docker run -d --name instant --restart unless-stopped \
  -p 127.0.0.1:8787:8787 -v instant-data:/data \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges \
  --memory 768m --pids-limit 256 \
  critical-instant >/dev/null

echo "[5/5] caddy for https://${DOMAIN}"
mkdir -p /var/log/caddy
sed "s/demo.example.com/${DOMAIN}/" deploy/Caddyfile > /etc/caddy/Caddyfile
systemctl reload caddy || systemctl restart caddy

for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:8787/api/health >/dev/null; then break; fi
  sleep 1
done
curl -fsS http://127.0.0.1:8787/api/health && echo
echo "done → https://${DOMAIN}  (certificate is issued on first request; DNS must point here)"
