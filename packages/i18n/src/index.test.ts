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
