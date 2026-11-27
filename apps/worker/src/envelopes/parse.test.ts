import type { FetchMessageObject, MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { envelopeRow, hasAttachment, identityKey, normalizeMessageId, parseReferences } from "./parse.js";

describe("normalizeMessageId", () => {
  it.each([
    ["<a.b@host.test>", "a.b@host.test"],
    ["  <x@y>  ", "x@y"],
    ["bare@host.test", "bare@host.test"],
    ["", null],
    [undefined, null],
    ["<>", null],
    ["two words", null],
    [`<${"a".repeat(999)}@h>`, null],
  ])("%j → %j", (input, expected) => {
    expect(normalizeMessageId(input)).toBe(expected);
  });
});

describe("parseReferences", () => {
  it("unfolds, keeps order, drops duplicates and garbage", () => {
    const header = "References: <one@h>\r\n <two@h>\t<one@h>\r\n\t<three@h> junk\r\n\r\n";
    expect(parseReferences(header)).toEqual(["one@h", "two@h", "three@h"]);
  });
  it("is empty without the header", () => {
    expect(parseReferences("\r\n")).toEqual([]);
  });
  it("keeps the newest 100 of a huge chain", () => {
    const ids = Array.from({ length: 150 }, (_, i) => `<r${i}@h>`).join(" ");
    const out = parseReferences(`References: ${ids}`);
    expect(out).toHaveLength(100);
    expect(out[0]).toBe("r50@h");
    expect(out[99]).toBe("r149@h");
  });
});

const leaf = (type: string, extra: Partial<MessageStructureObject> = {}): MessageStructureObject => ({ type, ...extra });

describe("hasAttachment", () => {
  it.each([
    ["plain text", leaf("text/plain"), false],
    ["alternative text + html", leaf("multipart/alternative", { childNodes: [leaf("text/plain"), leaf("text/html")] }), false],
    ["inline image with Content-ID", leaf("multipart/related", { childNodes: [leaf("text/html"), leaf("image/png", { id: "<p@h>", disposition: "inline", dispositionParameters: { filename: "p.png" } })] }), false],
    ["CSV attachment", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("text/csv", { disposition: "attachment", parameters: { name: "o.csv" } })] }), true],
    ["named text part without disposition", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("text/plain", { parameters: { name: "notes.txt" } })] }), true],
    ["PDF without disposition", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("application/pdf")] }), true],
    ["forwarded message", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("message/rfc822")] }), true],
    ["no structure", undefined, false],
  ])("%s → %s", (_label, node, expected) => {
    expect(hasAttachment(node)).toBe(expected);
  });
});

describe("identityKey", () => {
  const from = [{ name: "", address: "a@h" }];
  it("uses the Message-ID", () => {
    expect(identityKey("x@h", null, from, "s", 10)).toBe("m:x@h");
  });
  it("falls back to a stable hash of date, sender, subject and size", () => {
    const d = new Date("2026-11-01T10:00:00Z");
    const k = identityKey(null, d, from, "s", 10);
    expect(k).toMatch(/^h:[0-9a-f]{64}$/);
    expect(identityKey(null, d, from, "s", 10)).toBe(k);
    expect(identityKey(null, d, from, "s", 11)).not.toBe(k);
  });
});

describe("envelopeRow", () => {
  const base: FetchMessageObject = {
    seq: 1,
    uid: 42,
    modseq: 7n,
    size: 1234,
    flags: new Set(["\\Seen", "\\Answered", "$Forwarded", "\\Recent"]),
    internalDate: new Date("2026-11-02T08:00:00Z"),
    envelope: {
      date: new Date("2026-11-02T07:59:00Z"),
      subject: "Hello",
      messageId: "<m1@h>",
      inReplyTo: "<m0@h>",
      from: [{ name: "Ana", address: "Ana@H.test" }],
      to: [{ address: "b@h.test" }],
    },
    headers: Buffer.from("References: <m-1@h> <m0@h>\r\n\r\n"),
  };

  it("maps envelope, flags and keywords", () => {
    expect(envelopeRow(base)).toMatchObject({
      uid: 42,
      modseq: "7",
      identityKey: "m:m1@h",
      inReplyTo: "m0@h",
      references: ["m-1@h", "m0@h"],
      subject: "Hello",
      from: [{ name: "Ana", address: "ana@h.test" }],
      to: [{ name: "", address: "b@h.test" }],
      cc: [],
      seen: true,
      answered: true,
      flagged: false,
      draft: false,
      keywords: ["$Forwarded"],
      size: 1234,
    });
  });

  it("survives a message without envelope data or dates", () => {
    const row = envelopeRow({ seq: 1, uid: 1, envelope: { date: "not a date" } });
    expect(row).toMatchObject({ subject: null, sentAt: null, receivedAt: new Date(0), size: 0, modseq: null });
    expect(row.identityKey).toMatch(/^h:/);
  });
});
