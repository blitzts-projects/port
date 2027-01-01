/**
 * Build-layout analysis for upstream / installed npm packages.
 *
 * Goal: emit the SAME directory layout as the published package, but with
 * `.ts` implementations instead of `.js`. Published `.d.ts` declarations stay
 * in place so ScriptC's `dtsRuntimeSibling` pairs `dist/index.d.ts` with a
 * same-stem `dist/index.ts`, and every relative import in the package keeps
 * its original path. `package.json` gets `"scriptc": { "source": true }`.
 *
 * Exhaustive build-recipe table (the ways JS/TS packages are actually built):
 *   tsc            tsconfig.json compilerOptions.outDir / rootDir, or `tsc`
 *   cm-buildhelper cm-buildhelper src/index.ts (flat aggregated dist)
 *   rollup         rollup -c / rollup.config.* (bundled dist)
 *   esbuild        esbuild src/... --outfile=... (bundled dist)
 *   tsup           tsup ... (bundled dist)
 *   single-entry   no build step; src/index.ts or index.ts published as-is
 *   js-jsdoc       shipped .js + .d.ts from JSDoc (w3c-keyname, crelt, style-mod)
 *   flow-js        shipped .js with @flow annotations (React / React-DOM)
 *   unknown        no recognizable TS source or build recipe
 */
import fs from "node:fs";
import path from "node:path";

export const BUILD_RECIPES = [
  { kind: "cm-buildhelper", match: (c) => /cm-buildhelper/.test(c.cmd), mapped: "flat-src", source: "ts" },
  { kind: "rollup", match: (c) => /rollup/.test(c.cmd) || c.hasRollupConfig, mapped: "bundle", source: "ts" },
  { kind: "esbuild", match: (c) => /esbuild/.test(c.cmd), mapped: "bundle", source: "ts" },
  { kind: "tsup", match: (c) => /tsup/.test(c.cmd), mapped: "bundle", source: "ts" },
  { kind: "tsc", match: (c) => /\btsc\b/.test(c.cmd) || Boolean(c.tsconfig?.compilerOptions?.outDir), mapped: "mirror", source: "ts" },
  { kind: "single-entry", match: (c) => c.hasSrcTs, mapped: "mirror", source: "ts" },
  { kind: "flow-js", match: (c) => c.hasFlow, mapped: "shipped-js", source: "flow" },
  { kind: "js-jsdoc", match: () => true, mapped: "shipped-js", source: "js" },
];

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function walkFiles(dir, out = [], skip = ["node_modules", ".git"]) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out, skip);
    else out.push(p);
  }
  return out;
}

function hasFlowPragma(dir) {
  for (const f of walkFiles(dir).filter((x) => /\.jsx?$/.test(x)).slice(0, 60)) {
    if (/@flow/.test(fs.readFileSync(f, "utf8").slice(0, 400))) return true;
  }
  return false;
}

/** Identify the upstream build shape and its source -> output mapping. */
export function detectBuildLayout(upstreamDir, npmPkg = {}) {
  const upstreamPkg = readJson(path.join(upstreamDir, "package.json")) || {};
  const tsconfig = readJson(path.join(upstreamDir, "tsconfig.json"));
  const scripts = { ...(upstreamPkg.scripts || {}), ...(npmPkg.scripts || {}) };
  const cmd = Object.values(scripts).join(" ");
  const compilerOptions = tsconfig?.compilerOptions || {};
  const srcDir = compilerOptions.rootDir || "src";
  const outDir = compilerOptions.outDir || "dist";
  const hasSrcTs = walkFiles(path.join(upstreamDir, srcDir))
    .some((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
  const hasFlow = /flow-bin|flow\s/.test(cmd) || hasFlowPragma(path.join(upstreamDir, srcDir));

  const ctx = {
    cmd, tsconfig, hasRollupConfig: fs.existsSync(path.join(upstreamDir, "rollup.config.js")),
    hasSrcTs, hasFlow,
  };
  const recipe = BUILD_RECIPES.find((r) => r.match(ctx)) || BUILD_RECIPES.at(-1);

  const types = npmPkg.types || npmPkg.typings || upstreamPkg.types || "";
  const entryDts = types ? path.basename(types) : "";
  const entryStem = entryDts.replace(/\.d\.[cm]?ts$/, "") || "index";
  return {
    kind: recipe.kind,
    mapping: recipe.mapped,
    // A rollup/tsc recipe can build pure JS+JSDoc (e.g. crelt, find-cluster-break).
    // Only upstream `src/*.ts` means the source is TypeScript.
    sourceKind: hasSrcTs ? "ts" : hasFlow ? "flow" : "js",
    srcDir,
    outDir,
    entryStem,
    hasSrcTs,
    hasFlow,
    typeDir: types ? path.dirname(types) : "",
    buildCommand: cmd.slice(0, 200),
  };
}

/** Rewrite relative TS imports so they resolve inside the emitted .ts tree. */
export function normalizeRelativeImports(code) {
  return code.replace(
    /((?:from\s+|import\s*\(?\s*)["'])(\.{1,2}\/[^"']+)(["'])/g,
    (all, pre, spec, post) => {
      if (/\.d\.[cm]?ts$/.test(spec)) return all;
      if (/\.tsx?$/.test(spec)) return pre + spec.replace(/\.tsx$/, ".ts") + post;
      if (/\.[a-zA-Z0-9]+$/.test(spec)) {
        // .js / .mjs / .cjs specifier emitted by tsc -> point at the sibling .ts
        return /\.(?:[cm]?js)$/.test(spec)
          ? pre + spec.replace(/\.(?:[cm]?js)$/, ".ts") + post : all;
      }
      return pre + spec + ".ts" + post;
    },
  );
}

/**
 * Emit TypeScript into the package's original output layout.
 * Copies shipped `.d.ts` files verbatim and writes sibling `.ts` implementations.
 */
export function emitIsomorphicTs(upstreamDir, npmPkgDir, dstDir, overrideLayout = null) {
  const npmPkg = readJson(path.join(npmPkgDir, "package.json")) || {};
  const layout = overrideLayout || detectBuildLayout(upstreamDir, npmPkg);
  const upstreamSrc = path.join(upstreamDir, layout.srcDir);
  // Mirror the entire published package root (src/, dist/, ...) so every
  // exports condition finds a same-stem .ts sibling at its original path.
  const targetDir = dstDir;
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  const emitted = [];
  const declared = [];
  const dtsFiles = walkFiles(npmPkgDir).filter((f) => /\.d\.[cm]?ts$/.test(f));
  const dtsRels = [];
  for (const dts of dtsFiles) {
    const rel = path.relative(npmPkgDir, dts);
    dtsRels.push(rel);
    const out = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(dts, out);
    declared.push(rel.split(path.sep).join("/"));
  }

  const writeTs = (code, rel) => {
    const out = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, normalizeRelativeImports(code));
    emitted.push(rel.split(path.sep).join("/"));
  };

  if (layout.sourceKind === "ts") {
    const srcFiles = walkFiles(upstreamSrc).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
    const outBase = layout.typeDir || layout.outDir || ".";
    const flat = layout.mapping === "flat-src"
      || (layout.mapping === "bundle" && new Set(dtsRels.map((r) => path.dirname(r))).size <= 1);
    const stemOf = (f) => path.basename(f).replace(/\.tsx?$/, "");
    // @marijn/buildtool (lezer/*): one src/highlight.ts -> dist/index.d.ts (+ index.d.cts).
    const dtsStems = new Set(dtsRels.map((r) => r.replace(/\.d\.[cm]?ts$/, "")));
    const singleRenamed = srcFiles.length === 1 && dtsStems.size === 1
      && stemOf(srcFiles[0]) !== [...dtsStems][0].split("/").pop();
    for (const file of srcFiles) {
      const rel = singleRenamed
        ? path.posix.join(outBase, path.basename(dtsRels[0]).replace(/\.d\.[cm]?ts$/, "") + ".ts")
        : path.posix.join(outBase, flat
          ? path.basename(file).replace(/\.tsx$/, ".ts")
          : path.relative(upstreamSrc, file).replace(/\.tsx$/, ".ts"));
      writeTs(fs.readFileSync(file, "utf8"), rel);
    }
    // Anchor: ensure every declared .d.ts has a same-stem .ts sibling.
    for (const rel of dtsRels) {
      const stem = rel.replace(/\.d\.[cm]?ts$/, "");
      const target = stem + ".ts";
      if (emitted.includes(target.split(path.sep).join("/"))) continue;
      const match = srcFiles.find((f) => {
        const s = path.relative(upstreamSrc, f).replace(/\.tsx?$/, "");
        return s === stem || stemOf(f) === path.basename(stem);
      });
      if (match) writeTs(fs.readFileSync(match, "utf8"), target);
    }
  } else {
    // js-jsdoc / flow-js: same-stem .ts sibling for every shipped .js,
    // preserving the exact published directory layout.
    const jsFiles = walkFiles(npmPkgDir).filter((f) => /\.(?:[cm]?js)$/.test(f));
    const byStem = new Map();
    for (const js of jsFiles) {
      const rel = path.relative(npmPkgDir, js);
      byStem.set(rel.replace(/\.(?:[cm]?js)$/, ""), js);
    }
    const stems = new Set(dtsRels.map((r) => r.replace(/\.d\.[cm]?ts$/, "")));
    for (const stem of stems) {
      if (!byStem.has(stem)) continue;
      writeTs(fs.readFileSync(byStem.get(stem), "utf8"), stem + ".ts");
    }
    for (const js of jsFiles) {
      const stem = path.relative(npmPkgDir, js).replace(/\.(?:[cm]?js)$/, "");
      if (dtsRels.length > 0 && !stems.has(stem)) continue;
      if (!emitted.includes(stem + ".ts")) writeTs(fs.readFileSync(js, "utf8"), stem + ".ts");
    }
  }

  const typesField = npmPkg.types || npmPkg.typings || "";
  const entry = typesField
    ? "./" + (/\.d\.[cm]?ts$/.test(typesField)
      ? typesField.replace(/\.d\.[cm]?ts$/, ".ts")
      : typesField.replace(/\.(?:[cm]?js)$/, "") + ".ts")
    : `./${path.posix.join(layout.typeDir || layout.outDir || ".", layout.entryStem)}.ts`;
  return {
    layout,
    emitted,
    declared,
    entry: entry.replace(/\/\.\//g, "/"),
    sourceKind: layout.sourceKind,
    needsFlowStrip: layout.hasFlow,
  };
}

function toTsSpecifier(spec) {
  if (typeof spec !== "string") return spec;
  return spec.replace(/\.(?:[cm]?js)$/, ".ts");
}

function rewriteExports(value) {
  if (Array.isArray(value)) return value.map(rewriteExports);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteExports(v);
    return out;
  }
  return toTsSpecifier(value);
}

/**
 * Build the ScriptC source-package manifest: preserve original `exports`
 * conditions and entry fields, redirect every `.js` target to `.ts`, and set
 * `"scriptc": { "source": true }`.
 */
export function sourcePackageManifest(npmPkg, result) {
  const manifest = {
    name: npmPkg.name,
    version: npmPkg.version,
    type: "module",
    ...(npmPkg.license ? { license: npmPkg.license } : {}),
  };
  for (const key of ["main", "module", "browser", "unpkg", "jsdelivr", "exports"]) {
    if (npmPkg[key] !== undefined) manifest[key] = rewriteExports(npmPkg[key]);
  }
  if (npmPkg.types || npmPkg.typings) manifest.types = npmPkg.types || npmPkg.typings;
  const exportsMap = manifest.exports && typeof manifest.exports === "object" && !Array.isArray(manifest.exports)
    ? manifest.exports : { ".": result.entry };
  manifest.exports = exportsMap;
  manifest.scriptc = { ...(npmPkg.scriptc || {}), source: true };
  return manifest;
}
