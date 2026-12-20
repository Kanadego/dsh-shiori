# dsh-shiori — Coding Agent 操作索引

## 0. 先读什么

1. 需要架构、参数、错误码全貌：读 [DESIGN.md](./DESIGN.md)。
2. 需要验证用户可见行为：读 [USAGE-GUIDE.md](./docs/USAGE-GUIDE.md)。
3. 当前系列读 [README](README.md)，升级演练读 DESIGN §7，历史版本读 [CHANGELOG.md](./CHANGELOG.md)。
4. 本文用于定位源码与约束；**当前代码与测试优先于任何文档**，入口以实际导出和调用点为准。

项目是 Cordis 插件，Node >= 24、纯 ESM `.mjs`、无构建步骤。入口 `index.mjs`；生产主流程在 `src/plugin/controller.mjs`。`src/runtime/` 是另一套高层运行时装配器，不是 controller 的现成替代层。当前工作树的 `package.json/files` 发布 `index.mjs`、`icon.png`、`bin`、`src`、`client`、`scripts`、`test`、`cordis.patch.yml`、`README.md`、`CHANGELOG.md`、`LICENSE`；DESIGN、AGENTS、USAGE-GUIDE 与 `docs/` 只留在仓库里，不随包发布。

**子代理门控**只认 header.origin 为 subagent 或正整数 delegationDepth。证据不可用时放行。四处注入判定需同步，工具调用仍可用，自动调度先于 pre-step 门控。

## 1. 最短任务路由

| 任务 | 第一站 | 接着必须看 |
| --- | --- | --- |
| 新增/修改配置字段 | `src/plugin/config.mjs` 的 `Config` / `TOP_LEVEL_KEYS` / normalize | `index.mjs` live refs 或装配快照、controller 设置校验、client 设置页、对应测试 |
| 新增模型工具 | `src/host/tools.mjs` 或 `src/sparks/tools.mjs` | `src/plugin/tool-schemas.mjs`（**输出**契约）、19 工具数量断言、协议/客户端 tool 清单 |
| 改工具参数 | 上述两个 tools 文件的 `inputSchema` | execute 校验、host protocol 若有镜像、模型工具集成测试 |
| 改 scope / 人设选择 | `src/plugin/scope.mjs` | persona 热读、controller 四处注入、工具绑定 scope、防 payload 伪造测试 |
| 改 L0/L1 注入 | `src/plugin/controller.mjs` 的 sections / waterfall | `src/plugin/persona.mjs`、`src/core/index-projection.mjs`、`src/core/render.mjs`、投影回退与 subagent gate |
| 改 L2 命中 | `src/sparks/match.mjs` | `src/sparks/delivery.mjs`、`src/plugin/state.mjs`、epoch 与 literalHitIds 诊断 |
| 改事务 / CAS / 崩溃恢复 | `src/storage/store.mjs` | `journal.mjs`、`lockfile.mjs`、service、timeline 与故障注入测试 |
| 改手动归组或撤销 | `src/plugin/group-adjustment.mjs`、`protocol.mjs` | `management.mjs`、`state.mjs`、service/store 的 indexPatch、`test/plugin/group-adjustment.test.mjs`、`test/storage/crash.test.mjs` |
| 改组管理 | `src/host/tools.mjs/createGroupManageTool` | `src/core/groups.mjs`、`src/storage/groups.mjs`、service/store groups 原子提交 |
| 改整理 / 遗忘 / 温度 | `src/forgetting/params.mjs` 或对应 executor | `src/plugin/management.mjs`、auto 调度、plan 授权、撤销与审计 |
| 改 0.6 选卡与编辑 | `client/index.js` 的 Cards06、Editor06 和 Library | `management.mjs` 的 panelCards、resolveCard，`protocol.mjs`，`test/plugin/panel-cards.test.mjs`。预览不改对话，恢复默认删除专属映射 |
| 改 0.6 搜索与关联 | Find06、Archived06、Relations06 | getMemoryView.lookup 限当前对话，getGraph.relationsFor 读取原始有向关系。画布边不可用于判断方向 |
| 改概览快捷卡片 | `client/index.js` 的 `Home06`、`MiniGraph06` | `client/shiori.css` 与内嵌 CSS 同步。核对 `test/plugin/ui-directory.test.mjs` 的概览测试 |
| 改自动整理设置 | `client/index.js` 的 `BudgetsTab` 与 `StatusTab` 的 `auto` 视图 | 新面板由 `suggestionsVersion` 启用，旧面板走原整理页。核对 `test/plugin/ui-directory.test.mjs` 的启停测试 |
| 改持续整理建议 | `src/organize/suggestions.mjs`、`client/index.js` 中的 `Suggestions06` | `getMemoryView.review`、`onboardingMark.decision`、`state.suggestionStore`、`test/organize/suggestions.test.mjs`，保留旧向导协议 |
| 改 0.6 专题主路径 | `client/index.js` 的 Library、Directory06、Dialog06 | `client/shiori.css` 和内嵌 CSS 同步，保留目录能力探测，核对 ui-directory 与 directory-panel 测试 |
| 改面板 | `client/index.js` | `src/plugin/management.mjs`、`protocol.mjs`、`client-rpc.mjs`、真实响应形状 |
| 改侧边栏入口 | `client/index.js/sidebarEntryFlagOfSnapshot` | `ui.sidebarEntry` 随 ui 整块 volatile，订阅快照即时注册或释放槽位 |
| 改语义召回 | `src/semantic/` | controller provider 装配、模型缓存迁移、索引重建与失败回退 |
| 发布打包 | `package.json` | `scripts/verify-package.mjs`、`npm run test:release`、`npm run verify:package` |

## 2. 固定契约速查

- 宿主兼容：Node `>=24`；DSH `>=0.2.1-rc.2 <0.3.0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0`。
- 入口：Cordis 具名导出，`name="shiori"`，`inject=["tools","systemPrompt"]`。
- 默认 `shadow`；active 需 `mode=active` 且 `allowActive=true`。
- 四层：L0 Persona、L1 Core + 派生索引、L2 Spark、L3 Topic。
- 双根：`dataRoot` 长期业务数据；`stateRoot` 运行账本与派生索引，备份须保留历史。真实路径不得相同或嵌套。
- scope 优先级：`sessionPersonas > workspacePersonas（最长边界）> defaultPersona > global`。
- 工具身份由可信宿主固定；payload 不允许自传 scope/root/ownerId。
- `toolMode` 在控制器装配时按 `src/plugin/tool-surface.mjs` 选取 full 19 / standard 12 / lite 10。改声明同时跑 `test/plugin/tool-modes.test.mjs` 与 `tool-surface-baseline.test.mjs`。
- 完整 19 个模型工具 = 11 个 L0/L1/L3 + 8 个 L2。`semantic_rebuild` / `semantic_download` 是 controller 特殊操作，不占这 19 个。
- 21 个管理 RPC：`getStatus, getMemoryView, getGraph, executeTool, listCandidates, analyze, reviewCandidate, previewPlan, executePlan, getTimeline, destroyData, onboardingPreview, onboardingApply, onboardingMark, getTemperatureSettings, simulateTemperature, recordTemperatureChange, getAutoStatus, runAutoEvaluation, applyAutoChanges, undoAutoRun`。
- 方法名由 `src/plugin/client-rpc.mjs/CONTRACT_METHODS`、`protocol.mjs/MANAGEMENT_METHODS`、controller 清单与 client 清单交叉断言；改清单必须同步。
- 输入 schema 权威：`src/host/tools.mjs`、`src/sparks/tools.mjs`。`src/plugin/tool-schemas.mjs` 是输出 schema，不要拿它推输入必填项。

## 3. 模型工具参数卡

`?` 表示可选。`service.mutate` 类写工具支持可选 `operationId` 幂等重放；省略由服务端生成，重试同一次写入必须复用同值。`group_manage create/update`  通过 service 传递 `operationId`。只有相同的底层事务载荷可以重放，工具重新读取后的版本可能不同。下表的 `expectedRevision` 是否强制，以 tools 文件当前实现为准。

| 工具 | 输入要点 | 实现 |
| --- | --- | --- |
| `soul_read` | 无 | `host/tools.mjs` |
| `soul_update` | `content`、`operationId?` | 模型仍由服务端读当前 revision 后 CAS。管理面板另带编辑原版本 |
| `memory_read` | `topic?` | 同上；无参/core/core.md 读渲染 L1；topic 读正文；非 topic 的组 key 读成员目录，无正文 |
| `memory_search` | `query`、`limit?`(1–20，默认 5)、`includeArchived?` | 同上；topic 归档默认含摘要，includeArchived 额外控制 Spark 冷卡 |
| `memory_append` | `section`、`content`、`topic?`、`operationId?` | 同上；read-then-CAS |
| `memory_rewrite` | `content`、`topic?`、`operationId?` | 同上；替换整个 body，topic 元数据保留 |
| `core_write` | `content`、`expectedRevision`（必显式，string/null）、`operationId?`、`section?` | 同上；`section` 非空返回 UNSUPPORTED；不含派生索引 |
| `topic_append` | `topic`、`section`、`content`、`group?`、`operationId?` | 同上；topic 必须存在；group 省略则保留原组 |
| `memory_list_topics` | 无 | 同上；只列元数据，不返回正文 |
| `topic_create` | `topic`、`title`、`summary`、`group?`、`operationId?` | 同上；summary 必填且单行；title ≤200 UTF-16 chars；core 别名保留 |
| `group_manage` | `action`(list/create/update/delete/repair)、`key?`、`title?`、`summary?`、`order?`、`migrateTo?`、`operationId?` | 同上；create 需 key/title/order，summary 可省略并落为空串；delete 非空组需 migrateTo；create/update 走纯组事务（旧适配器除外） |
| `spark_save` | `content`、`title`、`triggers`、`vitality` 必填；`summary?`、`entities?`、`links?`、`expectedRevision?`、`operationId?` | `sparks/tools.mjs`；vitality 为 evergreen/ephemeral |
| `spark_read` | `id` | 同上；含归档/被替代历史，跨 scope 不泄露 |
| `spark_update` | `id`、`patch`（至少一个允许字段）、`expectedRevision?`、`operationId?` | 同上；patch 不允许 id/scope/state |
| `spark_forget` | `id`、`mode`(archive/supersede)、`replacementId?`、`expectedRevision?`、`operationId?` | 同上；supersede 必须 replacementId；不是物理删除 |
| `spark_feedback` | `id`、`used`（显式 boolean）、`sourceEventId?`、`operationId?` | 同上 |
| `spark_graph` | 无 | 同上；只返回 handle 与规模摘要，不返回卡正文/ID/标题 |
| `spark_link` / `spark_unlink` | `id`、`target`、`rel?`、`expectedRevision?`、`operationId?` | 同上；rel 默认 related；`auto:` 是系统保留前缀，手动传入返回 INVALID_INPUT；单条幂等 |

写工具测试若复用 fixture，fixture 必须满足完整服务契约；不要在测试里用过度简化的 fake 掩盖生产校验。

## 4. 文件级修改索引

采用 [AOCI-CODE Object FRAS v2](https://github.com/aoci-spec/aoci-code/blob/v0.2.0/spec/public/aoci-object-fras-v2.txt) 的四字段语义。此处为人工维护的 Markdown 导航，未初始化正式 Volume 或标签字典。F 定位职责，R 指向必须联读的仓库路径，A 给出稳定入口，S 只记容易误改的约束。修改前复核目标文件、关联文件与覆盖测试。

```text
index.mjs: F:接入 Cordis 生命周期 | R:code:src/plugin/config.mjs,code:src/plugin/controller.mjs | A:apply | S:保留宿主活引用，卸载逆序释放并保留原异常。
src/plugin/controller.mjs: F:装配宿主记忆能力 | R:code:src/plugin/scope.mjs,code:src/plugin/management.mjs,code:src/plugin/tool-surface.mjs | A:createShioriPluginController | S:shadow 不注册注入和工具。active 根不可写时注册成功仍可能返回 UNSUPPORTED。
src/plugin/config.mjs: F:规范化并验证插件配置 | R:code:src/core/config.mjs,code:src/forgetting/params.mjs,code:index.mjs | A:Config,normalizePluginConfig,verifyPluginRoots | S:显式字符数覆盖比例。volatile 允许宿主更新，不保证已装配策略切换。非法温度直接拒绝。
src/plugin/scope.mjs: F:由宿主证据解析记忆范围 | R:code:src/plugin/controller.mjs,code:src/plugin/persona.mjs | A:personaForSession,scopeIdForPersona | S:显式 null 固定全局卡，删除映射才恢复继承。不可凭 parentSession 判断子代理。
src/plugin/tool-surface.mjs: F:生成模型可见声明 | R:code:src/host/tools.mjs,code:src/sparks/tools.mjs,code:src/plugin/controller.mjs | A:projectTools,modelToolAllowed,declarationStats | S:按名称绑定原执行器。精简保留主动记录提示与触发词要求。不要同步裁剪面板管理能力。
src/core/index-projection.mjs: F:生成常驻专题目录 | R:code:src/core/render.mjs,code:src/service/index.mjs | A:buildIndexProjection | S:主组决定折叠，缺组和命名冲突保留直读。派生目录不得写回核心正文。
src/plugin/group-adjustment.mjs: F:提交有预览依据的目录修改 | R:code:src/plugin/management.mjs,code:src/plugin/protocol.mjs,code:src/service/index.mjs | A:previewAdjustment,executeAdjustment | S:确认时重验范围、签名和容量。纯组修改也要算预算。撤销不可覆盖后来加入的成员或正文编辑。
src/organize/suggestions.mjs: F:生成可解释的专题建议 | R:code:src/core/index-projection.mjs,code:src/forgetting/topic-temperature.mjs | A:reviewDirectory,semanticGroupIdeas | S:语义补充仅面板显式请求，禁止写闪回索引或自动归组。同卡近 30 天至少 3 次 read 排除收纳，但保留其组内匹配证据。搜索和查组不计阅读。允许零建议。
src/storage/store.mjs: F:提交跨文件记忆事务 | R:code:src/storage/journal.mjs,code:src/storage/lockfile.mjs,code:src/storage/paths.mjs | A:createFileStore | S:同一重试保留 operationId。发现外部改写必须停止覆盖式回滚。不要手改运行中 journal 或 staging。
src/host/seat.mjs: F:选出活动写入宿主 | R:code:src/host/readonly-guard.mjs,code:src/plugin/controller.mjs | A:createSeatGuard,createSeatRegistry | S:存活者按 startedAt 再按 instanceId 排序。单次心跳失败不立即切只读。座位目录不可写时须暴露单写保障降级。
src/sparks/match.mjs: F:选择闪回种子和一跳关联 | R:code:src/sparks/delivery.mjs,code:src/plugin/state.mjs,code:src/host/compress-probe.mjs | A:matchSparks | S:先过滤已见再截断。literalHitIds 含被截断命中。只有压缩成功的证据推进 epoch。
src/forgetting/auto.mjs: F:调度可逆冷却与恢复 | R:code:src/forgetting/executor.mjs,code:src/forgetting/params.mjs,code:src/plugin/management.mjs | A:createAutoEngine | S:手动归档不自动恢复。保存参数不触发评估。自动执行只允许归档和恢复，不改正文或归属。
src/plugin/management.mjs: F:授权并处理面板请求 | R:code:src/plugin/protocol.mjs,code:src/plugin/client-rpc.mjs,code:src/plugin/controller.mjs | A:getMemoryView,previewPlan,executePlan,destroyData | S:销毁限已启动且可写的 active 宿主 owner。确认值须精确匹配 dataRoot，绝不连带删除 stateRoot。
client/index.js: F:挂载 DSH 面板 | R:code:client/shiori.css,code:src/plugin/client-rpc.mjs,code:src/plugin/protocol.mjs | A:ModuleLoader,Typert | S:切对话或卡时丢弃旧响应。选卡只做预览。保持内嵌样式与样式表同步。卸载清理定时器和侧栏槽位。
```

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
node scripts/verify-upgrade.mjs  # 仓库内对照 0.5.3，依赖 Git 历史和 tar
npm run test:release     # 发版前完整验证
npm run verify:package   # 导出与包结构
```

新增行为测试必须能在最小相关变异下变红；不要写只复述实现的断言。共享面板测试优先复用 `test/plugin/ui-harness.mjs`，不要复制 loader/React/Zod/DTO fixture。串行池偶发失败时先整文件隔离复现，再判断是否真回归。

## 6. 任务收尾

1. 更新直接受影响的文档：行为/参数 → [DESIGN.md](./DESIGN.md)；操作路径 → [USAGE-GUIDE.md](./docs/USAGE-GUIDE.md)；当前系列 → README；旧系列 → [CHANGELOG.md](./CHANGELOG.md)；源码导航 → 本文。
2. 报告改了哪些文件、跑了哪些测试、哪些未跑，并给 `file:line` 证据。
3. 如果事实来自推测，明确标注推测；不要把文档愿望写成已实现能力。
4. 未收到明确指令不要提交、推送、改依赖或清理用户未提交工作。


维护五份主文档。README 只列当前系列，跨系列时将历史移入 CHANGELOG。DESIGN 保留实现边界和排障路径。docs/USAGE-GUIDE.md 只写用户任务、实际按钮、结果和恢复办法，不放代码块、配置键或内部层级。AGENTS 更新受影响文件的 F/R/A/S 与最短验证路径。阶段报告单独交付。
