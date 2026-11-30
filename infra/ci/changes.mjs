#!/usr/bin/env node
// Decides which CI jobs a pull request needs (TASK-040, ADR-056). No dependencies, no third-party action.
//
//   git diff --no-renames --name-only HEAD^1 HEAD | node infra/ci/changes.mjs --base dev
//
// Prints `key=value` lines (the format of $GITHUB_OUTPUT) and a Markdown table on stderr. The areas come from the
// workspace dependency graph, so a new package or dependency is picked up without editing this file. Anything the
// rules do not recognise runs `verify` only; anything that could change every job runs everything. A failing or empty
// file list means "run everything" (never a silent skip).
import { readdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";

const GLOBAL = [
  /^package\.json$/, /^pnpm-lock\.yaml$/, /^pnpm-workspace\.yaml$/, /^tsconfig[^/]*\.json$/, /^\.nvmrc$/, /^\.npmrc$/,
  /^eslint\.config\.[cm]?js$/, /^vitest[^/]*\.ts$/, /^\.github\//, /^infra\/ci\//,
];
const INTEGRATION_EXTRA = [/^docker-compose\.yml$/, /^infra\/local\//];
const IMAGE_FILES = [
  /^Dockerfile$/, /^\.dockerignore$/, /^pnpm-lock\.yaml$/, /^pnpm-workspace\.yaml$/, /(^|\/)package\.json$/, /^tsconfig[^/]*\.json$/,
  /^\.nvmrc$/, /^apps\/web\/next\.config\.[cm]?[jt]s$/, /^infra\/prod\/compose\.yml$/, /^\.github\//,
];
const DOCS = [/^docs\//, /\.md$/, /^LICENSE$/];
// Docs that a shell test or the generated-contract check reads (infra/prod/server-doc.test.sh): `verify` must run.
const DOCS_UNDER_TEST = [/^docs\/SERVER\.md$/];

export function workspaces(root = ".") {
  const out = new Map(); // name -> { dir, deps: Set<name>, int: boolean }
  for (const group of ["apps", "packages"]) {
    if (!existsSync(join(root, group))) continue;
    for (const d of readdirSync(join(root, group))) {
      const dir = `${group}/${d}`;
      const file = join(root, dir, "package.json");
      if (!existsSync(file)) continue;
      const pkg = JSON.parse(readFileSync(file, "utf8"));
      const deps = new Set(
        Object.entries({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })
          .filter(([, v]) => String(v).startsWith("workspace:")).map(([k]) => k),
      );
      out.set(pkg.name, { dir, deps, int: hasIntTests(join(root, dir, "src")) });
    }
  }
  return out;
}

function hasIntTests(dir) {
  if (!existsSync(dir)) return false;
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory() ? hasIntTests(p) : e.endsWith(".int.test.ts")) return true;
  }
  return false;
}

export function closure(ws, roots) {
  const seen = new Set();
  const walk = (n) => { if (!seen.has(n) && ws.has(n)) { seen.add(n); ws.get(n).deps.forEach(walk); } };
  roots.forEach(walk);
  return [...seen].map((n) => ws.get(n).dir);
}

const inDirs = (file, dirs) => dirs.some((d) => file.startsWith(`${d}/`));
const any = (file, res) => res.some((r) => r.test(file));

export function decide(files, { base = "dev", ws = workspaces() } = {}) {
  const everything = { verify: true, integration: true, e2e: true, images: true, full: true, docsOnly: false };
  if (files.length === 0) return { ...everything, reason: "no file list: run everything" };

  const docs = (f) => any(f, DOCS) && !any(f, GLOBAL);
  const code = files.filter((f) => !docs(f));
  const docsOnly = code.length === 0;
  const verify = !docsOnly || files.some((f) => any(f, DOCS_UNDER_TEST));
  if (docsOnly) return { verify, integration: false, e2e: false, images: false, full: false, docsOnly, reason: "docs only" };

  const intDirs = closure(ws, [...ws].filter(([n, v]) => v.int || n === "@dt-mail/api" || n === "@dt-mail/worker").map(([n]) => n));
  const webDirs = closure(ws, ["@dt-mail/web"]);
  const global = code.some((f) => any(f, GLOBAL));
  const toMain = base === "main";
  return {
    verify,
    integration: global || toMain || code.some((f) => inDirs(f, intDirs) || any(f, INTEGRATION_EXTRA)),
    e2e: global || toMain || code.some((f) => inDirs(f, webDirs)),
    images: toMain || code.some((f) => any(f, IMAGE_FILES)),
    // The whole desktop + mobile matrix: release PRs and anything that can change every spec.
    full: toMain || global,
    docsOnly,
    reason: global ? "workflow, lockfile or root config changed" : toMain ? "release PR (base main)" : "by changed area",
  };
}

function main() {
  const args = process.argv.slice(2);
  const base = args[args.indexOf("--base") + 1] ?? "dev";
  const files = readFileSync(0, "utf8").split("\n").map((s) => s.trim()).filter(Boolean);
  const r = decide(files, { base });
  for (const k of ["verify", "integration", "e2e", "images", "full", "docsOnly"]) console.log(`${k}=${r[k]}`);
  console.error(`### CI plan (${r.reason}, ${files.length} files, base ${base})\n\n| job | runs |\n|---|---|\n` +
    ["verify", "integration", "e2e", "images"].map((k) => `| ${k} | ${r[k] ? "yes" : "skipped"} |`).join("\n") +
    `\n| full e2e matrix | ${r.full ? "yes" : "no"} |`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
