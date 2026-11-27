import type { Migration } from "kysely/migration";
import * as m0001 from "./0001_baseline.js";

// Static registry (no file-system scanning, ADR-020). Add each new migration here; names sort by prefix.
export const migrations: Readonly<Record<string, Migration>> = {
  "0001_baseline": m0001,
};
