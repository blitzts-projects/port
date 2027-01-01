import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  patchFileName,
  parsePatchedDependencies,
  setPatchedDependency,
  applyPatchFile,
  applyEquivalencePatches,
  generatePatchText,
} from "../src/pnpm-patches.mjs";

assert.equal(patchFileName("@codemirror/view"), "@codemirror__view.patch");
assert.equal(patchFileName("@codemirror/state", "6.7.6"), "@codemirror__state@6.7.6.patch");

const yaml = `allowBuilds:
  simple-git-hooks: true
patchedDependencies:
  "@codemirror/view": patches/@codemirror__view.patch
  "@lezer/common@1.5.6": patches/@lezer__common@1.5.6.patch
`;
const deps = parsePatchedDependencies(yaml);
assert.equal(deps.get("@codemirror/view"), "patches/@codemirror__view.patch");
assert.equal(deps.get("@lezer/common@1.5.6"), "patches/@lezer__common@1.5.6.patch");
const updated = setPatchedDependency(yaml, "@codemirror/state@6.7.6", "patches/@codemirror__state@6.7.6.patch");
assert.equal(parsePatchedDependencies(updated).get("@codemirror/state@6.7.6"), "patches/@codemirror__state@6.7.6.patch");
assert.equal(setPatchedDependency(updated, "@codemirror/view", "patches/new.patch").includes('"@codemirror/view": patches/new.patch'), true);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitzts-pnpm-patches-test-"));
try {
  const pristine = path.join(tmp, "pristine");
  const work = path.join(tmp, "work");
  fs.mkdirSync(path.join(pristine, "dist"), { recursive: true });
  const original = "function f(x) {\n  return Object.hasOwnProperty.call(x, 'a');\n}\n";
  fs.writeFileSync(path.join(pristine, "dist/index.js"), original);
  fs.cpSync(pristine, work, { recursive: true });

  // Existing functional patch, then chained equivalence patches.
  const functional = "diff --git a/dist/index.js b/dist/index.js\n" +
    "--- a/dist/index.js\n+++ b/dist/index.js\n" +
    "@@ -1,3 +1,3 @@\n function f(x) {\n-  return Object.hasOwnProperty.call(x, 'a');\n+  return Object.hasOwnProperty.call(x, 'a'); // functional\n }\n";
  const patchFile = path.join(tmp, "functional.patch");
  fs.writeFileSync(patchFile, functional);
  applyPatchFile(work, patchFile);
  assert.equal(fs.readFileSync(path.join(work, "dist/index.js"), "utf8").includes("// functional"), true);

  const patches = [
    {
      pkg: "demo", file: "dist/index.js", why: "step 1",
      find: "Object.hasOwnProperty.call(x, 'a'); // functional",
      replace: "Object.hasOwnProperty(x, 'a'); // functional",
    },
    {
      pkg: "demo", file: "dist/index.js", why: "step 2",
      find: "Object.hasOwnProperty(x, 'a'); // functional",
      replace: "Object.keys(x).indexOf('a') >= 0; // functional",
    },
  ];
  assert.equal(applyEquivalencePatches(work, patches, "demo"), 2);
  assert.throws(() => applyEquivalencePatches(work, patches, "demo"), /expected 1 match/);

  const text = generatePatchText(pristine, work);
  assert.match(text, /diff --git a\/dist\/index\.js b\/dist\/index\.js/);
  const outFile = path.join(tmp, "merged.patch");
  fs.writeFileSync(outFile, text);
  const verify = path.join(tmp, "verify");
  fs.cpSync(pristine, verify, { recursive: true });
  applyPatchFile(verify, outFile);
  assert.equal(
    fs.readFileSync(path.join(verify, "dist/index.js"), "utf8"),
    fs.readFileSync(path.join(work, "dist/index.js"), "utf8"),
  );
  assert.equal(spawnSync("patch", ["-p1", "--dry-run", "-d", verify, "-i", outFile]).status !== 0, true);

  // `$&` in a replacement must stay literal (String.replace function form).
  const dollar = path.join(tmp, "dollar");
  fs.mkdirSync(dollar, { recursive: true });
  fs.writeFileSync(path.join(dollar, "index.js"), "call(x);\n");
  applyEquivalencePatches(dollar, [{
    pkg: "demo", file: "index.js", why: "literal $&",
    find: "call(x);", replace: "call(x, '$&');",
  }], "demo");
  assert.equal(fs.readFileSync(path.join(dollar, "index.js"), "utf8"), "call(x, '$&');\n");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log("pnpm-patches tests OK");
