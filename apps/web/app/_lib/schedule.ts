"use client";
import { create } from "zustand";

/**
 * Scheduled send (TASK-065, ADR-083): the presets and the custom time of "Načrtuj pošiljanje", in the browser's time
 * zone (the user's), as Gmail offers them. The api checks the same limits on its own clock.
 */
export const MORNING_HOUR = 8;
export const AFTERNOON_HOUR = 13;
/** The api's limits: at most 365 days ahead (and not in the past). */
export const MAX_AHEAD_MS = 365 * 86_400_000;

export type PresetKey = "tomorrowMorning" | "tomorrowAfternoon" | "mondayMorning";

/** `days` after `now`'s calendar day at `hour`:00 local time (a DST change keeps the wall-clock hour). */
function dayAt(now: Date, days: number, hour: number): Date {
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/** Tomorrow 8:00, tomorrow 13:00, and next Monday 8:00 unless that is tomorrow (it would repeat the first). */
export function schedulePresets(now: Date): { key: PresetKey; at: Date }[] {
  const toMonday = (8 - now.getDay()) % 7 || 7;
  const list: { key: PresetKey; at: Date }[] = [
    { key: "tomorrowMorning", at: dayAt(now, 1, MORNING_HOUR) },
    { key: "tomorrowAfternoon", at: dayAt(now, 1, AFTERNOON_HOUR) },
  ];
  if (toMonday > 1) list.push({ key: "mondayMorning", at: dayAt(now, toMonday, MORNING_HOUR) });
  return list;
}

/** `YYYY-MM-DDTHH:mm` in local time, the value of an `<input type="datetime-local">`. */
export function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** A custom time from the date and time field: local time, in the future and at most a year ahead. */
export function customTime(value: string, now: Date): Date | "invalid" | "past" | "too_far" {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) return "invalid";
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  // No rollover: 30 February or 25:00 is not a time (a time skipped by a DST change is not either).
  if (Number.isNaN(d.getTime()) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3]) || d.getHours() !== Number(m[4]) || d.getMinutes() !== Number(m[5])) return "invalid";
  if (d.getTime() <= now.getTime()) return "past";
  if (d.getTime() > now.getTime() + MAX_AHEAD_MS) return "too_far";
  return d;
}

/** "jutri, 08:00" style labels are built by the caller; this is the full time: "pon., 15. dec., 08:00". */
export function scheduleLabel(at: Date | string, locale: string, now = Date.now()): string {
  const d = new Date(at);
  const year = d.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" as const };
  return new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", ...year, hour: "2-digit", minute: "2-digit" }).format(d);
}

/** The one "Načrtuj pošiljanje" dialog, mounted in the shell; the composer and Načrtovano open it. */
export interface ScheduleAsk {
  /** The time shown in the custom field (Spremeni čas: the current one). */
  initial?: Date;
  /** Spremeni čas: the dialog's own title and button. */
  change?: boolean;
  onPick(at: Date): void;
}
export const useSchedule = create<{ open: ScheduleAsk | null; ask(a: ScheduleAsk): void; close(): void }>((set) => ({
  open: null,
  ask: (open) => set({ open }),
  close: () => set({ open: null }),
}));
