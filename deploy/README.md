# Deploying the Monolith sync server

Target: **Oracle Cloud Ampere A1 Flex** (ARM64, 2 OCPU, 12 GB RAM, Ubuntu 22.04/24.04).
The server is a single Node process (Fastify plus the built-in `node:sqlite`, so no native modules) behind Caddy for TLS.

```
Internet ──443──▶ Caddy (TLS, HTTP/2/3, WebSocket) ──▶ 127.0.0.1:8787 node dist/index.js
                                                          └─ /var/lib/monolith (block volume)
                                                               monolith.db (+WAL)  assets/ab/abcd…  backups/
```

**Runtime:** Node **24** (recommended) or Node 22 LTS ≥ 22.13. `node:sqlite` is required.

---

## 1. Create the instance

1. Compute → Instances → Create: image **Canonical Ubuntu 24.04**, shape **VM.Standard.A1.Flex** with 2 OCPU and 12 GB RAM, and the default 50 GB boot volume.
2. Networking: give it a public IPv4 address. In the VCN **Security List** (or an NSG), add ingress rules for:
   - TCP 22 (SSH, preferably restricted to your IP)
   - TCP 80 and TCP 443 from `0.0.0.0/0`
   - UDP 443 from `0.0.0.0/0` (optional, for HTTP/3)
3. DNS: point an `A` record (for example `notes.example.com`) at the public IP.

> **Oracle firewall gotcha:** Oracle's Ubuntu images ship with **iptables** rules (`/etc/iptables/rules.v4`) that `REJECT` everything except SSH. That applies even after the Security List is opened. `install.sh` inserts `ACCEPT` rules for 80/443 *above* the REJECT rule and persists them with `netfilter-persistent`. Do **not** enable `ufw` on these images, because it conflicts with the preinstalled rules. To do it by hand:
> ```bash
> sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80  -j ACCEPT
> sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
> sudo netfilter-persistent save
> ```

## 2. (Recommended) Put the data on a block volume

The free tier has 200 GB of block storage in total. Use 50 GB for boot and attach a volume of up to 150 GB for data. That separates data from the OS and lets you use **OCI volume backups** (5 free).

```bash
# Block Storage → Create volume (e.g. 100 GB) → attach to the instance (paravirtualized). Then on the VM:
lsblk                                   # find the new disk, e.g. /dev/sdb
sudo mkfs.ext4 -L monolith /dev/sdb
sudo mkdir -p /var/lib/monolith
echo 'LABEL=monolith /var/lib/monolith ext4 defaults,noatime,_netdev,nofail 0 2' | sudo tee -a /etc/fstab
sudo mount -a && df -h /var/lib/monolith
```
In the console, attach a **backup policy** (for example weekly, keeping 4 to 5) to that volume. That gives you crash-consistent whole-volume backups on top of the nightly SQLite and Object Storage backups below.

## 3. Build and upload

### Option A: build locally, rsync the bundle (recommended)
The bundle is plain JavaScript, so building on x64 Windows/macOS/Linux for arm64 works.
```bash
# from the repo root on your machine
npm ci
npm run build:server                  # → server/dist/index.js (esbuild bundle, @monolith/shared inlined)

ssh ubuntu@VM 'sudo mkdir -p /opt/monolith && sudo chown ubuntu /opt/monolith'
rsync -avz --delete server/dist/ ubuntu@VM:/opt/monolith/dist/
rsync -avz server/package.json   ubuntu@VM:/opt/monolith/package.json
rsync -avz --delete deploy/      ubuntu@VM:/opt/monolith/deploy/
```

### Option B: build on the VM
```bash
sudo apt-get install -y git
git clone <your repo> ~/monolith && cd ~/monolith
# Node 24 must already be installed (run install.sh once, or use the NodeSource step from it)
npm ci && npm run build:server
sudo mkdir -p /opt/monolith
sudo rsync -a --delete server/dist/ /opt/monolith/dist/
sudo cp server/package.json /opt/monolith/
sudo rsync -a --delete deploy/ /opt/monolith/deploy/
```

## 4. Install / update

```bash
sudo DOMAIN=notes.example.com ACME_EMAIL=you@example.com bash /opt/monolith/deploy/install.sh
```
The script is idempotent: run it again after every upload. It:
- installs Node 24 (NodeSource arm64), Caddy, rclone, sqlite3, zstd, and iptables-persistent
- creates the `monolith` system user, `/opt/monolith` (code, root-owned) and `/var/lib/monolith` (data, `0750`)
- writes `/etc/monolith/monolith.env` **once** (it never overwrites the file, so edit it freely), including a random `JWT_SECRET`
- runs `npm install --omit=dev` in `/opt/monolith`
- installs and starts `monolith.service` (hardened: `NoNewPrivileges`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/monolith`, `MemoryMax=4G`, `Restart=always`, …)
- renders `/etc/caddy/Caddyfile` from `Caddyfile.template`, which handles automatic HTTPS and WebSocket upgrades for `/sync/ws`
- opens 80/443 in iptables and enables the off-site backup timer

Check it:
```bash
systemctl status monolith
journalctl -u monolith -f           # structured JSON logs (pino)
curl -s https://notes.example.com/health
```
For a quick update after the first install, upload `dist/` and run `sudo systemctl restart monolith`. Shutdown is graceful: sockets close with code 1001, in-flight requests drain, and the DB is optimized and closed.

### Configuration (`/etc/monolith/monolith.env`)
| Var | Default | Notes |
|---|---|---|
| `PORT` / `HOST` | `8787` / `0.0.0.0` | install.sh sets `HOST=127.0.0.1` (Caddy fronts it) |
| `DATA_DIR` | `./data` | `/var/lib/monolith` |
| `JWT_SECRET` | auto | If unset, generated and persisted to `DATA_DIR/jwt-secret`. Must be ≥ 32 chars. Changing it logs everyone out of access tokens (refresh tokens keep working) |
| `PUBLIC_URL` | `http://localhost:PORT` | external URL |
| `MAX_UPLOAD_MB` | `50` | asset upload limit (Caddy allows 64 MB) |
| `CORS_ORIGINS` | `*` | comma list. Auth is bearer-only (no cookies), so `*` is safe |
| `TRUST_PROXY` | `loopback` | for correct client IPs in rate limits |
| `BACKUP_HOUR` / `BACKUP_KEEP` | `3` / `7` | nightly `VACUUM INTO DATA_DIR/backups/monolith-YYYY-MM-DD.db` |
| `LOG_LEVEL` | `info` | |
| `AI_PRESENCE_TTL_MS` | `600000` | AI presence sessions expire this long after their last write or update |
| `AI_HISTORY_DAYS` | `90` | retention of ended AI sessions (SQLite `ai_sessions`, pruned daily) |
| `ROBLOX_SECRET` | auto | Encrypts stored Roblox Open Cloud keys. If unset, generated and persisted to `DATA_DIR/roblox-secret` (0600): back it up with the database, or stored keys can't be decrypted. Must be ≥ 32 chars |
| `ROBLOX_SYNC` | `on` | `off` stops background Roblox syncing (manual **Sync now** still works) |
| `ROBLOX_DEMO` | unset | `1` lets universe ID `demo` run the full pipeline on a synthetic game. Development only |
| `GOWILD_SERVER_FETCH` | `on` | `off` stops the server from checking Frontier itself (`POST /gowild/fetch` returns 404). The shared 1-hour fare cache keeps working either way |

## 5. What the server does on its own
- **Hourly:** `PRAGMA optimize`, prune idempotency mids older than 7 days, prune expired refresh tokens, WAL checkpoint.
- **Nightly (03:00 local):** online backup with `VACUUM INTO` (consistent while serving), keeping the newest 7. If the server was down at 03:00, it catches up one minute after boot.

## 6. Off-site backups to OCI Object Storage (free tier: 20 GB)

1. Object Storage → Create bucket `monolith-backups` (Standard tier, private). Note your **namespace** (shown on the bucket page) and region.
2. Profile → **Customer secret keys** → Generate. This gives you an S3-compatible access key and secret.
3. On the VM:
   ```bash
   sudo tee /etc/monolith/rclone.conf >/dev/null <<'EOF'
   [oci]
   type = s3
   provider = Other
   access_key_id = <ACCESS_KEY>
   secret_access_key = <SECRET>
   endpoint = https://<namespace>.compat.objectstorage.<region>.oraclecloud.com
   region = <region>
   force_path_style = true
   no_check_bucket = true
   EOF
   sudo chown root:monolith /etc/monolith/rclone.conf && sudo chmod 0640 /etc/monolith/rclone.conf
   sudo sed -i 's/^BUCKET=.*/BUCKET=monolith-backups/' /etc/monolith/backup.env
   sudo systemctl start monolith-backup && journalctl -u monolith-backup -n 30
   ```
4. The timer runs nightly at about 03:30 (`systemctl list-timers monolith-backup*`).

**What it uploads:**
- `db/monolith-YYYY-MM-DD.db.zst`: the newest nightly snapshot compressed with zstd. Snapshots older than `DB_KEEP_DAYS` (14) are deleted.
- `assets/ab/abcdef…`: a content-addressed copy of the asset store with `--ignore-existing`. A filename *is* its sha256, so only new files are uploaded and unchanged ones cost a LIST and nothing else. Remote assets are never deleted, so any retained DB snapshot can be restored.

**Free-tier math (20 GB total, about 50k API requests/month):**
| Item | Size | Total |
|---|---|---|
| DB snapshot | text-heavy SQLite compresses ~4× with zstd. A large 400 MB DB becomes ~100 MB | 14 × 100 MB = **1.4 GB** |
| Assets | one copy of every asset ever uploaded | **≤ ~17 GB** budget |
| Headroom | | ~1.5 GB |

So the free tier holds roughly 17 GB of assets with two weeks of DB history. The script prints usage every night and **exits non-zero at ≥ 90 %** (visible in `systemctl --failed` and the journal). If you reach it, lower `DB_KEEP_DAYS` (7 days ≈ 0.7 GB), or move older assets to an Infrequent Access lifecycle rule. Request cost per night is about 1 PUT for the DB, 1 PUT per new asset and ~1 LIST per 1000 objects (`--fast-list`), which stays well under the free request quota. Egress is irrelevant (10 TB/month free, and backups are ingress).

### Restore
```bash
sudo systemctl stop monolith
rclone --config /etc/monolith/rclone.conf copy oci:monolith-backups/db/monolith-2026-12-01.db.zst /tmp/
zstd -d /tmp/monolith-2026-12-01.db.zst -o /tmp/monolith.db
sudo -u monolith cp /tmp/monolith.db /var/lib/monolith/monolith.db && sudo rm -f /var/lib/monolith/monolith.db-{wal,shm}
sudo -u monolith rclone --config /etc/monolith/rclone.conf copy oci:monolith-backups/assets /var/lib/monolith/assets --ignore-existing
sudo systemctl start monolith
```
Restoring from a local nightly file is the same process: copy `backups/monolith-YYYY-MM-DD.db` over `monolith.db` while the service is stopped.

## 7. Sizing notes
- Memory: Node is capped at about 3 GB of heap (`NODE_OPTIONS`) inside a 4 GB systemd `MemoryMax`, which leaves around 8 GB for the page cache. SQLite in WAL mode with a 64 MB cache handles thousands of concurrent sockets on 2 OCPU.
- Disk: the boot volume holds the OS and code only. The data volume holds the DB, assets and 7 local snapshots.
- Bandwidth: assets are served with `Cache-Control: private, max-age=31536000, immutable` and a sha256 ETag, so clients download each asset once.

## 8. Local development
```bash
npm run dev:server                    # tsx watch, DATA_DIR=./server/data by default
npm run build:server && node server/dist/index.js
cd server && npx tsc --noEmit
cd server && npm run build && SMOKE_SPAWN=1 SMOKE_DATA_DIR=/tmp/mono-smoke BASE=http://127.0.0.1:8799 npm run smoke
#   SMOKE_SPAWN lets the test start/restart the server itself (short AI TTL, restart-persistence check).
#   Without it, it runs against an already-running server at BASE and skips the restart check.
```
