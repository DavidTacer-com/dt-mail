-- Local only (TASK-012-2): a server profile for the fixture domain dt-mail.test pointing at the local Dovecot of
-- docker-compose.yml (plain IMAP on 1143, refused under NODE_ENV=production), so the web app can sign in as
-- alice@dt-mail.test / bob@dt-mail.test against the local api. Idempotent. Never run against prod.
insert into mail_servers (tenant_id, name, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls)
values ('00000000-0000-4000-8000-000000000001', 'Local Dovecot', 'localhost', 1143, 'none', 'localhost', 1587, 'none')
on conflict (tenant_id, name) do nothing;
insert into mail_server_matches (tenant_id, kind, value, mail_server_id)
select tenant_id, 'domain', 'dt-mail.test', id from mail_servers where name = 'Local Dovecot'
on conflict do nothing;
-- Users of inboxonly.dt-mail.test have only INBOX on the local Dovecot (a freshly created mailbox; ADR-044, stack E2E).
insert into mail_server_matches (tenant_id, kind, value, mail_server_id)
select tenant_id, 'domain', 'inboxonly.dt-mail.test', id from mail_servers where name = 'Local Dovecot'
on conflict do nothing;
