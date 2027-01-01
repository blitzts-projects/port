/**
 * Automatic dependency-port pipeline.
 *
 * Analyze every package referenced by a native build (optionally its transitive
 * dependencies), decide whether ScriptC can compile it as-is, then for every
 * problematic package:
 *   1. determine its build recipe from the exhaustive BUILD_RECIPES table,
 *   2. emit an isomorphic `.ts` tree in the exact published directory layout
 *      (from the pinned upstream tag, or from shipped JS+JSDoc for leaf packages),
 *   3. rewrite `exports` / `main` / `types` to `.ts` and add
 *      `"scriptc": { "source": true }` to package.json,
 *   4. assemble a node_modules view where ported packages are real directories
 *      and untouched packages are symlinked to the installed store.
 *
 * No application import is rewritten; ScriptC compiles the ported packages
 * directly as program source.
 */
import fs from "node:fs";
import path from "node:path";
import {
  detectBuildLayout, emitIsomorphicTs, sourcePackageManifest, BUILD_RECIPES,
} from "./build-layout.mjs";
import {
  fetchUpstreamSource, normalizeRepoUrl, parseSourceField, readSourceField,
  referencedPackages, resolveRealPackage,
} from "./upstream-source.mjs";
import { emitScopeSource, findScopePackage } from "./scope-packages.mjs";
import { transformSource } from "./transform.mjs";

const DTS_RE = /\.d\.[cm]?ts$/;
const TS_RE = /\.(?:ts|tsx|mts|cts)$/;

const SKIP_DIRS = [
  "node_modules", ".git", ".upstream-cache", ".source-packages", "test", "tests",
  "__tests__", "docs", "examples", "fixtures", "coverage", ".github", ".cache",
];

function walk(dir, out = [], skip = SKIP_DIRS) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out, skip);
    else out.push(p);
  }
  return out;
}

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** Sampled line count: bounded IO so analyzing 60+ packages stays fast. */
function countLines(files) {
  let n = 0, bytes = 0, i = 0;
  for (; i < files.length && i < 80 && bytes < 3_000_000; i++) {
    try {
      const text = fs.readFileSync(files[i], "utf8");
      bytes += text.length;
      n += text.split("\n").length;
    } catch { /* ignore */ }
  }
  return { lines: n, truncated: i < files.length };
}

/** Inspect one installed package and classify its ScriptC compilation risk. */
export function analyzePackage(pkgDir, opts = {}) {
  const pkg = readJson(path.join(pkgDir, "package.json")) || {};
  const all = walk(pkgDir);
  const jsFiles = all.filter((f) => /\.[cm]?js$/.test(f));
  const dtsFiles = all.filter((f) => DTS_RE.test(f));
  const tsFiles = all.filter((f) => TS_RE.test(f) && !DTS_RE.test(f));
  const { lines: jsLines, truncated: jsLinesTruncated } = countLines(jsFiles);
  const layout = detectBuildLayout(pkgDir, pkg);
  const sourceOptIn = readSourceField(pkgDir);
  const entryPoints = [pkg.main, pkg.module, pkg.exports?.["."], pkg.types, pkg.typings]
    .flatMap((x) => typeof x === "string" ? [x] : x && typeof x === "object" ? Object.values(x) : [])
    .filter((x) => typeof x === "string");
  const hasFlow = layout.hasFlow || /\bflow\b/.test(String(pkg.scripts?.prepare || "") + String(pkg.scripts?.build || ""));

  let form;
  if (sourceOptIn || tsFiles.length > 0) form = "source-ts";
  else if (entryPoints.some((x) => /\.tsx?$/.test(x) && !DTS_RE.test(x))) form = "source-ts";
  else if (hasFlow) form = "flow-js";
  else if (jsFiles.length > 0 && dtsFiles.length > 0) form = "dts-js";
  else if (jsFiles.length > 0) form = "js-only";
  else form = "declarations-only";

  const minJsLines = opts.minJsLines ?? 0;
  // Step 1: prefer an already-ported strict TS package inside our own scope.
  // Any JS package with a scope match is ported from our scope sources before
  // ever consulting the upstream repository.
  const scopeOpts = {
    ...opts,
    projectRoot: opts.projectRoot || opts.nativeDir || process.cwd(),
  };
  const scope = opts.scope !== false ? findScopePackage(pkg.name, scopeOpts) : null;
  // ScriptC natively compiles published `.js` paired with `.d.ts` declarations
  // (it uses the declarations for type-checking and compiles the JS itself).
  // Without a scope match, only port JS without declarations, Flow JS, or when
  // explicitly forced; a scope hit always wins for JS packages.
  const needsPort = jsFiles.length > 0 && jsLines > minJsLines
    && (opts.portAll === true || Boolean(scope) || form === "js-only" || form === "flow-js");
  const repo = normalizeRepoUrl(pkg.repository?.url || pkg.repository);
  const sourceOverride = opts.sourceOverrides?.[pkg.name];
  const parsedOverride = sourceOverride ? parseSourceField(sourceOverride, pkg.version || "") : null;
  const upstream = sourceOptIn || parsedOverride
    || (repo ? { name: pkg.name, version: pkg.version || "", repo, ref: pkg.version || "" } : null);

  let strategy = "none";
  if (needsPort) {
    if (scope) strategy = "scope";
    else if (upstream && opts.upstream !== false) strategy = "upstream";
    else if (form === "dts-js" || form === "js-only") strategy = "shipped-js";
    else strategy = "unavailable";
  }

  return {
    name: pkg.name || path.basename(pkgDir),
    version: pkg.version || "",
    dir: pkgDir,
    form,
    buildKind: layout.kind,
    mapping: layout.mapping,
    sourceKind: layout.sourceKind,
    jsFiles: jsFiles.length,
    dtsFiles: dtsFiles.length,
    tsFiles: tsFiles.length,
    jsLines,
    jsLinesTruncated,
    deps: Object.keys(pkg.dependencies || {}),
    repo: upstream?.repo || "",
    ref: upstream?.ref || "",
    scope: scope ? { name: scope.name, version: scope.version, dir: scope.dir } : null,
    needsPort,
    strategy,
    reason: !needsPort
      ? form === "source-ts" ? "already TypeScript"
        : form === "dts-js" ? "JS + .d.ts natively compiled by scriptc"
          : "no JS implementation"
      : strategy === "scope" ? `published JS (${jsLines} lines), @blitzts scope source available`
        : strategy === "upstream" ? `published JS (${jsLines} lines), upstream TS available`
          : strategy === "shipped-js" ? `published JS (${jsLines} lines), isomorphic JS->TS`
            : `published JS (${jsLines} lines), no upstream repository`,
  };
}

/** Collect installed packages reachable from seed names (BFS, pnpm aware). */
export function collectDependencyPackages(realRoot, seedNames, opts = {}) {
  const deep = Boolean(opts.deep);
  const max = opts.maxPackages ?? 60;
  const seen = new Set();
  const queue = [...seedNames].sort();
  const found = new Map();
  while (queue.length > 0 && found.size < max) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const dir = resolveRealPackage(realRoot, name);
    if (!dir) continue;
    const info = analyzePackage(dir, opts);
    found.set(name, info);
    if (deep) {
      for (const dep of info.deps) {
        if (!seen.has(dep) && !dep.startsWith("@blitzts/")) queue.push(dep);
      }
    }
  }
  return [...found.values()];
}

/** Materialize one ported package: isomorphic TS + `scriptc.source=true` manifest. */
export function buildPortedPackage(info, cacheDir, opts = {}) {
  const npmPkg = readJson(path.join(info.dir, "package.json")) || {};
  const dst = path.join(opts.outRoot || path.join(opts.nativeDir || process.cwd(), ".source-packages"), ...info.name.split("/"));

  // Step 1: our own @blitzts scope package wins; never fetch upstream when hit.
  if (info.strategy === "scope") {
    const scopeDir = info.scope?.dir || (opts.scope !== false
      ? findScopePackage(info.name, {
        ...opts,
        projectRoot: opts.projectRoot || opts.nativeDir || process.cwd(),
      })?.dir
      : null);
    const scoped = scopeDir ? emitScopeSource(scopeDir, info.dir, dst, info.scope?.name) : null;
    if (!scoped) return null;
    return {
      pkg: info.name,
      version: info.version,
      buildKind: "scope-ts",
      sourceKind: "ts",
      entry: scoped.entry,
      emitted: scoped.emitted.length,
      declared: scoped.declared.length,
      commit: "",
      scopeName: info.scope?.name || scoped.scopeName,
      scopeVersion: scoped.scopeVersion,
      needsFlowStrip: false,
      dir: dst,
    };
  }

  let upstreamDir = info.dir;
  let commit = "";
  let layoutOverride = null;

  if (info.strategy === "upstream") {
    const fetched = fetchUpstreamSource(info.repo, info.ref, cacheDir);
    if (fetched) {
      upstreamDir = fetched.dir;
      commit = fetched.commit;
    } else {
      layoutOverride = { ...detectBuildLayout(info.dir, npmPkg), sourceKind: "js", mapping: "shipped-js", hasSrcTs: false, hasFlow: false, kind: "js-jsdoc" };
    }
  } else {
    layoutOverride = { ...detectBuildLayout(info.dir, npmPkg), sourceKind: "js", mapping: "shipped-js", hasSrcTs: false, hasFlow: info.form === "flow-js", kind: info.form === "flow-js" ? "flow-js" : "js-jsdoc" };
  }

  const result = emitIsomorphicTs(upstreamDir, info.dir, dst, layoutOverride);
  if (!result.emitted.length) {
    fs.rmSync(dst, { recursive: true, force: true });
    return null;
  }
  const manifest = sourcePackageManifest(npmPkg, result);
  if (!npmPkg.exports) {
    const map = { ".": result.entry };
    for (const rel of result.emitted) {
      const stem = rel.replace(/\.tsx?$/, "");
      if (stem !== "index" && !stem.endsWith(".d")) {
        map[`./${stem}`] = `./${rel}`;
      }
    }
    manifest.exports = map;
  }
  fs.writeFileSync(path.join(dst, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  return {
    pkg: info.name,
    version: info.version,
    buildKind: result.layout.kind,
    sourceKind: result.sourceKind,
    entry: result.entry,
    emitted: result.emitted.length,
    declared: result.declared.length,
    commit,
    needsFlowStrip: result.needsFlowStrip,
    dir: dst,
  };
}

/**
 * Full pipeline: analyze dependencies -> port problematic ones -> assemble
 * `<nativeDir>/node_modules` -> write `deps-report.json`.
 *
 * Returns `{ analyzed, ported, skipped, linked, recipes }`.
 */
export function portDependencies(opts = {}) {
  const nativeDir = path.resolve(opts.nativeDir);
  opts = { ...opts, projectRoot: opts.projectRoot || nativeDir };
  const realRoot = path.resolve(opts.realRoot || "node_modules");
  const cacheDir = path.resolve(opts.cacheDir || path.join(nativeDir, ".upstream-cache"));
  const srcDir = opts.srcDir ? path.resolve(opts.srcDir) : path.join(nativeDir, "src");
  const seeds = opts.only && opts.only.length
    ? opts.only
    : [...referencedPackages(srcDir)].sort();
  const analyzed = collectDependencyPackages(realRoot, seeds, opts);
  const ported = [];
  const skipped = [];
  const portedDirs = new Map();

  for (const info of analyzed) {
    if (!info.needsPort) { skipped.push({ pkg: info.name, reason: info.reason }); continue; }
    const built = buildPortedPackage(info, cacheDir, { ...opts, nativeDir });
    if (!built) {
      skipped.push({ pkg: info.name, reason: "no isomorphic TS emitted" });
      continue;
    }
    ported.push({
      pkg: info.name, version: info.version, form: info.form,
      buildKind: built.buildKind, sourceKind: built.sourceKind,
      strategy: info.strategy, scopeName: built.scopeName || "",
      entry: built.entry, emitted: built.emitted,
      declared: built.declared, commit: built.commit, needsFlowStrip: built.needsFlowStrip,
      reason: info.reason,
    });
    portedDirs.set(info.name, built.dir);
  }

  // Assemble the node_modules view.
  const viewRoot = path.join(nativeDir, "node_modules");
  if (fs.lstatSync(viewRoot, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(viewRoot);
  else fs.rmSync(viewRoot, { recursive: true, force: true });
  fs.mkdirSync(viewRoot, { recursive: true });
  const linked = [];
  for (const info of analyzed) {
    const dst = path.join(viewRoot, ...info.name.split("/"));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (portedDirs.has(info.name)) fs.cpSync(portedDirs.get(info.name), dst, { recursive: true });
    else {
      fs.symlinkSync(fs.realpathSync(info.dir), dst, "dir");
      linked.push(info.name);
    }
  }

  const report = {
    analyzed: analyzed.map(({ dir, ...rest }) => rest),
    ported,
    skipped,
    linked,
    recipes: BUILD_RECIPES.map((r) => ({ kind: r.kind, mapping: r.mapped, source: r.source })),
  };
  if (opts.writeReport !== false) {
    fs.writeFileSync(path.join(nativeDir, "deps-report.json"), JSON.stringify(report, null, 2) + "\n");
    fs.writeFileSync(path.join(nativeDir, "upstream-manifest.json"), JSON.stringify({ replaced: ported, skipped, linked }, null, 2) + "\n");
  }
  return report;
}

/**
 * One-shot, in-place dependency analysis and replacement.
 *
 * Analyzes the packages a project depends on (from its source imports or the
 * whole top-level node_modules), then with `apply: true` replaces each
 * problematic package's published JS inside the real node_modules store:
 * the original package is backed up to `<projectRoot>/.node-modules-backup/`,
 * same-stem `.ts` files are written next to the kept `.d.ts` files, the
 * shipped `.js` implementation files are removed, and package.json gets
 * `.ts` exports plus `"scriptc": { "source": true }`. Run once; every later
 * `scriptc` build compiles the packages directly from TypeScript.
 *
 * Returns `{ analyzed, replaced, skipped, backupDir }`.
 */
/** Plan static expansion of dynamic import() in shipped ESM JS, without writing. */
function planStaticize(storeDir) {
  const planned = [];
  for (const file of walk(storeDir)) {
    // Only ESM files: rewriting import() to static import in .cjs would turn
    // CommonJS into invalid syntax at Node runtime.
    if (!/\.m?js$/.test(file)) continue;
    const src = fs.readFileSync(file, "utf8");
    if (!src.includes("import(")) continue;
    const r = transformSource({
      fileName: file.replace(/\.m?js$/, ".ts"),
      sourceText: src,
    });
    if (r.diagnostics.some((d) => d.severity === "error")) continue;
    if (r.code === src) continue;
    planned.push({ file, rel: path.relative(storeDir, file), code: r.code });
  }
  return planned;
}

export function analyzeAndReplaceDeps(opts = {}) {
  const projectRoot = path.resolve(opts.projectRoot || ".");
  opts = { ...opts, projectRoot };
  const realRoot = path.resolve(opts.realRoot || path.join(projectRoot, "node_modules"));
  const cacheDir = path.resolve(opts.cacheDir || path.join(projectRoot, ".upstream-cache"));
  let seeds = opts.only && opts.only.length ? opts.only : null;
  if (!seeds && opts.all) {
    const top = path.join(realRoot);
    seeds = [];
    for (const ent of fs.readdirSync(top, { withFileTypes: true })) {
      if (ent.name === ".pnpm" || ent.name === ".bin") continue;
      if (ent.name.startsWith("@") && ent.isDirectory()) {
        for (const sub of fs.readdirSync(path.join(top, ent.name), { withFileTypes: true })) {
          if (sub.isDirectory()) seeds.push(`${ent.name}/${sub.name}`);
        }
      } else if (ent.isDirectory() || ent.isSymbolicLink()) seeds.push(ent.name);
    }
  }
  if (!seeds) {
    const srcDir = path.resolve(opts.srcDir || path.join(projectRoot, "src"));
    seeds = [...referencedPackages(srcDir)].sort();
  }
  const analyzed = collectDependencyPackages(realRoot, seeds, opts);
  const replaced = [];
  const skipped = [];
  const staticized = [];
  let backupDir = "";
  const ensureBackup = (storeDir, info) => {
    if (!backupDir) {
      backupDir = path.join(projectRoot, ".node-modules-backup", new Date().toISOString().replace(/[:.]/g, "-"));
      fs.mkdirSync(backupDir, { recursive: true });
    }
    const backup = path.join(backupDir, ...info.name.split("/"));
    if (!fs.existsSync(backup)) fs.cpSync(storeDir, backup, { recursive: true });
    return backup;
  };

  for (const info of analyzed) {
    if (!info.needsPort) {
      if (opts.apply === true && opts.staticize !== false) {
        const storeDir = fs.realpathSync(info.dir);
        const planned = planStaticize(storeDir);
        if (planned.length > 0) {
          const backup = ensureBackup(storeDir, info);
          for (const p of planned) fs.writeFileSync(p.file, p.code);
          staticized.push({
            pkg: info.name, version: info.version, files: planned.map((p) => p.rel),
            storeDir: path.relative(projectRoot, storeDir),
            backup: path.relative(projectRoot, backup),
          });
        }
      }
      skipped.push({ pkg: info.name, reason: info.reason });
      continue;
    }

    if (opts.apply !== true) {
      const npmPkg = readJson(path.join(info.dir, "package.json")) || {};
      const typesField = npmPkg.types || npmPkg.typings || "";
      const entry = typesField
        ? "./" + (/\.d\.[cm]?ts$/.test(typesField)
          ? typesField.replace(/\.d\.[cm]?ts$/, ".ts")
          : typesField.replace(/\.(?:[cm]?js)$/, "") + ".ts")
        : "./index.ts";
      replaced.push({ pkg: info.name, version: info.version, buildKind: info.buildKind,
        strategy: info.strategy, scopeName: info.scope?.name || "", entry, dryRun: true });
      continue;
    }

    const built = buildPortedPackage(info, cacheDir, { outRoot: path.join(projectRoot, ".analyze-deps-tmp") });
    if (!built) { skipped.push({ pkg: info.name, reason: "no isomorphic TS emitted" }); continue; }

    // Real store directory (pnpm symlinks resolve into .pnpm/...).
    const storeDir = fs.realpathSync(info.dir);
    const backup = ensureBackup(storeDir, info);

    // Remove shipped JS implementations, then copy the isomorphic TS tree in
    // (d.ts files included, so siblings pair exactly as published).
    for (const f of walk(storeDir)) {
      if (/\.[cm]?js$/.test(f)) fs.rmSync(f, { force: true });
    }
    fs.cpSync(built.dir, storeDir, { recursive: true });
    fs.rmSync(built.dir, { recursive: true, force: true });
    replaced.push({
      pkg: info.name, version: info.version, buildKind: built.buildKind,
      strategy: info.strategy, scopeName: built.scopeName || "",
      entry: built.entry, emitted: built.emitted,
      declared: built.declared, commit: built.commit,
      storeDir: path.relative(projectRoot, storeDir),
      backup: path.relative(projectRoot, backup),
    });
  }
  fs.rmSync(path.join(projectRoot, ".analyze-deps-tmp"), { recursive: true, force: true });

  const report = {
    analyzed: analyzed.map(({ dir, ...rest }) => rest),
    replaced,
    staticized,
    skipped,
    backupDir: backupDir ? path.relative(projectRoot, backupDir) : "",
  };
  if (opts.writeReport !== false) {
    const reportFile = opts.reportFile ? path.resolve(opts.reportFile) : path.join(projectRoot, "deps-report.json");
    fs.mkdirSync(path.dirname(reportFile), { recursive: true });
    fs.writeFileSync(reportFile, JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}
