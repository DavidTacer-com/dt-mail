/** The api's limit for a signature (TASK-041, `SIGNATURE_MAX_BYTES` in @dt-mail/mail-html): UTF-8 bytes of its HTML. */
export const SIGNATURE_MAX_BYTES = 10_240;

export const signatureBytes = (html: string) => new TextEncoder().encode(html).length;
