import { describe, expect, it } from "vitest";
import { listHref, searchNavigation } from "./search";

describe("listHref", () => {
  it("keeps mailbox, q and thread in a fixed order and drops what is absent", () => {
    expect(listHref({ view: "inbox", q: null })).toBe("/mail/inbox");
    // One message of a conversation (TASK-051): only together with its thread.
    expect(listHref({ view: "inbox", q: null, thread: "t1", message: "m1" })).toBe("/mail/inbox?thread=t1&message=m1");
    expect(listHref({ view: "inbox", mailboxId: "mb", q: "x", thread: "t1", message: "m1" })).toBe("/mail/inbox?mailbox=mb&q=x&thread=t1&message=m1");
    expect(listHref({ view: "inbox", q: null, message: "m1" })).toBe("/mail/inbox");
    expect(listHref({ view: "inbox", q: "" })).toBe("/mail/inbox?q=");
    expect(listHref({ view: "sent", mailboxId: "m1", q: "pošta from:ana", thread: "t1" })).toBe("/mail/sent?mailbox=m1&q=po%C5%A1ta+from%3Aana&thread=t1");
    expect(listHref({ view: "archive", mailboxId: "m1", q: null, thread: "t1" })).toBe("/mail/archive?mailbox=m1&thread=t1");
    // A domain group (TASK-035-2); a mailbox wins over a domain.
    expect(listHref({ view: "inbox", domain: "alfa.example", q: "x", thread: "t1" })).toBe("/mail/inbox?domain=alfa.example&q=x&thread=t1");
    expect(listHref({ view: "inbox", mailboxId: "m1", domain: "alfa.example", q: null })).toBe("/mail/inbox?mailbox=m1");
  });

  it("all=1 (TASK-080) only with q, after q; a user folder keeps its folder while searching", () => {
    expect(listHref({ view: "sent", q: "x", all: true, thread: "t1" })).toBe("/mail/sent?q=x&all=1&thread=t1");
    expect(listHref({ view: "sent", q: "x", all: false })).toBe("/mail/sent?q=x");
    expect(listHref({ view: "sent", q: null, all: true })).toBe("/mail/sent");
    expect(listHref({ view: "folder", mailboxId: "m1", folder: "f1", q: "x" })).toBe("/mail/folder?mailbox=m1&folder=f1&q=x");
    expect(listHref({ view: "folder", mailboxId: "m1", folder: "f1", q: "x", all: true })).toBe("/mail/folder?mailbox=m1&folder=f1&q=x&all=1");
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

describe("matchWords and markMatches", () => {
  it("takes bare words, phrases and subject: values; not negations or other operators", async () => {
    const { matchWords } = await import("./search");
    expect(matchWords('Pošta "weekly report" -spam from:ana subject:Ponudba is:unread x in:trash')).toEqual(["posta", "weekly", "report", "ponudba"]);
    expect(matchWords('subject:"Letni načrt"')).toEqual(["letni", "nacrt"]);
    expect(matchWords("")).toEqual([]);
  });

  it("marks word starts without regard to diacritics or case, keeping the original text", async () => {
    const { markMatches } = await import("./search");
    const parts = markMatches("Pošta za Ano: POSTAJA, kompost", ["posta"]);
    expect(parts.map((p) => p.text).join("")).toBe("Pošta za Ano: POSTAJA, kompost");
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(["Pošta", "POSTA"]);
    expect(markMatches("nič", [])).toEqual([{ text: "nič", hit: false }]);
    expect(markMatches("", ["a"])).toEqual([{ text: "", hit: false }]);
  });
});
