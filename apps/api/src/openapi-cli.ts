import "reflect-metadata";
import { writeFileSync } from "node:fs";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { stableJson } from "./openapi.js";
import { configureApp } from "./setup.js";

// Writes the OpenAPI document without a database or network: preview mode instantiates no provider (ADR-022).
// Usage: openapi-cli <out-file>
async function main(): Promise<void> {
  const out = process.argv[2];
  if (!out) throw new Error("usage: openapi-cli <out-file>");
  const app = await NestFactory.create(AppModule, { preview: true, logger: false, abortOnError: false });
  const document = configureApp(app);
  writeFileSync(out, stableJson(document));
  await app.close();
}

main().catch((error: unknown) => {
  console.error(`openapi-cli: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
