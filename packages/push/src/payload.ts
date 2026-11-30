import { t, tn, type Locale } from "@dt-mail/i18n";

/**
 * What a notification says (ADR-058). Built on the server in the user's language, so every channel (Web Push now,
 * APNs/FCM/Expo later, ADR-013) shows the same text; the service worker only displays it.
 */
export interface NewMail {
  mailboxId: string;
  /** The mailbox's own address (the user's), shown when content is hidden or for a batch from one mailbox. */
  mailboxAddress: string;
  threadId: string | null;
  fromName: string | null;
  fromAddress: string | null;
  subject: string | null;
}

/** The decrypted JSON a device receives. `v` versions the shape. */
export interface NotificationPayload {
  v: 1;
  kind: "mail" | "test";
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

export function newMailPayload({ locale, hideContent, items, badge }: { locale: Locale; hideContent: boolean; items: NewMail[]; badge: number | null }): NotificationPayload {
  if (items.length === 0) throw new RangeError("no mail to notify about");
  const appName = t(locale, "app.name");
  const mailboxes = new Set(items.map((i) => i.mailboxId));
  const one = mailboxes.size === 1 ? items[0]! : null;
  if (items.length === 1) {
    const m = items[0]!;
    const base = { v: 1 as const, kind: "mail" as const, url: inbox(m.mailboxId, m.threadId), badge, count: 1, mailboxId: m.mailboxId, threadId: m.threadId, tag: m.threadId ? `thread-${m.threadId}` : `mailbox-${m.mailboxId}` };
    if (hideContent) return { ...base, title: appName, body: clip(t(locale, "push.hidden", { mailbox: m.mailboxAddress }), BODY_MAX) };
    const from = m.fromName?.trim() || m.fromAddress?.trim() || t(locale, "push.unknownSender");
    return { ...base, title: clip(from, TITLE_MAX), body: clip(m.subject?.trim() || t(locale, "list.noSubject"), BODY_MAX) };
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
