# dsh-shiori — Coding Agent 操作索引

## 0. 先读什么

1. 需要架构、参数、错误码全貌：读 [DESIGN.md](./DESIGN.md)。
2. 需要验证用户可见行为：读 [USAGE-GUIDE.md](./USAGE-GUIDE.md)。
3. 需要发布说明与升级动作：读 [CHANGELOG.md](./CHANGELOG.md)。
4. 本文用于定位源码与约束；**当前代码与测试优先于任何文档**，行号只作导航。

项目是 Cordis 插件，Node >= 24、纯 ESM `.mjs`、无构建步骤。入口 `index.mjs`；生产主流程在 `src/plugin/controller.mjs`。`src/runtime/` 是另一套高层运行时装配器，不是 controller 的现成替代层。当前工作树的 `package.json/files` 发布 `index.mjs`、`icon.png`、`bin`、`src`、`client`、`scripts`、`test`、`cordis.patch.yml`、`README.md`、`CHANGELOG.md`、`LICENSE`；DESIGN、AGENTS、USAGE-GUIDE 与 `docs/` 只留在仓库里，不随包发布。

## 1. 最短任务路由

| 任务 | 第一站 | 接着必须看 |
| --- | --- | --- |
| 新增/修改配置字段 | `src/plugin/config.mjs` 的 `Config` / `TOP_LEVEL_KEYS` / normalize | `index.mjs` live refs 或装配快照、controller 设置校验、client 设置页、对应测试 |
| 新增模型工具 | `src/host/tools.mjs` 或 `src/sparks/tools.mjs` | `src/plugin/tool-schemas.mjs`（**输出**契约）、19 工具数量断言、协议/客户端 tool 清单 |
| 改工具参数 | 上述两个 tools 文件的 `inputSchema` | execute 校验、host protocol 若有镜像、模型工具集成测试 |
| 改 scope / 人设选择 | `src/plugin/scope.mjs` | persona 热读、controller 四处注入、工具绑定 scope、防 payload 伪造测试 |
| 改 L0/L1 注入 | `src/plugin/controller.mjs` 的 sections / waterfall | `src/plugin/persona.mjs`、`src/core/render.mjs`、投影回退与 subagent gate |
| 改 L2 命中 | `src/sparks/match.mjs` | `src/sparks/delivery.mjs`、`src/plugin/state.mjs`、epoch 与 literalHitIds 诊断 |
| 改事务 / CAS / 崩溃恢复 | `src/storage/store.mjs` | `journal.mjs`、`lockfile.mjs`、service、timeline 与故障注入测试 |
| 改组管理 | `src/host/tools.mjs/createGroupManageTool` | `src/core/groups.mjs`、`src/storage/groups.mjs`、service/store groups 原子提交 |
| 改整理 / 遗忘 / 温度 | `src/forgetting/params.mjs` 或对应 executor | `src/plugin/management.mjs`、auto 调度、plan 授权、撤销与审计 |
| 改面板 | `client/index.js` | `src/plugin/management.mjs`、`protocol.mjs`、`client-rpc.mjs`、真实响应形状 |
| 改侧边栏入口 | `client/index.js/readSidebarEntryFlag` | `ui.sidebarEntry` 装配期语义，不标 volatile |
| 改语义召回 | `src/semantic/` | controller provider 装配、模型缓存迁移、索引重建与失败回退 |
| 发布打包 | `package.json` | `scripts/verify-package.mjs`、`npm run test:release`、`npm run verify:package` |

## 2. 固定契约速查

- 宿主兼容：Node `>=24`；DSH `>=0.2.1-rc.2 <0.3.0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0`。
- 入口：Cordis 具名导出，`name="shiori"`，`inject=["tools","systemPrompt"]`。
- 默认 `shadow`；active 需 `mode=active` 且 `allowActive=true`。
- 四层：L0 Persona、L1 Core + 派生索引、L2 Spark、L3 Topic。
- 双根：`dataRoot` 长期业务数据；`stateRoot` 可重建账本。真实路径不得相同或嵌套。
- scope 优先级：`sessionPersonas > workspacePersonas（最长边界）> defaultPersona > global`。
- 工具身份由可信宿主固定；payload 不允许自传 scope/root/ownerId。
- 19 个模型工具 = 11 个 L0/L1/L3 + 8 个 L2。`semantic_rebuild` / `semantic_download` 是 controller 特殊操作，不占这 19 个。
- 21 个管理 RPC：`getStatus, getMemoryView, getGraph, executeTool, listCandidates, analyze, reviewCandidate, previewPlan, executePlan, getTimeline, destroyData, onboardingPreview, onboardingApply, onboardingMark, getTemperatureSettings, simulateTemperature, recordTemperatureChange, getAutoStatus, runAutoEvaluation, applyAutoChanges, undoAutoRun`。
- 方法名由 `src/plugin/client-rpc.mjs/CONTRACT_METHODS`、`protocol.mjs/MANAGEMENT_METHODS`、controller 清单与 client 清单交叉断言；改清单必须同步。
- 输入 schema 权威：`src/host/tools.mjs`、`src/sparks/tools.mjs`。`src/plugin/tool-schemas.mjs` 是输出 schema，不要拿它推输入必填项。

## 3. 模型工具参数卡

`?` 表示可选。`service.mutate` 类写工具支持可选 `operationId` 幂等重放；省略由服务端生成，重试同一次写入必须复用同值。`group_manage create/update` 虽在 schema 中接受 `operationId`，但当前未将其用于实际写入，不能据此承诺幂等重试。下表的 `expectedRevision` 是否强制，以 tools 文件当前实现为准。

| 工具 | 输入要点 | 实现 |
| --- | --- | --- |
| `soul_read` | 无 | `host/tools.mjs` |
| `soul_update` | `content`、`operationId?` | 同上；服务端读当前 revision 后 CAS，不是调用方传 revision |
| `memory_read` | `topic?` | 同上；无参/core/core.md 读渲染 L1；topic 读正文；非 topic 的组 key 读成员目录，无正文 |
| `memory_search` | `query`、`limit?`(1–20，默认 5)、`includeArchived?` | 同上；topic 归档默认含摘要，includeArchived 额外控制 Spark 冷卡 |
| `memory_append` | `section`、`content`、`topic?`、`operationId?` | 同上；read-then-CAS |
| `memory_rewrite` | `content`、`topic?`、`operationId?` | 同上；替换整个 body，topic 元数据保留 |
| `core_write` | `content`、`expectedRevision`（必显式，string/null）、`operationId?`、`section?` | 同上；`section` 非空返回 UNSUPPORTED；不含派生索引 |
| `topic_append` | `topic`、`section`、`content`、`group?`、`operationId?` | 同上；topic 必须存在；group 省略则保留原组 |
| `memory_list_topics` | 无 | 同上；只列元数据，不返回正文 |
| `topic_create` | `topic`、`title`、`summary`、`group?`、`operationId?` | 同上；summary 必填且单行；title ≤200 UTF-16 chars；core 别名保留 |
| `group_manage` | `action`(list/create/update/delete/repair)、`key?`、`title?`、`summary?`、`order?`、`migrateTo?`、`operationId?` | 同上；create 需 key/title/order，summary 可省略并落为空串；delete 非空组需 migrateTo；create/update 当前不使用 operationId 写入 |
| `spark_save` | `content`、`title`、`triggers`、`vitality` 必填；`summary?`、`entities?`、`links?`、`expectedRevision?`、`operationId?` | `sparks/tools.mjs`；vitality 为 evergreen/ephemeral |
| `spark_read` | `id` | 同上；含归档/被替代历史，跨 scope 不泄露 |
| `spark_update` | `id`、`patch`（至少一个允许字段）、`expectedRevision?`、`operationId?` | 同上；patch 不允许 id/scope/state |
| `spark_forget` | `id`、`mode`(archive/supersede)、`replacementId?`、`expectedRevision?`、`operationId?` | 同上；supersede 必须 replacementId；不是物理删除 |
| `spark_feedback` | `id`、`used`（显式 boolean）、`sourceEventId?`、`operationId?` | 同上 |
| `spark_graph` | 无 | 同上；只返回 handle 与规模摘要，不返回卡正文/ID/标题 |
| `spark_link` / `spark_unlink` | `id`、`target`、`rel?`、`expectedRevision?`、`operationId?` | 同上；rel 默认 related；`auto:` 是系统保留前缀，手动传入返回 INVALID_INPUT；单条幂等 |

写工具测试若复用 fixture，fixture 必须满足完整服务契约；不要在测试里用过度简化的 fake 掩盖生产校验。

## 4. 模块 F/R/A/S 卡

**F** = 核心职责；**R** = 修改时必须一起理解的对象；**A** = 对外接口/契约；**S** = 不能由前三项推断的隐性约束。

### 插件装配与控制器

- **F**：把配置变成 active/shadow 运行态，注册 sections、waterfall、pre-step、工具、RPC，并管理降级与清理。
- **R**：`index.mjs`、`plugin/config.mjs`、`plugin/scope.mjs`、`plugin/management.mjs`、`plugin/client-rpc.mjs`、`protocol.mjs`。
- **A**：Cordis `apply`、卸载函数、21 个管理 RPC、19 个模型工具、诊断快照。
- **S**：生产 shadow 不注册 sections/tools/pre-step，也不能浏览业务数据；根不可写的 active 仍可能注册工具但执行为 `UNSUPPORTED`。`getStatus` 稳态读 pre-step 快照，首轮或快照重算失败兜底可能读盘，因此不纳入 in-flight drain。清理逆序执行并保留原异常。

### 配置与 live refs

- **F**：唯一配置规范化入口；拒绝未知键、校验真实根、派生水位与温度。
- **R**：`src/core/config.mjs`、`src/forgetting/params.mjs`、`index.mjs/buildLiveRefs`、controller 设置快照。
- **A**：`normalizePluginConfig`、`verifyPluginRoots`、`Config`、`DEFAULT_CONFIG`。
- **S**：`softChars/hardChars` 优先于 ratio。volatile 只说明宿主可热写：人设映射下一次调用读取，温度/forgetting 执行层读取，budgets/mode/allowActive 等仍受装配快照限制。非法温度不 clamp。

### Scope 与子代理门控

- **F**：从宿主证据确定 scope，并统一四处注入的子代理判定。
- **R**：`plugin/persona.mjs`、controller 的 waterfall/sections/pre-step、工具工厂的 scope 绑定。
- **A**：scope resolver、`isSubagentAgent`、`sessionEvidenceFromAgent`。
- **S**：只读 `header.origin === "subagent"` 或整数 `delegationDepth > 0`；不读 `parentSession`。header 缺失/异常 fail-open。工具路径不受影响，auto 调度位于 pre-step 子代理门控之前。

### Storage、事务与锁

- **F**：Core/Topic 持久化、CAS、两阶段提交、崩溃恢复与跨进程互斥。
- **R**：`storage/store.mjs`、`journal.mjs`、`lockfile.mjs`、`paths.mjs`、service、timeline。
- **A**：`commit/mutate`、revision、operationId、journal phase、稳定错误码。
- **S**：发现目标文件被外部改动时不得覆盖回滚。Core 正文与派生索引分离；完整渲染预算才决定 L1 是否超限。不要手改 journal/staging 来“修复”运行中的库。

### 多宿主座位

- **F**：选唯一写权宿主并维持心跳。
- **R**：`host/seat.mjs`、`host/readonly-guard.mjs`、controller 诊断与降级。
- **A**：座位 JSON、held/owner 状态、heartbeat/release 诊断。
- **S**：按仍存活座位最早 `startedAt` 决胜，同值按 `instanceId`；不是启动顺序锁。心跳失败不立即转只读。座位目录不可写时 fail-open，单写保证降级必须可观测。

### Spark 召回与投递

- **F**：0 跳种子、seen 锚点、1 跳关联、附件投递与去重账。
- **R**：`sparks/match.mjs`、`delivery.mjs`、`store.mjs`、`plugin/state.mjs`、`host/compress-probe.mjs`。
- **A**：`matchSparks`、`seenKeyFor`、seeds/related/anchors/literalHitIds、delivery 状态机。
- **S**：seen 过滤发生在 seed 截断前；NFC + 英文大小写折叠；ASCII 词用词边界；实体出现 >5 不扩散；显式 link 优先。epoch 只由成功压缩证据推进。`literalHitIds` 包含被截断命中，不能为“命中未入槽”误报 literal_miss。

### 自动冷却与温度

- **F**：按可信人类轮、开关与周期计算候选；suggest 出清单，auto 执行可逆归档/恢复。
- **R**：`forgetting/params.mjs`、`decay.mjs`、`topic-temperature.mjs`、`auto.mjs`、`executor.mjs`、`plugin/state.mjs`、`plugin/management.mjs`。
- **A**：12 参数、auto 状态/评估/apply/undo RPC、run 账与诊断。
- **S**：默认 enabled=false；开启后 autoMode 默认 suggest。auto 满足条件直接 apply，无逐操作确认。只允许 archive-topic/unarchive-topic；手动归档不自动恢复；不自动改写正文、拆并、删组。保存温度本身不触发 auto。

### 管理 RPC 与面板

- **F**：把服务状态、图谱、整理、温度、时间线和危险操作暴露给面板。
- **R**：`plugin/protocol.mjs`、`client-rpc.mjs`、`management.mjs`、controller 特殊操作、`client/index.js`。
- **A**：21 方法清单、每方法 input/output schema、诊断与错误码。
- **S**：新增方法必须同步四处清单，否则挂载即失败。计划摘要绑定底层版本，过期需重新预览。`destroyData` 仅允许 active、已启动、可写宿主的 owner principal 调用；confirm 必须精确等于当前 dataRoot，只删 dataRoot，不删除 stateRoot。

## 5. 红线与验证

**不要做**：

- 不要让模型 payload 决定 scope、owner 或根目录。
- 不要用静默截断、静默夹取、空值兜底掩盖损坏或超预算。
- 不要绕过 service/store 直接覆盖 JSON、journal 或 staging。
- 不要把 `semantic_rebuild/download` 加进 19 个模型工具凑数。
- 不要假定所有 volatile 字段都立即改变运行策略。
- 不要根据本地化 message 做分支；使用 `error.code` 与 `details.reason/ioCode/file`。
- 不要把“操作成功、随后刷新失败”合并报成写入失败。

**先跑定向测试，再按变更面扩展**：

```bash
npm run test:p5          # 插件/协议/装配
npm run test:p4          # forgetting（分层 runner）
npm run test:p3          # organize
npm run test:integration # service + integration
npm run test:p1          # runtime/completion/acceptance
npm test                 # 全套 dev；汇总 main 与 serial-pool 数，不要只看最后一个数
npm run test:release     # 发版前完整验证
npm run verify:package   # 导出与包结构
```

新增行为测试必须能在最小相关变异下变红；不要写只复述实现的断言。共享面板测试优先复用 `test/plugin/ui-harness.mjs`，不要复制 loader/React/Zod/DTO fixture。串行池偶发失败时先整文件隔离复现，再判断是否真回归。

## 6. 任务收尾

1. 更新直接受影响的文档：行为/参数 → [DESIGN.md](./DESIGN.md)；操作路径 → [USAGE-GUIDE.md](./USAGE-GUIDE.md)；升级动作 → [CHANGELOG.md](./CHANGELOG.md)；源码导航 → 本文。
2. 报告改了哪些文件、跑了哪些测试、哪些未跑，并给 `file:line` 证据。
3. 如果事实来自推测，明确标注推测；不要把文档愿望写成已实现能力。
4. 未收到明确指令不要提交、推送、改依赖或清理用户未提交工作。
