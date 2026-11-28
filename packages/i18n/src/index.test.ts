import { describe, expect, it } from "vitest";
import en from "./en.json" with { type: "json" };
import sl from "./sl.json" with { type: "json" };
import { t } from "./index.js";

describe("i18n catalogues", () => {
  it("sl and en have the same key set", () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(sl).sort());
  });

  it("t() returns the string for the requested locale", () => {
    expect(t("sl", "app.tagline")).toBe("Vsa pošta na enem mestu.");
    expect(t("en", "app.tagline")).toBe("All your mail in one place.");
  });
});

describe("plurals and parameters", () => {
  it("uses the four Slovenian plural forms", async () => {
    const { tn } = await import("./index.js");
    expect([1, 2, 3, 4, 5, 101, 102, 0].map((n) => tn("sl", "list.unread", n))).toEqual([
      "1 neprebrano", "2 neprebrani", "3 neprebrana", "4 neprebrana", "5 neprebranih",
      "101 neprebrano", "102 neprebrani", "0 neprebranih",
    ]);
    expect(tn("en", "list.unread", 1)).toBe("1 unread");
  });

  it("fills parameters and leaves unknown ones visible", async () => {
    const { t } = await import("./index.js");
    expect(t("sl", "shell.synced", { time: "pred 1 min" })).toBe("Sinhronizirano pred 1 min");
    expect(t("en", "shell.synced")).toBe("Synced {time}");
  });
});
