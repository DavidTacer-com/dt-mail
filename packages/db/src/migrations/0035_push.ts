import { sql, type Kysely } from "kysely";

// TASK-022-2 Web Push (ADR-058). Expand-only: two new tables and two columns with defaults. Never edit after merge.
// - `push_targets`: where a user's notifications go, channel-neutral (ADR-013): `kind` 'webpush' now, 'apns'/'fcm'/'expo'
//   later. The endpoint is a capability URL of the push service (unique across all users: a browser that signs in as
//   another user moves its subscription). `vapid_key` is the server public key the subscription was made with; after a
//   key change such rows are skipped until the device subscribes again.
// - `push_events`: one row per notified message (unique: dedupe) or per test; the worker's dispatcher sends pending rows
//   per user, batched, and marks them sent. No subject, sender or content is stored here: the dispatcher reads them from
//   `messages` when it sends.
// - `push_requests`: subscribe and test calls per user, for the api's rate limits (rows older than a day are purged).
// - `mailboxes.push_new_mail` (per-mailbox switch, on by default) and `users.push_hide_content` (lock-screen privacy).

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    create table push_targets (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      kind text not null default 'webpush' check (kind in ('webpush', 'apns', 'fcm', 'expo')),
      endpoint text not null unique check (length(endpoint) between 8 and 1024),
      p256dh text check (length(p256dh) <= 100),
      auth text check (length(auth) <= 40),
      vapid_key text check (length(vapid_key) <= 100),
      -- "Chrome · Android", "Safari · iPhone": from the user agent at subscribe time, never the whole UA string.
      label text not null default '' check (length(label) <= 60),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      last_success_at timestamptz,
      failure_count integer not null default 0 check (failure_count >= 0),
      retry_after timestamptz,
      last_status smallint,
      check (kind <> 'webpush' or (p256dh is not null and auth is not null and vapid_key is not null)),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index push_targets_user on push_targets (tenant_id, user_id)`.execute(db);

  await sql`
    create table push_events (
      id uuid primary key default gen_random_uuid(),
      tenant_id uuid not null,
      user_id uuid not null,
      kind text not null check (kind in ('mail', 'test')),
      mailbox_id uuid,
      message_id uuid unique,
      created_at timestamptz not null default now(),
      sent_at timestamptz,
      check ((kind = 'mail') = (message_id is not null and mailbox_id is not null)),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade,
      foreign key (tenant_id, mailbox_id) references mailboxes (tenant_id, id) on delete cascade,
      foreign key (tenant_id, message_id) references messages (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index push_events_pending on push_events (created_at) where sent_at is null`.execute(db);
  await sql`create index push_events_user on push_events (tenant_id, user_id, created_at)`.execute(db);

  await sql`
    create table push_requests (
      tenant_id uuid not null,
      user_id uuid not null,
      action text not null check (action in ('subscribe', 'test')),
      at timestamptz not null default clock_timestamp(),
      foreign key (tenant_id, user_id) references users (tenant_id, id) on delete cascade
    )`.execute(db);
  await sql`create index push_requests_user on push_requests (tenant_id, user_id, action, at)`.execute(db);

  await sql`alter table mailboxes add column push_new_mail boolean not null default true`.execute(db);
  await sql`alter table users add column push_hide_content boolean not null default false`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`alter table users drop column push_hide_content`.execute(db);
  await sql`alter table mailboxes drop column push_new_mail`.execute(db);
  await sql`drop table push_requests`.execute(db);
  await sql`drop table push_events`.execute(db);
  await sql`drop table push_targets`.execute(db);
}
