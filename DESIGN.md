# Shiori — 开发者架构设计与维护手册

本文面向具备编程背景的开发者与维护者，介绍 **Shiori 0.7** 的整体架构、模块边界、并发事务机制与常见故障排查路径。

阅读建议：想先定位一次故障或修改入口，从第 1 节速查表开始；想理解 0.7 跨宿主、事务与并发设计，依次看第 2～6 节；升级、回退与常见排障见第 7 节。

---

## 1. 从一次修改定位代码

生产代码为纯 ESM `.mjs`、Node `>=24`、无构建步骤。DSH 侧入口是 `index.mjs`，主装配在 `src/plugin/controller.mjs`；Antigravity 原生插件入口在 `antigravity/`。下表按常见维护问题给出最短调用链。

| 维护问题 | 调用链（除 `antigravity/` 与 `client/` 外均相对 `src/`） |
| --- | --- |
| 启动无工具或能力裁剪不对 | `index.mjs` -> `plugin/config.mjs` -> `plugin/controller.mjs` -> `plugin/tool-surface.mjs`（DSH 走 `projectTools`，Antigravity 由 `host/antigravity-adapter.mjs` 调 `projectHostTools`） |
| 双端共享、撤权、核心预算或工作区绑定异常 | `storage/binding-store.mjs` / `storage/core-budget.mjs` -> `host/binding.mjs` -> `host/access-policy.mjs` -> `host/dsh-access.mjs` / `host/antigravity-adapter.mjs` |
| 面板入口越权或旧页面仍可管理 | `host/panel-trust.mjs` -> `plugin/panel-v07.mjs` -> `plugin/client-rpc.mjs` (wire 28) |
| 并发写入被拒、锁超时或崩溃恢复 | `host/write-coordinator.mjs` -> `storage/tx-coordinator.mjs` -> `storage/store.mjs` / `storage/journal.mjs` / `storage/lockfile.mjs` |
| 合并、人设冻结或人工裁决异常 | `core/conflict-merge.mjs` -> `storage/conflict-store.mjs` -> `service/conflict-pipeline.mjs` -> `plugin/panel-v07.mjs` |
| 后台整理重复执行或旧任期写入 | `host/instance-context.mjs` -> `storage/task-lease-store.mjs` -> `service/background-runner.mjs` |
| 闪回超时、阈值不对或投递重复记账 | `sparks/query-text.mjs` -> `sparks/budget-recall.mjs` -> `sparks/semantic-recall.mjs` -> `sparks/delivery-ledger.mjs` |
| 多端向量推理未复用或模型切换 | `semantic/index.mjs` -> `semantic/daemon/client.mjs` -> `semantic/daemon/server.mjs` -> `semantic/daemon/scheduler.mjs` |
| 0.6 -> 0.7 升级或回退保护 | `storage/version-guard.mjs` -> `scripts/verify-upgrade-07.mjs`（旧版 0.5.3 演练仍为 `scripts/verify-upgrade.mjs`） |

---

## 2. 总体架构与双宿主边界

Shiori 0.7 在同一仓库维护公共核心，分别通过 DSH 插件与 Antigravity 原生插件接入两个桌面宿主。共享的事实数据（正文、授权代次、事务状态、冲突账本、后台任期租约）全部收敛在**同一物理 `dataRoot`** 下，避免不同 Profile 因各自持有独立的 `stateRoot` 而产生两套写锁。

```mermaid
flowchart TB
  subgraph DSH["DSH 宿主（Cordis 插件）"]
    IDX["index.mjs"]
    CTRL["plugin/controller.mjs"]
    RPC["plugin/client-rpc.mjs (wire 28)"]
    UI["client/index.js (.si-v07 面板)"]
  end

  subgraph AG["Antigravity 宿主（原生插件）"]
    HOOK["antigravity/hook.mjs"]
    MCP["antigravity/server.mjs (stdio MCP + MCP App)"]
    AGAPP["antigravity/panel.html + app-backend.mjs"]
    ADAPT["host/antigravity-adapter.mjs"]
  end

  subgraph CORE["公共核心与策略"]
    POL["host/access-policy.mjs + host/binding.mjs"]
    TRUST["host/panel-trust.mjs"]
    TOOLS["plugin/tool-surface.mjs"]
    MERGE["core/conflict-merge.mjs + conflict-pipeline.mjs"]
  end

  subgraph DATA["物理 dataRoot（共享事实源）"]
    TX[".shiori-tx/（短事务状态与回执）"]
    BIND["grants.json / 绑定存储"]
    CONF[".shiori-conflicts/（候选与冻结）"]
    LEASE[".shiori-bg-leases/（任务任期）"]
    VER[".shiori-library.json（format v2）"]
  end

  DAEMON["semantic/daemon/server.mjs（按模型签名共享）"]

  IDX --> CTRL --> RPC --> UI
  HOOK --> ADAPT
  MCP --> ADAPT
  CTRL --> POL & TRUST & TOOLS & MERGE
  ADAPT --> POL & TOOLS
  POL --> BIND
  CTRL --> TX & CONF & LEASE & VER
  ADAPT --> TX & CONF
  CTRL --> DAEMON
  ADAPT -.按需.-> DAEMON
```

### 2.1 四层记忆与双根隔离

| 层级 | 作用 | 物理落盘（相对 `dataRoot`） | 进入上下文方式 |
| --- | --- | --- | --- |
| L0 Persona | 身份、性格与说话规则 | `persona/<scopeId>.md` | 每轮常驻开头；默认上限 12000 字符（可配至 60000） |
| L1 Core + 索引 | 稳定事实与派生专题目录 | `scopes/<scopeId>/core.md` | 每轮常驻；目录由渲染层生成，绝不写回正文 |
| L2 Spark | 原子事实、梗与昵称 | `sparks/scopes/<scopeId>/sparks.json` | 命中触发词或语义补位后按附件投递 |
| L3 Topic | 长篇档案与项目笔记 | `scopes/<scopeId>/topics/<key>.md` | 常驻仅占一行索引，模型按需读取全文 |

两个根目录职责严格分离：

- **`dataRoot`**（默认 `<DSH_HOME>/shiori-data`）：持久化记忆正文、人设、授权、事务日志、冲突账本、任务租约、本地模型缓存。
- **`stateRoot`**（默认 `<DSH_HOME>/shiori-state`）：工具幂等账、L2 扫描与投递账、合法投影、水位采样、整理计划、建议忽略指纹与句向量索引。

经 `path-canon` 解析真实链接（覆盖 Windows 大小写与 Junction）后，两根路径不得相同或互相嵌套。

核心记忆预算由 DSH 的生效配置提供。可写的 active 实例在 transaction 模式启动完成前，通过写协调器原子发布 `dataRoot/.shiori-core-budget.json`。仅保存硬顶、目标字数和两个水位比例。面板读写、专题变更、冲突裁决及 MCP 工具按目标库读取。MCP 若发现预算更新，重建服务并保留编辑基准。占用按含专题目录的完整投影计算。缺文件时使用原默认值，数据无效时拒绝按默认预算写入，重载 DSH 可重新发布。

### 2.2 工具表面与宿主裁剪

工具声明保持三档基线：**完整 `full` 19 个、标准 `standard` 12 个、精简 `lite` 10 个**。`src/plugin/tool-surface.mjs` 的 `projectHostTools` 在三档基线上再做确定性裁剪，并输出每个被裁工具的原因：

- **写能力关闭**：只保留 `soul_read`、`memory_read`、`memory_search`、`memory_list_topics`、`spark_read`、`spark_graph`。
- **子代理角色**：仅保留公开读工具 `memory_read`、`memory_search`，且后端仍强制只放行显式 `visibility: "public"` 的 Topic。
- **Antigravity 禁表**：永久剔除 `group_manage`、`spark_forget`、`switch_persona`、`persona_switch`、`authorize`、`grant_access`、`revoke_access`、`resolve_conflict`。
- **人设冻结**：当卡处于冲突冻结态时裁剪 `soul_update`。

---

## 3. 双宿主适配、工作区绑定与授权代次

### 3.1 Antigravity 原生插件形态与零 DSH 独立运行

`antigravity/` 目录提供完整原生插件清单，支持与 DSH 双端互通，也支持仅安装 Antigravity 时独立运行：

- `plugin.json`：声明插件 `shiori`（版本字段为 `0.7.0`），提供生命周期钩子、stdio MCP 与原生 MCP App 管理面板。
- `hooks.json` / `hook.mjs`：挂载 `SessionStart` 与 `PreInvocation`，从 stdin 读取宿主 JSON，stdout 严格输出单个 JSON 对象（`{}` 或 `{ injectSteps: [...] }`）。配置解析优先级为环境变量 > 本地配置文件 `shiori-antigravity.json`（位于 `SHIORI_AG_CONFIG`、`PLUGIN_DATA` 或插件目录），并通过 `sparkBudgetSettings` 将每轮闪回预算（种子数、关联数、字数上限）有界透传至钩子；当 `<dataRoot>/.shiori-binding/` 存在时自动挂载真实 `createBindingStore` / `createBindingPolicy`，缺策略或凭据时 fail-closed 输出 `{}`。由于 Antigravity 的 `injectSteps` 会累积进对话轨迹，`SessionStart` 一次性注入 L0 人设与 L1 核心后，`PreInvocation` 正常轮次在未变更时返回 `{}`（不重复注入人设或未改动的核心，保护前缀 KV 缓存并防止上下文膨胀），仅在 L1 核心变更或命中 L2 Spark 时增量注入，并在 `lifecycle==="compact"` 或 `transcriptPath` 出现新 `CHECKPOINT` 压缩记录时按锁存人设重注完整基线。
- `mcp_config.json` / `server.mjs`：以 stdio JSON-RPC 2.0 提供工具与 MCP App 服务。无独立面板后端时缺省为只读模式；显式配置 `SHIORI_WRITE_MODE=controlled`（或在独立面板中初始化启用）时，先经 `version-guard.mjs` 的 `inspectLibrary` 拦截未升级 0.6 库（抛 `UPGRADE_REQUIRED`），再装配短事务写协调器，锁与状态统一收敛在 `<dataRoot>/.shiori-tx/` 与 `<dataRoot>/.shiori-lock`（依托 `src/storage/lockfile.mjs` 的多锁路径 `AsyncLocalStorage` 重入栈避免嵌套死等；`.shiori-ag-tx` 仅保留空目录兼容旧诊断，不再用于持锁）。独立运行与热重载期间共享同一 `editSession`，确保跨重载保留编辑基准；在 Antigravity 端创建专题时正确记录来源宿主 `createdByHost: "Antigravity"`。
- `app-backend.mjs` / `panel.html`：遵循 SEP-1865 MCP Apps 与 Antigravity UI 扩展协议暴露 `ui://shiori/panel.html`（MIME `text/html;profile=mcp-app`）、入口工具 `shiori_open_panel`（挂载 `aux_pane` 侧边栏与 `global` 左侧全局栏，标题「Shiori 记忆」），以及声明 `visibility: ["app"]` 对模型完全不可见的管理通道 `shiori_app_rpc`。面板为单文件自包含 HTML（零外部资源、零 `innerHTML`/`eval`/`localStorage`，兼容严苛 CSP），首次引导提供「接入已有库」（经 `discoverLibraries` 只读探测本机已知 DSH 目录下的 0.7 与 0.6 候选库）与「新建独立库」（持 `.shiori-lock` 锁并排他发布 `.shiori-library.json`，禁止只读模式调用或覆写已有 0.7 库授权）两条路径，并支持 0.6 副本复制升级、全量记忆/人设/闪回/冲突/授权/设置管理及实时适配器热重载；闪回图谱复用与 DSH 相同的实体归一、别名表与单卡覆写分簇规则，跨库切卡时自动校正失效 `scopeId` 并在保存默认人设时校验目标卡存在性；遇到损坏文件显式暴露错误态而不伪装为空数据，建卡失败自动回滚并支持冲突裁决崩溃恢复幂等。

### 3.2 工作区绑定与 `authGen` 撤权机制

跨宿主授权与会话绑定由 `src/storage/binding-store.mjs`、`src/host/binding.mjs` 与 `src/host/access-policy.mjs` 协同实现：

- **库标识**：DSH 侧 `computeLibraryId` 与 Antigravity 侧 `inspectMeta` 均对真实 `dataRoot` 做 `SHA-256`，跨宿主核对是否指向同一物理库。
- **工作区四态**：统一归一化为 `single`、`multi`、`none` 或 `unknown`。仅明确无目录时使用 `none` 并回落宿主全局默认人设（初装为空白）；多根工作区（`multi`）委托 `bindingPolicy` 逐根核验，仅当全部根目录一致映射到同一已授权人设卡时放行，含未映射目录或映射冲突一律拒绝；路径歧义、别名冲突或缺失时归为 `unknown`，拒绝私有访问。
- **权限矩阵**：主代理按持久化绑定与实时授权判断；子代理与未知身份禁止注入、私有读、写入和裁决，只可读取或搜索明确标为 `public` 的 Topic；`manage` 动作永不通过普通会话 `authorize` 放行。
- **授权代次（`authGen` / `epoch`）与原子变更**：每次撤权与重授都会推进单调递增的代次整数。首次共享播种与局部权限修改统一经 `binding-store.mjs` 的单锁单次原子写入（`mutateGrantsAtomic`）完成，避免并发撤权被覆盖或中途失败留下半成品授权表，且局部权限变更仅影响明确指定的宿主或工作区范围。读写请求、延迟队列以及 DSH 生产默认管理面 RPC（含跨卡 `cardRef` 预览）均实时核验授权状态与代次，撤权立即阻断后续私有读写与注入，旧代次操作即使在重授后也不会复活。
- **防伪造约束**：`access-policy.mjs`、`dsh-access.mjs` 与 `antigravity-adapter.mjs` 会按闭合参数白名单（`allowedKeysFor`）拦截未知键与身份/作用域/路径伪造字段（如 `scopeId`、`personaId`、`ownerId`、`rootSessionId`、`isAdmin` 等）；管理能力使用闭包 `WeakSet` 签发，无法通过 JSON 字段自证。写入中途若授权发生变化，统一返回 `"authorization-changed"` 原因并拒写。
- **换卡差异**：DSH 保留会话切卡能力；Antigravity 在界面和 `antigravity-adapter.mjs` 后端同时禁用已有对话中途换卡。同会话内的系统提示词与压缩恢复注入始终沿用锁存人设（`new-session-only`），受控写模式下模型工具 `soul_read` 与 DSH 一致读取最新磁盘人设以捕获编辑基准。

---

## 4. 可信管理面板、wire 28 与主题隔离

### 4.1 五类面板入口守门

`src/host/panel-trust.mjs` 将所有访问来源归纳为五类，默认 fail-closed：

| 入口类型 (`entry`) | 权限结论 | 关键约束 |
| --- | --- | --- |
| `full-page` | `PUBLIC_ONLY` | 完整页面默认仅展示公开内容，不接触私人正文或管理能力 |
| `session-sidebar` | `PUBLIC_ONLY` | 即使携带会话信息，也不会因此获得私人管理权 |
| `model-tool` | `FORBIDDEN` | 硬性禁止授权、撤权、裁决人设冲突、导库、跨卡管理与销毁数据 |
| `historical-receipt` | `HISTORICAL_RECEIPT` | 只还原生成当时的状态快照，绝不授予当前访问权限 |
| `dsh-admin` | 核验后 `VERIFIED_ADMIN` | 仅限 DSH 宿主，须通过 owner 身份或可信证明，并实时复核撤权与 `expectedAuthGen` |

`verifyLivePanelAccess` 在每次打开或执行管理操作时重新向策略层核对当前授权与代次；授权过期时返回 `AUTH_STALE`，已撤权返回 `ACCESS_REVOKED`。DSH 插件详情默认槽位（`plugins.bundle.config`）直接渲染 0.7 管理面板；整页加载、整理建议重查与专题详情读取均核对活跃人设与目录绑定一致性，所有编辑器草稿按记忆库、人设、目标对象与基线版本分桶隔离，人设/核心/分组/闪回写入统一携带打开时的 `cardRef` 或 `expectedBinding` 交由服务端防跨卡错写；跨卡只读预览通过纯 `{ cardRef }` 返回的 `l1.indexPreview` 与目标卡图谱实现，不放开 `includeDirectory: true` 写通道。

### 4.2 wire 28 管理 RPC

`src/plugin/client-rpc.mjs`（`CONTRACT_METHODS`，Cordis 服务键 `shiori-panel`，wire 命名空间 `shiori`，兼容 DSH `0.2.1-rc.2` – `0.4.x`）与 `src/plugin/protocol.mjs`（`MANAGEMENT_METHODS`）共同冻结 **28 个管理 RPC**，在原有 21 个方法后追加 `src/plugin/panel-v07.mjs` 提供的 7 项 0.7 接口：

| 新增端点 | 用途 | 闭合校验要点 |
| --- | --- | --- |
| `getPanelContext` | 返回入口可信裁决、宿主能力投影与限制提示 | 严格枚举 `entry`，校验 `expectedAuthGen` 范围 |
| `listConflicts` | 按作用域、类型、状态列出冲突摘要 | 摘要脱敏，不直接泄漏未授权正文 |
| `resolveConflict` | 执行五种冲突裁决并校验版本与幂等号 | 必带 `operationId` 与 `expectedRev`；`manual-merge` 必带 `manualBody` |
| `getSharingOverview` | 获取各人设卡在宿主和工作区上的授权总览 | 可选 `workspacePath` 过滤 |
| `updateSharingAccess` | 首次共享勾选、按工作区停用/恢复授权、设置默认卡 | 支持 `onboarding-share`、`toggle-grant`、`set-default` 三分支 |
| `mutateSparkLink` | 执行闪回单条连线、断连与撤销上次连线 | 支持 `link`、`unlink`、`undo`，带版本与幂等保护 |
| `getRecallDiagnostics` | 分页返回大白话召回诊断、投递记录与模型切换评估 | 限制 `days` 在 1～90、`pageSize` 在 1～50 |

所有 `panel-v07.mjs` 入参均执行闭合键校验，拒绝未知键并向用户返回中文可读错误，不将裸工程字段名直接暴露给普通用户。

### 4.3 双端 4 组合亮暗色主题隔离与同源闪回图谱

DSH 面板（`client/index.js`）与 Antigravity 原生 MCP App 面板（`antigravity/panel.html`）均将全部样式限定在 `.si-v07.si-theme-scope` 作用域内，通过显式 `data-theme="light"` 与 `data-theme="dark"` 定义完整色彩变量，确保无论 DSH 还是 Antigravity 宿主本身处于亮色或暗色，4 种「宿主主题 x 面板主题」组合都能保持独立对比度、表单可读性和状态提示色一致。Antigravity 面板额外适配 `<= 760px` 窄侧边栏（`aux_pane`）自动折叠为紧凑横向导航栏。两端面板内嵌同一份无重叠布局的 `sparkMap` 图谱渲染与交互逻辑（支持拖拽平移、缩放、悬停完整标题提示与复位）及同一份 `SHIORI_ICON_URL` 图标资源。

---

## 5. 短事务写入、崩溃恢复与冲突裁决

### 5.1 短事务写权协调（替代长期写席位）

0.7 通过 `src/host/write-coordinator.mjs` 提供统一写权协调，并通过 `src/plugin/config.mjs` 与 `src/plugin/scope.mjs` 暴露 `writeMode` 配置，支持两种模式：

- **`transaction`（0.7 默认）**：读取、模型思考、等待用户与向量推理期间不持有长期写席位；仅在真正落盘提交时通过 `runTransaction` 短暂获取 `<dataRoot>/.shiori-lock`，提交后立即释放。DSH 侧 `controller.start()` 在默认 `transaction` 模式下会先执行 `createVersionGuard` 核验/初始化 `.shiori-library.json` 与 0.6 占位哨兵，再挂载短事务协调器；`stop()` 与 `destroyData` 会同步停止版本守卫防止哨兵心跳复活已删目录。
- **`seat`（0.6 回退）**：委托 `src/host/seat.mjs` 的长期座位守卫，保留向后回退能力。

短事务状态统一存放在 `<dataRoot>/.shiori-tx/`（`write-coordinator.mjs` 与 `tx-coordinator.mjs` 共用状态格式）：协调目录被文件/链接占用、不可写、既有协调目录缺失或损坏 `state.json`（含重启后）、或存在恢复未完成标记（含 `recovery-incomplete.json`）时，协调器以及 `src/sparks/store.mjs`、`src/storage/groups.mjs` 写入口**一律 fail-closed** 拒写，不触碰正文；并发进程若命中其他存活写者的正常 `committing` 临界窗口，会先等待 `<dataRoot>/.shiori-lock` 释放后再于锁内复核状态。只读打开、只读查询与只读/恢复挂起态的自动评估均保持零落盘。底层 `src/storage/lockfile.mjs` 通过 `AsyncLocalStorage` 维护多锁路径重入栈，支持不同锁目录嵌套加锁并在同路径非栈顶重入时报错防死锁。

配套的写入与恢复原语：

- **编辑基准（`src/host/edit-baseline.mjs`）**：读取、注入、提交后回捕（`captureCommittedBaseline`）或打开编辑时记录内容摘要与目标标识；缺失基准时拒绝盲目覆盖（`BASELINE_REQUIRED`）。
- **两阶段日志与回执（`src/storage/tx-coordinator.mjs` + `src/service/tx-receipt.mjs`）**：`tx-coordinator` 在 `state.json` 维护单调 `seq` 与状态机（`idle` / `committing` / `recovering` / `recovery-incomplete`），回执落在 `.shiori-tx/receipts/`。`service` 支持按可信宿主原始工具意图（`getToolIntent` 推导 `intentHash`）识别同 `operationId` 重试并安全重放（`replayed: true`），异载荷拒绝（`OPERATION_CONFLICT`）；未提交回执显式落 `generation: null` 以满足宿主 lossless JSON 输出校验（对齐 `src/plugin/tool-schemas.mjs`）。
- **原子替换容错（`src/storage/fsutil.mjs`）**：`atomicReplace` 在 Windows 平台遇到并发只读句柄引起的瞬时 `EPERM`/`EBUSY`/`EACCES` 改名冲突时，仅对同一临时文件做有限次指数退避重试，绝不删除目标文件或重放业务写入。
- **提交与刷新分离**：已提交但刷新装配失败时分开回报，避免把刷新异常伪装成写入失败，也避免重试重复落盘。
- **撤销守卫（`src/host/undo-guard.mjs`）**：撤销记录存放在 `.shiori-undo/`，执行撤销前核对目标当前版本，防止抹掉他人后续改动。

### 5.2 三方合并、人设同事务冻结与五种裁决

`src/core/conflict-merge.mjs` 提供纯函数三方合并与裁决，`src/storage/conflict-store.mjs` 将状态持久化在 `<dataRoot>/.shiori-conflicts/scopes/<scopeId>/state.json`：

| 对象 | 自动合并策略 | 冲突后的行为 |
| --- | --- | --- |
| Topic | 追加模式做完整段落去重；重写模式仅在段落一对一对齐、标题一致且无重叠时合并 | 保留现行与候选，摘要提示存在待审争议 |
| Core | 仅比较原始正文（不含派生索引），独立改动合并后重算容量 | 存在疑义或超容量时另存候选，不产生半次提交 |
| Persona | 仅消除无变化或完全一致的修改；**任何不同并发修改即使分段也交人工** | 候选正文与冻结标记在**同一次原子文件替换**中写入，后续人设写入拒绝 `PERSONA_FROZEN`，不影响其他记忆 |
| Spark | 按卡版本与操作号独立提交 | 同卡版本过期拒绝覆盖 |

五种人工裁决方式：`keep-current`（保留现行）、`accept-proposed`（采用提议）、`reject-both`（仅将争议段还原至基准，保留无关新修改）、`manual` / `manual-merge`（人工合并全文）、`defer`（暂缓处理，**不会解冻人设卡**）。

`src/host/visible-refresh.mjs` 负责基于最终可见常驻文本摘要判断是否真正需要刷新提示词，并提供防泄漏检测，确保候选正文绝不会混入常驻系统提示词。

### 5.3 多实例隔离与后台任务任期租约

- **运行实例与存储来源（`src/host/instance-context.mjs`）**：每次进程启动生成独立 `instanceId`，同进程 Web 多标签共享实例并通过 `tabId` 派生独立 `channelId`。会话存储路径经 `path-canon` 归一后做脱敏哈希为 `storageSourceId`，因此独立存储中的同名会话不会互锁或互相消耗投递名额。
- **递增任期租约（`src/storage/task-lease-store.mjs` + `src/service/background-runner.mjs`）**：覆盖 `organize`、`forgetting`、`temperature`、`index-rebuild` 四类后台任务。账本落在 `<dataRoot>/.shiori-bg-leases/state.json`，每次领取生成严格递增的 `term`（默认租期 `60_000ms`）。到期被其他实例接管后，旧任期的续约与提交均抛出 `STALE_TERM`；状态不明或时钟异常时抛出 `LEASE_UNAVAILABLE`。

---

## 6. Spark 检索、投递账与共享本地向量进程

0.7 对召回链路做了有界化、降噪与跨端资源共享改造：

```mermaid
flowchart LR
  U["本轮用户消息"] --> B["query-text.mjs: 排除引用/围栏/日志块"]
  U --> L["match.mjs: 关键词匹配（正文优先）"]
  B --> Q["semanticQuery: 至多 192 码点"]
  L --> G{"种子已满或超时?"}
  G -- "是" --> LEDGER
  G -- "否" --> D["budget-recall.mjs: 150ms 总预算"]
  D --> DM["semantic/daemon: 共享推理进程"]
  DM -- "成功且 >= 0.60" --> MERGE["合并补位（最多 3 种子 + 2 关联）"]
  DM -- "超时/断连" --> FB["保留纯关键词，丢弃迟到向量"]
  MERGE --> LEDGER["delivery-ledger.mjs: 四态投递账"]
  FB --> LEDGER
```

| 机制 | 关键默认值 / 规则 | 源码位置 |
| --- | --- | --- |
| 默认语义阈值 | `semantic.minSimilarity` 未配置默认 **`0.60`**；显式配置（含 `0.55`）原样保留；底层独立回退常量仍为 **`0.45`** | `src/plugin/config.mjs`、`src/sparks/semantic-recall.mjs` |
| 查询降噪与裁剪 | 排除引用行、围栏代码与连续日志块（保留行内代码与普通引号）；超 192 个 Unicode 码点时在末两句选最后问句/请求，双问或 `<=9` 字短追问可附前句，最终截留至多 **192 码点** | `src/sparks/query-text.mjs` |
| 检索总预算 | `DEFAULT_SEMANTIC_BUDGET_MS = 150` 毫秒（覆盖等待与通信）；超时或中断保留关键词结果，迟到向量直接丢弃且不补投 | `src/sparks/budget-recall.mjs` |
| 四态投递账 | `matched` -> `handed_to_host` -> `confirmed` 或 `unknown`；仅首次 `confirm` 返回生效写入，重复回调幂等不重放，失败转 `unknown` 禁止盲目重试 | `src/sparks/delivery-ledger.mjs` |
| 共享向量守护进程 | 监听 `127.0.0.1` 动态端口，按模型签名（模型、维度、精度、池化、归一化）复用单进程与单份模型；前台优先、后台队列有界（默认 `maxBackgroundQueue = 64`）；最后客户端断开后默认 **`idleGraceMs = 120_000`**（120 秒）自动回收 | `src/semantic/daemon/{protocol,scheduler,server,client}.mjs` |
| 模型加载路径 | 启动子进程与加载模型时均用 `runnerConfig` 保留本地目录和镜像地址。这两个参数不参与模型签名，已有索引可复用。 | `src/semantic/daemon/protocol.mjs` |
| 模型切换提示 | `compareModelConfigs` 比较签名差异，切换模型/维度/精度/池化/归一化时提示会产生额外实例与加载开销 | `src/semantic/daemon/protocol.mjs`、`src/semantic/index.mjs` |

---

## 7. 升级、回退与常见排障

### 7.1 0.6 -> 0.7 升级与回退策略

`src/storage/version-guard.mjs` 维护库格式清单 `<dataRoot>/.shiori-library.json`（`LIBRARY_PRODUCT_VERSION = "0.7"`，`LIBRARY_FORMAT_VERSION = 2`），在识别真实 `0.6` 目录布局（包含 `persona/`、`scopes/`、`sparks/`、`models/` 等）的同时对未知顶层内容保持 fail-closed（`LIBRARY_STATE_UNKNOWN`），并在旧版 `.shiori-seats/` 放置哨兵记录，降低 0.6 误写 0.7 副本的概率。

升级标准路径：

1. 停止所有共用该 `dataRoot` 的 DSH 与 Antigravity 进程，完整备份 `dataRoot`、`stateRoot` 与宿主配置。
2. 先在独立副本执行升级演练：`upgradeLibraryCopy` 生成目标副本并核对数量、可读性与显式偏好保留情况（尤其确认未设 `minSimilarity` 时采用 0.60，显式 `0.55` 不被覆盖）。
3. 验证脚本：
   - `node scripts/verify-upgrade-07.mjs`：0.6 -> 0.7 升级、断点续跑与回退演练脚本。
   - `node scripts/verify-upgrade.mjs`：仓库保留的旧版 0.5.3 对照脚本。

回退能力边界与安全红线：

- **禁止覆盖唯一副本**：回退前必须将 0.7 期间产生的新数据另存独立备份，再让旧版读取升级前保存的 0.6 快照。
- **可保留/不可无损回迁**：常规 Markdown 正文与基础卡片可人工查阅迁回；0.7 新增的授权代次记录、`.shiori-conflicts/` 冲突与冻结账、`.shiori-tx/` 事务回执与 `.shiori-bg-leases/` 任期记录不被 0.6 识别，不能承诺自动无损回迁。

### 7.2 常见故障定位速查

| 现象 | 优先检查 | 处理方向 |
| --- | --- | --- |
| 写入报 `WRITE_COORDINATION_UNAVAILABLE` | `<dataRoot>/.shiori-tx/`、目录权限、`recovery-incomplete.json` | 勿手动重置 `generation`；排除占用或不可写后完成恢复再继续 |
| 人设写入报 `PERSONA_FROZEN` | `<dataRoot>/.shiori-conflicts/scopes/<scopeId>/state.json` | 属预期保护；引导用户在 DSH 面板或 Antigravity 原生面板的「冲突处理」页完成裁决（`defer` 不会解冻） |
| 面板报 `AUTH_STALE` / `ACCESS_REVOKED` | 授权代次 `epoch` 与 `expectedAuthGen` | 旧页面已失效；刷新页面或在 DSH / Antigravity 面板「共享与授权」重新允许 |
| 后台任务报 `STALE_TERM` / `LEASE_UNAVAILABLE` | `<dataRoot>/.shiori-bg-leases/state.json` 与时钟 | 旧执行者被接管或时钟异常；检查系统时间与账本完整性 |
| Antigravity 工具缺失写能力或拒换卡 | `SHIORI_WRITE_MODE`、宿主禁表与 `antigravity-adapter.mjs` | 缺省只读；即使开启受控写仍永久禁用中途换卡与管理类工具 |
| 语义召回退回关键词 | `recallWithBudget` 时序快照、守护进程端点文件与模型签名 | 核对 150ms 预算是否超时、模型是否已下载、维度/精度是否与索引签名一致 |
| `LOCK_BUSY` | `<dataRoot>/.shiori-lock` 与 `<dataRoot>/.shiori-tx/` | 确认持锁进程是否存活；切勿在活动写者存在时强删锁文件 |

### 7.3 已知宿主边界

- **模型工具与用户管理界面隔离**：DSH 管理面板（`dsh-admin`）与 Antigravity 原生 MCP App 用户面板（`visibility: ["app"]` 隐藏通道）均向用户本人开放完整记忆、冲突、授权与设置管理；对话中的模型工具与未认证公开页面仍严格隔离，无法代用户授权、裁决人设冲突或销毁数据。
- **通知非强依赖**：桌面通知在不同宿主与系统环境下可用性不一致，因此冲突发现不依赖系统通知，面板侧栏徽标与列表始终可直接发现。
