#!/usr/bin/env node
/**
 * Staticize codemod: rewrite Vite-flavored TS/TSX/CSS into strict static
 * native TS that scriptc compiles directly.
 *
 *   blitzts-port staticize --in <file|dir> [--out-dir <dir>]
 *     [--alias <find>=<replacement>]... [--define <KEY=VALUE>]...
 *     [--jsx-runtime-import <module>] [--css-out <file> [--css-export NAME]]
 *     [--check] [--report <report.json>]
 *
 * --check never writes and exits 1 on error-severity diagnostics.
 * Output files never overwrite existing sources (.generated.tsx / .native.ts).
 */
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import { transformSource } from "../src/transform.mjs";

const here = path.dirname(url.fileURLToPath(import.meta.url));

function parseDefineValue(value) {
  const eq = value.indexOf("=");
  if (eq < 0) throw new Error(`Invalid --define '${value}', expected KEY=VALUE`);
  const name = value.slice(0, eq).replace(/^import\.meta\.env\./, "");
  const text = value.slice(eq + 1);
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return [name, parsed];
}

function parseArgs(argv) {
  const args = {
    in: "", outDir: "", jsxRuntimeImport: "", cssOut: "",
    cssExport: "APP_CSS", report: "", check: false,
    defines: {}, aliases: [],
  };
  for (let i = 2; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith("--")) throw new Error(`Unexpected argument: ${raw}`);
    const key = raw.slice(2);
    if (key === "check") { args.check = true; continue; }
    if (i + 1 >= argv.length) throw new Error(`Missing value for --${key}`);
    const value = argv[++i];
    if (key === "in") args.in = value;
    else if (key === "out-dir") args.outDir = value;
    else if (key === "jsx-runtime-import") args.jsxRuntimeImport = value;
    else if (key === "css-out") args.cssOut = value;
    else if (key === "css-export") args.cssExport = value;
    else if (key === "report") args.report = value;
    else if (key === "alias") {
      const eq = value.indexOf("=");
      if (eq < 0) throw new Error(`Invalid --alias '${value}', expected FIND=REPLACEMENT`);
      args.aliases.push({ find: value.slice(0, eq), replacement: path.resolve(value.slice(eq + 1)) });
    } else if (key === "define") {
      const [name, parsed] = parseDefineValue(value);
      args.defines[name] = parsed;
    } else throw new Error(`Unknown option: --${key}`);
  }
  if (!args.in) throw new Error("Missing --in <file|dir>");
  return args;
}

function collectFiles(input) {
  const stat = fs.statSync(input);
  if (stat.isFile()) return [input];
  const out = [];
  (function walk(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", "dist", ".git"].includes(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (/\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")
        && !e.name.endsWith(".generated.ts") && !e.name.endsWith(".generated.tsx")
        && !e.name.endsWith(".native.ts")) out.push(full);
    }
  })(input);
  return out.sort();
}

function outputPath(file, input, args) {
  const rel = path.isAbsolute(input) && !fs.statSync(input).isFile()
    ? path.relative(input, file)
    : path.basename(file);
  if (args.outDir) return path.resolve(args.outDir, rel);
  if (file.endsWith(".tsx")) return file.replace(/\.tsx$/, ".generated.tsx");
  return file.replace(/\.ts$/, ".native.ts");
}

const args = parseArgs(process.argv);
const input = path.resolve(args.in);
if (!fs.existsSync(input)) throw new Error(`No such input: ${input}`);
const files = collectFiles(input);
const cssChunks = new Map();
const generatedFiles = new Map();
const diagnostics = [];
const outputs = [];

for (const file of files) {
  const sourceText = fs.readFileSync(file, "utf8");
  const result = transformSource({
    fileName: file,
    sourceText,
    defines: args.defines,
    aliases: args.aliases,
    jsxRuntimeImport: args.jsxRuntimeImport,
    cssOut: args.cssOut || undefined,
    cssChunks,
    generatedFiles,
  });
  diagnostics.push(...result.diagnostics);
  outputs.push({ file, dest: outputPath(file, input, args), code: result.code });
  for (const [genPath, genCode] of result.generatedFiles) {
    if (args.check) continue;
    fs.mkdirSync(path.dirname(genPath), { recursive: true });
    fs.writeFileSync(genPath, genCode);
    console.log(`CSS module map: ${path.basename(genPath)}`);
  }
}

if (!args.check) {
  for (const { dest, code } of outputs) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, code);
    console.log(`Wrote ${dest}`);
  }
  if (args.cssOut && cssChunks.size > 0) {
    const merged = [...cssChunks.entries()]
      .map(([abs, css]) => `/* from: ${path.basename(abs)} */\n${css.trim()}`)
      .join("\n\n") + "\n";
    const cssDest = path.resolve(args.cssOut);
    fs.mkdirSync(path.dirname(cssDest), { recursive: true });
    fs.writeFileSync(cssDest, merged);
    fs.writeFileSync(cssDest + ".ts", `export const ${args.cssExport} = ${JSON.stringify(merged)};\n`);
    console.log(`Merged ${cssChunks.size} CSS source(s) -> ${args.cssOut} (+ ${args.cssExport} TS constant)`);
  }
}

const errors = diagnostics.filter((d) => d.severity === "error");
for (const d of diagnostics) {
  const rel = path.relative(process.cwd(), d.file);
  console.error(`${rel}:${d.line}:${d.column}: ${d.severity} ${d.code}: ${d.message}`);
}
if (args.report) {
  fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
  fs.writeFileSync(path.resolve(args.report),
    JSON.stringify({ diagnostics, files: files.length }, null, 2) + "\n");
}
console.log(`${files.length} file(s), ${errors.length} error(s), ${diagnostics.length - errors.length} warning(s)`);
if (errors.length > 0) process.exitCode = 1;
