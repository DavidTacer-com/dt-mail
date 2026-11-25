import { describe, expect, it } from "vitest";
import { normalizeEmailAddress } from "./email.js";

describe("normalizeEmailAddress", () => {
  it("keeps a valid lower-case address unchanged", () => {
    expect(normalizeEmailAddress("ana@example.com")).toBe("ana@example.com");
  });

  it("lower-cases the domain part", () => {
    expect(normalizeEmailAddress("ana@Example.COM")).toBe("ana@example.com");
  });

  it("keeps the case of the local part", () => {
    expect(normalizeEmailAddress("Ana.Novak@EXAMPLE.com")).toBe("Ana.Novak@example.com");
  });

  it("trims surrounding whitespace", () => {
    expect(normalizeEmailAddress("  ana@example.com \n")).toBe("ana@example.com");
  });

  it.each([
    ["empty string", ""],
    ["whitespace only", "   "],
    ["no @", "ana.example.com"],
    ["two @", "ana@x@example.com"],
    ["empty local part", "@example.com"],
    ["empty domain part", "ana@"],
  ])("returns null for %s", (_label, input) => {
    expect(normalizeEmailAddress(input)).toBeNull();
  });
});
