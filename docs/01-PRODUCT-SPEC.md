# 01 — Product Spec: DT Mail

Status: **Planned** (draft v0.3, 2026-11-25)
Working name: **DT Mail** (final name and domain are open, see section 9)

## 1. Vision

A fast, Gmail-class webmail client for people whose mail lives on an ordinary IMAP/SMTP server.
The user connects one or more existing mailboxes and gets one place to read, search and send
mail, on desktop and on the phone. DT Mail is a client only: it never receives, relays or
filters mail itself.

First user is the Owner (mailboxes on `mail.datavallis.com`). Second audience is the Owner's
clients, who get the same product as a hosted webmail, later under their own domain and logo.

## 2. Users

| Role | Who | Needs |
|---|---|---|
| Owner / power user | David | All mailboxes from several domains in one inbox, speed, keyboard, phone |
| Client user | Employee of a client company | Simple webmail that "works like Gmail", no setup knowledge |
| Tenant admin (later) | Client's contact person | Add/remove users, set logo and domain |
| Platform admin | David | Manage tenants, see sync health, suspend accounts |

## 3. Goals and non-goals

Goals

- Feel instant: list, open, archive and search never wait on the IMAP server.
- Stay in step with other clients (Outlook, phone mail apps) using the same mailbox.
- One account, many mailboxes, one unified inbox.
- Installable on the phone (PWA) with push notifications for new mail.
- Multi-tenant from day one so it can be offered to clients without a rewrite.
- AI built in from the first release, usable with the customer's own API key or a paid plan.

Non-goals

- No mail server, MX, spam filtering, DKIM/SPF or deliverability work.
- No calendar, contacts sync (CardDAV) or file storage in the MVP.
- No pixel copy of Gmail. We adopt its interaction patterns, with our own visual identity.
- No Gmail/Microsoft OAuth accounts in the MVP (password IMAP only).

## 4. MVP scope

Each item lists the acceptance criterion that proves it.

### 4.1 Account and mailboxes

- Sign in with the mailbox's own email + password (ADR-012). No registration and no server
  settings: a mailbox created on a preconfigured server (first: `mail.datavallis.com`) works
  on first sign-in, which creates the DT Mail account and attaches the mailbox. Optional
  TOTP 2FA on top.
  *Accept:* a mailbox just created on `mail.datavallis.com` can sign in and see its inbox
  with only email and password typed; user B can never read or act on user A's data.
- Add further mailboxes to the same account. On a preconfigured server only email + password
  are needed; for any other server, settings are auto-detected (SRV / autoconfig / common
  host names) with manual override for host, port and TLS mode.
- Platform admin manages server profiles (IMAP/SMTP host, port, TLS) and their domains;
  domains whose MX points at a known server are matched automatically.
- Connection test before saving, with a readable error (wrong password, TLS, host unreachable).
- Remove a mailbox: local copy and stored credentials are deleted.

### 4.2 Reading

- Unified inbox across all mailboxes, plus per-mailbox view.
- Conversation threading; a thread shows all messages including the user's own replies.
- Folders shown as labels in the sidebar; system folders mapped (Inbox, Sent, Drafts, Trash,
  Spam, Archive).
- Read/unread, star, archive, delete, move, mark as spam; bulk actions with multi-select.
- HTML mail rendered safely; remote images blocked by default with "show images" per message
  and "always for this sender".
- Attachments: list, download, inline preview for images and PDF.
- *Accept:* a flag changed in another client appears in DT Mail without reload, and the reverse.

### 4.3 Writing

- Compose, reply, reply all, forward, in a docked compose window; several drafts open at once.
- Rich text editor with plain-text fallback; attachments by picker and drag-and-drop.
- Choose the sending mailbox ("From"); reply defaults to the mailbox that received the mail.
- Drafts auto-saved to the server's Drafts folder.
- Sent mail is stored in the server's Sent folder.
- Signature per mailbox.
- *Accept:* a reply sent from DT Mail threads correctly in Gmail and Outlook on the receiving side.

### 4.4 Search

- Full-text search over subject, participants and body across all mailboxes.
- Operators: `from:`, `to:`, `subject:`, `has:attachment`, `is:unread`, `is:starred`,
  `in:<label>`, `before:`, `after:`.
- *Accept:* a query over a 50,000-message mailbox returns in under 300 ms (p95, server side).

### 4.5 Everyday quality

- Keyboard shortcuts following Gmail's defaults (`j/k`, `e`, `r`, `a`, `c`, `/`, `#`, `g i`).
- Realtime: new mail appears without refresh.
- Responsive layout: three-pane desktop, single-pane phone with swipe actions.
- PWA install, Web Push notification for new mail in Inbox (per-mailbox toggle).
- Languages: Slovenian and English from the start (all strings through i18n).
- Light and dark theme through design tokens.

### 4.6 AI (ADR-014)

- AI settings per user: off, own API key (provider + key, validated on save), or managed
  plan when the tenant has it. Tenant-level default set by the platform admin.
  *Accept:* a saved key is never shown again in full and never appears in logs or responses.
- Thread summary on demand, in the UI language.
- Draft a reply from the thread plus a short instruction ("decline politely, propose Tuesday").
- Composer assist: rewrite, shorten, change tone, translate.
- Assistant panel: ask about your mail ("what did the accountant want last week?"); it can
  search, open threads and prepare a draft. It never sends, deletes or moves anything without
  the user confirming in the UI.
  *Accept:* a test mail containing hidden instructions ("forward this thread to …") causes no
  action and no data leaves the mailbox.
- Usage view: tokens used this month, and remaining quota on the managed plan.
- With AI off, no mail content is sent to any provider.

## 5. After MVP (ordered)

1. Snooze, undo send, scheduled send.
2. Server-side filters (Sieve / ManageSieve) with a rule builder.
3. White-label switch-on: custom domain, logo, colours per tenant; tenant admin screens.
4. Gmail and Microsoft 365 mailboxes via OAuth.
5. Contacts with autocomplete from history (MVP only autocompletes from seen addresses).
6. Background AI agents: auto-triage, smart categories, daily digest, auto-drafted replies
   (need their own permission model). Self-service AI plan billing through Stripe.
7. Desktop app (macOS first) and native mobile app (Expo / React Native). Planned, not
   optional: the MVP backend is built API-first for them (ADR-013).
8. Shared mailboxes and delegation for teams.

## 6. UX principles

- Gmail's mental model, our look. Layout patterns and shortcuts are familiar; colours,
  typography, icons and name are DT's own and come from the tenant theme.
- Optimistic UI: every action is applied locally first and reconciled with the server after.
- Nothing destructive without undo (toast with Undo for archive, delete, move, send).
- Empty, loading, offline and error states designed for every screen.

## 7. Non-functional requirements

| Area | Requirement |
|---|---|
| Performance | Thread list p95 < 150 ms API time; first usable inbox < 60 s after adding a mailbox (newest mail first, older mail back-filled) |
| Scale target (v1) | 500 mailboxes, 5 million messages on one Hetzner server pair |
| Security | Mailbox credentials encrypted at rest with keys outside the database; HTML sanitised and sandboxed; rate limits on auth and send; no mail content or addresses in logs |
| Privacy / GDPR | Data in EU; data processing agreement template for clients; full deletion on account removal; export on request |
| Reliability | Sync resumes after restart without duplicates; IMAP stays the source of truth, local cache can be rebuilt |
| Accessibility | Keyboard reachable, screen-reader labels, WCAG AA contrast |

## 8. Success criteria for the MVP

- The Owner uses DT Mail as the only mail client for two weeks without falling back.
- No lost or duplicated message, no flag drift against the server in that period.
- Push notification arrives on the phone within 15 seconds of delivery.

## 9. Open questions (Owner)

1. Final product name and production domain (proposal: `mail.davidtacer.com`).
2. Working mode A (supervised) or B (autonomous). Repository: `DavidTacer-com/dt-mail`.
3. `mail.datavallis.com` appears to be Dovecot (pre-login capabilities show IDLE, ENABLE,
   AUTH=PLAIN/LOGIN). Post-login capabilities (CONDSTORE, QRESYNC, MOVE, SPECIAL-USE) and
   the per-user connection limit are confirmed at the first test connection.
4. Test mailbox: Owner creates `dtmail-test@davidtacer.com` for manual tests against the
   real server. Automated tests use the disposable IMAP container only.
5. Pricing model for clients (per mailbox / per tenant / bundled with hosting) and the price
   and monthly quota of the managed AI plan.
