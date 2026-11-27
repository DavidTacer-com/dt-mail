import { createFakeApi } from "./fake";
import { createLiveApi } from "./live";
import type { MailApi } from "./types";

export * from "./types";
export * from "./threads";

/**
 * Live API by default. A build with NEXT_PUBLIC_DT_API=fake uses synthetic data (UI work without a backend); there
 * `?fake=fail|slow|tenant` exercise the error, loading and white-label states.
 */
export function createApi(location: { origin: string; search: string } | null): MailApi {
  if (process.env.NEXT_PUBLIC_DT_API !== "fake") return createLiveApi(location?.origin ?? "");
  const mode = new URLSearchParams(location?.search ?? "").get("fake");
  return createFakeApi({
    fail: mode === "fail",
    delay: mode === "slow" ? 1500 : 0,
    ...(mode === "tenant" ? { tenantTokens: { brand: "#FF6600", ink: "#102030" } } : {}),
  });
}
