#!/usr/bin/env node
/**
 * @blitzts/port CLI — port upstream sources into strict native TS packages
 * that scriptc compiles directly.
 *
 * Subcommands:
 *   staticize   Single-file / directory codemod (Vite features -> static native TS)
 *   stub        Build a stub node_modules view (real .d.ts + empty JS shims)
 *   patch       Apply drift-checked equivalence patches to a node_modules view
 *   materialize Build a real-JS node_modules view with patches applied
 *   scan        Chunked, resumable `scriptc coverage` diagnostics scan
 *   upstream    Annotate package.json `source` / vendor upstream TS sources
 *   analyze-deps  One-shot dependency analysis; --apply replaces local node_modules JS with TS source packages
 *   sync-patches  Regenerate pnpm patch files from PATCHES equivalence rewrites
 *
 * Examples:
 *   blitzts-port staticize --in src/foo.tsx --aliases src=@abs/src
 *   blitzts-port stub <native-dir> [real-node-modules]
 *   blitzts-port patch <node-modules-dir>
 *   blitzts-port materialize <native-dir> [real-node-modules]
 *   blitzts-port scan --native <native-dir> --out /tmp/scan --chunk 65
 *   blitzts-port sync-patches <project-root> [--check]
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import url from "node:url";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const src = path.join(here, "..", "src");

const [cmd, ...rest] = process.argv.slice(2);
const usage = () => {
  console.error("usage: blitzts-port <staticize|stub|patch|materialize|scan|upstream|analyze-deps|sync-patches> [args]");
  process.exit(2);
};

const scripts = {
  staticize: path.join(src, "..", "bin", "staticize.mjs"),
  stub: path.join(src, "stub-npm.mjs"),
  patch: path.join(src, "patch-npm.mjs"),
  materialize: path.join(src, "materialize-npm.mjs"),
  scan: path.join(src, "scan.mjs"),
  upstream: path.join(here, "upstream.mjs"),
  "analyze-deps": path.join(here, "analyze-deps.mjs"),
  "sync-patches": path.join(here, "sync-patches.mjs"),
};

if (!cmd || !scripts[cmd]) usage();

const child = spawnSync(process.execPath, [scripts[cmd], ...rest], { stdio: "inherit" });
process.exit(child.status ?? 1);
