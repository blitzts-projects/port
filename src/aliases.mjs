/**
 * Vite alias expansion shared by the staticize codemod and the native build.
 *
 * Specifiers are rewritten through an ordered alias list; an absolute file
 * target is resolved against the real filesystem (.tsx/.ts/.d.ts/index.*) and
 * emitted as a relative import so the generated native tree is self-contained.
 */
import fs from "node:fs";
import path from "node:path";

function resolvePathCandidate(target) {
  if (!path.isAbsolute(target)) return null;
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return target;
  for (const suffix of [".tsx", ".ts", ".d.ts", "/index.tsx", "/index.ts"]) {
    const candidate = target + suffix;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** Rewrite an import specifier using aliases; absolute file paths become relative. */
export function applyAliases(specifier, aliases, fromFile) {
  for (const { find, replacement } of aliases) {
    const prefix = find.endsWith("/") ? find : find + "/";
    let target = null;
    if (specifier === find) target = replacement;
    else if (specifier.startsWith(prefix)) target = replacement + specifier.slice(find.length);
    if (target === null) continue;
    const file = resolvePathCandidate(target);
    if (file !== null) {
      let rel = path.relative(path.dirname(fromFile), file).split(path.sep).join("/");
      if (!rel.startsWith(".")) rel = "./" + rel;
      return rel;
    }
    return target;
  }
  return specifier;
}
