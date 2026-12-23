/**
 * Short date for a list row (thread list, search results), like familiar mail clients:
 * today → time ("09:42"), yesterday → "včeraj"/"yesterday", this year → "24. nov."/"Nov 24", older → "24. 11. 2025".
 * Platform-neutral (Intl only), so web and native clients show the same thing. `timeZone` is for tests.
 */
export function listDate(iso: string, now: Date, locale: "sl" | "en", timeZone?: string): string {
  const date = new Date(iso);
  const tz = timeZone ? { timeZone } : {};
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...tz }).format(d);
  if (day(date) === day(now)) {
    return new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...tz }).format(date);
  }
  // Calendar arithmetic on the local date, not "now minus 24 h" (days have 23 or 25 hours at DST changes).
  const [y, m, d] = day(now).split("-").map(Number) as [number, number, number];
  const yesterday = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  if (day(date) === yesterday) return locale === "sl" ? "včeraj" : "yesterday";
  const year = (d: Date) => new Intl.DateTimeFormat("en", { year: "numeric", ...tz }).format(d);
  if (year(date) === year(now)) return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...tz }).format(date);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", year: "numeric", ...tz }).format(date);
}

/** The list's date sections (TASK-079), newest first, like Outlook's "Today / Yesterday / Last week". */
export const DATE_GROUPS = ["today", "yesterday", "thisWeek", "lastWeek", "thisMonth", "lastMonth", "older"] as const;
export type DateGroup = (typeof DATE_GROUPS)[number];

/**
 * The section a conversation's date falls in, by calendar day in `timeZone` (weeks start on Monday). Each section
 * starts before the previous one, so a list sorted newest first never repeats a section; a section can be empty
 * (on a Monday "this week" is only today).
 */
export function dateGroup(iso: string, now: Date, timeZone?: string): DateGroup {
  const tz = timeZone ? { timeZone } : {};
  const day = (d: Date) => new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...tz }).format(d);
  const date = day(new Date(iso));
  const [y, m, d] = day(now).split("-").map(Number) as [number, number, number];
  const at = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm - 1, dd)).toISOString().slice(0, 10);
  const sinceMonday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  const starts: [DateGroup, string][] = [
    ["today", at(y, m, d)],
    ["yesterday", at(y, m, d - 1)],
    ["thisWeek", at(y, m, d - sinceMonday)],
    ["lastWeek", at(y, m, d - sinceMonday - 7)],
    ["thisMonth", at(y, m, 1)],
    ["lastMonth", at(y, m - 1, 1)],
  ];
  // ISO day strings compare as dates. A date in the future (clock skew) counts as today.
  for (const [group, start] of starts) if (date >= start) return group;
  return "older";
}
