#!/usr/bin/env bash
# Monolith server bootstrap for Ubuntu (22.04/24.04) on Oracle Cloud Ampere A1 (arm64).
# Idempotent: safe to re-run after every deploy.
#
#   sudo DOMAIN=notes.example.com ACME_EMAIL=you@example.com bash /opt/monolith/deploy/install.sh
#
# Expects the app at /opt/monolith (dist/index.js, package.json, deploy/). See README.md.
set -euo pipefail

DOMAIN="${DOMAIN:-${1:-}}"
ACME_EMAIL="${ACME_EMAIL:-}"
APP_DIR=/opt/monolith
DATA_DIR=/var/lib/monolith
ETC_DIR=/etc/monolith
NODE_MAJOR=24
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

log() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!!\033[0m %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "run as root (sudo)"; exit 1; }
[[ -n "$DOMAIN" ]] || { echo "set DOMAIN=your.domain (A record must point at this VM)"; exit 1; }
[[ "$(uname -m)" == "aarch64" ]] || warn "expected aarch64 (Ampere A1); continuing on $(uname -m)"

export DEBIAN_FRONTEND=noninteractive

# ── Base packages ───────────────────────────────────────────────────────────
log "Installing base packages"
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg rsync sqlite3 zstd rclone jq \
  debian-keyring debian-archive-keyring apt-transport-https iptables-persistent >/dev/null

# ── Node.js 24 (NodeSource, arm64) ──────────────────────────────────────────
current_major="$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || true)"
if [[ "${current_major:-0}" -lt "$NODE_MAJOR" ]]; then
  log "Installing Node.js $NODE_MAJOR from NodeSource"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
log "Node $(node -v), npm $(npm -v)"

# ── User and directories ────────────────────────────────────────────────────
if ! id monolith >/dev/null 2>&1; then
  log "Creating system user 'monolith'"
  useradd --system --home-dir "$DATA_DIR" --no-create-home --shell /usr/sbin/nologin monolith
fi
install -d -m 0755 -o root -g root "$APP_DIR"
install -d -m 0750 -o monolith -g monolith "$DATA_DIR" "$DATA_DIR/assets" "$DATA_DIR/backups" "$DATA_DIR/tmp"
install -d -m 0750 -o root -g monolith "$ETC_DIR"
if ! mountpoint -q "$DATA_DIR"; then
  warn "$DATA_DIR is not a separate mount. Recommended: attach an OCI block volume and mount it here (README §2)."
fi

# ── App files ───────────────────────────────────────────────────────────────
if [[ "$SRC_DIR" != "$APP_DIR/deploy" ]]; then
  log "Copying deploy/ to $APP_DIR/deploy"
  rsync -a --delete "$SRC_DIR/" "$APP_DIR/deploy/"
fi
if [[ -f "$APP_DIR/package.json" && -f "$APP_DIR/dist/index.js" ]]; then
  log "Installing production dependencies"
  (cd "$APP_DIR" && npm install --omit=dev --no-audit --no-fund --loglevel=error)
else
  warn "No $APP_DIR/dist/index.js yet. Upload the build (README §3), then re-run this script."
fi

# ── Environment file (created once, never overwritten) ──────────────────────
if [[ ! -f "$ETC_DIR/monolith.env" ]]; then
  log "Writing $ETC_DIR/monolith.env"
  cat >"$ETC_DIR/monolith.env" <<EOF
NODE_ENV=production
PORT=8787
HOST=127.0.0.1
DATA_DIR=$DATA_DIR
PUBLIC_URL=https://$DOMAIN
MAX_UPLOAD_MB=50
CORS_ORIGINS=*
TRUST_PROXY=loopback
LOG_LEVEL=info
BACKUP_HOUR=3
BACKUP_KEEP=7
JWT_SECRET=$(head -c 48 /dev/urandom | base64 | tr -d '\n=+/')
NODE_OPTIONS=--max-old-space-size=3072
EOF
  chown root:monolith "$ETC_DIR/monolith.env"
  chmod 0640 "$ETC_DIR/monolith.env"
fi
if [[ ! -f "$ETC_DIR/backup.env" ]]; then
  cat >"$ETC_DIR/backup.env" <<EOF
# Off-site backups (see README §6). Leave BUCKET empty to disable.
RCLONE_CONFIG=$ETC_DIR/rclone.conf
RCLONE_REMOTE=oci
BUCKET=
DATA_DIR=$DATA_DIR
DB_KEEP_DAYS=14
QUOTA_GB=20
EOF
  chown root:monolith "$ETC_DIR/backup.env"
  chmod 0640 "$ETC_DIR/backup.env"
fi

# ── systemd ─────────────────────────────────────────────────────────────────
log "Installing systemd units"
install -m 0644 "$APP_DIR/deploy/monolith.service" /etc/systemd/system/monolith.service
install -m 0644 "$APP_DIR/deploy/monolith-backup.service" /etc/systemd/system/monolith-backup.service
install -m 0644 "$APP_DIR/deploy/monolith-backup.timer" /etc/systemd/system/monolith-backup.timer
systemctl daemon-reload
systemctl enable --now monolith-backup.timer >/dev/null
if [[ -f "$APP_DIR/dist/index.js" ]]; then
  systemctl enable monolith >/dev/null
  systemctl restart monolith
fi

# ── Caddy (TLS reverse proxy, automatic Let's Encrypt) ──────────────────────
if ! command -v caddy >/dev/null; then
  log "Installing Caddy"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' >/etc/apt/sources.list.d/caddy-stable.list
  apt-get update -qq
  apt-get install -y -qq caddy >/dev/null
fi
log "Writing /etc/caddy/Caddyfile for $DOMAIN"
install -d -o caddy -g caddy /var/log/caddy
email_line="${ACME_EMAIL:-admin@$DOMAIN}"
sed -e "s|__DOMAIN__|$DOMAIN|g" -e "s|__ACME_EMAIL__|$email_line|g" "$APP_DIR/deploy/Caddyfile.template" >/etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
# `caddy validate` runs as root and opens the log file, leaving it root-owned → the caddy service
# then fails with "permission denied". Hand the directory back to caddy.
chown -R caddy:caddy /var/log/caddy
systemctl enable caddy >/dev/null
systemctl reload-or-restart caddy

# ── Host firewall: Oracle images ship iptables rules that REJECT everything but 22 ──
# Insert ACCEPT rules for 80/443 *before* the catch-all REJECT and persist them.
# (Do not enable ufw on Oracle images: it fights the preinstalled iptables rules.)
open_port() {
  local proto=$1 port=$2
  if ! iptables -C INPUT -p "$proto" -m state --state NEW --dport "$port" -j ACCEPT 2>/dev/null; then
    local pos
    pos="$(iptables -L INPUT --line-numbers -n | awk '$2=="REJECT"{print $1; exit}')"
    if [[ -n "$pos" ]]; then
      iptables -I INPUT "$pos" -p "$proto" -m state --state NEW --dport "$port" -j ACCEPT
    else
      iptables -A INPUT -p "$proto" -m state --state NEW --dport "$port" -j ACCEPT
    fi
    log "Opened $proto/$port in iptables"
  fi
}
open_port tcp 80
open_port tcp 443
open_port udp 443 # HTTP/3
netfilter-persistent save >/dev/null 2>&1 || iptables-save >/etc/iptables/rules.v4

log "Done."
cat <<EOF

  Next steps:
   - In the OCI console, add ingress rules for TCP 80/443 (and UDP 443) to the VCN
     Security List or NSG of this instance. The host firewall is already open.
   - Check:   systemctl status monolith   |   journalctl -u monolith -f
   - Health:  curl -s https://$DOMAIN/health
   - Off-site backups: configure $ETC_DIR/rclone.conf and BUCKET in $ETC_DIR/backup.env (README §6).
EOF
