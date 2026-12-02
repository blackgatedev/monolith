#!/usr/bin/env bash
# Off-site backup of Monolith to OCI Object Storage (S3-compatible API) via rclone.
#  - Uploads the newest nightly SQLite snapshot (zstd-compressed) to  <bucket>/db/
#  - Incrementally copies content-addressed assets to                   <bucket>/assets/ab/abcdef...
#  - Deletes DB snapshots older than DB_KEEP_DAYS; warns when the bucket nears QUOTA_GB.
# Run by monolith-backup.timer (nightly) as user 'monolith'. Config: /etc/monolith/backup.env
set -euo pipefail

: "${RCLONE_CONFIG:=/etc/monolith/rclone.conf}"
: "${RCLONE_REMOTE:=oci}"
: "${BUCKET:=}"
: "${DATA_DIR:=/var/lib/monolith}"
: "${DB_KEEP_DAYS:=14}"
: "${QUOTA_GB:=20}"
export RCLONE_CONFIG

log() { echo "[backup] $*"; }

if [[ -z "$BUCKET" ]]; then
  log "BUCKET not set in /etc/monolith/backup.env; skipping off-site backup."
  exit 0
fi
[[ -r "$RCLONE_CONFIG" ]] || { log "missing $RCLONE_CONFIG"; exit 1; }

DEST="$RCLONE_REMOTE:$BUCKET"
BACKUPS="$DATA_DIR/backups"
RCLONE_FLAGS=(--fast-list --transfers 4 --checkers 8 --retries 5 --low-level-retries 10 --stats-one-line --stats 0 -v)

# 1) Newest local snapshot (written by the server at 03:00). If missing/stale, make one now.
latest="$(ls -1t "$BACKUPS"/monolith-*.db 2>/dev/null | head -n1 || true)"
if [[ -z "$latest" ]] || [[ $(( $(date +%s) - $(stat -c %Y "$latest") )) -gt $(( 26 * 3600 )) ]]; then
  latest="$BACKUPS/monolith-$(date +%F).db"
  log "no fresh snapshot; creating $latest"
  rm -f "$latest"
  sqlite3 "$DATA_DIR/monolith.db" "VACUUM INTO '$latest'"
fi

# 2) Compress (to private /tmp) and upload. sqlite pages compress ~3-6x with zstd.
name="$(basename "$latest" .db).db.zst"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
zstd -q -T0 -12 "$latest" -o "$tmp/$name"
log "uploading db/$name ($(du -h "$tmp/$name" | cut -f1))"
rclone copyto "$tmp/$name" "$DEST/db/$name" "${RCLONE_FLAGS[@]}"

# 3) Assets: content-addressed and immutable, so a name match means identical bytes.
#    --ignore-existing makes this incremental with only LIST requests for unchanged files.
log "syncing assets (incremental)"
rclone copy "$DATA_DIR/assets" "$DEST/assets" --ignore-existing "${RCLONE_FLAGS[@]}"

# 4) Retention for DB snapshots (assets are never deleted remotely; restores need them).
rclone delete "$DEST/db" --min-age "${DB_KEEP_DAYS}d" "${RCLONE_FLAGS[@]}" || true

# 5) Quota guard (free tier: 20 GB across all buckets).
bytes="$(rclone size "$DEST" --json --fast-list | jq -r '.bytes')"
limit=$(( QUOTA_GB * 1024 * 1024 * 1024 ))
pct=$(( bytes * 100 / limit ))
log "bucket usage: $(( bytes / 1024 / 1024 )) MiB (${pct}% of ${QUOTA_GB} GB)"
if (( pct >= 90 )); then
  log "WARNING: object storage above 90% of free tier; lower DB_KEEP_DAYS or prune assets"
  exit 2
fi
log "ok"
