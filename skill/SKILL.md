---
name: scriptc-port
description: >
  把上游 npm 包（React Flow、CodeMirror/@lezer 原生 TS、叶子库 JS+JSDoc
  等任何形态）移植成 ScriptC 可直接编译的严格 TS（@blitzts/* 原生包）。
  包含源码形态判定、ScriptC 语言约束翻译规则、五步移植流程、@blitzts/port
  工具用法、编译/工程踩坑清单。触发词：移植、port、scriptc 编译报错、
  SC 开头诊断码、coverage 卡死、npm 包编译慢。
---

# scriptc-port：上游包 → ScriptC 原生 TS 移植手册

本 skill 是 `@blitzts/port` 包（https://github.com/blitzts-projects/port，
本地 `/workspace/blitzts-port`）的随包手册。工具与经验同步演进，改规则必须先过回归测试。

## 一、先查我们的 scope 包，再判源码形态（关键！不要从 `dist/index.js` 反推）

**第零步（最高优先级）：先查 `@blitzts/*` scope 下有没有已经移植好的 TS 包**。
命中就直接用 scope 包的 TS 源码，绝不重复拉上游或再手工移植：

命名规则（后续所有移植统一采用「私有包 + 子目录」形式）：
`@blitzts/<私有包名>/<子目录>`，私有包下的每个子目录对应一个上游包，
通过 `exports` 子路径暴露。例如 CodeMirror / Lezer / Vim 全放在
`@blitzts/codemirror` 这一个私有包里：

| 上游包 | 我们的 scope 模块 |
|---|---|
| `react` / `react-dom` | `@blitzts/react` / `@blitzts/react-dom` |
| `@codemirror/state` | `@blitzts/codemirror/codemirror-state` |
| `@lezer/common` | `@blitzts/lezer/common` |
| `@replit/codemirror-vim` | `@blitzts/codemirror/codemirror-vim` |
| DOM 全局与类型垫片 | `@blitzts/dom`（`globals.ts` / `dom.ts`） |

`analyze-deps` 与 `upstream materialize` 均内置 scope-first 解析：
对引用的包先查 `@blitzts/<私有包>/<子目录>` 源码，未命中才尝试上游 git 源码；
查找顺序为 `--scope <dir>` → `BLITZTS_SCOPE_DIR` → `<root>/node_modules/@blitzts/*` →
同级 `blitzts-lezer/dist`、`blitzts-codemirror/dist`、`blitzts-codemirror/packages`、
`blitz-scriptc/dist/npm`、`blitzts-react/dist/npm`；
命中时 `strategy=scope` / `buildKind=scope-ts`，跳过上游 git 克隆。
移植产物落到 `@blitzts/*` scope 后，后续 `analyze-deps` 自动复用，形成闭环。

**第一步（scope 未命中）：先判发布物形态**——**`.js` + `.d.ts` 是 ScriptC 原生支持形态，不要转成 `.ts`**。
实测 `crelt@1.0.7`、`w3c-keyname@2.2.8`、`@marijn/find-cluster-break@1.0.4`、
`style-mod@4.1.4`（打 `StyleSet` 等价补丁后）原始 JS+d.ts 均 `percentStatic 100`、0 error。
把 `.js` 强行改名 `.ts` 反而触发 TS 严格模式的隐式 any（`SC0001`，79 个）。
只有**无 `.d.ts` 的 JS**、**Flow JS**、或**编译期有 SC 阻塞且上游有原生 TS** 的包才需要同构移植；
后者的 SC 阻塞优先用 `PATCHES` 等价补丁解决。

**第二步（需要移植时）：查上游源码形态**——源码形态必须查上游仓库的 `package.json` `prepare` 脚本：

| 形态 | 代表包 | 起点 | 处理 |
|---|---|---|---|
| **原生 TS** | `@codemirror/*`（`cm-buildhelper src/index.ts`）、`@lezer/*`（`src/*.ts`） | 上游 git 的 `src/*.ts` | 已有完整类型；只做依赖重定向 + SC 约束收敛 + 静态化 |
| **JS + JSDoc（`.js` + `.d.ts`）** | `style-mod`、`crelt`、`w3c-keyname`、`@marijn/find-cluster-break` | 保留发布 JS + `.d.ts` | **无需转 TS**；有 SC 阻塞时打 `PATCHES` 等价补丁（如 `style-mod` 的 `StyleSet`） |
| **Flow** | React / React-DOM 官方源码 | 上游 `.js` + Flow 注解 | Flow→TS 严格化，零 `any`/`__DEV__`/动态槽 |

实测：`@codemirror/state`、`@codemirror/view`、`@codemirror/language`、
`@lezer/common` 全部是原生 TS（`src/*.ts` + `tsconfig.json`），上游
`https://code.haverbeke.berlin/codemirror/<pkg>.git` 可直接拉取。
npm 包里的 `dist/index.js` 只是 TS 编译产物，从它反推会白白丢掉全部类型信息。

### ScriptC 原生 source-package 机制（关键，不要用 vendor/import 重写）

ScriptC 源码 `packages/compiler/src/project-config.ts` 与
`frontend/resolve.ts`（`isSourcePackageDir` / `isSourcePackagePath`）、
官方测试 `tests/harness/source-package.test.ts` 明确支持：

```json
{
  "name": "@codemirror/state",
  "version": "6.7.6",
  "type": "module",
  "exports": { ".": "./dist/index.ts" },
  "scriptc": { "source": true }
}
```

`"scriptc": { "source": true }` 标记该包的文件是程序源码（即使装在
`node_modules` 里）；`exports` 指向 `.ts` 实现。ScriptC 直接把包内 TS
作为程序源码静态编译，**不需要 vendor 到外部目录，也不需要重写应用 import**。
实测最小探针：`dist/index.js` 写 `"JS"`、`dist/index.ts` 写 `"TS"`，
按此布局 `scriptc run` 输出 `TS`。

### 打包方式同构输出（保证结构一致）

上游源码找到后，分析其打包方式，把输出目录结构原样保留，仅把 `.js` 换成
同名 `.ts`（原 `.d.ts` 保留不动，`dtsRuntimeSibling` 自动配对）：

| 打包方式 | 识别标记 | 同构输出 |
|---|---|---|
| `tsc` | `tsconfig.json` `outDir`/`rootDir` 或 scripts 含 `tsc` | `rootDir/**/*.ts` → `outDir/**/*.ts` |
| `cm-buildhelper` | `cm-buildhelper src/index.ts` | `src/*.ts` → `dist/*.ts`（`dist/index.ts` 配 `dist/index.d.ts`） |
| `rollup` / `esbuild` / `tsup` | scripts 或配置文件 | 按原 `dist/` 目录锚定，同 stem 输出 `.ts` |
| `single-entry` | 无构建脚本，直接发布 `src/index.ts` | 原路径镜像 `.ts` |
| `js-jsdoc` | 无 `src/*.ts`，有 `index.js`+`index.d.ts` | 按发布物完整目录生成同名 `.ts`（JSDoc 提升） |
| `flow-js` | `@flow` pragma / `flow-bin` | 同构 `.ts` + Flow→TS 清洗 |

输出以整个包根目录为基准镜像（`src/`、`dist/` 全部保留），只把 `.js` 换成同名 `.ts`，
原 `.d.ts` 原样保留；`package.json` 的 `exports`/`main`/`module` 中 `.js` 全部改 `.ts`，
并写 `"scriptc": { "source": true }`。版本必须取 npm 安装版本对应的精确 tag（如 `6.7.6`），绝不拉 HEAD。

## 二、移植流程（五步，每包相同）

1. **取源码**：先查 `@blitzts/*` scope 包；没有再按上表拉上游 `src/*.ts`（或 JS+JSDoc），记录上游 commit 作为基线。DOM 相关类型/全局优先复用 `@blitzts/dom`。
2. **类型与依赖落位**：TS 源码保留显式类型；JSDoc 源码提升为显式 TS 标注；
   上游包间依赖改指向 `@blitzts/*`；零 `any`、零 `__DEV__`、零动态槽。
3. **静态化**：跑 `blitzts-port staticize`，展开 `import.meta.glob`、dynamic import、
   CSS module keys、`?raw`/`?url`、JSON imports；别名改写为相对路径。
4. **SC 约束收敛**：按下方翻译规则改写（先于编译，不要等报错再改）。
5. **分片验收**：`blitzts-port scan` 分片 coverage，每片目标 0 error-severity 诊断；
   再跑行为回归（DOM/history/已有 verify 脚本）。

单文件超过 2000 行必须拆分（view 按 overlay/input-view/content-view 拆）。

## 三、ScriptC 约束翻译规则（实测来源：@codemirror/view+state+style-mod 17 处补丁）

| 诊断 | 触发写法 | 翻译规则 |
|---|---|---|
| SC6104 | `ArrayBuffer` 与多个 typed class 联合 | 联合收敛为 `string \| object` + 运行时分派 |
| SC1031 | 嵌套解构赋值 `({a: x.a} = y)` | 展开为逐字段赋值 |
| SC1031 | 类字段只在构造分支赋值 | 构造函数顶部显式初始化（`this.newSel = null`） |
| SC1090 | `+=` 复合赋值到目标字段 | 改显式 `a = a + b` |
| SC1090 | `Object.hasOwnProperty.call(o,k)` 跨界 | 直接 `Object.hasOwnProperty(o,k)` |
| SC1090 | 构造函数 return 非实例对象（style-mod adopted set） | 把缓存查找上提到调用点，构造函数只构造实例 |
| SC1090 | 字段混用 `boolean` 和 `"refresh"` | 拆独立布尔字段 |
| SC1090 | 未类型化 JS 参数降级 imported binding | JSDoc/TS 显式标注参数类型 |
| SC2020 | `RegExp \| null` 上 `.exec` | 先收窄 `re !== null` |
| SC2020 | `Object.hasOwnProperty(o,k)` 作为值 | `Object.keys(o).indexOf(k) >= 0` |
| SC2001 | 未标注构造参数/方法返回值污染字段类型 | JSDoc `@param/@returns`；数组字段初始化为 `[]` |
| SC2004 | 解构变量在闭包里向后传播被声明阻塞 | 改显式局部变量赋值 |
| TS7053 | 模板字符串动态索引 glob 结果 | 生成 `__blitzLookup(key)` 函数，括号化返回类型 |
| — | JS+JSDoc 源码 | `@param/@returns/@typedef/@type` 提升为显式 TS 标注（核心包无需此步） |
| — | `Intl.PluralRules` 无 lowering | 纯 TS CLDR-lite 替换类（见 dom/plural-rules.ts） |
| — | `FormData`/`customElements` 是内置全局 | 不要 redeclare、不要 `globalThis.X =` 赋值 |
| — | `window.top` | 顶层窗口引用；坐标字段用 `topOffset` |

**导入语义**：值导入会全量编译 JS（@codemirror/state 4.1s/3050 语句）；
`import type` 完全跳过（0 语句）。只要类型就改 `import type`。

## 四、已知编译器 bug（不能靠改写解决，需等上游）

- `@codemirror/language` 编译触发 abort：`a narrowed value does not have the type
  its narrowing proved`（scriptc 0.6.1 soundness 检查，已二分确认与包补丁无关）。
- CSS 动画单帧停在 `from { opacity: 0 }` 属正常（多帧推进正常）。

## 五、工具用法（@blitzts/port）

```bash
# 1. 静态化单文件/目录（.generated.tsx / .native.ts，不覆盖源文件）
blitzts-port staticize --in src/foo.tsx --alias src=/abs/src --define import.meta.env.PROD=true

# 2. 诊断视图：真实 .d.ts + 空 JS 壳（类型保真，编译开销归零）
blitzts-port stub <native-dir> [real-node-modules]

# 3. 真实 JS 视图（要产出可运行程序时用），补丁包独立副本 + 软链修复
blitzts-port materialize <native-dir> [real-node-modules]

# 4. 漂移检测补丁（出现次数断言，上游升级立即报错）
blitzts-port patch <node-modules-dir>

# 5. 分片断点续跑扫描（每片 <35s，JSON 逐片落盘，重跑自动 SKIP 缓存）
blitzts-port scan --native <native-dir> --out /tmp/scan --chunk 65

# 6. 上游源码替换：给包副本打 scriptc.source 标记，检出精确 tag，同构输出 TS
blitzts-port upstream annotate <node-modules-dir>
blitzts-port upstream materialize <native-dir> [real-node-modules]

# 7. 依赖包一次性分析与就地替换（独立命令，不进 build）
blitzts-port analyze-deps <project-root>            # 体检报告（dry-run，写 deps-report.json）
blitzts-port analyze-deps <project-root> --apply    # 备份原包并就地替换 node_modules 里的 JS
blitzts-port analyze-deps <project-root> --all --deep --no-upstream
blitzts-port analyze-deps <project-root> --scope /path/to/scope --apply   # 优先用 @blitzts scope 源码
blitzts-port analyze-deps <project-root> --port-all --apply               # 强制把 JS+.d.ts 也转 TS（通常不需要）

# 8. 把 PATCHES 等价补丁同步进 pnpm patch 文件（可复现、不与 pnpm install 冲突）
blitzts-port sync-patches <project-root>            # 从 npm 原始包重建 patches/*.patch
blitzts-port sync-patches <project-root> --check    # 只校验漂移，不写文件
blitzts-port sync-patches <project-root> --only @codemirror/view
blitzts-port sync-patches <project-root> --reset @codemirror/merge   # 丢弃该包旧 patch 后重建（谨慎）
```

`analyze-deps` 对每个引用包判定形态（`source-ts`/`dts-js`/`js-jsdoc`/`flow-js`/...）
与包体量；**默认跳过 `dts-js`（ScriptC 原生编译 JS + `.d.ts`）**，只移植无声明 JS / Flow JS，
或显式 `--port-all`。`--apply` 时原包**先备份**到
`<project-root>/.node-modules-backup/<时间戳>/`，再：
- 需移植的包：移除 `.js`、同 stem `.ts` 写入、`package.json` 加
  `"scriptc": { "source": true }` 并把 `exports` 指向 `.ts`；
- `dts-js` 包：对 ESM `.js`/`.mjs`（**跳过 `.cjs`**）中的 `import('...').then(m => ...)`
  做命名空间内联静态化（`Promise.resolve(__blitzStaticN.xxx())`），消除 `SC2013`/`SC1090`；
  可用 `--no-staticize` 关闭。

**只需执行一次**，之后每次 build/ScriptC 都直接从静态模块图编译依赖包。
注意 pnpm 的 `node_modules` 与 store 是硬链接：`--apply` 是就地修改，备份必须在写入前完成。

新补丁加进 `src/patch-npm.mjs` 的 `PATCHES` 表后必须跑 `pnpm test`（73 条补丁全量断言，
且测试对已就地打补丁的安装包会先逆序还原再验证，防止版本漂移漏检）。

**补丁写作规则（ScriptC 覆盖检查的实测边界）**：
- 子类覆盖成员的返回类型必须"恰好等于基类声明"或"收窄到**单个**子类"；
  `TreeNode | BufferNode` 这类多子类联合收窄会被 SC1090 拒绝。
- abstract 成员会让覆盖检查失效（"values of abstract method declarations
  are not supported yet"）；等价解法是把 abstract 改成带安全默认实现的具体
  成员（子类必然覆盖，行为不变）。
- 跨包覆盖的参数类型不能是内联对象字面量（如 `readonly {from, to}[]`），
  也不能用 `any[]` 修复——实测会触发编译器内部断言崩溃（见下）。
- **崩溃红线**：`a narrowed value does not have the type its narrowing proved`
  （exit 134）会在"修复让更多代码进入编译"时出现，且对单文件内容极度敏感
  （加一个 `: any` 标注都可能翻转）。判定依据只能来自**全图入口**的 coverage；
  单包入口的崩溃/不崩都不可作为依据。

**pnpm patch 与就地替换的关系**：项目若已有 `patchedDependencies`（如 OpenIDEA 的
9 个功能补丁），不要直接就地改 `node_modules` 再 `pnpm install`——那会冲掉 SC 等价补丁
或造成 `patch_hash` 失配。正确做法是把 `PATCHES` 同步成 pnpm patch 文件：
`sync-patches` 从精确版本 npm tarball 出发，先应用已有 pnpm patch，再按序应用
`PATCHES`（每条唯一匹配断言），重新生成完整 unified diff 并同步 `pnpm-workspace.yaml`。
只作用于原始 npm tarball 中存在的 `.js`/`.cjs`；针对同构 TS 输出（如
`@lezer/common/dist/tree.ts`）的补丁仍由 `analyze-deps --apply` 应用。

## 六、工程踩坑清单（会话与管线）

- **长命令必死**：沙箱会话窗口内跑不完的 `scriptc coverage` 全图必然中断。
  规则：单命令 <30s、逐片落盘、可断点续跑（scan.mjs 已内置）。
- **全量 node_modules 拖爆 preflight**：装完依赖后 ScriptC 会静态编译整个
  依赖树（@codemirror/view 单包 16.8s）。诊断阶段必须用 stub 视图。
- **pnpm 兄弟软链**：从 `.pnpm` 拷包出来后，包内 `node_modules/*` 相对软链
  会解析到错误位置，materialize 已改写为绝对路径。
- **git 卡死**：`GIT_EDITOR=cloudstudio --wait` 让 rebase/commit 等图形编辑器。
  一律 `export GIT_EDITOR=true`。
- **纪律**：动工前 `git pull --rebase`；写完即 commit + push（会话随时中断）；
  变基冲突按远程方向核对后解决；发现问题视为 bug，当场记录或修复。

## 七、包布局约定

- 移植产物放独立仓库，按「私有包 + 子目录」形式发布：
  `@blitzts/<私有包名>/<子目录>`（如 `@blitzts/codemirror/codemirror-state`），
  入口导出面与上游 `.d.ts` 一致，便于应用侧直接按子路径切换。
- 每包自带 `verify.sh`：分片 coverage（0 error）+ 行为测试。
- 已知等价改写对照表 = `src/patch-npm.mjs` PATCHES 表（移植时作为翻译参考）。
