# Server — shared Rendera server (prod host for dt-mail)

Status: **Planned** — nothing of dt-mail is on the server yet. Section A is the Owner's shared-server guide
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
| Domain | `dtmail.davidtacer.com` → A `178.105.246.70` (Owner, 2026-11-25). Cloudflare proxy **off** (DNS only), see B.3. |
| Folder | `/opt/dt-mail` (`chmod 700`, owner root) |
| Compose project | `name: dt-mail` → resources prefixed `dt-mail_` / `dt-mail-` |
| Ports (host, `127.0.0.1` only) | web `3200`, api `3201` (free in step 0) |
| Unpublished | worker health 3002, Postgres 5432, Redis 6379 (project network only) |
| Volumes | `dt-mail_pgdata`, `dt-mail_redisdata` |
| Memory limits | web 384m, api 384m, worker 256m, postgres 512m, redis 128m (≈ 1.6 GB total; 5.3 GiB was available in step 0) |
| Caddy | one appended block (B.1) |
| Secrets | `/opt/dt-mail/.env` (`chmod 600`): `DT_PG_PASSWORD`. Names in `infra/prod/env.example`. |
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
Caddy proxies WebSocket upgrades without extra configuration (needed from TASK-017).

### B.2 Change log
| Date | Change | By | Rendera check (A.7) |
|---|---|---|---|
| 2026-11-25 | DNS A record `dtmail` → `178.105.246.70`, Cloudflare proxy off | Owner | not needed (no server change) |
| 2026-11-25 | Step 0 read-only inspection (B.0) | Owner | not needed (read-only) |
| 2026-11-25 | Hetzner Cloud Firewall `rendera-crm-web` attached to `rendera-crm`: inbound only TCP 22/80/443, UDP 443, ICMP (any IPv4/IPv6); outbound unrestricted. Closes Twenty's port 3000, which was reachable from the internet (HTTP 200) because Docker-published ports bypass the host firewall. Port 3333 was already closed. Rollback: detach the firewall in the Hetzner console. | Owner (agent wrote the steps) | from outside: 3000 and 3333 timeout; `app.rendera.si/api/health` ok, db ok; `crm.rendera.si` 200; `crm-push.rendera.si` 404 (answers) |

### B.3 Cloudflare proxy: keep it off
Decision (agent, 2026-11-25): leave `dtmail` as **DNS only** (grey cloud).
- With the proxy on, Cloudflare terminates TLS and sees every request in clear text: mail bodies, attachments and
  sign-in passwords (ADR-012). That adds a processor for personal data (GDPR) for no gain.
- Caddy gets and renews its certificate directly; with the proxy on it would need SSL mode "Full (strict)".
- Uploads through the proxy are capped at 100 MB on the free plan, and long-lived WebSockets can be cut.
Turn it on only if the server is attacked (DDoS) and the Owner accepts the trade-off; then by a new ADR.
