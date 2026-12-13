import type { ThreadDetail, Unsubscribe, UnsubscribeResult } from "./api";

// One-click unsubscribe in the reader (TASK-061, ADR-080): what the message header shows, and the thread cache after it.

/** "offer": the button; "done": unsubscribed (one-click or mail); "opened": the sender's page was opened; null: nothing. */
export function unsubscribeState(u: Unsubscribe | null): "offer" | "done" | "opened" | null {
  if (!u) return null;
  if (!u.unsubscribedAt) return "offer";
  return u.unsubscribedVia === "link" ? "opened" : "done";
}

/** Copy keys of the confirm dialog for a method. */
export function unsubscribeCopy(u: Unsubscribe): {
  body: "unsubscribe.bodyOneClick" | "unsubscribe.bodyMailto" | "unsubscribe.bodyLink";
  confirm: "unsubscribe.confirm" | "unsubscribe.confirmLink";
} {
  if (u.method === "one_click") return { body: "unsubscribe.bodyOneClick", confirm: "unsubscribe.confirm" };
  if (u.method === "mailto") return { body: "unsubscribe.bodyMailto", confirm: "unsubscribe.confirm" };
  return { body: "unsubscribe.bodyLink", confirm: "unsubscribe.confirmLink" };
}

/** Only an https page is ever opened (the api offers no other); null otherwise. */
export function safeUnsubscribeUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** The thread detail with the message's new state (the api's answer), for the query cache. */
export function withUnsubscribed(detail: ThreadDetail | undefined, messageId: string, r: UnsubscribeResult): ThreadDetail | undefined {
  if (!detail) return detail;
  return {
    ...detail,
    messages: detail.messages.map((m) => (m.id === messageId && m.unsubscribe ? { ...m, unsubscribe: { ...m.unsubscribe, unsubscribedAt: r.unsubscribedAt, unsubscribedVia: r.via } } : m)),
  };
}
