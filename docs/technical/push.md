# Web Push — new mail notifications (TASK-022, ADR-058)

Status: Built (TASK-022-2…022-5). Live only after a release and the Owner's key step below.

## Pieces
| Piece | Where | What |
|---|---|---|
| Crypto, VAPID, send, text | `packages/push` | RFC 8291 aes128gcm encryption (+ decrypt for tests), VAPID ES256 JWT, `sendWebPush`, `classify`/`backoffMs`, endpoint guard, `newMailPayload`/`testPayload`. `node:crypto` only. |
| Data | migration 0035 | `push_targets`, `push_events`, `push_requests`, `mailboxes.push_new_mail`, `users.push_hide_content` (022-3) |
| Queue | `apps/worker/src/push/queue.ts` | called by the incremental pass for new Inbox rows (022-3) |
| Sender | `apps/worker/src/push/dispatch.ts` | every 2 s: claim, batch, send, outcomes (022-3) |
| API | `apps/api/src/push` | `/api/v1/push/settings`, `/push/targets`, `/push/test` (022-4) |
| Web | `apps/web` | Settings → Obvestila, `PushSync`, service worker `push`/`notificationclick` (022-5; `web.md` §Notifications) |

## Configuration
| Variable | Service | Value |
|---|---|---|
| `DT_VAPID_KEY_FILE` | api, worker | prod `/run/dt-secrets/vapid-key.pem` (the `/opt/dt-mail/secrets` mount). Unset or no file → push off. |
| `DT_VAPID_SUBJECT` | api, worker | contact for the push services, `mailto:` or `https:`; compose default `https://dtmail.davidtacer.com` |
| `DT_PUSH_ALLOW_HOSTS` | tests only | extra `host:port` endpoints (the local fake push service); never on prod |

The key is loaded on first use; while missing it is looked for again at most once a minute, so installing it needs no restart.
A key file that does not load is logged once by reason (`push_key_invalid`), never with its content.

## Owner step: create the VAPID key (server, once)
New secret, same pattern as the vault key (`vault.md` §Production). Run on the Rendera server as root; the key is never
printed (only its public half, which is public by design and is what browsers get).
```sh
hostname -I | grep -q 178.105.246.70 && echo "OK: Rendera server" || echo "WRONG SERVER — STOP"
install -d -m 700 -o 1000 -g 1000 /opt/dt-mail/secrets
f=/opt/dt-mail/secrets/vapid-key.pem
if [ -e "$f" ]; then echo "vapid-key.pem exists, left as it is"; else
  (umask 077; openssl ecparam -name prime256v1 -genkey -noout -out "$f") && chown 1000:1000 "$f" && chmod 600 "$f" && echo "vapid-key.pem created"
fi
ls -l "$f"
# Public key (base64url, 87 characters starting with B): compare with publicKey from /api/v1/push/settings later.
openssl ec -in "$f" -pubout -outform DER 2>/dev/null | tail -c 65 | base64 | tr '/+' '_-' | tr -d '=\n'; echo
```
Expected: `vapid-key.pem created`, `-rw------- 1 1000 1000 … vapid-key.pem`, and one line starting with `B`.

Off-server copy (Owner only, recommended): put the file's content into the password manager. Losing the key is not a data
loss: with a new key every device shows "stale" and subscribes again the next time DT Mail is opened on it.
Rotation: replace the file (same block after moving the old one away), restart api and worker; devices re-subscribe as above.

### Outbound access (egress)
The worker sends to `web.push.apple.com` (iPhone, iPad, Safari), `fcm.googleapis.com` (Chrome, Android),
`updates.push.services.mozilla.com` (Firefox) and `*.notify.windows.com` (Edge on Windows), HTTPS port 443. The server has no
outbound firewall today (Hetzner Cloud Firewall filters inbound only), so nothing is needed; to check from the worker:
```sh
docker exec dt-mail-worker-1 wget -q -S -O /dev/null https://web.push.apple.com/ 2>&1 | head -1
```
Any `HTTP/1.1 …` line (e.g. 404/405) means the host is reachable; `bad address` or a timeout means egress is blocked.

## Rules (summary of ADR-058)
- Only new Inbox mail from the incremental pass; never backfill/resync, Junk/Trash/Sent, \Seen, drafts, own addresses,
  INTERNALDATE > 24 h, mailbox switched off, user without devices. Dedupe: `push_events.message_id` unique.
- A burst per user settles 3 s (at most 15 s; it also waits for the bodies, whose snippets the text uses). Content shown
  (TASK-048, ADR-058 amendment): one notification per message, the newest 3 (oldest first), title = sender, body = subject
  + line break + list snippet, ≤ 160 characters in all (subject ≤ 80), tag `message-<id>`; older ones one summary "še N
  novih sporočil" (tag `more-mail`, sent first). Hidden content: one count notification / "Novo sporočilo v <naslov>", no
  mail text. Payload ≤ 3 kB, title ≤ 80, badge = unread Inbox messages. Text: `@dt-mail/i18n` (`push.*`, `push.more.*`).
- 2xx ok · 404/410 delete · 429/5xx/network backoff 1 min × 2^(n−1) ≤ 6 h (Retry-After if longer) · other 4xx failure ·
  20 failures in a row delete. Endpoints only on the push services above (checked on subscribe and before each send).
- Logs: `push sent` with kind, user id, message count, outcome counts, ms. Never payloads, endpoints or addresses.
- Kind `app_send` (TASK-042c, ADR-076): a connected AI app scheduled a send. Sent at once (no settle wait), only while the
  outbox row is still `scheduled`; title "<app> bo poslal sporočilo", body subject + line break + "Razveljavite v DT Mail."
  (hidden content: "Odprite DT Mail, da ga pregledate ali razveljavite."), tag `app-send-<outbox id>`, TTL 10 min, click
  opens `/mail/inbox` where the notice with Razveljavi is. The event row holds only `outbox_id`.
- Kind `snooze` (TASK-059, ADR-078): a snoozed conversation woke (queued by the worker's wake, `apps/worker/src/snooze/
  wake.ts`, on the new-mail rules: mailbox switch on, active user, a device). Sent at once; the thread's latest non-draft
  message is read when sending (none if it was snoozed again meanwhile or the mailbox was switched off). Title "Opomnik ·
  <sender>", body subject + snippet as new mail; hidden content: "Odloženi pogovor je spet v <naslov>". Tag
  `snooze-<thread id>`, TTL 6 h, click opens `/mail/inbox?mailbox=…&thread=…`. The event row holds only `thread_id`. The
  badge leaves snoozed Inbox mail out, as the api's counts do.

## Tests
Unit (`packages/push/src/push.test.ts`): RFC 8291 Appendix A vector byte for byte (encrypt and decrypt), round trip, tamper
and wrong-secret refusals, record size limit, key validation without echo, VAPID JWT verified with the public key, subject
and key-type checks, key file loading, endpoint guard, outcomes and backoff, notification text (subject + snippet, clipping within the body limit, the 3 + summary split, hidden content unchanged, plurals).
Integration (`apps/worker/src/push/push.int.test.ts`, Dovecot + a local fake push service that decrypts like a browser):
initial backfill and UIDVALIDITY resync queue nothing; new Inbox mail queued once however often the pass repeats; never Junk,
\Seen, drafts, own address, old mail, a switched-off mailbox or a user without devices; one message → decrypted payload with
sender, subject, mailbox, thread, badge and a VAPID header; several → one notification each with subject and snippet (own tags, at most once); more than three → newest three + one "še N …" summary, repeats never duplicate; hidden content stays one count; a burst waits;
read meanwhile → nothing; 410 deletes, 500 backs off, 429 honours Retry-After, recovery resets; user isolation; stale key and
foreign host skipped; no key → dropped; purge. Api (`apps/api/src/push/push.int.test.ts`): settings, switches (another
user's mailbox 404, nothing changes), no key → 503, subscribe/refresh, endpoint and key validation, B never sees/removes/tests
A's devices, endpoint moves to a new user, stale, 20 devices, 30/h (429 + Retry-After), cross-site 403, test limit 5/10 min.
