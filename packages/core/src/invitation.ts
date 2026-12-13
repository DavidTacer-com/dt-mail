import { normalizeEmailAddress } from "./email.js";
import { allProps, escapeText, firstProp, IcsError, param, parseIcs, serializeIcs, unescapeText, type IcsComponent, type IcsProperty, type IcsWriteNode } from "./ical.js";
import { addTo, formatDate, formatLocal, formatUtc, parseDuration, readRecurrence, readTime, zonesOf, type IcsTime, type Recurrence } from "./ical-time.js";

// A meeting invitation read from an iCalendar object (iTIP, RFC 5546; iMIP, RFC 6047), and the REPLY an attendee sends
// (TASK-063, ADR-081). Only what the invitation card shows and the reply needs is read; text is capped and cleaned.

export const INVITATION_METHODS = ["REQUEST", "CANCEL", "REPLY", "PUBLISH", "OTHER"] as const;
export type InvitationMethod = (typeof INVITATION_METHODS)[number];
export const PARTSTATS = ["NEEDS-ACTION", "ACCEPTED", "DECLINED", "TENTATIVE", "DELEGATED", "OTHER"] as const;
export type Partstat = (typeof PARTSTATS)[number];
/** The answers an attendee can send. */
export const REPLY_PARTSTATS = ["ACCEPTED", "TENTATIVE", "DECLINED"] as const;
export type ReplyPartstat = (typeof REPLY_PARTSTATS)[number];

/** Attendees kept with their details; beyond this only the count grows. */
export const MAX_ATTENDEES = 500;
const TEXT_CHARS = 500;
const NAME_CHARS = 200;
const UID_CHARS = 1000;

export interface CalendarAddress {
  name: string | null;
  /** mailto: address, normalised (domain lower-case). */
  address: string;
}

export interface Attendee extends CalendarAddress {
  partstat: Partstat;
  /** RSVP=TRUE: the organizer asks for an answer. */
  rsvp: boolean;
  kind: "individual" | "group" | "resource" | "room" | "unknown";
}

export interface Invitation {
  method: InvitationMethod;
  uid: string;
  sequence: number;
  /** One occurrence of a series (RECURRENCE-ID), else null. */
  recurrenceId: IcsTime | null;
  summary: string | null;
  location: string | null;
  start: IcsTime;
  end: IcsTime;
  status: "CANCELLED" | "CONFIRMED" | "TENTATIVE" | null;
  organizer: CalendarAddress | null;
  /** At most MAX_ATTENDEES, in file order. */
  attendees: Attendee[];
  /** All people invited (rooms and resources not counted). */
  attendeeCount: number;
  recurrence: Recurrence | null;
}

/** Control characters out, whitespace runs collapsed (line breaks kept as spaces), capped. */
function clean(text: string, max: number): string | null {
  // eslint-disable-next-line no-control-regex -- controls are what is removed
  const out = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
  return out || null;
}

const MAILTO = /^mailto:/i;
const ADDRESS = /^[^\s@<>()",;:\\[\]]{1,64}@[^\s@<>()",;:\\[\]]{1,253}$/;

/** A CAL-ADDRESS (`mailto:a@b`) with its CN, or null when it is not a usable mail address. */
export function calendarAddress(prop: IcsProperty): CalendarAddress | null {
  const v = prop.value.trim();
  if (!MAILTO.test(v)) return null;
  let address = v.replace(MAILTO, "");
  if (address.includes("%")) {
    try {
      address = decodeURIComponent(address);
    } catch {
      return null;
    }
  }
  if (address.length > 254 || !ADDRESS.test(address)) return null;
  const normal = normalizeEmailAddress(address);
  if (!normal) return null;
  const cn = param(prop, "CN");
  return { name: cn ? clean(cn, NAME_CHARS) : null, address: normal };
}

function partstat(v: string | undefined): Partstat {
  const up = (v ?? "NEEDS-ACTION").toUpperCase();
  return (PARTSTATS as readonly string[]).includes(up) ? (up as Partstat) : "OTHER";
}

function cutype(v: string | undefined): Attendee["kind"] {
  const up = (v ?? "INDIVIDUAL").toUpperCase();
  return up === "INDIVIDUAL" ? "individual" : up === "GROUP" ? "group" : up === "RESOURCE" ? "resource" : up === "ROOM" ? "room" : "unknown";
}

/** The event the card is about: the first without RECURRENCE-ID (the series), else the first. */
function pickEvent(calendar: IcsComponent): IcsComponent {
  const events = calendar.components.filter((c) => c.name === "VEVENT");
  if (!events.length) throw new IcsError("no_event");
  return events.find((e) => !firstProp(e, "RECURRENCE-ID")) ?? events[0]!;
}

/** Reads an invitation; IcsError when the object is malformed or has no usable event (UID, DTSTART). */
export function readInvitation(text: string): Invitation {
  const calendar = parseIcs(text);
  const zones = zonesOf(calendar);
  const rawMethod = firstProp(calendar, "METHOD")?.value.trim().toUpperCase() ?? "";
  const method: InvitationMethod = (["REQUEST", "CANCEL", "REPLY", "PUBLISH"] as const).find((m) => m === rawMethod) ?? "OTHER";
  const event = pickEvent(calendar);

  const uid = unescapeText(firstProp(event, "UID")?.value ?? "").trim();
  // eslint-disable-next-line no-control-regex -- a UID with controls is refused
  if (!uid || uid.length > UID_CHARS || /[\u0000-\u001f\u007f]/.test(uid)) throw new IcsError("uid");
  const seqText = firstProp(event, "SEQUENCE")?.value.trim() ?? "0";
  const sequence = /^\d{1,9}$/.test(seqText) ? Number(seqText) : 0;

  const start = readTime(firstProp(event, "DTSTART"), zones);
  if (!start) throw new IcsError("dtstart");
  let end = readTime(firstProp(event, "DTEND"), zones);
  if (end && (end.allDay !== start.allDay || compare(end, start) < 0)) end = null;
  if (!end) {
    const duration = parseDuration(firstProp(event, "DURATION")?.value ?? "");
    // No end: an all-day event lasts its day, a timed one is a moment (RFC 5545 §3.6.1).
    end = addTo(start, duration ?? (start.allDay ? 86_400_000 : 0));
  }
  const recurrenceProp = firstProp(event, "RECURRENCE-ID");
  const recurrenceId = recurrenceProp ? readTime(recurrenceProp, zones) : null;
  if (recurrenceProp && !recurrenceId) throw new IcsError("recurrence_id");

  const statusText = firstProp(event, "STATUS")?.value.trim().toUpperCase();
  const status = statusText === "CANCELLED" || statusText === "CONFIRMED" || statusText === "TENTATIVE" ? statusText : null;
  const organizerProp = firstProp(event, "ORGANIZER");
  const attendees: Attendee[] = [];
  let attendeeCount = 0;
  for (const p of allProps(event, "ATTENDEE")) {
    const a = calendarAddress(p);
    const kind = cutype(param(p, "CUTYPE"));
    if (kind !== "room" && kind !== "resource") attendeeCount++;
    if (!a || attendees.length >= MAX_ATTENDEES) continue;
    attendees.push({ ...a, partstat: partstat(param(p, "PARTSTAT")), rsvp: param(p, "RSVP")?.toUpperCase() === "TRUE", kind });
  }
  const textProp = (name: string) => {
    const p = firstProp(event, name);
    return p ? clean(unescapeText(p.value), TEXT_CHARS) : null;
  };
  return {
    method,
    uid,
    sequence,
    recurrenceId,
    summary: textProp("SUMMARY"),
    location: textProp("LOCATION"),
    start,
    end,
    status: method === "CANCEL" ? "CANCELLED" : status,
    organizer: organizerProp ? calendarAddress(organizerProp) : null,
    attendees,
    attendeeCount,
    recurrence: readRecurrence(event),
  };
}

/** Orders two times of the same kind; instants when both are known, else wall times. */
function compare(a: IcsTime, b: IcsTime): number {
  if (a.utcMs !== null && b.utcMs !== null) return a.utcMs - b.utcMs;
  const la = Date.UTC(a.local.y, a.local.mo - 1, a.local.d, a.local.h, a.local.mi, a.local.s);
  const lb = Date.UTC(b.local.y, b.local.mo - 1, b.local.d, b.local.h, b.local.mi, b.local.s);
  return la - lb;
}

/** A time as a property: dates as DATE, known instants in UTC, a floating or unresolved time as written (with its TZID). */
function timeProperty(name: string, t: IcsTime): IcsWriteNode {
  if (t.allDay) return { name, params: [["VALUE", "DATE"]], value: formatDate(t.local) };
  if (t.utcMs !== null) return { name, value: formatUtc(t.utcMs) };
  return { name, ...(t.tzid ? { params: [["TZID", t.tzid] as [string, string]] } : {}), value: formatLocal(t.local) };
}

const PRODID = "-//DT Mail//Invitations 1.0//EN";

/**
 * The iMIP REPLY of one attendee (RFC 5546 §3.2.3): METHOD:REPLY, the same UID, SEQUENCE and RECURRENCE-ID, the
 * organizer, and only this attendee with its PARTSTAT. Times are written in UTC (or as dates), so no VTIMEZONE is needed.
 */
export function buildReply(invitation: Invitation, me: CalendarAddress, answer: ReplyPartstat, now: Date): string {
  if (!invitation.organizer) throw new IcsError("organizer");
  const event: IcsWriteNode[] = [
    { name: "UID", value: escapeText(invitation.uid) },
    { name: "SEQUENCE", value: String(invitation.sequence) },
    ...(invitation.recurrenceId ? [timeProperty("RECURRENCE-ID", invitation.recurrenceId)] : []),
    { name: "DTSTAMP", value: formatUtc(now.getTime()) },
    timeProperty("DTSTART", invitation.start),
    timeProperty("DTEND", invitation.end),
    ...(invitation.summary ? [{ name: "SUMMARY", value: escapeText(invitation.summary) }] : []),
    { name: "ORGANIZER", params: invitation.organizer.name ? [["CN", invitation.organizer.name] as [string, string]] : [], value: `mailto:${invitation.organizer.address}` },
    { name: "ATTENDEE", params: [["PARTSTAT", answer] as [string, string], ...(me.name ? [["CN", me.name] as [string, string]] : [])], value: `mailto:${me.address}` },
  ];
  return serializeIcs("VCALENDAR", [
    { name: "PRODID", value: PRODID },
    { name: "VERSION", value: "2.0" },
    { name: "CALSCALE", value: "GREGORIAN" },
    { name: "METHOD", value: "REPLY" },
    { component: "VEVENT", children: event },
  ]);
}
