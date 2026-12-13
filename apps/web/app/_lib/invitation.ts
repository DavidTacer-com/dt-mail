import type { MessageKey, PluralKey, Params } from "@dt-mail/i18n";
import type { AttachmentMeta, Invitation, InvitationRecurrence, InvitationTime } from "./api";

// Meeting invitations in the reader (TASK-063, ADR-081): which messages have one, the date and time in the reader's zone
// with the organizer's noted, the recurrence in words, and the Google Calendar link. The api parses; this only formats.

const CALENDAR_TYPES = ["text/calendar", "application/ics", "text/x-vcalendar", "application/x-ics"];
const GENERIC_TYPES = ["application/octet-stream", "text/plain"];

/** The message has a calendar part the api may read as an invitation (the same rule as the api's). */
export function hasCalendarPart(attachments: readonly AttachmentMeta[]): boolean {
  return attachments.some((a) => {
    const mime = a.mime.toLowerCase();
    return CALENDAR_TYPES.includes(mime) || (GENERIC_TYPES.includes(mime) && /\.ics$/i.test(a.filename ?? ""));
  });
}

/** The reader's IANA zone (the browser's), UTC when unknown. */
export function readerTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** A wall time written as an ISO local value, as a Date to format in UTC. */
const wall = (local: string) => new Date(`${local}Z`);

const dayFormat = (locale: string, timeZone: string) => new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone });
const timeFormat = (locale: string, timeZone: string) => new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });

/** "Wed, 16 Dec 2026 · 10:00–11:00", or across days "Wed, 16 Dec 2026, 22:00 – Thu, 17 Dec 2026, 01:00". */
function span(start: Date, end: Date, locale: string, timeZone: string): string {
  const day = dayFormat(locale, timeZone);
  const time = timeFormat(locale, timeZone);
  const d1 = day.format(start);
  const d2 = day.format(end);
  if (end.getTime() === start.getTime()) return `${d1} · ${time.format(start)}`;
  if (d1 === d2) return `${d1} · ${time.format(start)}–${time.format(end)}`;
  return `${d1}, ${time.format(start)} – ${d2}, ${time.format(end)}`;
}

export interface When {
  /** In the reader's zone (or as written, when the zone is not known). */
  text: string;
  /** The organizer's time and zone name, when it reads differently from `text`; null otherwise. */
  original: { time: string; zone: string } | null;
  /** The invitation names a zone the api could not resolve: shown as written. */
  floatingZone: string | null;
}

/** When the event is, for the card. `allDay` is the localised "all day" label. */
export function whenOf(start: InvitationTime, end: InvitationTime, locale: string, readerZone: string, allDay: string): When {
  if (start.allDay) {
    const day = dayFormat(locale, "UTC");
    const first = wall(start.local);
    // The end is exclusive: the last day is the one before it.
    const last = new Date(Math.max(first.getTime(), wall(end.local).getTime() - 86_400_000));
    const text = last.getTime() === first.getTime() ? `${day.format(first)} · ${allDay}` : `${day.format(first)} – ${day.format(last)} · ${allDay}`;
    return { text, original: null, floatingZone: null };
  }
  if (!start.at || !end.at) {
    return { text: span(wall(start.local), wall(end.local), locale, "UTC"), original: null, floatingZone: start.timeZone };
  }
  const text = span(new Date(start.at), new Date(end.at), locale, readerZone);
  const zone = start.iana ?? start.timeZone;
  if (!zone || zone === readerZone) return { text, original: null, floatingZone: null };
  const theirs = span(wall(start.local), wall(end.local), locale, "UTC");
  return { text, original: theirs === text ? null : { time: theirs, zone: zone.replace(/_/g, " ") }, floatingZone: null };
}

type T = (key: MessageKey, params?: Params) => string;
type Tn = (key: PluralKey, count: number, params?: Params) => string;

const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

/** The recurrence in words ("Every 2 weeks on Monday and Wednesday, 4 times"); "Repeats" when it is not simple. */
export function recurrenceText(r: InvitationRecurrence, locale: string, t: T, tn: Tn): string {
  if (r.kind !== "simple" || !r.freq) return t("invite.repeats");
  let rule = tn(`invite.rec.${r.freq}`, r.interval);
  if (r.freq === "weekly" && r.byDay.length) {
    const names = r.byDay
      .map((d) => WEEKDAYS.indexOf(d))
      .filter((i) => i >= 0)
      // 1 January 2024 was a Monday.
      .map((i) => new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, 1 + i))));
    rule = t("invite.rec.days", { rule, days: new Intl.ListFormat(locale, { type: "conjunction" }).format(names) });
  }
  if (r.count !== null) return tn("invite.rec.count", r.count, { rule });
  if (r.until) return t("invite.rec.until", { rule, date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${r.until}T00:00:00Z`)) });
  return rule;
}

const basicDate = (local: string) => local.slice(0, 10).replace(/-/g, "");
const basicLocal = (local: string) => local.replace(/[-:]/g, "");
const basicUtc = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/**
 * "Open in Google Calendar": Google's template link with the title, time, place and a simple recurrence. Nothing else of
 * the mail goes to Google, and only when the reader opens it.
 */
export function googleCalendarUrl(inv: Invitation): string {
  const q = new URLSearchParams({ action: "TEMPLATE", text: inv.summary ?? "" });
  if (inv.start.allDay) q.set("dates", `${basicDate(inv.start.local)}/${basicDate(inv.end.local)}`);
  else if (inv.start.at && inv.end.at) q.set("dates", `${basicUtc(inv.start.at)}/${basicUtc(inv.end.at)}`);
  else q.set("dates", `${basicLocal(inv.start.local)}/${basicLocal(inv.end.local)}`);
  if (inv.location) q.set("location", inv.location);
  const r = inv.recurrence;
  if (r && r.kind === "simple" && r.freq) {
    const parts = [`FREQ=${r.freq.toUpperCase()}`, ...(r.interval > 1 ? [`INTERVAL=${r.interval}`] : []), ...(r.byDay.length ? [`BYDAY=${r.byDay.join(",")}`] : []), ...(r.count !== null ? [`COUNT=${r.count}`] : []), ...(r.until ? [`UNTIL=${r.until.replace(/-/g, "")}`] : [])];
    q.set("recur", `RRULE:${parts.join(";")}`);
  }
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}
