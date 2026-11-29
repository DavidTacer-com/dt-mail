import { describe, expect, it } from "vitest";
import { isIsoDate, isTimeZone, MAX_TERMS, parseSearchQuery, startOfDay, toTsQuery, tsLiteral, type SearchTerm } from "./query.js";

// TASK-020: the operator parser (pure). Synthetic words only.

const word = (value: string, extra: Partial<Extract<SearchTerm, { kind: "text" }>> = {}): SearchTerm => ({
  kind: "text",
  field: "any",
  value,
  phrase: false,
  prefix: false,
  negated: false,
  ...extra,
});

describe("parseSearchQuery", () => {
  it("returns nothing for empty and blank queries", () => {
    expect(parseSearchQuery("")).toEqual([]);
    expect(parseSearchQuery("   \t ")).toEqual([]);
    // A lone "-" is a word without lexemes: to_tsquery drops it.
    expect(parseSearchQuery("-")).toEqual([word("-", { prefix: true })]);
    expect(parseSearchQuery('""')).toEqual([]);
  });

  it("reads words; only the last one matches as a prefix", () => {
    expect(parseSearchQuery("alpha beta")).toEqual([word("alpha"), word("beta", { prefix: true })]);
    expect(parseSearchQuery("  pošta  ")).toEqual([word("pošta", { prefix: true })]);
  });

  it("reads quoted phrases, also unclosed ones, never as a prefix", () => {
    expect(parseSearchQuery('"weekly report" x')).toEqual([word("weekly report", { phrase: true }), word("x", { prefix: true })]);
    expect(parseSearchQuery('x "weekly rep')).toEqual([word("x"), word("weekly rep", { phrase: true })]);
    expect(parseSearchQuery('ab"cd"')).toEqual([word("ab"), word("cd", { phrase: true })]);
  });

  it("negates words, phrases and operators; a negated last word is not a prefix", () => {
    expect(parseSearchQuery('-spam -"big sale" -is:unread -from:ana -in:trash')).toEqual([
      word("spam", { negated: true }),
      word("big sale", { negated: true, phrase: true }),
      { kind: "unread", negated: true },
      word("ana", { field: "from", negated: true }),
      { kind: "in", folder: "trash", negated: true },
    ]);
    expect(parseSearchQuery("a-b")).toEqual([word("a-b", { prefix: true })]);
    expect(parseSearchQuery("x - y")).toEqual([word("x"), word("-"), word("y", { prefix: true })]);
  });

  it("reads from:, to: and subject: with plain and quoted values", () => {
    expect(parseSearchQuery("from:ana.novak@primer.test")).toEqual([word("ana.novak@primer.test", { field: "from", prefix: true })]);
    expect(parseSearchQuery('to:"Ana Novak" subject:report')).toEqual([
      word("Ana Novak", { field: "to", phrase: true }),
      word("report", { field: "subject", prefix: true }),
    ]);
    expect(parseSearchQuery("FROM:ana Subject:x")).toEqual([word("ana", { field: "from" }), word("x", { field: "subject", prefix: true })]);
  });

  it("reads flags and folders, case-insensitively", () => {
    expect(parseSearchQuery("has:attachment is:unread IS:STARRED")).toEqual([
      { kind: "has_attachment", negated: false },
      { kind: "unread", negated: false },
      { kind: "starred", negated: false },
    ]);
    for (const folder of ["inbox", "sent", "drafts", "archive", "trash", "spam"] as const) {
      expect(parseSearchQuery(`in:${folder}`)).toEqual([{ kind: "in", folder, negated: false }]);
    }
    expect(parseSearchQuery("in:Inbox")).toEqual([{ kind: "in", folder: "inbox", negated: false }]);
  });

  it("reads before: and after: with real dates only", () => {
    expect(parseSearchQuery("after:2026-11-01 before:2026-12-01")).toEqual([
      { kind: "after", date: "2026-11-01", negated: false },
      { kind: "before", date: "2026-12-01", negated: false },
    ]);
    expect(parseSearchQuery("before:2026-02-30")).toEqual([word("before:2026-02-30", { prefix: true })]);
    expect(parseSearchQuery("after:2026/11/01")).toEqual([word("after:2026/11/01", { prefix: true })]);
  });

  it("treats unknown operators and values as text", () => {
    expect(parseSearchQuery("label:work is:important has:pdf in:work")).toEqual([word("label:work"), word("is:important"), word("has:pdf"), word("in:work", { prefix: true })]);
    expect(parseSearchQuery("-cc:ana")).toEqual([word("cc:ana", { negated: true })]);
    expect(parseSearchQuery("http://x.test/a")).toEqual([word("http://x.test/a", { prefix: true })]);
    expect(parseSearchQuery(":x")).toEqual([word(":x", { prefix: true })]);
  });

  it("ignores an operator without a value (being typed), and then the word before it is complete", () => {
    expect(parseSearchQuery("ana from:")).toEqual([word("ana")]);
    expect(parseSearchQuery("ana is:")).toEqual([word("ana")]);
    expect(parseSearchQuery('from:""')).toEqual([]);
  });

  it(`keeps at most ${MAX_TERMS} terms`, () => {
    const many = Array.from({ length: MAX_TERMS + 5 }, (_, i) => `w${i}`).join(" ");
    const terms = parseSearchQuery(many);
    expect(terms).toHaveLength(MAX_TERMS);
    // The cut-off term was not the last one typed: no prefix.
    expect(terms.some((t) => t.kind === "text" && t.prefix)).toBe(false);
    expect(parseSearchQuery(Array.from({ length: MAX_TERMS }, (_, i) => `w${i}`).join(" ")).at(-1)).toEqual(word(`w${MAX_TERMS - 1}`, { prefix: true }));
  });
});

describe("toTsQuery", () => {
  it("is null without text terms", () => {
    expect(toTsQuery([])).toBeNull();
    expect(toTsQuery(parseSearchQuery("is:unread in:inbox"))).toBeNull();
  });

  it("joins terms with AND, labels weights, prefix and negation", () => {
    expect(toTsQuery(parseSearchQuery('alpha -beta "gamma delta" subject:x from:y to:z'))).toBe("'alpha' & !'beta' & 'gamma delta' & 'x':A & 'y':B & 'z':*C");
    expect(toTsQuery(parseSearchQuery("from:ana"))).toBe("'ana':*B");
  });

  it("quotes every value so input cannot change the syntax", () => {
    expect(tsLiteral("it's")).toBe("'it''s'");
    expect(tsLiteral("a\\'b")).toBe("'a\\\\''b'");
    expect(toTsQuery(parseSearchQuery("x' | 'y"))).toBe("'x''' & '|' & '''y':*");
  });
});

describe("dates and time zones", () => {
  it("validates calendar dates", () => {
    expect(isIsoDate("2026-11-29")).toBe(true);
    expect(isIsoDate("2024-02-29")).toBe(true);
    expect(isIsoDate("2026-02-29")).toBe(false);
    expect(isIsoDate("2026-13-01")).toBe(false);
    expect(isIsoDate("1969-12-31")).toBe(false);
    expect(isIsoDate("26-11-29")).toBe(false);
  });

  it("starts a day at local midnight, across DST changes", () => {
    expect(startOfDay("2026-11-29", "UTC").toISOString()).toBe("2026-11-29T00:00:00.000Z");
    expect(startOfDay("2026-11-29", "Europe/Ljubljana").toISOString()).toBe("2026-11-28T23:00:00.000Z");
    expect(startOfDay("2026-07-01", "Europe/Ljubljana").toISOString()).toBe("2026-06-30T22:00:00.000Z");
    // The days of the switch (last Sunday of March and of October 2026).
    expect(startOfDay("2026-03-29", "Europe/Ljubljana").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    expect(startOfDay("2026-10-25", "Europe/Ljubljana").toISOString()).toBe("2026-10-24T22:00:00.000Z");
    expect(startOfDay("2026-11-29", "America/New_York").toISOString()).toBe("2026-11-29T05:00:00.000Z");
  });

  it("accepts only time zones Intl knows", () => {
    expect(isTimeZone("Europe/Ljubljana")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Mars/Olympus")).toBe(false);
    expect(isTimeZone("Europe/Ljubljana; drop")).toBe(false);
    expect(isTimeZone("")).toBe(false);
  });
});
