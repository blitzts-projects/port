/**
 * Unit tests for build-layout analysis, source-package opt-in, and
 * isomorphic TS emission.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectBuildLayout, emitIsomorphicTs, sourcePackageManifest } from "../src/build-layout.mjs";
import { parseSourceField, normalizeRepoUrl, readSourceField, normalizeRelativeImports } from "../src/upstream-source.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitzts-port-layout-"));
try {
  // source field parsing
  assert.deepEqual(parseSourceField("https://code.haverbeke.berlin/codemirror/state.git", "6.7.6"),
    { repo: "https://code.haverbeke.berlin/codemirror/state.git", ref: "6.7.6" });
  assert.deepEqual(parseSourceField("https://code.haverbeke.berlin/codemirror/state.git#6.7.0", "6.7.6"),
    { repo: "https://code.haverbeke.berlin/codemirror/state.git", ref: "6.7.0" });
  assert.equal(parseSourceField("not-a-url", "1.0.0"), null);
  assert.equal(normalizeRepoUrl("git+https://example.com/a/b.git"), "https://example.com/a/b.git");

  // scriptc.source opt-in
  const pkgDir = path.join(tmp, "pkg");
  fs.mkdirSync(pkgDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({
    name: "demo", version: "1.2.3",
    repository: { url: "git+https://code.haverbeke.berlin/codemirror/state.git" },
    scriptc: { source: true },
  }));
  assert.deepEqual(readSourceField(pkgDir), {
    name: "demo", version: "1.2.3",
    repo: "https://code.haverbeke.berlin/codemirror/state.git", ref: "1.2.3",
  });

  // relative import normalization
  assert.equal(normalizeRelativeImports('import { A } from "./char";'), 'import { A } from "./char.ts";');
  assert.equal(normalizeRelativeImports('export * from "./index.js";'), 'export * from "./index.js";');

  // build layout: cm-buildhelper
  const up = path.join(tmp, "upstream");
  const npm = path.join(tmp, "npm-pkg");
  const dst = path.join(tmp, "out");
  fs.mkdirSync(path.join(up, "src"), { recursive: true });
  fs.mkdirSync(path.join(npm, "dist"), { recursive: true });
  fs.writeFileSync(path.join(up, "package.json"), JSON.stringify({
    name: "demo", scripts: { prepare: "cm-buildhelper src/index.ts" },
  }));
  fs.writeFileSync(path.join(up, "src", "index.ts"), 'export { A } from "./char";\n');
  fs.writeFileSync(path.join(up, "src", "char.ts"), 'export const A = 1;\n');
  fs.writeFileSync(path.join(npm, "package.json"), JSON.stringify({
    name: "demo", version: "1.2.3", types: "dist/index.d.ts", main: "dist/index.js",
  }));
  fs.writeFileSync(path.join(npm, "dist", "index.d.ts"), 'export declare const A: number;\n');

  const layout = detectBuildLayout(up, JSON.parse(fs.readFileSync(path.join(npm, "package.json"), "utf8")));
  assert.equal(layout.kind, "cm-buildhelper");
  assert.equal(layout.entryStem, "index");

  const result = emitIsomorphicTs(up, npm, dst);
  assert.equal(result.entry, "./dist/index.ts");
  assert.ok(fs.existsSync(path.join(dst, "dist", "index.ts")));
  assert.ok(fs.existsSync(path.join(dst, "dist", "index.d.ts")));
  assert.ok(fs.existsSync(path.join(dst, "dist", "char.ts")));
  assert.match(fs.readFileSync(path.join(dst, "dist", "index.ts"), "utf8"), /from "\.\/char\.ts"/);

  // @marijn/buildtool single-file rename: src/highlight.ts -> dist/index.d.ts
  const up2 = path.join(tmp, "up-highlight");
  const npm2 = path.join(tmp, "npm-highlight");
  const dst2 = path.join(tmp, "out-highlight");
  fs.mkdirSync(path.join(up2, "src"), { recursive: true });
  fs.mkdirSync(path.join(npm2, "dist"), { recursive: true });
  fs.writeFileSync(path.join(up2, "package.json"), JSON.stringify({ name: "@lezer/highlight", scripts: { prepare: "node build.js" } }));
  fs.writeFileSync(path.join(up2, "src", "highlight.ts"), "export const tags = {};\n");
  fs.writeFileSync(path.join(npm2, "package.json"), JSON.stringify({ name: "@lezer/highlight", types: "dist/index.d.ts", exports: { ".": "./dist/index.js" } }));
  fs.writeFileSync(path.join(npm2, "dist", "index.d.ts"), "export declare const tags: Record<string, unknown>;\n");
  fs.writeFileSync(path.join(npm2, "dist", "index.js"), '"JS";\n');
  const r2 = emitIsomorphicTs(up2, npm2, dst2);
  assert.ok(fs.existsSync(path.join(dst2, "dist", "index.ts")), "single-file rename must emit dist/index.ts");
  assert.match(fs.readFileSync(path.join(dst2, "dist", "index.ts"), "utf8"), /export const tags/);
  assert.equal(sourcePackageManifest(JSON.parse(fs.readFileSync(path.join(npm2, "package.json"), "utf8")), r2).exports["."], "./dist/index.ts");
  console.log("build layout / source package tests passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
