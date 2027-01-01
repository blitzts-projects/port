/**
 * Regression tests for scope-first source resolution:
 * `@blitzts/<private-package>/<subdirectory>` modules win over upstream git
 * and shipped JS, following the `blitzts-codemirror` single-package layout.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  scopeCandidateNames, findScopePackage, emitScopeSource, buildScopeIndex,
} from "../src/scope-packages.mjs";
import { analyzePackage, buildPortedPackage } from "../src/dependency-port.mjs";
import { materializeUpstreamSources } from "../src/upstream-source.mjs";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitzts-port-scope-"));
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const json = (p, obj) => write(p, JSON.stringify(obj, null, 2) + "\n");
try {
  // Current naming rule: @blitzts/<private-package>/<subdirectory>.
  assert.deepEqual(scopeCandidateNames("@codemirror/state"), [
    "@blitzts/codemirror/codemirror-state",
  ]);
  assert.deepEqual(scopeCandidateNames("@lezer/common"), ["@blitzts/lezer/common"]);
  assert.deepEqual(scopeCandidateNames("@replit/codemirror-vim"), [
    "@blitzts/codemirror/codemirror-vim",
  ]);
  assert.deepEqual(scopeCandidateNames("react"), ["@blitzts/react", "@blitzts/react-core"]);
  assert.deepEqual(scopeCandidateNames("style-mod"), ["@blitzts/style-mod"]);
  assert.deepEqual(scopeCandidateNames("@blitzts/dom"), ["@blitzts/dom"]);

  // Single private package @blitzts/codemirror with subdirectories.
  const scopeRoot = path.join(tmp, "scope");
  const groupDir = path.join(scopeRoot, "@blitzts", "codemirror");
  json(path.join(groupDir, "package.json"), {
    name: "@blitzts/codemirror", version: "0.1.0", type: "module",
    exports: {
      "./codemirror-state": {
        types: "./packages/codemirror-state/dist/index.d.ts",
        default: "./packages/codemirror-state/dist/index.ts",
      },
    },
    scriptc: { source: true },
  });
  const cmState = path.join(groupDir, "packages", "codemirror-state");
  write(path.join(cmState, "dist", "index.ts"), 'export const state = "from-scope";\n');
  write(path.join(cmState, "dist", "extra.ts"), "export const extra = 1;\n");
  json(path.join(scopeRoot, "@blitzts", "lezer", "package.json"), {
    name: "@blitzts/lezer", version: "0.1.0", type: "module",
    exports: { "./common": "./packages/common/index.ts" },
    scriptc: { source: true },
  });
  write(path.join(scopeRoot, "@blitzts", "lezer", "packages", "common", "index.ts"),
    "export const common = 1;\n");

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
  assert.equal(hit?.name, "@blitzts/codemirror/codemirror-state");
  assert.equal(hit?.groupName, "@blitzts/codemirror");
  assert.equal(hit?.sub, "codemirror-state");
  assert.equal(hit?.dir, cmState);
  assert.equal(findScopePackage("@lezer/common", { scopeRoots: [scopeRoot] })?.name,
    "@blitzts/lezer/common");
  assert.equal(findScopePackage("nonexistent-pkg", { scopeRoots: [scopeRoot] }), null);

  // A scope hit ports even JS + .d.ts packages (form=dts-js) before upstream.
  const info = analyzePackage(npmState, { scopeRoots: [scopeRoot], portAll: false });
  assert.equal(info.form, "dts-js");
  assert.equal(info.needsPort, true);
  assert.equal(info.strategy, "scope", "scope must win over upstream");
  assert.equal(info.scope.name, "@blitzts/codemirror/codemirror-state");

  const built = buildPortedPackage(info, path.join(tmp, "cache"), {
    outRoot: path.join(tmp, "out"), scopeRoots: [scopeRoot],
  });
  assert.equal(built.buildKind, "scope-ts");
  assert.equal(built.scopeName, "@blitzts/codemirror/codemirror-state");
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

  // Without scope, dts-js is left alone by default; --port-all falls back to upstream.
  assert.equal(analyzePackage(npmState, { scope: false, scopeRoots: [scopeRoot] }).strategy, "none");
  assert.equal(analyzePackage(npmState, { scope: false, scopeRoots: [scopeRoot], portAll: true }).strategy,
    "upstream");
  assert.equal(analyzePackage(npmState, { scopeRoots: [], portAll: true }).strategy, "upstream");

  // Metadata fallback: blitzts.upstream disambiguates unusual names like @replit/codemirror-vim.
  const metaRoot = path.join(tmp, "meta-scope");
  json(path.join(metaRoot, "@blitzts", "vim", "package.json"), {
    name: "@blitzts/vim", version: "0.1.0", scriptc: { source: true },
  });
  write(path.join(metaRoot, "@blitzts", "vim", "packages", "codemirror-vim", "index.ts"),
    "export const vim = 1;\n");
  json(path.join(metaRoot, "codemirror-vim", "package.json"), {
    name: "@blitzts/codemirror-vim", version: "6.4.0",
    blitzts: { upstream: "@replit/codemirror-vim" },
  });
  write(path.join(metaRoot, "codemirror-vim", "dist", "index.ts"), "export const vim = 2;\n");
  assert.equal(findScopePackage("@replit/codemirror-vim", { scopeRoots: [metaRoot] })?.name,
    "@blitzts/vim/codemirror-vim");

  // Direct emitter preserves all scope TS files and fixes exports targets.
  const emitted = emitScopeSource(cmState, npmState, path.join(tmp, "direct"),
    "@blitzts/codemirror/codemirror-state");
  assert.equal(emitted.entry, "./dist/index.ts");
  assert.equal(emitted.scopeName, "@blitzts/codemirror/codemirror-state");
  assert.equal(buildScopeIndex({ scopeRoots: [scopeRoot] }).byUpstream.has("@codemirror/state"), true);

  // `upstream materialize` also resolves scope-first without fetching git.
  const nativeDir = path.join(tmp, "native");
  write(path.join(nativeDir, "src", "app.ts"), 'import { state } from "@codemirror/state";\n');
  const report = materializeUpstreamSources(nativeDir, path.join(tmp, "npm"),
    path.join(tmp, "upstream-cache"), { scopeRoots: [scopeRoot] });
  assert.equal(report.replaced.length, 1);
  assert.equal(report.replaced[0].strategy, "scope");
  assert.equal(report.replaced[0].scopeName, "@blitzts/codemirror/codemirror-state");
  assert.equal(fs.existsSync(path.join(nativeDir, "node_modules", "@codemirror", "state", "dist", "index.ts")),
    true);
  assert.equal(fs.existsSync(path.join(nativeDir, "node_modules", "@codemirror", "state", "dist", "index.js")),
    false);
  console.log("scope-first source resolution tests passed");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
