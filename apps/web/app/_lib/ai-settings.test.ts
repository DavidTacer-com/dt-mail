import { describe, expect, it } from "vitest";
import { aiErrorKey, endpointFields, endpointInput, missingKey, offeredModes, readyModes, usagePercent } from "./ai-settings";
import { ApiError, type AiSettings } from "./api/types";

const base = { managedAllowed: false, managedAvailable: false, key: null, mode: "off", reason: "off" } as unknown as AiSettings;

describe("AI settings helpers (TASK-027)", () => {
  it("offers the managed plan only when allowed and available", () => {
    expect(offeredModes(base)).toEqual(["byok"]);
    expect(offeredModes({ ...base, managedAllowed: true })).toEqual(["byok"]);
    expect(offeredModes({ ...base, managedAllowed: true, managedAvailable: true })).toEqual(["managed", "byok"]);
  });

  it("lists the modes that work now", () => {
    expect(readyModes(base)).toEqual([]);
    expect(readyModes({ ...base, key: { label: "Anthropic ••••1234", source: "user" } })).toEqual(["byok"]);
    expect(readyModes({ ...base, managedAllowed: true, managedAvailable: true, key: { label: "x", source: "user" } })).toEqual(["managed", "byok"]);
  });

  it("rounds usage but never shows 0 % for some use and caps at 100", () => {
    expect([usagePercent(0, 100), usagePercent(1, 2_000_000), usagePercent(240_000, 2_000_000), usagePercent(3_000_000, 2_000_000), usagePercent(5, null)]).toEqual([0, 1, 12, 100, 0]);
  });

  it("explains what is missing", () => {
    expect(missingKey(base, null)).toBe("settings.ai.missing.key");
    expect(missingKey({ ...base, managedAllowed: true, managedAvailable: true }, null)).toBe("settings.ai.missing.pick");
    expect(missingKey({ ...base, managedAllowed: true, managedAvailable: true }, "byok")).toBe("settings.ai.missing.key");
    expect(missingKey({ ...base, mode: "byok", reason: "no_key" }, null)).toBe("settings.ai.missing.key");
    expect(missingKey({ ...base, mode: "managed", reason: "managed_unavailable" }, null)).toBe("settings.ai.missing.unavailable");
    expect(missingKey({ ...base, mode: "byok", reason: null }, null)).toBeNull();
  });

  it("maps api errors to messages", () => {
    expect(aiErrorKey(new ApiError(422, "ai_key_invalid"))).toBe("settings.ai.err.keyInvalid");
    expect(aiErrorKey(new ApiError(429, "rate_limited", [], 60))).toBe("settings.ai.err.tooMany");
    expect(aiErrorKey(new ApiError(429, "ai_quota_exceeded"))).toBe("settings.ai.err.quota");
    expect(aiErrorKey(new ApiError(502, "ai_provider_error"))).toBe("settings.ai.err.provider");
    expect(aiErrorKey(new ApiError(503, "unavailable"))).toBe("settings.ai.err.unavailable");
    expect(aiErrorKey(new ApiError(400, "validation_failed", [{ field: "mode", issue: "managed_not_allowed" }]))).toBe("settings.ai.missing.managed");
    expect(aiErrorKey(new Error("x"))).toBe("settings.ai.err.generic");
  });

  it("OpenAI-compatible endpoint fields: stored values or empty, empty sent as the default (TASK-073)", () => {
    expect(endpointFields({ endpoint: null })).toEqual({ baseUrl: "", modelFast: "", modelSmart: "" });
    expect(endpointFields({ endpoint: { baseUrl: "https://openrouter.ai/api/v1", modelFast: null, modelSmart: "x/y" } })).toEqual({ baseUrl: "https://openrouter.ai/api/v1", modelFast: "", modelSmart: "x/y" });
    expect(endpointInput({ baseUrl: "  ", modelFast: " gpt-5.6-luna ", modelSmart: "" })).toEqual({ baseUrl: null, modelFast: "gpt-5.6-luna", modelSmart: null });
  });

  it("names endpoint and provider-switch errors (TASK-073)", () => {
    const err = (issue: string, field = "baseUrl") => new ApiError(400, "validation_failed", [{ field, issue }]);
    expect(aiErrorKey(err("not_allowed"))).toBe("settings.ai.err.baseUrl");
    expect(aiErrorKey(err("not_https"))).toBe("settings.ai.err.baseUrl");
    expect(aiErrorKey(err("unresolvable"))).toBe("settings.ai.err.baseUrlUnresolvable");
    expect(aiErrorKey(err("required", "apiKey"))).toBe("settings.ai.err.keyRequired");
  });
});
