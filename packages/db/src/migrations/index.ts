import type { Migration } from "kysely/migration";
import * as m0001 from "./0001_baseline.js";
import * as m0002 from "./0002_idempotency_keys.js";
import * as m0003 from "./0003_changes.js";
import * as m0004 from "./0004_folders.js";
import * as m0005 from "./0005_credentials.js";
import * as m0006 from "./0006_messages.js";
import * as m0007 from "./0007_mail_servers.js";
import * as m0008 from "./0008_message_bodies.js";
import * as m0009 from "./0009_accounts.js";
import * as m0010 from "./0010_session_kinds.js";
import * as m0011 from "./0011_threads.js";
import * as m0012 from "./0012_thread_list.js";
import * as m0013 from "./0013_drafts.js";
import * as m0014 from "./0014_message_draft_id.js";
import * as m0015 from "./0015_outbox.js";
import * as m0016 from "./0016_send_followups.js";
import * as m0017 from "./0017_mailbox_leases.js";
import * as m0018 from "./0018_flag_writeback.js";
import * as m0019 from "./0019_move_writeback.js";
import * as m0020 from "./0020_added_mailboxes.js";
import * as m0021 from "./0021_shared_addresses.js";
import * as m0022 from "./0022_snippet_version.js";
import * as m0023 from "./0023_body_version.js";
import * as m0024 from "./0024_thread_unread_list.js";
import * as m0025 from "./0025_search.js";
import * as m0026 from "./0026_folder_server_create.js";
import * as m0027 from "./0027_pending_expunges.js";
import * as m0028 from "./0028_mailbox_removal.js";
import * as m0029 from "./0029_paused_purge.js";
import * as m0030 from "./0030_display_name_seed.js";
import * as m0031 from "./0031_draft_changes.js";
import * as m0032 from "./0032_sign_in_identities.js";
import * as m0033 from "./0033_forward.js";
import * as m0034 from "./0034_contacts.js";
import * as m0035 from "./0035_push.js";
import * as m0036 from "./0036_ai.js";
import * as m0037 from "./0037_thread_draft_order.js";
import * as m0038 from "./0038_ai_summaries.js";
import * as m0039 from "./0039_upload_cleanup.js";
import * as m0040 from "./0040_signatures.js";
import * as m0041 from "./0041_oauth.js";
import * as m0042 from "./0042_mcp_usage.js";
import * as m0043 from "./0043_signature_mode.js";
import * as m0044 from "./0044_oauth_private_key_jwt.js";
import * as m0045 from "./0045_announcement_dismissals.js";
import * as m0046 from "./0046_sent_folders.js";
import * as m0047 from "./0047_mcp_send.js";
import * as m0048 from "./0048_snooze.js";
import * as m0049 from "./0049_mail_rules.js";
import * as m0050 from "./0050_list_unsubscribe.js";
import * as m0051 from "./0051_invitations.js";
import * as m0052 from "./0052_reply_nudges.js";
import * as m0053 from "./0053_scheduled_send.js";
import * as m0054 from "./0054_folder_management.js";
import * as m0055 from "./0055_ai_openai_provider.js";
import * as m0056 from "./0056_auto_reply.js";

// Static registry (no file-system scanning, ADR-020). Add each new migration here; names sort by prefix.
export const migrations: Readonly<Record<string, Migration>> = {
  "0001_baseline": m0001,
  "0002_idempotency_keys": m0002,
  "0003_changes": m0003,
  "0004_folders": m0004,
  "0005_credentials": m0005,
  "0006_messages": m0006,
  "0007_mail_servers": m0007,
  "0008_message_bodies": m0008,
  "0009_accounts": m0009,
  "0010_session_kinds": m0010,
  "0011_threads": m0011,
  "0012_thread_list": m0012,
  "0013_drafts": m0013,
  "0014_message_draft_id": m0014,
  "0015_outbox": m0015,
  "0016_send_followups": m0016,
  "0017_mailbox_leases": m0017,
  "0018_flag_writeback": m0018,
  "0019_move_writeback": m0019,
  "0020_added_mailboxes": m0020,
  "0021_shared_addresses": m0021,
  "0022_snippet_version": m0022,
  "0023_body_version": m0023,
  "0024_thread_unread_list": m0024,
  "0025_search": m0025,
  "0026_folder_server_create": m0026,
  "0027_pending_expunges": m0027,
  "0028_mailbox_removal": m0028,
  "0029_paused_purge": m0029,
  "0030_display_name_seed": m0030,
  "0031_draft_changes": m0031,
  "0032_sign_in_identities": m0032,
  "0033_forward": m0033,
  "0034_contacts": m0034,
  "0035_push": m0035,
  "0036_ai": m0036,
  "0037_thread_draft_order": m0037,
  "0038_ai_summaries": m0038,
  "0039_upload_cleanup": m0039,
  "0040_signatures": m0040,
  "0041_oauth": m0041,
  "0042_mcp_usage": m0042,
  "0043_signature_mode": m0043,
  "0044_oauth_private_key_jwt": m0044,
  "0045_announcement_dismissals": m0045,
  "0046_sent_folders": m0046,
  "0047_mcp_send": m0047,
  "0048_snooze": m0048,
  "0049_mail_rules": m0049,
  "0050_list_unsubscribe": m0050,
  "0051_invitations": m0051,
  "0052_reply_nudges": m0052,
  "0053_scheduled_send": m0053,
  "0054_folder_management": m0054,
  "0055_ai_openai_provider": m0055,
  "0056_auto_reply": m0056,
};
