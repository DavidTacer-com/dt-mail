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
const ROLE_VIEW: Record<string, ApiView> = { inbox: "inbox", sent: "sent", drafts: "drafts", archive: "archive", junk: "junk", trash: "trash" };

/** One mailbox's view counts from its folders (`GET /folders?mailboxId`), the same rule as `GET /views` per role. */
export function mailboxViewCounts(folders: Pick<Folder, "specialUse" | "unreadCount" | "totalCount">[]): ViewCount[] {
  const counts = new Map<ApiView, ViewCount>();
  for (const f of folders) {
    const view = f.specialUse ? ROLE_VIEW[f.specialUse] : undefined;
    if (!view) continue;
    const c = counts.get(view) ?? { view, unreadCount: 0, totalCount: 0 };
    counts.set(view, { view, unreadCount: c.unreadCount + f.unreadCount, totalCount: c.totalCount + f.totalCount });
  }
  return [...counts.values()];
}
