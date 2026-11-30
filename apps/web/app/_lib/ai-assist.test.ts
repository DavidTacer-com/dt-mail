import { describe, expect, it } from "vitest";
import { assistErrorKey, createSseParser, fixInSettings, summaryLines, textToParagraphs, type SseEvent } from "./ai-assist";
import { ApiError } from "./api/types";

describe("createSseParser", () => {
  it("parses events split across chunks and skips heartbeats", () => {
    const got: SseEvent[] = [];
    const push = createSseParser((e) => got.push(e));
    push('event: delta\ndata: {"text":"Po');
    push('zdrav"}\n\n: ping\n\nevent: done\r\ndata: {"stopReason":"end"}\r\n\r\n');
    push("event: delta\ndata: {}"); // incomplete: waits for the blank line
    expect(got).toEqual([
      { event: "delta", data: '{"text":"Pozdrav"}' },
      { event: "done", data: '{"stopReason":"end"}' },
    ]);
  });
});

describe("summaryLines", () => {
  it("reads bullets, the open-questions heading and other text", () => {
    expect(summaryLines("- Ana predlaga torek.\n\n* Ponudba do petka.\nOdprta vprašanja / naslednji koraki:\n- Potrdite termin.\nKonec")).toEqual([
      { kind: "bullet", text: "Ana predlaga torek." },
      { kind: "bullet", text: "Ponudba do petka." },
      { kind: "heading", text: "Odprta vprašanja / naslednji koraki:" },
      { kind: "bullet", text: "Potrdite termin." },
      { kind: "text", text: "Konec" },
    ]);
    expect(summaryLines("")).toEqual([]);
  });
});

describe("textToParagraphs", () => {
  it("blank lines separate paragraphs, single newlines are line breaks; never markup", () => {
    expect(textToParagraphs("Pozdravljeni,\n\nhvala.\nTorek ustreza.\n\n\nLp <b>Ana</b>")).toEqual([
      { type: "paragraph", content: [{ type: "text", text: "Pozdravljeni," }] },
      { type: "paragraph", content: [{ type: "text", text: "hvala." }, { type: "hardBreak" }, { type: "text", text: "Torek ustreza." }] },
      { type: "paragraph", content: [{ type: "text", text: "Lp <b>Ana</b>" }] },
    ]);
    expect(textToParagraphs("  \n ")).toEqual([]);
  });
});

describe("assistErrorKey", () => {
  it("one sentence per code; settings link for off and a bad key", () => {
    expect(assistErrorKey(new ApiError(403, "ai_off"))).toBe("assist.err.off");
    expect(assistErrorKey(new ApiError(429, "ai_quota_exceeded"))).toBe("assist.err.quota");
    expect(assistErrorKey(new ApiError(429, "rate_limited"))).toBe("assist.err.tooMany");
    expect(assistErrorKey(new ApiError(502, "ai_provider_error"))).toBe("assist.err.unavailable");
    expect(assistErrorKey(new ApiError(404, "not_found"))).toBe("assist.err.notFound");
    expect(assistErrorKey(new Error("x"))).toBe("assist.err.generic");
    expect(fixInSettings(new ApiError(403, "ai_off"))).toBe(true);
    expect(fixInSettings(new ApiError(429, "ai_quota_exceeded"))).toBe(false);
  });
});
