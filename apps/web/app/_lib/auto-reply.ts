import type { AutoReply, AutoReplyInput } from "./api/types";

// Settings → Samodejni odgovor (TASK-083, ADR-091): the form's state and its mapping to the api. Days are whole days in
// the browser's time zone: the first day starts at its local midnight, the last day ends at the next local midnight.

export const AUTO_REPLY_KEY = ["auto-reply"] as const;

export interface MailboxChoice {
  on: boolean;
  /** Own subject and text instead of the shared ones. */
  own: boolean;
  subject: string;
  body: string;
}

export interface AutoReplyDraft {
  enabled: boolean;
  /** `YYYY-MM-DD` or empty (no limit). */
  firstDay: string;
  lastDay: string;
  subject: string;
  body: string;
  mailboxes: Record<string, MailboxChoice>;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The local calendar day of a moment, `YYYY-MM-DD`. */
export const localDay = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Local midnight at the start of a `YYYY-MM-DD` day. */
export function dayStart(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}
/** Local midnight after a `YYYY-MM-DD` day (its end). */
export function dayEnd(day: string): Date {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d + 1);
}

/**
 * The form for a stored setting. A setting never saved (no mailbox, no text) starts with every mailbox ticked, so the
 * common case (all of them) needs no clicks.
 */
export function draftOf(r: AutoReply, mailboxIds: readonly string[]): AutoReplyDraft {
  const fresh = r.mailboxes.length === 0 && !r.body && !r.enabled;
  const stored = new Map(r.mailboxes.map((m) => [m.mailboxId, m]));
  const mailboxes: Record<string, MailboxChoice> = {};
  for (const id of mailboxIds) {
    const m = stored.get(id);
    mailboxes[id] = { on: fresh || !!m, own: !!m && m.body !== null, subject: m?.subject ?? "", body: m?.body ?? "" };
  }
  return {
    enabled: r.enabled,
    firstDay: r.startsAt ? localDay(new Date(r.startsAt)) : "",
    lastDay: r.endsAt ? localDay(new Date(new Date(r.endsAt).getTime() - 1)) : "",
    subject: r.subject,
    body: r.body,
    mailboxes,
  };
}

/** The api input for the form (mailboxes in the given order; unticked ones are left out). */
export function inputOf(d: AutoReplyDraft, mailboxIds: readonly string[], enabled = d.enabled): AutoReplyInput {
  return {
    enabled,
    startsAt: d.firstDay ? dayStart(d.firstDay).toISOString() : null,
    endsAt: d.lastDay ? dayEnd(d.lastDay).toISOString() : null,
    subject: d.subject.replace(/\s*[\r\n]+\s*/g, " ").trim(),
    body: d.body,
    mailboxes: mailboxIds
      .filter((id) => d.mailboxes[id]?.on)
      .map((id) => {
        const m = d.mailboxes[id]!;
        return m.own ? { mailboxId: id, subject: m.subject.replace(/\s*[\r\n]+\s*/g, " ").trim(), body: m.body } : { mailboxId: id, subject: null, body: null };
      }),
  };
}

export type AutoReplyProblem = "noMailbox" | "noBody" | "noOwnBody" | "lastBeforeFirst" | "over";

/** What stops a save, checked before the api (which checks the same and answers with field/issue). */
export function problemOf(d: AutoReplyDraft, mailboxIds: readonly string[], now: Date, enabled = d.enabled): AutoReplyProblem | null {
  const on = mailboxIds.filter((id) => d.mailboxes[id]?.on);
  if (enabled && !on.length) return "noMailbox";
  if (on.some((id) => !d.mailboxes[id]!.own) && !d.body.trim()) return "noBody";
  if (on.some((id) => d.mailboxes[id]!.own && !d.mailboxes[id]!.body.trim())) return "noOwnBody";
  if (d.firstDay && d.lastDay && d.lastDay < d.firstDay) return "lastBeforeFirst";
  if (enabled && d.lastDay && dayEnd(d.lastDay).getTime() <= now.getTime()) return "over";
  return null;
}

/** The api's field/issue as one of the form's problems (null: show the general error). */
export function problemOfIssue(field: string | undefined, issue: string | undefined): AutoReplyProblem | null {
  if (field === "mailboxes" && issue === "required") return "noMailbox";
  if (field === "body") return "noBody";
  if (field === "mailboxes.body") return "noOwnBody";
  if (field === "endsAt") return issue === "past" ? "over" : "lastBeforeFirst";
  return null;
}
