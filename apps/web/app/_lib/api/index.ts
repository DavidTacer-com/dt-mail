import { createFakeApi } from "./fake";
import type { MailApi } from "./types";

export * from "./types";

/**
 * The shell talks to /api/v1 only through this interface (ADR-013). Until stream A/B ship the endpoints
 * (`/me` theme, `/mailboxes`, `/views`), every build uses the fake. `?fake=fail` and `?fake=slow` exercise
 * the error and loading states.
 */
export function createApi(search = ""): MailApi {
  const mode = new URLSearchParams(search).get("fake");
  return createFakeApi({ fail: mode === "fail", delay: mode === "slow" ? 1500 : 0 });
}
