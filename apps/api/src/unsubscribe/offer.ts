import { sql, type UnsubscribeVia } from "@dt-mail/db";
import { parseUnsubscribeMailto } from "./mailto.js";
import type { UnsubscribeDto } from "./unsubscribe.dto.js";

// What a message offers for unsubscribing (TASK-061, ADR-080): shared by the message list of a thread and the endpoint.

export interface Row {
  unsubscribe_url: string | null;
  unsubscribe_mailto: string | null;
  unsubscribe_one_click: boolean;
  unsubscribed_at: Date | null;
  unsubscribed_via: UnsubscribeVia | null;
  own_copy: boolean;
}

/** How the message can be unsubscribed from, best first: RFC 8058 one-click, then mail, then the sender's page. */
export function unsubscribeOf(row: Row): UnsubscribeDto | null {
  const done = { unsubscribedAt: row.unsubscribed_at ? new Date(row.unsubscribed_at).toISOString() : null, unsubscribedVia: row.unsubscribed_via };
  // The user's own copies (Sent, Drafts) are not something to unsubscribe from.
  if (row.own_copy) return null;
  if (row.unsubscribe_one_click && row.unsubscribe_url) return { method: "one_click", url: null, address: null, ...done };
  const mail = row.unsubscribe_mailto ? parseUnsubscribeMailto(row.unsubscribe_mailto) : null;
  if (mail) return { method: "mailto", url: null, address: mail.address, ...done };
  if (row.unsubscribe_url) return { method: "link", url: row.unsubscribe_url, address: null, ...done };
  return null;
}

/** The SQL that reads `Row` for messages `m` (own copy by location, as in `messageMetas`). */
export const UNSUBSCRIBE_COLUMNS = [
  "m.unsubscribe_url",
  "m.unsubscribe_mailto",
  "m.unsubscribe_one_click",
  "m.unsubscribed_at",
  "m.unsubscribed_via",
] as const;
export const OWN_COPY = sql<boolean>`exists (select 1 from message_locations l join folders f on f.id = l.folder_id where l.message_id = m.id and f.special_use in ('sent', 'drafts'))`;
