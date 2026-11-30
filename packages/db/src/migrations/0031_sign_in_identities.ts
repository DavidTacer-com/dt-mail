import { sql, type Kysely } from "kysely";

// TASK-036 (ADR-052, Owner 2026-11-29 option B): after a switch of the primary mailbox the old primary keeps signing in
// to the same account. `sign_in` marks a sign-in identity (several per account); `is_primary` stays the one shown and
// mirrors users.primary_mailbox_id. Uniqueness per tenant moves from primaries to sign-in identities; further
// attachments of the same address elsewhere stay allowed (ADR-037). A primary is always a sign-in identity: the trigger
// keeps that true for writers that do not know the column (the previous image after a rollback, test helpers).
// Expand-only: `mailboxes_tenant_primary_address` stays (implied now). Small table: plain index builds.
// Never edit after merge.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes add column sign_in boolean not null default false`.execute(db);
  await sql`update mailboxes set sign_in = true where is_primary`.execute(db);
  await sql`create unique index mailboxes_tenant_sign_in_address on mailboxes (tenant_id, lower(address)) where sign_in`.execute(db);
  await sql`create unique index mailboxes_user_primary on mailboxes (user_id) where is_primary`.execute(db);
  await sql`create function mailboxes_primary_signs_in() returns trigger language plpgsql as $$
    begin
      if new.is_primary then new.sign_in := true; end if;
      return new;
    end $$`.execute(db);
  await sql`create trigger mailboxes_primary_signs_in before insert or update of is_primary, sign_in on mailboxes
    for each row execute function mailboxes_primary_signs_in()`.execute(db);
  await sql`alter table mailboxes add constraint mailboxes_primary_is_sign_in check (not is_primary or sign_in)`.execute(db);
  await sql`alter table mailboxes add constraint mailboxes_sign_in_hosted check (not (sign_in and manual))`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table mailboxes drop constraint mailboxes_sign_in_hosted`.execute(db);
  await sql`alter table mailboxes drop constraint mailboxes_primary_is_sign_in`.execute(db);
  await sql`drop trigger mailboxes_primary_signs_in on mailboxes`.execute(db);
  await sql`drop function mailboxes_primary_signs_in()`.execute(db);
  await sql`drop index mailboxes_user_primary`.execute(db);
  await sql`drop index mailboxes_tenant_sign_in_address`.execute(db);
  await sql`alter table mailboxes drop column sign_in`.execute(db);
}
