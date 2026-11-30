import { describe, expect, it } from "vitest";
import { moveActive, suggestionRecipient, suggestLimit, suggestQuery, visibleSuggestions } from "./suggest";

const s = (address: string, name: string | null = null) => ({ address, name });
const r = (address: string) => ({ name: null, address, valid: true });

describe("suggestQuery", () => {
  it("is the trimmed text from one character on", () => {
    expect(suggestQuery("a")).toBe("a");
    expect(suggestQuery("  zan ")).toBe("zan");
    expect(suggestQuery("ana n")).toBe("ana n");
  });
  it("is null for nothing or for an entry that commits as typed", () => {
    expect(suggestQuery("")).toBeNull();
    expect(suggestQuery("   ")).toBeNull();
    expect(suggestQuery("Ana <ana@example.test")).toBeNull();
    expect(suggestQuery("a@example.test, b")).toBeNull();
    expect(suggestQuery("a;b")).toBeNull();
  });
  it("is cut to the api's limit", () => expect(suggestQuery("a".repeat(300))).toHaveLength(200));
});

describe("suggestLimit", () => {
  it("asks for what is hidden as well, up to 20", () => {
    expect(suggestLimit(0)).toBe(8);
    expect(suggestLimit(5)).toBe(13);
    expect(suggestLimit(40)).toBe(20);
  });
});

describe("visibleSuggestions", () => {
  it("hides recipients already added (any case) and shows at most 8", () => {
    const many = Array.from({ length: 12 }, (_, i) => s(`p${i}@example.test`));
    expect(visibleSuggestions(many, [r("P0@Example.test"), r("p3@example.test")]).map((x) => x.address)).toEqual([1, 2, 4, 5, 6, 7, 8, 9].map((i) => `p${i}@example.test`));
    expect(visibleSuggestions([s("a@example.test")], [r("a@example.test")])).toEqual([]);
  });
  it("keeps the order and the names", () => expect(visibleSuggestions([s("b@example.test", "B"), s("a@example.test")], [])).toEqual([s("b@example.test", "B"), s("a@example.test")]));
});

describe("moveActive", () => {
  it("steps down and up and wraps", () => {
    expect(moveActive(-1, "ArrowDown", 3)).toBe(0);
    expect(moveActive(0, "ArrowDown", 3)).toBe(1);
    expect(moveActive(2, "ArrowDown", 3)).toBe(0);
    expect(moveActive(-1, "ArrowUp", 3)).toBe(2);
    expect(moveActive(0, "ArrowUp", 3)).toBe(2);
    expect(moveActive(2, "ArrowUp", 3)).toBe(1);
  });
  it("is -1 for an empty list", () => expect(moveActive(0, "ArrowDown", 0)).toBe(-1));
});

describe("suggestionRecipient", () => {
  it("is a valid recipient with the name", () => expect(suggestionRecipient(s("a@example.test", "Ana"))).toEqual({ name: "Ana", address: "a@example.test", valid: true }));
});
