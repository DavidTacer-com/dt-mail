# Server — shared Rendera server (prod host for dt-mail)

Status: **Live** — dt-mail prod runs on this server since 2026-11-27 (first deploy `1f65221`, TASK-003b). Section A is the Owner's shared-server guide
(received 2026-11-25), kept here because git is the source of truth. Section B is what dt-mail takes on the server.
Update section B in the same PR as every server change. **Read all of it before giving the Owner any server command.**

The agent never runs anything on the server (`.claude/settings.json` denies ssh/scp/rsync). It prepares complete,
checked copy-paste blocks; the Owner runs them and pastes the output back. Every block that **writes** on the server
waits for his explicit "ok" (A.8).

---

## A. Shared server guide (Owner, 2026-11-25)

### A.1 The situation
dt-mail is a new, separate app on a server that already runs production software for another client (Rendera).
No shared database, code or secrets; the server is shared only to save cost. **First duty: do not break what is
already there.** If a plan touches existing services, files, ports, Docker resources, Caddy blocks, cron jobs or SSH
keys — stop and ask the Owner first. If unsure whether something belongs to Rendera, assume it does, and ask.

### A.2 Server facts
| What | Value |
|---|---|
| IP | `178.105.246.70` |
| Hostname | `rendera-crm` |
| Access | `ssh root@178.105.246.70` with the Owner's key. No password or key is ever given in chat. The Owner runs the commands. |
| Reverse proxy / TLS | Caddy as a system service, `/etc/caddy/Caddyfile`, listens on 80/443, automatic certificates |
| Containers | Docker + Docker Compose v2 |
| Node processes | pm2 (one legacy process) |

**Wrong-server warning.** `178.104.83.252` is a different server (Leadko). Never ssh/scp to it; a mix-up of the two
IPs already caused a production incident. Check the IP before every ssh/scp command, and every block for the Owner
starts with:
```bash
hostname -I | grep -q 178.105.246.70 && echo "OK: Rendera server" || echo "WRONG SERVER — STOP"
```

### A.3 Already running — do not touch
| Service | Where | Host port | Public URL | Notes |
|---|---|---|---|---|
| RenderaCRM (production) | `/opt/rendera`, compose project `rendera` (`rendera-app-1`, `rendera-worker-1`, `rendera-db-1`) | app `127.0.0.1:3100`; DB unpublished | `https://app.rendera.si` | Live CRM. Postgres volume `rendera_pgdata`. Operated only via `/opt/rendera/rendera`. |
| RenderaCRM auto-deploy | GitHub Actions → SSH, forced-command key in `/root/.ssh/authorized_keys` (`command="/opt/rendera/deploy-hook"…`) | — | — | Never edit or remove that line. |
| RenderaCRM backups | root crontab `30 2 * * * /opt/rendera/rendera backup …` → `/opt/rendera/backups/` | — | — | Never edit existing cron lines. |
| Twenty CRM (legacy) | `/opt/twenty` (Docker) | 3000 | `https://crm.rendera.si` | Runs until the Owner shuts it down. |
| Push server (legacy) | `/opt/push-server`, pm2 `push-server` | 3333 | `https://crm-push.rendera.si` | No `pm2 restart all` / `delete` / `save`. |
| Caddy | `/etc/caddy/Caddyfile` | 80, 443 | — | Blocks for the three domains above. |

Known ports in use: 80, 443, 3000, 3100, 3333, plus whatever Twenty's containers publish. Always check (A.5).

### A.4 Forbidden (unless the Owner says yes for that exact command)
- Changing anything inside `/opt/rendera`, `/opt/twenty`, `/opt/push-server` (reading to learn is fine).
- `docker system prune`, `docker volume prune`, `docker image prune -a`, `docker network prune`. Clean up only our
  own resources, by name.
- `docker compose down -v` outside our folder; removing volumes we did not create.
- `docker stop/rm/restart` on containers that are not ours; restarting the Docker daemon.
- Editing or replacing existing Caddy blocks; `systemctl restart caddy` (only `reload` after `validate`).
- `pm2 restart all`, `pm2 delete all`, `pm2 save`, `pm2 kill`.
- Editing existing lines in crontab, `/root/.ssh/authorized_keys`, `/etc/ssh/sshd_config`.
- Firewall changes (ufw, iptables, nft), `apt upgrade`, upgrading Docker or Caddy, kernel changes, reboot.
- Binding to `0.0.0.0` / a public port. Everything goes through Caddy.
- Secrets in git, docs or chat. Docs name only where a secret lives (e.g. `/opt/dt-mail/.env`).

### A.5 Step 0 — look before building (read-only)
```bash
hostname -I | grep -q 178.105.246.70 && echo "OK: Rendera server" || echo "WRONG SERVER — STOP"
hostname -I; uname -a; cat /etc/os-release | head -3
nproc; free -h; df -h /
docker version --format '{{.Server.Version}}'; docker compose version
docker compose ls
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Ports}}\t{{.Status}}'
docker volume ls; docker network ls
ss -tlnp
cat /etc/caddy/Caddyfile
crontab -l
pm2 ls
ls -la /opt
```
If RAM is tight or the disk is over ~70 %, tell the Owner before adding anything.

### A.6 How to add an app
1. **Own folder, own compose project:** everything in `/opt/<app>` (`chmod 700`); compose file starts with
   `name: <app>`; compose is run only from that folder or with `-p <app>`.
2. **Ports:** publish only to `127.0.0.1` on a free port (check `ss -tlnp`; not 3000, 3100, 3333). Databases and
   Redis publish no port.
3. **Data:** own database container and named volume; never connect to `rendera-db-1`. Per service:
   `restart: unless-stopped`, `mem_limit` (from step 0), `json-file` logging with `max-size: 10m`, `max-file: 3`.
   Secrets in `/opt/<app>/.env` (`chmod 600`), `env.example` without values in git.
4. **Domain and HTTPS:** Owner creates the DNS A record → `178.105.246.70`. Back up the Caddyfile, **append** a new
   block at the end, `caddy validate`, then `systemctl reload caddy`. If validate fails: restore the backup, no reload.
5. **Backups:** own script in `/opt/<app>/`, output `/opt/<app>/backups/` with retention; one new crontab line at a
   minute other than 02:30.
6. **CI deploys:** own key with its own forced command (`command="/opt/<app>/deploy-hook",no-pty,no-port-forwarding,…`)
   appended as a new line to `authorized_keys`. Never reuse Rendera's key or script.

### A.7 After every server change — prove Rendera still works
```bash
curl -fsS https://app.rendera.si/api/health          # → {"status":"ok",…,"db":"ok"}
curl -sS -o /dev/null -w '%{http_code}\n' https://crm.rendera.si          # 200 or 302
docker ps --format '{{.Names}}\t{{.Status}}' | grep rendera                # app/worker/db Up (healthy)
pm2 ls                                                                      # push-server online
```
If any of these broke: revert immediately (restore the Caddyfile backup, `docker compose -p dt-mail down` for our
project only) and tell the Owner.

### A.8 Working rules
- Every command that writes on the server: show the exact commands, wait for "ok". Read-only (A.5) is fine.
- Copy-paste blocks are complete and checked; paths and IP double-checked.
- Every decision, port, domain, path and cron line is recorded in section B. Tell the Owner which port and domain
  dt-mail took, so Rendera's docs can list them too.

---

## B. What dt-mail uses on this server (ADR-018, ADR-019)

Values confirmed from the step 0 output (A.5) of 2026-11-25 13:10 UTC (see B.0).
Step 0 must run **on the server** (after `ssh root@178.105.246.70`), never on the Owner's own computer; the first
line of every block detects the wrong machine (a run on the Owner's Mac on 2026-11-25 correctly printed
`WRONG SERVER — STOP`).

| Item | Value |
|---|---|
| Environment on this server | `prod` only. There is no deployed dev (ADR-019). |
| Domain | `https://dtmail.davidtacer.com` (live 2026-11-27) → A `178.105.246.70` (Owner, 2026-11-25). Cloudflare proxy **off** (DNS only), see B.3. |
| Folder | `/opt/dt-mail` (`chmod 700`, owner root) |
| Compose project | `name: dt-mail` → resources prefixed `dt-mail_` / `dt-mail-` |
| Ports (host, `127.0.0.1` only) | web `3200`, api `3201` (free in step 0) |
| Unpublished | worker health 3002, Postgres 5432, Redis 6379 (project network only) |
| Volumes | `dt-mail_pgdata`, `dt-mail_redisdata` |
| Memory limits | web 384m, api 384m, worker 256m, postgres 512m, redis 128m (≈ 1.6 GB total; 5.3 GiB was available in step 0) |
| Caddy | one appended block (B.1) |
| Secrets | `/opt/dt-mail/.env` (`chmod 600`): `DT_PG_PASSWORD`. Names in `infra/prod/env.example`. Key files in `/opt/dt-mail/secrets` (700, uid 1000): `vault-keys` (ADR-024), `vapid-key.pem` (Web Push, ADR-058; Owner step in `docs/technical/push.md`) |
| Outbound (egress) | Web Push (TASK-022): the worker calls `web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `*.notify.windows.com` on 443. No outbound firewall today; check command in `docs/technical/push.md` |
| Deploy key | own ed25519 key, forced command `/opt/dt-mail/deploy-hook`; private half only in GitHub environment `prod` (`PROD_SSH_PRIVATE_KEY`) |
| Backups | `/opt/dt-mail/backup.sh` → `/opt/dt-mail/backups/`, 14 days; root crontab line at 03:15 (Rendera: 02:30) |

### B.0 Step 0 result (2026-11-25 13:10 UTC, read-only, run by the Owner on the server)
| Item | Value |
|---|---|
| Wrong-server check | `OK: Rendera server` |
| OS / kernel | Ubuntu 26.04 LTS, Linux 7.0.0-43 ("System restart required" and 67 pending updates shown at login — Owner's call, not ours) |
| CPU / RAM / swap | 4 vCPU / 7.6 GiB total, 2.3 GiB used, 5.3 GiB available / **no swap** |
| Disk `/` | 150 GB, 19 GB used (14 %) |
| Docker / Compose | 29.5.3 / v5.1.4 |
| Compose projects | `rendera` (3 containers), `twenty` (4 containers) |
| Listening ports | 22, 53 (resolver, local), 80, 443 (Caddy), 2019 (Caddy admin, 127.0.0.1), 3000 (Twenty, **all interfaces**), 3100 (Rendera, 127.0.0.1), 3333 (push-server, all interfaces) |
| Volumes | `rendera_pgdata`, `twenty_db-data`, `twenty_server-local-data` |
| Networks | `bridge`, `host`, `none`, `rendera_default`, `twenty_default` |
| Caddyfile | three blocks: `crm.rendera.si`, `crm-push.rendera.si`, `app.rendera.si` |
| Root crontab | one line, Rendera backup at 02:30 |
| pm2 | `push-server` online |
| `/opt` | `containerd`, `push-server`, `rendera`, `twenty` — no `dt-mail` yet |

Consequences for dt-mail: ports 3200/3201 are free; memory limits as in the table above leave room for Rendera and
Twenty; no swap means a container over its `mem_limit` is killed instead of slowing the host — the limits are the
safety net. Ports 3000 and 3333 listen on all interfaces, outside Caddy; since 2026-11-25 the Hetzner Cloud Firewall
(B.2) blocks every inbound port except 22, 80 and 443, so they are no longer reachable from the internet.
A new public port for anything on this server needs a firewall rule in the Hetzner console; dt-mail needs none.

### B.1 Caddy block (appended at the end, never editing other blocks)
```
dtmail.davidtacer.com {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
	}
	request_body {
		max_size 30MB
	}
	handle /api/* {
		reverse_proxy 127.0.0.1:3201
	}
	handle {
		reverse_proxy 127.0.0.1:3200
	}
}
```
Realtime (TASK-017, ADR-042) uses server-sent events on `/api/v1/sync/events`, a plain long GET: this block needs **no
change**. Tested locally with `caddy:2.10-alpine` and exactly this block (`encode zstd gzip` included): events reach
the browser at once and uncompressed (the api sends `Cache-Control: no-store, no-transform`). Caddy also flushes
`text/event-stream` responses immediately by itself. Nothing for the Owner to run.

### B.2 Change log
| Date | Change | By | Rendera check (A.7) |
|---|---|---|---|
| 2026-11-25 | DNS A record `dtmail` → `178.105.246.70`, Cloudflare proxy off | Owner | not needed (no server change) |
| 2026-11-25 | Step 0 read-only inspection (B.0) | Owner | not needed (read-only) |
| 2026-11-27 11:39 | B.4.1: `/opt/dt-mail` (700), `backups/` (700), `.env` (600) with a generated 64-hex `DT_PG_PASSWORD` | Owner | not needed (new files only) |
| 2026-11-27 | B.4.2: `/opt/dt-mail/deploy-hook` and `backup.sh` (700); sha256 `411cb6de…8634f04` and `98219e04…f655d022a` equal to the repo; refusal test exit 1 | Owner | not needed (new files only) |
| 2026-11-27 | B.4.3: one line appended to `/root/.ssh/authorized_keys` (3 → 4 lines), `command="/opt/dt-mail/deploy-hook",restrict` + key `dt-mail-prod-deploy`; Rendera's line still present; test from the Mac: refused, exit 1. Backup `authorized_keys.bak-<date>` | Owner | not needed (append only) |
| 2026-11-27 11:42 | B.4.4: Caddy block for `dtmail.davidtacer.com` appended, `Valid configuration`, reloaded (not restarted). Backup `Caddyfile.bak-<date>`. The `not formatted … line 2` warning is about Rendera's existing block, left as is | Owner | `app.rendera.si` ok, db ok; `crm.rendera.si` 200; rendera containers up; push-server online |
| 2026-11-27 | B.4.5: GitHub environment `prod` (branch `main`), secrets `PROD_SSH_HOST`, `PROD_SSH_PRIVATE_KEY`, `PROD_SSH_KNOWN_HOSTS`; host key fingerprint on the Mac equal to the server's ED25519 key | Owner | not needed (GitHub only) |
| 2026-11-27 11:53 | B.4.6: branch `main` created from `dev`; *Deploy prod* started by hand (run 45994191598): images 1 m 43 s, deploy 46 s, `deploy-hook: 1f65221… deployed`, `smoke OK` at `https://dtmail.davidtacer.com` | Owner + CI | five `dt-mail-*` containers healthy next to rendera/twenty (all up) |
| 2026-11-27 12:02 | B.4.7: root crontab line `15 3 * * * /opt/dt-mail/backup.sh …` appended (Rendera's 02:30 line unchanged); first backup `dtmail-20261127T120234Z.dump` 831 bytes. Backup `crontab.bak-<date>` | Owner | `app.rendera.si` ok, db ok |
| 2026-11-27 | B.4.2 run again for TASK-004 (ADR-021): `/opt/dt-mail/deploy-hook` replaced, sha256 `b267532f…a405a07b5d4` and `backup.sh` `98219e04…f655d022a` equal to the repo; syntax ok; refusal test exit 1. Server Compose: v5.1.4 | Owner | not needed (dt-mail files only) |
| 2026-11-27 12:58 | Release 9e66375 (TASK-004), *Deploy prod* run 46002728437: images 2 m 13 s, deploy 35 s; `dt-db: up 0001_baseline: Success`, `previous: 1f65221…`, smoke OK | Owner (merge) + CI | not needed (dt-mail project only) |
| 2026-11-27 | Owner's second Mac: its `id_rsa` public key (SHA256 `I89aRRPM…FAE0No`) appended to `/root/.ssh/authorized_keys` (was missing; checked with `ssh-keygen -lf … \| grep -c` → 0, then added); login without password works | Owner | not needed (append only) |
| 2026-11-27 | Vault key created: `/opt/dt-mail/secrets` (700, uid 1000) and `vault-keys` (600, uid 1000) via the block in `docs/technical/vault.md` §Production; key never printed in chat; off-server copy in the Owner's password manager (Owner's report). Status check (`dt-vault status`) pending until the first release with TASK-007 | Owner | not needed (new files only) |
| 2026-11-28 07:15 | Release eb78d05 (beta), *Deploy prod* run 46120022737: migrations 0002–0019, smoke OK. Owner: `dt-vault status` → `loaded key versions 1; active 1`, after his sign-in `key version 1: 1 credential(s)` | Owner (merge) + CI | not needed (dt-mail project only) |
| 2026-11-28 | Release e2f664f (#74): drafts folder pickup, native-looking message body; no migration, smoke OK | Owner (merge) + CI | not needed (dt-mail project only) |
| 2026-11-28 | Release 63f887f (#82), *Deploy prod* run 46186930959: migrations 0020–0021, smoke OK. Before the merge the Owner checked `users` without a primary mailbox: 0 | Owner (merge) + CI | not needed (dt-mail project only) |
| 2026-11-25 | Hetzner Cloud Firewall `rendera-crm-web` attached to `rendera-crm`: inbound only TCP 22/80/443, UDP 443, ICMP (any IPv4/IPv6); outbound unrestricted. Closes Twenty's port 3000, which was reachable from the internet (HTTP 200) because Docker-published ports bypass the host firewall. Port 3333 was already closed. Rollback: detach the firewall in the Hetzner console. | Owner (agent wrote the steps) | from outside: 3000 and 3333 timeout; `app.rendera.si/api/health` ok, db ok; `crm.rendera.si` 200; `crm-push.rendera.si` 404 (answers) |

### B.4 Install steps (Owner runs them; each block only after he says "ok")

Order: B.4.1 → B.4.2 → B.4.3 → B.4.4 on the server, then B.4.5 in GitHub, then the first deploy (B.4.6), then the
cron line (B.4.7). Every block runs only on `rendera-crm` (the `if` refuses anywhere else) and is followed by the
Rendera check (A.7). Paste each block's output back to the agent; it records the result in B.2.

**B.4.1 Folder and `.env`** (the database password is generated on the server and never shown in chat; to keep
your own copy, read it once with `cat /opt/dt-mail/.env` and store it in your password manager):
```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  mkdir -p /opt/dt-mail/backups && chmod 700 /opt/dt-mail /opt/dt-mail/backups
  if [ ! -f /opt/dt-mail/.env ]; then
    (umask 077; printf 'DT_PG_PASSWORD=%s\n' "$(openssl rand -hex 32)" > /opt/dt-mail/.env)
  fi
  chmod 600 /opt/dt-mail/.env
  ls -la /opt/dt-mail; grep -c '^DT_PG_PASSWORD=.\{64\}$' /opt/dt-mail/.env
else echo "WRONG SERVER — STOP"; fi
```
Expected: the folder listing and `1`.

**B.4.2 Deploy hook and backup script** (exact copies of `infra/prod/deploy-hook` and `infra/prod/backup.sh` from
`dev`; when those files change, this block is regenerated and run again):
```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
cat > /opt/dt-mail/deploy-hook <<'DTMAIL_EOF'
#!/bin/sh
# dt-mail deploy hook (TASK-003b, ADR-018). Installed by the Owner at /opt/dt-mail/deploy-hook (root, mode 700) and
# run ONLY as the forced command of the dt-mail deploy key in /root/.ssh/authorized_keys.
#   Input: SSH_ORIGINAL_COMMAND = the 40-hex commit SHA; stdin line 1 = registry user, line 2 = registry token.
#   It touches only compose project "dt-mail", images ghcr.io/davidtacer-com/dt-mail-* and files in /opt/dt-mail.
#   Never a prune command, never another project's containers (docs/SERVER.md §A.4).
set -eu
umask 077

DIR=${DT_DEPLOY_DIR:-/opt/dt-mail}
PROJECT=dt-mail
REGISTRY=ghcr.io/davidtacer-com
EXPECTED_HOST=rendera-crm
APPS="web api worker"

fail() { echo "deploy-hook: $*" >&2; exit 1; }

sha=${SSH_ORIGINAL_COMMAND:-}
case "$sha" in
  "" | *[!0-9a-f]*) fail "refused: expected a 40-character lowercase hex SHA" ;;
esac
[ "${#sha}" -eq 40 ] || fail "refused: expected a 40-character lowercase hex SHA"
[ "$(hostname)" = "$EXPECTED_HOST" ] || fail "refused: this is not $EXPECTED_HOST"
[ -d "$DIR" ] || fail "refused: $DIR does not exist"
[ -f "$DIR/.env" ] || fail "refused: $DIR/.env is missing"
cd "$DIR"

IFS= read -r reg_user || true
IFS= read -r reg_token || true
[ -n "${reg_user:-}" ] && [ -n "${reg_token:-}" ] || fail "refused: registry credentials missing on stdin"

echo "deploy-hook: deploying $sha"
# Own Docker client config: login/logout never touch root's shared ~/.docker (Rendera deploys as root too).
export DOCKER_CONFIG="$DIR/.docker"
mkdir -p "$DOCKER_CONFIG" && chmod 700 "$DOCKER_CONFIG"
trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
printf '%s' "$reg_token" | docker login ghcr.io -u "$reg_user" --password-stdin >/dev/null
unset reg_token
for app in $APPS; do
  docker pull -q "$REGISTRY/dt-mail-$app:$sha" >/dev/null || fail "pull of dt-mail-$app:$sha failed; running version unchanged"
done
docker logout ghcr.io >/dev/null 2>&1 || true

# The compose file of this exact SHA ships inside the api image (ADR-018).
cid=$(docker create "$REGISTRY/dt-mail-api:$sha")
docker cp "$cid:/app/deploy/compose.yml" "$DIR/compose.yml.new" || { docker rm "$cid" >/dev/null; fail "compose.yml not found in the api image"; }
docker rm "$cid" >/dev/null
mv "$DIR/compose.yml.new" "$DIR/compose.yml"

previous=$(cat "$DIR/DEPLOYED_SHA" 2>/dev/null || true)
if [ "$previous" = "$sha" ]; then previous=$(cat "$DIR/PREVIOUS_SHA" 2>/dev/null || true); fi

# After a failed `up` or health check the new containers may be running: record it and say how to roll back.
failed() {
  echo "$sha" > "$DIR/FAILED_SHA"
  fail "$1; DEPLOYED_SHA still names the last good version. Roll back: run 'Deploy prod' with sha=${previous:-<previous>}"
}

# Pending migrations run before anything is replaced (TASK-004, ADR-020): `up` stops the old app containers before
# it checks depends_on, so a migration failing inside `up` would leave nothing serving. Compose files from before
# TASK-004 have no `migrate` service (rollback) and skip this step. `--no-deps`: postgres keeps running untouched.
services=$(DT_IMAGE_TAG=$sha docker compose -p "$PROJECT" -f "$DIR/compose.yml" config --services) \
  || fail "compose.yml of $sha is invalid; running version unchanged"
if printf '%s\n' "$services" | grep -qx migrate; then
  DT_IMAGE_TAG=$sha docker compose -p "$PROJECT" -f "$DIR/compose.yml" run --rm --no-deps -T migrate || {
    echo "$sha" > "$DIR/FAILED_SHA"
    fail "migrations of $sha failed; nothing was replaced, the running version keeps serving"
  }
fi

DT_IMAGE_TAG=$sha docker compose -p "$PROJECT" -f "$DIR/compose.yml" up -d --wait --wait-timeout 300 --remove-orphans \
  || failed "compose up did not get healthy within 300 s"

health=$(DT_IMAGE_TAG=$sha docker compose -p "$PROJECT" -f "$DIR/compose.yml" exec -T worker wget -qO- http://127.0.0.1:3002/healthz) \
  || failed "worker health check failed"
case "$health" in
  *"\"sha\":\"$sha\""*) ;;
  *) failed "worker reports a different SHA: $health" ;;
esac

if [ -n "$previous" ] && [ "$previous" != "$sha" ]; then echo "$previous" > "$DIR/PREVIOUS_SHA"; fi
echo "$sha" > "$DIR/DEPLOYED_SHA"
rm -f "$DIR/FAILED_SHA"

# Keep the deployed and the previous images (rollback); remove older dt-mail-* tags by name.
docker image ls --filter "reference=$REGISTRY/dt-mail-*" --format '{{.Repository}}:{{.Tag}}' | while IFS= read -r ref; do
  tag=${ref##*:}
  if [ "$tag" != "$sha" ] && [ "$tag" != "$previous" ]; then
    docker image rm "$ref" >/dev/null 2>&1 || true
  fi
done

echo "deploy-hook: $sha deployed (previous: ${previous:-none})"
DTMAIL_EOF
cat > /opt/dt-mail/backup.sh <<'DTMAIL_EOF'
#!/bin/sh
# dt-mail database backup (TASK-003b). Installed at /opt/dt-mail/backup.sh (root, mode 700); root crontab at 03:15:
#   15 3 * * * /opt/dt-mail/backup.sh >> /opt/dt-mail/backups/backup.log 2>&1
# Writes /opt/dt-mail/backups/dtmail-<UTC>.dump (pg_dump custom format, mode 600), keeps 14 days
# (find -mtime +13 = older than 14 full days).
# Logs only file names and sizes. Restore: docs/SERVER.md §B.5.
set -eu
umask 077

DIR=${DT_DEPLOY_DIR:-/opt/dt-mail}
PROJECT=${DT_COMPOSE_PROJECT:-dt-mail}
KEEP_DAYS=${DT_BACKUP_KEEP_DAYS:-14}
backups="$DIR/backups"
mkdir -p "$backups"

file="$backups/dtmail-$(date -u +%Y%m%dT%H%M%SZ).dump"
if ! docker exec "$PROJECT-postgres-1" pg_dump -U dtmail -d dtmail -Fc > "$file.part"; then
  rm -f "$file.part"
  echo "$(date -u +%FT%TZ) backup FAILED (pg_dump)" >&2
  exit 1
fi
[ -s "$file.part" ] || { rm -f "$file.part"; echo "$(date -u +%FT%TZ) backup FAILED (empty dump)" >&2; exit 1; }
mv "$file.part" "$file"

find "$backups" -maxdepth 1 -name 'dtmail-*.dump' -type f -mtime +"$((KEEP_DAYS - 1))" -exec rm -f {} +
echo "$(date -u +%FT%TZ) backup ok $(basename "$file") $(wc -c < "$file") bytes; kept $(find "$backups" -maxdepth 1 -name 'dtmail-*.dump' | wc -l) files"
DTMAIL_EOF
  chmod 700 /opt/dt-mail/deploy-hook /opt/dt-mail/backup.sh
  sh -n /opt/dt-mail/deploy-hook && sh -n /opt/dt-mail/backup.sh && echo "syntax ok"
  sha256sum /opt/dt-mail/deploy-hook /opt/dt-mail/backup.sh
  SSH_ORIGINAL_COMMAND="not-a-sha" /opt/dt-mail/deploy-hook < /dev/null; echo "refusal test exit=$?"
else echo "WRONG SERVER — STOP"; fi
```
Expected: `syntax ok`, two checksums (the agent compares them with the repo), and
`deploy-hook: refused: expected a 40-character lowercase hex SHA` with `refusal test exit=1`.

**B.4.3 Deploy key** — first on your Mac (creates a new key pair used only by GitHub Actions for dt-mail):
```bash
ssh-keygen -t ed25519 -N "" -C dt-mail-prod-deploy -f ~/.ssh/dt-mail-prod-deploy
cat ~/.ssh/dt-mail-prod-deploy.pub
```
Then on the server, with the **whole** `.pub` line pasted between the quotes (it starts with `ssh-ed25519` and ends
with `dt-mail-prod-deploy`; the public half is not a secret). This appends one new line and changes no other line:
```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  PUB='PASTE-THE-PUB-LINE-HERE'
  case "$PUB" in "ssh-ed25519 "*" dt-mail-prod-deploy") ;; *) echo "PUB is not the dt-mail key — nothing changed"; PUB="";; esac
  if [ -n "$PUB" ]; then
    cp /root/.ssh/authorized_keys /root/.ssh/authorized_keys.bak-$(date +%Y%m%d-%H%M)
    echo "lines before: $(wc -l < /root/.ssh/authorized_keys)"
    if ! grep -q '^command="/opt/dt-mail/deploy-hook",restrict ssh-ed25519 .* dt-mail-prod-deploy$' /root/.ssh/authorized_keys; then
      [ -z "$(tail -c1 /root/.ssh/authorized_keys)" ] || echo >> /root/.ssh/authorized_keys
      printf 'command="/opt/dt-mail/deploy-hook",restrict %s\n' "$PUB" >> /root/.ssh/authorized_keys
    fi
    echo "lines after:  $(wc -l < /root/.ssh/authorized_keys)"; grep -c 'opt/rendera/deploy-hook' /root/.ssh/authorized_keys
    tail -n 1 /root/.ssh/authorized_keys | cut -c1-60
  fi
else echo "WRONG SERVER — STOP"; fi
```
Expected: `lines after` one higher than `lines before` (two higher if the file lacked a final newline), `1` (Rendera's key line still there), and the new line starting with
`command="/opt/dt-mail/deploy-hook",restrict ssh-ed25519`. `restrict` turns off port, agent and X11 forwarding and
the terminal; the key can only run the hook. Test from your Mac (must print the refusal, not a shell):
```bash
ssh -i ~/.ssh/dt-mail-prod-deploy -o IdentitiesOnly=yes root@178.105.246.70 "ls /" < /dev/null; echo "exit=$?"
```
Expected: `deploy-hook: refused: expected a 40-character lowercase hex SHA`, `exit=1`.

**B.4.4 Caddy block** (backup, append, validate, reload only if valid; otherwise restore):
```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  bak=/etc/caddy/Caddyfile.bak-$(date +%Y%m%d-%H%M)
  cp /etc/caddy/Caddyfile "$bak"
  if grep -q '^dtmail.davidtacer.com ' /etc/caddy/Caddyfile; then echo "block already present"; else
cat >> /etc/caddy/Caddyfile <<'DTMAIL_EOF'

dtmail.davidtacer.com {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
	}
	request_body {
		max_size 30MB
	}
	handle /api/* {
		reverse_proxy 127.0.0.1:3201
	}
	handle {
		reverse_proxy 127.0.0.1:3200
	}
}
DTMAIL_EOF
  fi
  if caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile; then systemctl reload caddy && echo "caddy reloaded";
  else cp "$bak" /etc/caddy/Caddyfile; echo "INVALID — restored $bak, not reloaded"; fi
curl -fsS https://app.rendera.si/api/health; echo
curl -sS -o /dev/null -w 'crm: %{http_code}\n' https://crm.rendera.si
docker ps --format '{{.Names}}\t{{.Status}}' | grep rendera
pm2 ls
else echo "WRONG SERVER — STOP"; fi
```
Expected: `Valid configuration`, `caddy reloaded`, and the Rendera checks as in A.7. Until the first deploy
`https://dtmail.davidtacer.com` answers 502 (nothing listens on 3200 yet); that is expected.

**B.4.5 GitHub environment `prod`** (browser): repository → Settings → Environments → New environment `prod` →
Deployment branches and tags: *Selected branches* → add `main`. Then add environment secrets:

| Secret | Value |
|---|---|
| `PROD_SSH_HOST` | `178.105.246.70` |
| `PROD_SSH_PRIVATE_KEY` | the whole content of `~/.ssh/dt-mail-prod-deploy` on your Mac (`pbcopy < ~/.ssh/dt-mail-prod-deploy`), including the BEGIN/END lines |
| `PROD_SSH_KNOWN_HOSTS` | output of `ssh-keyscan -t ed25519 178.105.246.70 2>/dev/null` on your Mac |

Check the host key before saving it: `ssh-keyscan -t ed25519 178.105.246.70 2>/dev/null | ssh-keygen -lf -` on the
Mac must print the same fingerprint as `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the server.
Afterwards you may delete the private key from the Mac (`rm ~/.ssh/dt-mail-prod-deploy`); a new key is cheap.

**B.4.6 First deploy:** create branch `main` from `dev` (GitHub → Branches → New branch `main`, source `dev`). The
push starts the workflow *Deploy prod*; the agent watches it and reports the run. If no run starts (the newest
commit only touched docs), start it by hand: Actions → *Deploy prod* → Run workflow on `main` with the SHA field empty. Later releases: merge a PR
`dev → main`.

**B.4.7 Backup cron line** (after the first deploy; appends one line, changes no other):
```bash
if hostname -I | grep -q 178.105.246.70; then echo "OK: Rendera server"
  crontab -l > /root/crontab.bak-$(date +%Y%m%d-%H%M)
  crontab -l | grep -q '/opt/dt-mail/backup.sh' \
    || (crontab -l; echo '15 3 * * * /opt/dt-mail/backup.sh >> /opt/dt-mail/backups/backup.log 2>&1') | crontab -
  crontab -l
  /opt/dt-mail/backup.sh && ls -l /opt/dt-mail/backups
else echo "WRONG SERVER — STOP"; fi
```
Expected: Rendera's 02:30 line unchanged plus the new 03:15 line, `backup ok dtmail-<time>.dump …` and the file.

### B.5 Operations
| Task | How |
|---|---|
| Deployed version | `cat /opt/dt-mail/DEPLOYED_SHA` (previous: `PREVIOUS_SHA`; a failed attempt leaves `FAILED_SHA`), or `https://dtmail.davidtacer.com/api/v1/health` |
| Rollback | GitHub → Actions → *Deploy prod* → Run workflow on `main` with the SHA from `PREVIOUS_SHA`. No rebuild. |
| Status | `cd /opt/dt-mail && DT_IMAGE_TAG=$(cat DEPLOYED_SHA) docker compose -p dt-mail ps` |
| Logs | `docker logs --tail 200 dt-mail-api-1` (also `-web-1`, `-worker-1`); logs carry no mail content |
| Migrations (TASK-004) | The hook applies them with `run --rm --no-deps migrate` before `up`; that output (`dt-db: up <name>: Success`) is in the *Deploy prod* job log. `docker logs dt-mail-migrate-1` shows the second, inside `up`, which prints `dt-db: nothing to do`. Applied list: `docker exec dt-mail-postgres-1 psql -U dtmail -d dtmail -c 'select name, timestamp from kysely_migration order by name'` |
| Backup now | `/opt/dt-mail/backup.sh` |
| Restore (overwrites the dt-mail database) | `docker exec -i dt-mail-postgres-1 pg_restore -U dtmail -d dtmail --clean --if-exists --no-owner < /opt/dt-mail/backups/<file>.dump` — only with the Owner's "ok" |
| Restore drill (never touches prod data) | `docs/guides/task-024-runbook.sl.md` steps 2–4: newest dump into a throwaway `dt-mail-restore-drill` container with `--network none`, read-only comparison with prod, vault check, removal (TASK-024) |
| Stop dt-mail only | `cd /opt/dt-mail && DT_IMAGE_TAG=$(cat DEPLOYED_SHA) docker compose -p dt-mail down` (never `-v`, never another project) |

### B.3 Cloudflare proxy: keep it off
Decision (agent, 2026-11-25): leave `dtmail` as **DNS only** (grey cloud).
- With the proxy on, Cloudflare terminates TLS and sees every request in clear text: mail bodies, attachments and
  sign-in passwords (ADR-012). That adds a processor for personal data (GDPR) for no gain.
- Caddy gets and renews its certificate directly; with the proxy on it would need SSL mode "Full (strict)".
- Uploads through the proxy are capped at 100 MB on the free plan, and long-lived WebSockets can be cut.
Turn it on only if the server is attacked (DDoS) and the Owner accepts the trade-off; then by a new ADR.
