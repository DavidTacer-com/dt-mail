/** "254 KB", "1,2 MB" (decimal units, as file managers show them). */
export function fileSize(bytes: number, locale: string): string {
  const units = ["B", "KB", "MB", "GB"];
  let n = bytes;
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: n < 10 && i > 0 ? 1 : 0 }).format(n)} ${units[i]}`;
}

/** "ned., 29. nov., 09:12" / "Sun, Nov 29, 9:12 AM" (the year only when it is not the current one). */
export function messageDate(iso: string, locale: string, now: number): string {
  const d = new Date(iso);
  const year = d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", ...year, hour: "2-digit", minute: "2-digit" }).format(d);
}

/** "pred 1 dnevom" / "1 day ago": the largest whole unit; "zdaj" / "now" under a minute; never in the future. */
export function ago(iso: string, locale: string, now: number): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  const units: [Intl.RelativeTimeFormatUnit, number][] = [["year", 31_536_000], ["month", 2_592_000], ["day", 86_400], ["hour", 3600], ["minute", 60]];
  for (const [unit, size] of units) if (s >= size) return rtf.format(-Math.floor(s / size), unit);
  return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(0, "second");
}
