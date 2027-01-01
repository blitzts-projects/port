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

## 一、先判源码形态，再选起点（关键！不要从 `dist/index.js` 反推）

npm 包只带编译产物，源码形态必须查上游仓库的 `package.json` `prepare` 脚本：

| 形态 | 代表包 | 起点 | 处理 |
|---|---|---|---|
| **原生 TS** | `@codemirror/*`（`cm-buildhelper src/index.ts`）、`@lezer/*`（`src/*.ts`） | 上游 git 的 `src/*.ts` | 已有完整类型；只做依赖重定向 + SC 约束收敛 + 静态化 |
| **JS + JSDoc** | `style-mod`、`crelt`、`w3c-keyname`、`@marijn/find-cluster-break` | 上游 `.js` + `.d.ts` | JSDoc `@param/@returns/@typedef/@type` 提升为显式 TS 标注，产出 `.ts` |
| **Flow** | React / React-DOM 官方源码 | 上游 `.js` + Flow 注解 | Flow→TS 严格化，零 `any`/`__DEV__`/动态槽 |

实测：`@codemirror/state`、`@codemirror/view`、`@codemirror/language`、
`@lezer/common` 全部是原生 TS（`src/*.ts` + `tsconfig.json`），上游
`https://code.haverbeke.berlin/codemirror/<pkg>.git` 可直接拉取。
npm 包里的 `dist/index.js` 只是 TS 编译产物，从它反推会白白丢掉全部类型信息。

## 二、移植流程（五步，每包相同）

1. **取源码**：按上表拉上游 `src/*.ts`（或 JS+JSDoc），记录上游 commit 作为基线。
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
```

新补丁加进 `src/patch-npm.mjs` 的 `PATCHES` 表后必须跑 `pnpm test`（17+ 补丁全量断言）。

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

- 移植产物放独立仓库（如 `blitzts-projects/port` 的 `packages/`），
  包名 `@blitzts/cm-*` / `@blitzts/lezer-*`，入口导出面与上游 `.d.ts` 一致，
  便于应用侧用 Vite alias 无痛切换。
- 每包自带 `verify.sh`：分片 coverage（0 error）+ 行为测试。
- 已知等价改写对照表 = `src/patch-npm.mjs` PATCHES 表（移植时作为翻译参考）。
