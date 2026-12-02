# Single-instance AWS deployment

This baseline runs **one Next.js container, one Nginx proxy, and one SQLite
writer** on an EC2 instance. It is suitable for a single restaurant or a careful
pilot. It is not a horizontally scalable or certified card-processing deployment.

## 1. Architecture and prerequisites

- Ubuntu 24.04 LTS on EC2 (a small burstable instance is enough for an initial
  pilot; size from real order/KDS load).
- An encrypted EBS root or data volume with regular EBS snapshots. Keep SQLite on
  local EBS storage, **not** EFS/NFS.
- Docker Engine with the Compose plugin, Nginx, Certbot, and Node.js 22.5+ on the
  host for the backup job.
- A DNS record for the restaurant domain and an EC2 security group allowing only
  80/443 publicly. Restrict SSH to administrator addresses.
- Optional: an EC2 IAM role that can write to a private S3 backup bucket. Do not
  put long-lived AWS keys in `.env`.

Only the `rms` container runs the application. Do not increase its replica count,
run a second container against the same database, or deploy this SQLite build to
serverless/shared filesystem platforms.

## 2. Install and configure

Install Docker using Docker's official Ubuntu repository, then:

```bash
sudo mkdir -p /opt/rms
sudo chown "$USER":"$USER" /opt/rms
git clone https://github.com/PrinceTiwari00/RMS.git /opt/rms
cd /opt/rms
# Deploy a reviewed commit/tag rather than an unreviewed moving branch.

umask 077
cp .env.example .env
openssl rand -base64 48   # paste the first value as RMS_SECRET_KEY
openssl rand -base64 48   # paste a different value as RMS_SETUP_TOKEN
```

Edit `.env`:

- `RMS_SECRET_KEY`: stable, random, at least 32 characters. Changing it signs out
  every session. Never reuse the development fallback or commit this value.
- `RMS_SETUP_TOKEN`: a different random, one-time deployment secret. It is pasted
  into the browser only during initial setup; it is never included in a URL.
- `RMS_DATA_DIR`: normally `./data`, mounted at `/data` in the container. It holds
  `control.db` (platform accounts and the restaurant registry), the legacy
  single-store `rms.db`, and one database per restaurant under `tenants/<code>/`.
  All of them must be backed up and restored together.
- Optional: `RMS_PLATFORM_EMAIL` / `RMS_PLATFORM_PASSWORD` to create the first
  super-admin account at boot instead of through the browser setup token.

Start with a **new empty production data directory**. Production migration never
seeds demo staff, menu items, orders, or PINs. An existing demo database is not
silently cleaned; do not reuse one for production. If reuse is unavoidable,
replace/deactivate every demo identity and rotate all sessions, but a fresh
directory is strongly recommended.

```bash
# This must not print an existing database path for a new deployment.
test ! -e data/rms.db
mkdir -p data backups
# The container runs as the official Node image's non-root user (UID 1000).
sudo chown -R 1000:1000 data backups

docker compose build
docker compose up -d
docker compose ps
curl -fsS http://127.0.0.1:3000/api/setup/status
```

The status should report `"required":true` and `"tokenConfigured":true`.
Production startup fails closed if `RMS_SECRET_KEY` is absent, the development
fallback, or shorter than 32 characters. Inspect logs rather than bypassing that
check:

```bash
docker compose logs --tail=100 rms
```

## 3. Nginx and HTTPS

Replace `rms.example.com` in `deploy/nginx.ec2.conf`, then install both files:

```bash
sudo apt update
sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx-connection-map.conf /etc/nginx/conf.d/rms-connection-map.conf
sudo cp deploy/nginx.ec2.conf /etc/nginx/sites-available/rms
sudo ln -s /etc/nginx/sites-available/rms /etc/nginx/sites-enabled/rms
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t
sudo systemctl reload nginx
sudo certbot --nginx -d rms.example.com
sudo nginx -t && sudo systemctl reload nginx
```

Certbot can create the TLS server and HTTP redirect automatically. The commented
server block in `deploy/nginx.ec2.conf` is an equivalent hardened reference.
Confirm automatic certificate renewal:

```bash
sudo certbot renew --dry-run
curl -I https://rms.example.com/api/session
```

If using a host firewall, allow OpenSSH (restricted), Nginx Full, and deny other
inbound traffic. Port 3000 is bound only to `127.0.0.1` by Compose.

## 4. One-time first-run setup

### 4a. Platform mode (recommended for more than one restaurant)

1. Open `https://rms.example.com/platform` in a private browser session.
2. Create the **platform owner**: name, email, a password of at least 10
   characters, and the `RMS_SETUP_TOKEN` from `.env`. This account is a super
   admin, not a restaurant login, and holds no restaurant permissions.
3. In the console, choose **New restaurant**. Enter the restaurant name, its
   sign-in code, the owner's name and a 4- or 6-digit admin PIN, and optionally a
   contact email and plan.
4. The server provisions an isolated database at
   `data/tenants/<code>/rms.db`, installs the role matrix, station list, store
   identity and the restaurant administrator, then shows the sign-in link, the
   restaurant code and the PIN **once**.
5. Hand those three values to the restaurant owner. They sign in at `/login`,
   pick the restaurant code, and manage their own menu, floor, staff, inventory
   and reports. Use **Suspend** in the console to block sign-in immediately.

Restaurants can also be created non-interactively — see `docs/MULTI_TENANT.md`.

### 4b. Single-store mode (legacy `/setup`)

1. Open `https://rms.example.com/setup` in a private browser session.
2. Enter the restaurant name, the first General Manager's name, a unique 4- or
   6-digit PIN (prefer 6), and the `RMS_SETUP_TOKEN` from `.env`.
3. Submit once. The server verifies the token, hashes the PIN with scrypt, and in
   one transaction creates only core roles/stations, settings, and that manager.
4. Sign in at `/login` with the new PIN and complete store settings, taxes,
   tables, staff, menu, and routing.

Initialization re-checks that the employee table is empty under an immediate
transaction and cannot be repeated. The token and PIN are not written to audit
values. `/setup` then reports that the workspace is already initialized.

After successful setup, blank `RMS_SETUP_TOKEN` in `.env` and recreate the app:

```bash
# RMS_SETUP_TOKEN=
docker compose up -d --force-recreate rms
curl -fsS http://127.0.0.1:3000/api/setup/status
```

`tokenConfigured` should now be false and `required` should also be false. Keep
`.env` readable only by administrators. Rotating `RMS_SECRET_KEY` invalidates all
existing staff sessions.

## 5. Updates and rollback

Take a backup before every update. Schema migrations run at application startup.

```bash
cd /opt/rms
./scripts/backup.sh
# Fetch/review and check out the intended release commit.
docker compose up -d --build rms
docker compose ps
docker compose logs --tail=100 rms
```

Do not roll back application code without confirming that newer schema migrations
are backward-compatible. Restore the matching database backup when necessary.
Deploy updates during a planned service window; a single container has a short
restart interruption.

## 5a. Troubleshooting: RMS_SECRET_KEY / startup refusal

`RMS_SECRET_KEY must be a stable random value of at least 32 characters in
production` (or the page "RMS is not ready to serve this page") means the
process is running with `RMS_ENV=production` (or `NODE_ENV=production`) but has
no usable signing key. RMS refuses to boot instead of issuing sessions with the
public development fallback.

The most common cause is copying `.env.example` to `.env` without filling the
value in: the template ships `RMS_SECRET_KEY=` blank on purpose, so an empty
value can never be mistaken for a configured one.

```bash
openssl rand -base64 48                  # copy the output
# then set it, and keep it stable:
#   .env            RMS_SECRET_KEY=<value>
#   compose.yml     read from the same .env (already wired)
#   systemd         EnvironmentFile=/secure/path/rms.env
#   Render          keep generateValue: true, or paste into Environment
sudo docker compose up -d --force-recreate
sudo docker compose logs --tail=40 rms   # the boot log names the exact problem
```

The startup error states which case applies — **empty**, **still the development
fallback**, or **shorter than 32 characters** — so fix that case only. Do not
"work around" the check by disabling it or by committing a key. Rotating the key
deliberately is fine, but it signs every staff and platform user out and makes
stored attendance-device keys undecryptable; re-enter those device keys after a
rotation. Never reuse the key across two deployments.

If the process exits immediately with this message, the deploy platform will
usually retry it. Keep the service stopped until the variable is set, otherwise
the retries only fill the log.

### 5a-i. AWS Amplify Hosting: logs repeat `RMS_SECRET_KEY ... refused to start`

Two Amplify-specific rules apply:

1. **Environment variables are per deployment, not per console session.**
   Setting `RMS_SECRET_KEY` under **App settings → Environment variables**
   updates the build environment only; the running compute keeps the previous
   values. After adding or changing the variable, trigger **Redeploy this
   version** (or push a commit). A missing `RMS_SECRET_KEY` at runtime makes
   the process exit by design — that is the repeated error you see. On boot
   the log prints a non-secret diagnostic (`NODE_ENV`, `RMS_ENV` and whether
   the variable is unset/empty/short, never its value), so read the first
   line of the block to see exactly what the compute sees.
2. **The compute filesystem is read-only except for `/tmp`.** Any startup or
   build step that creates links or copies files into application directories
   (for example `ln -s .next/server/chunks chunks`, or a wrapper that stages
   `.next` at launch) fails with `Read-only file system` on every request.
   This repository never creates symlinks: standalone assets are staged at
   build time by the `postbuild` hook (`scripts/prepare-standalone.mjs`) with
   plain file copies, and the startup scripts only verify the result. If your
   Amplify console's custom build or start settings contain an `ln -s` or
   similar command, remove it — the repo's `amplify.yml` supersedes console
   build defaults and is the reference configuration.

If the logs show both errors together, fix the environment variable first
(amplify.yml warns but never fails the build on purpose), then redeploy once;
do not add `ln` workarounds back.

3. **The Node version is selected only by `amplify.yml`.** The build image
   ignores `.node-version`, `.nvmrc` and `package.json` engines. The
   `nvm install 22.22.3 && nvm use 22.22.3` lines in `amplify.yml` pin the
   build Node (and, on Amplify SSR, the compute runtime follows whichever
   Node major built the app). RMS is built on the built-in `node:sqlite`
   module, which exists only from Node 22.5 and works without a flag only
   from 22.13 — with the wrong Node the build fails while "Collecting page
   data" with `ERR_UNKNOWN_BUILTIN_MODULE: node:sqlite`, and the npm
   `prebuild` hook (`scripts/check-node.mjs`) prints the same guidance. Keep
   the pin in sync with `.node-version`.
4. **SQLite storage on the read-only compute is ephemeral.** Without
   `RMS_DATA_DIR` (and without `DATABASE_URL`), startup falls back to a temp
   directory under `/tmp` and logs a warning; everything stored there is lost
   on every redeploy or cold start. For durable data set `DATABASE_URL` to a
   managed PostgreSQL database (e.g. Neon — see `.env.example`), which is the
   recommended configuration on Amplify.
5. **Quote buildspec commands containing `: `.** Amplify's buildspec parser
   rejects the whole file with `CustomerError: The commands provided in the
   buildspec are malformed` when a command line contains an unquoted
   colon-space (even inside an `echo`). Keep every command in `amplify.yml`
   either colon-free or wrapped in single quotes, and validate the file with
   a YAML parser after editing.
6. **502 Bad Gateway with `require() of ES Module /var/task/server.js ... not
   supported`.** Amplify's compute entry loads the standalone server with
   `require()` (CommonJS). Next.js writes `.next/standalone/server.js` as an ES
   module — and copies `"type": "module"` into the standalone `package.json` —
   whenever the project's `package.json` declares `"type": "module"`, and Node
   then refuses to `require()` it. The build never runs `server.js`, so the
   deployment reports success while every request returns 502. Keep
   `package.json` free of `"type": "module"`; `scripts/prepare-standalone.mjs`
   fails the build if the entry is ever an ES module again. The `.mjs` files
   under `scripts/` stay ES modules by extension.

```bash
# After merging to main and the deploy finishes, expect a healthy log line
# instead of the refusal:
curl -fsS https://<your-amplify-domain>/api/health
```

## 6. Consistent backups and restore

`scripts/backup-sqlite.ts` snapshots **every** database — `control.db`, the legacy
`rms.db` if present, and each `tenants/<code>/rms.db` — into one timestamped
directory, using SQLite's online `VACUUM INTO`, an fsync of each completed file,
an integrity check, and a `manifest.json` that lists what was captured. Local
retention applies to whole directories. The wrapper uploads the directory
recursively to S3 with server-side encryption using the instance role.

Never restore a partial directory: a registry row in `control.db` points at one
specific `tenants/<code>/rms.db`.

Test it manually, then install the daily cron entry (default 03:17 host time):

```bash
cd /opt/rms
chmod +x scripts/backup.sh
./scripts/backup.sh
ls -lh backups/
sudo cp deploy/rms-backup.cron /etc/cron.d/rms-backup
```

For off-site copies, set `RMS_BACKUP_S3_URI=s3://PRIVATE-BUCKET/rms` in `.env`.
Block public access, enable default encryption, versioning, and a lifecycle rule
on the bucket. Restrict the instance role to the backup prefix. EBS snapshots are
an additional layer, not a replacement for testing application-level restores.

Restore during a service window (use the actual timestamped directory):

```bash
cd /opt/rms
docker compose stop rms
mv data "data.before-restore-$(date +%s)"      # keep the old set intact
cp -a backups/rms-YYYY-MM-DDTHH-MM-SS data
rm -f data/*.db-wal data/*.db-shm data/tenants/*/*.db-wal data/tenants/*/*.db-shm
sudo chown -R 1000:1000 data
chmod -R go-rwx data
docker compose start rms
curl -fsS http://127.0.0.1:3000/api/session
```

The backup directory contains `control.db`, `manifest.json` and `tenants/…`, so
the platform accounts, the registry and every restaurant's data stay consistent
with each other.

Verify login, current settings, and recent orders. Practice this procedure on a
separate instance before relying on it.

## 7. Production boundaries

- **Payments:** provider SDK configuration and offline approval controls do not
  constitute certified EMV/card settlement. Complete a certified integration,
  provider onboarding, PCI responsibilities, webhook verification, and sandbox
  reconciliation before enabling live cards.
- **Printers and payment terminals:** the hardware check proves TCP reachability
  only. An EC2 server cannot automatically reach restaurant-LAN devices. Use a
  secured site agent/VPN with narrow firewall rules and test actual device
  protocols; do not expose raw printer/terminal ports to the internet.
- **Database:** SQLite permits this single-writer architecture only. Keep one app
  instance, use local durable storage, and migrate to managed PostgreSQL plus
  object storage/external queues before horizontal scaling or multi-region use.
- **Availability:** one EC2 instance is a single point of failure. Use EBS/S3
  backups, monitoring, alarms, and a tested recovery runbook. Managed PostgreSQL
  alone does not remove the need for session/shared-state and migration design.
- **Provider secrets:** non-empty `RMS_*` credential variables in `.env` override
  SQLite values and remain masked in the portal. Rotate them at the provider and
  restart/recreate the container. The current provider test buttons do not
  activate external delivery.

Demo seeding remains available for development. Production seed and destructive
reset commands refuse to run unless their explicit environment override is set;
those overrides should never be present in the normal production environment.
