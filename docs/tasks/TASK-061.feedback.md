# TASK-061 feedback
Status: DONE (waiting for CI)

## Models used
Lead only (no subagents).

## Product decisions (the Owner was unavailable; Gmail-like defaults, recorded in ADR-080)
| Question | Decision | Why |
|---|---|---|
| Which method when a header offers several | One-click (RFC 8058) → mailto → https page | Gmail's order; one-click needs nothing from the user |
| Confirm first? | Always, for every method; the mail's recipient is named | A server-side action in the user's name |
| Where the button sits | After the sender's address in the message header, "Odjava od prejemanja" (sl) / "Unsubscribe" (en) | Gmail places it next to the sender; "Odjava" alone already means sign-out in the app |
| Own copies (Sent, Drafts) | No button | Nothing to unsubscribe from |
| http (non-TLS) links | Ignored (never stored) | Task: https only |
| A 3xx answer to the POST | Counts as accepted, not followed | The POST arrived; following would re-open the SSRF surface |
| Repeat after success | Answers the stored result, sends nothing | No duplicate POSTs/mails from double clicks or other tabs |
| The mailto mail | Plain text from the receiving mailbox, first address + `subject` + `body` only, no undo wait, visible in Sent | Gmail sends from the receiving address; other mailto fields could add recipients |
| Link method state | Recorded as "Stran za odjavo odprta" (not "unsubscribed") | We cannot know the outcome on the sender's page |
| Backfill | Bounded worker step: last 90 days, header fields only, 500/batch, once a minute per mailbox; older mail settled without a button | Lazy IMAP fetches on open would slow the reader; 90 days covers the mail people unsubscribe from |
| "Also archive / move to spam" | Not offered | Optional per the brief; keeps the diff focused. Archive/spam are one click away in the toolbar |
| Rate limit | 30/h and 200/day per user for one-click + mail; one at a time per user | Generous for a person, tight for abuse through forged headers |
| DKIM check of the header (RFC 8058 §4) | Not done | No DKIM verifier in the stack (no new dependency); each action needs the user's confirmation; noted in ADR-080 |
| MCP tools | No unsubscribe tool, and `MessageMeta.unsubscribe` is not in MCP output | Out of scope; would need its own consent rules |

## What I implemented
- Migration `0050_list_unsubscribe` (expand-only): six `messages` columns + partial index for the backfill.
- Worker: `envelopes/unsubscribe.ts` (parser), envelope fetch asks for the two headers, the batch upsert stores them (and
  fills a pre-0050 row it meets again), `envelopes/unsubscribe-backfill.ts` + a runner step.
- API: `unsubscribe/` module (`one-click.ts`, `mailto.ts`, `offer.ts`, service, controller, DTOs), `MessageMeta.unsubscribe`,
  error code `unsubscribe_failed` (502), `safe-fetch.ts` exports `target` and `oneHop` (POST body option). OpenAPI and
  `@dt-mail/api-client` regenerated.
- Web: `UnsubscribeButton`, `_lib/unsubscribe.ts`, `api.unsubscribe` (live, fake, e2e mock), fixtures (three list senders),
  i18n sl/en (15 keys).
- Docs: spec, ADR-080, `api.md`, `database.md`, `sync-engine.md`, `web.md`.

## Security checks (where each is proven)
| Rule | Code | Test |
|---|---|---|
| https only, port 443 | `oneClickPolicy` | `one-click.test.ts` production policy loop; `unsubscribe.int.test.ts` prod app loop |
| Refuse loopback/private/link-local/CGNAT/metadata/ULA/mapped IPv4, also when only one DNS answer is internal | `target` (`safe-fetch.ts`), `isPublicAddress` | `one-click.test.ts` (mixed, metadata host), int test `internal.test` → `127.0.0.1` + `10.0.0.7` (never reaches the local server) |
| Pinned connection (no rebinding), peer re-checked | `oneHop` pinned `lookup` + connect check | existing `safe-fetch.test.ts` |
| No redirects followed | `postOneClick` (single hop) | unit + int: 302 target gets no request |
| Short timeout | 5 s total | unit: 300 ms against a server that never answers → `timeout` |
| No cookies/credentials/user data | fixed headers | unit + int: no `cookie`, `authorization`, `referer`, `origin`, `x-test-principal` upstream |
| Response body never returned (or read) | `res.destroy()` | int: "secret page" never in the api's answer |
| Target only from the stored header of an owned message | no request body; `scopeOf` | int: URL in the body ignored; other user's message 404 and untouched |
| Rate limit per user | `UNSUBSCRIBE_LIMITS`, `KeyedLimiter` | int: at the hourly cap 429 before any request, other user unaffected |
| mailto cannot add recipients/headers | `parseUnsubscribeMailto` | `mailto.test.ts`; int: cc in the URI ignored, outbox row has 1 recipient |

## Deliberate break
`safe-fetch.ts` `target()` made to accept every address (`!addresses.every((a) => true || policy.isAllowedAddress(…))`):
```
     × SSRF: internal, loopback, link-local and metadata targets are refused before any connection 21ms
      Tests  1 failed | 7 passed (8)
     × refuses a host with any internal answer (also mixed with a public one) before connecting 7ms
     × with the production policy: https on 443 only, public addresses only 14ms
      Tests  2 failed | 3 passed (5)
```
Restored:
```
      Tests  8 passed (8)        (apps/api/src/unsubscribe/unsubscribe.int.test.ts)
      Tests  9 passed (9)        (apps/api/src/unsubscribe/*.test.ts: one-click + mailto)
```

## Outputs (this session)
```
apps/worker  vitest run src/envelopes/unsubscribe.test.ts src/envelopes/parse.test.ts   Tests  34 passed (34)
vitest.int   apps/worker/src/envelopes/unsubscribe.int.test.ts                          Tests  3 passed (3)
vitest.int   apps/api/src/unsubscribe/                                                  Tests  8 passed (8)
apps/web     vitest run app/_lib/unsubscribe.test.ts                                     Tests  4 passed (4)
apps/web     playwright test e2e/unsubscribe.spec.ts                                     8 passed (8.9s)  (desktop + mobile)
pnpm lint / pnpm typecheck                                                               clean
```
Full runs (this session, before merging origin/dev):
```
pnpm test        Test Files  95 passed (95)   Tests  1175 passed (1175)
pnpm test:int    Test Files  86 passed (86)   Tests  830 passed (830)
```

## Notes for the coordinator
- Migration number 0050 and ADR-080 as reserved; the migration index lists 0050 right after 0047 (0048/0049 belong to
  sibling streams).
- Docker Hub answered 429 in this session; the local stack was started from `mirror.gcr.io` copies of the same tags.
