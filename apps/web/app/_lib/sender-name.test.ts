import { describe, expect, it } from "vitest";
import { senderLabel, senderNameInput } from "./sender-name";

describe("senderNameInput", () => {
  it("trims, clears when empty, refuses control characters and over-long names", () => {
    expect(senderNameInput("  Tacer Šimić ")).toBe("Tacer Šimić");
    expect(senderNameInput("")).toBeNull();
    expect(senderNameInput("   ")).toBeNull();
    expect(senderNameInput("A\r\nBcc: x@y.test")).toBe("invalid");
    expect(senderNameInput("A\tB")).toBe("invalid");
    expect(senderNameInput("A\u2028B")).toBe("invalid");
    expect(senderNameInput("a".repeat(200))).toBe("a".repeat(200));
    expect(senderNameInput("a".repeat(201))).toBe("invalid");
  });
});

describe("senderLabel", () => {
  it("name with the address, or the address alone", () => {
    expect(senderLabel({ displayName: "PetPrep", address: "info@primer.si" })).toBe("PetPrep <info@primer.si>");
    expect(senderLabel({ displayName: null, address: "info@primer.si" })).toBe("info@primer.si");
  });
});
