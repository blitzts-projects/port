# CodeMirror 全家桶 → ScriptC 原生 TS 移植计划

目标：把 OpenIDEA 依赖的全部 CodeMirror 系包移植成 `@blitzts/cm-*` /
`@blitzts/lezer-*` 严格 TS 包，ScriptC 直接编译，不再依赖上游 JS。
方法论与工具见 `skill/SKILL.md`（源码形态判定 + 五步流程 + SC 翻译规则）。

**源码查找顺序（scope-first）**：先查 `@blitzts/*` scope 下已有的移植包
（`--scope` / `BLITZTS_SCOPE_DIR` / `node_modules/@blitzts` / 同级 `*/dist/npm`），
命中则直接复用；未命中再查上游精确版本 tag，最后才用发布 JS 同构。
`@blitzts/dom` 提供 DOM 全局与类型垫片，叶子包补类型时优先复用。

**源码形态实测（决定移植起点）**：
- `@codemirror/*` 核心包与 `@lezer/*` 全系：**上游源码就是原生 TS**
  （`src/*.ts`，`cm-buildhelper src/index.ts` 或 `tsconfig.json` 构建），
  上游 git `https://code.haverbeke.berlin/codemirror/<pkg>.git` 可达。
  → 直接取 `src/*.ts`，**不需要 JSDoc→TS 或 Flow→TS 类型提升**，只做
  依赖重定向 + SC 约束收敛 + 静态化。
- 4 个叶子小包（`style-mod`、`crelt`、`w3c-keyname`、`@marijn/find-cluster-break`）：
  **JS + JSDoc / 独立 `.d.ts`** → 实测 ScriptC 原生编译（无需转 TS）；
  仅 `style-mod` 需打 `StyleSet` 等价补丁消除 2 条 `SC1090`。
- npm 包里的 `dist/index.js` 只是编译产物，不从它反推。
- **替换机制**：用 ScriptC 原生 source-package 约定（`"scriptc": { "source": true }`
  + `exports` 指向 `.ts`），`@blitzts/port` 检出上游精确版本 tag 后按原打包方式
  同构输出 TS（保留 `dist/` 目录结构与原 `.d.ts`，只把 `.js` 换成同名 `.ts`），
  应用源码和 import 完全不用改写。

## 1. 移植对象与规模（实测行数 = JS 实现行 + 类型声明行）

| 层 | 包 | JS 行 | d.ts 行 | OpenIDEA 引用次数 | 依赖 |
|---|---|---|---|---|---|
| L0 | @marijn/find-cluster-break | 87 | — | 间接 | — |
| L0 | w3c-keyname | ~40 | — | 间接 | — |
| L0 | crelt | ~40 | — | 间接 | — |
| L0 | style-mod | 177 | — | 间接 | — |
| L1 | @lezer/common | 2258 | 1174 | 258 | — |
| L1 | @lezer/highlight | 927 | 624 | 49 | common |
| L1 | @lezer/lr | 1928 | 348 | 22 | common |
| L2 | @codemirror/state | 3987 | 1726 | 628 | find-cluster-break |
| L3 | @codemirror/view | 12263 | 2440 | 538 | state, style-mod, w3c-keyname |
| L4 | @codemirror/language | 2519 | 1059 | 325 | state, view, lezer×3, style-mod, crelt |
| L4 | @codemirror/commands | 1826 | 658 | 63 | state, view, language, keymap |
| L4 | @codemirror/search | 1238 | 396 | 7 | state, view, crelt |
| L4 | @codemirror/autocomplete | 2137 | 649 | 64 | state, view, language |
| L4 | @codemirror/lint | 956 | 195 | 9 | state, view, crelt |
| L4 | @codemirror/merge | 1773 | 434 | 21 | state, view, language, search |
| L4 | @codemirror/legacy-modes | — | — | 20 | — |
| L5 | lang-html/javascript/markdown/java/sql | ~各1-3k | — | 24/9/8/7/6 | language + @lezer 语法包 |

核心链合计约 **30k 行实现 + 9k 行类型**。L0+L1+L2 = 8.4k 行；view 一包占 40%。

## 2. 批次与里程碑（每批 = 移植五步 + verify.sh 0 error + push）

- **M1（L0 叶子 + L1 lezer 三件套）**：~5.9k 行。叶子 4 包做 JSDoc→TS 提升；
  `@lezer/common` 等直接取上游 `src/*.ts`。验收：4+3 包 coverage 0 error。
- **M2（@codemirror/state）**：5.7k 行，状态机核心。取上游 `src/*.ts`，
  按 SC 规则收敛已知的 2 处（SC1090/SC2020 等价形态），依赖重定向到 `@blitzts/*`。
- **M3（@codemirror/view）**：14.7k 行，最大单包。取上游 `src/*.ts`，
  上游本已按模块拆分（`src/overlay.ts`、`src/inputview.ts` 等），逐个收敛 SC 写法，
  单文件 >2000 行再拆。依赖 M2。
- **M4（language + commands + search）**：5.6k 行。language 触发过编译器
  soundness panic——移植成 TS 后该路径重测，若仍触发则报上游 scriptc。
- **M5（autocomplete / lint / merge / legacy-modes）**：5.1k 行。
- **M6（lang-* 语法包 + @lezer 语法）**：语法包多为生成 parser + 数据表，
  优先尝试 `@lezer/generator` 产出 TS 而非手写。
- **M7（OpenIDEA 切换）**：`vite.native.config.mts` alias `@codemirror/*` →
  `@blitzts/cm-*`，重新生成 native 输出，全图分片 coverage 0 error。

## 3. 工具与产物

- 工具包：`@blitzts/port`（本仓库）— staticize / stub / patch / materialize / scan。
- 产物仓库：`packages/cm-state` 等随本仓库演进（单仓库 monorepo，pnpm workspace）。
- 每包 `verify.sh`：`blitzts-port scan` 分片 0 error + 行为用例 + `pnpm test`。
- 上游基线：每包记录 `code.haverbeke.berlin/codemirror/<pkg>.git` 对应版本 commit。
- 上游 PATCHES 表（16 条）作为 M1-M3 的 SC 约束对照，在 TS 源码中定位等价形态。

## 4. 风险与对策

| 风险 | 对策 |
|---|---|
| view 14.7k 行工作量最大 | 按 M3 拆文件清单逐文件推进，单文件 <2000 行 |
| 编译器 soundness panic（language） | M4 重测；仍触发则给 scriptc 提最小复现报告 |
| 语法包生成 parser 的表驱动写法 | M6 先探针 `@lezer/generator --type-script` 产物能否直接过编译 |
| 长任务中断 | 一律走 scan 分片（<35s/片，断点续跑）；git 改动即写即推 |
| 行为等价性 | 每包带上游行为快照用例（selection/undo/measure 抽样） |

## 5. 会话纪律

动工前 pull --rebase；每完成一个文件/一批测试立即 commit+push；
诊断只跑 scan 分片；新补丁必须过 `pnpm test` 漂移断言。

## 6. 实测修订（2027-01-01）：不做全量 JS→TS 移植

ScriptC 0.6.1 **原生编译 `JS + .d.ts`**：`crelt`、`w3c-keyname`、
`@marijn/find-cluster-break`、`style-mod@4.1.4` 全部 `0 error`。
此前 79 个 `SC0001` 是把 `.js` 强行改名 `.ts` 后由 TS 严格模式产生的假问题。
因此 `analyze-deps` 默认跳过 `dts-js`，只移植 `js-only` / `flow-js`；
CodeMirror 链 47 个包在形态层面**无一需要 JS→TS 移植**。

### CodeMirror 链全图基线（51 包 + 3 叶子，~85s，99% static）

先修 `@lezer/common/dist/tree.ts` 的 `import type {Parser}` 循环导入补丁
（否则 preflight `SC1016` 直接挡住全图），并把 `@blitzts/dom` 与 `crelt`
纳入视图消除假阳性；再对 `language-data` 的 `import('...').then(m => ...)`
做命名空间内联静态化（codemod 新增能力，`analyze-deps --apply` 自动对
ESM `.js`/`.mjs` 执行，跳过 `.cjs`）：

- 静态化前：`percentStatic 98`，215 条诊断、`SC2013` 110、`language-data` 136；
- 静态化后：`percentStatic 99`，93 条诊断、`SC2013` 0、`language-data` **0**。

剩余 93 条按包分布：

| 包 | 数量 | 根因 |
|---|---|---|
| `@lezer/common` | 36 | 抽象泛型方法、class 循环/继承、SC6001 数组转换拷贝、SC1031 解构 |
| `@lezer/lr` | 14 | 方法覆盖签名、union conversion、SC6104 `void \| T` / `ParserSpec` |
| `@codemirror/commands` | 12 | 全局 `Intl.*` 作为函数值（类型世界噪声，非包逻辑） |
| `@codemirror/language` | 8 | `NodeProp<any>`、`navigator.scheduling` 无 lowering |
| `@codemirror/merge` | 7 | 嵌套解构、PrecExtension/FacetProvider 类身份 |
| `@codemirror/legacy-modes` | 4 | 静态化后新纳入图的子路径模式 |
| `@codemirror/search` | 4 | `RegExpCursor` 构造函数返回非实例、`RegExp\|undefined.exec` |
| 其余 8 包 | 各 1 | `NodeProp<any>` / `ContextTracker<any>` / `NodeWeakMap<any>` 等 `any` 泛型 |

`analyze-deps --deep --max 200` 实测：200 个包中仅 12 个真正需要移植
（`js-only`/`flow-js`），包括 `react`/`react-dom`（命中 `@blitzts` scope）、
`aria-query`、`@babel/runtime`、`scheduler`、`d3`、`cytoscape-fcose` 等；
CodeMirror 链 47 个包均为 `dts-js` 或已 `source-ts`。

## 7. 等价补丁同步进 pnpm patch（2027-01-01）

`sync-patches` 把 `src/patch-npm.mjs` 的 `PATCHES` 表同步为项目本地
`patches/*.patch`（`pnpm-workspace.yaml:patchedDependencies`）：从精确版本
npm tarball 出发，先应用已有功能补丁，再按序应用 `PATCHES`（每条唯一匹配断言），
重新生成完整 unified diff。这样 `pnpm install` 后 SC 等价补丁自动生效，
不会被重装冲掉，也不会与原有的 9 个功能补丁冲突。

- `PATCHES`：16 → **42 条**；OpenIDEA 的 pnpm patch：9 → **18 个**。
- 同类隔离副本全图 coverage（53 入口，`percentStatic 99`）：**81 → 58 条**。
  新增补丁覆盖 `@codemirror/merge`（嵌套解构、类身份）、`@codemirror/search`
  （构造函数早返回 + `RegExp|undefined.exec`）、`@codemirror/legacy-modes`
  （`(RegExp|string)[]` 数组）、`NodeProp/NodeWeakMap/ContextTracker<any>`
  （`.d.ts` 默认泛型 + JSDoc `unknown` 标注）。
- 过程中修掉两个真实工具 bug：`String.replace` 的 `$&` 替换模式展开
  （改为函数形式替换）、`sync-patches` 对链式补丁/删除型补丁的幂等判定，
  以及传递依赖（仅存在于 `.pnpm`）的版本解析。
- 仅作用于原始 npm tarball 中存在的 `.js`/`.d.ts`；
  `@lezer/common/dist/tree.ts` 等同构 TS 输出补丁仍由 `analyze-deps --apply` 应用。

剩余 58 条按包分布：

| 包 | 数量 | 根因 |
|---|---|---|
| `@lezer/common` | 35（`tree.ts` 32 + `mix.ts` 3） | `BaseNode` 抽象泛型方法与 getter/方法覆盖签名，需结构层改写 |
| `@codemirror/commands` | 12 | 全局 `Intl.*` 作为函数值（启动时类型世界噪声，`scope=deferred`） |
| `@lezer/lr` | 8（`parse.ts` 4 + `stack.ts` 4） | `prop.deserialize`/`tracker.*` 方法调用、union conversion、覆盖签名 |
| `@codemirror/language` | 1 | `navigator.scheduling` 无 lowering |
| `@lezer/python` / `@lezer/sass` | 各 1 | `ContextTracker<any>`（待进一步定位） |

### 第二轮：结构层改写与 lr 修复（58 → 17 条）

- `PATCHES`：42 → **73 条**。`@lezer/common/dist/tree.ts` 的 `BaseNode`
  结构改写全部落地：abstract 字段 → abstract getter → 具体默认实现
  （子类必然覆盖，行为等价）；子类覆盖成员补显式返回类型标注
  （ScriptC 只接受"恰好等于基类声明"或"收窄到单个子类"，`TreeNode | BufferNode`
  联合收窄被拒）；`cursor()` 的 `this as any` 改为显式双段 cast。
  结果：`@lezer/common` **35 → 0 条**、`percentStatic 100`。
- `@lezer/lr` 8 → 2 条：`ContextTracker` 的 `.d.ts` 此前只声明了构造参数
  spec，实例成员（`start/shift/reduce/reuse/hash/strict`）完全缺失导致
  `tracker.*` 方法调用不可解析——按上游 TS 源码补齐 6 个实例成员声明；
  `StackContext` 的 `ContextTracker<any> → <unknown>`；
  `tryReuse` 的 `boolean|number|Tree` 联合改为显式 `Tree | null` 赋值；
  `getName` 三元改 if 分支。
- **重要实测发现（ScriptC 编译器缺陷）**：任何"让更多代码进入编译"的修复
  （如 `LRParser.createParse` 覆盖签名修复、`NodeProp<any> → <unknown>`
  局部标注、`yield` 参数放宽、python/sass 的 `ContextTracker` JSDoc 标注、
  commands 的 `Intl.Segmenter` 直呼改写）都会触发 ScriptC 内部断言崩溃
  `a narrowed value does not have the type its narrowing proved`
  （exit 134，`coverage` 与 `build` 均复现）。这些修复已从 `PATCHES` 撤下，
  作为 `scope=deferred` 的上游编译器问题记录。
- 另两个 harness 教训：单包入口 `coverage` 的崩溃不可作为判据（全图入口
  同配置不崩）；对含删除型补丁（`replace === ""`）的文件做逆序还原会在
  文件头插入内容，验证视图必须从原始副本重建。

最终稳态（隔离副本全图，53 入口，`percentStatic 99`）：**17 条**：

| 包 | 数量 | 根因 |
|---|---|---|
| `@codemirror/commands` | 12 | `Intl.*` 命名空间函数值（ScriptC 运行时库限制；改写会触发崩溃） |
| `@lezer/lr` | 2 | `prop.deserialize` 方法调用（`NodeProp<any>` 毒化）、`createParse` 覆盖签名 |
| `@codemirror/language` | 1 | `navigator.scheduling` 无 lowering |
| `@lezer/python` / `@lezer/sass` | 各 1 | `ContextTracker<any>` 值不可编译（标注修复会触发崩溃） |
