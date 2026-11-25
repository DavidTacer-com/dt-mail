import { Controller, Get, Header } from "@nestjs/common";
import { healthReport, type HealthReport } from "@dt-mail/core";

const startedAt = new Date();

/** Liveness for the deploy smoke check (TASK-003). No auth; TASK-004 adds a database check. */
@Controller("health")
export class HealthController {
  @Get()
  @Header("Cache-Control", "no-store")
  get(): HealthReport {
    return healthReport("api", process.env.DT_GIT_SHA, startedAt);
  }
}
