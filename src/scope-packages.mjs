/**
 * Scope-first source resolution for `@blitzts/*` packages.
 *
 * Rule: before fetching any upstream git repository or synthesizing TS from
 * shipped JS, look for an already-ported strict TypeScript module inside our
 * own `@blitzts` scope. Work such as CodeMirror, Lezer and Vim is published as
 * one private package `@blitzts/codemirror` with subdirectories for each
 * upstream package (`@blitzts/codemirror/codemirror-state`,
 * `@blitzts/codemirror/lezer-common`, ...), and all future ports follow the
 * same "`@blitzts/<private-package>/<subdirectory>`" layout.
 *
 * Naming rule:
 *   @codemirror/<short>         -> @blitzts/codemirror/codemirror-<short>
 *   @lezer/<short>              -> @blitzts/lezer/<short>
 *   @replit/codemirror-<short>  -> @blitzts/codemirror/codemirror-<short>
 *   @<scope>/<short>            -> @blitzts/<scope>/<short>
 *   <name>                      -> @blitzts/<name>
 * Exact matches come from the scope index (`byUpstream` / `blitzts.upstream`),
 * so a future private package can host modules from any upstream scope.
 *
 * Search roots (in order):
 *   1. `--scope <dir>` / `opts.scopeRoots` (explicit; `[]` disables discovery)
 *   2. `BLITZTS_SCOPE_DIR` (path-delimited list)
 *   3. `<projectRoot>/node_modules` -> `@blitzts/<group>`
 *   4. sibling `blitzts-lezer/dist`, `blitzts-codemirror/dist`,
 *      `blitzts-codemirror/packages`, `blitz-scriptc/dist/npm`,
 *      `blitzts-react/dist/npm`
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
const TS_RE = /\.[cm]?tsx?$/;
const DTS_RE = /\.d\.[cm]?ts$/;
const NON_MODULE_DIRS = new Set([
  "node_modules", "packages", "dist", "src", "build", "lib", "test", "tests",
  "__tests__", "docs", "examples", "fixtures", "coverage", "scripts", ".git",
  ".github", ".cache", "bin", "tools",
]);

function hasTsSource(dir) {
  return walk(dir).some((f) => TS_RE.test(f) && !DTS_RE.test(f));
}

/** Map an upstream package name to candidate `@blitzts/<group>/<sub>` names. */
export function scopeCandidateNames(name) {
  if (!name) return [];
  if (name.startsWith("@blitzts/")) return [name];
  if (name === "react") return ["@blitzts/react", "@blitzts/react-core"];
  if (name === "react-dom") return ["@blitzts/react-dom"];
  if (name.startsWith("@")) {
    const [scope, short] = name.slice(1).split("/");
    if (!short) return [];
    // CodeMirror and Vim live in @blitzts/codemirror; Lezer has its own
    // private package @blitzts/lezer (subdirectory = upstream short name).
    if (scope === "codemirror") return [`@blitzts/codemirror/codemirror-${short}`];
    if (scope === "replit" && short.startsWith("codemirror-")) {
      return [`@blitzts/codemirror/${short}`];
    }
    if (scope === "lezer") return [`@blitzts/lezer/${short}`];
    return [`@blitzts/${scope}/${short}`];
  }
  return [`@blitzts/${name}`];
}

/** Derive an upstream npm name from a subdirectory name under a scope group. */
export function upstreamNameForSubdir(sub, metaUpstream = "", groupName = "") {
  if (metaUpstream) return metaUpstream;
  if (groupName === "@blitzts/lezer") return `@lezer/${sub}`;
  if (groupName === "@blitzts/codemirror") {
    if (sub.startsWith("codemirror-")) return `@codemirror/${sub.slice("codemirror-".length)}`;
    return "";
  }
  const m = sub.match(/^(codemirror|lezer)-(.+)$/);
  if (m) return `@${m[1]}/${m[2]}`;
  return "";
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
    for (const sub of [
      "blitzts-lezer/dist",
      "blitzts-codemirror/dist",
      "blitzts-codemirror/packages",
      "blitz-scriptc/dist/npm",
      "blitzts-react/dist/npm",
    ]) {
      const p = path.join(cur, sub);
      if (fs.existsSync(p)) roots.push(p);
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return uniq(roots);
}

function scopeRootList(opts) {
  // `[]` explicitly disables auto-discovery; `undefined` uses default roots.
  return opts.scopeRoots
    ? opts.scopeRoots.map((x) => path.resolve(x))
    : defaultScopeRoots(opts.projectRoot);
}

/** Collect `@blitzts/*` private-package directories from all scope roots. */
function discoverGroups(roots) {
  const seen = new Set();
  const groups = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const candidates = [];
    const scoped = path.join(root, "@blitzts");
    if (fs.existsSync(scoped)) {
      for (const ent of fs.readdirSync(scoped, { withFileTypes: true })) {
        if (ent.isDirectory()) candidates.push(path.join(scoped, ent.name));
      }
    }
    for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
      if (ent.isDirectory() && !ent.name.startsWith(".")) candidates.push(path.join(root, ent.name));
    }
    for (const dir of candidates) {
      const pkg = readJson(path.join(dir, "package.json"));
      if (!pkg?.name?.startsWith("@blitzts/")) continue;
      const real = path.resolve(dir);
      if (seen.has(real)) continue;
      seen.add(real);
      groups.push({ dir, pkg });
    }
  }
  return groups;
}

/** Find `<sub>` module directories inside one `@blitzts/<group>` private package. */
function discoverModules(groupDir, pkg, subUpstream) {
  const mods = [];
  const parents = [path.join(groupDir, "packages"), groupDir];
  for (const parent of parents) {
    if (!fs.existsSync(parent)) continue;
    for (const ent of fs.readdirSync(parent, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith(".") || NON_MODULE_DIRS.has(ent.name)) continue;
      const dir = path.join(parent, ent.name);
      if (!hasTsSource(dir)) continue;
      const meta = readJson(path.join(dir, "package.json"));
      const explicit = meta?.blitzts?.upstream || pkg.blitzts?.upstreamMap?.[ent.name]
        || pkg.blitzts?.upstreamMap?.[`./${ent.name}`];
      mods.push({
        sub: ent.name,
        dir,
        upstream: upstreamNameForSubdir(ent.name, explicit || subUpstream.get(ent.name), pkg.name),
      });
    }
  }
  return mods;
}

/**
 * Build an index of shipped `@blitzts/<group>/<sub>` source modules.
 * `byUpstream` maps an upstream npm name to its scope module;
 * `byName` maps both `@blitzts/<group>` and `@blitzts/<group>/<sub>`.
 */
export function buildScopeIndex(opts = {}) {
  if (opts.index) return opts.index;
  const roots = scopeRootList(opts);
  const groups = discoverGroups(roots);
  // Dedicated multi-package source trees carry exact `blitzts.upstream` metadata,
  // which disambiguates names like `@replit/codemirror-vim`.
  const subUpstream = new Map();
  for (const { dir, pkg } of groups) {
    const up = pkg.blitzts?.upstream;
    if (up?.startsWith("@")) {
      const sub = path.basename(dir);
      if (!subUpstream.has(sub)) subUpstream.set(sub, up);
    }
  }
  const byUpstream = new Map();
  const byName = new Map();
  for (const { dir, pkg } of groups) {
    const groupName = pkg.name;
    const groupEntry = {
      name: groupName, groupName, sub: "", version: pkg.version || "",
      dir, groupDir: dir, pkg, upstream: "",
    };
    if (!byName.has(groupName)) byName.set(groupName, groupEntry);
    const groupUpstream = pkg.blitzts?.upstream || groupName.slice("@blitzts/".length);
    if (hasTsSource(dir) && !byUpstream.has(groupUpstream)) {
      byUpstream.set(groupUpstream, groupEntry);
    }
    for (const mod of discoverModules(dir, pkg, subUpstream)) {
      const name = `${groupName}/${mod.sub}`;
      const entry = {
        name, groupName, sub: mod.sub, version: pkg.version || "",
        dir: mod.dir, groupDir: dir, pkg, upstream: mod.upstream,
      };
      if (mod.upstream && !byUpstream.has(mod.upstream)) byUpstream.set(mod.upstream, entry);
      if (!byName.has(name)) byName.set(name, entry);
    }
  }
  return { byUpstream, byName, groups };
}

/**
 * Find an existing `@blitzts/<group>/<sub>` source module for `name`.
 * Returns `{ name, version, dir, groupDir, sub, pkg }` or null.
 */
export function findScopePackage(name, opts = {}) {
  if (!name) return null;
  const index = buildScopeIndex(opts);
  const mapped = opts.upstreamMap?.[name];
  if (mapped) {
    const hit = index.byName.get(mapped);
    if (hit) return hit;
  }
  if (name.startsWith("@blitzts/")) {
    return index.byName.get(name) || null;
  }
  const direct = index.byUpstream.get(name);
  if (direct) return direct;
  for (const cand of scopeCandidateNames(name)) {
    const hit = index.byName.get(cand);
    if (hit) return hit;
  }
  // Legacy flat layout (`@blitzts/codemirror-state` as its own package).
  const roots = scopeRootList(opts);
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const short = name.startsWith("@") ? name.slice(1).replace("/", "-") : name;
    for (const dir of [path.join(root, "@blitzts", short), path.join(root, short)]) {
      const pkg = readJson(path.join(dir, "package.json"));
      if (pkg?.name?.startsWith("@blitzts/") && pkg.blitzts?.upstream !== name && hasTsSource(dir)) {
        return {
          name: pkg.name, groupName: pkg.name, sub: "", version: pkg.version || "",
          dir, groupDir: dir, pkg,
        };
      }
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
 * Emit a scope module's TS sources into the target package's directory layout:
 * shipped `.d.ts` from the installed package + our scope `.ts` sources.
 */
export function emitScopeSource(scopeDir, npmPkgDir, dstDir, scopeName) {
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
    fs.writeFileSync(out, TS_RE.test(rel) ? normalizeRelativeImports(code) : code);
    emittedSet.add(rel.split(path.sep).join("/"));
  };

  for (const dts of walk(npmPkgDir).filter((f) => DTS_RE.test(f))) {
    const rel = path.relative(npmPkgDir, dts);
    write(dts, rel);
    declared.push(rel.split(path.sep).join("/"));
  }
  for (const f of walk(scopeDir)) {
    if (!TS_RE.test(f)) continue;
    const rel = path.relative(scopeDir, f);
    if (emittedSet.has(rel.split(path.sep).join("/"))) continue;
    write(f, rel);
    if (!DTS_RE.test(rel)) emitted.push(rel.split(path.sep).join("/"));
  }
  if (!emitted.length) return null;

  const typesField = npmPkg.types || npmPkg.typings || "";
  let entry = typesField
    ? "./" + (DTS_RE.test(typesField)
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

  return { emitted, declared, entry, scopeName: scopeName || scopePkg.name || npmPkg.name, scopeVersion: scopePkg.version };
}
