#!/usr/bin/env node
/**
 * One-shot dependency analyzer / in-place JS -> TS source replacement.
 *
 *   blitzts-port analyze-deps <project-root> [options]
 *
 * Analyzes every package the project depends on, decides per package whether
 * ScriptC can compile it as-is, and — with --apply — replaces problematic
 * packages' shipped JS inside the local node_modules with an isomorphic
 * `.ts` tree plus `"scriptc": { "source": true }`. The original packages are
 * backed up to `<project-root>/.node-modules-backup/<timestamp>/`. Run once;
 * every later build compiles the packages directly from TypeScript.
 *
 * Options:
 *   --src <dir>            Source tree to scan for bare imports (default <root>/src)
 *   --all                  Analyze every top-level package in node_modules instead
 *   --only <pkg,pkg,...>   Limit analysis to these packages
 *   --deep                 Include transitive dependencies
 *   --max <n>              Max packages to analyze (default 60)
 *   --apply                Replace packages in place (default: dry-run report only)
 *   --port-all             Also rewrite JS + .d.ts packages to TS (normally not needed)
 *   --no-staticize         Skip staticizing dynamic import() in shipped JS packages
 *   --no-upstream          Use shipped JS+JSDoc instead of upstream TS source
 *   --scope <dir>          Additional @blitzts scope root (repeatable / comma-separated)
 *   --no-scope             Skip @blitzts scope lookup
 *   --source <pkg>=<url>   Explicit upstream git URL (optionally #ref)
 *   --min-js-lines <n>     Skip packages with fewer JS lines (default 0)
 *   --report <file>        Report path (default <root>/deps-report.json)
 */
import fs from "node:fs";
import path from "node:path";
import { analyzeAndReplaceDeps } from "../src/dependency-port.mjs";

function parseArgs(argv) {
  const args = {
    projectRoot: "", srcDir: "", all: false, only: [], deep: false, maxPackages: 60,
    apply: false, portAll: false, staticize: true, upstream: true, scope: true, scopeRoots: [],
    sourceOverrides: {}, minJsLines: 0, report: "",
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--all") { args.all = true; continue; }
    if (a === "--apply") { args.apply = true; continue; }
    if (a === "--port-all") { args.portAll = true; continue; }
    if (a === "--deep") { args.deep = true; continue; }
    if (a === "--no-upstream") { args.upstream = false; continue; }
    if (a === "--no-scope") { args.scope = false; continue; }
    if (a === "--no-staticize") { args.staticize = false; continue; }
    if (a === "--scope") {
      for (const p of argv[++i].split(",")) {
        if (p.trim()) args.scopeRoots.push(path.resolve(p.trim()));
      }
      continue;
    }
    if (a === "--src") { args.srcDir = path.resolve(argv[++i]); continue; }
    if (a === "--only") { args.only = argv[++i].split(",").map((x) => x.trim()).filter(Boolean); continue; }
    if (a === "--max") { args.maxPackages = Number(argv[++i]); continue; }
    if (a === "--min-js-lines") { args.minJsLines = Number(argv[++i]); continue; }
    if (a === "--report") { args.report = path.resolve(argv[++i]); continue; }
    if (a === "--source") {
      const v = argv[++i];
      const eq = v.indexOf("=");
      if (eq < 0) throw new Error(`Invalid --source '${v}', expected <pkg>=<git-url>`);
      args.sourceOverrides[v.slice(0, eq)] = v.slice(eq + 1);
      continue;
    }
    if (!a.startsWith("--")) {
      if (!args.projectRoot) args.projectRoot = path.resolve(a);
      continue;
    }
    throw new Error(`Unknown option: ${a}`);
  }
  if (!args.projectRoot) throw new Error("usage: blitzts-port analyze-deps <project-root> [options]");
  return args;
}

const args = parseArgs(process.argv);
const report = analyzeAndReplaceDeps({
  projectRoot: args.projectRoot,
  srcDir: args.srcDir,
  all: args.all,
  only: args.only,
  deep: args.deep,
  maxPackages: args.maxPackages,
  apply: args.apply,
  portAll: args.portAll,
  staticize: args.staticize,
  upstream: args.upstream,
  scope: args.scope,
  scopeRoots: args.scopeRoots.length ? args.scopeRoots : undefined,
  sourceOverrides: args.sourceOverrides,
  minJsLines: args.minJsLines,
  reportFile: args.report,
});

console.log(`analyzed: ${report.analyzed.length}, ${args.apply ? "replaced in place" : "would replace (dry-run)"}: ${report.replaced.length}, staticized: ${report.staticized.length}, already TS / skipped: ${report.skipped.length}`);
for (const s of report.staticized) console.log(`  ~ ${s.pkg}@${s.version} staticized ${s.files.length} file(s): ${s.files.join(", ")}`);
for (const a of report.analyzed) {
  console.log(`  ${a.needsPort ? "PORT " : "OK   "} ${a.name}@${a.version} form=${a.form} build=${a.buildKind} js=${a.jsLines} strategy=${a.strategy}`);
}
for (const r of report.replaced) {
  console.log(`  -> ${r.pkg}@${r.version} [${r.buildKind}/${r.strategy}] ${r.entry}${r.dryRun ? " (dry-run)" : ""}`);
}
console.log(`report: ${args.report || path.join(args.projectRoot, "deps-report.json")}`);
if (report.backupDir) console.log(`backup: ${report.backupDir}`);
