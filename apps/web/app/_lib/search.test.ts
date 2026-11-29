import { describe, expect, it } from "vitest";
import { listHref, searchNavigation } from "./search";

describe("listHref", () => {
  it("keeps mailbox, q and thread in a fixed order and drops what is absent", () => {
    expect(listHref({ view: "inbox", q: null })).toBe("/mail/inbox");
    expect(listHref({ view: "inbox", q: "" })).toBe("/mail/inbox?q=");
    expect(listHref({ view: "sent", mailboxId: "m1", q: "pošta from:ana", thread: "t1" })).toBe("/mail/sent?mailbox=m1&q=po%C5%A1ta+from%3Aana&thread=t1");
    expect(listHref({ view: "archive", mailboxId: "m1", q: null, thread: "t1" })).toBe("/mail/archive?mailbox=m1&thread=t1");
  });
});

describe("searchNavigation", () => {
  it("pushes when a search starts, replaces while it is refined, does nothing without a change", () => {
    expect(searchNavigation(null, "a")).toBe("push");
    expect(searchNavigation(null, "")).toBe("push");
    expect(searchNavigation("a", "ab")).toBe("replace");
    expect(searchNavigation("ab", "")).toBe("replace");
    expect(searchNavigation("ab", "ab")).toBeNull();
  });
});
