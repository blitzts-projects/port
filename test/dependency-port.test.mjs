/**
 * Regression tests for the dependency-port pipeline:
 * exhaustive build-recipe detection, isomorphic TS layout, and
 * `"scriptc": { "source": true }` manifest generation.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  BUILD_RECIPES, detectBuildLayout, emitIsomorphicTs, normalizeRelativeImports,
  sourcePackageManifest,
} from "../src/build-layout.mjs";
import { analyzePackage, portDependencies, analyzeAndReplaceDeps } from "../src/dependency-port.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitzts-port-deps-"));
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const json = (p, obj) => write(p, JSON.stringify(obj, null, 2) + "\n");
try {
  assert.deepEqual(BUILD_RECIPES.map((r) => r.kind), [
    "cm-buildhelper", "rollup", "esbuild", "tsup", "tsc", "single-entry", "flow-js", "js-jsdoc",
  ]);

  // relative .js emitted by tsc -> .ts sibling
  assert.equal(normalizeRelativeImports('import { A } from "./char.js";'), 'import { A } from "./char.ts";');
  assert.equal(normalizeRelativeImports('export * from "./char";'), 'export * from "./char.ts";');
  assert.equal(normalizeRelativeImports('import type { A } from "./types.d.ts";'), 'import type { A } from "./types.d.ts";');

  // recipe detection across all build shapes
  const shapes = [
    ["cm-buildhelper", { scripts: { prepare: "cm-buildhelper src/index.ts" } }, "src"],
    ["rollup", { scripts: { build: "rollup -c" } }, "src"],
    ["esbuild", { scripts: { build: "esbuild src/index.ts --outfile=dist/index.js" } }, "src"],
    ["tsup", { scripts: { build: "tsup src/index.ts" } }, "src"],
    ["tsc", { scripts: { build: "tsc -p tsconfig.json" } }, "src"],
    ["single-entry", { scripts: {} }, "src"],
    ["flow-js", { scripts: { build: "flow check" } }, "src"],
    ["js-jsdoc", { scripts: {} }, "src"],
  ];
  for (const [kind, pkg, srcSub] of shapes) {
    const up = path.join(tmp, "layouts", kind);
    write(path.join(up, "package.json"), JSON.stringify({ name: kind, ...pkg }));
    if (kind === "flow-js") write(path.join(up, srcSub, "index.js"), "// @flow\n");
    else if (kind === "js-jsdoc") write(path.join(up, srcSub, "index.js"), "export const x = 1;\n");
    else write(path.join(up, srcSub, "index.ts"), "export const x = 1;\n");
    const detected = detectBuildLayout(up, {});
    assert.equal(detected.kind, kind, `detect ${kind}`);
    assert.equal(detected.sourceKind, kind === "flow-js" ? "flow" : kind === "js-jsdoc" ? "js" : "ts", `sourceKind ${kind}`);
  }

  // --- synthetic real node_modules with one js-jsdoc package + one source-ts package ---
  const realRoot = path.join(tmp, "real-node_modules");
  const leaf = path.join(realRoot, "leaf-jsdoc");
  json(path.join(leaf, "package.json"), {
    name: "leaf-jsdoc", version: "1.0.0", type: "module",
    main: "dist/index.js", types: "dist/index.d.ts",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
  });
  write(path.join(leaf, "dist", "index.d.ts"), "export declare function key(name: string): string;\n");
  write(path.join(leaf, "dist", "index.js"), 'export function key(name) { return "k:" + name; }\n');
  write(path.join(leaf, "dist", "util.d.ts"), "export declare const TAG: string;\n");
  write(path.join(leaf, "dist", "util.js"), 'export const TAG = "u";\n');

  const nativeTs = path.join(realRoot, "@blitzts", "dom");
  json(path.join(nativeTs, "package.json"), {
    name: "@blitzts/dom", version: "1.0.0", type: "module",
    exports: { ".": "./index.ts" }, scriptc: { source: true },
  });
  write(path.join(nativeTs, "index.ts"), "export const document = {};\n");

  const srcDir = path.join(tmp, "native", "src");
  write(path.join(srcDir, "main.ts"), 'import { key } from "leaf-jsdoc";\nimport { document } from "@blitzts/dom";\nconsole.log(key(document));\n');

  const analysis = analyzePackage(leaf);
  assert.equal(analysis.form, "dts-js");
  assert.equal(analysis.buildKind, "js-jsdoc");
  // JS + .d.ts is natively compiled by scriptc: no port by default.
  assert.equal(analysis.needsPort, false);
  assert.equal(analysis.strategy, "none");
  assert.equal(analyzePackage(leaf, { portAll: true }).needsPort, true);
  assert.equal(analyzePackage(nativeTs).needsPort, false);

  const report = portDependencies({
    nativeDir: path.join(tmp, "native"), realRoot, srcDir,
    upstream: false, minJsLines: 0, portAll: true,
  });
  assert.equal(report.analyzed.length, 2);
  assert.equal(report.ported.length, 1);
  assert.equal(report.ported[0].pkg, "leaf-jsdoc");
  assert.equal(report.ported[0].buildKind, "js-jsdoc");
  assert.equal(report.recipes.length, 8);

  const portedDir = path.join(tmp, "native", "node_modules", "leaf-jsdoc");
  assert.equal(fs.existsSync(path.join(portedDir, "dist", "index.ts")), true);
  assert.equal(fs.existsSync(path.join(portedDir, "dist", "index.d.ts")), true);
  assert.equal(fs.existsSync(path.join(portedDir, "dist", "util.ts")), true);
  assert.equal(fs.existsSync(path.join(portedDir, "dist", "index.js")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(portedDir, "package.json"), "utf8"));
  assert.equal(manifest.scriptc.source, true);
  assert.equal(manifest.exports["."].import, "./dist/index.ts");
  assert.equal(manifest.exports["."].types, "./dist/index.d.ts");
  assert.equal(fs.lstatSync(path.join(tmp, "native", "node_modules", "@blitzts", "dom")).isSymbolicLink(), true);

  // upstream tsc layout: emitted .ts mirrors dist/ structure
  const upTsc = path.join(tmp, "up-tsc");
  const npmTsc = path.join(tmp, "npm-tsc");
  const outTsc = path.join(tmp, "out-tsc");
  write(path.join(upTsc, "package.json"), JSON.stringify({ name: "demo", scripts: { build: "tsc" } }));
  write(path.join(upTsc, "tsconfig.json"), JSON.stringify({ compilerOptions: { rootDir: "src", outDir: "dist" } }));
  write(path.join(upTsc, "src", "index.ts"), 'export * from "./sub/helper";\n');
  write(path.join(upTsc, "src", "sub", "helper.ts"), "export const H = 1;\n");
  write(path.join(npmTsc, "package.json"), JSON.stringify({ name: "demo", version: "2.0.0", types: "dist/index.d.ts", exports: { ".": "./dist/index.js" } }));
  write(path.join(npmTsc, "dist", "index.d.ts"), "export * from './sub/helper';\n");
  write(path.join(npmTsc, "dist", "sub", "helper.d.ts"), "export declare const H: number;\n");
  write(path.join(npmTsc, "dist", "index.js"), '"JS";\n');
  write(path.join(npmTsc, "dist", "sub", "helper.js"), '"JS";\n');
  const emitted = emitIsomorphicTs(upTsc, npmTsc, outTsc);
  assert.equal(emitted.layout.kind, "tsc");
  assert.equal(fs.existsSync(path.join(outTsc, "dist", "index.ts")), true);
  assert.equal(fs.existsSync(path.join(outTsc, "dist", "sub", "helper.ts")), true);
  assert.match(fs.readFileSync(path.join(outTsc, "dist", "index.ts"), "utf8"), /from "\.\/sub\/helper\.ts"/);
  const m2 = sourcePackageManifest(JSON.parse(fs.readFileSync(path.join(npmTsc, "package.json"), "utf8")), emitted);
  assert.equal(m2.exports["."], "./dist/index.ts");
  assert.equal(m2.scriptc.source, true);

  // --- one-shot in-place analyze + replace ---
  const proj = path.join(tmp, "proj");
  write(path.join(proj, "src", "main.ts"), 'import { key } from "leaf-jsdoc";\nconsole.log(key);\n');
  const realRoot2 = path.join(proj, "node_modules");
  fs.mkdirSync(realRoot2, { recursive: true });
  fs.cpSync(path.join(realRoot, "leaf-jsdoc"), path.join(realRoot2, "leaf-jsdoc"), { recursive: true });
  fs.cpSync(nativeTs, path.join(realRoot2, "@blitzts", "dom"), { recursive: true });

  const dry = analyzeAndReplaceDeps({ projectRoot: proj, upstream: false, apply: false, portAll: true });
  assert.equal(dry.replaced.length, 1);
  assert.equal(dry.replaced[0].dryRun, true);
  assert.equal(fs.existsSync(path.join(realRoot2, "leaf-jsdoc", "dist", "index.js")), true, "dry-run must not touch node_modules");
  assert.equal(fs.existsSync(path.join(proj, ".analyze-deps-tmp")), false, "dry-run must not materialize packages");
  assert.equal(fs.existsSync(path.join(proj, ".upstream-cache")), false, "dry-run must not fetch upstream");

  const applied = analyzeAndReplaceDeps({ projectRoot: proj, upstream: false, apply: true, portAll: true });
  assert.equal(applied.replaced.length, 1);
  assert.ok(applied.backupDir);
  const replacedDir = path.join(realRoot2, "leaf-jsdoc");
  assert.equal(fs.existsSync(path.join(replacedDir, "dist", "index.ts")), true);
  assert.equal(fs.existsSync(path.join(replacedDir, "dist", "index.js")), false, "shipped JS must be replaced");
  const replacedManifest = JSON.parse(fs.readFileSync(path.join(replacedDir, "package.json"), "utf8"));
  assert.equal(replacedManifest.scriptc.source, true);
  assert.equal(replacedManifest.exports["."].import, "./dist/index.ts");
  const backupDir = path.join(proj, applied.backupDir);
  assert.equal(fs.existsSync(path.join(backupDir, "leaf-jsdoc", "dist", "index.js")), true, "original JS must be backed up");

  // --- one-shot staticize of dynamic import() inside shipped JS + .d.ts ---
  const dynDir = path.join(realRoot2, "dyn-js");
  write(path.join(dynDir, "package.json"), JSON.stringify({ name: "dyn-js", version: "1.0.0", types: "dist/index.d.ts", exports: { ".": "./dist/index.js" } }));
  write(path.join(dynDir, "dist", "index.d.ts"), "export declare function load(): Promise<string>;\n");
  write(path.join(dynDir, "dist", "index.js"), 'export const load = () => import("leaf-jsdoc").then(m => m.key);\n');
  write(path.join(proj, "src", "main.ts"), 'import { load } from "dyn-js";\nconsole.log(load);\n');
  const stat = analyzeAndReplaceDeps({ projectRoot: proj, upstream: false, apply: true, scope: false });
  assert.equal(stat.staticized.length, 1);
  assert.equal(stat.staticized[0].pkg, "dyn-js");
  assert.equal(stat.replaced.length, 0, "JS + .d.ts packages are not ported to TS");
  const statCode = fs.readFileSync(path.join(dynDir, "dist", "index.js"), "utf8");
  assert.match(statCode, /Promise\.resolve\(__blitzStatic0\.key\)/);
  assert.ok(!statCode.includes(".then("));
  assert.ok(fs.existsSync(path.join(proj, stat.staticized[0].backup, "dist", "index.js")));
  console.log("dependency-port pipeline tests passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
