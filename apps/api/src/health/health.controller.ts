import { Controller, Get, Header, Inject, Res } from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse, ApiTags } from "@nestjs/swagger";
import { healthReport } from "@dt-mail/core";
import type { HttpResponse } from "../common/http.js";
import { Public } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { DB_PING, type DbPing } from "../db/db.module.js";
import { HealthDto } from "./health.dto.js";

const startedAt = new Date();

/** Liveness for the deploy smoke check (TASK-003) with a database check (TASK-004b). No auth. */
@ApiTags("health")
@Public()
@Controller("health")
export class HealthController {
  constructor(@Inject(DB_PING) private readonly ping: DbPing) {}

  @Get()
  @Header("Cache-Control", "no-store")
  @ApiOkResponse({ type: HealthDto })
  @ApiServiceUnavailableResponse({ type: HealthDto, description: "A dependency check failed (status degraded)" })
  @ApiErrors()
  async get(@Res({ passthrough: true }) res: HttpResponse): Promise<HealthDto> {
    const db = await this.ping().then(
      () => "ok" as const,
      () => "fail" as const,
    );
    const report = healthReport("api", process.env.DT_GIT_SHA, startedAt, { db }) as HealthDto;
    if (report.status !== "ok") res.status(503);
    return report;
  }
}
