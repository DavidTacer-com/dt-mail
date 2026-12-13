import { tokens } from "@dt-mail/tokens";
import type { ApiView, Folder, Mailbox, ViewCount } from "./api";

const MARKERS = tokens.marker.light.length;

/** FNV-1a over the id: the same mailbox gets the same preferred colour on every device. */
function hash(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Marker colour index per mailbox (`--dt-marker-<n>`): derived from the id; when two mailboxes want the same colour,
 * the later one in the list takes the next free one, so up to 8 mailboxes never share a colour.
 */
export function markerIndexes(mailboxes: Pick<Mailbox, "id">[]): Map<string, number> {
  const taken = new Set<number>();
  const out = new Map<string, number>();
  for (const m of mailboxes) {
    let n = hash(m.id) % MARKERS;
    if (taken.size < MARKERS) while (taken.has(n)) n = (n + 1) % MARKERS;
    taken.add(n);
    out.set(m.id, n);
  }
  return out;
}

export const markerVar = (n: number | undefined) => `var(--dt-marker-${n ?? 0})`;

/**
 * A short visible name per mailbox for list rows: the local part when no other mailbox has it, else the address.
 * The accessible name always carries the full address.
 */
export function shortLabels(mailboxes: Pick<Mailbox, "id" | "address">[]): Map<string, string> {
  const local = (a: string) => a.split("@")[0]!.toLowerCase();
  const seen = new Map<string, number>();
  for (const m of mailboxes) seen.set(local(m.address), (seen.get(local(m.address)) ?? 0) + 1);
  return new Map(mailboxes.map((m) => [m.id, seen.get(local(m.address)) === 1 ? m.address.split("@")[0]! : m.address]));
}

/** Views a folder role counts for; starred is not a folder, so a single mailbox has no starred count. */
const ROLE_VIEW: Record<string, ViewCount["view"]> = {
  inbox: "inbox",
  sent: "sent",
  drafts: "drafts",
  archive: "archive",
  junk: "junk",
  trash: "trash",
};

/** One mailbox's view counts from its folders (`GET /folders?mailboxId`), the same rule as `GET /views` per role. */
export function mailboxViewCounts(folders: Pick<Folder, "specialUse" | "unreadCount" | "totalCount">[]): ViewCount[] {
  const counts = new Map<ViewCount["view"], ViewCount>();
  for (const f of folders) {
    const view = f.specialUse ? ROLE_VIEW[f.specialUse] : undefined;
    if (!view) continue;
    const c = counts.get(view) ?? { view, unreadCount: 0, totalCount: 0 };
    counts.set(view, {
      view,
      unreadCount: c.unreadCount + f.unreadCount,
      totalCount: c.totalCount + f.totalCount,
    });
  }
  return [...counts.values()];
}

import { domainOf } from "./api/threads";
export { domainOf };
/** The local part as typed (before the last `@`): the visible name of a row inside a group. */
export const localPartOf = (address: string) => address.slice(0, Math.max(0, address.lastIndexOf("@"))) || address;

export interface MailboxGroup<M> {
  /** Lower-cased domain. */
  domain: string;
  /** Sorted by address (case-insensitive, then id). */
  mailboxes: M[];
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The switcher's groups (TASK-033-3): mailboxes grouped by the domain after `@` (case-insensitive). The group of the
 * primary mailbox (`isPrimary`) comes first, then the other domains alphabetically; inside a group the mailboxes are
 * sorted by address. A group of one is still returned; the sidebar shows it as a plain row.
 */
export function groupByDomain<M extends Pick<Mailbox, "id" | "address" | "isPrimary">>(mailboxes: M[]): MailboxGroup<M>[] {
  const groups = new Map<string, M[]>();
  for (const m of mailboxes) {
    const d = domainOf(m.address);
    groups.set(d, [...(groups.get(d) ?? []), m]);
  }
  const primary = mailboxes.find((m) => m.isPrimary);
  const first = primary ? domainOf(primary.address) : undefined;
  return [...groups]
    .map(([domain, list]) => ({
      domain,
      mailboxes: [...list].sort((a, b) => byText(a.address.toLowerCase(), b.address.toLowerCase()) || byText(a.id, b.id)),
    }))
    .sort((a, b) => Number(b.domain === first) - Number(a.domain === first) || byText(a.domain, b.domain));
}

/** The user's mailboxes in a domain group (TASK-035-2), in the switcher's order (address, then id). */
export function mailboxesInDomain<M extends Pick<Mailbox, "id" | "address" | "isPrimary">>(mailboxes: M[], domain: string): M[] {
  return groupByDomain(mailboxes).find((g) => g.domain === domain.toLowerCase())?.mailboxes ?? [];
}

/**
 * View counts of several mailboxes summed per view (a domain group, TASK-035-2), the same as `GET /views` sums every
 * mailbox. A view no mailbox has a count for (starred is not a folder) has none in the sum.
 */
export function sumViewCounts(lists: ViewCount[][]): ViewCount[] {
  const sum = new Map<ApiView, ViewCount>();
  for (const list of lists)
    for (const c of list) {
      const s = sum.get(c.view) ?? { view: c.view, unreadCount: 0, totalCount: 0 };
      sum.set(c.view, { view: c.view, unreadCount: s.unreadCount + c.unreadCount, totalCount: s.totalCount + c.totalCount });
    }
  return [...sum.values()];
}
