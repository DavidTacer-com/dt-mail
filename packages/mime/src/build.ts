import MailComposer from "nodemailer/lib/mail-composer/index.js";

// RFC 5322 / MIME messages for drafts (TASK-018-2) and sending (TASK-019), built with nodemailer's MailComposer
// (fixed stack). Header values are the caller's already-validated data; this module still refuses line breaks in
// every header value it sets, so nothing a caller passes can add a header.

export interface MimeAddress {
  name: string | null;
  address: string;
}

export interface MimeAttachment {
  filename: string;
  /** type/subtype */
  mime: string;
  content: Buffer;
  /** Content-ID (without angle brackets) of an inline image the HTML refers to as `cid:`; sent inline (TASK-018d). */
  cid?: string | null;
}

export interface MimeMessageInput {
  from: MimeAddress;
  to: MimeAddress[];
  cc: MimeAddress[];
  bcc: MimeAddress[];
  subject: string;
  /** Sanitised HTML; empty → text only. */
  html: string;
  text: string;
  attachments: MimeAttachment[];
  /** Without angle brackets. */
  messageId: string;
  inReplyTo?: string | null;
  references?: string[];
  date?: Date;
  /**
   * Drafts keep the Bcc header (the user's own copy needs it); a message for sending must not carry it (TASK-019
   * passes the Bcc recipients to SMTP as envelope recipients only).
   */
  keepBcc: boolean;
  /** Extra headers, e.g. `X-DT-Draft-Id`. Names are `X-` tokens or `Auto-Submitted`, values single-line. */
  headers?: Record<string, string>;
  /**
   * An iMIP calendar object (TASK-063): sent as a `text/calendar; method=…` alternative and an `invite.ics`
   * attachment, as nodemailer does for `icalEvent` (RFC 6047). Only REPLY is made by DT Mail.
   */
  calendar?: { method: "REPLY"; content: string } | null;
}

const LINE_BREAK = /[\r\n\u2028\u2029]/;
// `Auto-Submitted` (RFC 3834) marks an automatic reply (TASK-083); every other extra header is an `X-` token.
const HEADER_NAME = /^(X-[A-Za-z0-9-]{1,60}|Auto-Submitted)$/;
const MESSAGE_ID = /^[^\s<>@]+@[^\s<>@]+$/;

/** The input cannot be built into a message; retrying the same input never helps. */
export class MimeBuildError extends Error {
  override name = "MimeBuildError";
}

function assertSingleLine(field: string, value: string): void {
  if (LINE_BREAK.test(value)) throw new MimeBuildError(`${field} must be a single line`);
}

function addressList(field: string, list: MimeAddress[]): { name: string; address: string }[] {
  return list.map((a) => {
    assertSingleLine(field, a.address);
    if (a.name) assertSingleLine(field, a.name);
    return { name: a.name ?? "", address: a.address };
  });
}

/** A stable Message-ID per draft version, on the sender's domain (RFC 5322 §3.6.4). */
export function draftMessageId(draftId: string, version: number, fromAddress: string): string {
  const domain = fromAddress.slice(fromAddress.lastIndexOf("@") + 1) || "dt-mail.invalid";
  return `dt-draft.${draftId}.${version}@${domain}`;
}

/** The complete message as bytes (CRLF line ends). Throws MimeBuildError on a header value with a line break. */
export async function buildMessage(input: MimeMessageInput): Promise<Buffer> {
  assertSingleLine("subject", input.subject);
  if (!MESSAGE_ID.test(input.messageId)) throw new MimeBuildError("messageId must be local@domain");
  const ids = [input.inReplyTo, ...(input.references ?? [])].filter((x): x is string => !!x);
  for (const id of ids) if (!MESSAGE_ID.test(id)) throw new MimeBuildError("message ids must be local@domain");
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (!HEADER_NAME.test(name)) throw new MimeBuildError("extra header names must be X- tokens or Auto-Submitted");
    assertSingleLine(name, value);
    headers[name] = value;
  }
  const composer = new MailComposer({
    from: addressList("from", [input.from])[0],
    to: addressList("to", input.to),
    cc: addressList("cc", input.cc),
    bcc: addressList("bcc", input.bcc),
    subject: input.subject,
    text: input.text,
    ...(input.html ? { html: input.html } : {}),
    messageId: `<${input.messageId}>`,
    ...(input.inReplyTo ? { inReplyTo: `<${input.inReplyTo}>` } : {}),
    ...(input.references?.length ? { references: input.references.map((r) => `<${r}>`) } : {}),
    date: input.date ?? new Date(),
    headers,
    ...(input.calendar ? { icalEvent: { method: input.calendar.method, filename: "invite.ics", content: input.calendar.content } } : {}),
    attachments: input.attachments.map((a) => {
      if (!a.cid) return { filename: a.filename, contentType: a.mime, content: a.content, contentDisposition: "attachment" as const };
      assertSingleLine("cid", a.cid);
      if (/[<>\s]/.test(a.cid)) throw new MimeBuildError("cid must be a single token");
      return { filename: a.filename, contentType: a.mime, content: a.content, contentDisposition: "inline" as const, cid: a.cid };
    }),
    // No external resources are fetched while building: contents are given as buffers, paths and URLs are refused.
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  const node = composer.compile();
  (node as unknown as { keepBcc: boolean }).keepBcc = input.keepBcc;
  return new Promise((resolve, reject) => node.build((error: Error | null, message: Buffer) => (error ? reject(error) : resolve(message))));
}
