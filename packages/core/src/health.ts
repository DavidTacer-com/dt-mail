/** Services that report health. One shape for all of them (TASK-003, ADR-017). */
export type ServiceName = "web" | "api" | "worker";

export type CheckResult = "ok" | "fail";

export interface HealthReport {
  /** "degraded" when a dependency check failed (answered with HTTP 503). */
  status: "ok" | "degraded";
  service: ServiceName;
  /** Commit SHA the image was built from, or "local" outside an image. */
  sha: string;
  /** Process start time, ISO 8601. */
  startedAt: string;
  /** Dependency checks, e.g. `{ db: "ok" }` (api, TASK-004b). Absent for services without dependencies. */
  checks?: Record<string, CheckResult>;
}

/**
 * Builds the health response. `sha` comes from the image (`DT_GIT_SHA`); unset or empty means a local run.
 */
export function healthReport(
  service: ServiceName,
  sha: string | undefined,
  startedAt: Date,
  checks?: Record<string, CheckResult>,
): HealthReport {
  const report: HealthReport = {
    status: checks && Object.values(checks).includes("fail") ? "degraded" : "ok",
    service,
    sha: sha && sha.trim() !== "" ? sha.trim() : "local",
    startedAt: startedAt.toISOString(),
  };
  if (checks) report.checks = checks;
  return report;
}
