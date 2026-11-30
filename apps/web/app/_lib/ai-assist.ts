import type { JSONContent } from "@tiptap/core";
import type { MessageKey } from "@dt-mail/i18n";
import { ApiError } from "./api/types";

// Pure helpers of the AI reading and writing aids (TASK-028): the event stream, the summary's lines, the draft as editor
// paragraphs, and one clear sentence per error. Never the provider's name (ADR-060).

export interface SseEvent {
  event: string;
  data: string;
}

/** Splits a `text/event-stream` into events as chunks arrive (`: ping` comments and partial lines are handled). */
export function createSseParser(onEvent: (e: SseEvent) => void): (chunk: string) => void {
  let buffer = "";
  return (chunk) => {
    buffer += chunk.replace(/\r\n?/g, "\n");
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon === -1 ? line : line.slice(0, colon);
        const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
        if (field === "event") event = value;
        else if (field === "data") data.push(value);
      }
      if (data.length) onEvent({ event, data: data.join("\n") });
    }
  };
}

export type SummaryLine = { kind: "bullet"; text: string } | { kind: "heading"; text: string } | { kind: "text"; text: string };

/** The summary's lines: `- ` bullets, a heading line ending with ":", anything else as text. Empty lines dropped. */
export function summaryLines(text: string): SummaryLine[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l): SummaryLine => {
      const bullet = l.match(/^[-*•]\s+(.*)$/);
      if (bullet) return { kind: "bullet", text: bullet[1]! };
      if (l.endsWith(":") && l.length <= 80) return { kind: "heading", text: l.replace(/^#+\s*/, "") };
      return { kind: "text", text: l };
    });
}

/** Plain-text draft → editor paragraphs: blank lines separate paragraphs, single newlines become line breaks. */
export function textToParagraphs(text: string): JSONContent[] {
  return text
    .replace(/\r\n?/g, "\n")
    .trim()
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const content: JSONContent[] = [];
      p.split("\n").forEach((line, i) => {
        if (i > 0) content.push({ type: "hardBreak" });
        if (line) content.push({ type: "text", text: line });
      });
      return { type: "paragraph", content };
    });
}

/** One sentence per error (a code from the api), never the server's own text. */
export function assistErrorKey(error: unknown): MessageKey {
  if (!(error instanceof ApiError)) return "assist.err.generic";
  switch (error.code) {
    case "ai_off":
      return "assist.err.off";
    case "ai_quota_exceeded":
      return "assist.err.quota";
    case "rate_limited":
      return "assist.err.tooMany";
    case "ai_key_invalid":
      return "assist.err.key";
    case "ai_input_too_large":
      return "assist.err.tooLarge";
    case "not_found":
      return "assist.err.notFound";
    case "ai_provider_error":
    case "unavailable":
      return "assist.err.unavailable";
    default:
      return error.status === 429 ? "assist.err.tooMany" : "assist.err.generic";
  }
}

/** An error the user fixes in Settings → AI pomočnik (the message links there). */
export const fixInSettings = (error: unknown) => error instanceof ApiError && (error.code === "ai_off" || error.code === "ai_key_invalid");
