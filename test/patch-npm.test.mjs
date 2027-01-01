/**
 * Integration check: the npm patch table still matches the pinned packages.
 * Never writes to /workspace/openidea/node_modules; works on a temp copy.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PATCHES, applyPatches } from "../src/patch-npm.mjs";

const realRoot = process.env.NPM_REAL_ROOT || "/workspace/openidea/node_modules";
const pnpmDir = path.join(realRoot, ".pnpm");

function resolveReal(pkg) {
  const direct = path.join(realRoot, pkg);
  if (fs.existsSync(direct)) return direct;
  const key = pkg.replace("/", "+");
  for (const ent of fs.readdirSync(pnpmDir)) {
    if (ent === key || ent.startsWith(key + "@")) {
      const candidate = path.join(pnpmDir, ent, "node_modules", pkg);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  throw new Error(`missing real package: ${pkg}`);
}

// Always check the currently installed packages, never .node-modules-backup:
// falling back to an older backup hides real version drift in the patch table.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitz-npm-patch-"));
try {
  for (const pkg of [...new Set(PATCHES.map((p) => p.pkg))]) {
    const src = fs.realpathSync(resolveReal(pkg));
    const dst = path.join(tmp, pkg);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.cpSync(src, dst, { recursive: true, dereference: false });
    // If patches were already applied in place, restore the pre-patch text on
    // the temp copy so drift is still checked against the real installed source.
    // Reverse order so chained patches (e.g. state's two hasOwnProperty edits)
    // unwind cleanly back to the installed source.
    for (const p of PATCHES.filter((x) => x.pkg === pkg).reverse()) {
      const file = path.join(dst, p.file);
      const text = fs.readFileSync(file, "utf8");
      if (text.includes(p.replace) && !text.includes(p.find)) {
        fs.writeFileSync(file, text.replace(p.replace, () => p.find));
      }
    }
  }
  // Snapshot the restored (pre-patch) file texts before applying, so the
  // replay below starts from the same state applyPatches saw.
  const pristine = new Map();
  for (const pkg of [...new Set(PATCHES.map((p) => p.pkg))]) {
    for (const file of [...new Set(PATCHES.filter((p) => p.pkg === pkg).map((p) => p.file))]) {
      pristine.set(`${pkg}/${file}`, fs.readFileSync(path.join(tmp, pkg, file), "utf8"));
    }
  }
  const applied = applyPatches(tmp);
  assert.equal(applied, PATCHES.length, "every patch must match exactly once");
  // Replay the patch sequence on per-file snapshots to verify, at each step,
  // that `find` matched exactly once and `replace` was inserted literally
  // (function form must not expand `$&` / `$1` replacement patterns).
  const replay = pristine;
  for (const p of PATCHES) {
    const key = `${p.pkg}/${p.file}`;
    const cur = replay.get(key);
    assert.equal(cur.split(p.find).length - 1, 1, `${key} [${p.why}] find drifted during replay`);
    const next = cur.replace(p.find, () => p.replace);
    assert.ok(next.includes(p.replace), `${key} [${p.why}] replacement not literal`);
    replay.set(key, next);
  }
  for (const [key, text] of replay) {
    const final = fs.readFileSync(path.join(tmp, key), "utf8");
    assert.equal(final, text, `${key} replay does not reproduce the patched file`);
  }
  assert.throws(() => applyPatches(tmp), /expected 1 match/, "patch drift detection must fire");
  console.log(`npm patch table verified: ${applied} patches`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
