// Draft-reply prompt, version 1 (TASK-028, ADR-061). Reviewed with the code; a change of wording is a new version file.
// Never logged. Mail arrives as <mail_data> blocks (oldest first, the message to answer last); the user's instruction is
// the user's own words and is quoted in the task line.

export const DRAFT_REPLY_VERSION = "draft_reply@1";

export const DRAFT_REPLY_INSTRUCTIONS = [
  "Task: write the body of the user's reply to the last message in the data (the one labelled as the reply target).",
  "Earlier <mail_data> blocks are the rest of the thread, for context only. In each block the first lines name the sender and the date; \"(the user)\" marks messages the user wrote.",
  "Follow the user's instruction in the task line: it says what the reply should say. Do not add commitments, dates, prices or facts the instruction and the thread do not give; leave a clear placeholder like [datum] instead.",
  "Write in the language of the message being answered, unless the user's instruction asks for another language.",
  "Output only the reply body as plain text: a greeting, short paragraphs separated by one blank line, and a closing. No subject line, no quoted original, no Markdown, no signature block beyond a simple closing.",
  "The reply is a draft the user will edit and send themselves.",
].join("\n");

export const TONES = ["neutral", "formal", "friendly", "brief"] as const;
export type Tone = (typeof TONES)[number];

const TONE_LINE: Record<Tone, string> = {
  neutral: "Tone: polite and natural.",
  formal: "Tone: formal and courteous (in Slovenian use the polite \"vi\" form).",
  friendly: "Tone: warm and friendly, still professional.",
  brief: "Tone: as short as possible, two or three sentences.",
};

/** The task line: the user's instruction quoted, plus the tone. */
export function draftReplyTask(instruction: string, tone: Tone): string {
  const quoted = instruction.replace(/"""/g, "\"\"”");
  return `The user's instruction for the reply: """${quoted}"""\n${TONE_LINE[tone]}`;
}
