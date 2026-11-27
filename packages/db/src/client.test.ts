import { describe, expect, it } from "vitest";
import { parseCommand } from "./cli-args.js";
import { createDb, DbConfigError } from "./client.js";
import { migrations } from "./migrations/index.js";

describe("createDb", () => {
  it("refuses without PGHOST", () => {
    expect(() => createDb({ env: { PGDATABASE: "dtmail" } })).toThrow(DbConfigError);
    expect(() => createDb({ env: { PGDATABASE: "dtmail" } })).toThrow(/PGHOST/);
  });
  it("refuses without PGDATABASE", () => {
    expect(() => createDb({ env: { PGHOST: "127.0.0.1" } })).toThrow(/PGDATABASE/);
  });
  it("refuses an invalid PGPORT", () => {
    expect(() => createDb({ env: { PGHOST: "h", PGDATABASE: "d", PGPORT: "70000" } })).toThrow(/PGPORT/);
  });
  it("builds a client without connecting", async () => {
    const db = createDb({ env: { PGHOST: "127.0.0.1", PGDATABASE: "dtmail" } });
    await db.destroy();
  });
});

describe("migration registry", () => {
  it("has unique, sorted, prefixed names", () => {
    const names = Object.keys(migrations);
    expect(names.length).toBeGreaterThan(0);
    expect([...names].sort()).toEqual(names);
    for (const name of names) expect(name).toMatch(/^\d{4}_[a-z0-9_]+$/);
    expect(new Set(names.map((n) => n.slice(0, 4))).size).toBe(names.length);
  });
});

describe("parseCommand", () => {
  it.each(["latest", "down", "status"])("accepts %s", (c) => {
    expect(parseCommand([c])).toBe(c);
  });
  it.each([[[]], [["up"]], [["latest", "extra"]]])("rejects %j", (argv) => {
    expect(() => parseCommand(argv)).toThrow(/usage/);
  });
});
