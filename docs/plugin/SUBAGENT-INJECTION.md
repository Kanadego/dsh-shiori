# dsh-shiori 子代理注入口径（L0/L1/L2 门控）

本文钉住子代理会话的注入边界：**判什么、在哪判、不判什么、怎么从外部验证**。实现来自批次「取消对子代理的 L0/L1/L2 注入」（task-e9ea5f11a15d1c57-s1），外部行为回归与本文配套（task-…-s2）。改判据前先读完本文与 `test/plugin/subagent-gate-regression.test.mjs`。

## 1. 判定字段与来源

唯一口径是 `src/plugin/scope.mjs` 的 `isSubagentAgent(agent)`，controller 四处门控全部共用它，**不允许各注入点自写判定**（防止口径漂移）。

判据只读 `agent.session.header`（dsh-session 的 SessionHeader）两个字段：

| 字段 | 判为子代理的条件 | 宿主侧来源 |
|---|---|---|
| `origin` | `=== "subagent"` | dsh-subagent `lib/index.js:347-357` 的 `childSessionMeta` 写入 |
| `delegationDepth` | `Number.isInteger(d) && d > 0`（字符串/浮点/0 一律不算） | 同上，委托链深度 |

- `header` 缺失、null、数组、形状异常 → **false**：保守放行、照常注入（fail-open）。顶层普通会话与旧形状 header 不受影响；形状异常绝不反过来当子代理处理。
- 字段均为 optional；若宿主改写这两个字段的形状，先核对上面两处宿主证据，再动 `isSubagentAgent`。

**宿主深度口径的另一条路（我们不读它）**：宿主侧实际取深度用的是双路合并——dsh-subagent `lib/index.js:112-116` 的 `delegationDepthOf = Math.max(agent.session.header.delegationDepth ?? 0, agent.options.subagentDepth ?? 0)`，比插件判据多一条 `agent.options.subagentDepth`。插件**只读 `header.origin` / `header.delegationDepth`**，依据有二：

1. 同文件 `lib/index.js:347-357` 的 `childSessionMeta` 在子代理创建路径上**恒写** `origin:'subagent'` 与 `delegationDepth` 到 session header——header 两字段对「经宿主创建的子代理」是完整判据；
2. 判定 fail-open：读不到按非子代理放行，不会误伤顶层与普通 fork（多读一路 options 只会增加误判面，不减少漏判）。

**已知限制**：判定只读 header。若宿主将来改由 `agent.options.subagentDepth` 单独承载深度（不再写 `header.delegationDepth`），本判定会把这类会话当作非子代理放行（fail-open 方向，不会误伤、只会漏拦）——届时需回到上面两处宿主证据同步核对 `isSubagentAgent`。

## 2. 为什么不用 parentSession

`header.parentSession` **不参与判定**，这是刻意口径，不是遗漏：

- dsh-session 的 SessionHeader 类型注释明确：`parentSession` 的存在本身不构成「该会话是子代理」的分类（"Presence alone does not classify a Session as a subagent"）。
- **普通 fork 的历史会话同样携带 `parentSession`**（parent 有值、无 origin/delegationDepth）。拿它判定会把普通 fork 一并误伤，丢失 fork 会话的 L0/L1/L2 注入。
- 该口径由外部行为回归的 d) 用例永久钉住：`test/plugin/subagent-gate-regression.test.mjs` 第 4 个用例构造 `header.parentSession` 有值、无 origin 的 agent，断言注入照常。谁把判定改成看 parentSession 存在性，谁就让回归变红。

## 3. 四处注入点（文件:函数）

全部在 `src/plugin/controller.mjs`（行号为当前基线 958d2ce，后续漂移以函数名为准）：

| # | 位置 | 门控行为 | 行号 |
|---|---|---|---|
| 1 | `assembleWaterfall`（system-prompt/assemble waterfall） | 入口处（`await next()` 之后、任何业务读取之前）子代理直接 `return result`：不 pinScope、不读 service、不写 sectionCache、不计 assemblies、连 complete-shadow 探测都不参与 | `:1386` |
| 2 | `preStepHandler`（agent/pre-step） | auto 冷却调度**照常执行**之后（既有调度行为不变）、L2 扫描/召回之前子代理直接 `return next()`：不扫人类输入、不召回、不 `createUserMessage`、不落 l2 账本 | `:1757` |
| 3 | L0 同步 section provider（`registerSystemSection` 注册的 `shiori:persona` text provider） | 子代理恒返回空串，先于 `sessionEvidenceFromAgent`/`pinScope`/`sectionCache`——不得固定 scope、不得读到其他会话缓存在同一 scope 下的占位文本 | `:2566` |
| 4 | L1 同步 section provider（`shiori:core` text provider） | 同 #3 口径 | `:2585` |

为什么 provider 也要门控（waterfall 已拦）：scope 按人设解析（`personaForSession`：sessionPersonas 精确 → workspace 前缀 → defaultPersona），**未知 sessionId 全部落进 default 人设的同一个 scope**，`sectionCache` 按 scopeId 共享。顶层一轮刷新后缓存非空；子代理 provider 若不拦，会读到其他会话缓存在同一 scope 下的文本，两段不再为空。

## 4. 诊断计数

- 计数名：`subagentGateSkips`（`ctrl.diag`，controller.mjs `:390` 处定义）。
- 可见面：`controller.diagnostics().counters.subagentGateSkips` 与面板 `getStatus().diagnostics.subagentGateSkips`（`:2332` 起同批注入 status.diagnostics）。
- 口径：**waterfall / pre-step 两处各计一次**（它们是「一轮」的权威入口）；同步 provider 不计数（宿主一次装配可能调 provider 多次，计入会抖动）；跳过的装配不计入 `assemblies`、跳过的轮不计 `preStepDeliveries`——诊断只如实反映「真正注入」的次数。

## 5. 工具不受影响的边界

门控**只收窄每轮提示词注入与闪回投递**，以下全部不变：

- 19 个工具（9 兼容 + topic_create + group_manage + 8 Spark）照常注册，子代理会话里模型仍可调用全部 shiori 工具读写记忆（工具执行路径不判子代理）；
- auto 冷却/恢复调度（`scheduleAutoEvaluationSafely`）在 pre-step 门控**之前**照常执行——L2 关闭 + auto 开启的人类轮入口行为不变；
- 压缩探针、session 事件订阅、L2 accepted receipt、面板 management/RPC、typert 注册均不受影响；
- shadow / inert / degraded / complete-shadowed 等挂载形态的既有行为不变（门控叠加在这些形态之上，不改变其判定）。

## 6. 外部行为回归（怎么验证）

~~~bash
node --test test/plugin/subagent-gate-regression.test.mjs   # 本口径回归，5 用例（a–e：装配/预检/顶层对照/fork/账本顺序）
npm test                                                     # 全量（含上面这条）
~~~

回归判据全部来自**装配产物**（宿主拿到的 `assembly.sections` 两段文本、`createUserMessage` 调用次数），不 import `isSubagentAgent`：

- **a)** 子代理装配（origin='subagent' 或 delegationDepth>0）→ 两段为空、waterfall 前后 sections 名单不变（不许自造新段）；先预热顶层缓存再装配子代理，provider/waterfall 任一门控缺失即红；
- **b)** 子代理 pre-step：messages 里存在新鲜人类输入形状（role=user + source.kind=user + 字符串 id，且有触发词命中）也 0 次投递；
- **c)** 顶层对照：同样消息形状下两段非空、`createUserMessage` 恰 1 次、独立消息正常追加（证明门控不误伤、环境真的具备投递能力）；
- **d)** 普通 fork（parentSession 有值、无 origin）→ 照常注入（见 §2）；
- **e)** 门控不晚于 L2 账本写入：子代理 pre-step 跑完后，`<stateRoot>/l2/` 账本文件集合与内容与轮前完全同形（已扫描标记不新增、无该 session 的新 pending、hits/accepted/committed/seen/sessionEpochs 全不增）。用例借「重启 + 崩溃窗口 pending + B6 会话日志回查」场景构造出「子代理轮内 recoverL2 会落账」的可分辨态：把 pre-step 门控后移到 recoverL2 之后、listActive 之前（变异 D2）即变红；全新环境下 D2 位点本无写盘（账本读路径纯内存），该场景是使 D2 可从外部判定的最小构造。

变异验证：把任一门控改坏（provider 两行、waterfall 早退、pre-step 早退、pre-step 早退后移）后跑本回归必红，恢复后复绿。
