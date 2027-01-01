/**
 * Regression tests for scope-first source resolution:
 * `@blitzts/*` scope packages win over upstream git and shipped JS.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scopeCandidateNames, findScopePackage, emitScopeSource } from "../src/scope-packages.mjs";
import { analyzePackage, buildPortedPackage } from "../src/dependency-port.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitzts-port-scope-"));
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const json = (p, obj) => write(p, JSON.stringify(obj, null, 2) + "\n");
try {
  assert.deepEqual(scopeCandidateNames("@codemirror/state"), [
    "@blitzts/cm-state", "@blitzts/codemirror-state", "@blitzts/state",
  ]);
  assert.deepEqual(scopeCandidateNames("@lezer/common"), ["@blitzts/lezer-common", "@blitzts/common"]);
  assert.deepEqual(scopeCandidateNames("react"), ["@blitzts/react", "@blitzts/react-core"]);
  assert.deepEqual(scopeCandidateNames("style-mod"), ["@blitzts/style-mod", "@blitzts/cm-style-mod"]);

  const scopeRoot = path.join(tmp, "scope");
  const cmState = path.join(scopeRoot, "@blitzts", "cm-state");
  json(path.join(cmState, "package.json"), {
    name: "@blitzts/cm-state", version: "6.7.6", type: "module",
    exports: { ".": "./dist/index.ts" }, scriptc: { source: true },
  });
  write(path.join(cmState, "dist", "index.ts"), 'export const state = "from-scope";\n');
  write(path.join(cmState, "dist", "extra.ts"), "export const extra = 1;\n");

  const npmState = path.join(tmp, "npm", "@codemirror", "state");
  json(path.join(npmState, "package.json"), {
    name: "@codemirror/state", version: "6.7.6", type: "module",
    types: "./dist/index.d.ts",
    exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
    repository: { url: "https://example.invalid/upstream.git" },
  });
  write(path.join(npmState, "dist", "index.d.ts"), "export declare const state: string;\n");
  write(path.join(npmState, "dist", "index.js"), '"JS";\n');

  const hit = findScopePackage("@codemirror/state", { scopeRoots: [scopeRoot] });
  assert.equal(hit?.name, "@blitzts/cm-state");
  assert.equal(hit?.dir, cmState);
  assert.equal(findScopePackage("nonexistent-pkg", { scopeRoots: [scopeRoot] }), null);

  const info = analyzePackage(npmState, { scopeRoots: [scopeRoot], portAll: true });
  assert.equal(info.needsPort, true);
  assert.equal(info.strategy, "scope", "scope must win over upstream");
  assert.equal(info.scope.name, "@blitzts/cm-state");

  const built = buildPortedPackage(info, path.join(tmp, "cache"), {
    outRoot: path.join(tmp, "out"), scopeRoots: [scopeRoot],
  });
  assert.equal(built.buildKind, "scope-ts");
  assert.equal(built.scopeName, "@blitzts/cm-state");
  assert.equal(built.entry, "./dist/index.ts");
  assert.equal(fs.readFileSync(path.join(built.dir, "dist", "index.ts"), "utf8"),
    'export const state = "from-scope";\n');
  assert.equal(fs.existsSync(path.join(built.dir, "dist", "extra.ts")), true);
  assert.equal(fs.existsSync(path.join(built.dir, "dist", "index.d.ts")), true);
  assert.equal(fs.existsSync(path.join(built.dir, "dist", "index.js")), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(built.dir, "package.json"), "utf8"));
  assert.equal(manifest.name, "@codemirror/state");
  assert.equal(manifest.scriptc.source, true);
  assert.equal(manifest.exports["."].import, "./dist/index.ts");

  // Without scope, upstream strategy takes over (and --no-scope disables lookup).
  assert.equal(analyzePackage(npmState, { scope: false, scopeRoots: [scopeRoot], portAll: true }).strategy, "upstream");
  assert.equal(analyzePackage(npmState, { scopeRoots: [], portAll: true }).strategy, "upstream");

  // Flat dist/npm style scope root (package.json carries the scoped name).
  const flatRoot = path.join(tmp, "flat-scope");
  json(path.join(flatRoot, "dom", "package.json"), {
    name: "@blitzts/dom", version: "0.3.0", exports: { ".": "./index.ts" }, scriptc: { source: true },
  });
  write(path.join(flatRoot, "dom", "index.ts"), "export const document = {};\n");
  assert.equal(findScopePackage("@blitzts/dom", { scopeRoots: [flatRoot] })?.name, "@blitzts/dom");

  // Direct emitter preserves all scope TS files and fixes exports targets.
  const emitted = emitScopeSource(cmState, npmState, path.join(tmp, "direct"));
  assert.equal(emitted.entry, "./dist/index.ts");
  assert.equal(emitted.scopeName, "@blitzts/cm-state");
  console.log("scope-first source resolution tests passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
