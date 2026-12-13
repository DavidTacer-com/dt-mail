import { isAutomatedAddress } from "./contacts.js";

/**
 * Reply reminders (TASK-064, ADR-082): which own sent message may come back to the top of the Inbox when nobody answered.
 * The worker has already checked that the message is the user's (in a Sent folder), the conversation's newest one and not
 * in Trash or Spam; this decides the rest from the envelope alone (DT Mail keeps no other headers). Pure, so the worker
 * and the tests share it.
 */

/** The days a user can choose; 0 = off. */
export const NUDGE_DAY_OPTIONS = [0, 2, 3, 5, 7] as const;
export type NudgeDays = (typeof NUDGE_DAY_OPTIONS)[number];
export const DEFAULT_NUDGE_DAYS: NudgeDays = 3;
/** More recipients than this (To, Cc and Bcc without the user's own addresses) is a mailing, not a question to someone. */
export const NUDGE_MAX_RECIPIENTS = 10;

export type NudgeSkipReason = "self" | "no_reply" | "bulk" | "automatic";

export interface NudgeCandidate {
  to: readonly { address: string }[];
  cc: readonly { address: string }[];
  bcc: readonly { address: string }[];
  subject: string | null;
  /** Senders of the newest earlier message of the conversation (the one the user answered), if any. */
  answeredFrom: readonly { address: string }[] | null;
}

/** Subjects of automatic answers (an out-of-office sent by the server or another client lands in Sent too). */
const AUTO_SUBJECT = /^\s*(auto(matic)?[ -]?(reply|response|antwort)|out of (the )?office|abwesenheit|odsoten|odsotnost|samodejni odgovor|réponse automatique)\b/i;

const isNudgeDays = (n: number): n is NudgeDays => (NUDGE_DAY_OPTIONS as readonly number[]).includes(n);
export { isNudgeDays };

/**
 * Why `c` gets no reminder, or null when it gets one. `own`: the user's addresses, lower case.
 * - `self`: sent only to the user's own addresses;
 * - `no_reply`: every recipient is a no-reply / mailer address;
 * - `bulk`: more than `NUDGE_MAX_RECIPIENTS` recipients;
 * - `automatic`: an automatic answer (subject), or an answer to a message from a no-reply / mailer address.
 */
export function nudgeSkipReason(c: NudgeCandidate, own: ReadonlySet<string>): NudgeSkipReason | null {
  const seen = new Set<string>();
  for (const a of [...c.to, ...c.cc, ...c.bcc]) {
    const address = a.address.trim().toLowerCase();
    if (address && !own.has(address)) seen.add(address);
  }
  if (!seen.size) return "self";
  if ([...seen].every(isAutomatedAddress)) return "no_reply";
  if (seen.size > NUDGE_MAX_RECIPIENTS) return "bulk";
  if (c.subject && AUTO_SUBJECT.test(c.subject)) return "automatic";
  const answered = (c.answeredFrom ?? []).map((a) => a.address.trim().toLowerCase()).filter((a) => a && !own.has(a));
  if (answered.length && answered.every(isAutomatedAddress)) return "automatic";
  return null;
}

/** Whole days between the sent time and `now` (at least 1), for "Sent 3 days ago". */
export function nudgeAgeDays(sentAt: Date, now: Date): number {
  return Math.max(1, Math.floor((now.getTime() - sentAt.getTime()) / 86_400_000));
}
