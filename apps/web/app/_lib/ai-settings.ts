import type { MessageKey } from "@dt-mail/i18n";
import { ApiError, type AiSettings } from "./api/types";

/** The privacy policy page (the Owner's text, outside the app; ADR-060). Build-time override for other deployments. */
export const PRIVACY_URL = process.env.NEXT_PUBLIC_DT_PRIVACY_URL ?? "/privacy";

export type AiMode = "managed" | "byok";

/** Modes the user can pick: the managed plan only when the api says it is allowed and available; own key always. */
export function offeredModes(s: Pick<AiSettings, "managedAllowed" | "managedAvailable">): AiMode[] {
  return s.managedAllowed && s.managedAvailable ? ["managed", "byok"] : ["byok"];
}

/** Modes that would work right now, for "turn on" to pick by itself when there is exactly one. */
export function readyModes(s: Pick<AiSettings, "managedAllowed" | "managedAvailable" | "key">): AiMode[] {
  return [...(s.managedAllowed && s.managedAvailable ? (["managed"] as const) : []), ...(s.key ? (["byok"] as const) : [])];
}

/** Share of the monthly quota used, 0–100; a little use never rounds down to 0. */
export function usagePercent(used: number, quota: number | null): number {
  if (!quota || quota <= 0 || used <= 0) return 0;
  return Math.min(100, Math.max(1, Math.round((used / quota) * 100)));
}

/** What is missing when the switch is on but the mode cannot work yet. */
export function missingKey(s: AiSettings, picked: AiMode | null): MessageKey | null {
  if (picked === "byok" && !s.key) return "settings.ai.missing.key";
  if (s.mode !== "off") {
    if (s.reason === "no_key") return "settings.ai.missing.key";
    if (s.reason === "managed_not_allowed") return "settings.ai.missing.managed";
    if (s.reason === "managed_unavailable") return "settings.ai.missing.unavailable";
    return null;
  }
  if (picked === "byok") return "settings.ai.missing.key";
  return offeredModes(s).length > 1 ? "settings.ai.missing.pick" : "settings.ai.missing.key";
}

/** One clear sentence per api error (`docs/technical/ai.md`); never the server's own text. */
export function aiErrorKey(error: unknown): MessageKey {
  if (!(error instanceof ApiError)) return "settings.ai.err.generic";
  if (error.code === "ai_key_invalid") return "settings.ai.err.keyInvalid";
  if (error.code === "ai_quota_exceeded") return "settings.ai.err.quota";
  if (error.code === "ai_provider_error") return "settings.ai.err.provider";
  if (error.status === 429 || error.code === "rate_limited") return "settings.ai.err.tooMany";
  if (error.status === 503 || error.code === "unavailable") return "settings.ai.err.unavailable";
  const baseUrl = error.details.find((d) => d.field === "baseUrl")?.issue;
  if (baseUrl) return baseUrl === "unresolvable" ? "settings.ai.err.baseUrlUnresolvable" : "settings.ai.err.baseUrl";
  if (error.details.some((d) => d.field === "apiKey" && d.issue === "required")) return "settings.ai.err.keyRequired";
  const mode = error.details.find((d) => d.field === "mode")?.issue;
  if (mode === "no_key") return "settings.ai.missing.key";
  if (mode === "managed_not_allowed") return "settings.ai.missing.managed";
  return "settings.ai.err.generic";
}

export type AiProvider = AiSettings["provider"];
export interface EndpointFields {
  baseUrl: string;
  modelFast: string;
  modelSmart: string;
}

/** The stored OpenAI-compatible endpoint as form values (empty = the default). */
export function endpointFields(s: Pick<AiSettings, "endpoint">): EndpointFields {
  return { baseUrl: s.endpoint?.baseUrl ?? "", modelFast: s.endpoint?.modelFast ?? "", modelSmart: s.endpoint?.modelSmart ?? "" };
}

/** The endpoint part of `PUT /ai/settings` (TASK-073): trimmed, an empty field sent as null (= the default). */
export function endpointInput(f: EndpointFields): { baseUrl: string | null; modelFast: string | null; modelSmart: string | null } {
  const v = (x: string) => x.trim() || null;
  return { baseUrl: v(f.baseUrl), modelFast: v(f.modelFast), modelSmart: v(f.modelSmart) };
}
