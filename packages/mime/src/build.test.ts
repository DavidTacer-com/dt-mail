import { simpleParser } from "mailparser";
import { describe, expect, it } from "vitest";
import { buildMessage, draftMessageId, MimeBuildError, type MimeMessageInput } from "./build.js";

const base: MimeMessageInput = {
  from: { name: "Ana Novak", address: "ana@dt-mail.test" },
  to: [{ name: "Bob Ž", address: "bob@dt-mail.test" }],
  cc: [],
  bcc: [{ name: null, address: "hidden@dt-mail.test" }],
  subject: "Pozdrav čez",
  html: "<p>Hi <b>there</b></p>",
  text: "Hi there",
  attachments: [{ filename: "poročilo.pdf", mime: "application/pdf", content: Buffer.from("%PDF-1.4 synthetic") }],
  messageId: draftMessageId("0b9e7c1e-0000-4000-8000-000000000001", 3, "ana@dt-mail.test"),
  inReplyTo: "orig@dt-mail.test",
  references: ["root@dt-mail.test", "orig@dt-mail.test"],
  date: new Date("2026-11-27T10:00:00Z"),
  keepBcc: true,
  headers: { "X-DT-Draft-Id": "0b9e7c1e-0000-4000-8000-000000000001" },
};

describe("buildMessage", () => {
  it("round-trips through a parser: addresses, subject, bodies, attachment, threading headers", async () => {
    const raw = await buildMessage(base);
    const m = await simpleParser(raw);
    expect(m.from?.text).toBe('"Ana Novak" <ana@dt-mail.test>');
    expect(m.subject).toBe("Pozdrav čez");
    expect(m.text?.trim()).toBe("Hi there");
    expect(m.html).toContain("<b>there</b>");
    expect(m.messageId).toBe("<dt-draft.0b9e7c1e-0000-4000-8000-000000000001.3@dt-mail.test>");
    expect(m.inReplyTo).toBe("<orig@dt-mail.test>");
    expect(m.references).toEqual(["<root@dt-mail.test>", "<orig@dt-mail.test>"]);
    expect(m.headers.get("x-dt-draft-id")).toBe("0b9e7c1e-0000-4000-8000-000000000001");
    expect(m.attachments.map((a) => [a.filename, a.contentType, a.content.toString()])).toEqual([["poročilo.pdf", "application/pdf", "%PDF-1.4 synthetic"]]);
    expect(raw.toString("latin1")).toMatch(/\r\n/);
  });

  it("adds an iMIP calendar as a text/calendar; method=REPLY alternative and an invite.ics attachment (TASK-063)", async () => {
    const ics = "BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nBEGIN:VEVENT\r\nUID:u@dt-mail.test\r\nSUMMARY:Sestanek čez\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
    const raw = await buildMessage({ ...base, html: "", attachments: [], calendar: { method: "REPLY", content: ics } });
    const text = raw.toString("latin1");
    expect(text).toMatch(/Content-Type: multipart\/alternative/);
    expect(text).toMatch(/Content-Type: text\/calendar; charset=utf-8; method=REPLY/i);
    const m = await simpleParser(raw);
    expect(m.text?.trim()).toBe("Hi there");
    const parts = m.attachments.map((a) => [a.contentType, a.content.toString("utf8")]);
    expect(parts).toContainEqual(["text/calendar", ics]);
    expect(m.attachments.some((a) => a.filename === "invite.ics")).toBe(true);
  });

  it("keeps Bcc for drafts only", async () => {
    expect((await simpleParser(await buildMessage(base))).bcc).toBeDefined();
    const send = await buildMessage({ ...base, keepBcc: false });
    expect(send.toString("latin1")).not.toMatch(/^bcc:/im);
    expect(send.toString("latin1")).not.toContain("hidden@dt-mail.test");
  });

  it("refuses line breaks and bad ids instead of building extra headers", async () => {
    for (const bad of [
      { ...base, subject: "a\r\nBcc: evil@x.test" },
      { ...base, to: [{ name: "x\nBcc: evil@x.test", address: "a@b.test" }] },
      { ...base, to: [{ name: null, address: "a@b.test\r\nX: y" }] },
      { ...base, messageId: "no-at-sign" },
      { ...base, inReplyTo: "a b@c" },
      { ...base, headers: { "Bcc": "evil@x.test" } },
      { ...base, headers: { "X-Ok": "v\r\nBcc: evil@x.test" } },
    ]) {
      await expect(buildMessage(bad)).rejects.toThrow(MimeBuildError);
    }
  });

  it("an automatic reply carries Auto-Submitted (RFC 3834); other non-X headers stay refused", async () => {
    const raw = await buildMessage({ ...base, headers: { "Auto-Submitted": "auto-replied", "X-Auto-Response-Suppress": "All" } });
    expect(raw.toString("latin1")).toMatch(/^Auto-Submitted: auto-replied\r$/m);
    await expect(buildMessage({ ...base, headers: { "Auto-Submitted": "auto-replied\r\nBcc: evil@x.test" } })).rejects.toThrow(MimeBuildError);
    await expect(buildMessage({ ...base, headers: { "Precedence": "bulk" } })).rejects.toThrow(MimeBuildError);
  });

  it("an attachment with a cid is an inline part of the HTML (multipart/related); a bad cid is refused", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const raw = await buildMessage({ ...base, html: '<p>x</p><img src="cid:logo@dt-mail.test">', attachments: [...base.attachments, { filename: "logo.png", mime: "image/png", content: png, cid: "logo@dt-mail.test" }] });
    expect(raw.toString("latin1")).toMatch(/content-type: multipart\/related/i);
    const m = await simpleParser(raw, { skipImageLinks: true });
    expect(m.attachments.map((a) => [a.filename, a.contentDisposition, a.contentId ?? null]).sort()).toEqual([
      ["logo.png", "inline", "<logo@dt-mail.test>"],
      ["poročilo.pdf", "attachment", null],
    ]);
    for (const cid of ["a\r\nX: y", "<a@b>", "a b"]) await expect(buildMessage({ ...base, attachments: [{ filename: "x.png", mime: "image/png", content: png, cid }] })).rejects.toThrow(MimeBuildError);
  });

  it("never reads files or URLs given as attachment content", async () => {
    const raw = await buildMessage({ ...base, attachments: [{ filename: "x", mime: "text/plain", content: Buffer.from("/etc/passwd") }] });
    expect(raw.toString()).not.toContain("root:");
  });
});
