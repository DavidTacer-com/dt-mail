import { t, tn, type Locale } from "@dt-mail/i18n";

/**
 * What a notification says (ADR-058). Built on the server in the user's language, so every channel (Web Push now,
 * APNs/FCM/Expo later, ADR-013) shows the same text; the service worker only displays it.
 */
export interface NewMail {
  /** The message's own id: gives each notification its own tag, so several from one thread stack (TASK-048). */
  messageId: string;
  mailboxId: string;
  /** The mailbox's own address (the user's), shown when content is hidden or for a batch from one mailbox. */
  mailboxAddress: string;
  threadId: string | null;
  fromName: string | null;
  fromAddress: string | null;
  subject: string | null;
  /** The list's snippet (plain text, quoted history and signature already left out by the snippet builder). */
  snippet: string | null;
}

/** The decrypted JSON a device receives. `v` versions the shape. */
export interface NotificationPayload {
  v: 1;
  kind: "mail" | "test" | "app_send" | "snooze";
  title: string;
  body: string;
  /** Same tag = replaces the earlier notification of that thread or batch. */
  tag: string;
  /** Path in the app to open on click (same origin). */
  url: string;
  /** Unread messages in the user's Inboxes (app badge); null = leave the badge. */
  badge: number | null;
  count: number;
  mailboxId: string | null;
  threadId: string | null;
}

export const TITLE_MAX = 80;
export const BODY_MAX = 160;
/** At most this many messages get a notification of their own; the rest share one "N more" summary (TASK-048). */
export const MAX_SINGLE = 3;
/** The subject takes at most this much of the body; the snippet gets the rest. */
const SUBJECT_MAX = 80;
const SNIPPET_MIN = 8;

/** Cut to `max` characters (code points, so no half emoji), with an ellipsis; control characters become spaces. */
export function clip(text: string, max: number): string {
  const clean = text.replace(/\p{Cc}+/gu, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(clean);
  return chars.length <= max ? clean : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

const inbox = (mailboxId: string | null, threadId: string | null) => {
  const params = new URLSearchParams();
  if (mailboxId) params.set("mailbox", mailboxId);
  if (threadId) params.set("thread", threadId);
  const q = params.toString();
  return `/mail/inbox${q ? `?${q}` : ""}`;
};

/** Subject on the first line, the start of the message under it (Gmail's lock screen), within BODY_MAX in all. */
function contentBody(locale: Locale, m: NewMail): string {
  const subject = clip(m.subject?.trim() || t(locale, "list.noSubject"), SUBJECT_MAX);
  const room = BODY_MAX - Array.from(subject).length - 1;
  const snippet = m.snippet && room >= SNIPPET_MIN ? clip(m.snippet, room) : "";
  return snippet ? `${subject}\n${snippet}` : subject;
}

/**
 * What a burst sends: content shown → one notification per message (the newest {@link MAX_SINGLE}, oldest first so the
 * newest ends on top, each with its own tag) and, for the rest, one "N more" summary sent first (underneath). Content
 * hidden → the single count/"new message in" notification, exactly as before (ADR-058).
 */
export function newMailPayloads({ locale, hideContent, items, badge }: { locale: Locale; hideContent: boolean; items: NewMail[]; badge: number | null }): NotificationPayload[] {
  if (items.length === 0) throw new RangeError("no mail to notify about");
  if (hideContent) return [newMailPayload({ locale, hideContent, items, badge })];
  const shown = items.slice(-MAX_SINGLE);
  const rest = items.slice(0, items.length - shown.length);
  const out: NotificationPayload[] = [];
  if (rest.length > 0) {
    const mailboxes = new Set(rest.map((i) => i.mailboxId));
    const one = mailboxes.size === 1 ? rest[0]! : null;
    out.push({
      v: 1, kind: "mail", title: clip(one ? one.mailboxAddress : t(locale, "app.name"), TITLE_MAX), body: tn(locale, "push.more", rest.length),
      tag: "more-mail", url: inbox(one ? one.mailboxId : null, null), badge, count: rest.length, mailboxId: one ? one.mailboxId : null, threadId: null,
    });
  }
  for (const m of shown) out.push(newMailPayload({ locale, hideContent, items: [m], badge }));
  return out;
}

export function newMailPayload({ locale, hideContent, items, badge }: { locale: Locale; hideContent: boolean; items: NewMail[]; badge: number | null }): NotificationPayload {
  if (items.length === 0) throw new RangeError("no mail to notify about");
  const appName = t(locale, "app.name");
  const mailboxes = new Set(items.map((i) => i.mailboxId));
  const one = mailboxes.size === 1 ? items[0]! : null;
  if (items.length === 1) {
    const m = items[0]!;
    const base = { v: 1 as const, kind: "mail" as const, url: inbox(m.mailboxId, m.threadId), badge, count: 1, mailboxId: m.mailboxId, threadId: m.threadId, tag: `message-${m.messageId}` };
    if (hideContent) return { ...base, title: appName, body: clip(t(locale, "push.hidden", { mailbox: m.mailboxAddress }), BODY_MAX) };
    const from = m.fromName?.trim() || m.fromAddress?.trim() || t(locale, "push.unknownSender");
    return { ...base, title: clip(from, TITLE_MAX), body: contentBody(locale, m) };
  }
  return {
    v: 1,
    kind: "mail",
    title: clip(one ? one.mailboxAddress : appName, TITLE_MAX),
    body: tn(locale, "push.count", items.length),
    tag: one ? `mailbox-${one.mailboxId}` : "new-mail",
    url: inbox(one ? one.mailboxId : null, null),
    badge,
    count: items.length,
    mailboxId: one ? one.mailboxId : null,
    threadId: null,
  };
}

export function testPayload(locale: Locale, badge: number | null): NotificationPayload {
  return { v: 1, kind: "test", title: t(locale, "push.test.title"), body: t(locale, "push.test.body"), tag: "test", url: "/mail/inbox", badge, count: 0, mailboxId: null, threadId: null };
}

/**
 * A connected AI app scheduled a send (TASK-042c, ADR-076): "<app> bo poslal sporočilo", the subject, and where to undo it.
 * The app's name is its own and unverified; hidden content keeps the subject off the lock screen. A click opens DT Mail,
 * where the notice with "Razveljavi" is.
 */
export function appSendPayload({ locale, hideContent, clientName, subject, outboxId, badge }: { locale: Locale; hideContent: boolean; clientName: string | null; subject: string | null; outboxId: string; badge: number | null }): NotificationPayload {
  const app = clientName?.trim() || t(locale, "push.appSend.unknownApp");
  // Subject on the first line, where to undo on the second (clip() would fold the line break, so each line is clipped alone).
  const body = hideContent ? clip(t(locale, "push.appSend.hidden"), BODY_MAX) : `${clip(subject?.trim() || t(locale, "list.noSubject"), SUBJECT_MAX)}\n${t(locale, "push.appSend.undo")}`;
  return { v: 1, kind: "app_send", title: clip(t(locale, "push.appSend.title", { app: clip(app, 40) }), TITLE_MAX), body, tag: `app-send-${outboxId}`, url: "/mail/inbox", badge, count: 0, mailboxId: null, threadId: null };
}

/**
 * A snoozed conversation woke (TASK-059, ADR-078): "Opomnik · <sender>" with the subject and the start of its latest
 * message, as a new mail notification reads; hidden content names only the mailbox. A click opens the conversation in
 * the Inbox. `mail` describes the thread's latest message (its own `messageId` is not used for the tag: one per thread).
 */
export function snoozePayload({ locale, hideContent, mail, badge }: { locale: Locale; hideContent: boolean; mail: NewMail; badge: number | null }): NotificationPayload {
  const base = { v: 1 as const, kind: "snooze" as const, url: inbox(mail.mailboxId, mail.threadId), badge, count: 1, mailboxId: mail.mailboxId, threadId: mail.threadId, tag: `snooze-${mail.threadId ?? mail.messageId}` };
  if (hideContent) return { ...base, title: t(locale, "app.name"), body: clip(t(locale, "push.snooze.hidden", { mailbox: mail.mailboxAddress }), BODY_MAX) };
  const from = mail.fromName?.trim() || mail.fromAddress?.trim() || t(locale, "push.unknownSender");
  return { ...base, title: clip(t(locale, "push.snooze.title", { from: clip(from, 60) }), TITLE_MAX), body: contentBody(locale, mail) };
}
