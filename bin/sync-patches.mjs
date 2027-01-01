#!/usr/bin/env node
/**
 * Sync drift-checked equivalence patches into pnpm patch files.
 *
 *   blitzts-port sync-patches <project-root> [--check] [--only pkg,pkg,...] [--reset pkg,...]
 *
 * Regenerates each affected `patches/*.patch` from the pristine npm tarball:
 * existing pnpm functional patches first, then PATCHES equivalence rewrites.
 * `--check` reports drift without writing. `--reset` drops the package's
 * existing patch before regenerating (discards any functional patch for it).
 */
import path from "node:path";
import { syncPnpmPatches } from "../src/pnpm-patches.mjs";

function parseArgs(argv) {
  const args = { projectRoot: "", check: false, only: [], reset: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") { args.check = true; continue; }
    if (a === "--only") { args.only = argv[++i].split(",").map((x) => x.trim()).filter(Boolean); continue; }
    if (a === "--reset") { args.reset = argv[++i].split(",").map((x) => x.trim()).filter(Boolean); continue; }
    if (!a.startsWith("--") && !args.projectRoot) { args.projectRoot = path.resolve(a); continue; }
    throw new Error(`Unknown option: ${a}`);
  }
  if (!args.projectRoot) throw new Error("usage: blitzts-port sync-patches <project-root> [--check] [--only pkg,...] [--reset pkg,...]");
  return args;
}

const args = parseArgs(process.argv);
const result = syncPnpmPatches(args);
console.log(`updated: ${result.updated.length}, unchanged: ${result.unchanged.length}, skipped: ${result.skipped.length}${args.check ? " (check only)" : ""}`);
for (const u of result.updated) console.log(`  ${args.check ? "DRIFT" : "WROTE"} ${u.pkg}@${u.version} -> ${u.relPath} (${u.bytes} bytes)`);
for (const u of result.unchanged) console.log(`  SAME  ${u.pkg}@${u.version} -> ${u.relPath}`);
for (const s of result.skipped) console.log(`  SKIP  ${s.pkg}: ${s.reason}`);
