import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  appSendPayload,
  allowedEndpoint,
  backoffMs,
  b64url,
  BODY_MAX,
  TITLE_MAX,
  classify,
  clip,
  decryptPayload,
  encryptPayload,
  fromB64url,
  generateVapidPem,
  loadVapidKey,
  MAX_PLAINTEXT,
  newMailPayload,
  newMailPayloads,
  parseVapidKey,
  PushKeyError,
  sendWebPush,
  testPayload,
  vapidAuthorization,
  VapidConfigError,
  type NewMail,
} from "./index.js";

/** A browser's subscription: its key pair and auth secret. */
function subscriber() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return { priv: ecdh.getPrivateKey(), auth, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } };
}

describe("RFC 8291 message encryption", () => {
  it("matches the RFC's worked example (Appendix A) byte for byte, and decrypts it", () => {
    const keys = { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" };
    const body = encryptPayload(Buffer.from("When I grow up, I want to be a watermelon"), keys, {
      salt: fromB64url("DGv6ra1nlYgDCS1FRnbzlw"),
      senderPrivate: fromB64url("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
    });
    expect(b64url(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
    const plain = decryptPayload(body, fromB64url("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"), fromB64url(keys.auth));
    expect(plain.toString()).toBe("When I grow up, I want to be a watermelon");
  });

  it("round-trips with a fresh sender key and salt each time; the ciphertext never contains the text", () => {
    const s = subscriber();
    const text = Buffer.from(JSON.stringify({ title: "Ana Novak", body: "Sestanek ob 10h — čšž 🚀" }));
    const a = encryptPayload(text, s.keys);
    const b = encryptPayload(text, s.keys);
    expect(a.equals(b)).toBe(false);
    expect(a.includes(Buffer.from("Ana"))).toBe(false);
    expect(decryptPayload(a, s.priv, s.auth).equals(text)).toBe(true);
    expect(decryptPayload(b, s.priv, s.auth).equals(text)).toBe(true);
  });

  it("refuses tampering, a wrong auth secret, and payloads over one record", () => {
    const s = subscriber();
    const body = encryptPayload(Buffer.from("x"), s.keys);
    const bad = Buffer.from(body);
    bad[bad.length - 1]! ^= 1;
    expect(() => decryptPayload(bad, s.priv, s.auth)).toThrow();
    expect(() => decryptPayload(body, s.priv, randomBytes(16))).toThrow();
    expect(encryptPayload(Buffer.alloc(MAX_PLAINTEXT, 97), s.keys).length).toBe(21 + 65 + MAX_PLAINTEXT + 17);
    expect(() => encryptPayload(Buffer.alloc(MAX_PLAINTEXT + 1), s.keys)).toThrow(RangeError);
  });

  it("validates subscription keys without echoing them", () => {
    const s = subscriber();
    const cases = [
      { ...s.keys, p256dh: "@@@@####!!!!$$$$" },
      { ...s.keys, p256dh: b64url(randomBytes(65)) }, // not a point (and not 0x04-prefixed in general)
      { ...s.keys, p256dh: b64url(Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)])) }, // 0x04 but off the curve
      { ...s.keys, auth: b64url(randomBytes(15)) },
    ];
    for (const keys of cases) {
      const err = (() => {
        try {
          encryptPayload(Buffer.from("x"), keys);
        } catch (e) {
          return e as Error;
        }
      })();
      expect(err).toBeInstanceOf(PushKeyError);
      expect(err!.message).not.toContain(keys.p256dh.slice(0, 10));
    }
  });
});

describe("VAPID", () => {
  const pem = generateVapidPem();

  it("derives the public key and signs an ES256 JWT for the push service's origin", () => {
    const key = parseVapidKey(pem, "mailto:owner@example.test");
    expect(fromB64url(key.publicKey)).toHaveLength(65);
    const now = Date.UTC(2026, 10, 30, 12);
    const header = vapidAuthorization("https://web.push.apple.com/QGxyz?x=1", key, now);
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)!;
    expect(m).not.toBeNull();
    expect(JSON.parse(fromB64url(m[1]!).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(fromB64url(m[2]!).toString())).toEqual({ aud: "https://web.push.apple.com", exp: now / 1000 + 12 * 3600, sub: "mailto:owner@example.test" });
    expect(m[4]).toBe(key.publicKey);
    const pub = createPublicKey(pem);
    expect(verify("sha256", Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: "ieee-p1363" }, fromB64url(m[3]!))).toBe(true);
  });

  it("refuses other keys, a bad subject, and never puts key material in an error", () => {
    const rsa = "-----BEGIN PRIVATE KEY-----\nMIIBVQIBADANBgkqhkiG9w0BAQEFAASCAT8wggE7AgEAAkEA\n-----END PRIVATE KEY-----\n";
    expect(() => parseVapidKey(rsa, "mailto:a@example.test")).toThrow(VapidConfigError);
    expect(() => parseVapidKey("garbage", "mailto:a@example.test")).toThrow(/not a PEM private key/);
    expect(() => parseVapidKey(pem, "http://example.test")).toThrow(/mailto: address or an https: URL/);
    expect(() => parseVapidKey(pem, "")).toThrow(VapidConfigError);
    expect(parseVapidKey(pem, "https://dtmail.example.test").subject).toBe("https://dtmail.example.test");
    try {
      parseVapidKey(pem.replace("PRIVATE", "PUBLIC"), "mailto:a@example.test");
    } catch (e) {
      expect(String(e)).not.toContain(pem.split("\n")[1]!.slice(0, 12));
    }
  });

  it("loads from DT_VAPID_KEY_FILE; no variable or no file = push off", () => {
    const dir = mkdtempSync(join(tmpdir(), "vapid-"));
    const file = join(dir, "vapid-key.pem");
    expect(loadVapidKey({})).toBeNull();
    expect(loadVapidKey({ DT_VAPID_KEY_FILE: file, DT_VAPID_SUBJECT: "mailto:a@example.test" })).toBeNull();
    writeFileSync(file, pem, { mode: 0o600 });
    expect(loadVapidKey({ DT_VAPID_KEY_FILE: file, DT_VAPID_SUBJECT: "mailto:a@example.test" })?.publicKey).toBe(parseVapidKey(pem, "mailto:a@example.test").publicKey);
    expect(() => loadVapidKey({ DT_VAPID_KEY_FILE: file })).toThrow(VapidConfigError);
  });
});

describe("endpoint guard (SSRF)", () => {
  it("allows only https push services, and extra hosts only when configured", () => {
    for (const ok of [
      "https://web.push.apple.com/QH1x",
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
      "https://wns2-db5p.notify.windows.com/w/?token=AwYA",
    ]) expect(allowedEndpoint(ok)).toBe(ok);
    for (const bad of [
      "http://fcm.googleapis.com/fcm/send/x",
      "https://fcm.googleapis.com:8443/x",
      "https://evilfcm.googleapis.com.example/x",
      "https://googleapis.com/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://127.0.0.1/x",
      "https://localhost/x",
      "file:///etc/passwd",
      "not a url",
      `https://fcm.googleapis.com/${"a".repeat(1100)}`,
    ]) expect(allowedEndpoint(bad), bad).toBeNull();
    expect(allowedEndpoint("http://127.0.0.1:4999/push/1")).toBeNull();
    expect(allowedEndpoint("http://127.0.0.1:4999/push/1", ["127.0.0.1:4999"])).toBe("http://127.0.0.1:4999/push/1");
    expect(allowedEndpoint("http://127.0.0.1:5000/push/1", ["127.0.0.1:4999"])).toBeNull();
  });
});

describe("send outcome and backoff", () => {
  it("classifies push service answers", () => {
    expect(classify(201, null)).toEqual({ kind: "ok", status: 201 });
    expect(classify(410, null).kind).toBe("gone");
    expect(classify(404, null).kind).toBe("gone");
    expect(classify(429, "120")).toEqual({ kind: "retry", status: 429, retryAfter: 120 });
    expect(classify(503, "Wed, 21 Oct 2026 07:28:00 GMT")).toEqual({ kind: "retry", status: 503, retryAfter: null });
    expect(classify(413, null).kind).toBe("failed");
    expect(classify(403, null).kind).toBe("failed");
  });

  it("backs off 1 min, doubling, at most 6 h; Retry-After wins when longer", () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(9)).toBe(256 * 60_000);
    expect(backoffMs(10)).toBe(6 * 3600_000);
    expect(backoffMs(40)).toBe(6 * 3600_000);
    expect(backoffMs(1, 600)).toBe(600_000);
  });

  it("posts an encrypted body with the VAPID header, no redirects, and maps network errors to retry", async () => {
    const key = parseVapidKey(generateVapidPem(), "mailto:a@example.test");
    const s = subscriber();
    const seen: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const out = await sendWebPush({ endpoint: "https://fcm.googleapis.com/fcm/send/x", ...s.keys }, { title: "T" }, key, { fetch: fake, urgency: "high", ttl: 60 });
    expect(out).toEqual({ kind: "ok", status: 201 });
    const h = seen[0]!.init.headers as Record<string, string>;
    expect(seen[0]!.init.redirect).toBe("manual");
    expect(h["Content-Encoding"]).toBe("aes128gcm");
    expect([h.TTL, h.Urgency]).toEqual(["60", "high"]);
    expect(h.Authorization).toMatch(/^vapid t=.+, k=/);
    expect(JSON.parse(decryptPayload(seen[0]!.init.body as Buffer, s.priv, s.auth).toString())).toEqual({ title: "T" });
    const down = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await sendWebPush({ endpoint: "https://fcm.googleapis.com/fcm/send/x", ...s.keys }, {}, key, { fetch: down })).toEqual({ kind: "retry", status: null, retryAfter: null });
  });
});

describe("notification text", () => {
  const m = (over: Partial<NewMail> = {}): NewMail => ({ messageId: "msg1", snippet: null, mailboxId: "mb1", mailboxAddress: "ana@example.test", threadId: "th1", fromName: "Bor Kos", fromAddress: "bor@example.test", subject: "Ponudba", ...over });

  it("one message: sender and subject, opens its thread", () => {
    expect(newMailPayload({ locale: "sl", hideContent: false, items: [m()], badge: 3 })).toEqual({
      v: 1, kind: "mail", title: "Bor Kos", body: "Ponudba", tag: "message-msg1", url: "/mail/inbox?mailbox=mb1&thread=th1", badge: 3, count: 1, mailboxId: "mb1", threadId: "th1",
    });
    expect(newMailPayload({ locale: "sl", hideContent: false, items: [m({ fromName: null, subject: "  " })], badge: null })).toMatchObject({ title: "bor@example.test", body: "(brez zadeve)" });
    expect(newMailPayload({ locale: "en", hideContent: false, items: [m({ fromName: null, fromAddress: null, threadId: null })], badge: null })).toMatchObject({ title: "Unknown sender", tag: "message-msg1", url: "/mail/inbox?mailbox=mb1" });
  });

  it("shows the start of the message under the subject, plain text, one line break", () => {
    const p = newMailPayload({ locale: "sl", hideContent: false, items: [m({ snippet: "Pozdravljeni,\n\n  v priponki  je ponudba." })], badge: 1 });
    expect(p.body).toBe("Ponudba\nPozdravljeni, v priponki je ponudba.");
    expect(newMailPayload({ locale: "sl", hideContent: false, items: [m({ snippet: "   " })], badge: 1 }).body).toBe("Ponudba");
  });

  it("subject + snippet always fit the body limit; a long subject leaves the snippet what remains", () => {
    const long = newMailPayload({ locale: "sl", hideContent: false, items: [m({ subject: "s".repeat(500), snippet: "t".repeat(500) })], badge: 1 });
    expect(Array.from(long.body).length).toBeLessThanOrEqual(BODY_MAX);
    const [first, second] = long.body.split("\n");
    expect(Array.from(first!)).toHaveLength(80);
    expect(second!.endsWith("…")).toBe(true);
    expect(Array.from(long.body)).toHaveLength(BODY_MAX);
    expect(new TextEncoder().encode(JSON.stringify(long)).length).toBeLessThan(3000);
    // emoji count as one character each
    expect(Array.from(newMailPayload({ locale: "sl", hideContent: false, items: [m({ snippet: "🚀".repeat(400) })], badge: 1 }).body).length).toBeLessThanOrEqual(BODY_MAX);
  });

  it("hidden content: neither sender nor subject anywhere in the payload", () => {
    const p = newMailPayload({ locale: "sl", hideContent: true, items: [m()], badge: 1 });
    expect([p.title, p.body]).toEqual(["DT Mail", "Novo sporočilo v ana@example.test"]);
    expect(JSON.stringify(p)).not.toMatch(/Bor|bor@|Ponudba/);
    const many = newMailPayload({ locale: "sl", hideContent: true, items: [m(), m({ threadId: "th2" })], badge: 2 });
    expect(JSON.stringify(many)).not.toMatch(/Bor|bor@|Ponudba/);
  });

  it("several: a count with Slovenian plurals; one mailbox names it, several say DT Mail", () => {
    const items = (n: number, mailboxes = 1) => Array.from({ length: n }, (_, i) => m({ mailboxId: `mb${(i % mailboxes) + 1}`, threadId: `t${i}` }));
    expect(newMailPayload({ locale: "sl", hideContent: false, items: items(2), badge: 2 })).toMatchObject({ title: "ana@example.test", body: "2 novi sporočili", url: "/mail/inbox?mailbox=mb1", tag: "mailbox-mb1", threadId: null });
    expect(newMailPayload({ locale: "sl", hideContent: false, items: items(3), badge: 2 }).body).toBe("3 nova sporočila");
    expect(newMailPayload({ locale: "sl", hideContent: false, items: items(5, 2), badge: 5 })).toMatchObject({ title: "DT Mail", body: "5 novih sporočil", url: "/mail/inbox", tag: "new-mail", mailboxId: null });
    expect(newMailPayload({ locale: "en", hideContent: false, items: items(5), badge: 5 }).body).toBe("5 new messages");
    expect(() => newMailPayload({ locale: "sl", hideContent: false, items: [], badge: 0 })).toThrow(RangeError);
  });

  it("several with content: one notification per message (newest 3, own tags), a summary for the rest, sent first", () => {
    const list = (n: number, mailboxes = 1) => Array.from({ length: n }, (_, i) => m({ messageId: `m${i}`, mailboxId: `mb${(i % mailboxes) + 1}`, threadId: "th1", subject: `Tema ${i}`, snippet: `Besedilo ${i}` }));
    const three = newMailPayloads({ locale: "sl", hideContent: false, items: list(3), badge: 3 });
    expect(three.map((p) => p.body)).toEqual(["Tema 0\nBesedilo 0", "Tema 1\nBesedilo 1", "Tema 2\nBesedilo 2"]);
    // two messages of one thread still get their own notification
    expect(new Set(three.map((p) => p.tag)).size).toBe(3);
    expect(three.every((p) => p.title === "Bor Kos" && p.count === 1 && p.badge === 3)).toBe(true);

    const seven = newMailPayloads({ locale: "sl", hideContent: false, items: list(7), badge: 7 });
    expect(seven).toHaveLength(4);
    expect(seven[0]).toMatchObject({ title: "ana@example.test", body: "še 4 nova sporočila", tag: "more-mail", count: 4, threadId: null, url: "/mail/inbox?mailbox=mb1" });
    expect(seven.slice(1).map((p) => p.body.split("\n")[0])).toEqual(["Tema 4", "Tema 5", "Tema 6"]);
    expect(newMailPayloads({ locale: "sl", hideContent: false, items: list(4), badge: 4 })[0]!.body).toBe("še 1 novo sporočilo");
    expect(newMailPayloads({ locale: "en", hideContent: false, items: list(5, 2), badge: 5 })[0]).toMatchObject({ title: "DT Mail", body: "2 more new messages", url: "/mail/inbox", mailboxId: null });
    expect(() => newMailPayloads({ locale: "sl", hideContent: false, items: [], badge: 0 })).toThrow(RangeError);
  });

  it("several with hidden content: still the single count notification, no text of the mail", () => {
    const items = Array.from({ length: 6 }, (_, i) => m({ messageId: `m${i}`, subject: "Skrivnost", snippet: "Geslo je 1234" }));
    const out = newMailPayloads({ locale: "sl", hideContent: true, items, badge: 6 });
    expect(out).toEqual([newMailPayload({ locale: "sl", hideContent: true, items, badge: 6 })]);
    expect(JSON.stringify(out)).not.toMatch(/Skrivnost|Geslo|Bor|bor@/);
    const one = newMailPayloads({ locale: "sl", hideContent: true, items: [items[0]!], badge: 1 });
    expect(one).toHaveLength(1);
    expect(JSON.stringify(one)).not.toMatch(/Skrivnost|Geslo|Bor|bor@/);
  });

  it("clips long or odd text to a few lines, by characters", () => {
    expect(clip("a\u0000b\nc", 10)).toBe("a b c");
    expect(clip("🚀".repeat(100), 10)).toBe(`${"🚀".repeat(9)}…`);
    const p = newMailPayload({ locale: "sl", hideContent: false, items: [m({ fromName: "x".repeat(500), subject: "y".repeat(5000) })], badge: 1 });
    expect(Array.from(p.title)).toHaveLength(80);
    expect(Array.from(p.body)).toHaveLength(80);
    expect(testPayload("sl", null)).toMatchObject({ kind: "test", title: "DT Mail – testno obvestilo", tag: "test" });
  });
});

describe("app send notification (TASK-042c, ADR-076)", () => {
  const base = { outboxId: "0b0b0b0b-0000-4000-8000-000000000001", badge: 3 };
  it("names the app, shows the subject and where to undo; hidden content keeps the subject off", () => {
    const p = appSendPayload({ ...base, locale: "sl", hideContent: false, clientName: "Claude", subject: "Kosilo v petek" });
    expect(p).toEqual({ v: 1, kind: "app_send", title: "Claude bo poslal sporočilo", body: "Kosilo v petek\nRazveljavite v DT Mail.", tag: `app-send-${base.outboxId}`, url: "/mail/inbox", badge: 3, count: 0, mailboxId: null, threadId: null });
    const hidden = appSendPayload({ ...base, locale: "sl", hideContent: true, clientName: "Claude", subject: "Kosilo v petek" });
    expect(hidden.body).toBe("Odprite DT Mail, da ga pregledate ali razveljavite.");
    expect(JSON.stringify(hidden)).not.toContain("Kosilo");
    const en = appSendPayload({ ...base, locale: "en", hideContent: false, clientName: null, subject: "" });
    expect(en.title).toBe("A connected app will send a message");
    expect(en.body.split("\n")[1]).toBe("Undo in DT Mail.");
  });
  it("clips a long app name and subject", () => {
    const p = appSendPayload({ ...base, locale: "sl", hideContent: false, clientName: "A".repeat(200), subject: "S".repeat(500) });
    expect(Array.from(p.title).length).toBeLessThanOrEqual(TITLE_MAX);
    expect(Array.from(p.body).length).toBeLessThanOrEqual(BODY_MAX);
  });
});
