import { describe, expect, it } from "vitest";
import { cleanFolderName, FOLDER_NAME_MAX, folderNameIssue, folderNameKey } from "./folder-name.js";

describe("folderNameIssue", () => {
  it("accepts ordinary names, Slovenian letters and spaces inside", () => {
    expect(folderNameIssue("Računi 2026", "/")).toBeNull();
    expect(folderNameIssue("  Projekti  ", ".")).toBeNull();
    expect(folderNameIssue("a".repeat(FOLDER_NAME_MAX), "/")).toBeNull();
    // Counted in characters, not UTF-16 units.
    expect(folderNameIssue("😀".repeat(FOLDER_NAME_MAX), "/")).toBeNull();
  });
  it("refuses blank, too long, the delimiter, wildcards and control characters", () => {
    expect(folderNameIssue("   ", "/")).toBe("blank");
    expect(folderNameIssue("a".repeat(FOLDER_NAME_MAX + 1), "/")).toBe("too_long");
    expect(folderNameIssue("a/b", "/")).toBe("delimiter");
    expect(folderNameIssue("a.b", ".")).toBe("delimiter");
    // Another server's delimiter is an ordinary character here.
    expect(folderNameIssue("a.b", "/")).toBeNull();
    expect(folderNameIssue("50%", "/")).toBe("invalid_character");
    expect(folderNameIssue("a*", null)).toBe("invalid_character");
    expect(folderNameIssue("a\tb", "/")).toBe("invalid_character");
  });
  it("reserves INBOX at the top level only, in any case", () => {
    expect(folderNameIssue("inbox", "/", true)).toBe("reserved");
    expect(folderNameIssue("Inbox", "/", false)).toBeNull();
    expect(folderNameIssue("..", "/")).toBe("reserved");
  });
});

describe("cleanFolderName / folderNameKey", () => {
  it("trims, composes to NFC and folds case for duplicates", () => {
    expect(cleanFolderName("  Računi ")).toBe("Računi");
    expect(folderNameKey("RAČUNI")).toBe(folderNameKey(" računi"));
  });
});
