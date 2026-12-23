# TASK-077 feedback — choose the mail provider when adding a mailbox
Status: LIVE — #254 merged to `dev`, release #255 deployed 2026-12-23 (smoke OK).

## Models used (part — tier — subagent yes/no)
All parts — one lead session — no subagents.

## Product decisions (taken without the Owner)
1. **Labels**: "Ponudnik e-pošte" with "DataVallis (privzeto)", "Domenca.com", "Drug ponudnik"; placed last, under the password (Owner 2026-12-23: "daj ponudnika zgoraj al pa spodaj, da ni moteč").
2. **Domenca.com sends at once** (no server step) with SSL ports 993/465 and the address as login name; the server step
   appears only when those settings fail, prefilled, so a different host from the provider can be typed.
3. **"Drug ponudnik"** asks for the settings first (button "Naprej") instead of trying the DataVallis lookup.
4. **A DataVallis address with another provider** is refused by the api as before; the message now names the cause and
   says to choose DataVallis.

## Not verified
- No live Domenca mailbox was used (never test against a real mailbox). If Domenca's certificate on `mail.<domain>` does
  not name that host, the add answers with the TLS error and the server step lets the user type the server name from
  the certificate.

## Verified in this session
- `pnpm lint`, `typecheck`, `test` (1412 passed), `api:check`, `build`: green.
- `mailboxes.int.test.ts` (27 passed) against the local Dovecot/Postgres stack.
- Playwright `add-mailbox.spec.ts`: 28 passed (desktop + mobile).

## TASK-077b
- Owner removed "Drug ponudnik" (2026-12-23). `MAIL_PROVIDERS` = default, domenca; the "Naprej" button and the
  other-provider intro and its e2e test are gone. lint, typecheck, unit and `add-mailbox.spec.ts` e2e green.
