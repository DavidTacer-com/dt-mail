// Run: node --test infra/ci/ (part of `pnpm test:sh`). Uses the real workspace graph of this checkout.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, workspaces, closure } from "./changes.mjs";

const ws = workspaces();
const run = (files, base = "dev") => decide(files, { base, ws });
const jobs = (r) => ["verify", "integration", "e2e", "images"].filter((k) => r[k]).join(",");

test("docs only: nothing runs", () => {
  assert.equal(jobs(run(["docs/tasks/TASK-040-ci-speed.md", "README.md", "docs/tasks/x/shot.png"])), "");
  assert.equal(run(["docs/a.md"]).docsOnly, true);
});

test("docs that a shell test reads still run verify", () => {
  assert.equal(jobs(run(["docs/SERVER.md"])), "verify");
});

test("web only: no integration, no images", () => {
  assert.equal(jobs(run(["apps/web/app/_components/Sidebar.tsx", "apps/web/e2e/shell.spec.ts"])), "verify,e2e");
});

test("api or worker only: no e2e", () => {
  assert.equal(jobs(run(["apps/api/src/drafts/drafts.service.ts"])), "verify,integration");
  assert.equal(jobs(run(["apps/worker/src/jobs/send.ts", "packages/db/src/migrations/0031_x.ts"])), "verify,integration");
});

test("a shared package reaches both", () => {
  assert.equal(jobs(run(["packages/core/src/index.ts"])), "verify,integration,e2e");
  assert.equal(jobs(run(["packages/mail-html/src/index.ts"])), "verify,integration,e2e");
});

test("web-only packages skip integration, api-only packages skip e2e", () => {
  assert.equal(jobs(run(["packages/tokens/src/index.ts"])), "verify,e2e");
  assert.equal(jobs(run(["packages/vault/src/index.ts"])), "verify,integration");
});

test("images: Dockerfile, manifests, lockfile, compose", () => {
  assert.equal(run(["Dockerfile"]).images, true);
  assert.equal(run(["apps/api/package.json"]).images, true);
  assert.equal(run(["infra/prod/compose.yml"]).images, true);
  assert.equal(run(["apps/web/next.config.ts"]).images, true);
  assert.equal(run(["apps/api/src/main.ts"]).images, false);
});

test("lockfile, workflow or root config run everything", () => {
  for (const f of ["pnpm-lock.yaml", ".github/workflows/ci.yml", "package.json"]) {
    assert.equal(jobs(run([f])), "verify,integration,e2e,images", f);
    assert.equal(run([f]).full, true, f);
  }
  // Test-runner and lint config change what the three suites do, not what the images contain.
  for (const f of ["infra/ci/changes.mjs", "vitest.config.ts", "eslint.config.js"]) {
    assert.equal(jobs(run([f])), "verify,integration,e2e", f);
    assert.equal(run([f]).full, true, f);
  }
});

test("release PRs (base main) run everything, full matrix", () => {
  const r = run(["apps/web/app/page.tsx"], "main");
  assert.equal(jobs(r), "verify,integration,e2e,images");
  assert.equal(r.full, true);
});

test("local stack files reach integration only", () => {
  assert.equal(jobs(run(["docker-compose.yml"])), "verify,integration");
  assert.equal(jobs(run(["infra/deploy/smoke.sh"])), "verify");
});

test("empty file list fails safe", () => {
  assert.equal(jobs(run([])), "verify,integration,e2e,images");
});

test("a mixed change takes the union", () => {
  assert.equal(jobs(run(["apps/web/a.tsx", "apps/api/src/b.ts"])), "verify,integration,e2e");
});

test("graph: the web closure holds api-client; the integration closure holds every package with an int test", () => {
  assert.ok(closure(ws, ["@dt-mail/web"]).includes("packages/api-client"));
  const int = [...ws].filter(([, v]) => v.int).map(([n]) => n);
  const dirs = closure(ws, ["@dt-mail/api", "@dt-mail/worker", ...int]);
  for (const n of int) assert.ok(dirs.includes(ws.get(n).dir));
});
