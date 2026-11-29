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

  it("asks before deleting forever in the right Slovenian case and number (TASK-023-1)", async () => {
    const { tn } = await import("./index.js");
    expect([1, 2, 3, 4, 5, 102].map((n) => tn("sl", "deleteForever.title", n))).toEqual([
      "Trajno izbrišem 1 pogovor?", "Trajno izbrišem 2 pogovora?", "Trajno izbrišem 3 pogovore?",
      "Trajno izbrišem 4 pogovore?", "Trajno izbrišem 5 pogovorov?", "Trajno izbrišem 102 pogovora?",
    ]);
    expect([1, 3].map((n) => tn("en", "deleteForever.title", n))).toEqual(["Delete 1 conversation forever?", "Delete 3 conversations forever?"]);
    expect([1, 2, 3, 12].map((n) => tn("sl", "trash.empty.bodyCount", n).split(",")[0])).toEqual([
      "1 sporočilo bo trajno izbrisano", "2 sporočili bosta trajno izbrisani", "3 sporočila bodo trajno izbrisana", "12 sporočil bo trajno izbrisanih",
    ]);
    expect([1, 2, 4, 5].map((n) => tn("sl", "trash.count", n))).toEqual([
      "V smetnjaku je 1 sporočilo.", "V smetnjaku sta 2 sporočili.", "V smetnjaku so 4 sporočila.", "V smetnjaku je 5 sporočil.",
    ]);
    expect(tn("en", "trash.countAll", 1)).toBe("There is 1 message in Trash across all mailboxes.");
  });

  it("fills parameters and leaves unknown ones visible", async () => {
    const { t } = await import("./index.js");
    expect(t("sl", "shell.synced", { time: "pred 1 min" })).toBe("Sinhronizirano pred 1 min");
    expect(t("en", "shell.synced")).toBe("Synced {time}");
  });
});
