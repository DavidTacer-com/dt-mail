// The prompt versions in use (TASK-028, ADR-061). A new wording is a new file; switching is one line here and shows in
// review. Prompts and completions are never logged.

export { SUMMARY_INSTRUCTIONS, SUMMARY_VERSION, summaryTask } from "./summary.v1.js";
export { DRAFT_REPLY_INSTRUCTIONS, DRAFT_REPLY_VERSION, draftReplyTask, TONES, type Tone } from "./draft-reply.v1.js";
export { REWRITE_ACTIONS, REWRITE_INSTRUCTIONS, REWRITE_VERSION, rewriteTask, TRANSLATE_LANGUAGES, type RewriteAction, type TranslateLanguage } from "./rewrite.v1.js";
export { ASSISTANT_INSTRUCTIONS, ASSISTANT_VERSION } from "./assistant.v1.js";
