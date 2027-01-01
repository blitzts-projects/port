#!/usr/bin/env node
/**
 * Upstream-source workflow driven by `"scriptc": { "source": true }` in package.json.
 *
 *   blitzts-port upstream annotate <node-modules-dir> [--repo <pkg>=<git-url>]
 *   blitzts-port upstream materialize <native-dir> [real-node-modules] [--cache <dir>] [--scope <dir>]
 *
 * `annotate` writes `"scriptc": { "source": true }` into package.json files of
 * the native node_modules view (copies only; never touches the installed store).
 * `materialize` resolves every referenced JS package scope-first: an existing
 * `@blitzts/*` strict TypeScript package wins; otherwise it reads the source
 * opt-in, derives the git URL from repository.url, shallow-clones the exact
 * version tag, and builds a source-package node_modules view that ScriptC
 * compiles from upstream TypeScript.
 */
import fs from "node:fs";
import path from "node:path";
import { materializeUpstreamSources } from "../src/upstream-source.mjs";

function parseArgs(argv) {
  const args = { action: "", target: "", realRoot: "", cache: "", repos: {}, scope: true, scopeRoots: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "annotate" || a === "materialize" || a === "vendor") {
      args.action = a === "vendor" ? "materialize" : a;
      continue;
    }
    if (a === "--cache") { args.cache = argv[++i]; continue; }
    if (a === "--no-scope") { args.scope = false; continue; }
    if (a === "--scope") {
      for (const p of argv[++i].split(",")) {
        if (p.trim()) args.scopeRoots.push(path.resolve(p.trim()));
      }
      continue;
    }
    if (a === "--repo") {
      const v = argv[++i];
      const eq = v.indexOf("=");
      if (eq < 0) throw new Error(`Invalid --repo '${v}', expected pkg=git-url`);
      args.repos[v.slice(0, eq)] = v.slice(eq + 1);
      continue;
    }
    if (!a.startsWith("--")) {
      if (!args.target) args.target = a;
      else if (!args.realRoot) args.realRoot = a;
      continue;
    }
    throw new Error(`Unknown option: ${a}`);
  }
  if (!args.action || !args.target) {
    throw new Error("usage: blitzts-port upstream <annotate|materialize> <path> [args]");
  }
  return args;
}

function annotate(nmDir, repos) {
  const annotated = [];
  const pkgs = [];
  (function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".pnpm") continue;
      const p = path.join(dir, ent.name);
      if (ent.name.startsWith("@") && ent.isDirectory()) { walk(p); continue; }
      const pj = path.join(p, "package.json");
      if (fs.existsSync(pj)) pkgs.push({ dir: p, file: pj });
    }
  })(nmDir);
  for (const { dir, file } of pkgs) {
    const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!pkg.name || pkg.name.startsWith("@blitzts/")) continue;
    const override = repos[pkg.name];
    const prepare = String(pkg.scripts?.prepare || "");
    const hasUpstreamTs = /src\/index\.ts|cm-buildhelper|tsc\b/.test(prepare)
      || fs.existsSync(path.join(dir, "tsconfig.json"));
    if (override) {
      pkg.scriptc = { ...(pkg.scriptc || {}), source: override };
    } else if (hasUpstreamTs && (pkg.repository?.url || pkg.repository)) {
      pkg.scriptc = { ...(pkg.scriptc || {}), source: true };
    } else continue;
    fs.writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
    annotated.push(`${pkg.name}@${pkg.version || "?"} -> ${override || "repository.url"}`);
  }
  console.log(`annotated ${annotated.length} package.json file(s)`);
  for (const line of annotated.slice(0, 20)) console.log("  " + line);
  return annotated.length;
}

const args = parseArgs(process.argv);
if (args.action === "annotate") {
  annotate(path.resolve(args.target), args.repos);
} else {
  const nativeDir = path.resolve(args.target);
  const realRoot = path.resolve(args.realRoot || "/workspace/openidea/node_modules");
  const cache = args.cache ? path.resolve(args.cache) : path.join(nativeDir, ".upstream-cache");
  const report = materializeUpstreamSources(nativeDir, realRoot, cache, {
    scope: args.scope,
    scopeRoots: args.scopeRoots.length ? args.scopeRoots : undefined,
  });
  console.log(`source packages: ${report.replaced.length}, linked: ${report.linked.length}`);
  for (const r of report.replaced) {
    const tag = r.strategy === "scope" ? `scope:${r.scopeName}` : `upstream:${r.ref}`;
    console.log(`  ${r.pkg}${r.version ? "@" + r.version : ""} [${tag}] -> ${r.source}`);
  }
  for (const s of report.skipped.slice(0, 10)) console.log(`  skip ${s.pkg}: ${s.reason}`);
  console.log(`manifest: ${path.join(nativeDir, "upstream-manifest.json")}`);
}
