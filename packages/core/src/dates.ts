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
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (day(date) === day(yesterday)) return locale === "sl" ? "včeraj" : "yesterday";
  const year = (d: Date) => new Intl.DateTimeFormat("en", { year: "numeric", ...tz }).format(d);
  if (year(date) === year(now)) return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", ...tz }).format(date);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", year: "numeric", ...tz }).format(date);
}
