# dsh-shiori — Coding Agent 操作索引

## 0. 先读什么

1. 架构、双宿主边界、短事务与排障全貌：读 [DESIGN.md](./DESIGN.md)。
2. 零基础用户操作与常见问题：读 [docs/USAGE-GUIDE.md](./docs/USAGE-GUIDE.md)。
3. 当前大版本简介：读 [README.md](./README.md)；完整历史变更：读 [CHANGELOG.md](./CHANGELOG.md)。
4. 本文专供 Coding Agent 快速定位源码与红线；**当前代码与测试优先于任何文档**。

项目为纯 ESM `.mjs`、Node `>=24`、无构建步骤。DSH 入口 `index.mjs`（装配主流程 `src/plugin/controller.mjs`）；Antigravity 原生插件入口 `antigravity/{plugin.json,hooks.json,mcp_config.json,hook.mjs,server.mjs,app-backend.mjs,panel.html}`。`package.json` `files` 已包含 `antigravity`，受 `scripts/verify-package.mjs` 双交付包结构与隐私扫描校验。

## 1. 最短任务路由

| 任务 | 第一站 | 接着必须看 |
| --- | --- | --- |
| 新增/修改配置字段或共享核心预算 | `src/plugin/config.mjs`（`Config` / `TOP_LEVEL_KEYS` / normalize）、`src/storage/core-budget.mjs` | `index.mjs` liveRefs、`controller.mjs`、`src/host/antigravity-adapter.mjs`、`client/index.js`、对应测试 |
| 改工具声明/三档/宿主裁剪 | `src/plugin/tool-surface.mjs`（`projectHostTools`） | `src/host/tools.mjs`、`src/sparks/tools.mjs`、`src/plugin/tool-schemas.mjs` |
| 改跨宿主授权/撤权/绑定 | `src/storage/binding-store.mjs`、`src/host/binding.mjs` | `src/host/access-policy.mjs`、`src/host/dsh-access.mjs`、`src/host/antigravity-adapter.mjs` |
| 改 Antigravity 钩子、MCP 或独立面板 | `antigravity/hook.mjs`、`antigravity/server.mjs`、`antigravity/app-backend.mjs`、`antigravity/panel.html` | `src/host/antigravity-adapter.mjs`、`src/host/antigravity-reader.mjs` |
| 改面板可信入口或 wire 28 | `src/host/panel-trust.mjs`、`src/plugin/panel-v07.mjs` | `src/plugin/protocol.mjs`、`src/plugin/client-rpc.mjs`、`client/index.js` |
| 改短事务写权/锁/崩溃恢复 | `src/host/write-coordinator.mjs`、`src/storage/tx-coordinator.mjs` | `src/storage/store.mjs`、`src/storage/journal.mjs`、`src/storage/lockfile.mjs`、`src/service/tx-receipt.mjs` |
| 改编辑基准/撤销守卫 | `src/host/edit-baseline.mjs`、`src/host/undo-guard.mjs` | `src/service/index.mjs`、`src/storage/store.mjs` |
| 改三方合并/人设冻结/裁决 | `src/core/conflict-merge.mjs`、`src/storage/conflict-store.mjs` | `src/service/conflict-pipeline.mjs`、`src/host/visible-refresh.mjs`、`src/plugin/panel-v07.mjs` |
| 改多实例隔离/后台任期租约 | `src/host/instance-context.mjs`、`src/storage/task-lease-store.mjs` | `src/service/background-runner.mjs`、`src/forgetting/auto.mjs` |
| 改 Spark 降噪/预算/投递账 | `src/sparks/query-text.mjs`、`src/sparks/budget-recall.mjs` | `src/sparks/match.mjs`、`src/sparks/semantic-recall.mjs`、`src/sparks/delivery-ledger.mjs` |
| 改共享本地向量守护进程 | `src/semantic/daemon/{protocol,scheduler,server,client}.mjs` | `src/semantic/index.mjs`、`src/semantic/local.mjs`、`src/semantic/store.mjs` |
| 改 0.6 -> 0.7 升级/回退 | `src/storage/version-guard.mjs` | `scripts/verify-upgrade-07.mjs`（旧 0.5.3 对照为 `scripts/verify-upgrade.mjs`） |
| 改分组折叠/手动归组/整理建议 | `src/core/index-projection.mjs`、`src/plugin/group-adjustment.mjs` | `src/organize/suggestions.mjs`、`src/plugin/management.mjs` |
| 改 DSH / Antigravity 面板 UI、同源图谱或主题 | `client/index.js`（`.si-v07.si-theme-scope`）、`antigravity/panel.html` | `client/shiori.css`、`src/plugin/panel-v07.mjs`、`test/plugin/spark-map.test.mjs` |
| 改发布打包校验 | `package.json` | `scripts/verify-package.mjs`、`npm run verify:package`、`npm run test:release` |

## 2. 固定契约速查

- **兼容范围**：Node `>=24`；DSH `>=0.2.1-rc.2 <0.3.0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0`。Cordis RPC 服务键为 `shiori-panel`（wire 命名空间仍为 `shiori`）。
- **入口与模式**：DSH 默认 `shadow`，active 需 `mode=active` 且 `allowActive=true`（默认 `writeMode="transaction"`，启动先过 `createVersionGuard`，启动完成前通过写协调器原子发布 `dataRoot/.shiori-core-budget.json`）。Antigravity 支持独立零 DSH 运行（MCP App 入口 `ui://shiori/panel.html` + `shiori_open_panel` + 仅 UI 可见的 `shiori_app_rpc`）；底层 `createServerAdapterFromEnv` 无配置时默认只读，`SHIORI_WRITE_MODE=controlled` 或 `shiori-antigravity.json` 开启受控双向写并强制过 0.6 库拦截；多根工作区（`multi`）委托 `bindingPolicy` 仅在全部根目录一致授权同卡时放行。
- **双根隔离与共享预算**：`dataRoot`（共享正文、授权、`.shiori-core-budget.json`、`.shiori-tx`、`.shiori-conflicts`、`.shiori-bg-leases`、`.shiori-library.json`）与 `stateRoot`（运行账本、派生索引）真实路径不得相同或嵌套；`.shiori-core-budget.json` 仅存 4 项核心记忆预算，缺失用默认值、损坏 fail-closed 拒写。
- **wire 28**：`CONTRACT_METHODS` 与 `MANAGEMENT_METHODS` 冻结 **28 个**管理 RPC = 原 21 个 + 0.7 新增 7 个（`getPanelContext, listConflicts, resolveConflict, getSharingOverview, updateSharingAccess, mutateSparkLink, getRecallDiagnostics`）。改清单必须同步 `client-rpc.mjs`、`protocol.mjs`、`controller.mjs` 与 `client/index.js`。
- **双端同源图谱与图标**：`client/index.js` 与 `antigravity/panel.html` 内嵌同一份 `sparkMap` 实现与 `SHIORI_ICON_URL`，改动时必须双端同步（`test/plugin/spark-map.test.mjs` 强校验）。
- **工具三档与宿主裁剪**：`full` **19** / `standard` **12** / `lite` **10**（11 L0/L1/L3 + 8 L2）。`projectHostTools` 按写开关、子代理（仅 `memory_read, memory_search`）、宿主禁表（Antigravity 禁 `group_manage, spark_forget, switch_persona, persona_switch, authorize, grant_access, revoke_access, resolve_conflict`）与人设冻结进一步裁剪。
- **授权与入口**：五类入口 `full-page, session-sidebar, model-tool, historical-receipt, dsh-admin`。`authGen`/`epoch` 撤权重授单调递增；模型载荷禁止夹带任何身份字段。
- **写权与合并**：`writeMode` 默认 `"transaction"`（`seat` 为 0.6 回退）。人设卡任何不同并发修改同事务冻结（`PERSONA_FROZEN`），`defer` 不解冻；五种裁决 `keep-current / accept-proposed / reject-both / manual(manual-merge) / defer`。
- **Spark 与向量默认值**：`semantic.minSimilarity` 未配置默认 **`0.60`**（显式值含 `0.55` 原样保留）；底层独立回退 `SEMANTIC_SIMILARITY_THRESHOLD = 0.45`。查询裁剪上限 `QUERY_LIMIT = 192` 码点（短追问阈值 `9`）；总预算 `DEFAULT_SEMANTIC_BUDGET_MS = 150`；投递四态 `matched / handed_to_host / confirmed / unknown`；守护进程空闲回收 `idleGraceMs = 120_000`，后台队列默认 `64`。
- **库格式与租约**：`.shiori-library.json` `LIBRARY_FORMAT_VERSION = 2`；后台任务四类型 `organize / forgetting / temperature / index-rebuild`，默认 `DEFAULT_LEASE_TTL_MS = 60_000`。
- **输入/输出 Schema 权威**：模型工具输入以 `src/host/tools.mjs`、`src/sparks/tools.mjs` 为准；`src/plugin/tool-schemas.mjs` 是输出契约，已对齐 0.7 事务回执字段（`status/committed/replayed/error/refresh/baseline`，未提交时 `generation: null` 保持 lossless JSON）。
- **打包与版本约束**：`package.json` `files` 含 `antigravity` 且排除 `docs/`、`DESIGN.md`、`AGENTS.md` 与凭据；`test/plugin/package.test.mjs` 强校验 `package.json` `version` 与 `CHANGELOG.md` 最新 `### vX.Y.Z` 标题一致。

## 3. 模型工具参数卡

`?` 表示可选；`service.mutate` 类写工具支持 `operationId` 幂等重放。Antigravity 即使开启受控双向写也永久剔除 `group_manage` 与 `spark_forget`。

| 工具 | 输入要点 | 实现 |
| --- | --- | --- |
| `soul_read` | 无 | `host/tools.mjs` |
| `soul_update` | `content`、`operationId?`（受 `PERSONA_FROZEN` 拦截） | `host/tools.mjs` |
| `memory_read` | `topic?`（省略读渲染 L1；组 key 返回目录） | `host/tools.mjs` |
| `memory_search` | `query`、`limit?`(1–20)、`includeArchived?` | `host/tools.mjs` |
| `memory_append` | `section`、`content`、`topic?`、`operationId?` | `host/tools.mjs` |
| `memory_rewrite` | `content`、`topic?`、`operationId?`（须有编辑基准） | `host/tools.mjs` |
| `core_write` | `content`、`expectedRevision`(必显式)、`operationId?`、`section?` | `host/tools.mjs` |
| `topic_append` | `topic`、`section`、`content`、`group?`、`operationId?` | `host/tools.mjs` |
| `memory_list_topics` | 无 | `host/tools.mjs` |
| `topic_create` | `topic`、`title`、`summary`(单行)、`group?`、`operationId?` | `host/tools.mjs` |
| `group_manage` | `action`(list/create/update/delete/repair)、`key?`、`title?`、`summary?`、`order?`、`migrateTo?`、`operationId?` | `host/tools.mjs` |
| `spark_save` | `content`、`title`、`triggers`、`vitality` 必填；`summary?`、`entities?`、`links?`、`expectedRevision?`、`operationId?` | `sparks/tools.mjs` |
| `spark_read` | `id` | `sparks/tools.mjs` |
| `spark_update` | `id`、`patch`、`expectedRevision?`、`operationId?` | `sparks/tools.mjs` |
| `spark_forget` | `id`、`mode`(archive/supersede)、`replacementId?`、`expectedRevision?`、`operationId?` | `sparks/tools.mjs` |
| `spark_feedback` | `id`、`used`(boolean)、`sourceEventId?`、`operationId?` | `sparks/tools.mjs` |
| `spark_graph` | 无（只返摘要） | `sparks/tools.mjs` |
| `spark_link` / `spark_unlink` | `id`、`target`、`rel?`、`expectedRevision?`、`operationId?` | `sparks/tools.mjs` |

## 4. 文件级修改索引（手动维护 AOCI-CODE Object FRAS v2）

沿用 [AOCI-CODE Object FRAS v2](https://github.com/aoci-spec/aoci-code/blob/v0.2.0/spec/public/aoci-object-fras-v2.txt) 四字段语义（人工维护，不引入或运行任何外部 AOCI-CODE 工具）：`F` 职责，`R` 必联读路径，`A` 稳定入口，`S` 易误改约束。

```text
index.mjs: F:接入 Cordis 生命周期 | R:code:src/plugin/config.mjs,code:src/plugin/controller.mjs | A:apply,buildLiveRefs | S:保留宿主活引用，卸载逆序释放 RPC→controller 并保留原异常。
src/plugin/controller.mjs: F:装配 DSH 主记忆流程 | R:code:src/plugin/scope.mjs,code:src/plugin/tool-surface.mjs,code:src/storage/version-guard.mjs,code:src/storage/core-budget.mjs,code:src/sparks/budget-recall.mjs,code:src/sparks/delivery-ledger.mjs,code:src/storage/conflict-store.mjs | A:createShioriPluginController | S:shadow 不注册注入和工具；默认 writeMode="transaction" 下 start() 先过 createVersionGuard 再建短事务协调器，并在启动完成前原子发布 .shiori-core-budget.json；stop()/destroyData 同步停止 versionGuard；threshold 默认 0.60。
src/plugin/config.mjs: F:规范化并校验配置 | R:code:src/core/config.mjs,code:src/forgetting/params.mjs,code:index.mjs | A:Config,normalizePluginConfig,verifyPluginRoots | S:writeMode 默认 "transaction"（支持 "seat" 回退）；DEFAULT_SEMANTIC.minSimilarity 为 0.60，显式值（含 0.55）原样保留。
src/plugin/scope.mjs: F:解析 DSH 记忆作用域 | R:code:src/plugin/controller.mjs,code:src/plugin/persona.mjs | A:personaForSession,scopeIdForPersona,validateControllerSettings | S:SETTINGS_KEYS 放行 writeMode；显式 null 固定全局卡，删映射才恢复继承；勿凭 parentSession 判子代理。
src/plugin/tool-surface.mjs: F:三档工具投影与宿主/角色裁剪 | R:code:src/host/tools.mjs,code:src/sparks/tools.mjs,code:src/host/antigravity-adapter.mjs | A:projectTools,projectHostTools,buildToolTrimReport,modelToolAllowed | S:projectHostTools 只能收窄不可放宽；面板复用原工具定义。
src/plugin/protocol.mjs: F:冻结 28 个管理 RPC 契约 | R:code:src/plugin/client-rpc.mjs,code:src/plugin/panel-v07.mjs | A:MANAGEMENT_METHODS,MANAGEMENT_METHOD_NAMES,validateManagementPayload | S:顶层闭合拒未知键；后 7 项委托 validatePanelV07Payload。
src/plugin/client-rpc.mjs: F:挂载 Typert 面板 RPC 服务 | R:code:src/plugin/protocol.mjs,code:src/plugin/management.mjs,code:src/plugin/typert-descriptors.mjs | A:CONTRACT_METHODS,RPC_NAMESPACE,RPC_SERVICE_KEY,mountShioriRpc | S:RPC_SERVICE_KEY 为 "shiori-panel"（wire 命名空间 "shiori"）；禁用 # 私有成员兼容 Cordis shadow proxy；仅 owner peer 可调；RemoteError details 必为对象。
src/plugin/tool-schemas.mjs: F:模型工具输出契约（对齐 0.7 事务回执） | R:code:src/host/tools.mjs,code:src/sparks/tools.mjs | A:TOOL_OUTPUT_SCHEMAS | S:未提交回执须显式 generation:null 保 lossless JSON；新增回执字段须同步工具与测试（shiori07-receipt-output-schema.test.mjs）。
src/plugin/panel-v07.mjs: F:0.7 七项可信面板端点实现 | R:code:src/host/panel-trust.mjs,code:src/core/conflict-merge.mjs,code:src/semantic/index.mjs | A:PANEL_V07_METHODS,validatePanelV07Payload | S:闭合校验且中文提示不漏裸字段名；expectedRev 允许 null；manual-merge 必带 manualBody。
src/plugin/management.mjs: F:面板业务门面 | R:code:src/plugin/protocol.mjs,code:src/plugin/group-adjustment.mjs,code:src/plugin/controller.mjs | A:getMemoryView,previewPlan,executePlan,destroyData | S:纯 {cardRef} 跨卡只读预览挂出 l1.indexPreview（仍拒 includeDirectory:true）；executeTool 对 soul_update/core_write/group_manage/spark 写校验 cardRef；管理面与 resolveCard 在默认模式实时复核 evaluateLiveDshGrant；destroyData 仅限 owner 且精确匹配 dataRoot，绝不删 stateRoot。
src/host/access-policy.mjs: F:公共访问策略与权限矩阵 | R:code:src/storage/binding-store.mjs,code:src/host/dsh-access.mjs | A:evaluateAccessPolicy,evaluateGrantForContext,createHostAdminAuthority,assertVerifiedAdmin | S:manage 永不经普通 authorize 放行；子代理仅可 read/search 显式 public Topic；管理证明走 WeakSet 禁 JSON 自证。
src/host/dsh-access.mjs: F:DSH 身份边界与工具访问分类 | R:code:src/host/access-policy.mjs,code:src/storage/path-canon.mjs | A:computeLibraryId,resolveDshWorkspace,inspectDshIdentity,authorizeDshAccess,filterTopicsForSubject | S:拒绝伪造 rootSessionId/principal/agent 身份覆盖；子代理与未知身份在列表与搜索前过滤，禁泄私有标题/计数。
src/host/binding.mjs: F:会话绑定与授权管理协调 | R:code:src/storage/binding-store.mjs,code:src/host/access-policy.mjs | A:createBindingPolicy,createBindingAdmin | S:首次绑卡按工作区默认；撤权重授推进 epoch，旧代次操作永不复活。
src/storage/binding-store.mjs: F:物理库共享授权与会话绑定存储 | R:code:src/storage/path-canon.mjs,code:src/storage/lockfile.mjs | A:createBindingStore,mutateGrantsAtomic,normalizeWorkspacePath,isPathWithinBoundary,VALID_HOSTS | S:grants.json 按真实物理 dataRoot 共享；首次共享播种与局部权限修改统一走单锁单次原子 mutateGrantsAtomic；支持 setWorkspaces/clearWorkspaces/onlyIfNonEmptyAndAbsent；拒绝同时传 host 与 workspacePath 的二维撤权；损坏 JSON/UTF-8 fail-closed；无缓存绕过撤权。
src/storage/core-budget.mjs: F:跨宿主共享核心记忆四项预算持久化 | R:code:src/plugin/controller.mjs,code:src/host/antigravity-adapter.mjs,code:antigravity/app-backend.mjs | A:publishCoreBudget,readCoreBudget | S:仅共享 hardCapChars/targetChars/softRatio/hardRatio 于 dataRoot/.shiori-core-budget.json；缺文件回落默认，损坏抛 INVALID_STATE 拒按默认放宽。
src/storage/fsutil.mjs: F:原子落盘与 UTF-8 校验原语 | R:code:src/storage/store.mjs,code:src/storage/core-budget.mjs | A:atomicReplace,readFileOrNull,writeFileSynced,decodeUtf8Strict | S:Windows 下 atomicReplace 对 EPERM/EBUSY/EACCES 改名冲突仅对同一临时文件指数退避重试（至多 4 次），不删目标不重放业务。
src/host/antigravity-adapter.mjs: F:Antigravity 宿主适配与运行态 | R:code:src/host/antigravity-reader.mjs,code:src/storage/core-budget.mjs,code:src/plugin/tool-surface.mjs,code:src/host/read-context.mjs,code:src/storage/conflict-store.mjs | A:createAntigravityAdapter,extractHookContext,extractMcpContext,assertCleanToolArgs | S:禁中途换卡；多根工作区委托 bindingPolicy 仅在全部根一致授权同卡时放行；缺策略默认拒私有；按闭合键白名单与禁键拦截身份/路径/作用域伪造；并发授权变更统一回报 authorization-changed；只读为默认，受控写按共享预算重建服务并沿 editSession 保留编辑基准、记录 createdByHost="Antigravity" 与工具意图哈希；PreInvocation 稳态零重注（仅增量注入变更的 Core/Spark），仅在首注、撤权重授或压缩（compact/transcript CHECKPOINT）时全量重注锁存人设。
src/host/antigravity-reader.mjs: F:Antigravity 只读库读取器 | R:code:src/host/antigravity-adapter.mjs | A:createAntigravityReader | S:只读不建席位，提供 inspectMeta 推导 libraryId。
antigravity/hook.mjs: F:Antigravity 生命周期钩子入口与本地配置解析 | R:code:antigravity/hooks.json,code:src/host/antigravity-adapter.mjs | A:runHookStdin,loadPolicyFromEnv,createHookRuntimeFromEnv,readAntigravityConfig,resolveRuntimeSettings,sparkBudgetSettings,resolveConfigPath,resolveSuggestedDataRoot | S:stdout 严格仅输出单个 JSON 对象；支持 shiori-antigravity.json 回退并在 .shiori-binding 存在时自动挂载真实授权策略，缺策略输出 {}；sparkBudgetSettings 有界夹取种子/关联/字数上限传给 PreInvocation。
antigravity/server.mjs: F:Antigravity stdio MCP 服务与 MCP App 协议入口 | R:code:antigravity/mcp_config.json,code:antigravity/app-backend.mjs,code:antigravity/panel.html,code:src/host/antigravity-adapter.mjs | A:createMcpHandler,createServerAdapterFromEnv,createStandaloneMcpRuntime,startMcpServer | S:默认只读；SHIORI_WRITE_MODE=controlled 先走 0.6 版本守卫再接入 .shiori-tx；跨热重载共享 editSession 保留编辑基准；挂载 appBackend 时按 SEP-1865 暴露 ui://shiori/panel.html、shiori_open_panel（aux_pane/global）与仅 UI 可见的 shiori_app_rpc。
antigravity/app-backend.mjs: F:Antigravity MCP App 独立管理面板后端 | R:code:antigravity/server.mjs,code:antigravity/hook.mjs,code:src/storage/version-guard.mjs,code:src/storage/core-budget.mjs,code:src/storage/binding-store.mjs,code:src/storage/conflict-store.mjs | A:createAppBackend | S:首次引导与设置页支持只读 discoverLibraries 发现本机 DSH 候选库；initLibrary 强检只读、持 .shiori-lock 排他建清单并拒绝覆写已有 v07 库；getSnapshot 校正过期 scopeId 防幽灵卡、按 DSH 规则对齐闪回分簇、遇损坏文件显式报 sparksError/sharingError/loadState=error；默认人设写入校验目标卡存在；linkSpark/unlinkSpark 强制 expectedRevision；saveSettings 全分支校验 expectedLibraryId 且先写库后写配置；createPersona 失败回滚；resolveConflict 支持崩溃恢复幂等。
antigravity/panel.html: F:Antigravity 原生 MCP App 自包含单文件管理面板 | R:code:antigravity/server.mjs,code:antigravity/app-backend.mjs,code:client/index.js,code:test/plugin/spark-map.test.mjs | A:SEP-1865 postMessage 桥与 11 页管理界面 | S:必须保持 LF 换行；零外部依赖、零 innerHTML/eval/localStorage，满足严苛 CSP；与 client/index.js 共用同一份 sparkMap 与 SHIORI_ICON_URL；全表单与冲突手动合并草稿按 (libraryId, scopeId, baseRevision) 隔离防漂移覆盖；支持 480px aux_pane 与全屏 global 自适应及 4 组合亮暗色主题隔离。
src/host/panel-trust.mjs: F:五类面板入口可信守门 | R:code:src/plugin/panel-v07.mjs | A:PANEL_ENTRY_KINDS,FORBIDDEN_MODEL_ADMIN_ACTIONS,evaluatePanelTrust,buildHostCapabilities,verifyLivePanelAccess | S:未知入口/宿主与非法 expectedAuthGen 一律 fail-closed；historical-receipt 不授当前权；冲突发现不依赖桌面通知。
src/host/write-coordinator.mjs: F:统一写权协调（短事务/座位回退） | R:code:src/storage/lockfile.mjs,code:src/storage/tx-coordinator.mjs,code:src/host/seat.mjs | A:createWriteCoordinator,DEFAULT_WRITE_MODE,WRITE_COORD_UNAVAILABLE_CODE | S:默认 transaction 模式与 tx-coordinator 共用 .shiori-tx/state.json；已有 .shiori-tx 丢失/损坏 state.json（含重启后）或存在 recovery-incomplete.json 一律 fail-closed；runTransaction 遇存活写者正常 committing 窗口时等 .shiori-lock 后锁内复核；同步读含 Windows EPERM/EBUSY 短重试。
src/storage/lockfile.mjs: F:跨进程文件锁与多锁 ALS 重入栈 | R:code:src/storage/store.mjs,code:src/host/write-coordinator.mjs,code:src/sparks/store.mjs | A:withLock,holdsLock,inspectExternalHolder | S:支持不同锁路径嵌套重入；同路径非栈顶重入拒死锁；解锁按栈逆序释放。
src/storage/tx-coordinator.mjs: F:跨进程短事务协调与回执 | R:code:src/storage/journal.mjs,code:src/storage/lockfile.mjs,code:src/storage/path-canon.mjs | A:createTxCoordinator,TX_DIR_NAME,TX_STATE_FILE,TX_MARKER_FILE | S:协调目录固定于物理 dataRoot/.shiori-tx；状态与回执异常即拒写；同号异参抛 OPERATION_CONFLICT。
src/storage/store.mjs: F:跨文件记忆事务提交 | R:code:src/storage/journal.mjs,code:src/storage/lockfile.mjs,code:src/storage/paths.mjs | A:createFileStore | S:重试保留 operationId；发现外部改写停止覆盖式回滚；勿手改运行中 journal/staging。
src/service/tx-receipt.mjs: F:事务回执状态持久化 | R:code:src/storage/tx-coordinator.mjs | A:createTxReceiptStore,TX_RECEIPT_STATUSES,isCommittedReceiptStatus | S:区分已提交状态与刷新失败状态，防重复提交。
src/host/edit-baseline.mjs: F:编辑基准摘要追踪 | R:code:src/service/index.mjs,code:src/host/tools.mjs | A:createEditBaselineTracker,BASELINE_REQUIRED | S:禁止写工具临时读最新版本给旧全文盖章；缺基准拒写。
src/host/undo-guard.mjs: F:跨端撤销版本守卫 | R:code:src/storage/store.mjs | A:createUndoGuard,UNDO_RECORD_DIR_NAME,UNDO_RECORD_SCHEMA | S:撤销前复核当前版本，禁覆盖他人后续改动；账本在 .shiori-undo。
src/host/visible-refresh.mjs: F:常驻可见文本刷新判定与防漏检 | R:code:src/plugin/controller.mjs,code:src/core/conflict-merge.mjs | A:digestVisibleProjection,evaluateVisibleRefresh,assertNoCandidateInPrompt,projectResidentPrompt | S:仅最终可见文本变化才刷新；严禁候选正文进入常驻提示词。
src/core/conflict-merge.mjs: F:三方段落合并与五种裁决纯函数 | R:code:src/storage/conflict-store.mjs,code:src/service/conflict-pipeline.mjs | A:mergeThreeWay,resolveConflict | S:persona 任何不同并发修改均冲突建议冻结；append 只去重完整段落；对齐不明禁猜。
src/storage/conflict-store.mjs: F:冲突候选与人设冻结持久化 | R:code:src/core/conflict-merge.mjs,code:src/storage/lockfile.mjs | A:createConflictStore,PERSONA_FROZEN,CONFLICT_DIR_NAME | S:候选与冻结标记同原子写入 .shiori-conflicts/scopes/<scopeId>/state.json；未决人设候选与 frozen 须一一对应否则 fail-closed。
src/service/conflict-pipeline.mjs: F:冲突管线辅助与内存适配器 | R:code:src/core/conflict-merge.mjs,code:src/service/index.mjs | A:createInMemoryConflictStore,chooseMergeMode,conflictHint | S:鸭子类型兼容 conflict-store.mjs；人设详情读取须显式可信管理权限。
src/host/instance-context.mjs: F:多实例身份与存储来源脱敏 | R:code:src/storage/path-canon.mjs | A:createInstanceIdentity,logicalSessionKey | S:进程级随机熵保重启不复用；Web 多标签共享 instanceId 区分 channelId；返回值不透裸路径。
src/storage/task-lease-store.mjs: F:后台任务递增任期租约账本 | R:code:src/storage/lockfile.mjs,code:src/storage/path-canon.mjs | A:createTaskLeaseStore,TASK_TYPES,DEFAULT_LEASE_TTL_MS,STALE_TERM,LEASE_UNAVAILABLE | S:落在 .shiori-bg-leases/state.json；时钟非法/回退或损坏即 fail-closed；timeline 仅记脱敏 instance 摘要。
src/service/background-runner.mjs: F:后台任务领取与任期护栏编排 | R:code:src/storage/task-lease-store.mjs,code:src/forgetting/auto.mjs | A:createLeaseGuardChecker,createInMemoryTaskLeaseStore,isLeaseGuardError | S:护栏回调须严格返回 === true；旧任期禁续约或提交；不触发生成式模型。
src/storage/version-guard.mjs: F:库格式版本与升级副本守卫 | R:code:src/host/seat.mjs,code:src/storage/path-canon.mjs | A:inspectLibrary,upgradeLibraryCopy,createVersionGuard,LIBRARY_FORMAT_VERSION | S:.shiori-library.json 为 format v2；inspectLibrary 对并发清单发布窗口短退避防冷启动误判 unknown-content；识别含 persona/ 与 models/ 在内的 0.6 布局并对未知顶层 fail-closed（LIBRARY_STATE_UNKNOWN）；在 .shiori-seats 放高优先级哨兵降低 0.6 误写风险；禁覆盖唯一源库。
src/storage/groups.mjs: F:专题分组持久化 | R:code:src/storage/lockfile.mjs,code:src/core/groups.mjs | A:readGroups,writeGroups,ensureGroupsFile,deleteGroup | S:写路径持锁内核验 dataRoot/.shiori-tx 状态与恢复标记 fail-closed；readGroups 无锁原子快照读（含 Windows 瞬时 IO 重试）。
src/timeline/index.mjs: F:最近变更时间线双源只读归并 | R:code:src/storage/journal.mjs,code:src/sparks/store.mjs,code:src/plugin/management.mjs | A:createTimelineReader | S:按时间倒序合并 journal 与 spark 操作账并去重；真实 core 写入 journal 缺失 key 时归一化为 CORE 不静默丢弃。
src/service/index.mjs: F:核心/专题/人设业务服务与受控事务入口 | R:code:src/storage/store.mjs,code:src/service/tx-receipt.mjs,code:src/host/edit-baseline.mjs,code:src/storage/conflict-store.mjs | A:createShioriService | S:支持 captureCommittedBaseline 与可信宿主 getToolIntent 推导 intentHash 识别重试回放；topic_create 按 createdByHost 记录真实宿主来源。
src/semantic/daemon/protocol.mjs: F:向量守护进程签名与帧协议 | R:code:src/semantic/daemon/server.mjs,code:src/semantic/daemon/client.mjs | A:normalizeConfig,runnerConfig,modelSignature,compareModelConfigs,isIndexCompatible,createFrameDecoder | S:NDJSON 字节层按 LF 切帧；签名覆盖 model/dims/dtype/pooling/normalize；runnerConfig 仅透传 cacheDir/mirror 且不参与签名与索引兼容性判定；已撤权或归档索引不可命中。
src/semantic/daemon/scheduler.mjs: F:前后台有界推理调度器 | R:code:src/semantic/daemon/server.mjs | A:createScheduler | S:前台优先选空闲槽不抢占在途推理；后台默认排队上限 64 超限抛 QUEUE_FULL。
src/semantic/daemon/server.mjs: F:共享本地向量推理子进程 | R:code:src/semantic/daemon/protocol.mjs,code:src/semantic/daemon/scheduler.mjs | A:serve(CLI entrypoint) | S:仅监听 127.0.0.1；按签名复用；idleGraceMs 默认 120_000；退出前仅撤回自有 token 公告文件。
src/semantic/daemon/client.mjs: F:守护进程发现与长连接客户端 | R:code:src/semantic/daemon/protocol.mjs,code:src/semantic/index.mjs | A:createDaemonEmbeddingProvider | S:锁仅覆盖端点发现/启动；断线只拒在途请求，绝不自动重放推理。
src/sparks/store.mjs: F:闪回卡片持久化与恢复门禁 | R:code:src/storage/lockfile.mjs,code:src/host/write-coordinator.mjs,code:src/sparks/tools.mjs | A:openSparkStore | S:只读打开零建目录（推迟至写路径）；写锁内读取与变更前必查 dataRoot/.shiori-tx 恢复标记及 state.json 完整性与 idle/ready 状态，异常即 fail-closed 拒写。
src/sparks/query-text.mjs: F:语义查询降噪与 192 码点裁剪 | R:code:src/sparks/semantic-recall.mjs,code:src/sparks/match.mjs | A:bodyBlocks,semanticQuery | S:排除引用/围栏/连续日志块（留行内代码与普通引号）；超 192 码点取末两句问句或请求，<=9 字短问可附前句。
src/sparks/budget-recall.mjs: F:150ms 预算内字面+语义召回 | R:code:src/sparks/match.mjs,code:src/sparks/semantic-recall.mjs | A:recallWithBudget,DEFAULT_SEMANTIC_BUDGET_MS | S:超时/断连立刻退回关键词；迟到向量直接丢弃仅通过 onLateSettlement 观测。
src/sparks/delivery-ledger.mjs: F:四态闪回投递去重账本 | R:code:src/sparks/delivery.mjs,code:src/plugin/controller.mjs | A:createDeliveryLedger,DELIVERY_STATES | S:仅首次 confirm 执行写入；异常转 unknown 禁止重试防重复记账。
src/sparks/match.mjs: F:闪回种子与一跳关联匹配 | R:code:src/sparks/delivery.mjs,code:src/sparks/query-text.mjs | A:matchSparks,MAX_SEEDS | S:先过滤已 seen 再截断；literalHitIds 含被截断命中。
src/sparks/semantic-recall.mjs: F:字面优先语义补位合并 | R:code:src/sparks/query-text.mjs,code:src/semantic/index.mjs | A:mergeSemanticRecall,SEMANTIC_SIMILARITY_THRESHOLD | S:底层独立回退常量保持 0.45，产品配置默认 0.60 由调用方传入。
src/core/index-projection.mjs: F:生成常驻专题目录 | R:code:src/core/render.mjs,code:src/service/index.mjs | A:buildIndexProjection | S:主组决定折叠，缺组与冲突保直读；派生目录绝不写回 core.md。
src/plugin/group-adjustment.mjs: F:预览依据的目录修改与撤销 | R:code:src/plugin/management.mjs,code:src/plugin/protocol.mjs,code:src/service/index.mjs | A:directoryForPanel,previewAdjustment,executeAdjustment | S:directoryForPanel 透出专题 version；确认重验绑定/签名/预算；撤销禁覆盖后增成员或正文编辑。
src/organize/suggestions.mjs: F:可解释专题整理建议 | R:code:src/core/index-projection.mjs,code:src/forgetting/topic-temperature.mjs | A:reviewDirectory,semanticGroupIdeas | S:语义补充仅显式请求，禁写闪回索引或自动归组；近 30 天读 >=3 次排除收纳。
src/forgetting/auto.mjs: F:可逆自动冷却调度 | R:code:src/forgetting/executor.mjs,code:src/forgetting/params.mjs,code:src/service/background-runner.mjs | A:createAutoEngine | S:手动归档不自动恢复；保存参数不触发评估；实时探测 readonlyGuard 不可写时 evaluate 走纯只读零落盘（不写租约与 auto-organize.json）；仅归档/恢复不改正文。
client/index.js: F:DSH 0.7 管理面板（.si-v07） | R:code:client/shiori.css,code:src/plugin/client-rpc.mjs,code:src/plugin/panel-v07.mjs,code:antigravity/panel.html,code:test/plugin/spark-map.test.mjs | A:ModuleLoader,Typert | S:plugins.bundle.config 默认槽位直出 0.7 面板；对接 RPC 服务键 shiori-panel；与 antigravity/panel.html 共用同一份 sparkMap 与 SHIORI_ICON_URL；按 (libraryId, personaId) 独立保存草稿/baseRevision/cardRef 且保存中禁重入点按；整页加载、重查与专题详情强检活跃范围与绑定一致性；切对话/改默认卡自动重载并保草稿；保持 4 组合亮暗色主题作用域隔离；卸载清定时器与侧栏槽位。
scripts/verify-package.mjs: F:DSH 与 Antigravity 双交付包及隐私校验 | R:code:package.json,code:antigravity/plugin.json,code:test/plugin/package.test.mjs | A:checkAntigravityPackage,checkAntigravityImports,checkReleasePrivacy,runChecks | S:校验 files 白名单、相对 import 闭包与打包隐私（含双反斜杠 Windows 路径与 PEM 私钥头）。
```

## 5. 红线与最短验证命令

**严禁事项**：

- 禁止模型载荷决定 `scope`、`ownerId`、`libraryId`、根目录或管理员身份。
- 禁止静默截断、静默夹取、跳过基准盲写或伪造 `expectedAuthGen`。
- 禁止绕过协调器/存储直接覆盖 `.shiori-tx`、`.shiori-conflicts`、`.shiori-bg-leases`、`journal` 或 `staging`。
- 禁止让候选正文进入常驻提示词，或让 `defer` 解除人设冻结。
- 禁止把刷新失败合并报成提交失败，或把未确认投递记成 `confirmed`。
- 禁止单独改动 `package.json` `version` 而不与 `CHANGELOG.md` 最新 `### vX.Y.Z` 标题同步（`test/plugin/package.test.mjs` 强校验）。

**最短验证命令**：

```bash
node scripts/verify-upgrade-07.mjs   # 0.6 -> 0.7 升级、断点续跑与回退演练（旧 0.5.3 对照为 scripts/verify-upgrade.mjs）
npm run verify:package               # 导出面、双交付包结构与隐私校验
npm test                             # 全套开发测试（留意汇总 main 与 serial-pool）
npm run test:release                 # 发版前完整验证
```

定向子集：`npm run test:p5`（插件/协议/装配）、`npm run test:p4`（forgetting）、`npm run test:p3`（organize）、`npm run test:integration`（service + integration）、`npm run test:p1`（runtime/completion/acceptance）。

## 6. 五份主文档维护约定

- `README.md`：快速简介、文档跳转与最新大版本（0.7）摘要；旧版本移入 `CHANGELOG.md`。
- `DESIGN.md`：面向开发/维护者的架构、边界与排障手册，保持可读性、忌参数堆砌。
- `AGENTS.md`：面向 Coding Agent 的高密度索引、契约速查与手动 AOCI-CODE FRAS v2。
- `docs/USAGE-GUIDE.md`：面向零基础用户，严禁代码块、参数名、变量名、文件路径、内部术语；含「常见问题（QA）」。
- `CHANGELOG.md`：完整历史版本与最新大版本分类变更。
