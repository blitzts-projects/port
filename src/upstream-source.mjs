/**
 * Upstream-source replacement using ScriptC's native source-package contract.
 *
 * `"scriptc": { "source": true }` in package.json (plus `exports` pointing at
 * `.ts` files) tells ScriptC to compile a package's TypeScript as program
 * source instead of its published JavaScript. See vercel-labs/scriptc:
 * packages/compiler/src/project-config.ts and frontend/resolve.ts
 * (`isSourcePackageDir`, `isSourcePackagePath`), and
 * tests/harness/source-package.test.ts.
 *
 * This module fetches the upstream commit matching the installed npm version
 * (exact version tag, never a drifting HEAD) and materializes a source-package
 * view under <nativeDir>/node_modules: replaced packages get upstream src/*.ts
 * with `"scriptc": { "source": true }`, and all other packages are linked to
 * the real node_modules. Application sources and imports need no rewriting.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { emitIsomorphicTs, sourcePackageManifest } from "./build-layout.mjs";
import { emitScopeSource, findScopePackage } from "./scope-packages.mjs";

const TS_RE = /\.(?:ts|tsx|mts|cts)$/;
const DTS_RE = /\.d\.[cm]?ts$/;

function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

/** Parse a git URL (optionally `#ref`) into { repo, ref }. */
export function parseSourceField(source, version = "") {
  if (typeof source !== "string" || !source.trim()) return null;
  const hash = source.lastIndexOf("#");
  const repo = (hash < 0 ? source : source.slice(0, hash)).trim();
  const ref = (hash < 0 ? version : source.slice(hash + 1)).trim();
  if (!/^https?:\/\//.test(repo) || !repo.endsWith(".git")) return null;
  return { repo, ref };
}

/** Normalize repository.url (git+https://, https://) to a .git URL. */
export function normalizeRepoUrl(url) {
  if (typeof url !== "string") return null;
  let s = url.trim();
  if (s.startsWith("git+")) s = s.slice(4);
  if (s.endsWith(".git")) return s;
  if (/^https?:\/\//.test(s)) return s + ".git";
  return null;
}

/**
 * Read the source-package opt-in from a package.json:
 *   "scriptc": { "source": true }            -> derive from repository.url
 *   "scriptc": { "source": "<git-url>" }     -> explicit repo/ref
 *   "source": "<git-url>"                    -> explicit repo/ref (compat)
 */
export function readSourceField(pkgDir) {
  const file = path.join(pkgDir, "package.json");
  if (!fs.existsSync(file)) return null;
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  const version = pkg.version || "";
  const setting = pkg.scriptc?.source;
  let parsed = null;
  if (setting === true) {
    const repo = normalizeRepoUrl(pkg.repository?.url || pkg.repository);
    parsed = repo ? parseSourceField(repo, version) : null;
  } else if (typeof setting === "string") {
    parsed = parseSourceField(setting, version);
  } else if (pkg.source) {
    parsed = parseSourceField(pkg.source, version);
  }
  if (!parsed) return null;
  return { name: pkg.name, version, ...parsed };
}

function cacheKey(repo, ref) {
  return repo.replace(/^https?:\/\//, "").replace(/[^a-zA-Z0-9._-]+/g, "_") + "__" + ref;
}

/** Shallow-clone an exact tag into a persistent cache; returns null on miss. */
export function fetchUpstreamSource(repo, ref, cacheDir) {
  const dir = path.join(cacheDir, cacheKey(repo, ref));
  const okFile = path.join(dir, ".upstream-ok");
  if (fs.existsSync(okFile)) {
    return { dir, commit: fs.readFileSync(okFile, "utf8").trim() };
  }
  fs.mkdirSync(cacheDir, { recursive: true });
  for (const tag of ref ? [ref, `v${ref}`] : []) {
    const tmp = dir + ".tmp";
    fs.rmSync(tmp, { recursive: true, force: true });
    try {
      execFileSync("git", ["clone", "--depth", "1", "--quiet", "--branch", tag, repo, tmp], {
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 60_000,
      });
    } catch {
      fs.rmSync(tmp, { recursive: true, force: true });
      continue;
    }
    if (!fs.existsSync(path.join(tmp, "src"))) {
      fs.rmSync(tmp, { recursive: true, force: true });
      continue;
    }
    let commit = "";
    try {
      commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: tmp, encoding: "utf8" }).trim();
    } catch { /* optional */ }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
    fs.writeFileSync(okFile, commit + "\n");
    return { dir, commit };
  }
  return null;
}

/** Add explicit .ts extensions to extensionless relative TS imports. */
export function normalizeRelativeImports(code) {
  return code.replace(
    /((?:from\s+|import\s*\(?\s*)["'])(\.{1,2}\/[^"']+)(["'])/g,
    (all, pre, spec, post) => {
      if (/\.[a-zA-Z0-9]+$/.test(spec)) return all;
      return pre + spec + ".ts" + post;
    },
  );
}

function walkTs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === ".git"
      || ent.name === ".upstream-cache" || ent.name === ".source-packages") continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTs(p, out);
    else if (TS_RE.test(ent.name) && !DTS_RE.test(ent.name)) out.push(p);
  }
  return out;
}

/** Collect bare package specifiers from a TS/TSX source tree. */
export function referencedPackages(srcDir) {
  const names = new Set();
  const pat = /(?:from\s+|import\s*\(?\s*)["']([^"']+)["']/g;
  for (const file of walkTs(srcDir)) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(pat)) {
      const spec = m[1];
      if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("@/")) continue;
      const pkg = spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];
      if (/^[a-zA-Z0-9_@./-]+$/.test(pkg) && pkg !== "blitz:ffi") names.add(pkg);
    }
  }
  return names;
}

/** Resolve a bare package directory from a real node_modules root (pnpm aware). */
export function resolveRealPackage(realRoot, pkg) {
  const direct = path.join(realRoot, pkg);
  if (fs.existsSync(path.join(direct, "package.json"))) return direct;
  const pnpmDir = path.join(realRoot, ".pnpm");
  if (!fs.existsSync(pnpmDir)) return null;
  const key = pkg.replace("/", "+");
  for (const ent of fs.readdirSync(pnpmDir)) {
    if (ent === key || ent.startsWith(key + "@")) {
      const candidate = path.join(pnpmDir, ent, "node_modules", pkg);
      if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    }
  }
  return null;
}

/**
 * Build a ScriptC source package from upstream src/*.ts.
 * `exports` maps "." (and every source subpath) to .ts files, and
 * `"scriptc": { "source": true }` opts the package into source compilation.
 */
export function buildSourcePackage(info, fetched, npmPkgDir, dstDir) {
  const result = emitIsomorphicTs(fetched.dir, npmPkgDir, dstDir);
  if (!result.emitted.length) return null;
  const npmPkg = readJson(path.join(npmPkgDir, "package.json")) || {};
  const manifest = sourcePackageManifest({ ...npmPkg, name: info.name, version: info.version }, result);
  // If the published package had no exports map, expose every emitted module.
  if (!npmPkg.exports) {
    const map = { ".": result.entry };
    for (const rel of result.emitted) {
      const stem = rel.replace(/\.tsx?$/, "");
      if (stem !== "index" && !stem.endsWith(".d")) {
        map[`./${stem}`] = `./${rel}`;
      }
    }
    manifest.exports = map;
  }
  fs.writeFileSync(path.join(dstDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
  return { exports: manifest.exports, layout: result.layout.kind, entry: result.entry, commit: fetched.commit };
}

/**
 * Materialize a node_modules view for <nativeDir> where packages resolve to
 * TypeScript source. Scope-first: for every referenced package, try an
 * already-ported `@blitzts/<group>/<sub>` source module before fetching its
 * upstream git repository; opted-in packages without a scope match still
 * compile from their pinned upstream TypeScript source. Untouched packages are
 * symlinked.
 *
 * Returns { replaced, skipped, linked }.
 */
export function materializeUpstreamSources(nativeDir, realRoot, cacheDir, opts = {}) {
  const srcDir = path.join(nativeDir, "src");
  const cache = cacheDir || path.join(nativeDir, ".upstream-cache");
  const scopeOpts = { ...opts, projectRoot: opts.projectRoot || nativeDir };
  const sourceDirs = new Map();
  const replaced = [];
  const skipped = [];
  const linked = [];
  const packages = [...referencedPackages(srcDir)].sort();
  const realDirs = new Map();

  for (const pkg of packages) {
    const realDir = resolveRealPackage(realRoot, pkg);
    if (!realDir) { skipped.push({ pkg, reason: "not installed" }); continue; }
    realDirs.set(pkg, realDir);
    const viewDir = path.join(nativeDir, "node_modules", ...pkg.split("/"));
    const dst = path.join(nativeDir, ".source-packages", ...pkg.split("/"));

    // Step 1: our own @blitzts scope wins before any upstream source access.
    if (opts.scope !== false) {
      const scope = findScopePackage(pkg, scopeOpts);
      if (scope) {
        const built = emitScopeSource(scope.dir, realDir, dst, scope.name);
        if (built) {
          const npmPkg = readJson(path.join(realDir, "package.json")) || {};
          sourceDirs.set(pkg, dst);
          replaced.push({
            pkg, version: npmPkg.version || scope.version || "", strategy: "scope",
            scopeName: scope.name, scopeVersion: scope.version || "",
            entry: built.entry, source: path.relative(nativeDir, dst),
          });
          continue;
        }
      }
    }

    let info = readSourceField(realDir) || readSourceField(viewDir);
    if (!info && opts.extraSources && opts.extraSources[pkg]) {
      const pkgJson = path.join(realDir, "package.json");
      const version = fs.existsSync(pkgJson) ? (JSON.parse(fs.readFileSync(pkgJson, "utf8")).version || "") : "";
      info = parseSourceField(opts.extraSources[pkg], version);
    }
    if (!info) continue; // ordinary npm package: linked unchanged
    const fetched = fetchUpstreamSource(info.repo, info.ref, cache);
    if (!fetched) { skipped.push({ pkg, reason: `tag ${info.ref} not found` }); continue; }
    const built = buildSourcePackage(info, fetched, realDir, dst);
    if (!built) { skipped.push({ pkg, reason: "no upstream src/index.ts" }); continue; }
    sourceDirs.set(pkg, dst);
    replaced.push({ pkg, version: info.version, strategy: "upstream", ref: info.ref, repo: info.repo,
      commit: built.commit, source: path.relative(nativeDir, dst) });
  }

  // Rebuild <nativeDir>/node_modules: source packages as real directories,
  // everything else symlinked to the installed real package.
  const viewRoot = path.join(nativeDir, "node_modules");
  if (fs.lstatSync(viewRoot, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(viewRoot);
  else fs.rmSync(viewRoot, { recursive: true, force: true });
  fs.mkdirSync(viewRoot, { recursive: true });
  for (const pkg of packages) {
    const dst = path.join(viewRoot, ...pkg.split("/"));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (sourceDirs.has(pkg)) {
      fs.cpSync(sourceDirs.get(pkg), dst, { recursive: true });
    } else if (realDirs.has(pkg)) {
      fs.symlinkSync(fs.realpathSync(realDirs.get(pkg)), dst, "dir");
      linked.push(pkg);
    }
  }
  const report = { replaced, skipped, linked };
  if (opts.writeManifest !== false) {
    fs.writeFileSync(path.join(nativeDir, "upstream-manifest.json"), JSON.stringify(report, null, 2) + "\n");
  }
  return report;
}
