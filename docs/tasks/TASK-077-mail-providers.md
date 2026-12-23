# TASK-077 — Choose the mail provider when adding a mailbox
Depends on: TASK-007b (manual servers, ADR-035), TASK-033-2 (add-mailbox dialog)
Read first: docs/00-MANIFEST.md, ADR-035, `add-mailbox.ts`, `MailboxDialog.tsx` (AddForm), `mailboxes.service.ts` (`target`)

## Goal
Mailboxes not hosted on mail.datavallis.com should be easy to add. The Owner (2026-12-23): DataVallis stays the default,
but when adding a mailbox the user can pick another provider. First named provider: Domenca.com, whose published
settings are: login name = the full address, IMAP and SMTP at `mail.<domain>`, IMAP 993 (SSL) or 143, SMTP 465 (SSL) or
587, authentication required for both.

## Scope
1. **Web**: a "Ponudnik e-pošte" select, last on the first step of "Dodaj nabiralnik" (under the password): "DataVallis (privzeto)" (default),
   "Domenca.com", "Drug ponudnik".
   - DataVallis: as before (no settings sent; an unknown domain still opens the server step).
   - Domenca.com: the settings are filled from the provider's instructions (`mail.<domain>`, 993 SSL, 465 SSL, the address
     as login name) and sent at once as `manual`; no server step. If they fail on a server field, TLS or reachability,
     the server step opens with the filled values and the error, so they can be corrected.
   - Drug ponudnik: the button reads "Naprej" and opens the server step (suggested `imap.`/`smtp.<domain>`) before
     anything is sent.
   - The server step's values are kept for "Nazaj" and filled again only when the provider or the domain changed.
2. **API**: an address that has a preconfigured server, sent with `manual`, now answers 400 `email`/`known_server`
   (was `manual`/`known_server`, which the web showed as a host error). `manual`/`known_server` stays for a manual host
   that is a preconfigured server's. The web says "this address is on the DataVallis server, choose DataVallis".
3. **i18n** sl/en: provider select, its options, the "Naprej" button, two server-step intros, `mailbox.error.knownAddress`.

## Decisions
- Presets live in the web as form defaults; the api still receives and checks ordinary manual settings (ADR-035: TLS
  required, public hosts, pinned connections). No migration, no new ADR. A new provider is one entry in
  `MAIL_PROVIDERS` / `providerSettings` plus its label.
- Domenca addresses are manual mailboxes: they cannot become the sign-in (primary) address, as with every manual
  server (ADR-035). Making a provider a preconfigured profile would need a fixed host; Domenca uses `mail.<domain>` per
  customer domain.
- POP3 and the non-SSL ports are not offered as presets; IMAP 143 / SMTP 587 with STARTTLS remain selectable on the
  server step.

## Tests
- Unit (web): provider settings, `email`/`known_server` outcome, which errors open the server step.
- Integration (api): hosted address with `manual` → `email`/`known_server`.
- E2E (desktop + mobile): Domenca adds without a server step and sends `mail.<domain>` 993/465; failing settings open the
  server step; a DataVallis address with Domenca says to choose DataVallis and then works; "Drug ponudnik" shows the server
  step before any request.

## Acceptance criteria
`pnpm lint`, `typecheck`, `test`, `test:int`, `api:check`, `build`, e2e green; feedback written.

## Follow-up TASK-077b (Owner 2026-12-23)
"Drug ponudnik" removed: "polje drug ponudnik nima smisla … zaenkrat samo datavallis in domenca ostane". The select has
DataVallis (default) and Domenca.com only. An address whose domain has no known server, added with DataVallis, still
opens the server step with IMAP and SMTP fields as before TASK-077.
