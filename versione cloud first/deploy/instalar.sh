#!/usr/bin/env bash
# Instala o actualiza Llave en un servidor Ubuntu o Debian:   sudo bash deploy/instalar.sh
# Lo demás (dominio, hotel, usuarios, módulos) se configura en el navegador.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Ejecuta: sudo bash deploy/instalar.sh"; exit 1; }
command -v apt-get >/dev/null || { echo "Este instalador es para Ubuntu o Debian."; exit 1; }
SRC=$(cd "$(dirname "$0")/.." && pwd)
APP=/home/llave/app; DATA=/home/llave/data
export DEBIAN_FRONTEND=noninteractive

echo "1/4 Programas"
apt-get update -qq
apt-get install -y -qq curl ca-certificates gnupg tar >/dev/null
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)' 2>/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x -o /tmp/nodesource.sh
  bash /tmp/nodesource.sh >/dev/null; rm -f /tmp/nodesource.sh
  apt-get install -y -qq nodejs >/dev/null
fi
HAD_CADDY=$(command -v caddy || true)
if [ -z "$HAD_CADDY" ]; then
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt -o /etc/apt/sources.list.d/caddy-stable.list
  chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy >/dev/null
fi

echo "2/4 Llave"
id llave >/dev/null 2>&1 || useradd -m -s /usr/sbin/nologin llave
install -d -o llave -g llave -m 750 "$APP" "$DATA"
if systemctl is-active --quiet llave; then systemctl stop llave; fi
if [ -f "$DATA/llave.db" ]; then
  COPY=/home/llave/copias/$(date +%Y%m%d-%H%M%S)
  install -d -m 700 /home/llave/copias "$COPY"
  cp -a "$DATA"/llave.* "$COPY"/
  echo "    Copia previa de los datos: $COPY"
fi
if [ "$SRC" != "$APP" ]; then
  tar -C "$SRC" --exclude=./node_modules --exclude=./dist --exclude=./data --exclude='./.env' --exclude='./.dev.vars' --exclude='./.wrangler' --exclude='*.db' --exclude='*.key' -cf - . | tar -C "$APP" --no-same-owner -xf -
fi
# una instalación anterior conserva su .env
[ -f "$APP/.env" ] || printf 'PORT=3000\nLLAVE_HOST=127.0.0.1\nLLAVE_TRUST_PROXY=1\nLLAVE_DATA_DIR=%s\nLLAVE_SUNAT=0\n' "$DATA" > "$APP/.env"
chown -R llave:llave "$APP"; chmod 600 "$APP/.env"
( cd "$APP" && runuser -u llave -- npm ci --no-fund --no-audit --loglevel=error && runuser -u llave -- npm run -s build )
cat > /etc/systemd/system/llave.service <<UNIT
[Unit]
Description=Llave
After=network.target

[Service]
User=llave
WorkingDirectory=$APP
ExecStart=$(command -v node) --disable-warning=ExperimentalWarning dist/server.mjs
Restart=always
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable -q llave
systemctl restart llave

echo "3/4 Dirección web"
if [ -z "$HAD_CADDY" ] || grep -q '^# Llave' /etc/caddy/Caddyfile 2>/dev/null; then
  cp "$SRC/deploy/Caddyfile" /etc/caddy/Caddyfile
  systemctl enable -q caddy
  systemctl restart caddy
else
  echo "    Caddy ya estaba en uso: no toco /etc/caddy/Caddyfile. Agrega lo que hay en $SRC/deploy/Caddyfile."
fi
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; fi

echo "4/4 Comprobación"
for _ in $(seq 40); do curl -fs http://127.0.0.1:3000/healthz >/dev/null && break; sleep 0.5; done
curl -fs http://127.0.0.1:3000/healthz >/dev/null || { echo "Llave no arrancó. Mira: journalctl -u llave -n 50"; exit 1; }
IP=$(curl -4 -fs -m 5 https://api.ipify.org || hostname -I | awk '{print $1}')
CODE=$(journalctl -u llave -o cat --no-pager -n 50 | grep -o 'Código de instalación: [A-Z0-9-]*' | tail -1 || true)
echo
if curl -fs http://127.0.0.1:3000/api/setup | grep -q '"needed":true' && [ -n "$CODE" ]; then echo "Abre  http://$IP  y escribe el"; echo "  $CODE"; else echo "Llave está actualizado y funcionando."; fi
