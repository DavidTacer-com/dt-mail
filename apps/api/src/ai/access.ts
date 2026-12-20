import type { AiMode, AiProviderKind } from "@dt-mail/db";

// Access resolution of the AI gateway (TASK-026, ADR-014): user setting first, then tenant; off by default. Pure, so
// every combination is unit-tested.

export interface ScopeSettings {
  mode: AiMode | null;
  credentialId: string | null;
  keyLast4: string | null;
  managedAllowed: boolean;
  managedMonthlyTokens: number | null;
  /** Provider of this row's key (TASK-073); absent = Anthropic. */
  provider?: AiProviderKind;
  /** OpenAI-compatible only: base URL and model ids (null = defaults). */
  baseUrl?: string | null;
  modelFast?: string | null;
  modelSmart?: string | null;
}

/** Where a BYOK key is used: the provider of the row the key came from (TASK-073). */
export type ProviderTarget = { kind: "anthropic" } | { kind: "openai"; baseUrl: string | null; modelFast: string | null; modelSmart: string | null };

export function targetOf(s: ScopeSettings): ProviderTarget {
  return s.provider === "openai" ? { kind: "openai", baseUrl: s.baseUrl ?? null, modelFast: s.modelFast ?? null, modelSmart: s.modelSmart ?? null } : { kind: "anthropic" };
}

export interface AccessInput {
  /** The caller's own row (absent = never set). */
  user?: ScopeSettings | undefined;
  /** The tenant's row (absent = off). */
  tenant?: ScopeSettings | undefined;
  /** The platform key is configured on this server. */
  managedKeyAvailable: boolean;
  defaultMonthlyTokens: number;
}

/** Why a call cannot be made; the api answers `ai_off` (403) or `unavailable` (503) with it. */
export type Refusal = "off" | "no_key" | "managed_not_allowed" | "managed_unavailable";

export type Access =
  | { kind: "refused"; mode: AiMode; reason: Refusal }
  /** `credentialUserId` null = the tenant's key. */
  | { kind: "byok"; credentialId: string; credentialUserId: string | null; keyLast4: string; target: ProviderTarget }
  | { kind: "managed"; monthlyTokens: number };

export function effectiveMode(input: Pick<AccessInput, "user" | "tenant">): AiMode {
  return input.user?.mode ?? input.tenant?.mode ?? "off";
}

export function managedAllowed(input: Pick<AccessInput, "user" | "tenant">): boolean {
  return !!input.user?.managedAllowed || !!input.tenant?.managedAllowed;
}

export function monthlyTokens(input: Pick<AccessInput, "user" | "tenant" | "defaultMonthlyTokens">): number {
  return input.user?.managedMonthlyTokens ?? input.tenant?.managedMonthlyTokens ?? input.defaultMonthlyTokens;
}

export function resolveAccess(input: AccessInput & { userId: string }): Access {
  const mode = effectiveMode(input);
  if (mode === "off") return { kind: "refused", mode, reason: "off" };
  if (mode === "byok") {
    // The user's own key first, then the tenant's.
    const u = input.user;
    if (u?.credentialId && u.keyLast4) return { kind: "byok", credentialId: u.credentialId, credentialUserId: input.userId, keyLast4: u.keyLast4, target: targetOf(u) };
    const t = input.tenant;
    if (t?.credentialId && t.keyLast4) return { kind: "byok", credentialId: t.credentialId, credentialUserId: null, keyLast4: t.keyLast4, target: targetOf(t) };
    return { kind: "refused", mode, reason: "no_key" };
  }
  if (!managedAllowed(input)) return { kind: "refused", mode, reason: "managed_not_allowed" };
  if (!input.managedKeyAvailable) return { kind: "refused", mode, reason: "managed_unavailable" };
  return { kind: "managed", monthlyTokens: monthlyTokens(input) };
}

/** Start of the quota month (UTC) and of the next one. */
export function quotaPeriod(now: Date): { start: Date; end: Date } {
  return { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) };
}
