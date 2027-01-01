/**
 * Minimal semantic-preserving patches for third-party npm packages that
 * scriptc 0.6.1 cannot lower directly.
 *
 * These are applied to a *copy* of the real node_modules inside the generated
 * native tree; upstream sources and the installed pnpm store stay untouched.
 * Each patch is an exact text replacement with an occurrence assertion, so
 * upstream drift fails loudly instead of silently doing nothing.
 *
 * Usage: node patch-npm.mjs <node-modules-dir>
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PATCHES = [
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1090: compound assignment to an untyped target field",
    find: '        if (name == "class" && target.class)\n            target.class += " " + source.class;\n        else if (name == "style" && target.style)\n            target.style += ";" + source.style;',
    replace: '        if (name == "class" && target.class)\n            target.class = target.class + " " + source.class;\n        else if (name == "style" && target.style)\n            target.style = target.style + ";" + source.style;',
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1031: destructuring assignment to nested targets",
    find: "        ({ altKey: options.altKey, ctrlKey: options.ctrlKey, shiftKey: options.shiftKey, metaKey: options.metaKey } = mods);",
    replace: "        options.altKey = mods.altKey;\n        options.ctrlKey = mods.ctrlKey;\n        options.shiftKey = mods.shiftKey;\n        options.metaKey = mods.metaKey;",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC2020: RegExp.exec on a nullable RegExp",
    find: "            else if (m = re.exec(text)) {",
    replace: "            else if (re !== null && (m = re.exec(text))) {",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1031: DOMChange.newSel is only assigned in constructor branches",
    find: "        this.bounds = null;\n        this.text = \"\";\n        this.domChanged = start > -1;",
    replace: "        this.bounds = null;\n        this.text = \"\";\n        this.newSel = null;\n        this.domChanged = start > -1;",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1031/SC2004: destructuring an undeclared class property",
    find: "    let { newSel } = domChange, { state } = view, sel = state.selection.main;",
    replace: "    let newSel = domChange.newSel, state = view.state, sel = state.selection.main;",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1090: mustMeasureContent mixes boolean and 'refresh'",
    find: "        this.mustMeasureContent = true;\n        this.defaultTextDirection = Direction.LTR;",
    replace: "        this.mustMeasureContent = true;\n        this.mustRefreshContent = false;\n        this.defaultTextDirection = Direction.LTR;",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1090: mustMeasureContent mixes boolean and 'refresh'",
    find: '        let refresh = this.heightOracle.mustRefreshForWrapping(whiteSpace) || this.mustMeasureContent === "refresh";',
    replace: "        let refresh = this.heightOracle.mustRefreshForWrapping(whiteSpace) || this.mustRefreshContent;",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1090: assigning a string to a boolean field",
    find: '                this.viewState.mustMeasureContent = "refresh";',
    replace: "                this.viewState.mustRefreshContent = true;\n                this.viewState.mustMeasureContent = true;",
  },
  {
    pkg: "@codemirror/state",
    file: "dist/index.js",
    why: "SC1090: Function.prototype.call across checked-value boundary",
    find: "            else if (Object.hasOwnProperty.call(combine, key))",
    replace: "            else if (Object.hasOwnProperty(combine, key))",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1016: break tree.ts <-> parse.ts cycle; Parser is only used as a type in tree.ts",
    find: 'import {Parser} from "./parse.ts"',
    replace: 'import type {Parser} from "./parse.ts"',
  },
  {
    pkg: "@codemirror/state",
    file: "dist/index.js",
    why: "SC1090: untyped JS parameters degrade the imported binding",
    find: "function findClusterBreak(str, pos, forward = true, includeExtending = true) {\n    return findClusterBreak$1(str, pos, forward, includeExtending);\n}",
    replace: "/**\n * @param {string} str\n * @param {number} pos\n * @param {boolean} forward\n * @param {boolean} includeExtending\n * @returns {number}\n */\nfunction findClusterBreak(str, pos, forward = true, includeExtending = true) {\n    return findClusterBreak$1(str, pos, forward, includeExtending);\n}",
  },
  {
    pkg: "@codemirror/state",
    file: "dist/index.js",
    why: "SC2020: Object.hasOwnProperty is not a native value",
    find: "            else if (Object.hasOwnProperty(combine, key))",
    replace: "            else if (Object.keys(combine).indexOf(key) >= 0)",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC1090/SC2004: untyped event degrades the imported keyName binding",
    find: "    let name = keyName(event);",
    replace: "    let name = keyName(/** @type {KeyboardEvent} */ (event));",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC2001: untyped Viewport/getViewport pollutes viewports type",
    find: "class Viewport {\n    constructor(from, to) {\n        this.from = from;\n        this.to = to;\n    }\n}",
    replace: "class Viewport {\n    /**\n     * @param {number} from\n     * @param {number} to\n     */\n    constructor(from, to) {\n        this.from = from;\n        this.to = to;\n    }\n}",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC2001: untyped getViewport return pollutes viewports type",
    find: "    getViewport(bias, scrollTarget) {\n        // This will divide VP.Margin",
    replace: "    /**\n     * @param {number} bias\n     * @param {*} scrollTarget\n     * @returns {Viewport}\n     */\n    getViewport(bias, scrollTarget) {\n        // This will divide VP.Margin",
  },
  {
    pkg: "@codemirror/view",
    file: "dist/index.js",
    why: "SC2001: initialize viewports so its type is Viewport[]",
    find: "class ViewState {\n    constructor(view, state) {\n        this.view = view;\n        this.state = state;",
    replace: "class ViewState {\n    constructor(view, state) {\n        this.view = view;\n        this.state = state;\n        /** @type {Viewport[]} */\n        this.viewports = [];",
  },
  {
    pkg: "@codemirror/merge",
    file: "dist/index.js",
    why: "SC1031: destructuring assignment from a checked-dynamic source",
    find: "                ({ toA: refA, toB: refB } = chunks[lo - 1]);",
    replace: "                refA = chunks[lo - 1].toA;\n                refB = chunks[lo - 1].toB;",
  },
  {
    pkg: "@codemirror/merge",
    file: "dist/index.js",
    why: "SC1031: destructuring assignment to class instance targets",
    find: "        ({ deco: this.deco, gutter: this.gutter } = getChunkDeco(view));",
    replace: "        let chunkDeco = getChunkDeco(view);\n        this.deco = chunkDeco.deco;\n        this.gutter = chunkDeco.gutter;",
  },
  {
    pkg: "@codemirror/merge",
    file: "dist/index.js",
    why: "SC1031: nested destructuring assignment in update()",
    find: "        if (update.docChanged || update.viewportChanged || chunksChanged(update.startState, update.state) ||\n            configChanged(update.startState, update.state))\n            ({ deco: this.deco, gutter: this.gutter } = getChunkDeco(update.view));",
    replace: "        if (update.docChanged || update.viewportChanged || chunksChanged(update.startState, update.state) ||\n            configChanged(update.startState, update.state)) {\n            let chunkDeco = getChunkDeco(update.view);\n            this.deco = chunkDeco.deco;\n            this.gutter = chunkDeco.gutter;\n        }",
  },
  {
    pkg: "@codemirror/search",
    file: "dist/index.js",
    why: "SC1090: assignment to a property inside an expression",
    find: "            let off = this.re.lastIndex = this.matchPos - this.flat.from;",
    replace: "            let off = this.matchPos - this.flat.from;\n            this.re.lastIndex = off;",
  },
  {
    pkg: "@codemirror/legacy-modes",
    file: "mode/powershell.js",
    why: "SC1090: method calls on (RegExp|string) array elements",
    find: "  for (var i = 0; i < patterns.length; i++) {\n    if (patterns[i] instanceof RegExp) {\n      patterns[i] = patterns[i].source;\n    }\n    else {\n      patterns[i] = patterns[i].replace(/[-\\/\\\\^$*+?.()|[\\]{}]/g, '\\\\$&');\n    }\n  }\n\n",
    replace: "  var sources = [];\n  for (var i = 0; i < patterns.length; i++) {\n    var pattern = patterns[i];\n    if (pattern instanceof RegExp) {\n      sources.push(pattern.source);\n    }\n    else {\n      sources.push(pattern.replace(/[-\\/\\\\^$*+?.()|[\\]{}]/g, '\\\\$&'));\n    }\n  }\n\n",
  },
  {
    pkg: "@codemirror/legacy-modes",
    file: "mode/powershell.js",
    why: "SC1090: .join() on a mixed (RegExp|string) array",
    find: "  return new RegExp(prefix + '(' + patterns.join('|') + ')' + suffix, 'i');",
    replace: "  return new RegExp(prefix + '(' + sources.join('|') + ')' + suffix, 'i');",
  },
  {
    pkg: "@codemirror/search",
    file: "dist/index.js",
    why: "SC1090/SC2020: constructor returning a different class instance; hoist the multiline branch to the call site",
    find: "        if (/\\\\[sWDnr]|\\n|\\r|\\[\\^/.test(query))\n            return new MultilineRegExpCursor(text, query, options, from, to);\n",
    replace: "",
  },
  {
    pkg: "@codemirror/search",
    file: "dist/index.js",
    why: "SC1090/SC2020: keep the multiline RegExpCursor branch at its single call site",
    find: "    return new RegExpCursor(state.doc, spec.search, { ignoreCase: !spec.caseSensitive, test }, from, to);",
    replace: "    return /\\\\[sWDnr]|\\n|\\r|\\[\\^/.test(spec.search)\n        ? new MultilineRegExpCursor(state.doc, spec.search, { ignoreCase: !spec.caseSensitive, test }, from, to)\n        : new RegExpCursor(state.doc, spec.search, { ignoreCase: !spec.caseSensitive, test }, from, to);",
  },
  {
    pkg: "@codemirror/merge",
    file: "dist/index.js",
    why: "SC1090: mixed FacetProvider/PrecExtension array in configA",
    find: "        let configA = [mergeConfig.of({\n                side: \"a\",\n                sibling: () => this.b,\n                highlightChanges: config.highlightChanges !== false,\n                markGutter: config.gutter !== false\n            })];\n        if (config.gutter !== false)\n            configA.push(changeGutter);",
    replace: "        let configA = [mergeConfig.of({\n                side: \"a\",\n                sibling: () => this.b,\n                highlightChanges: config.highlightChanges !== false,\n                markGutter: config.gutter !== false\n            }), config.gutter !== false ? changeGutter : []];",
  },
  {
    pkg: "@codemirror/merge",
    file: "dist/index.js",
    why: "SC1090: mixed FacetProvider/PrecExtension array in configB",
    find: "        let configB = [mergeConfig.of({\n                side: \"b\",\n                sibling: () => this.a,\n                highlightChanges: config.highlightChanges !== false,\n                markGutter: config.gutter !== false\n            })];\n        if (config.gutter !== false)\n            configB.push(changeGutter);",
    replace: "        let configB = [mergeConfig.of({\n                side: \"b\",\n                sibling: () => this.a,\n                highlightChanges: config.highlightChanges !== false,\n                markGutter: config.gutter !== false\n            }), config.gutter !== false ? changeGutter : []];",
  },
  {
    pkg: "@lezer/common",
    file: "dist/index.d.ts",
    why: "SC2001: NodeProp<any> has no value lowering; default to unknown",
    find: "declare class NodeProp<T> {",
    replace: "declare class NodeProp<T = unknown> {",
  },
  {
    pkg: "@lezer/common",
    file: "dist/index.d.ts",
    why: "SC2009: NodeWeakMap<any> has no value lowering; default to unknown",
    find: "declare class NodeWeakMap<T> {",
    replace: "declare class NodeWeakMap<T = unknown> {",
  },
  {
    pkg: "@lezer/lr",
    file: "dist/index.d.ts",
    why: "SC2001: ContextTracker<any> has no value lowering; default to unknown",
    find: "declare class ContextTracker<T> {",
    replace: "declare class ContextTracker<T = unknown> {",
  },
  {
    pkg: "@codemirror/language",
    file: "dist/index.js",
    why: "SC2001: annotate new NodeProp() with unknown instead of implicit any",
    find: "const languageDataProp = /*@__PURE__*/new NodeProp();",
    replace: "const languageDataProp = /** @type {NodeProp<unknown>} */ (/*@__PURE__*/new NodeProp());",
  },
  {
    pkg: "@codemirror/language",
    file: "dist/index.js",
    why: "SC2001: annotate new NodeProp() with unknown instead of implicit any",
    find: "const sublanguageProp = /*@__PURE__*/new NodeProp();",
    replace: "const sublanguageProp = /** @type {NodeProp<unknown>} */ (/*@__PURE__*/new NodeProp());",
  },
  {
    pkg: "@codemirror/language",
    file: "dist/index.js",
    why: "SC2001: annotate new NodeProp() with unknown instead of implicit any",
    find: "const indentNodeProp = /*@__PURE__*/new NodeProp();",
    replace: "const indentNodeProp = /** @type {NodeProp<unknown>} */ (/*@__PURE__*/new NodeProp());",
  },
  {
    pkg: "@codemirror/language",
    file: "dist/index.js",
    why: "SC2001: annotate new NodeProp() with unknown instead of implicit any",
    find: "const bracketMatchingHandle = /*@__PURE__*/new NodeProp();",
    replace: "const bracketMatchingHandle = /** @type {NodeProp<unknown>} */ (/*@__PURE__*/new NodeProp());",
  },
  {
    pkg: "@codemirror/language",
    file: "dist/index.js",
    why: "SC2001: annotate new NodeProp() with unknown instead of implicit any",
    find: "        this.stateAfter = new NodeProp({ perNode: true });",
    replace: "        this.stateAfter = /** @type {NodeProp<unknown>} */ (new NodeProp({ perNode: true }));",
  },
  {
    pkg: "@codemirror/language",
    file: "dist/index.js",
    why: "SC2001: annotate foldNodeProp with unknown instead of implicit any",
    find: "const foldNodeProp = /*@__PURE__*/new NodeProp();",
    replace: "const foldNodeProp = /** @type {NodeProp<unknown>} */ (/*@__PURE__*/new NodeProp());",
  },
  {
    pkg: "@codemirror/lang-markdown",
    file: "dist/index.js",
    why: "SC2001: annotate headingProp with unknown instead of implicit any",
    find: "const headingProp = /*@__PURE__*/new NodeProp();",
    replace: "const headingProp = /** @type {NodeProp<unknown>} */ (/*@__PURE__*/new NodeProp());",
  },
  {
    pkg: "@codemirror/lang-javascript",
    file: "dist/index.js",
    why: "SC2009: annotate cache with unknown instead of implicit any",
    find: "const cache = /*@__PURE__*/new NodeWeakMap();",
    replace: "const cache = /** @type {NodeWeakMap<unknown>} */ (/*@__PURE__*/new NodeWeakMap());",
  },
  {
    pkg: "@codemirror/lang-python",
    file: "dist/index.js",
    why: "SC2009: annotate cache with unknown instead of implicit any",
    find: "const cache = /*@__PURE__*/new NodeWeakMap();",
    replace: "const cache = /** @type {NodeWeakMap<unknown>} */ (/*@__PURE__*/new NodeWeakMap());",
  },
  {
    pkg: "@codemirror/lang-go",
    file: "dist/index.js",
    why: "SC2009: annotate cache with unknown instead of implicit any",
    find: "const cache = /*@__PURE__*/new NodeWeakMap();",
    replace: "const cache = /** @type {NodeWeakMap<unknown>} */ (/*@__PURE__*/new NodeWeakMap());",
  },
  {
    pkg: "@codemirror/lang-css",
    file: "dist/index.js",
    why: "SC2009: annotate VariablesByNode with unknown instead of implicit any",
    find: "const VariablesByNode = /*@__PURE__*/new NodeWeakMap();",
    replace: "const VariablesByNode = /** @type {NodeWeakMap<unknown>} */ (/*@__PURE__*/new NodeWeakMap());",
  },
  {
    pkg: "@lezer/generator",
    file: "dist/index.js",
    why: "SC2001: annotate new NodeProp() with unknown instead of implicit any",
    find: "prop: this.options.externalProp ? this.options.externalProp(prop.id.name) : new NodeProp(),",
    replace: "prop: this.options.externalProp ? this.options.externalProp(prop.id.name) : /** @type {NodeProp<unknown>} */ (new NodeProp()),",
  },
  {
    pkg: "@lezer/lr",
    file: "dist/index.d.ts",
    why: "SC2001: contextTracker?: ContextTracker<any> has no value lowering",
    find: "    contextTracker?: ContextTracker<any>;",
    replace: "    contextTracker?: ContextTracker<unknown>;",
  },
  // --- @lezer/common tree.ts: BaseNode structure rewrite -----------------
  // ScriptC rejects abstract members and inferred union overrides, so make
  // BaseNode members concrete with safe defaults (subclasses always
  // override them) and annotate subclass overrides with exact base types.
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: abstract property declarations unsupported; declare as abstract getters",
    find: "  abstract firstChild: SyntaxNode | null",
    replace: "  abstract get firstChild(): SyntaxNode | null",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: abstract property declarations unsupported; declare as abstract getters",
    find: "  abstract lastChild: SyntaxNode | null",
    replace: "  abstract get lastChild(): SyntaxNode | null",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: abstract property declarations unsupported; declare as abstract getters",
    find: "  abstract nextSibling: SyntaxNode | null",
    replace: "  abstract get nextSibling(): SyntaxNode | null",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: abstract property declarations unsupported; declare as abstract getters",
    find: "  abstract prevSibling: SyntaxNode | null",
    replace: "  abstract get prevSibling(): SyntaxNode | null",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.prop dispatching on the backing tree/type",
    find: "  abstract prop<T>(prop: NodeProp<T>): T | undefined",
    replace:
      "  prop<T>(prop: NodeProp<T>): T | undefined {\n    let node = this as any;\n    return node._tree ? node._tree.prop(prop) : node.type.prop(prop)\n  }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: BaseNode.prop is now the single concrete implementation",
    find: "  prop<T>(prop: NodeProp<T>): T | undefined { return this._tree.prop(prop) }",
    replace: "",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: BaseNode.prop is now the single concrete implementation",
    find: "  prop<T>(prop: NodeProp<T>): T | undefined { return this.type.prop(prop) }",
    replace: "",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: enter override must match the concrete base signature exactly",
    find: "  enter(pos: number, side: -1 | 0 | 1, mode = 0) {",
    replace: "  enter(pos: number, side: -1 | 0 | 1, mode: IterMode = 0 as IterMode) {",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.firstChild default; subclasses always override",
    find: "  abstract get firstChild(): SyntaxNode | null",
    replace: "  get firstChild(): SyntaxNode | null { return null }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.lastChild default; subclasses always override",
    find: "  abstract get lastChild(): SyntaxNode | null",
    replace: "  get lastChild(): SyntaxNode | null { return null }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.nextSibling default; subclasses always override",
    find: "  abstract get nextSibling(): SyntaxNode | null",
    replace: "  get nextSibling(): SyntaxNode | null { return null }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.prevSibling default; subclasses always override",
    find: "  abstract get prevSibling(): SyntaxNode | null",
    replace: "  get prevSibling(): SyntaxNode | null { return null }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.childAfter default; subclasses always override",
    find: "  abstract childAfter(pos: number): SyntaxNode | null",
    replace: "  childAfter(pos: number): SyntaxNode | null { return null }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.childBefore default; subclasses always override",
    find: "  abstract childBefore(pos: number): SyntaxNode | null",
    replace: "  childBefore(pos: number): SyntaxNode | null { return null }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: concrete BaseNode.toTree default; never reached for real nodes",
    find: "  abstract toTree(): Tree",
    replace: "  toTree(): Tree { throw new Error(\"abstract node\") }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC2003: cast `this` to the TreeCursor parameter union explicitly",
    find: "  cursor(mode: IterMode = 0 as IterMode) { return new TreeCursor(this as any, mode) }",
    replace: "  cursor(mode: IterMode = 0 as IterMode) { return new TreeCursor(this as unknown as TreeNode | BufferNode, mode) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base getter type (inferred union rejected)",
    find: "  get firstChild() { return this.nextChild(0, 1, 0, Side.DontCare) }",
    replace: "  get firstChild(): SyntaxNode | null { return this.nextChild(0, 1, 0, Side.DontCare) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base getter type (inferred union rejected)",
    find: "  get lastChild() { return this.nextChild(this._tree.children.length - 1, -1, 0, Side.DontCare) }",
    replace: "  get lastChild(): SyntaxNode | null { return this.nextChild(this._tree.children.length - 1, -1, 0, Side.DontCare) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base method signature",
    find: "  childAfter(pos: number) { return this.nextChild(0, 1, pos, Side.After) }",
    replace: "  childAfter(pos: number): SyntaxNode | null { return this.nextChild(0, 1, pos, Side.After) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base method signature",
    find: "  childBefore(pos: number) { return this.nextChild(this._tree.children.length - 1, -1, pos, Side.Before) }",
    replace: "  childBefore(pos: number): SyntaxNode | null { return this.nextChild(this._tree.children.length - 1, -1, pos, Side.Before) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: enter override needs exact base return type (union narrowing rejected)",
    find: "  enter(pos: number, side: -1 | 0 | 1, mode: IterMode = 0 as IterMode) {\n    let mounted",
    replace: "  enter(pos: number, side: -1 | 0 | 1, mode: IterMode = 0 as IterMode): SyntaxNode | null {\n    let mounted",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base getter type (inferred union rejected)",
    find: "  get firstChild() { return this.child(1, 0, Side.DontCare) }",
    replace: "  get firstChild(): SyntaxNode | null { return this.child(1, 0, Side.DontCare) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base getter type (inferred union rejected)",
    find: "  get lastChild() { return this.child(-1, 0, Side.DontCare) }",
    replace: "  get lastChild(): SyntaxNode | null { return this.child(-1, 0, Side.DontCare) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base method signature",
    find: "  childAfter(pos: number) { return this.child(1, pos, Side.After) }",
    replace: "  childAfter(pos: number): SyntaxNode | null { return this.child(1, pos, Side.After) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: override needs exact base method signature",
    find: "  childBefore(pos: number) { return this.child(-1, pos, Side.Before) }",
    replace: "  childBefore(pos: number): SyntaxNode | null { return this.child(-1, pos, Side.Before) }",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC1090: enter override needs exact base return type (union narrowing rejected)",
    find: "  enter(pos: number, side: -1 | 0 | 1, mode: IterMode = 0 as IterMode) {\n    if (mode & IterMode.ExcludeBuffers) return null",
    replace: "  enter(pos: number, side: -1 | 0 | 1, mode: IterMode = 0 as IterMode): SyntaxNode | null {\n    if (mode & IterMode.ExcludeBuffers) return null",
  },
  {
    pkg: "@lezer/common",
    file: "dist/tree.ts",
    why: "SC0001: yield expects the concrete node union; enter now returns the base interface",
    find: "    if (!this.buffer)\n      return this.yield(this._tree.enter(pos, side, mode))",
    replace: "    if (!this.buffer)\n      return this.yield(this._tree.enter(pos, side, mode) as TreeNode | BufferNode | null)",
  },
  // --- @lezer/common parse.ts: cross-package override compatibility -------
  // ScriptC cannot match an override whose parameter type is an inline
  // object literal against a base declared in another package; introduce a
  // named type and make Parser.createParse concrete (subclass LRParser
  // always overrides it).
  // --- @lezer/lr: ContextTracker instance members + parse.ts rewrites -----
  {
    pkg: "@lezer/lr",
    file: "dist/index.d.ts",
    why: "SC1090: d.ts only declared the constructor spec; add the instance members",
    find: "        strict?: boolean;\n    });\n}",
    replace: "        strict?: boolean;\n    });\n    start: T;\n    shift(context: T, term: number, stack: Stack, input: InputStream): T;\n    reduce(context: T, term: number, stack: Stack, input: InputStream): T;\n    reuse(context: T, node: Tree, stack: Stack, input: InputStream): T;\n    hash(context: T): number;\n    strict: boolean;\n}",
  },
  {
    pkg: "@lezer/lr",
    file: "dist/stack.ts",
    why: "SC1090: ContextTracker<any> instantiations have no resolvable members",
    find: "  constructor(readonly tracker: ContextTracker<any>, readonly context: any) {",
    replace: "  constructor(readonly tracker: ContextTracker<unknown>, readonly context: any) {",
  },
  {
    pkg: "@lezer/lr",
    file: "dist/parse.ts",
    why: "SC2003: boolean|number|Tree union has no layout mapping; assign Tree | null explicitly",
    find: "      let reused =\n        (stack.reducePos < start && stack.buffer.length && stack.buffer[stack.buffer.length - 2] <= stack.reducePos &&\n         this.fragments.lastRepeatPos == stack.reducePos &&\n         this.tryReuse(stack, stack.reducePos, this.fragments.lastRepeat!, true)) ||\n        this.tryReuse(stack, start, this.fragments.nodeAt(start), false)",
    replace: "      let reused: Tree | null = stack.reducePos < start && stack.buffer.length &&\n        stack.buffer[stack.buffer.length - 2] <= stack.reducePos &&\n        this.fragments.lastRepeatPos == stack.reducePos\n        ? this.tryReuse(stack, stack.reducePos, this.fragments.lastRepeat!, true)\n        : null\n      if (!reused) reused = this.tryReuse(stack, start, this.fragments.nodeAt(start), false)",
  },
  {
    pkg: "@lezer/lr",
    file: "dist/parse.ts",
    why: "SC2003: ternary union conversion in getName; use explicit branches",
    find: "  getName(term: number): string {\n    return this.termNames ? this.termNames[term] : String(term <= this.maxNode && this.nodeSet.types[term].name || term)\n  }",
    replace: "  getName(term: number): string {\n    if (this.termNames) return this.termNames[term]\n    if (term <= this.maxNode) {\n      let name = this.nodeSet.types[term].name\n      if (name) return name\n    }\n    return String(term)\n  }",
  },
];

/** Apply every patch to a node_modules view; throws on drift. */
export function applyPatches(nm) {
  let applied = 0;
  for (const p of PATCHES) {
    const file = path.join(nm, p.pkg, p.file);
    if (!fs.existsSync(file)) throw new Error(`missing package file: ${file}`);
    const src = fs.readFileSync(file, "utf8");
    const count = src.split(p.find).length - 1;
    if (count !== 1) {
      throw new Error(`${p.pkg}/${p.file}: expected 1 match for [${p.why}], found ${count}`);
    }
    // Function form avoids `$&` / `$1` replacement-pattern expansion in `replace`.
    fs.writeFileSync(file, src.replace(p.find, () => p.replace));
    applied++;
  }
  return applied;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const nm = process.argv[2];
  if (!nm) {
    console.error("usage: node patch-npm.mjs <node-modules-dir>");
    process.exit(2);
  }
  console.log(`applied ${applyPatches(nm)} npm patches`);
}
