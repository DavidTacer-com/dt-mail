import { describe, expect, it } from "vitest";
import { normalizeSubject } from "./subject.js";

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
  ])("%j → %j", (input, expected) => {
    expect(normalizeSubject(input)).toBe(expected);
  });
});
