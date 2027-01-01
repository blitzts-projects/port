/**
 * Sync drift-checked equivalence patches (PATCHES) into pnpm's
 * `patchedDependencies` patch files.
 *
 * A pnpm patch file is a unified diff from the pristine npm tarball to the
 * desired package tree. OpenIDEA already ships functional patches there, so
 * this module regenerates each affected patch from the pristine tarball:
 *
 *   pristine npm tarball
 *     -> apply existing pnpm patch (functional fixes, if any)
 *     -> apply PATCHES entries in order (ScriptC equivalence rewrites)
 *     -> diff -u back to the pristine tarball
 *
 * Regenerating the whole diff (instead of appending hunks) keeps hunk line
 * numbers consistent and makes chained patches safe. Every PATCHES entry
 * asserts exactly one match, so upstream drift fails loudly.
 *
 * Usage: blitzts-port sync-patches <project-root> [--check] [--only pkg,...]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PATCHES } from "./patch-npm.mjs";
import { resolveRealPackage } from "./upstream-source.mjs";

const SKIP_NAMES = new Set(["node_modules", ".git"]);

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed: ${(r.stderr || r.stdout || "").trim()}`);
  }
  return r.stdout;
}

/** pnpm patch file name for a package: `@scope/name` -> `@scope__name[@version].patch`. */
export function patchFileName(pkg, version = "") {
  const base = pkg.replace("/", "__");
  return `${base}${version ? `@${version}` : ""}.patch`;
}

/** Read `patchedDependencies:` block from pnpm-workspace.yaml. */
export function parsePatchedDependencies(yamlText) {
  const map = new Map();
  let inBlock = false;
  for (const line of yamlText.split(/\r?\n/)) {
    if (/^patchedDependencies:\s*$/.test(line)) { inBlock = true; continue; }
    if (inBlock && /^\S/.test(line)) { inBlock = false; continue; }
    if (!inBlock) continue;
    const m = line.match(/^\s+"([^"]+)":\s*(\S+)\s*$/);
    if (m) map.set(m[1], m[2]);
  }
  return map;
}

/** Remove one `patchedDependencies` entry, preserving YAML formatting. */
export function removePatchedDependency(yamlText, spec) {
  const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return yamlText.replace(new RegExp(`^\\s*"${escaped}":\\s*\\S+\\r?\\n`, "m"), "");
}

/** Add or update one `patchedDependencies` entry, preserving YAML formatting. */
export function setPatchedDependency(yamlText, spec, relPath) {
  const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lineRe = new RegExp(`^(\\s*)"${escaped}":\\s*\\S+(\\s*)$`, "m");
  if (lineRe.test(yamlText)) {
    return yamlText.replace(lineRe, `$1"${spec}": ${relPath}$2`);
  }
  let out = yamlText;
  if (/^patchedDependencies:\s*$/m.test(out)) {
    const lines = out.split(/\r?\n/);
    const start = lines.findIndex((l) => /^patchedDependencies:\s*$/.test(l));
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^\S/.test(lines[i])) { end = i; break; }
    }
    while (end > start + 1 && lines[end - 1].trim() === "") end--;
    lines.splice(end, 0, `  "${spec}": ${relPath}`);
    out = lines.join("\n");
  } else {
    out = `${out.trimEnd()}\npatchedDependencies:\n  "${spec}": ${relPath}\n`;
  }
  return out;
}

/** Apply a pnpm patch file to an extracted package directory. */
export function applyPatchFile(pkgDir, patchFile, reverse = false) {
  const args = ["-p1", "--batch", "--forward", "--fuzz=0", "-d", pkgDir, "-i", patchFile];
  if (reverse) args.push("-R");
  run("patch", args);
}

/** True when every entry's `replace` is present in reverse order (already applied). */
function isFullyApplied(src, entries) {
  let s = src;
  for (const p of [...entries].reverse()) {
    if (p.replace === "") {
      if (s.includes(p.find)) return false;
      continue;
    }
    if (s.split(p.replace).length - 1 !== 1) return false;
    s = s.replace(p.replace, () => p.find);
  }
  return true;
}

/** Apply all PATCHES entries for one package with exact-once assertions. */
export function applyEquivalencePatches(pkgDir, patches, pkgName, opts = {}) {
  const byFile = new Map();
  for (const p of patches) {
    if (p.pkg !== pkgName) continue;
    if (!byFile.has(p.file)) byFile.set(p.file, []);
    byFile.get(p.file).push(p);
  }
  let count = 0;
  for (const [rel, entries] of byFile) {
    const file = path.join(pkgDir, rel);
    if (!fs.existsSync(file)) {
      throw new Error(`missing ${pkgName}/${rel} for [${entries[0].why}]`);
    }
    let src = fs.readFileSync(file, "utf8");
    // Regenerating an already-synced patch: the whole chain is already in the
    // existing pnpm patch, so reverse-applying restores the pre-SC state.
    if (opts.allowAlreadyApplied && isFullyApplied(src, entries)) continue;
    for (const p of entries) {
      const matches = src.split(p.find).length - 1;
      if (matches !== 1) {
        throw new Error(`${pkgName}/${rel}: expected 1 match for [${p.why}], found ${matches}`);
      }
      src = src.replace(p.find, () => p.replace);
      count++;
    }
    fs.writeFileSync(file, src);
  }
  return count;
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_NAMES.has(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(p, out);
    else out.push(p);
  }
  return out;
}

/** Generate a concatenated `diff -u` patch from pristineDir to patchedDir. */
export function generatePatchText(pristineDir, patchedDir) {
  const pristine = new Set(walkFiles(pristineDir).map((f) => path.relative(pristineDir, f)));
  const patched = new Set(walkFiles(patchedDir).map((f) => path.relative(patchedDir, f)));
  const parts = [];
  for (const rel of [...new Set([...pristine, ...patched])].sort()) {
    const a = path.join(pristineDir, rel);
    const b = path.join(patchedDir, rel);
    const existsA = fs.existsSync(a);
    const existsB = fs.existsSync(b);
    if (existsA && existsB && fs.readFileSync(a).equals(fs.readFileSync(b))) continue;
    const r = spawnSync("diff", [
      "-u", "--label", `a/${rel}`, "--label", `b/${rel}`,
      existsA ? a : "/dev/null", existsB ? b : "/dev/null",
    ], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
    if (r.status === 1) {
      parts.push(`diff --git a/${rel} b/${rel}\n${r.stdout}`);
    } else if (r.status !== 0) {
      throw new Error(`diff failed for ${rel}: ${r.stderr}`);
    }
  }
  return parts.join("");
}

/** Download the pristine npm tarball into `destDir`, returning the extracted package dir. */
export function fetchPristinePackage(pkg, version, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const tgz = run("npm", ["pack", `${pkg}@${version}`, "--silent", "--pack-destination", destDir]).trim();
  const file = path.join(destDir, tgz.split(/\r?\n/).pop());
  run("tar", ["-xzf", file, "-C", destDir]);
  return path.join(destDir, "package");
}

/**
 * Regenerate pnpm patch files for packages touched by `patches`.
 *
 * Returns `{ updated, unchanged, skipped, patchedDependencies }`.
 */
export function syncPnpmPatches(opts = {}) {
  const projectRoot = path.resolve(opts.projectRoot || ".");
  const patches = opts.patches || PATCHES;
  const only = opts.only && opts.only.length ? new Set(opts.only) : null;
  const nm = path.join(projectRoot, "node_modules");
  const patchesDir = path.join(projectRoot, "patches");
  const workspaceFile = path.join(projectRoot, "pnpm-workspace.yaml");
  const yamlText = fs.readFileSync(workspaceFile, "utf8");
  const patchedDeps = parsePatchedDependencies(yamlText);
  const pkgNames = [...new Set(patches.map((p) => p.pkg))].filter((n) => !only || only.has(n)).sort();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "blitzts-pnpm-patch-"));
  const updated = [], unchanged = [], skipped = [];
  let nextYaml = yamlText;
  try {
    for (const pkg of pkgNames) {
      // Exact version from patchedDependencies, else installed package.json.
      let spec = [...patchedDeps.keys()].find((k) => k === pkg || k.startsWith(`${pkg}@`));
      let version = spec && spec.includes("@") ? spec.slice(pkg.length + 1) : "";
      const installedDir = resolveRealPackage(nm, pkg);
      const installed = installedDir ? path.join(installedDir, "package.json") : "";
      if (!version && installed && fs.existsSync(installed)) {
        version = JSON.parse(fs.readFileSync(installed, "utf8")).version || "";
      }
      if (!version) {
        skipped.push({ pkg, reason: "version unavailable" });
        continue;
      }
      const key = `${pkg}@${version}`;
      const reset = opts.reset && opts.reset.includes(pkg);
      if (reset) {
        for (const spec of [key, pkg]) {
          if (patchedDeps.has(spec)) {
            const rel = patchedDeps.get(spec);
            if (rel) console.warn(`warning: --reset ${pkg} discards existing patch ${rel}`);
            nextYaml = removePatchedDependency(nextYaml, spec);
            if (!opts.check && rel) fs.rmSync(path.join(projectRoot, rel), { force: true });
            patchedDeps.delete(spec);
          }
        }
      }
      const existingRel = patchedDeps.get(key) || patchedDeps.get(pkg);
      const existingFile = existingRel ? path.join(projectRoot, existingRel) : null;

      // A patch entry may target an isomorphic TS output file that does not
      // exist in the pristine npm tarball (e.g. @lezer/common/dist/tree.ts).
      // Those are applied by `analyze-deps --apply`, not by pnpm.
      const relevant = patches.filter((p) => p.pkg === pkg);
      const pristineRoot = path.join(tmp, pkg.replace(/[^a-zA-Z0-9@._-]/g, "_"));
      let pristineDir;
      try {
        pristineDir = fetchPristinePackage(pkg, version, pristineRoot);
      } catch (e) {
        skipped.push({ pkg, reason: `pristine fetch failed: ${e.message}` });
        continue;
      }
      const missing = relevant.filter((p) => !fs.existsSync(path.join(pristineDir, p.file)));
      if (missing.length === relevant.length) {
        skipped.push({ pkg, reason: "PATCHES target isomorphic TS output, not npm tarball" });
        continue;
      }
      if (missing.length > 0) {
        skipped.push({ pkg, reason: `non-tarball files: ${missing.map((p) => p.file).join(", ")}` });
      }

      const workDir = path.join(tmp, `${pkg.replace(/[^a-zA-Z0-9@._-]/g, "_")}-work`);
      fs.cpSync(pristineDir, workDir, { recursive: true });
      if (existingFile && fs.existsSync(existingFile)) {
        try { applyPatchFile(workDir, existingFile); }
        catch (e) {
          skipped.push({ pkg, reason: `existing pnpm patch failed: ${e.message}` });
          continue;
        }
      }
      try {
        applyEquivalencePatches(workDir, relevant.filter((p) => !missing.includes(p)), pkg, { allowAlreadyApplied: true });
      } catch (e) {
        skipped.push({ pkg, reason: `equivalence patch drift: ${e.message}` });
        continue;
      }
      const text = generatePatchText(pristineDir, workDir);
      if (!text) {
        skipped.push({ pkg, reason: "no diff generated" });
        continue;
      }
      const relPath = existingRel || `patches/${patchFileName(pkg, version)}`;
      const outFile = path.join(projectRoot, relPath);
      if (!existingRel) {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        nextYaml = setPatchedDependency(nextYaml, key, relPath);
      }
      const prev = fs.existsSync(outFile) ? fs.readFileSync(outFile, "utf8") : "";
      if (prev === text) {
        unchanged.push({ pkg, version, relPath });
      } else if (!opts.check) {
        fs.writeFileSync(outFile, text);
        updated.push({ pkg, version, relPath, bytes: text.length });
      } else {
        updated.push({ pkg, version, relPath, bytes: text.length, checkOnly: true });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  if (!opts.check && nextYaml !== yamlText) fs.writeFileSync(workspaceFile, nextYaml);
  return { updated, unchanged, skipped, patchedDependencies: parsePatchedDependencies(nextYaml) };
}
