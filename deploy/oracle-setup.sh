#!/usr/bin/env bash
# One-time setup for Upwork Job Radar on an Oracle Cloud "Always Free" Ubuntu VM.
# Safe to run again later: it updates the app and keeps your existing settings.
#
#   curl -fsSL https://raw.githubusercontent.com/tamadogy/myNew-upwork-bot/main/deploy/oracle-setup.sh -o setup.sh
#   bash setup.sh
set -euo pipefail

REPO="https://github.com/tamadogy/myNew-upwork-bot.git"
BASE=/opt/radar
APP_DIR="$BASE/app"
DATA_DIR="$BASE/data"
ENV_FILE="$APP_DIR/.env"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }

if [ "$(id -u)" = "0" ]; then
  echo "Please run this as the normal 'ubuntu' user (not with sudo)."
  exit 1
fi

say "Finding this server's public IP"
IP="$(curl -fsS https://checkip.amazonaws.com | tr -d '[:space:]')"
DEFAULT_DOMAIN="${IP//./-}.sslip.io"
echo "Public IP: $IP"

if [ -f "$ENV_FILE" ]; then
  say "Existing settings found in $ENV_FILE, keeping them"
  DOMAIN="$(grep -E '^PUBLIC_URL=' "$ENV_FILE" | sed -E 's#^PUBLIC_URL=https?://##' || true)"
  DOMAIN="${DOMAIN:-$DEFAULT_DOMAIN}"
else
  say "A few questions"
  read -r -p "Dashboard address [$DEFAULT_DOMAIN]: " DOMAIN
  DOMAIN="${DOMAIN:-$DEFAULT_DOMAIN}"
  read -r -p "Dashboard username [admin]: " DUSER
  DUSER="${DUSER:-admin}"
  while true; do
    read -r -s -p "Dashboard password (min 10 characters): " DPASS; echo
    read -r -s -p "Repeat password: " DPASS2; echo
    if [ "${#DPASS}" -lt 10 ]; then echo "Too short, try again."; continue; fi
    if [ "$DPASS" != "$DPASS2" ]; then echo "Passwords do not match, try again."; continue; fi
    break
  done
  read -r -s -p "Telegram bot token from @BotFather (press Enter to skip): " TGTOKEN; echo
fi

say "Installing system packages (takes a few minutes)"
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y curl git ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  say "Installing Node.js 20"
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
echo "Node $(node -v)"

if ! command -v caddy >/dev/null; then
  say "Installing Caddy (automatic HTTPS)"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y caddy
fi

say "Opening ports 80 and 443 in the server firewall"
for PORT in 80 443; do
  sudo iptables -C INPUT -p tcp -m state --state NEW --dport "$PORT" -j ACCEPT 2>/dev/null \
    || sudo iptables -I INPUT 1 -p tcp -m state --state NEW --dport "$PORT" -j ACCEPT
done
if command -v netfilter-persistent >/dev/null; then
  sudo netfilter-persistent save
else
  echo iptables-persistent iptables-persistent/autosave_v4 boolean true | sudo debconf-set-selections
  echo iptables-persistent iptables-persistent/autosave_v6 boolean true | sudo debconf-set-selections
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y iptables-persistent
  sudo netfilter-persistent save
fi

say "Downloading the app"
sudo mkdir -p "$BASE"
sudo chown "$USER":"$USER" "$BASE"
mkdir -p "$DATA_DIR"
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone "$REPO" "$APP_DIR"
fi
(cd "$APP_DIR" && npm ci --omit=dev)

if [ ! -f "$ENV_FILE" ]; then
  say "Saving settings"
  umask 077
  cat > "$ENV_FILE" <<EOF
NODE_ENV=production
PORT=3000
PUBLIC_URL=https://$DOMAIN
DATA_DIR=$DATA_DIR
DASHBOARD_USER=$DUSER
DASHBOARD_PASSWORD=$DPASS
SESSION_SECRET=$(openssl rand -hex 32)
TELEGRAM_BOT_TOKEN=$TGTOKEN
UPWORK_CLIENT_ID=
UPWORK_CLIENT_SECRET=
POLL_SECONDS=60
EOF
  umask 022
fi

say "Setting up auto-start (systemd)"
sudo tee /etc/systemd/system/radar.service >/dev/null <<EOF
[Unit]
Description=Upwork Job Radar
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/bin/node src/server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable radar >/dev/null 2>&1
sudo systemctl restart radar

say "Setting up HTTPS for $DOMAIN"
sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
$DOMAIN {
	reverse_proxy 127.0.0.1:3000
}
EOF
sudo systemctl enable caddy >/dev/null 2>&1
sudo systemctl restart caddy

sleep 3
if systemctl is-active --quiet radar; then STATUS="running"; else STATUS="NOT running (see: journalctl -u radar -n 50)"; fi

cat <<EOF

============================================================
 Upwork Job Radar is $STATUS

 Dashboard:      https://$DOMAIN
 Upwork callback URL (for your API key settings):
                 https://$DOMAIN/callback

 Useful commands:
   Live logs:    journalctl -u radar -f
   Restart:      sudo systemctl restart radar
   Edit config:  nano $ENV_FILE   (then restart)
   Update app:   bash setup.sh
============================================================
The HTTPS certificate can take 1-2 minutes on the first visit.
EOF
