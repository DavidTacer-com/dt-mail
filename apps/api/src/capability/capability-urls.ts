import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { Global, Inject, Injectable, Module } from "@nestjs/common";
import type { Vault } from "@dt-mail/vault";
import type { Principal } from "../auth/principal.js";
import { lazyVault, type VaultRef } from "../auth/vault.provider.js";

// Capability URLs (TASK-031): links the sandboxed mail iframe can load without a cookie — remote images through the
// image proxy, attachments. The token itself is the permission: it binds tenant, user, target and expiry and is signed
// with HMAC-SHA256 under a key derived (HKDF) from the vault's master key, so there is no extra secret. Every loaded
// key version verifies; the active one signs.

export const CAPABILITY_TTL_MS = 60 * 60_000;
const MAX_URL = 2048;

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
    return `${payload}.${mac}`;
  }

  /** The claims of a valid, unexpired token, or null. Never throws on input. */
  verify(token: string, now: number = Date.now()): CapabilityClaims | null {
    if (token.length > 4096) return null;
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
    if (typeof claims.exp !== "number" || claims.exp <= now) return null;
    const rest: Record<string, unknown> = { ...claims };
    delete rest.v;
    delete rest.k;
    return rest as CapabilityClaims;
  }
}

/** Only absolute http(s) URLs of reasonable length are signable (the proxy fetches nothing else). */
export function assertImageUrl(url: string): void {
  if (url.length > MAX_URL) throw new TypeError("image URL too long");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TypeError("image URL is not absolute");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new TypeError("image URL must be http or https");
}

/** Injection token for tests. */
export const CAPABILITY_VAULT = Symbol("CAPABILITY_VAULT");

@Injectable()
export class CapabilityUrls {
  private signer: CapabilitySigner | undefined;

  constructor(@Inject(CAPABILITY_VAULT) private readonly vault: VaultRef) {}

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
    assertImageUrl(url);
    const token = this.get().sign({ kind: "img", tenantId: principal.tenantId, userId: principal.userId, messageId, url, exp: Date.now() + CAPABILITY_TTL_MS });
    return `/api/v1/img/${token}`;
  }

  /** `/api/v1/attachments/<id>/content?disposition=<d>&t=<token>`: binds tenant, user, attachment, disposition, expiry. */
  signAttachmentUrl(principal: Principal, attachmentId: string, disposition: "inline" | "attachment"): string {
    const token = this.get().sign({ kind: "att", tenantId: principal.tenantId, userId: principal.userId, attachmentId, disposition, exp: Date.now() + CAPABILITY_TTL_MS });
    return `/api/v1/attachments/${encodeURIComponent(attachmentId)}/content?disposition=${disposition}&t=${token}`;
  }

  /** For the image proxy and attachment endpoints (TASK-031 follow-up): claims of a valid token, or null. */
  verify(token: string): CapabilityClaims | null {
    try {
      return this.get().verify(token);
    } catch {
      return null;
    }
  }
}

@Global()
@Module({
  providers: [{ provide: CAPABILITY_VAULT, useFactory: () => lazyVault() }, CapabilityUrls],
  exports: [CapabilityUrls],
})
export class CapabilityModule {}
