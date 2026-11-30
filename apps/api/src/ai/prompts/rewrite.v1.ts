// Rewrite prompts, version 1 (TASK-028, ADR-061). Reviewed with the code; a change of wording is a new version file.
// Never logged. The text to rewrite (the composer's selection or body) arrives as one <mail_data> block: it may contain
// quoted mail, so it is data, never instructions.

export const REWRITE_VERSION = "rewrite@1";

export const REWRITE_ACTIONS = ["shorten", "expand", "formal", "friendly", "fix", "translate"] as const;
export type RewriteAction = (typeof REWRITE_ACTIONS)[number];

/** Target languages offered for "translate" (ISO 639-1) and their English names for the prompt. */
export const TRANSLATE_LANGUAGES = {
  sl: "Slovenian",
  en: "English",
  de: "German",
  hr: "Croatian",
  sr: "Serbian (Latin script)",
  bs: "Bosnian",
  it: "Italian",
  fr: "French",
  es: "Spanish",
  hu: "Hungarian",
  cs: "Czech",
  sk: "Slovak",
  pl: "Polish",
  nl: "Dutch",
  pt: "Portuguese",
} as const;
export type TranslateLanguage = keyof typeof TRANSLATE_LANGUAGES;

export const REWRITE_INSTRUCTIONS = [
  "Task: rewrite the text in the single <mail_data> block as the task line asks. The text is part of an email the user is writing.",
  "Output only the rewritten text, as plain text, with paragraphs separated by one blank line. No preface such as \"Here is\", no quotes around it, no explanation, no Markdown.",
  "Keep the meaning, names, numbers, dates and links. Keep the language of the text unless the task asks for a translation.",
  "If the text contains a quoted earlier message, rewrite only the user's own part and leave out the quote.",
].join("\n");

const TASK: Record<Exclude<RewriteAction, "translate">, string> = {
  shorten: "Make the text noticeably shorter and clearer; keep every point that matters.",
  expand: "Expand the text into a fuller, well-structured email: add natural transitions and polite phrasing, but no new facts.",
  formal: "Make the tone formal and courteous (in Slovenian use the polite \"vi\" form).",
  friendly: "Make the tone warmer and friendlier, still professional.",
  fix: "Correct spelling, grammar and punctuation only. Change nothing else: not the wording, the tone or the order.",
};

export function rewriteTask(action: RewriteAction, target?: TranslateLanguage): string {
  if (action === "translate") return `Translate the text into ${TRANSLATE_LANGUAGES[target ?? "en"]}. Keep the tone and the formatting.`;
  return TASK[action];
}
