import type { MessageKey } from "@dt-mail/i18n";

/**
 * Announcements (TASK-052, ADR-073): a short message shown once to every signed-in user inside a date window, defined
 * here in code (no admin UI). The wording lives in the i18n catalogues; the artwork is a component picked by `art`.
 * Whether a user closed one is stored by the api (per user, any device).
 */
export interface Announcement {
  /** A slug (`holiday-2026`): what the api stores; never reused for a different message. */
  id: string;
  /** Start of the window, local time in `ANNOUNCEMENT_ZONE` ("YYYY-MM-DDTHH:mm"). */
  from: string;
  /** Last minute of the window, local time in `ANNOUNCEMENT_ZONE`: shown until this minute has passed. */
  to: string;
  title: MessageKey;
  text: MessageKey;
  signature: MessageKey;
  /** Which artwork the dialog shows (see AnnouncementArt). */
  art: "holiday-tree";
}

/** The Owner's zone: the window is "his" calendar days, whatever the viewer's own zone. */
export const ANNOUNCEMENT_ZONE = "Europe/Ljubljana";

export const ANNOUNCEMENTS: readonly Announcement[] = [
  {
    id: "holiday-2026",
    // Owner, TASK-052: 20 Dec 2026 00:00 to 6 Jan 2027 23:59, Ljubljana.
    from: "2026-12-20T00:00",
    to: "2027-01-06T23:59",
    title: "announcement.holiday2026.title",
    text: "announcement.holiday2026.text",
    signature: "announcement.holiday2026.signature",
    art: "holiday-tree",
  },
];

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The UTC offset (minutes east) of `zone` at the instant `at`, from Intl (handles DST, no hard-coded offsets). */
function offsetMinutes(at: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(at / 1000) * 1000) / 60_000);
}

/**
 * The instant of a wall-clock time ("2026-12-20T00:00") in `zone`. A time that does not exist (spring-forward gap) maps
 * to the instant after the gap, an ambiguous one (autumn overlap) to its first occurrence.
 */
export function zonedInstant(local: string, zone: string = ANNOUNCEMENT_ZONE): number {
  const m = LOCAL.exec(local);
  if (!m) throw new Error(`Bad local time: ${local}`);
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes settle the offset around a DST change; the earlier candidate wins in an overlap.
  let guess = naive - offsetMinutes(naive, zone) * 60_000;
  guess = naive - offsetMinutes(guess, zone) * 60_000;
  const other = naive - offsetMinutes(guess - 3_600_000, zone) * 60_000;
  return offsetMinutes(other, zone) === offsetMinutes(guess - 3_600_000, zone) && other < guess ? other : guess;
}

/** [start, end): the end is the minute after `to`, so `to` itself (23:59) is still inside, to the last second. */
export function announcementWindow(a: Pick<Announcement, "from" | "to">): { start: number; end: number } {
  return { start: zonedInstant(a.from), end: zonedInstant(a.to) + 60_000 };
}

export function isActive(a: Pick<Announcement, "from" | "to">, now: number): boolean {
  const { start, end } = announcementWindow(a);
  return now >= start && now < end;
}

/** What to show now: the first announcement inside its window that this user has not closed. */
export function pickAnnouncement(list: readonly Announcement[], now: number, dismissed: ReadonlySet<string>): Announcement | null {
  return list.find((a) => isActive(a, now) && !dismissed.has(a.id)) ?? null;
}

/**
 * Preview override (`?announce=<id>`): shows that announcement whatever its dates and whether it was closed, and closing
 * it stores nothing. Development builds only: `NODE_ENV` is inlined by the bundler, so in a production build this
 * function is `return null` and the parameter is not read at all (checked in the TASK-052 feedback).
 */
export function previewAnnouncement(search: string, list: readonly Announcement[] = ANNOUNCEMENTS): Announcement | null {
  if (process.env.NODE_ENV === "production") return null;
  const id = new URLSearchParams(search).get("announce");
  return (id && list.find((a) => a.id === id)) || null;
}

/** An announcement is shown at most once per browser session (tab), even if closing it could not be stored. */
const SHOWN_KEY = "dt-announcement-shown";

export function wasShownThisSession(id: string): boolean {
  try {
    return (sessionStorage.getItem(SHOWN_KEY) ?? "").split(",").includes(id);
  } catch {
    return shownInMemory.has(id);
  }
}

export function markShownThisSession(id: string): void {
  shownInMemory.add(id);
  try {
    const ids = new Set((sessionStorage.getItem(SHOWN_KEY) ?? "").split(",").filter(Boolean));
    ids.add(id);
    sessionStorage.setItem(SHOWN_KEY, [...ids].join(","));
  } catch {
    // Storage blocked: the in-memory set still stops a second showing until the page reloads.
  }
}

const shownInMemory = new Set<string>();
