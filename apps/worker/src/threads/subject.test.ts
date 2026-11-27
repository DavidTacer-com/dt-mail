import { describe, expect, it } from "vitest";
import { isReplySubject, MAX_SUBJECT_BYTES, normalizeSubject } from "./subject.js";

describe("normalizeSubject", () => {
  it.each([
    ["Room booking", "room booking"],
    ["Re: Room booking", "room booking"],
    ["RE: Fwd: re:  Room   booking ", "room booking"],
    ["Odg: Odg: Sestanek", "sestanek"],
    ["AW: WG: Termin", "termin"],
    ["Re[2]: Plan", "plan"],
    ["[dt-list] Re: [dt-list] Release", "release"],
    ["SV: VS: Möte", "möte"],
    ["Fw: ", ""],
    [null, ""],
    ["Reply all", "reply all"],
    ["Re:Read me", "read me"],
    ["Odp: Ynt: Spotkanie", "spotkanie"],
  ])("%j → %j", (input, expected) => {
    expect(normalizeSubject(input)).toBe(expected);
  });
});

describe("subject limits and reply detection", () => {
  it("caps the key at 500 UTF-8 bytes without splitting a character", () => {
    const s = normalizeSubject("漢".repeat(1000));
    expect(Buffer.byteLength(s, "utf8")).toBeLessThanOrEqual(MAX_SUBJECT_BYTES);
    expect(s).toMatch(/^漢+$/);
  });
  it.each([
    ["Re: x", true],
    ["[list] Fwd: x", true],
    ["Odg: x", true],
    ["Invoice", false],
    ["Reply all", false],
    ["", false],
  ])("isReplySubject(%j) = %s", (input, expected) => {
    expect(isReplySubject(input)).toBe(expected);
  });
});
