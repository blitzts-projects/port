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
- 上游 PATCHES 表（17 条）作为 M1-M3 的 SC 约束对照，在 TS 源码中定位等价形态。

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
