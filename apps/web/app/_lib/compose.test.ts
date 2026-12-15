import { describe, expect, it } from "vitest";
import type { MessageMeta } from "./api";
import { addRecipients, attachmentProblem, draftInput, isAddress, mergeAttachmentStates, isEmpty, parseRecipients, replyInit, replySubject, safeLink, textToHtml, unchanged, type ComposeFields } from "./compose";

describe("addresses", () => {
  it("accepts what the api accepts", () => {
    for (const ok of ["ana@primer.si", "a.b+c@sub.primer.si", "o'brien@primer.si", "žan@primer.si", "info@čokolada.si"]) expect(isAddress(ok), ok).toBe(true);
    for (const bad of ["ana", "ana@primer", "ana @primer.si", 'a"b@primer.si', "a,b@primer.si", "a:b@primer.si", "a<b@primer.si", "ana@@primer.si", "a\r\n@primer.si", "a..b@primer.si", "ana@primer.s"])
      expect(isAddress(bad), bad).toBe(false);
  });

  it("applies the isEmail rules the api adds to the pattern (review round 1)", () => {
    for (const bad of [".ana@primer.si", "ana.@primer.si", "ana@.primer.si", "ana@-primer.si", "ana@primer-.si", "ana@pri_mer.si", "ana@primer.c_m", "ana@primer.si1", "ana@primer.s1", `${"a".repeat(65)}@primer.si`, `ana@${"b".repeat(64)}.si`])
      expect(isAddress(bad), bad).toBe(false);
    for (const ok of ["ana@pri-mer.si", `${"a".repeat(64)}@primer.si`, "ana@xn--okolada-z2a.si"]) expect(isAddress(ok), ok).toBe(true);
  });

  it("caps names and marks recipients beyond the api's 100", () => {
    expect(parseRecipients(`${"N".repeat(300)} <ana@primer.si>`)[0]!.name).toHaveLength(200);
    const many = addRecipients([], Array.from({ length: 101 }, (_, i) => ({ name: null, address: `a${i}@primer.si`, valid: true })));
    expect(many.filter((r) => r.valid)).toHaveLength(100);
    expect(many.at(-1)!.valid).toBe(false);
  });

  it("parses typed and pasted lists, names with commas in quotes", () => {
    expect(parseRecipients('Ana Novak <ana@primer.si>, "Kos, Eva" <eva@primer.si>; marko@primer.si\nnapaka')).toEqual([
      { name: "Ana Novak", address: "ana@primer.si", valid: true },
      { name: "Kos, Eva", address: "eva@primer.si", valid: true },
      { name: null, address: "marko@primer.si", valid: true },
      { name: null, address: "napaka", valid: false },
    ]);
    expect(parseRecipients(" , ;")).toEqual([]);
  });
});

describe("subjects", () => {
  it("prefixes once, also over other clients' prefixes", () => {
    expect(replySubject("Termin")).toBe("Re: Termin");
    expect(replySubject("Re: Termin")).toBe("Re: Termin");
    expect(replySubject("Fwd: Termin")).toBe("Re: Termin");
    expect(replySubject(null)).toBe("Re:");
  });
});

const meta = (over: Partial<MessageMeta>): MessageMeta => ({
  id: "m1", threadId: "t1", from: { name: "Ana", address: "ana@primer.si" }, to: [{ name: "Jaz", address: "jaz@zgled.si" }], cc: [], bcc: [], replyTo: [],
  sentAt: null, receivedAt: "2026-11-27T10:00:00Z", seen: true, flagged: false, answered: false, draft: false, draftId: null, isSelf: false, ownCopy: false,
  snippet: null, bodyState: "fetched", hasRemoteImages: false, attachments: [], unsubscribe: null, ...over,
});
const quote = { header: "Ana je napisala:", body: { state: "fetched" as const, html: null, text: "Prva <vrstica>\nDruga\n\nNov odstavek", remoteImages: 0, truncated: false } };
const thread = { subject: "Termin", mailboxId: "mb1" };

describe("replyInit", () => {
  it("replies to Reply-To, else From; to one's own message goes to its recipients", () => {
    expect(replyInit("reply", meta({}), thread, ["jaz@zgled.si"], quote).to).toEqual([{ name: "Ana", address: "ana@primer.si", valid: true }]);
    expect(replyInit("reply", meta({ replyTo: [{ name: null, address: "pisarna@primer.si" }] }), thread, [], quote).to?.[0]?.address).toBe("pisarna@primer.si");
    expect(replyInit("reply", meta({ isSelf: true }), thread, ["jaz@zgled.si"], quote).to?.[0]?.address).toBe("jaz@zgled.si");
  });

  it("reply all leaves out own addresses and duplicates", () => {
    const m = meta({ to: [{ name: null, address: "JAZ@zgled.si" }, { name: null, address: "bor@primer.si" }], cc: [{ name: null, address: "ana@primer.si" }, { name: null, address: "cvet@primer.si" }] });
    const init = replyInit("replyAll", m, thread, ["jaz@zgled.si"], quote);
    expect(init.to?.map((r) => r.address)).toEqual(["ana@primer.si"]);
    expect(init.cc?.map((r) => r.address)).toEqual(["bor@primer.si", "cvet@primer.si"]);
    expect(init.replyToMessageId).toBe("m1");
  });

  it("the draft body links the answered message (the api derives In-Reply-To/References from it), never a forward", () => {
    const init = replyInit("reply", meta({}), thread, [], quote);
    const fields: ComposeFields = { mailboxId: init.mailboxId!, to: init.to!, cc: init.cc!, bcc: [], subject: init.subject!, html: init.html!, text: "", attachments: [], replyToMessageId: init.replyToMessageId ?? null, forwardOfMessageId: null };
    expect(draftInput(fields)).toMatchObject({ replyToMessageId: "m1", forwardOfMessageId: null, subject: "Re: Termin" });
  });

  it("quotes the text body escaped, keeps the thread's mailbox, never carries attachments", () => {
    const init = replyInit("reply", meta({ attachments: [{ id: "a1", filename: "x.pdf", mime: "application/pdf", size: 1, inline: false, contentId: null, downloadUrl: "", previewUrl: null, previewKind: null }] }), thread, [], quote);
    expect(init).toMatchObject({ mailboxId: "mb1", subject: "Re: Termin", replyToMessageId: "m1" });
    expect(Object.keys(init)).not.toContain("attachments");
    // Gmail's structure (TASK-068): the attribution in gmail_attr, the message in blockquote.gmail_quote.
    expect(init.html).toBe('<p></p><div class="gmail_quote"><div class="gmail_attr">Ana je napisala:</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><p>Prva &lt;vrstica&gt;<br>Druga</p><p>Nov odstavek</p></blockquote></div>');
    const html = { ...quote, body: { ...quote.body, html: '<p>A</p><p><img src="x"></p><p> </p><p>B</p>', text: null } };
    expect(replyInit("reply", meta({}), thread, [], html).html).toBe('<p></p><div class="gmail_quote"><div class="gmail_attr">Ana je napisala:</div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><p>A</p><p>B</p></blockquote></div>');
    expect(replyInit("reply", meta({}), thread, [], { header: "<Ana> & co", body: null }).html).toContain('<div class="gmail_attr">&lt;Ana&gt; &amp; co</div>');
  });
});

describe("forwarded attachments", () => {
  const att = (id: string, state: "pending" | "ready" | "failed", size = 10) => ({ id, filename: `${id}.pdf`, mime: "application/pdf", size, state, errorCode: state === "failed" ? "unavailable" : null, inline: false });
  it("pending first, then failed, then too large together", () => {
    expect(attachmentProblem([])).toBeNull();
    expect(attachmentProblem([att("a", "ready"), att("b", "pending"), att("c", "failed")])).toBe("pending");
    expect(attachmentProblem([att("a", "ready"), att("c", "failed")])).toBe("failed");
    expect(attachmentProblem([att("a", "ready", 20 * 1024 * 1024), att("b", "ready", 5 * 1024 * 1024)])).toBeNull();
    expect(attachmentProblem([att("a", "ready", 20 * 1024 * 1024), att("b", "ready", 5 * 1024 * 1024 + 1)])).toBe("tooLarge");
  });
  it("merges newer states into the user's list, never adding back what the user removed", () => {
    const mine = [att("a", "pending"), att("b", "pending")];
    expect(mergeAttachmentStates(mine, [att("a", "pending"), att("b", "pending")])).toBe(mine);
    const next = mergeAttachmentStates(mine, [att("a", "ready", 7), att("b", "failed"), att("c", "ready")]);
    expect(next.map((x) => [x.id, x.state, x.size])).toEqual([["a", "ready", 7], ["b", "failed", 10]]);
  });
});

describe("draft body", () => {
  const fields: ComposeFields = {
    mailboxId: "mb1", to: [{ name: "Ana", address: "ana@primer.si", valid: true }, { name: null, address: "napaka", valid: false }], cc: [], bcc: [],
    subject: "", html: "<p></p>", text: "", attachments: [], replyToMessageId: null, forwardOfMessageId: null,
  };
  it("sends only valid recipients and attachment ids", () => {
    const input = draftInput({ ...fields, attachments: [{ id: "u1", filename: "a.pdf", mime: "application/pdf", size: 1, state: "ready", errorCode: null, inline: false }] });
    expect(input.to).toEqual([{ name: "Ana", address: "ana@primer.si" }]);
    expect(input.attachmentIds).toEqual(["u1"]);
  });
  it("an untouched message is empty", () => {
    expect(isEmpty({ ...fields, to: [] })).toBe(true);
    expect(isEmpty({ ...fields, to: [], text: "  x" })).toBe(false);
    expect(isEmpty({ ...fields, to: [], text: "Eva Zgled" }, "Eva Zgled")).toBe(true); // only the signature
  });
  it("text becomes escaped paragraphs", () => {
    expect(textToHtml("a & b\r\nc")).toBe("<p>a &amp; b<br>c</p>");
  });
});

describe("safeLink", () => {
  it("allows web and mail links only", () => {
    expect(safeLink("primer.si/a")).toBe("https://primer.si/a");
    expect(safeLink("ana@primer.si")).toBe("mailto:ana@primer.si");
    expect(safeLink("http://primer.si")).toBe("http://primer.si/");
    expect(safeLink("javascript:alert(1)")).toBeNull();
    expect(safeLink("data:text/html,x")).toBeNull();
    expect(safeLink(" ")).toBeNull();
    expect(safeLink("/pot")).toBeNull();
    expect(safeLink("mailto:napaka")).toBeNull();
  });
});

describe("unchanged (TASK-018f)", () => {
  const start: ComposeFields = {
    mailboxId: "mb",
    to: [{ name: "Bor", address: "bor@primer.si", valid: true }],
    cc: [],
    bcc: [],
    subject: "Re: Termin",
    html: "<p></p><blockquote><p>Predlagam torek.</p></blockquote>",
    text: "\n\nDne 1. dec. 2026 je Bor napisal:\n\nPredlagam torek.",
    attachments: [],
    replyToMessageId: "m1",
    forwardOfMessageId: null,
  };
  it("a reply with only its prefilled fields is unchanged, whitespace and address case aside", () => {
    expect(unchanged(start, start)).toBe(true);
    expect(unchanged({ ...start, text: `${start.text}  \n`, to: [{ name: null, address: "BOR@primer.si", valid: true }] }, start)).toBe(true);
    expect(unchanged({ ...start, mailboxId: "other" }, start)).toBe(true); // Od alone writes nothing
  });
  it("anything the user wrote or added counts", () => {
    expect(unchanged({ ...start, text: `x${start.text}` }, start)).toBe(false);
    expect(unchanged({ ...start, subject: "Re: Termin – potrditev" }, start)).toBe(false);
    expect(unchanged({ ...start, to: [] }, start)).toBe(false);
    expect(unchanged({ ...start, cc: [{ name: null, address: "eva@primer.si", valid: true }] }, start)).toBe(false);
    expect(unchanged({ ...start, attachments: [{ id: "u1" } as ComposeFields["attachments"][number]] }, start)).toBe(false);
  });
});
