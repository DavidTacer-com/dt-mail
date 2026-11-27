import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { Global, Inject, Injectable, Module } from "@nestjs/common";
import type { Vault } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import { VAULT, type VaultRef } from "../auth/vault.provider.js";

// Capability URLs (TASK-030a): links the sandboxed mail iframe can load without a cookie — remote images through the
// image proxy, attachments. The token itself is the permission: it binds tenant, user, target and expiry and is signed
// with HMAC-SHA256 under a key derived (HKDF) from the vault's master key, so there is no extra secret. Every loaded
// key version verifies; the active one signs.

export const CAPABILITY_TTL_MS = 60 * 60_000;
const MAX_URL = 2048;
/** Longest token sign() emits and verify() accepts: one URL path segment, well under common proxy limits (8 KB). */
export const MAX_TOKEN = 4096;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type CapabilityClaims =
  | { kind: "img"; tenantId: string; userId: string; messageId: string; url: string; exp: number }
  | { kind: "att"; tenantId: string; userId: string; attachmentId: string; disposition: "inline" | "attachment"; exp: number };

/** The vault key is not loaded: callers render images blocked / attachments unavailable. */
export class CapabilityUnavailableError extends Error {
  override name = "CapabilityUnavailableError";
}

const derive = (master: Buffer): Buffer => Buffer.from(hkdfSync("sha256", master, Buffer.alloc(0), "dt-mail/capability-url/v1", 32));

/** Pure signer/verifier over a vault (unit-tested without Nest). */
export class CapabilitySigner {
  private readonly keys = new Map<number, Buffer>();

  constructor(private readonly vault: Vault) {}

  private key(version: number): Buffer | undefined {
    let k = this.keys.get(version);
    if (!k) {
      const master = this.vault.keys.key(version);
      if (!master) return undefined;
      k = derive(master);
      this.keys.set(version, k);
    }
    return k;
  }

  sign(claims: CapabilityClaims): string {
    const version = this.vault.keys.active;
    const payload = Buffer.from(JSON.stringify({ v: 1, k: version, ...claims }), "utf8").toString("base64url");
    const mac = createHmac("sha256", this.key(version)!).update(`dt-mail/cap/v1|${payload}`).digest("base64url");
    const token = `${payload}.${mac}`;
    if (token.length > MAX_TOKEN) throw new TypeError("capability token too long");
    return token;
  }

  /** The claims of a valid, unexpired token of the given kind, or null. Never throws on input. */
  verify<K extends CapabilityClaims["kind"]>(token: string, kind: K, now: number = Date.now()): Extract<CapabilityClaims, { kind: K }> | null {
    if (token.length > MAX_TOKEN) return null;
    const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) return null;
    let claims: (CapabilityClaims & { v?: unknown; k?: unknown }) | null;
    try {
      claims = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")) as CapabilityClaims & { v?: unknown; k?: unknown };
    } catch {
      return null;
    }
    if (!claims || typeof claims !== "object" || claims.v !== 1 || typeof claims.k !== "number") return null;
    const key = this.key(claims.k);
    if (!key) return null;
    const expected = createHmac("sha256", key).update(`dt-mail/cap/v1|${m[1]}`).digest();
    const given = Buffer.from(m[2]!, "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    // Canonical encoding only: the last base64url character has spare bits, so four spellings would decode the same.
    if (given.toString("base64url") !== m[2]) return null;
    if (typeof claims.exp !== "number" || claims.exp <= now) return null;
    const c = claims as Record<string, unknown>;
    const str = (x: unknown) => typeof x === "string";
    if (c.kind !== kind || !str(c.tenantId) || !str(c.userId)) return null;
    if (kind === "img" && !(UUID.test(String(c.messageId)) && str(c.url))) return null;
    if (kind === "att" && !(UUID.test(String(c.attachmentId)) && (c.disposition === "inline" || c.disposition === "attachment"))) return null;
    const rest: Record<string, unknown> = { ...c };
    delete rest.v;
    delete rest.k;
    return rest as Extract<CapabilityClaims, { kind: K }>;
  }
}

/**
 * The normalized form of an absolute http(s) URL (`URL.href`: ASCII, percent-encoded, punycode host), at most 2048
 * characters; anything else throws TypeError. The token carries this form, which is what the proxy will fetch.
 */
export function normalizeImageUrl(url: string): string {
  if (!URL.canParse(url)) throw new TypeError("image URL is not absolute");
  const parsed = new URL(url);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new TypeError("image URL must be http or https");
  if (parsed.username || parsed.password) throw new TypeError("image URL must not carry credentials");
  if (parsed.href.length > MAX_URL) throw new TypeError("image URL too long");
  return parsed.href;
}

function assertUuid(id: string, what: string): void {
  if (!UUID.test(id)) throw new TypeError(`${what} must be a lower-case UUID`);
}

@Injectable()
export class CapabilityUrls {
  private signer: CapabilitySigner | undefined;

  constructor(@Inject(VAULT) private readonly vault: VaultRef) {}

  private get(): CapabilitySigner {
    if (!this.signer) {
      try {
        this.signer = new CapabilitySigner(this.vault.get());
      } catch {
        throw new CapabilityUnavailableError("capability signing key not available");
      }
    }
    return this.signer;
  }

  /** `/api/v1/img/<token>`: binds tenant, user, message, URL and a 1-hour expiry. */
  signImageUrl(principal: Principal, messageId: string, url: string): string {
    assertUuid(messageId, "messageId");
    const href = normalizeImageUrl(url);
    const token = this.get().sign({ kind: "img", tenantId: principal.tenantId, userId: principal.userId, messageId, url: href, exp: Date.now() + CAPABILITY_TTL_MS });
    return `/api/v1/img/${token}`;
  }

  /** `/api/v1/attachments/<id>/content?disposition=<d>&t=<token>`: binds tenant, user, attachment, disposition, expiry. */
  signAttachmentUrl(principal: Principal, attachmentId: string, disposition: "inline" | "attachment"): string {
    assertUuid(attachmentId, "attachmentId");
    const token = this.get().sign({ kind: "att", tenantId: principal.tenantId, userId: principal.userId, attachmentId, disposition, exp: Date.now() + CAPABILITY_TTL_MS });
    return `/api/v1/attachments/${attachmentId}/content?disposition=${disposition}&t=${token}`;
  }

  /**
   * For the image proxy and attachment endpoints (TASK-030c, `apps/api/src/media/`): claims of a valid token of that kind, or null. The
   * consumer still checks: `tenantId` equals the request host's tenant; the message or attachment exists and belongs to
   * that tenant and user; the user is active; it serves `claims.disposition` / `claims.url`, never the query values.
   */
  verify<K extends CapabilityClaims["kind"]>(token: string, kind: K): Extract<CapabilityClaims, { kind: K }> | null {
    try {
      return this.get().verify(token, kind);
    } catch {
      return null;
    }
  }
}

@Global()
@Module({ providers: [CapabilityUrls], exports: [CapabilityUrls] })
export class CapabilityModule {}
