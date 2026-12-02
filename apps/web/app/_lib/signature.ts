import type { SignaturePreview } from "./api";

/** The api's limit for a signature (TASK-041, `SIGNATURE_MAX_BYTES` in @dt-mail/mail-html): UTF-8 bytes of its HTML. */
export const SIGNATURE_MAX_BYTES = 10_240;
/** The api's limit for an HTML signature after cleaning (TASK-041b, `SIGNATURE_HTML_MAX_BYTES`). */
export const SIGNATURE_HTML_MAX_BYTES = 32_768;
/** Characters of HTML code the api takes before cleaning (TASK-041b, `SIGNATURE_INPUT_MAX`). */
export const SIGNATURE_INPUT_MAX = 200_000;

export const signatureBytes = (html: string) => new TextEncoder().encode(html).length;

/** How long typing pauses before the HTML code is cleaned for the preview (TASK-041b). */
export const PREVIEW_DELAY_MS = 400;

/**
 * The settings note on what the api's HTML cleaning removed (TASK-041b), as short items: element names in angle
 * brackets, attribute names, CSS properties with a colon; counts of dropped images and links are added by the caller
 * (plural forms). At most `max` names, then "…".
 */
export function removedNames(removed: NonNullable<SignaturePreview["removed"]>, max = 12): string[] {
  const names = [...removed.tags.map((t) => `<${t}>`), ...removed.attributes, ...removed.styles.map((s) => `${s}:`)];
  return names.length > max ? [...names.slice(0, max), "…"] : names;
}

/** True when the cleaning removed anything at all. */
export const removedAnything = (r: SignaturePreview["removed"]) => !!r && (r.tags.length > 0 || r.attributes.length > 0 || r.styles.length > 0 || r.images > 0 || r.links > 0);
