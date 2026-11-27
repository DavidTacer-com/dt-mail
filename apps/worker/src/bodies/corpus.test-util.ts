// Regression corpus of awkward MIME for TASK-010 (synthetic, DEVELOPMENT-RULES §17). Test-only, not built into dist.
// Each entry: raw message, and what the stored body must contain.

const CRLF = "\r\n";
const lines = (...l: string[]) => l.join(CRLF) + CRLF;
const head = (id: string, contentType: string, extra: string[] = []) => [
  "From: Corpus <corpus@dt-mail.test>",
  "To: reader@dt-mail.test",
  `Subject: ${id}`,
  `Message-ID: <${id}@corpus.dt-mail.test>`,
  "MIME-Version: 1.0",
  `Content-Type: ${contentType}`,
  ...extra,
];
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

export interface CorpusCase {
  id: string;
  raw: string;
  /** Substrings the text body must contain (null: no text body expected). */
  text: string[] | null;
  /** Substrings the text body must not contain. */
  textNot?: string[];
  /** Exact start of the text body. */
  textStarts?: string;
  /** Substrings the sanitised HTML must contain / must not contain. */
  html?: { has: string[]; not?: string[] };
  attachments?: { partId: string; filename: string | null; mime: string; inline?: boolean }[];
  remoteImages?: number;
  truncated?: boolean;
}

export const BIG_TEXT_LINES = 40_000; // ~1.2 MB, above MAX_PART_BYTES

export const CORPUS: CorpusCase[] = [
  {
    id: "latin2-qp",
    raw: lines(...head("latin2-qp", "text/plain; charset=iso-8859-2", ["Content-Transfer-Encoding: quoted-printable"]), "", "Pozdrav, =E8=B9=BE =C8=A9=AE in dolga vrsti=", "ca brez preloma."),
    text: ["Pozdrav, čšž ČŠŽ in dolga vrstica brez preloma."],
  },
  {
    id: "html-only-base64",
    raw: lines(...head("html-only-base64", "text/html; charset=utf-8", ["Content-Transfer-Encoding: base64"]), "", b64("<p>Lep <b>pozdrav</b> iz Ljubljane</p>")),
    text: ["Lep", "pozdrav", "iz Ljubljane"],
    html: { has: ["<b>pozdrav</b>"] },
  },
  {
    id: "alternative",
    raw: lines(
      ...head("alternative", 'multipart/alternative; boundary="alt"'),
      "",
      "--alt",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Plain version",
      "--alt",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>HTML version</p>",
      "--alt--",
    ),
    text: ["Plain version"],
    html: { has: ["HTML version"], not: ["Plain version"] },
  },
  {
    id: "mixed-rfc2231",
    raw: lines(
      ...head("mixed-rfc2231", 'multipart/mixed; boundary="mix"'),
      "",
      "--mix",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Poročilo je v prilogi.",
      "--mix",
      "Content-Type: application/pdf",
      "Content-Transfer-Encoding: base64",
      "Content-Disposition: attachment; filename*=utf-8''poro%C4%8Dilo.pdf",
      "",
      b64("%PDF-1.4 synthetic"),
      "--mix--",
    ),
    text: ["Poročilo je v prilogi."],
    attachments: [{ partId: "2", filename: "poročilo.pdf", mime: "application/pdf" }],
  },
  {
    id: "related-inline",
    raw: lines(
      ...head("related-inline", 'multipart/mixed; boundary="outer"'),
      "",
      "--outer",
      'Content-Type: multipart/related; boundary="rel"',
      "",
      "--rel",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Logo: <img src="cid:logo@corpus"></p>',
      "--rel",
      "Content-Type: image/png",
      "Content-Transfer-Encoding: base64",
      "Content-ID: <logo@corpus>",
      "",
      "iVBORw0KGgo=",
      "--rel--",
      "--outer",
      "Content-Type: text/plain; name=\"=?utf-8?B?" + b64("načrt.txt") + "?=\"",
      'Content-Disposition: attachment; filename="=?utf-8?B?' + b64("načrt.txt") + '?="',
      "",
      "plan content",
      "--outer--",
    ),
    text: ["Logo:"],
    html: { has: ['src="cid:logo@corpus"'] },
    attachments: [
      { partId: "1.2", filename: null, mime: "image/png", inline: true },
      { partId: "2", filename: "načrt.txt", mime: "text/plain" },
    ],
  },
  {
    id: "forwarded",
    raw: lines(
      ...head("forwarded", 'multipart/mixed; boundary="fwd"'),
      "",
      "--fwd",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "See the forwarded mail.",
      "--fwd",
      "Content-Type: message/rfc822",
      "",
      "From: inner@dt-mail.test",
      "Subject: Inner",
      "",
      "Inner body that is not the outer text.",
      "--fwd--",
    ),
    text: ["See the forwarded mail."],
    textNot: ["Inner body"],
    attachments: [{ partId: "2", filename: null, mime: "message/rfc822" }],
  },
  {
    id: "broken-boundary",
    raw: lines(...head("broken-boundary", 'multipart/mixed; boundary="never-closed"'), "", "--never-closed", "Content-Type: text/plain", "", "Text before the missing end."),
    text: ["Text before the missing end."],
  },
  {
    id: "nul-in-body",
    raw: lines(...head("nul-in-body", "text/plain; charset=utf-8", ["Content-Transfer-Encoding: quoted-printable"]), "", "before=00after"),
    text: ["beforeafter"],
  },
  {
    id: "undeclared-8bit",
    raw: lines(...head("undeclared-8bit", "text/plain"), "", "Brez deklaracije: čšž"),
    text: ["Brez deklaracije: čšž"],
  },
  {
    id: "attachments-only",
    raw: lines(
      ...head("attachments-only", 'multipart/mixed; boundary="ao"'),
      "",
      "--ao",
      "Content-Type: application/zip",
      'Content-Disposition: attachment; filename="a.zip"',
      "Content-Transfer-Encoding: base64",
      "",
      b64("zip"),
      "--ao--",
    ),
    text: null,
    attachments: [{ partId: "1", filename: "a.zip", mime: "application/zip" }],
  },
  {
    id: "hostile-html",
    raw: lines(
      ...head("hostile-html", "text/html; charset=utf-8"),
      "",
      '<p onclick="steal()">Hello<script>alert(1)</script></p><img src="https://tracker.example/p.gif"><a href="javascript:alert(1)">x</a><form action="https://evil.example"><input name="pw"></form><iframe src="https://evil.example"></iframe>',
    ),
    text: ["Hello"],
    html: { has: ["Hello", 'data-dt-src="https://tracker.example/p.gif"'], not: ["onclick", "<script", "alert", "javascript:", "<form", "<input", "<iframe", ' src="https://'] },
    remoteImages: 1,
  },
  {
    id: "calendar",
    raw: lines(
      ...head("calendar", 'multipart/mixed; boundary="cal"'),
      "",
      "--cal",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Invitation attached.",
      "--cal",
      "Content-Type: text/calendar; method=REQUEST; charset=utf-8",
      "",
      "BEGIN:VCALENDAR",
      "END:VCALENDAR",
      "--cal--",
    ),
    text: ["Invitation attached."],
    attachments: [{ partId: "2", filename: null, mime: "text/calendar" }],
  },
  {
    id: "single-pdf",
    raw: lines(...head("single-pdf", "application/pdf", ["Content-Disposition: attachment; filename=\"only.pdf\"", "Content-Transfer-Encoding: base64"]), "", b64("%PDF")),
    text: null,
    attachments: [{ partId: "1", filename: "only.pdf", mime: "application/pdf" }],
  },
  {
    id: "huge-text",
    raw: lines(...head("huge-text", "text/plain; charset=utf-8"), "", "FIRST LINE", ...Array.from({ length: BIG_TEXT_LINES }, (_, i) => `line ${i} of filler text`)),
    text: ["FIRST LINE", "line 1 of filler"],
    truncated: true,
  },
  {
    id: "weird-disposition",
    raw: lines(
      ...head("weird-disposition", 'multipart/mixed; boundary="wd"'),
      "",
      "--wd",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Visible text.",
      "--wd",
      "Content-Type: text/plain; charset=utf-8",
      "Content-Disposition: x-body",
      "",
      "Odd part.",
      "--wd--",
    ),
    text: ["Visible text."],
    attachments: [{ partId: "2", filename: null, mime: "text/plain" }],
  },
  {
    id: "amp-alternative",
    raw: lines(
      ...head("amp-alternative", 'multipart/alternative; boundary="amp"'),
      "",
      "--amp",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Plain of AMP mail",
      "--amp",
      "Content-Type: text/x-amp-html; charset=utf-8",
      "",
      "<html amp4email><body>amp</body></html>",
      "--amp",
      "Content-Type: text/watch-html; charset=utf-8",
      "",
      "<b>watch</b>",
      "--amp",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>HTML of AMP mail</p>",
      "--amp--",
    ),
    text: ["Plain of AMP mail"],
    html: { has: ["HTML of AMP mail"], not: ["amp4email", "watch"] },
  },
  {
    id: "footer",
    raw: lines(
      ...head("footer", 'multipart/mixed; boundary="ft"'),
      "",
      "--ft",
      'Content-Type: multipart/alternative; boundary="ftalt"',
      "",
      "--ftalt",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "main plain",
      "--ftalt",
      "Content-Type: text/html; charset=utf-8",
      "",
      "<p>main html</p>",
      "--ftalt--",
      "--ft",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "LIST FOOTER <unsubscribe>",
      "--ft--",
    ),
    text: ["main plain", "LIST FOOTER"],
    html: { has: ["<p>main html</p>", "LIST FOOTER &lt;unsubscribe&gt;"], not: ["main plain"] },
  },
  {
    id: "no-header-part",
    raw: lines(...head("no-header-part", 'multipart/mixed; boundary="nh"'), "", "--nh", "", "part without headers čž", "--nh--"),
    text: ["part without headers"],
    textStarts: "part without headers",
  },
  {
    id: "html-links-snippet",
    raw: lines(...head("html-links-snippet", "text/html; charset=utf-8"), "", '<p>Hi <a href="https://t.example/track?id=1">click</a> <img src="https://t.example/p.gif" alt="ALT"></p>'),
    text: ["Hi click"],
    textNot: ["t.example"],
    remoteImages: 1,
  },
];
