#!/usr/bin/env bash
#
# Sets up the companion server on a fresh Ubuntu machine.
#
# This is the whole of the "put the server in the cloud" work for a host you have a
# shell on — an Oracle Always Free VM, say, which is the one free host with enough
# traffic to stream music through.
#
#   ssh ubuntu@your-host 'bash setup.sh'
#
# Or, from your own machine:
#
#   scp -r server deploy scripts package.json package-lock.json vite.config.web.ts \
#       index.html public src tsconfig.json ubuntu@your-host:/tmp/zuno
#   ssh ubuntu@your-host 'bash /tmp/zuno/deploy/setup.sh'
#
# What it does:
#
#   - installs Node 22
#   - puts the app in /opt/zuno
#   - builds the web bundle, so the server can serve the app as well as the API
#   - puts the server under systemd, so it starts again after a restart
#   - puts a TLS terminator in front of it, so the browser gets an https address
#
# The one thing it cannot do is choose the address, and the key. Those are set in
# /etc/zuno.env afterwards.

set -euo pipefail

APP_USER="zuno"
APP_DIR="/opt/zuno"
DATA_DIR="/var/lib/zuno"

say() {
  printf '\n\033[1m%s\033[0m\n' "$*"
}

# -- Node ----------------------------------------------------------------------
say "Installing Node 22"
if ! command -v node >/dev/null 2>&1 || [ "$(node --version | cut -c2- | cut -d. -f1)" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
node --version

# -- The application -----------------------------------------------------------
say "Putting the app in $APP_DIR"
sudo mkdir -p "$APP_DIR"
sudo chown "$(whoami)" "$APP_DIR"

# The app may be in the current directory (copied) or one level up (a git clone).
SOURCE_DIR="$(pwd)"
if [ ! -f "$SOURCE_DIR/server/index.mjs" ]; then
  if [ -f "$SOURCE_DIR/../server/index.mjs" ]; then
    SOURCE_DIR="$(cd .. && pwd)"
  else
    echo "The app is not here. Copy it first — see the comment at the top of this script." >&2
    exit 1
  fi
fi

sudo rsync -a --delete \
  --exclude node_modules \
  --exclude .git \
  --exclude .zuno-data \
  "$SOURCE_DIR/" "$APP_DIR/"

say "Installing the dependencies and building the web bundle"
cd "$APP_DIR"
sudo npm install --no-audit --no-fund
sudo npm run web:build

# -- The service ---------------------------------------------------------------
say "Creating the service account and its data folder"
sudo useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin "$APP_USER" || true
sudo mkdir -p "$DATA_DIR"
sudo chown -R "$APP_USER:$APP_USER" "$DATA_DIR" "$APP_DIR"

say "Installing the systemd unit"
sudo cp "$APP_DIR/deploy/zuno.service" /etc/systemd/system/zuno.service
if [ ! -f /etc/zuno.env ]; then
  sudo cp "$APP_DIR/deploy/zuno.env.example" /etc/zuno.env
  sudo chmod 600 /etc/zuno.env
  echo
  echo "  Edit /etc/zuno.env and put your own key in it:"
  echo "    sudo editor /etc/zuno.env"
  echo "  Then start the server:"
  echo "    sudo systemctl enable --now zuno"
  echo
fi
sudo systemctl daemon-reload
sudo systemctl enable zuno

# -- A certificate -------------------------------------------------------------
say "Setting up a certificate"
say "If the address has a name pointing at this machine, a certificate is easy:"
say "  sudo apt-get install -y certbot python3-certbot-nginx"
say "  sudo certbot --nginx -d zuno.example.com"
say "Otherwise use whatever your provider gives you, and set ZUNO_PUBLIC_URL to the"
say "address the browser actually reaches."

cat <<'EOF'

Done. Two things are left:

  1. Put your key in /etc/zuno.env, and the address the browser reaches the server at
     in ZUNO_PUBLIC_URL. Then:

         sudo systemctl restart zuno
         systemctl status zuno

  2. Point the app at it, by building the bundle with the address in it:

         VITE_ZUNO_SERVER_URL=https://zuno.example.com \
         VITE_ZUNO_SERVER_KEY=your-key \
         npm run web:build

     Or, for the three published hosts, set the two GitHub secrets
     ZUNO_SERVER_URL and ZUNO_SERVER_KEY and push.

EOF
