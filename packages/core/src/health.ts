/** Services that report health. One shape for all of them (TASK-003, ADR-017). */
export type ServiceName = "web" | "api" | "worker";

export interface HealthReport {
  status: "ok";
  service: ServiceName;
  /** Commit SHA the image was built from, or "local" outside an image. */
  sha: string;
  /** Process start time, ISO 8601. */
  startedAt: string;
}

/**
 * Builds the health response. `sha` comes from the image (`DT_GIT_SHA`); unset or empty means a local run.
 */
export function healthReport(service: ServiceName, sha: string | undefined, startedAt: Date): HealthReport {
  return {
    status: "ok",
    service,
    sha: sha && sha.trim() !== "" ? sha.trim() : "local",
    startedAt: startedAt.toISOString(),
  };
}
