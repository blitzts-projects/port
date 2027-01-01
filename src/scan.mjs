/**
 * Chunked `scriptc coverage` scanner with resumable on-disk results.
 *
 * Splits each coverage group entry file into slices of N imports so every
 * `scriptc coverage` invocation stays inside a short sandbox window, writes
 * one JSON result per slice, and skips slices that already have a cached
 * result. Never runs a single long-lived compilation.
 *
 * Usage: node scan.mjs --native <native-dir> [--out <dir>] [--chunk 65]
 *                    [--timeout 35] [--ffi <ffi.json>] [--start 0] [--end N]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

function parseArgs(argv) {
  const args = {
    native: "",
    out: "",
    chunk: 65,
    timeout: 35,
    ffi: "",
    start: 0,
    end: -1,
  };
  for (let i = 2; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith("--")) throw new Error(`Unexpected argument: ${key}`);
    const value = argv[++i];
    if (key === "--native") args.native = value;
    else if (key === "--out") args.out = value;
    else if (key === "--chunk") args.chunk = Number(value);
    else if (key === "--timeout") args.timeout = Number(value);
    else if (key === "--ffi") args.ffi = value;
    else if (key === "--start") args.start = Number(value);
    else if (key === "--end") args.end = Number(value);
    else throw new Error(`Unknown option: ${key}`);
  }
  if (!args.native) throw new Error("Missing --native <dir>");
  return args;
}

/** Split every __cov/__cov_group_*.ts entry into chunk-sized slice files. */
export function buildSlices(covDir, outDir, chunk = 65) {
  fs.mkdirSync(outDir, { recursive: true });
  const slices = [];
  const groups = fs.readdirSync(covDir)
    .filter((f) => /^__cov_group_\d+\.ts$/.test(f))
    .sort();
  for (const group of groups) {
    const lines = fs.readFileSync(path.join(covDir, group), "utf8").split("\n").filter((l) => l.trim());
    if (lines.length === 0) continue;
    const header = lines[0];
    const rest = lines.slice(1);
    const gid = group.match(/__cov_group_(\d+)\.ts/)[1];
    if (rest.length <= chunk) {
      slices.push({ id: `g${gid}`, file: path.join(covDir, group), imports: rest.length });
      continue;
    }
    for (let k = 0; k < rest.length; k += chunk) {
      const sid = `g${gid}_${String(Math.floor(k / chunk)).padStart(2, "0")}`;
      const part = path.join(outDir, `${sid}.ts`);
      fs.writeFileSync(part, header + "\n" + rest.slice(k, k + chunk).join("\n") + "\n");
      slices.push({ id: sid, file: part, imports: Math.min(chunk, rest.length - k) });
    }
  }
  return slices;
}

/** Run one slice; cached results (JSON with `success`) are skipped. */
export function runSlices(slices, opts) {
  const scriptc = process.env.SCRIPTC_BIN || "scriptc";
  const ffi = opts.ffi;
  let ran = 0, failed = 0;
  for (const s of slices) {
    const out = path.join(opts.out, `${s.id}.json`);
    const err = path.join(opts.out, `${s.id}.err`);
    if (fs.existsSync(out)) {
      try {
        const cached = JSON.parse(fs.readFileSync(out, "utf8"));
        if ("success" in cached) { console.log(`${s.id} SKIP (cached)`); continue; }
      } catch { /* stale cache: rerun */ }
    }
    const cmd = [scriptc, "coverage", s.file];
    if (ffi) cmd.push("--ffi", ffi);
    cmd.push("--print=diagnostics");
    const t0 = Date.now();
    let payload = null, crashed = false;
    try {
      const stdout = execFileSync(cmd[0], cmd.slice(1), {
        timeout: opts.timeout * 1000,
        maxBuffer: 256 * 1024 * 1024,
        encoding: "utf8",
        stdio: ["ignore", "pipe", fs.openSync(err, "w")],
      });
      payload = JSON.parse(stdout);
    } catch (e) {
      crashed = true;
      fs.appendFileSync(err, String(e.message || e));
    }
    if (payload) fs.writeFileSync(out, JSON.stringify(payload, null, 1));
    const status = payload ? (payload.success ? "ok" : "diags") : "crash";
    if (status === "crash") failed++;
    console.log(`${s.id} ${status} imports=${s.imports} elapsed=${((Date.now() - t0) / 1000).toFixed(1)}s`, { ran: ++ran });
  }
  return { ran, failed, total: slices.length };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const opts = parseArgs(process.argv);
  opts.out = opts.out || path.join(os.tmpdir(), "blitzts-port-scan");
  opts.ffi = opts.ffi || process.env.FFI_JSON || "";
  const slices = buildSlices(path.join(opts.native, "__cov"), opts.out, opts.chunk);
  const end = opts.end < 0 ? slices.length : Math.min(opts.end, slices.length);
  console.log(`slices: ${slices.length}, running ${opts.start}..${end - 1}, timeout ${opts.timeout}s each`);
  const result = runSlices(slices.slice(opts.start, end), opts);
  console.log(`done: ran=${result.ran} crashed=${result.failed} total=${result.total}`);
}
