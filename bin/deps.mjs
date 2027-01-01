#!/usr/bin/env node
/**
 * Analyze project dependencies and rebuild problematic ones as ScriptC
 * source packages (isomorphic TS layout + `"scriptc": { "source": true }`).
 *
 *   blitzts-port deps <native-dir> [real-node-modules] [options]
 *
 * Options:
 *   --src <dir>             Source tree to scan for bare imports (default <native-dir>/src)
 *   --only <pkg,pkg,...>    Limit analysis to these packages
 *   --deep                  Include transitive dependencies
 *   --max <n>               Max packages to analyze (default 60)
 *   --cache <dir>           Upstream git checkout cache
 *   --analyze               Analyze only; do not rebuild or touch node_modules
 *   --no-upstream           Use shipped JS+JSDoc instead of upstream TS source
 *   --source <pkg>=<url>    Explicit upstream git URL (optionally #ref)
 *   --min-js-lines <n>      Skip packages with fewer JS lines (default 0)
 *   --report <file>         Report path (default <native-dir>/deps-report.json)
 */
import fs from "node:fs";
import path from "node:path";
import { analyzePackage, collectDependencyPackages, portDependencies } from "../src/dependency-port.mjs";
import { referencedPackages, resolveRealPackage } from "../src/upstream-source.mjs";

function parseArgs(argv) {
  const args = {
    nativeDir: "", realRoot: "", srcDir: "", only: [], deep: false, maxPackages: 60,
    cacheDir: "", analyze: false, upstream: true, sourceOverrides: {}, minJsLines: 0, report: "",
  };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--deep") { args.deep = true; continue; }
    if (a === "--analyze") { args.analyze = true; continue; }
    if (a === "--no-upstream") { args.upstream = false; continue; }
    if (a === "--src") { args.srcDir = path.resolve(argv[++i]); continue; }
    if (a === "--only") { args.only = argv[++i].split(",").map((x) => x.trim()).filter(Boolean); continue; }
    if (a === "--max") { args.maxPackages = Number(argv[++i]); continue; }
    if (a === "--cache") { args.cacheDir = path.resolve(argv[++i]); continue; }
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
      if (!args.nativeDir) args.nativeDir = path.resolve(a);
      else if (!args.realRoot) args.realRoot = path.resolve(a);
      continue;
    }
    throw new Error(`Unknown option: ${a}`);
  }
  if (!args.nativeDir) throw new Error("usage: blitzts-port deps <native-dir> [real-node-modules]");
  return args;
}

const args = parseArgs(process.argv);
const nativeDir = args.nativeDir;
const realRoot = args.realRoot || path.join(process.cwd(), "node_modules");
const opts = {
  nativeDir, realRoot, srcDir: args.srcDir, only: args.only, deep: args.deep,
  maxPackages: args.maxPackages, cacheDir: args.cacheDir, upstream: args.upstream,
  sourceOverrides: args.sourceOverrides, minJsLines: args.minJsLines,
};

if (args.analyze) {
  const seeds = args.only.length ? args.only : [...referencedPackages(args.srcDir || path.join(nativeDir, "src"))].sort();
  const analyzed = collectDependencyPackages(realRoot, seeds, opts);
  const report = {
    analyzed: analyzed.map(({ dir, ...rest }) => rest),
    ported: [], skipped: [], linked: [],
    recipes: ["tsc", "cm-buildhelper", "rollup", "esbuild", "tsup", "single-entry", "js-jsdoc", "flow-js"],
  };
  const reportFile = args.report || path.join(nativeDir, "deps-report.json");
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
  console.log(`analyzed ${analyzed.length} package(s); needs port: ${analyzed.filter((x) => x.needsPort).length}`);
  for (const a of analyzed) {
    console.log(`  ${a.needsPort ? "PORT " : "OK   "} ${a.name}@${a.version} form=${a.form} build=${a.buildKind} js=${a.jsLines} strategy=${a.strategy}`);
  }
  console.log(`report: ${reportFile}`);
} else {
  const report = portDependencies(opts);
  console.log(`dependencies: ${report.analyzed.length}, ported: ${report.ported.length}, linked: ${report.linked.length}`);
  for (const p of report.ported) {
    console.log(`  ${p.pkg}@${p.version} [${p.buildKind}/${p.strategy}] -> ${p.entry} (${p.emitted} ts, ${p.declared} d.ts)`);
  }
  console.log(`manifest: ${path.join(nativeDir, "upstream-manifest.json")}`);
}
