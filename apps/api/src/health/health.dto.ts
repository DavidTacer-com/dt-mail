import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import type { CheckResult, HealthReport, ServiceName } from "@dt-mail/core";

export class HealthChecksDto {
  @ApiProperty({ type: String, enum: ["ok", "fail"] }) db!: CheckResult;
}

export class HealthDto implements HealthReport {
  @ApiProperty({ type: String, enum: ["ok", "degraded"] }) status!: "ok" | "degraded";
  @ApiProperty({ type: String, enum: ["web", "api", "worker"] }) service!: ServiceName;
  @ApiProperty({ type: String, description: "Commit SHA of the image, or local" }) sha!: string;
  @ApiProperty({ type: String, format: "date-time" }) startedAt!: string;
  @ApiPropertyOptional({ type: () => HealthChecksDto }) checks?: { db: CheckResult };
}
