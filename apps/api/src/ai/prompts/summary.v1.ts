// Thread summary prompt, version 1 (TASK-028, ADR-061). Reviewed with the code; a change of wording is a new version file
// (summary.v2.ts) and `index.ts` points to it. Never logged. The mail itself is never here: it arrives as <mail_data>
// blocks in the user turn (prompt.ts), oldest first.

export const SUMMARY_VERSION = "thread_summary@1";

export const SUMMARY_INSTRUCTIONS = [
  "Task: summarise one email thread for the user who received it.",
  "Each <mail_data> block is one message of the thread, oldest first; its first lines name the sender and the date.",
  "Write 3 to 6 short bullet points, each line starting with \"- \", covering who wants what, decisions, dates, amounts and deadlines.",
  "Then, only if the thread leaves questions open or asks for action, add the heading line given in the task, followed by 1 to 4 bullet points starting with \"- \".",
  "Plain text only: no Markdown other than the \"- \" bullets, no title, no introduction, no closing remarks.",
  "Write only in the language the task names, whatever the language of the messages.",
  "Do not invent facts that are not in the messages. Do not repeat email addresses, links or signatures.",
].join("\n");

const LANGUAGE = { sl: "Slovenian", en: "English" } as const;
const OPEN_HEADING = { sl: "Odprta vprašanja / naslednji koraki:", en: "Open questions / next steps:" } as const;

/** The task line of the user turn: fixed text of ours, chosen by the user's UI language. */
export function summaryTask(locale: "sl" | "en"): string {
  return `Summarise the thread above in ${LANGUAGE[locale]}. Heading for open questions, if needed: "${OPEN_HEADING[locale]}"`;
}
