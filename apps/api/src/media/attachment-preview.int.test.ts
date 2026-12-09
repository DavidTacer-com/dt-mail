import { randomBytes } from "node:crypto";
import { DEFAULT_TENANT_ID } from "@dt-mail/db";
import { storeCredential } from "@dt-mail/vault";
import { FIXTURE_DOMAIN, connectImap, mailEnv } from "@dt-mail/test-mail";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "../auth/principal.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";
import { userWithMessage, vault, type Owned } from "./media.int.test-util.js";
import { PREVIEW_MAX_SIZE, TEXT_PREVIEW_BYTES } from "./preview-type.js";

// Attachment preview (TASK-053, ADR-074) end to end against the local Dovecot: one synthetic message whose parts cover
// every allowed kind and the hostile cases (a mislabelled HTML "image", PDF/HTML/SVG polyglots, SVG, HTML, binary
// "text"). The database rows point at the parts like the sync would write them. No real documents: every file is made here.

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]), Buffer.from("JFIF\0"), randomBytes(200), Buffer.from([0xff, 0xd9])]);

/** A minimal valid one-page PDF, made here. */
function pdf(extra = ""): Buffer {
  const objs = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] >>"];
  let out = `%PDF-1.4\n${extra}`;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const PDF = pdf();
const HTML = Buffer.from('<html><body><script>alert("x")</script>synthetic</body></html>');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
/** A PDF header first, then markup a browser would run if it ever took this for HTML or SVG. */
const POLYGLOT_PDF_FIRST = pdf('%<html><body><svg onload="alert(1)"><script>alert(2)</script>\n');
/** HTML first, the PDF header later (PDF readers look for it in the first 1024 bytes). */
const POLYGLOT_HTML_FIRST = Buffer.concat([Buffer.from("<!DOCTYPE html><html><script>alert(1)</script>\n"), PDF]);
/** Central European text in windows-1250 ("čšž"), with markup that must arrive as plain text. */
const TEXT_1250 = Buffer.concat([Buffer.from("Vrstica 1: "), Buffer.from([0xe8, 0x9a, 0x9e]), Buffer.from("\n<script>alert(1)</script>\n")]);
const LONG_TEXT = Buffer.from("0123456789abcde\n".repeat((TEXT_PREVIEW_BYTES * 1.5) / 16));
const BINARY_TEXT = Buffer.concat([Buffer.from("looks like text"), Buffer.from([0, 1, 2, 3]), randomBytes(64)]);
const b64 = (b: Buffer) => b.toString("base64").replace(/.{76}/g, "$&\r\n");

interface Part {
  key: string;
  mime: string;
  filename: string | null;
  content: Buffer;
  header?: string;
}
const PARTS: Part[] = [
  { key: "pdf", mime: "application/pdf", filename: "report.pdf", content: PDF },
  { key: "png", mime: "image/png", filename: "dot.png", content: PNG },
  { key: "jpegAsPng", mime: "image/png", filename: "photo.png", content: JPEG },
  { key: "htmlAsPng", mime: "image/png", filename: "photo.png", content: HTML },
  { key: "polyPdfFirst", mime: "application/pdf", filename: "invoice.pdf", content: POLYGLOT_PDF_FIRST },
  { key: "polyHtmlFirst", mime: "application/pdf", filename: "invoice.pdf", content: POLYGLOT_HTML_FIRST },
  { key: "svg", mime: "image/svg+xml", filename: "logo.svg", content: SVG },
  { key: "html", mime: "text/html", filename: "page.html", content: HTML },
  { key: "text1250", mime: "text/plain", filename: "notes.txt", content: TEXT_1250, header: "text/plain; charset=windows-1250" },
  { key: "longText", mime: "text/plain", filename: "big.log", content: LONG_TEXT },
  { key: "binaryText", mime: "text/plain", filename: "notes.txt", content: BINARY_TEXT },
  { key: "octetPdf", mime: "application/octet-stream", filename: "scan.pdf", content: PDF },
  { key: "octetHtml", mime: "application/octet-stream", filename: "scan.pdf", content: HTML },
];

function rawMessage(): string {
  const B = "dt-mail-preview-boundary";
  return [
    `From: sender@${FIXTURE_DOMAIN}`,
    `To: rcpt@${FIXTURE_DOMAIN}`,
    "Subject: previews",
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${B}"`,
    "",
    `--${B}`,
    "Content-Type: text/plain; charset=utf-8",
    "",
    "synthetic body",
    ...PARTS.flatMap((p) => [`--${B}`, `Content-Type: ${p.header ?? p.mime}`, "Content-Transfer-Encoding: base64", `Content-Disposition: attachment; filename="${p.filename}"`, "", b64(p.content)]),
    `--${B}--`,
    "",
  ].join("\r\n");
}

interface Fixture extends Owned {
  folderId: string;
  att: Record<string, string>;
}

let t: IntApp;
let localServer: string;
beforeAll(async () => {
  t = await createIntApp();
  const s = await t.t.db
    .insertInto("mail_servers")
    .values({ tenant_id: DEFAULT_TENANT_ID, name: `local-${randomBytes(3).toString("hex")}`, imap_host: mailEnv.host, imap_port: mailEnv.imapPort, imap_tls: "none", smtp_host: mailEnv.host, smtp_port: mailEnv.submissionPort, smtp_tls: "none" })
    .returning("id")
    .executeTakeFirstOrThrow();
  localServer = s.id;
});
afterAll(async () => {
  await t.close();
});

async function fixture(): Promise<Fixture> {
  const o = await userWithMessage(t.t);
  const imapUser = `prev-${randomBytes(4).toString("hex")}@${FIXTURE_DOMAIN}`;
  const client = await connectImap(imapUser);
  let uid: number;
  let uidvalidity: string;
  try {
    uid = ((await client.append("INBOX", rawMessage())) as { uid: number }).uid;
    uidvalidity = String((await client.mailboxOpen("INBOX")).uidValidity);
  } finally {
    await client.logout();
  }
  const credentialId = await storeCredential(t.t.db, vault, { tenantId: o.tenantId, userId: o.userId, purpose: "mailbox_password", secret: mailEnv.password });
  await t.t.db.updateTable("mailboxes").set({ mail_server_id: localServer, username: imapUser, credential_id: credentialId }).where("id", "=", o.mailboxId).execute();
  const f = await t.t.db
    .insertInto("folders")
    .values({ tenant_id: o.tenantId, mailbox_id: o.mailboxId, path: "INBOX", name: "INBOX", parent_path: null, delimiter: "/", special_use: "inbox", special_use_source: "name", uidvalidity })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_locations").values({ tenant_id: o.tenantId, folder_id: f.id, message_id: o.messageId, uid }).execute();
  const att: Record<string, string> = {};
  for (const [i, p] of PARTS.entries()) {
    // Part 1 is the text body; attachments start at 2. The size is the encoded size, as BODYSTRUCTURE reports it.
    const row = await t.t.db
      .insertInto("attachments")
      .values({ tenant_id: o.tenantId, message_id: o.messageId, part_id: String(i + 2), filename: p.filename, mime: p.mime, size: b64(p.content).length, inline: false })
      .returning("id")
      .executeTakeFirstOrThrow();
    att[p.key] = row.id;
  }
  return { ...o, folderId: f.id, att };
}

const preview = (who: Principal | null, id: string) => fetch(`${t.url}/api/v1/attachments/${id}/preview`, { headers: who ? asPrincipal(who) : {} });
const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

function expectPreviewHeaders(res: Response): void {
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox; frame-ancestors 'self'");
  expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
}

describe("GET /api/v1/attachments/:id/preview", () => {
  let f: Fixture;
  beforeAll(async () => {
    f = await fixture();
  });

  it("a PDF is served inline as application/pdf with the sandbox CSP and its bytes unchanged", async () => {
    const res = await preview(f, f.att.pdf!);
    expect(res.status).toBe(200);
    expectPreviewHeaders(res);
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-disposition")).toBe(`inline; filename="report.pdf"; filename*=UTF-8''report.pdf`);
    expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true);
  });

  it("images are served as the type their bytes prove (a JPEG declared as PNG is image/jpeg)", async () => {
    const png = await preview(f, f.att.png!);
    expect([png.status, png.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(Buffer.from(await png.arrayBuffer()).equals(PNG)).toBe(true);
    const jpeg = await preview(f, f.att.jpegAsPng!);
    expect([jpeg.status, jpeg.headers.get("content-type")]).toEqual([200, "image/jpeg"]);
    expect(Buffer.from(await jpeg.arrayBuffer()).equals(JPEG)).toBe(true);
  });

  it("a file named .pdf with a generic type is a PDF only when its bytes are", async () => {
    const ok = await preview(f, f.att.octetPdf!);
    expect([ok.status, ok.headers.get("content-type")]).toEqual([200, "application/pdf"]);
    await ok.arrayBuffer();
    const html = await preview(f, f.att.octetHtml!);
    expect([html.status, await code(html)]).toEqual([415, "preview_unavailable"]);
  });

  it("never serves HTML, SVG or a polyglot inline: mislabelled HTML 'image', PDF-first and HTML-first polyglots, SVG, HTML → 415", async () => {
    for (const key of ["htmlAsPng", "polyPdfFirst", "polyHtmlFirst", "svg", "html", "binaryText"]) {
      const res = await preview(f, f.att[key]!);
      expect([key, res.status], key).toEqual([key, 415]);
      expectPreviewHeaders(res); // the error response carries the same lock-down
      expect(res.headers.get("content-type")).toMatch(/^application\/json/);
      expect(res.headers.get("content-disposition")).toBeNull();
      const body = await res.text();
      expect(body).not.toContain("<script");
      expect(JSON.parse(body)).toMatchObject({ error: { code: "preview_unavailable" } });
    }
  });

  it("text is decoded from its charset to UTF-8 plain text; markup stays text", async () => {
    const res = await preview(f, f.att.text1250!);
    expect(res.status).toBe(200);
    expectPreviewHeaders(res);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("x-preview-truncated")).toBe("false");
    expect(await res.text()).toBe("Vrstica 1: čšž\n<script>alert(1)</script>\n");
  });

  it("long text: only the first 1 MiB, marked truncated", async () => {
    const res = await preview(f, f.att.longText!);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-preview-truncated")).toBe("true");
    const text = await res.text();
    expect(text.length).toBe(TEXT_PREVIEW_BYTES);
    expect(text).toBe(LONG_TEXT.subarray(0, TEXT_PREVIEW_BYTES).toString("utf8"));
  });

  it("over the kind's size cap → 413 before anything is fetched; exactly at the cap is still served", async () => {
    await t.t.db.updateTable("attachments").set({ size: PREVIEW_MAX_SIZE.pdf }).where("id", "=", f.att.pdf!).execute();
    const at = await preview(f, f.att.pdf!);
    expect(at.status).toBe(200);
    await at.arrayBuffer();
    await t.t.db.updateTable("attachments").set({ size: PREVIEW_MAX_SIZE.pdf + 1 }).where("id", "=", f.att.pdf!).execute();
    const over = await preview(f, f.att.pdf!);
    expect([over.status, await code(over)]).toEqual([413, "preview_too_large"]);
    await t.t.db.updateTable("attachments").set({ size: b64(PDF).length }).where("id", "=", f.att.pdf!).execute();
  });

  it("needs the session: no principal → 401; another user, another tenant's id, a removed mailbox → 404; data unchanged", async () => {
    const anonymous = await preview(null, f.att.pdf!);
    expect([anonymous.status, await code(anonymous)]).toEqual([401, "unauthenticated"]);
    const other = await t.newUser();
    for (const id of [f.att.pdf!, f.att.png!, "00000000-0000-4000-8000-000000000000"]) {
      const res = await preview(other, id);
      expect([res.status, await code(res)]).toEqual([404, "not_found"]);
    }
    const otherTenant = { tenantId: "00000000-0000-4000-8000-0000000000ff", userId: f.userId };
    expect((await preview(otherTenant, f.att.pdf!)).status).toBe(404);
    expect((await fetch(`${t.url}/api/v1/attachments/NOT-A-UUID/preview`, { headers: asPrincipal(f) })).status).toBe(400);
    // The owner still gets it (nothing was changed by the refused requests).
    const own = await preview(f, f.att.png!);
    expect(own.status).toBe(200);
    await own.arrayBuffer();
    const r = await fixture();
    await t.t.db.updateTable("mailboxes").set({ status: "removing" }).where("id", "=", r.mailboxId).execute();
    expect((await preview(r, r.att.pdf!)).status).toBe(404);
  });

  it("a paused mailbox is 503 without an IMAP login", async () => {
    const p = await fixture();
    await t.t.db.updateTable("mailboxes").set({ status: "auth_failed" }).where("id", "=", p.mailboxId).execute();
    const res = await preview(p, p.att.pdf!);
    expect([res.status, await code(res)]).toEqual([503, "unavailable"]);
  });
});
