# dsh-shiori 使用指南

## 0. 先选一条最短路径

| 我想……               | 去哪里 / 做什么                                            |
| -------------------- | ---------------------------------------------------------- |
| 装上并确认挂载       | §1：桌面端用应用内「添加插件」，CLI 用 `dsh plugin add`；再确认挂载 |
| 让模型真正写记忆     | §2：同时设置 `mode: active` 与 `allowActive: true`，重启   |
| 找到管理面板         | §3：插件管理器 → `dsh-shiori` 详情页；侧边栏入口需额外开关 |
| 让零散事实自动浮回   | §4：打开 `l2.enabled`，重启后观察「投递体检」              |
| 启用模糊语义召回     | §5：切 `local`，下载模型，重建向量                         |
| 让旧专题自动归档     | §6：先开遗忘、重启，`suggest` 观察后再切 `auto`            |
| 知道 19 个工具何时用 | §7：按“读、找、写、整理、闪回”场景选                       |
| 备份或换机器         | §8：两个根一起备份、一起迁移                               |
| 定位故障             | §9：先看概览诊断，再按错误码处理                           |
| 安全清除数据         | §10：先读删除边界，再使用 admin CLI 或面板                 |

---

## 1. 安装、升级与卸载

### 1.1 前置条件

- Node.js `>=24`。
- DSH `>=0.2.1-rc.2 <0.3.0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0`。
- `pnpm` 在 PATH 中；DSH CLI 的插件安装会调用 profile 内的 pnpm。
- 不要同时启用 `dsh-soul-md`：两者提供 9 个同名工具，会触发宿主工具唯一提供者校验。可停用一个，或拆到不同 profile。

### 1.2 从 npm 安装到 DSH profile

```bash
dsh plugin --profile <名称> add dsh-shiori
dsh --profile <名称> --dump-config
```

第二条命令应成功退出，并在组合配置中看到 `- id: shiori` / `name: dsh-shiori`。

**`npm install dsh-shiori` 不等于安装到 DSH。** 单独 npm 安装只是把包放进某个 `node_modules`；只有声明了 `dsh.bundle.patch` 的包经 `dsh plugin add` 进入 profile，才会作为 bundle 挂载。

### 1.3 从本地包安装

```bash
npm pack
dsh plugin --profile <名称> add /绝对路径/dsh-shiori-0.5.1.tgz
```

安装会更新 profile 依赖与 bundle 清单，并把包放入 profile 的 `node_modules`。

### 1.4 桌面端：使用应用内「添加插件」

桌面端优先使用应用自带的插件安装入口：

1. 打开「添加插件」窗口。
2. 在“输入插件的包名、GitHub 仓库地址或本地目录路径”一栏填写 `dsh-shiori`。
3. 展开「引导」，将安装源保持为「npm 官方源」，确认安装。
4. 安装完成后，从插件管理器进入 `dsh-shiori` 详情页，确认插件已加载。

该入口支持 npm 包名（包括 `@作者/插件名` 形式）、GitHub 仓库地址和本地目录路径；**不是只能从插件市场选择，也不是必须安装本地 `.tgz`**。安装后仍需按 §2 启用 `active`，不能把“安装成功”当成“已经会写记忆”。

桌面端升级或重装也优先使用应用内插件管理界面，不要直接套用针对 CLI profile 的 `add` / `remove` 命令。

### 1.5 升级且不丢数据

```bash
# 先完成 §8 备份，再执行
dsh plugin --profile <名称> remove dsh-shiori
dsh plugin --profile <名称> add dsh-shiori
```

然后重启宿主。桌面端应用要**完全退出再启动**，不是关闭窗口。

升级不会主动修改记忆正文。升级后到「概览」确认运行模式、服务状态与诊断；从 0.5.0 升级到 0.5.1 时，特别检查侧边栏入口开关。

### 1.6 普通卸载

```bash
dsh plugin --profile <名称> remove dsh-shiori
```

只移除插件包与挂载，`dataRoot` / `stateRoot` 原样保留。若之后想清除数据，见 §10；不要把“卸载”误当成“删除记忆”。

---

## 2. 配置与启用写入

配置位于 profile 的 `cordis.patch.yml`。先使用最小配置：

```yaml
- id: shiori
  name: dsh-shiori
  config:
    mode: active
    allowActive: true
```

两个根省略时自动解析：

- `dataRoot` → `<DSH_HOME>/shiori-data`
- `stateRoot` → `<DSH_HOME>/shiori-state`
- `DSH_HOME` 未设置时 → `~/.dsh`

两根各自独立补默认值，但解析真实路径后不能相同或互相嵌套。显式配置时使用绝对路径：

```yaml
- id: shiori
  name: dsh-shiori
  config:
    mode: active
    allowActive: true
    dataRoot: 'D:/memory/shiori-data'
    stateRoot: 'D:/memory/shiori-state'
    defaultPersona: main
```

### 2.1 shadow 与 active 的真实区别

| 行为                  | `shadow`（默认）                                    | `active` + `allowActive: true` |
| --------------------- | --------------------------------------------------- | ------------------------------ |
| 19 个模型工具         | 不注册                                              | 注册                           |
| L0/L1 系统提示词注入  | 不注入                                              | 注入                           |
| L2 自动投递           | 不运行                                              | `l2.enabled=true` 时运行       |
| 面板读取              | 仍挂载 RPC；可读状态诊断与 `getTemperatureSettings`，业务数据方法被拒绝 | 可读                           |
| 面板初始化 / 启用入口 | 提供引导                                            | 已启用                         |
| 根目录创建与运行账本  | 仍会发生                                            | 会发生                         |

所以 `shadow` 的含义是“不接管模型记忆”，不是“绝不写盘”。安装后即使保持 shadow，也会创建默认双根和自身运行状态。

### 2.2 哪些改动需要重启

| 改动方式 / 内容              | 生效时机                                                       |
| ---------------------------- | -------------------------------------------------------------- |
| 手改 YAML 后保存             | 重启或重载插件                                                 |
| 面板切换人设                 | 热提交，下一次模型调用生效                                     |
| 面板保存预算、温度等运行参数 | 按各设置页提示提交；预算等 volatile 设置需重载后由运行插件采用 |
| 手改 `persona/*.md`          | 重载或重启，避免绕过版本校验                                   |
| 从 `shadow` 切到 `active`    | 工具与 section 在装配期注册，最稳妥是重启宿主                  |
| 首次开启遗忘自动调度         | 建议重启，确保 pre-step 自动评估钩子完成注册                   |
| 切换 `semantic.provider`     | 重载或重启，不假设只热改字段就替换 provider                    |

“面板显示保存成功”和“运行中的服务已经采用新值”不是同一件事。遇到 `INVALID_STATE` 且 `details.reason=parameters-not-effective`，表示配置已写入但服务端尚未读到，稍后刷新；持续出现时重载插件。

### 2.3 用户常用配置

| 参数                                 | 默认                       | 用途                                         |
| ------------------------------------ | -------------------------- | -------------------------------------------- |
| `mode`                               | `shadow`                   | `active` 才注册模型工具与注入                |
| `allowActive`                        | `false`                    | 启用 active 的显式确认                       |
| `dataRoot` / `stateRoot`             | `null` → 默认双根          | 长期数据 / 可重建状态分离                    |
| `defaultPersona`                     | `null` → `global`          | 默认人设卡                                   |
| `sessionPersonas`                    | `[]`                       | 按 sessionId 绑定人设，优先级最高            |
| `workspacePersonas`                  | `[]`                       | 按工作区最长边界匹配人设                     |
| `ui.sidebarEntry`                    | `false`                    | 是否显示侧边栏“记忆”图标；详情页入口不受影响 |
| `l2.enabled`                         | `false`                    | Spark 自动闪回投递                           |
| `organize.enabled`                   | `false`                    | 整理候选与计划能力的后端开关；当前面板不开放整理合并执行 |
| `forgetting.enabled`                 | `false`                    | 遗忘与专题冷却                               |
| `forgetting.policy.baseHalfLifeDays` | `30`                       | 短期卡片基础半衰期                           |
| `forgetting.policy.maxHalfLifeDays`  | `240`                      | 使用次数加成后的最大半衰期                   |
| `forgetting.policy.archiveScore`     | `0.25`                     | 保持率低于此值进入归档提议                   |
| `semantic.provider`                  | `none`                     | `none` / `local`；`api` 尚未实现             |
| `semantic.minSimilarity`             | `0.55`                     | 语义余弦相似度门槛，越大越严格               |
| `semantic.local.model`               | `Xenova/bge-small-zh-v1.5` | 512 维本地模型                               |
| `semantic.local.dtype`               | `fp32`                     | `fp32` / `fp16` / `q8`                       |
| `semantic.local.cacheDir`            | `""` → `<dataRoot>/models` | 模型缓存；显式值须为合规绝对路径             |
| `semantic.local.mirror`              | `https://hf-mirror.com/`   | 模型下载镜像                                 |

完整类型、约束与默认值见 [DESIGN §4](DESIGN.md#4-参数与配置去哪里查)。`provider: none` 表示不加载 transformers、不下载模型、不做语义网络请求；但安装器仍可能安装包中声明的 optionalDependency，不能把“功能关闭”理解成“依赖一定不存在”。

---

## 3. 面板八标签与五个设置子页

入口：**插件管理器 → `dsh-shiori` 详情页**。侧边栏入口默认关闭，需要时添加：

```yaml
ui:
  sidebarEntry: true
```

| 标签           | 在这里做什么                                           | 写操作                               |
| -------------- | ------------------------------------------------------ | ------------------------------------ |
| **概览**       | 看运行模式、服务状态、能力与语义诊断                   | 只读                                 |
| **专题记忆**   | 浏览、搜索、阅读 L3 专题                               | 只读                                 |
| **专题整理**   | 分析并审阅整理候选；查看遗忘计划、自动冷却、评估与撤销 | 有                                   |
| **闪回**       | 看 Spark 图谱、连线、卡片与命中记录                    | 图谱主要只读，卡片编辑按页面入口操作 |
| **人设与核心** | 预览和编辑 L0 人设卡、L1 核心                          | 有                                   |
| **投递体检**   | 看命中、投递吞吐、重复投递率与诊断                     | 只读                                 |
| **最近变更**   | 按时间倒序查谁改了什么                                 | 只读                                 |
| **设置**       | 调预算、温度、闪回、向量；执行数据清理                 | 有，含危险操作                       |

设置页五个子页：**预算 / 温度 / 闪回卡片 / 向量召回 / 数据与卸载**。

### 3.1 会话与人设

- 先选工作区，再选会话；当前会话始终保留。
- 子代理、归档与空壳会话通常会从列表过滤；当前空壳会话例外保留。
- 面板切人设是热提交，下一次模型调用生效。
- 作用域优先级：`sessionPersonas` > `workspacePersonas`（最长路径边界匹配）> `defaultPersona` > `global`。
- 工作区路径来自宿主 `workingDirectory`；会话中途换目录可能改变作用域。

### 3.2 整理候选与遗忘计划

1. 打开「专题整理」，分析整理候选。
2. 当前 v0.5.1 Web 面板只提供“稍后再说”和“忽略”两种审阅动作，不提供“合并卡片进专题”入口。
3. 后端协议仍保留整理与 `merge-topic` 能力，但当前面板只展示遗忘计划；不要把后端能力当成面板可操作流程。
4. 遗忘与专题归档/恢复计划可在本页预览、执行和撤销。

### 3.3 计划状态

计划状态为 `open`（待执行）、`executed`（已执行）、`superseded`（已作废）。已执行计划不能重复执行；想再次整理需重新分析。计划过期时重新预览，不要绕过 digest 或确认标记。

---

## 4. 启用 L2 闪回

```yaml
l2:
  enabled: true
```

保存并重启。之后每次模型调用前，插件只扫描新加入的、来源为真实用户的消息，不扫描自己的注入块、历史重放或子代理报告。

一轮投递依次经过：

1. **字面种子**：按触发词命中选卡，默认最多 3 张。
2. **语义补位**：字面未满且 `semantic.provider=local` 时，用余弦近邻补召回。
3. **一跳关联**：沿显式 links 与实体标签扩展，默认最多补 2 张；总卡数默认最多 5 张，总字符默认最多 600。
4. **独立附件投递**：先写 pending，再作为 `shiori-sparks` 附件加入历史；宿主确认后才记 accepted / committed。
5. **世代冷却**：同一会话、同一压缩 epoch、同一卡片 revision 只投一次；宿主压缩完成且确证实际创建至少一个上下文块时，epoch 才推进，旧冷却随之失效。失败、零块或缺少块创建证据均不推进。

**为什么触发了却没投递？**

- `l2.enabled` 没开。
- 触发词写法不匹配：不做同义词扩展，也不做词形或语义联想；正文与触发词先做 NFC 归一化和英文大小写折叠，纯 ASCII 单词再按词边界匹配。
- 当前世代已经投过同一张卡。
- 卡片属于另一个人设 scope；Spark 不跨 scope 混投。
- 被卡片数、字符数或实体泛化规则截断。
- 本地语义尚未下载模型或重建索引。

去「投递体检」看命中与投递记录，比盯着聊天记录猜更可靠。**命中表示进入投递包，不代表模型最终采用了它。**

---

## 5. 启用本地语义召回

1. 设置 `semantic.provider: local`。
2. 重载或重启插件。
3. 打开「设置 → 向量召回」，点击下载模型。
4. 下载完成后点击重建向量；历史卡片较多时等待分批完成。
5. 保持 `l2.enabled: true`，否则即使建好索引也不会自动投递。

默认组合：`Xenova/bge-small-zh-v1.5`、512 维、`fp32`；模型体积以实际下载制品为准。模型不随 npm 包发布，首次 embed 若未安装也会尝试下载。默认缓存为 **`<dataRoot>/models`**，不是 stateRoot。

**安装依赖被拦截**时，GUI 可能要求允许 `onnxruntime-node`、`protobufjs`、`sharp` 等安装脚本；CLI 报 `ERR_PNPM_IGNORED_BUILDS` 时，需要按报错在 profile 的 pnpm 配置中允许对应构建，再重试。包名以实际报错为准。

**失败行为**：模型加载或推理失败会报 `SEMANTIC_UNAVAILABLE`，召回退回字面匹配，不阻断对话。下载相关错误会区分依赖缺失、运行时加载失败与用户取消。

**尚未实现**：`semantic.provider: api` 会明确返回 `NOT_IMPLEMENTED`，不会静默假装可用。当前使用 `local` 或 `none`。

---

## 6. 专题温度与自动冷却

### 6.1 先理解四档

| 档位     | 默认温度区间                            | 含义                                   |
| -------- | --------------------------------------- | -------------------------------------- |
| `active` | `T >= 50`（`restoreThreshold`）           | 温度达到恢复线                         |
| `cool`   | `25 <= T < 50`（`coolThreshold` 起）      | 热度下降，进入观察区                   |
| `cold`   | `10 <= T < 25`（内部常量 `coldT=10`）     | 温度较低，但不等同于已归档             |
| `frozen` | `T < 10`                                | 最低温度区间，不表示受保护或长期保留   |

四档由温度数值划分，**不直接决定归档**。专题是否移出 L1 日常索引取决于 `archivedAt` 归档状态。长期保留由 `retention=standing` 控制；`historical` 专题才可进入自动冷却，`frozen` 并不代表不会被归档。

专题有“长期保留”和“有来有去”两种生命周期。温度由稳定性、更新时间与使用热度等输入计算，具体公式和 12 项参数见 [DESIGN](DESIGN.md)。

### 6.2 推荐开启顺序

1. 在「专题整理 → 记忆整理」开启遗忘归档（或配置 `forgetting.enabled: true`）。
2. 重启 DSH，确保自动评估钩子注册。
3. 打开「设置 → 温度」，先查看参数说明和模拟结果。
4. 保持 `suggest`，点击“立即评估”，审阅清单后手动应用。
5. 观察几个周期，确认阈值符合预期，再切到 `auto`。

`forgetting.enabled` 默认 `false`；**开启之后** `autoMode` 的默认值才是 `suggest`。不要把“插件默认 suggest”误解为“自动冷却已经开启”。

### 6.3 三种模式

| 模式      | 行为                                 |
| --------- | ------------------------------------ |
| `off`     | 记账，不评估、不执行                 |
| `suggest` | 评估并给出清单，不自动应用           |
| `auto`    | 在人类轮评估后自动应用符合条件的变更 |

### 6.4 自动执行的硬边界

- 每轮最多 `maxOpsPerRun` 条，默认 20；默认评估间隔为 24 小时。
- 只做 `archive-topic` 与 `unarchive-topic`。
- 不自动拆篇、合并、改写正文、修改 retention、置顶或删组。
- 有 run 账本，可一键撤销。
- 手动归档的专题永不自动恢复。
- 只读宿主不执行 auto，但仍可只读评估。
- 账本损坏、缺少统计起点或系统时钟回拨时熔断，不带着不确定状态继续归档。

---

## 7. 模型侧 19 个工具怎么用

这些工具由模型在 `active` 模式下自主调用。用户可以用自然语言表达“记住……”“找一下……”“把这些整理成专题”，但不需要手工拼 JSON。宿主固定当前 scope，工具参数不接受模型自传 scope。

### 7.1 读与找

| 工具                 | 用途                    | 常用参数                              |
| -------------------- | ----------------------- | ------------------------------------- |
| `soul_read`          | 读当前人设卡与 revision | 无                                    |
| `memory_read`        | 读 L1、专题全文或组成员目录 | `topic?`                              |
| `memory_search`      | 关键词检索专题与卡片         | `query`、`limit?`、`includeArchived?` |
| `memory_list_topics` | 列可见专题与 revision   | 无                                    |
| `spark_read`         | 读一张卡，包括归档卡    | `id`                                  |
| `spark_graph`        | 读图谱概要              | 无                                    |

### 7.2 写人设、核心与专题

| 工具             | 用途                                 | 必填参数                             |
| ---------------- | ------------------------------------ | ------------------------------------ |
| `soul_update`    | 整卡替换人设                         | `content`                            |
| `memory_append`  | 向 core 或已有专题追加日期小块       | `section`、`content`                 |
| `memory_rewrite` | 替换 core 或专题正文                 | `content`                            |
| `core_write`     | 仅替换 core 正文                     | `content`、`expectedRevision`        |
| `topic_create`   | 新建专题                             | `topic`、`title`、`summary`          |
| `topic_append`   | 向已有专题追加                       | `topic`、`section`、`content`        |
| `group_manage`   | 专题分组列表、增改、删除、迁移、修复 | `action`；删除非空组还需 `migrateTo` |

`memory_read` 无参时读 L1；传 topic key 读专题全文；传组 key 时只返回组成员目录，不返回成员正文。`memory_search` 默认包含归档专题，但只返回摘要；`includeArchived=true` 额外加入归档 Spark 冷卡；`limit` 默认 5，范围 1–20。

`memory_append` / `memory_rewrite` 可带 `topic` 定位专题；不带则操作 core。core 正文**不包含派生专题索引**。`core_write` 必须显式传 `expectedRevision`；Spark 写工具可选传；其他人设/核心/专题写工具由服务内部读取 revision 后执行 CAS。写后保留 `operationId` 供幂等重试。

### 7.3 写与管理闪回卡

| 工具             | 用途               | 必填参数                                   |
| ---------------- | ------------------ | ------------------------------------------ |
| `spark_save`     | 保存原子记忆卡     | `title`、`content`、`triggers`、`vitality` |
| `spark_update`   | 修改卡片字段       | `id`、`patch`（至少一个可变更字段）      |
| `spark_forget`   | 归档或被替代       | `id`、`mode`                               |
| `spark_feedback` | 记录卡片确实被使用 | `id`、`used`                               |
| `spark_link`     | 添加一条人工连线   | `id`、`target`                             |
| `spark_unlink`   | 删除一条人工连线   | `id`、`target`                             |

实用建议：

- 一张卡写一个事实，推荐 50–150 字。
- 给 3–5 个自然、不同的唤醒短语；`triggers: []` 表示不靠触发词唤醒。
- `vitality` 用 `evergreen`（常青）或 `ephemeral`（短期）。
- 人工连线默认 `rel: related`，`auto:` 是系统保留前缀，手动 link/unlink 传入会返回 `INVALID_INPUT`。
- `spark_link` / `spark_unlink` 都是单条、幂等操作。
- 保存或更新时，系统只重算**这张卡自己**的自动相似边，不改写其他卡片的人工关系。

除 `group_manage create/update` 外，写工具支持 `operationId` 幂等重试；它不是每次都必须手填，省略时服务端会生成。**重试同一次写入时必须复用同一个值**，否则会被当成新操作。`group_manage create/update` 当前虽接受该参数，但未用于实际写入。

---

## 8. 数据、备份与迁移

### 8.1 两个根分别装什么

以下是主要布局，并非穷举：

```text
<dataRoot>/                       长期业务数据，备份重点
  persona/<scope>.md              人设卡
  scopes/<scope>/core.md          L1 正文
  scopes/<scope>/topics/*.md      L3 专题
  scopes/<scope>/groups.json      专题分组
  sparks/scopes/<scope>/sparks.json  L2 卡片与操作账
  journal/                         Core / Topic 事务日志
  staging/                        事务暂存
  state/current.json              当前提交 generation
  .shiori-seats/                   多宿主座位
  models/                         本地模型缓存

<stateRoot>/                      可重建运行状态，完整恢复现场也要备份
  tool-ops/<scopeHex>.json         工具幂等重放账
  l2/<scopeHex>.json               L2 扫描、投递与世代账
  projections/<scopeHex>.json      最近合法 L1 投影
  waterline/<scopeHex>.json         L1 水位采样
  queues/、plans/、analyze-ops/     候选、计划与分析账
  diagnostics/<scopeHex>.json      scope 诊断记录
  semantic/<scopeId>.json          Spark 句向量索引
  topic-activity.jsonl            专题活动与参数变更事件
  onboarding.json                 整理向导标记
  auto-organize.json              自动冷却评估锚与 run 账
  completion-*                     压缩探针、水位与单写者锁
```

`<scopeHex>` 是 scopeId 的 UTF-8 十六进制编码，例如 `global` → `676c6f62616c`。

### 8.2 备份

要完整恢复运行现场，**两个根一起备份**：

```bash
tar -czf shiori-backup.tar.gz -C /path/to/memory data state
```

只备份 `dataRoot` 会丢失 L2 投递去重、计划、工具重放账与语义索引等状态。记忆正文仍在，但运行现场无法完整复原。更稳妥的做法是先退出宿主，再复制两个目录。

### 8.3 迁移到新机器

1. 停止宿主。
2. 同时复制 `dataRoot` 与 `stateRoot`。
3. 安装兼容版本的插件。
4. 在配置中把两个根改为新路径。
5. 启动宿主，检查概览与作用域数据。

旧 `completion-lock` 中的 PID 会按失效处理；但不要在有活动写者时手工删锁。

### 8.4 不要直接手改这些文件

- `sparks.json`：有 generation CAS，运行中手改容易丢写。
- `journal/`、`staging/`：崩溃恢复依赖其一致性。
- `plans/`：计划带签名摘要，手改会破坏授权与校验。
- `persona/*.md`：请走人设编辑入口，避免绕过 revision。

批量改卡应停宿主、备份，并使用插件 store API 或受控脚本；不要在运行中的宿主旁直接覆盖 JSON。

---

## 9. 故障速查

先看三处：**概览诊断 → 具体页签提示 → 宿主日志**。排障时优先使用稳定错误码和结构化字段，不要依赖中文 message 猜原因。

### 9.1 安装与启用

| 症状                                | 先查什么                      | 处理                                                                                   |
| ----------------------------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| 插件列表没有 / 面板 404             | 宿主启动日志、`--dump-config` | 确认 bundle 已加入正确 profile；shadow 下也能进详情页，不应把“未 active”误判成“未安装” |
| 工具不存在                          | `mode` 与 `allowActive`       | 两者同时满足并重启；active 在装配期注册工具                                            |
| `tool ownership conflict … soul-md` | 是否同装 `dsh-soul-md`        | 停用一个或拆 profile                                                                   |
| `ERR_PNPM_IGNORED_BUILDS`           | 被拦截的依赖安装脚本          | 允许对应 builds 后重试，不是先查模型网络                                               |
| 面板整块空白                        | 浏览器控制台                  | 记录首个前端异常与版本，不要盲目清数据                                                 |

### 9.2 配置与写入

| 错误 / 症状                                           | 含义                           | 处理                                                          |
| ----------------------------------------------------- | ------------------------------ | ------------------------------------------------------------- |
| `INVALID_INPUT`                                       | 配置、路径、字段或预算关系非法 | 按字段名修正；active 缺确认、双根嵌套、水位关系错误都可能触发 |
| `REVISION_CONFLICT`                                   | 目标已被其他操作修改           | 重新读取最新 revision；计划需重新分析、预览                   |
| `BUDGET_REJECTED`                                     | 本次写入会突破预算             | 精简、下沉专题，或调整预算后重载                              |
| `NOT_FOUND`                                           | 对象不存在或已过期             | 刷新列表；专题先用 `topic_create`                             |
| `INVALID_STATE` + `parameters-not-effective`          | 配置已写、服务未采用           | 稍后刷新，持续出现则重载                                      |
| `HOST_LOCKED`                                         | 另一宿主持有同一 dataRoot 写权 | 关闭先启动宿主；当前实例会自动恢复可写                        |
| `readonly.seat.degraded`                              | 座位目录不可写，多宿主保护降级 | 检查目录权限与 seat 诊断                                      |
| `UNSUPPORTED: organize/forgetting module is disabled` | 对应功能开关关闭               | 开启开关并重启；L2 关闭通常只是不投递，不报这个错             |

### 9.3 闪回与语义

| 症状                           | 检查顺序                                                                            |
| ------------------------------ | ----------------------------------------------------------------------------------- |
| 卡片没浮出                     | §4：L2 开关 → 触发词 → 当前 scope → epoch 冷却 → 预算截断 → 投递账                  |
| 语义没有模糊命中               | provider 是否 local → 模型是否下载 → 向量是否重建 → 阈值是否过严 → 字面是否已经满额 |
| `SEMANTIC_UNAVAILABLE`         | 依赖、模型完整性、磁盘与权限；当前对话会退回字面匹配                                |
| `DOWNLOAD_DEPENDENCY_MISSING`  | 先补依赖，不是先改镜像                                                              |
| `DOWNLOAD_RUNTIME_LOAD_FAILED` | 检查依赖版本、权限与安装完整性                                                      |
| `NOT_IMPLEMENTED`              | 是否使用了 `semantic.provider: api`；改用 local 或 none                             |
| 命中很多但模型没采用           | 命中只证明投递，不证明采用；检查卡片内容与触发语境                                  |

### 9.4 人设、核心与压缩

| 症状                                | 含义与处理                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------- |
| 改了 core，对话仍是旧内容           | 检查是否超限触发安全投影回退；检查宿主是否有 `complete: true` section 覆盖本包 L0/L1      |
| `l0l1Effective: false` 或 `unknown` | 宿主完整 section 覆盖了注入，或宿主无法探测；工具与 L2 仍可能正常                         |
| 同一张卡反复不出现                  | 同 epoch 不会重复投递；宿主压缩成功且实际创建上下文块、世代推进后才解锁                         |
| 子代理没有人设或核心                | v0.5.1 的预期行为；工具仍可用                                                             |
| 会话打开失败                        | `session/writer-held` 换会话；`session/agent-busy` 等主会话；`session/not-found` 刷新列表 |

### 9.5 存储与计划

| 症状                                                      | 处理                                                                            |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `LOCK_BUSY` / `live owner or unknown lock content`        | 与 `HOST_LOCKED` 不是同一层；检查活动宿主、PID 与锁内容，确认无写者后再处理残留 |
| `IO_ERROR` / `EACCES` / `ENOSPC` / `EBUSY`                | 保留原始 code、路径与 cause，检查权限、空间和文件占用                           |
| `LEDGER_UNREADABLE` / `LEDGER_DAMAGED`                    | 自动冷却本轮熔断；保留现场，备份后排查账本                                      |
| `CLOCK_ROLLBACK` / `STATS_MISSING` / `OBSERVATION_PERIOD` | 自动冷却安全闸门生效；先修时钟或补统计，不要绕过                                |
| 计划已执行 / 已过期                                       | 不再执行旧计划，重新分析与预览                                                  |
| 面板提示候选消失                                          | 队列可能已收敛或被新分析替换；刷新后重新分析，不要当成数据删除                  |

---

## 10. 卸载并清除数据（危险）

### 10.1 先确认删除边界

面板「设置 → 数据与卸载」和 `dsh-shiori-admin` 使用同一份删除实现。

| 会删除                                                                | 不会删除                                      |
| --------------------------------------------------------------------- | --------------------------------------------- |
| 整个 `dataRoot`：人设、core、专题、Spark、journal、模型缓存，目录本身 | `stateRoot`：重放、投递、计划、语义等运行账本 |
| 目标目录内的普通文件与目录；软链接只删链接本身                        | DSH 配置、插件包、其他目录                    |

因此“清除数据”不等于“清除所有痕迹”。若要求连运行状态一起清理，需在停宿主后另行处理 `stateRoot`，并先确认不再需要恢复。

### 10.2 命令行

```bash
# 只读清点：先确认路径、文件数和大小
dsh-shiori-admin status --data 'D:/memory/shiori-data' --state 'D:/memory/shiori-state'

# 删除 dataRoot；没有 --yes 时要求输入 dataRoot 原文
dsh-shiori-admin destroy --data 'D:/memory/shiori-data' --state 'D:/memory/shiori-state'
```

自定义 `stateRoot` 时，CLI **必须同时传 `--state`**，否则删除安全校验会基于错误的默认状态路径。面板始终使用服务端解析出的真实双根。

### 10.3 安全校验

目标为相对路径、含 `..`、与 stateRoot 相等或嵌套、盘符根、用户主目录或其祖先、仓库根或其祖先、直接指向 symlink/junction 时，删除会被拒绝。目标存在但不是目录也会拒绝。

CLI 退出码：`0` 成功；`1` 用法错误或操作失败；`2` 用户取消；`3` 安全校验失败。

焚毁后插件若仍运行，下一次访问可能用空目录重建 `dataRoot`。看到空目录重新出现，不代表删除失败；以命令退出码和面板结果为准。

---

## 11. 给维护者的最后检查

升级或大改配置后，按顺序确认：

1. **挂载**：profile 组合配置里有 shiori，版本正确。
2. **模式**：概览显示 active，而非误把 shadow 当故障。
3. **注入**：主会话的 L0/L1 存在；`l0l1Effective` 不是 false。
4. **作用域**：当前工作区与会话选择了预期人设。
5. **闪回**：L2 已开时，投递体检能观察到扫描与投递。
6. **自动冷却**：forgetting 已开、模式符合预期、账本无熔断。
7. **备份**：两个根都有可用备份，且知道恢复步骤。

需要源码级参数、模块边界与错误码全集时，转到 [DESIGN.md](DESIGN.md)；需要让编码 Agent 接手时，从 [AGENTS.md](AGENTS.md) 开始。
