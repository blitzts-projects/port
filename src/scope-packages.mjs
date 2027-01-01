/**
 * Scope-first source resolution for @blitzts/* packages.
 *
 * Rule: before fetching any upstream git repository or synthesizing TS from
 * shipped JS, look for an already-ported strict TypeScript package inside our
 * own `@blitzts` scope. This reuses work such as `@blitzts/dom`,
 * `@blitzts/react`, `@blitzts/cm-*`, `@blitzts/lezer-*` instead of re-porting
 * the same upstream package from scratch.
 *
 * Search roots (in order):
 *   1. `--scope <dir>` / `opts.scopeRoots` (explicit)
 *   2. `BLITZTS_SCOPE_DIR` (path-delimited list)
 *   3. `<projectRoot>/node_modules` -> `@blitzts/<short>`
 *   4. sibling `blitz-scriptc/dist/npm`, `blitzts-react/dist/npm`, etc. ->
 *      `<short>` (their package.json name is `@blitzts/<short>`)
 */
import fs from "node:fs";
import path from "node:path";
import { normalizeRelativeImports } from "./build-layout.mjs";

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function walk(dir, out = [], skip = ["node_modules", ".git", "test", "tests", "docs", "examples"]) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (skip.includes(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out, skip);
    else out.push(p);
  }
  return out;
}

const uniq = (arr) => [...new Set(arr)];

/** Map an upstream package name to candidate `@blitzts/*` names (priority order). */
export function scopeCandidateNames(name) {
  if (!name) return [];
  if (name.startsWith("@blitzts/")) return [name];
  if (name === "react") return ["@blitzts/react", "@blitzts/react-core"];
  if (name === "react-dom") return ["@blitzts/react-dom"];
  if (name.startsWith("@")) {
    const [scope, short] = name.slice(1).split("/");
    if (!short) return [];
    const prefix = scope === "codemirror" ? "cm" : scope;
    return uniq([
      `@blitzts/${prefix}-${short}`,
      `@blitzts/${scope}-${short}`,
      `@blitzts/${short}`,
    ]);
  }
  return uniq([`@blitzts/${name}`, `@blitzts/cm-${name}`]);
}

/** Discover scope roots without hardcoding absolute paths. */
export function defaultScopeRoots(projectRoot = process.cwd()) {
  const roots = [];
  const env = process.env.BLITZTS_SCOPE_DIR;
  if (env) {
    for (const p of env.split(path.delimiter)) {
      if (p.trim()) roots.push(path.resolve(p.trim()));
    }
  }
  roots.push(path.join(path.resolve(projectRoot), "node_modules"));
  let cur = path.resolve(projectRoot);
  for (let i = 0; i < 4; i++) {
    for (const sub of ["blitz-scriptc/dist/npm", "blitzts-react/dist/npm"]) {
      const p = path.join(cur, sub);
      if (fs.existsSync(p)) roots.push(p);
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return uniq(roots);
}

function isScopeSourcePackage(dir) {
  const pkg = readJson(path.join(dir, "package.json"));
  if (!pkg || !pkg.name?.startsWith("@blitzts/")) return null;
  const tsFiles = walk(dir).filter((f) => /\.[cm]?tsx?$/.test(f) && !/\.d\.[cm]?ts$/.test(f));
  if (!tsFiles.length) return null;
  return { dir, pkg, tsFiles };
}

/**
 * Find an existing `@blitzts/*` source package for `name`.
 * Returns `{ name, version, dir, pkg }` or null.
 */
export function findScopePackage(name, opts = {}) {
  const roots = opts.scopeRoots?.length
    ? opts.scopeRoots.map((x) => path.resolve(x))
    : defaultScopeRoots(opts.projectRoot);
  const candidates = scopeCandidateNames(name);
  for (const root of roots) {
    for (const cand of candidates) {
      const short = cand.slice("@blitzts/".length);
      // Node_modules-style root: @blitzts/<short>
      const scopedDir = path.join(root, "@blitzts", short);
      let hit = isScopeSourcePackage(scopedDir);
      if (hit) return { name: cand, version: hit.pkg.version || "", dir: hit.dir, pkg: hit.pkg };
      // Flat dist/npm-style root: <short>
      const flatDir = path.join(root, short);
      hit = isScopeSourcePackage(flatDir);
      if (hit) return { name: cand, version: hit.pkg.version || "", dir: hit.dir, pkg: hit.pkg };
    }
  }
  return null;
}

/** Resolve one subpath target of an exports map to an emitted `.ts` file. */
function resolveEmitted(spec, emittedSet, entry) {
  if (typeof spec !== "string") return spec;
  const ts = spec.replace(/\.(?:[cm]?js)$/, ".ts");
  if (ts.startsWith("./")) {
    const rel = ts.slice(2);
    if (emittedSet.has(rel)) return ts;
    const stem = rel.replace(/\.tsx?$/, "").split("/").pop();
    const match = [...emittedSet].find((f) => f.replace(/\.tsx?$/, "").split("/").pop() === stem);
    if (match) return "./" + match;
  }
  return entry;
}

function rewriteExports(value, emittedSet, entry) {
  if (Array.isArray(value)) return value.map((x) => rewriteExports(x, emittedSet, entry));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = rewriteExports(v, emittedSet, entry);
    return out;
  }
  return resolveEmitted(value, emittedSet, entry);
}

/**
 * Emit the scope package's TS sources into the target package's directory
 * layout: shipped `.d.ts` from the installed package + our scope `.ts` sources.
 */
export function emitScopeSource(scopeDir, npmPkgDir, dstDir) {
  const npmPkg = readJson(path.join(npmPkgDir, "package.json")) || {};
  const scopePkg = readJson(path.join(scopeDir, "package.json")) || {};
  fs.rmSync(dstDir, { recursive: true, force: true });
  fs.mkdirSync(dstDir, { recursive: true });

  const emitted = [];
  const declared = [];
  const emittedSet = new Set();
  const write = (src, rel) => {
    const out = path.join(dstDir, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const code = fs.readFileSync(src, "utf8");
    fs.writeFileSync(out, /\.[cm]?tsx?$/.test(rel) ? normalizeRelativeImports(code) : code);
    emittedSet.add(rel.split(path.sep).join("/"));
  };

  for (const dts of walk(npmPkgDir).filter((f) => /\.d\.[cm]?ts$/.test(f))) {
    const rel = path.relative(npmPkgDir, dts);
    write(dts, rel);
    declared.push(rel.split(path.sep).join("/"));
  }
  for (const f of walk(scopeDir)) {
    if (!/\.[cm]?tsx?$/.test(f)) continue;
    const rel = path.relative(scopeDir, f);
    if (emittedSet.has(rel.split(path.sep).join("/"))) continue;
    write(f, rel);
    if (!/\.d\.[cm]?ts$/.test(rel)) emitted.push(rel.split(path.sep).join("/"));
  }
  if (!emitted.length) return null;

  const typesField = npmPkg.types || npmPkg.typings || "";
  let entry = typesField
    ? "./" + (/\.d\.[cm]?ts$/.test(typesField)
      ? typesField.replace(/\.d\.[cm]?ts$/, ".ts")
      : typesField.replace(/\.(?:[cm]?js)$/, "") + ".ts")
    : "./index.ts";
  entry = resolveEmitted(entry, emittedSet, emitted[0]);
  if (!emittedSet.has(entry.slice(2))) {
    const scopeEntry = scopePkg.exports?.["."];
    const pick = typeof scopeEntry === "string"
      ? scopeEntry : scopeEntry?.default || scopePkg.main || "./index.ts";
    entry = resolveEmitted(pick, emittedSet, "./" + emitted[0]);
  }

  const manifest = {
    name: npmPkg.name,
    version: npmPkg.version,
    type: "module",
    ...(npmPkg.license ? { license: npmPkg.license } : {}),
  };
  for (const key of ["main", "module", "browser", "unpkg", "jsdelivr", "exports"]) {
    if (npmPkg[key] !== undefined) manifest[key] = rewriteExports(npmPkg[key], emittedSet, entry);
  }
  if (npmPkg.types || npmPkg.typings) manifest.types = npmPkg.types || npmPkg.typings;
  manifest.exports = manifest.exports && typeof manifest.exports === "object" && !Array.isArray(manifest.exports)
    ? manifest.exports : { ".": entry };
  manifest.main = manifest.main || entry;
  manifest.types = manifest.types || entry;
  manifest.scriptc = { ...(npmPkg.scriptc || {}), source: true };
  fs.writeFileSync(path.join(dstDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");

  return { emitted, declared, entry, scopeName: scopePkg.name, scopeVersion: scopePkg.version };
}
