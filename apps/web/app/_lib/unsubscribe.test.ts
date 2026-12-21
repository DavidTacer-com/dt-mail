import { describe, expect, it } from "vitest";
import type { MessageMeta, ThreadDetail, Unsubscribe } from "./api";
import { safeUnsubscribeUrl, unsubscribeCopy, unsubscribeState, withUnsubscribed } from "./unsubscribe";

const offer = (over: Partial<Unsubscribe> = {}): Unsubscribe => ({ method: "one_click", url: null, address: null, unsubscribedAt: null, unsubscribedVia: null, ...over });

describe("unsubscribe in the reader (TASK-061)", () => {
  it("state: nothing, the button, done, or the page opened", () => {
    expect(unsubscribeState(null)).toBeNull();
    expect(unsubscribeState(offer())).toBe("offer");
    expect(unsubscribeState(offer({ unsubscribedAt: "2026-12-13T10:00:00Z", unsubscribedVia: "one_click" }))).toBe("done");
    expect(unsubscribeState(offer({ method: "mailto", unsubscribedAt: "2026-12-13T10:00:00Z", unsubscribedVia: "mailto" }))).toBe("done");
    expect(unsubscribeState(offer({ method: "link", unsubscribedAt: "2026-12-13T10:00:00Z", unsubscribedVia: "link" }))).toBe("opened");
  });

  it("dialog copy per method", () => {
    expect(unsubscribeCopy(offer())).toEqual({ body: "unsubscribe.bodyOneClick", confirm: "unsubscribe.confirm" });
    expect(unsubscribeCopy(offer({ method: "mailto" }))).toEqual({ body: "unsubscribe.bodyMailto", confirm: "unsubscribe.confirm" });
    expect(unsubscribeCopy(offer({ method: "link" }))).toEqual({ body: "unsubscribe.bodyLink", confirm: "unsubscribe.confirmLink" });
  });

  it("opens only https pages", () => {
    expect(safeUnsubscribeUrl("https://list.example/u?x=1")).toBe("https://list.example/u?x=1");
    for (const bad of [null, "", "http://list.example/u", "javascript:alert(1)", "data:text/html,x", "https://a:b@list.example/", "not a url"]) expect(safeUnsubscribeUrl(bad), String(bad)).toBeNull();
  });

  it("puts the api's answer on that message only", () => {
    const m = (id: string, u: Unsubscribe | null) => ({ id, unsubscribe: u }) as MessageMeta;
    const detail = { id: "t", mailboxId: "b", subject: null, folderIds: [], snoozedUntil: null, wokeAt: null, messages: [m("a", offer()), m("b", offer()), m("c", null)] } as ThreadDetail;
    const next = withUnsubscribed(detail, "b", { via: "one_click", unsubscribedAt: "2026-12-13T10:00:00Z" })!;
    expect(next.messages.map((x) => x.unsubscribe?.unsubscribedAt ?? null)).toEqual([null, "2026-12-13T10:00:00Z", null]);
    expect(next.messages[1]!.unsubscribe!.unsubscribedVia).toBe("one_click");
    expect(withUnsubscribed(undefined, "b", { via: "link", unsubscribedAt: "x" })).toBeUndefined();
  });
});
