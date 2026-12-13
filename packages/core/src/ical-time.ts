import { allProps, firstProp, param, type IcsComponent, type IcsProperty } from "./ical.js";

// Dates, times, time zones and recurrence of an invitation (TASK-063, ADR-081). A TZID is resolved, in order, as an
// IANA zone the runtime knows (Intl), the VTIMEZONE's X-LIC-LOCATION when that is one, or the VTIMEZONE's own yearly
// STANDARD/DAYLIGHT rules (what Outlook sends with Windows zone names). A zone none of these resolve stays floating:
// shown as written, with its name.

/** A wall-clock time without zone: year, month (1–12), day, hour, minute, second. */
export interface LocalTime {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

export interface IcsTime {
  /** A DATE value (all day): only y/mo/d count. */
  allDay: boolean;
  local: LocalTime;
  /** The instant, when known: UTC values, resolved zones. Null for dates and floating or unresolved times. */
  utcMs: number | null;
  /** The TZID as written (trimmed, leading "/" removed), or null (UTC, floating, date). */
  tzid: string | null;
  /** The IANA name the TZID resolved to (directly or through X-LIC-LOCATION), else null. */
  iana: string | null;
}

const YEAR_MIN = 1900;
const YEAR_MAX = 2200;

const daysIn = (y: number, mo: number) => new Date(Date.UTC(y, mo, 0)).getUTCDate();

function validLocal(t: LocalTime, minYear = YEAR_MIN): boolean {
  return (
    t.y >= minYear && t.y <= YEAR_MAX && t.mo >= 1 && t.mo <= 12 && t.d >= 1 && t.d <= daysIn(t.y, t.mo) &&
    // 60: a leap second is allowed by RFC 5545 and treated as :59.
    t.h <= 23 && t.mi <= 59 && t.s <= 60
  );
}

const localMs = (t: LocalTime) => Date.UTC(t.y, t.mo - 1, t.d, t.h, t.mi, Math.min(t.s, 59));

export function toLocal(ms: number): LocalTime {
  const d = new Date(ms);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes(), s: d.getUTCSeconds() };
}

/**
 * `YYYYMMDD` or `YYYYMMDDTHHMMSS[Z]`; null when malformed or out of range. `minYear`: VTIMEZONE observances start
 * long ago (Outlook writes 1601).
 */
export function parseDateTimeValue(value: string, minYear = YEAR_MIN): { local: LocalTime; date: boolean; utc: boolean } | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const local: LocalTime = { y: +m[1]!, mo: +m[2]!, d: +m[3]!, h: m[4] ? +m[4] : 0, mi: m[5] ? +m[5] : 0, s: m[6] ? +m[6] : 0 };
  if (!validLocal(local, minYear)) return null;
  return { local, date: !m[4], utc: !!m[7] };
}

// --- Zones ---------------------------------------------------------------------------------------------------------

const ianaCache = new Map<string, Intl.DateTimeFormat | null>();

/** An Intl formatter for an IANA zone name, or null when the runtime does not know it. */
function ianaFormatter(name: string): Intl.DateTimeFormat | null {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(name)) return null;
  if (ianaCache.has(name)) return ianaCache.get(name)!;
  let f: Intl.DateTimeFormat | null;
  try {
    f = new Intl.DateTimeFormat("en-US", { timeZone: name, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
  } catch {
    f = null;
  }
  if (ianaCache.size > 500) ianaCache.clear();
  ianaCache.set(name, f);
  return f;
}

/** The canonical IANA name, or null. */
export function ianaZone(name: string): string | null {
  const f = ianaFormatter(name);
  return f ? f.resolvedOptions().timeZone : null;
}

/** Offset of an IANA zone at an instant, in ms (local − UTC). */
function ianaOffset(f: Intl.DateTimeFormat, ms: number): number {
  const parts = Object.fromEntries(f.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour! % 24, +parts.minute!, +parts.second!);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Local wall time in a zone → instant. A time skipped by a DST gap moves forward; a repeated one takes the first. */
function fromZone(local: LocalTime, offsetAt: (ms: number) => number): number {
  const wall = localMs(local);
  const o1 = offsetAt(wall - 86_400_000 / 2);
  const o2 = offsetAt(wall + 86_400_000 / 2);
  // Try both candidate offsets around the wall time; keep one that maps back to the same wall time.
  for (const o of o1 === o2 ? [o1] : [o1, o2]) {
    const ms = wall - o;
    if (offsetAt(ms) === o) return ms;
  }
  // In a DST gap: the offset before the gap, so the time moves forward by the gap (02:30 → 03:30).
  return wall - o1;
}

interface Observance {
  /** Onset as local time in the offset before it. */
  start: LocalTime;
  fromMs: number;
  toMs: number;
  rule: { month: number; week: number; weekday: number; untilMs: number | null } | null;
  rdates: LocalTime[];
}

const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

/** `+0100`, `-0530`, `+013000`: offset in ms, or null. */
function parseOffset(v: string | undefined): number | null {
  const m = v ? /^([+-])(\d{2})(\d{2})(\d{2})?$/.exec(v.trim()) : null;
  if (!m) return null;
  const ms = ((+m[2]! * 60 + +m[3]!) * 60 + (m[4] ? +m[4] : 0)) * 1000;
  return ms > 18 * 3_600_000 ? null : m[1] === "-" ? -ms : ms;
}

/** A yearly rule as Outlook and most producers write it: FREQ=YEARLY;BYMONTH=m;BYDAY=nDD (n = 1..5 or -1). */
function yearlyRule(v: string): Observance["rule"] | undefined {
  const parts = Object.fromEntries(v.split(";").map((kv) => kv.split("=") as [string, string]).map(([k, x]) => [k.toUpperCase(), x ?? ""]));
  if (parts.FREQ?.toUpperCase() !== "YEARLY") return undefined;
  const month = Number(parts.BYMONTH);
  const day = /^([+-]?\d)?(SU|MO|TU|WE|TH|FR|SA)$/.exec((parts.BYDAY ?? "").toUpperCase());
  if (!Number.isInteger(month) || month < 1 || month > 12 || !day) return undefined;
  const week = day[1] ? Number(day[1]) : 1;
  if (week === 0 || week < -1 || week > 5) return undefined;
  const until = parts.UNTIL ? parseDateTimeValue(parts.UNTIL) : null;
  return { month, week, weekday: WEEKDAYS.indexOf(day[2] as (typeof WEEKDAYS)[number]), untilMs: until ? localMs(until.local) : null };
}

function onsetIn(year: number, o: Observance): LocalTime | null {
  const r = o.rule!;
  let day: number;
  if (r.week > 0) {
    const first = new Date(Date.UTC(year, r.month - 1, 1)).getUTCDay();
    day = 1 + ((r.weekday - first + 7) % 7) + (r.week - 1) * 7;
    if (day > daysIn(year, r.month)) day -= 7; // "5th" means the last
  } else {
    const lastDay = daysIn(year, r.month);
    const last = new Date(Date.UTC(year, r.month - 1, lastDay)).getUTCDay();
    day = lastDay - ((last - r.weekday + 7) % 7);
  }
  return { y: year, mo: r.month, d: day, h: o.start.h, mi: o.start.mi, s: o.start.s };
}

/** Offset (ms) of a VTIMEZONE at a local wall time, or null when it has no usable observance. */
function vtimezoneOffset(tz: IcsComponent, local: LocalTime): number | null {
  const obs: Observance[] = [];
  for (const c of tz.components.slice(0, 50)) {
    if (c.name !== "STANDARD" && c.name !== "DAYLIGHT") continue;
    const start = parseDateTimeValue(firstProp(c, "DTSTART")?.value ?? "", 1000);
    const toMs = parseOffset(firstProp(c, "TZOFFSETTO")?.value);
    const fromMs = parseOffset(firstProp(c, "TZOFFSETFROM")?.value) ?? toMs;
    if (!start || start.date || toMs === null || fromMs === null) continue;
    const rrule = firstProp(c, "RRULE");
    const rule = rrule ? yearlyRule(rrule.value) : null;
    if (rule === undefined) continue; // a rule we cannot evaluate: this observance is not guessed
    const rdates = allProps(c, "RDATE")
      .flatMap((p) => p.value.split(","))
      .slice(0, 400)
      .map((v) => parseDateTimeValue(v, 1000))
      .filter((x): x is NonNullable<typeof x> => !!x && !x.date)
      .map((x) => x.local);
    obs.push({ start: start.local, fromMs, toMs, rule, rdates });
  }
  if (!obs.length) return null;
  const at = localMs(local);
  let best: { onset: number; o: Observance } | null = null;
  const consider = (o: Observance, t: LocalTime) => {
    const onset = localMs(t);
    if (onset > at || onset < localMs(o.start)) return;
    if (!best || onset > best.onset) best = { onset, o };
  };
  for (const o of obs) {
    consider(o, o.start);
    for (const r of o.rdates) consider(o, r);
    if (o.rule) {
      for (const y of [local.y - 1, local.y]) {
        const t = onsetIn(y, o);
        if (t && (o.rule.untilMs === null || localMs(t) <= o.rule.untilMs + Math.max(0, o.fromMs))) consider(o, t);
      }
    }
  }
  if (best) return (best as { o: Observance }).o.toMs;
  // Before every onset: the offset in force before the earliest one.
  const earliest = [...obs].sort((a, b) => localMs(a.start) - localMs(b.start))[0]!;
  return earliest.fromMs;
}

/** Calendar context for resolving TZIDs: the VTIMEZONE components by TZID. */
export type Zones = Map<string, IcsComponent>;

export function zonesOf(calendar: IcsComponent): Zones {
  const zones: Zones = new Map();
  for (const c of calendar.components) {
    if (c.name !== "VTIMEZONE") continue;
    const id = firstProp(c, "TZID")?.value.trim();
    if (id && !zones.has(id)) zones.set(id, c);
  }
  return zones;
}

const cleanTzid = (v: string) => v.trim().replace(/^\//, "").slice(0, 100);

/** A DATE or DATE-TIME property, resolved. Null when absent or malformed. */
export function readTime(prop: IcsProperty | undefined, zones: Zones): IcsTime | null {
  if (!prop) return null;
  const valueType = param(prop, "VALUE")?.toUpperCase();
  // A multi-valued RDATE-like value is not a single time.
  const parsed = parseDateTimeValue(prop.value);
  if (!parsed || (valueType === "DATE" && !parsed.date) || (valueType === "DATE-TIME" && parsed.date)) return null;
  if (parsed.date) return { allDay: true, local: parsed.local, utcMs: null, tzid: null, iana: null };
  if (parsed.utc) return { allDay: false, local: parsed.local, utcMs: localMs(parsed.local), tzid: null, iana: "UTC" };
  const rawTzid = param(prop, "TZID");
  if (!rawTzid) return { allDay: false, local: parsed.local, utcMs: null, tzid: null, iana: null };
  const tzid = cleanTzid(rawTzid);
  const vtz = zones.get(rawTzid.trim()) ?? zones.get(tzid);
  const location = vtz ? firstProp(vtz, "X-LIC-LOCATION")?.value.trim() : undefined;
  const iana = ianaZone(tzid) ?? (location ? ianaZone(location) : null);
  if (iana) {
    const f = ianaFormatter(iana)!;
    return { allDay: false, local: parsed.local, utcMs: fromZone(parsed.local, (ms) => ianaOffset(f, ms)), tzid, iana };
  }
  if (vtz) {
    const offset = vtimezoneOffset(vtz, parsed.local);
    if (offset !== null) return { allDay: false, local: parsed.local, utcMs: localMs(parsed.local) - offset, tzid, iana: null };
  }
  return { allDay: false, local: parsed.local, utcMs: null, tzid, iana: null };
}

/** DURATION (RFC 5545 §3.3.6), e.g. `PT1H30M`, `P1D`, `P2W`; ms, or null. Negative durations are refused (end before start). */
export function parseDuration(v: string): number | null {
  const m = /^\+?P(?:(\d{1,4})W|(?:(\d{1,5})D)?(?:T(?:(\d{1,6})H)?(?:(\d{1,7})M)?(?:(\d{1,9})S)?)?)$/.exec(v.trim());
  if (!m || v.trim() === "P" || /T$/.test(v.trim())) return null;
  const [, w, d, h, mi, s] = m;
  const ms = ((((+(w ?? 0) * 7 + +(d ?? 0)) * 24 + +(h ?? 0)) * 60 + +(mi ?? 0)) * 60 + +(s ?? 0)) * 1000;
  return ms <= 366 * 86_400_000 ? ms : null;
}

/** Adds ms to a time (keeping its kind: an all-day end stays a date, a floating end stays floating). */
export function addTo(t: IcsTime, ms: number): IcsTime {
  const local = toLocal(localMs(t.local) + ms);
  return { ...t, local, utcMs: t.utcMs === null ? null : t.utcMs + ms };
}

/** `YYYYMMDD` / `YYYYMMDDTHHMMSSZ` for writing. */
export function formatDate(t: LocalTime): string {
  return `${String(t.y).padStart(4, "0")}${String(t.mo).padStart(2, "0")}${String(t.d).padStart(2, "0")}`;
}
export function formatUtc(ms: number): string {
  const t = toLocal(ms);
  return `${formatDate(t)}T${String(t.h).padStart(2, "0")}${String(t.mi).padStart(2, "0")}${String(t.s).padStart(2, "0")}Z`;
}
export function formatLocal(t: LocalTime): string {
  return `${formatDate(t)}T${String(t.h).padStart(2, "0")}${String(t.mi).padStart(2, "0")}${String(t.s).padStart(2, "0")}`;
}
/** ISO `YYYY-MM-DDTHH:MM:SS` of a wall time (no zone). */
export function isoLocal(t: LocalTime): string {
  return `${String(t.y).padStart(4, "0")}-${String(t.mo).padStart(2, "0")}-${String(t.d).padStart(2, "0")}T${String(t.h).padStart(2, "0")}:${String(t.mi).padStart(2, "0")}:${String(Math.min(t.s, 59)).padStart(2, "0")}`;
}

// --- Recurrence ----------------------------------------------------------------------------------------------------

export type Weekday = (typeof WEEKDAYS)[number];

/** A rule simple enough to say in words; anything else is `complex` ("repeats"). */
export type Recurrence =
  | { kind: "simple"; freq: "daily" | "weekly" | "monthly" | "yearly"; interval: number; byDay: Weekday[]; count: number | null; until: string | null }
  | { kind: "complex" };

const FREQS = { DAILY: "daily", WEEKLY: "weekly", MONTHLY: "monthly", YEARLY: "yearly" } as const;

/**
 * Reads RRULE (and RDATE) into words-ready form. Simple: DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT or UNTIL, and
 * for WEEKLY plain weekdays (BYDAY without ordinals). Everything else (ordinals, BYMONTHDAY, BYSETPOS, extra dates…)
 * is complex. Null when the event does not repeat.
 */
export function readRecurrence(event: IcsComponent): Recurrence | null {
  const rules = allProps(event, "RRULE");
  const rdates = allProps(event, "RDATE");
  if (!rules.length && !rdates.length) return null;
  if (rules.length !== 1 || rdates.length) return { kind: "complex" };
  const parts = new Map<string, string>();
  for (const kv of rules[0]!.value.split(";")) {
    const eq = kv.indexOf("=");
    if (eq <= 0) return { kind: "complex" };
    const k = kv.slice(0, eq).toUpperCase();
    if (parts.has(k)) return { kind: "complex" };
    parts.set(k, kv.slice(eq + 1));
  }
  const freq = FREQS[(parts.get("FREQ") ?? "").toUpperCase() as keyof typeof FREQS];
  if (!freq) return { kind: "complex" };
  const allowed = new Set(["FREQ", "INTERVAL", "COUNT", "UNTIL", "WKST", ...(freq === "weekly" ? ["BYDAY"] : [])]);
  for (const k of parts.keys()) if (!allowed.has(k)) return { kind: "complex" };
  const interval = parts.has("INTERVAL") ? Number(parts.get("INTERVAL")) : 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 1000) return { kind: "complex" };
  const count = parts.has("COUNT") ? Number(parts.get("COUNT")) : null;
  if (count !== null && (!Number.isInteger(count) || count < 1 || count > 10_000)) return { kind: "complex" };
  let until: string | null = null;
  if (parts.has("UNTIL")) {
    if (count !== null) return { kind: "complex" };
    const u = parseDateTimeValue(parts.get("UNTIL")!);
    if (!u) return { kind: "complex" };
    until = `${String(u.local.y).padStart(4, "0")}-${String(u.local.mo).padStart(2, "0")}-${String(u.local.d).padStart(2, "0")}`;
  }
  const byDay: Weekday[] = [];
  if (parts.has("BYDAY")) {
    for (const d of parts.get("BYDAY")!.toUpperCase().split(",")) {
      if (!(WEEKDAYS as readonly string[]).includes(d)) return { kind: "complex" };
      if (!byDay.includes(d as Weekday)) byDay.push(d as Weekday);
    }
    byDay.sort((a, b) => ((WEEKDAYS.indexOf(a) + 6) % 7) - ((WEEKDAYS.indexOf(b) + 6) % 7));
  }
  return { kind: "simple", freq, interval, byDay, count, until };
}
