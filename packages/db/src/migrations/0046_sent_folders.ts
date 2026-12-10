import { sql, type Kysely } from "kysely";

// TASK-056 (ADR-075). Expand-only. Never edit after merge.
// - `folders.special_use_secondary`: a further Sent folder of the mailbox (e.g. "Sent Items" of Outlook next to the
//   "Sent" the server marks or DT Mail created). Its mail is in the Sent view; DT Mail files its own copies in the main
//   one. Only Sent has secondaries. A row with the flag and no role is allowed (code before this migration clears the
//   role but does not know the column), it is treated as no role.
// - The one-holder-per-role index now counts main holders only, so a mailbox can have one main Sent and further ones.

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`alter table folders add column special_use_secondary boolean not null default false`.execute(db);
  await sql`
    alter table folders add constraint folders_secondary_sent_only
      check (not special_use_secondary or special_use is null or special_use = 'sent')`.execute(db);
  await sql`
    create unique index folders_one_main_special_use on folders (mailbox_id, special_use)
      where special_use is not null and not special_use_secondary`.execute(db);
  await sql`drop index folders_one_special_use`.execute(db);
  await sql`comment on column folders.special_use_secondary is 'A further folder of its role (Sent only): listed in the role view, never written to as the role folder (ADR-075)'`.execute(
    db,
  );
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`update folders set special_use = null, special_use_source = null where special_use_secondary`.execute(db);
  await sql`create unique index folders_one_special_use on folders (mailbox_id, special_use) where special_use is not null`.execute(db);
  await sql`drop index folders_one_main_special_use`.execute(db);
  await sql`alter table folders drop constraint folders_secondary_sent_only`.execute(db);
  await sql`alter table folders drop column special_use_secondary`.execute(db);
}
