/**
 * Synthetic fixture mail (DEVELOPMENT-RULES §17). Every address is on `dt-mail.test`, every name and text is
 * invented. Output is deterministic: fixed Message-IDs, dates and MIME boundaries.
 */

export const FIXTURE_DOMAIN = "dt-mail.test";
export const FIXTURE_USERS = [`alice@${FIXTURE_DOMAIN}`, `bob@${FIXTURE_DOMAIN}`] as const;
export type FixtureUser = (typeof FIXTURE_USERS)[number];

export const FIXTURE_FOLDERS = ["INBOX", "Sent", "Projects/Alpha"] as const;
export type FixtureFolder = (typeof FIXTURE_FOLDERS)[number];

export interface FixtureMessage {
  folder: FixtureFolder;
  messageId: string;
  subject: string;
  flags: string[];
  date: Date;
  raw: string;
}

const CRLF = "\r\n";
const PEER_NAMES: Record<FixtureUser, string> = {
  [`alice@${FIXTURE_DOMAIN}`]: "Alice Kovač",
  [`bob@${FIXTURE_DOMAIN}`]: "Bob Zupan",
};

function otherUser(user: FixtureUser): FixtureUser {
  return user === FIXTURE_USERS[0] ? FIXTURE_USERS[1] : FIXTURE_USERS[0];
}

function encodeHeaderUtf8(value: string): string {
  // RFC 2047 encoded-word (base64) when the value is not plain ASCII.
  return /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function address(user: FixtureUser): string {
  return `${encodeHeaderUtf8(PEER_NAMES[user])} <${user}>`;
}

interface Headers {
  from: FixtureUser;
  to: FixtureUser;
  subject: string;
  messageId: string;
  date: Date;
  inReplyTo?: string;
  references?: string[];
}

function headerBlock(h: Headers, contentType: string, extra: string[] = []): string {
  const lines = [
    `From: ${address(h.from)}`,
    `To: ${address(h.to)}`,
    `Subject: ${encodeHeaderUtf8(h.subject)}`,
    `Date: ${h.date.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${h.messageId}>`,
    ...(h.inReplyTo ? [`In-Reply-To: <${h.inReplyTo}>`] : []),
    ...(h.references?.length ? [`References: ${h.references.map((r) => `<${r}>`).join(" ")}`] : []),
    "MIME-Version: 1.0",
    `Content-Type: ${contentType}`,
    ...extra,
  ];
  return lines.join(CRLF);
}

function textMessage(h: Headers, body: string): string {
  return (
    headerBlock(h, 'text/plain; charset="utf-8"', ["Content-Transfer-Encoding: 8bit"]) +
    CRLF +
    CRLF +
    body.replace(/\n/g, CRLF) +
    CRLF
  );
}

// 1x1 transparent PNG, used as an inline image.
const PIXEL_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function htmlWithInlineImage(h: Headers): string {
  const b = "dt-fixture-related-1";
  return [
    headerBlock(h, `multipart/related; boundary="${b}"`),
    "",
    `--${b}`,
    'Content-Type: text/html; charset="utf-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    '<html><body><h1>Weekly notes</h1><p>Plan for the week is ready.</p><img src="cid:pixel@dt-mail.test" alt="logo"></body></html>',
    `--${b}`,
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "Content-ID: <pixel@dt-mail.test>",
    'Content-Disposition: inline; filename="pixel.png"',
    "",
    PIXEL_PNG_BASE64,
    `--${b}--`,
    "",
  ].join(CRLF);
}

function withAttachment(h: Headers): string {
  const b = "dt-fixture-mixed-1";
  const csv = Buffer.from("item,amount\nnotebooks,3\npens,12\n", "utf8").toString("base64");
  return [
    headerBlock(h, `multipart/mixed; boundary="${b}"`),
    "",
    `--${b}`,
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: 8bit",
    "",
    "The order list is attached.",
    `--${b}`,
    'Content-Type: text/csv; name="order.csv"',
    "Content-Transfer-Encoding: base64",
    'Content-Disposition: attachment; filename="order.csv"',
    "",
    csv,
    `--${b}--`,
    "",
  ].join(CRLF);
}

function at(day: number, hour: number): Date {
  return new Date(Date.UTC(2026, 10, day, hour, 0, 0));
}

/** Fixture messages for one user, in APPEND order per folder. */
export function buildFixtureMailbox(user: FixtureUser): FixtureMessage[] {
  const peer = otherUser(user);
  const local = user.split("@")[0] ?? "user";
  const id = (n: string) => `${n}.${local}@${FIXTURE_DOMAIN}`;
  const threadSubject = "Room booking for Thursday";
  const t1 = id("thread-1");
  const t2 = id("thread-2");
  const t3 = id("thread-3");

  const items: Array<Omit<FixtureMessage, "raw"> & { build: (h: Headers) => string; from: FixtureUser; to: FixtureUser; inReplyTo?: string; references?: string[] }> = [
    { folder: "INBOX", messageId: id("welcome"), subject: "Welcome to the test mailbox", flags: ["\\Seen"], date: at(2, 8), from: peer, to: user,
      build: (h) => textMessage(h, "Hello,\nthis mailbox holds synthetic test mail only.\n") },
    { folder: "INBOX", messageId: id("weekly-notes"), subject: "Weekly notes", flags: ["\\Seen", "\\Flagged"], date: at(3, 9), from: peer, to: user,
      build: htmlWithInlineImage },
    { folder: "INBOX", messageId: id("order-list"), subject: "Order list", flags: [], date: at(4, 10), from: peer, to: user,
      build: withAttachment },
    { folder: "INBOX", messageId: t1, subject: threadSubject, flags: ["\\Seen"], date: at(5, 11), from: peer, to: user,
      build: (h) => textMessage(h, "Can we have the small room on Thursday at 10?\n") },
    { folder: "Sent", messageId: t2, subject: `Re: ${threadSubject}`, flags: ["\\Seen"], date: at(5, 12), from: user, to: peer,
      inReplyTo: t1, references: [t1], build: (h) => textMessage(h, "Yes, booked.\n") },
    { folder: "INBOX", messageId: t3, subject: `Re: ${threadSubject}`, flags: [], date: at(5, 13), from: peer, to: user,
      inReplyTo: t2, references: [t1, t2], build: (h) => textMessage(h, "Thanks, see you there.\n") },
    { folder: "INBOX", messageId: id("cestitke"), subject: "Čestitke ob šestici", flags: [], date: at(6, 14), from: peer, to: user,
      build: (h) => textMessage(h, "Iskrene čestitke, šestica na izpitu je odlična.\n") },
    { folder: "Projects/Alpha", messageId: id("alpha-kickoff"), subject: "Alpha kickoff", flags: ["\\Seen"], date: at(7, 15), from: peer, to: user,
      build: (h) => textMessage(h, "Kickoff notes for project Alpha.\n") },
  ];

  return items.map(({ build, from, to, inReplyTo, references, ...m }) => {
    const headers: Headers = { from, to, subject: m.subject, messageId: m.messageId, date: m.date };
    if (inReplyTo) headers.inReplyTo = inReplyTo;
    if (references) headers.references = references;
    return { ...m, raw: build(headers) };
  });
}
