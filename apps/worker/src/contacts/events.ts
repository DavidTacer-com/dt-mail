import { contactKey } from "@dt-mail/core";
import type { ContactEvent, MailAddress } from "@dt-mail/db";

// TASK-039 (ADR-054): which addresses of a message become contact events. Pure.

/** Longest name kept, as the column's check. */
const NAME_MAX = 200;
// One `@`, no white space, quotes, brackets or separators, a dot in the domain, 254 characters at most: what a mail
// client would let through; anything else is not a contact.
const ADDRESS = /^[^\s@<>"',;:()[\]\\]{1,64}@[^\s@<>"',;:()[\]\\]+\.[^\s@<>"',;:()[\]\\]{2,}$/;

/** The contact address (lower case) or null when it is not a usable address. */
export function contactAddress(raw: string): string | null {
  const a = raw.trim().toLowerCase();
  return a.length <= 254 && ADDRESS.test(a) ? a : null;
}

/** A display name for a contact: control characters and runs of spaces removed; empty when it only repeats the address. */
export function contactName(raw: string, address: string): string {
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, NAME_MAX).trim();
  return name.toLowerCase() === address ? "" : name;
}

/** Events of a list of addresses: one per distinct address (the first non-empty name wins). */
export function eventsOf(list: readonly MailAddress[], kind: ContactEvent["kind"], at: Date): ContactEvent[] {
  const seen = new Map<string, ContactEvent>();
  for (const a of list) {
    const address = contactAddress(a.address ?? "");
    if (!address) continue;
    const name = contactName(a.name ?? "", address);
    const known = seen.get(address);
    if (known) {
      if (!known.name && name) Object.assign(known, { name, nameKey: contactKey(name) });
      continue;
    }
    seen.set(address, { address, name, nameKey: name ? contactKey(name) : "", kind, at });
  }
  return [...seen.values()];
}

export interface CountableMessage {
  from_addrs: MailAddress[];
  to_addrs: MailAddress[];
  cc_addrs: MailAddress[];
  bcc_addrs: MailAddress[];
  sent_at: Date | null;
  received_at: Date;
  draft: boolean;
  /** A location in a Sent folder. */
  in_sent: boolean;
  /** A location in a folder other than Drafts, Trash and Junk. */
  in_live: boolean;
  /** The Sent copy of a send the worker already counted when it completed (matched by Message-ID). */
  counted_by_send: boolean;
}

/**
 * What one stored message adds. Drafts and mail only in Drafts, Trash or Junk add nothing. A message in a Sent folder
 * counts its To, Cc and Bcc as sent (a reply is a send), unless the send itself was counted; any other message counts
 * its From as received.
 */
export function messageEvents(m: CountableMessage): ContactEvent[] {
  if (m.draft || !m.in_live) return [];
  if (m.in_sent) return m.counted_by_send ? [] : eventsOf([...m.to_addrs, ...m.cc_addrs, ...m.bcc_addrs], "sent", m.sent_at ?? m.received_at);
  return eventsOf(m.from_addrs, "received", m.received_at);
}
