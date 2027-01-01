/**
 * Build-layout analysis for upstream packages.
 *
 * Idea: when a package publishes compiled JS that scriptc cannot compile,
 * fetch its upstream source, analyze how its build maps source -> dist, and
 * emit the SAME directory layout with `.ts` files instead of `.js`. Original
 * `.d.ts` declarations stay in place, so scriptc's `dtsRuntimeSibling` pairs
 * each `dist/index.d.ts` with a same-stem `dist/index.ts` implementation, and
 * every relative import in the package keeps its original path.
 *
 * Recognized build shapes (extensible table):
 *   tsc            tsconfig.json compilerOptions.outDir / rootDir, or `tsc` in scripts
 *   cm-buildhelper CodeMirror's `cm-buildhelper src/index.ts` (aggregated dist)
 *   rollup         `rollup -c` / rollup.config.*
 *   esbuild        `esbuild src/... --outfile=...`
 *   tsup           `tsup ...`
 *   js-jsdoc       no src/*.ts; shipped .js + .d.ts (w3c-keyname, crelt, style-mod)
 */
import fs from "node:fs";
import path from "node:path";

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === ".git" || ent.name === "dist") continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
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

  let kind;
  if (/cm-buildhelper/.test(cmd)) kind = "cm-buildhelper";
  else if (/rollup/.test(cmd) || fs.existsSync(path.join(upstreamDir, "rollup.config.js"))) kind = "rollup";
  else if (/esbuild/.test(cmd)) kind = "esbuild";
  else if (/tsup/.test(cmd)) kind = "tsup";
  else if (/\btsc\b/.test(cmd) || compilerOptions.outDir) kind = "tsc";
  else if (hasSrcTs) kind = "tsc";
  else kind = "js-jsdoc";

  // Entry: prefer the shipped declarations' stem so .ts pairs with .d.ts.
  const types = npmPkg.types || npmPkg.typings || upstreamPkg.types || "";
  const entryDts = types ? path.basename(types) : "";
  const entryStem = entryDts.replace(/\.d\.[cm]?ts$/, "") || "index";
  return {
    kind,
    srcDir,
    outDir,
    entryStem,
    hasSrcTs,
    typeDir: types ? path.dirname(types) : "",
    buildCommand: cmd.slice(0, 200),
  };
}

/**
 * Emit TypeScript into the package's original output layout.
 * Copies shipped .d.ts files verbatim and writes sibling .ts implementations
 * (extension-normalized relative imports) so scriptc pairs them automatically.
 */
export function emitIsomorphicTs(upstreamDir, npmPkgDir, dstDir) {
  const npmPkg = readJson(path.join(npmPkgDir, "package.json")) || {};
  const layout = detectBuildLayout(upstreamDir, npmPkg);
  const upstreamSrc = path.join(upstreamDir, layout.srcDir);
  const targetDir = path.join(dstDir, layout.typeDir || layout.outDir);
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(targetDir, { recursive: true });

  const emitted = [];
  const declared = [];
  const dtsFiles = walkFiles(path.join(npmPkgDir, layout.typeDir || "."))
    .filter((f) => /\.d\.[cm]?ts$/.test(f));
  for (const dts of dtsFiles) {
    const rel = path.relative(path.join(npmPkgDir, layout.typeDir || "."), dts);
    const out = path.join(targetDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(dts, out);
    declared.push(rel);
  }

  if (layout.hasSrcTs) {
    // tsc / cm-buildhelper / rollup / esbuild / tsup: upstream src/*.ts ->
    // same output tree as .d.ts (.ts siblings).
    const srcFiles = walkFiles(upstreamSrc).filter((f) => /\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
    const root = srcFiles.length && srcFiles.every((f) => f.startsWith(upstreamSrc + path.sep))
      ? upstreamSrc : upstreamSrc;
    for (const file of srcFiles) {
      let rel = path.relative(root, file);
      // Aggregated bundles (cm-buildhelper/rollup) put all src/*.ts at dist/.
      if (["cm-buildhelper", "rollup", "esbuild", "tsup"].includes(layout.kind)
        && !rel.includes(path.sep)) rel = path.basename(file);
      const out = path.join(targetDir, rel.replace(/\.tsx$/, ".ts"));
      fs.mkdirSync(path.dirname(out), { recursive: true });
      const code = fs.readFileSync(file, "utf8").replace(
        /((?:from\s+|import\s*\(?\s*)["'])(\.{1,2}\/[^"']+)(["'])/g,
        (all, pre, spec, post) => /\.[a-zA-Z0-9]+$/.test(spec) ? all : pre + spec + ".ts" + post,
      );
      fs.writeFileSync(out, code);
      emitted.push(path.relative(targetDir, out));
    }
  } else {
    // js-jsdoc: emit .ts sibling for each shipped .js implementation.
    const jsFiles = walkFiles(npmPkgDir).filter((f) => /\.(?:js|cjs|mjs)$/.test(f) && !f.includes("node_modules"));
    for (const js of jsFiles) {
      const rel = path.relative(npmPkgDir, js).replace(/\.(?:c|m)?js$/, ".ts");
      const out = path.join(targetDir, rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.copyFileSync(js, out);
      emitted.push(rel);
    }
  }

  return { layout, emitted, declared, entry: `./${layout.typeDir || layout.outDir}/${layout.entryStem}.ts` };
}
