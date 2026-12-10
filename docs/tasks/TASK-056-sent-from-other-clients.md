# TASK-056 — Mail sent from other clients is in Poslano

Stream B17. Owner, 2026-12-10: "zakaj v DT Mailu ne vidim poslanih pod Poslano, ki sem jih prek drugega clienta
poslal?" The Owner sends from Outlook for Mac and iPhone Mail on the same IMAP mailboxes (several providers and
domains). Mail sent from DT Mail shows in Poslano; mail sent from the other clients does not.

## Goal
Every copy another client files in its Sent folder is in Poslano within the normal sync cycle, and DT Mail files its own
Sent copy where the other clients file theirs.

## Scope
### 1. Find the cause (checked)
1. Sent folder without `\Sent` and with another client's name ("Sent Items", "Sent Messages", "Poslano", "INBOX.Sent",
   …): detection and the role it gets when the mailbox has several such folders.
2. Folders other than INBOX: part of the initial and the incremental pass, and of the poll cycle.
3. What the Sent view requires: a folder role only, or something only DT Mail's own copies have.

### 2. Fix (ADR-075)
- Folder discovery: all Sent folders of a mailbox (server `\Sent`, name matches at the top level in en/sl/hr/de, with
  and without `INBOX.` prefix and delimiter variants); one main, chosen deterministically, the others secondary.
- Migration 0046 (expand-only): `folders.special_use_secondary`, the one-holder index covers main holders only.
- Readers: Poslano and every Sent-as-a-set reader include secondaries; the Sent copy of a send and the un-trash target
  take the main one.
- "Mapa za poslano" setting only if detection stays ambiguous for what Poslano shows (decided: not needed, ADR-075).

## Decisions already made (do not re-decide)
ADR-002 (cache follows the server), ADR-044 (role folders created on first use), imapflow's LIST role detection.

## Tests
- Unit (`folders/discover.test.ts`): names in all four languages, `INBOX.` prefix, child of INBOX, flat `INBOX.` name;
  main pick deterministic whatever the listing order; server `\Sent` stays main; user folders left alone.
- Database: one main holder per role, secondaries only for Sent.
- Store: main and secondary swap in either write order; a missing secondary loses the flag.
- Integration against the test Dovecot with the worker and the real api: "Sent Items" without `\Sent` in Poslano, a new
  copy there picked up by the normal poll, DT Mail's copy filed there and no own folder created; a mailbox with `Sent`
  (`\Sent`), "Sent Items" and "Sent Messages" lists all in Poslano and DT Mail files into `Sent`; new mail in every
  folder (INBOX, Sent, Drafts, Trash, Junk, Archive) picked up by the poll.

## Must not touch
Prod, real mailboxes, HANDOFF, the task index. No folder names, addresses or subjects in logs.

## Allowed dependencies
None new.

## Acceptance criteria
- The integration tests above pass against the local Dovecot; a deliberate break of the secondary rule fails them.
- Lint, typecheck, unit and integration suites green; `ci-ok` green on the PR.
