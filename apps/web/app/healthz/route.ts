import { healthReport } from "@dt-mail/core";

// Operational endpoint for the deploy smoke check (TASK-003); the only route handler in the web app (ADR-017).
export const dynamic = "force-dynamic";

const startedAt = new Date();

export function GET(): Response {
  return Response.json(healthReport("web", process.env.DT_GIT_SHA, startedAt), {
    headers: { "Cache-Control": "no-store" },
  });
}
