# dsh-shiori — 开发者设计与维护手册

## 从一次修改定位代码

本文对应 0.6 开发工作树。包版本以 `package.json` 为准。生产入口是 `index.mjs`，插件运行在 DSH 的 Cordis 进程内。先按问题找调用链，再查数据表和测试。

| 问题 | 从入口追到实现 | 最小回归文件 |
| --- | --- | --- |
| 启动后没有记忆工具 | index.mjs → plugin/config.mjs → plugin/controller.mjs → plugin/tool-surface.mjs | test/plugin/tool-modes.test.mjs |
| 换卡后显示不一致 | client/index.js 的 Cards06 → plugin/management.mjs → plugin/scope.mjs | test/plugin/panel-cards.test.mjs |
| 目录预览与装配不一致 | plugin/group-adjustment.mjs → service/index.mjs → core/index-projection.mjs → core/render.mjs | test/plugin/index-projection.test.mjs |
| 批量移动或撤销冲突 | plugin/management.mjs → plugin/group-adjustment.mjs → service/index.mjs → storage/store.mjs 与 journal.mjs | test/plugin/group-adjustment.test.mjs、test/storage/crash.test.mjs |
| 归组建议不合理 | plugin/management.mjs → organize/suggestions.mjs，旧向导另走 organize/onboarding.mjs | test/organize/suggestions.test.mjs |
| 闪回未投递 | plugin/controller.mjs → sparks/delivery.mjs、sparks/match.mjs，语义补充见 semantic/index.mjs | test/sparks/diagnostics.test.mjs |
| 面板加载或路由失败 | client/index.js → plugin/client-rpc.mjs → plugin/protocol.mjs、plugin/management.mjs | test/plugin/ui-routes-baseline.test.mjs |

表内 plugin、core、service、storage、organize、sparks、semantic 都相对 `src/`。在仓库根用 `node --test <测试文件>` 单独复现。目录结构和落盘位置见第 2 节，装配与投递见第 3 节，配置见第 4 节，审计与错误码见第 5 节，排障见第 6 节。

**边界。** 面板发起意图，管理层核对会话、卡和写权，服务层按完整渲染结果检查容量，存储层负责版本与原子提交。模型工具与管理接口共享服务，但权限和暴露范围不同。保存、刷新装配、宿主完成投递是三个独立结果。

## 1. 核心架构与设计原则

Shiori 是一个 Cordis 插件，不是一个独立服务。`index.mjs` 负责把宿主配置变成运行中的控制器，控制器再向宿主注册系统提示词段、工具与面板 RPC。理解项目可以先抓住这条链：

```text
宿主配置 → normalizePluginConfig / verifyPluginRoots → controller.start
                                                   ├─ L0/L1 sections + assemble waterfall
                                                   ├─ agent/pre-step（L2 投递与自动冷却）
                                                   ├─ 19 / 12 / 10 个模型工具
                                                   └─ 21 个管理 RPC + 浏览器面板
```

**设计目标不是把所有历史塞进上下文，而是让每一层以合适成本被看见。** 人设与核心每轮常驻，原子事实按命中召回，长专题保留索引、正文按需读取。持久数据与可重建状态分开，避免删缓存顺手删掉记忆。默认 `shadow` 让安装本身不等于接管写入。

### 1.1 四层记忆分工与双根隔离

| 层                   | 回答的问题                     | 存储与进入上下文的方式                                                                    |
| -------------------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| L0 Persona           | “它是谁、应该如何说话？”       | `<dataRoot>/persona/<scopeId>.md`；active 时注册 `shiori:persona`，order `0`              |
| L1 Core + Topic 索引 | “长期稳定的事实与入口是什么？” | `<dataRoot>/scopes/<scope>/core.md`；渲染时追加专题一句话索引；`shiori:core`，order `0.5` |
| L2 Spark             | “这轮与哪个原子事实有关？”     | `<dataRoot>/sparks/scopes/<scope>/sparks.json`；pre-step 命中后作为附件投递               |
| L3 Topic             | “某件事的完整经过是什么？”     | `<dataRoot>/scopes/<scope>/topics/<key>.md`；L1 只放索引，模型按需读取全文                |

Core 正文与派生专题索引是**两个概念**：索引由渲染层生成，不是写进 `core.md` 的第二节。这样专题新增、归档和标题修改不会反复改写核心正文。

两个根目录承担不同生命周期：

- `dataRoot` 默认 `<DSH_HOME>/shiori-data`：人设、Core、专题、Spark、事务日志与模型缓存，是备份重点。
- `stateRoot` 默认 `<DSH_HOME>/shiori-state`：工具重放账、L2 扫描/投递账、合法投影、候选、计划、向量索引等。可重建不等于无价值；要完整恢复现场，两个根一起备份。
- `DSH_HOME` 未设置时回退 `~/.dsh`。两个 null 根各自补默认值，但最终真实路径不得相同或互相嵌套；校验会解析链接，避免词法路径不同、落盘却相同。

**作用域不是模型自述的身份。** scope 由宿主会话证据决定，优先级是 `sessionPersonas > workspacePersonas（最长路径边界匹配）> defaultPersona > global`。工具传入的 `scope`、`root`、`ownerId` 等身份字段即使与可信值相同也拒绝。

### 1.2 三条核心铁律

1. **安全默认与显式授权。** 默认 `shadow`，不注册 L0/L1 注入、pre-step 投递和 19 个工具。`active` 还必须满足 `allowActive: true`。配置规范化本身不触盘，但 `apply()` 的根校验阶段仍会创建默认根，因此 shadow 不是“绝不写盘”；生产控制器的 shadow `start()` 也不进入 completion 锁创建。
2. **不静默截断、不静默夹取、不静默改身份。** 超预算、版本冲突、非法参数都要留下明确错误。温度参数非法值报 `INVALID_INPUT`，不是偷偷改到边界。写入靠 CAS、`operationId` 重放与两阶段日志保护。
3. **自动能力必须有界且可审计。** 冷却只允许 `archive-topic` / `unarchive-topic`，带条数上限、run 账与撤销；不自动 split、merge、rewrite、retention、pinned 或删组。`suggest` 只出清单，`auto` 才会在条件满足后直接执行，**不存在逐操作确认**。

### 1.3 常驻目录与一致性

`src/core/index-projection.mjs` 的 `buildIndexProjection` 接受当前卡可见且按标识去重的专题、当前卡组清单和核心正文。仅主组承担折叠，`renderL1` 负责最后的文本、排序、归档提示和 UTF-16 计量。独立、置顶、明确单独显示及无法由组入口访问的活跃专题保留直读。附加归属只在组目录读取时出现。全冷组保留冷检索提示，全展开或空组无额外行。组行显示主组活跃数，`memory_read` 组目录返回所有挂载位置和已归档成员。

- 组清单可选 `indexMode` 取 `folded` 或 `expanded`，缺省展开。专题可选 `indexVisibility` 取 `direct` 或 `follow`，缺省跟随，保存时只写显式 direct。它与 pinned、retention 独立。旧文件不批量改写。新向导通过填写简介选择折叠。清空已折叠组的简介会临时展开，补回简介后恢复折叠。
- 存储在根锁内读取组清单及版本。提交对当前与候选分别投影，纯组变更也走 service、文件版本检查、预算、journal 和 generation。组清单损坏时投影报错。仅按键读专题仍可用于恢复。原始 `writeGroups` 为存储维护接口，不能用作业务写入口。
- `readIndexSnapshot` 供管理端在同一快照中读取组、专题与核心。向导审批摘要包含算法、提案、预算、作用域与数据版本，提交在锁内复核。预览输出整理前后全文和预算。归档预览按当前快照计算，温度模拟仅估算目录变化。提交始终重算完整预算。
- `getMemoryView.l1` 返回磁盘正文、渲染文本和可选的 `indexDiagnostics`、`lastAssembly`。后者只记录当前会话最近一次 Shiori 装配的状态，不保证宿主最终请求已送达模型。超限时沿用最近有效内容，无有效内容时用诊断提示。完整提示词覆盖和子代理门控仍优先。

回归入口为 `test/{core,service,plugin}/index-projection.test.mjs` 和 `test/plugin/directory-baseline.test.mjs`。

### 1.4 手动归组与撤销

管理层在 `src/plugin/group-adjustment.mjs` 将用户意图转换为已校验的增量计划。请求形状见 `protocol.mjs` 的 `adjustmentSchemas`。新组使用自动生成的内部标识，改名保留标识。移动只替换主组，提升附加组会去重。清空全部归属单独确认。置顶、单独显示和锁定各有独立字段。旧专题缺少 `groupLocked` 时视为未锁定，锁定后允许用户主动调整。后续整理建议需遵守该字段。

1. `getMemoryView({includeDirectory:true})` 返回与核心目录同一快照的专题元数据、组清单以及当前绑定的已提交历史。历史记录来自独立状态账本，只供展示，撤销要重新验证。默认读取不增加该字段。
2. `previewPlan` 的 `group-adjustment` 分支只接受意图，返回目录全文、字符差、变更前后值和未变化项。空操作或预算拒绝时不保存可执行计划。计划绑定会话、工作区、卡、所有者、启动代际、预算和目录签名。状态账本保存元数据、版本及回执，排除正文和渲染全文。
3. `executePlan` 复核授权与摘要，复用 `service.mutate` 的版本校验及 `store.commit` 的根锁。只有受信任的本卡既有专题可用 `indexPatch`。存储在锁内验证源文件，再逐行修改所选的 front-matter 字段，保留正文、旧时间、来源及扩展行。组清单和成员变更一起进入事务日志。日志身份包含本次审批摘要，已提交重放优先于旧版本检查。回执落账失败时显示已提交警告，同一操作可补记。
4. 撤销通过 `action: "undo"` 与 `sourcePlanId` 生成逆向预览。依次检查绑定、撤销资格、提交后文件哈希、原分组和目标组新增成员。涉及组清单的操作按整个清单复核，避免覆盖其他改组。逆向提交继续执行预算与权限校验。账本丢失时无法撤销。恢复时应配套还原数据根和状态根。

移动缺省保留实际读取的策略。历史文件省略 standing 时仍按原读取口径处理，无法反推当初意图。仅显式选择 `adoptRetention` 的移动采用目标组策略。回退旧版前应保留两根快照，旧版重写可能丢失锁定与显示字段。

### 1.5 工具声明与上下文预览

`toolMode` 由 DSH 保存，控制器装配时读取快照。未配置按 full 兼容，standard 和 lite 采用显式许可清单，保留相对顺序。宿主闭包固定各工具名，面板复用原定义，隐藏项要求可信 owner 面板上下文。模式只决定公开的工具入口。保留的写入能力仍可修改相关内容，例如闪回更新允许改 links，工具模式不能替代权限策略。

`getStatus.diagnostics.toolSurface` 记录装配时三档声明统计，`contextPreview` 从实际作用域读取当前正文和目录。闪回只在内存保留最近 128 个会话的时间、卡片数量、作用域和附加字符数。停服或清除数据会清空。用 `node --test test/plugin/tool-modes.test.mjs` 复核实际声明。完整、标准、轻量三档的名称、说明和输入结构序列化后分别为 19,088、9,086、7,486 个 UTF-16 单元，不含宿主包装和输出结构。

### 1.6 面板范围与记忆来源

- 已鉴权的主会话面板从 `getStatus.diagnostics.cards` 取可选卡。引用由进程内随机密钥签发，绑定宿主解析的所有者、会话、工作区、生效卡和代次。切卡、会话改变或重启后须重新获取。旧宿主不提供此能力时走兼容页。
- `cardRef` 只在管理协议使用。跨卡允许读取人设与核心、图谱和单卡，显式保存人设或核心。闪回写入限定当前卡。专题、整理、诊断与全局搜索保留对话范围。新卡用 `createCard` 加空版本创建，拒绝重名和非法路径。复用已有写入校验，不给模型增加声明。
- 对话专属映射中 `null` 固定全局卡，移除映射才恢复默认。默认卡清除工作区覆盖时同理。配置写入按对话框打开时的版本提交。核心编辑器只读取 `l1.body`，冲突时可保留草稿重读并对照。
- `getMemoryView.lookup` 只读匹配可见人设、核心正文、专题及活跃和归档闪回。专题创建时把可信会话、创建时间和宿主写入可选元数据，编辑继承，旧数据不回填。单独记下新归档对应的时间以识别缺少来源的旧记录，插件冷却仍按原规则处理。
- 画布按无向对合并连线。详情通过 `getGraph.relationsFor` 返回有效卡之间的真实方向，单方向写入和撤销使用 `spark_link` 与 `spark_unlink` 和起点版本。共同实体只提供手动建议，自动边继续交给原语义模块管理。

### 1.7 目录回退

旧记录缺少 `indexMode` 时继续展开。面板根据 `directory.expansion` 识别全部展开能力，使用快照签名校验预览依据。`expand-all` 复用分组计划、预算校验和确认流程，只把当前范围的折叠组设为展开。逐组展示差异，一次写入组清单。撤销先校验提交后的组清单版本，再预览恢复结果。可在包含 0.5.3 提交的仓库执行 `node scripts/verify-upgrade.mjs` 演练，详见第 7 节。

### 1.8 分组范围与向导重试

分组键只在所属记忆范围内有效。目录折叠、迁移、删除复核和撤销都只认当前范围的成员。共享专题即使挂着同名组也保留独立目录行。

`onboardingApply` 先验证权限和提案格式，再按当前范围、操作编号及确认摘要查找已提交的事务。摘要绑定规范化提案和预览哈希。命中后返回原回执，完成标记缺失时只补写标记。新操作仍需通过向导条件、快照和预算复核。旧日志缺少确认摘要时无法安全关联原提案。

### 1.9 持续整理建议

仅整理页主动请求 getMemoryView 时同时传 review 和 semanticGroups=true。客户端通过 review.semanticGroups 布尔字段判定后端支持。controller 复用已安装的本地召回模型，同一时间只接纳一次归组推理。suggestions.mjs 的 semanticGroupIdeas 在文字规则之后按标题、简介做余弦比较，跳过已匹配和受保护的专题。只补已有组，最高分至少 0.60 且领先次选至少 0.07。两项为保守试用值，未对所有模型校准。候选专题与组合计超过 128、记录损坏、模型不可用时保留文字结果。向量不写入闪回库，语义建议仅可暂缓，正式移动沿用预览与确认。

- 新版概览只挂载 `Home06`，保留两张常显快捷卡。闪回小图为装饰，开启闪回时从当前记忆卡的 `getGraph({level:1})` 读取实际数量。专题数量排除已归档项，建议标记按普通检查中未忽略的建议条数统计。卡片和建议标记分别跳到专题记忆和整理建议。
- 新面板在「设置 → 自动整理」管理遗忘归档，复用原有配置版本校验、评估、执行与撤销。总开关只写 `forgetting.enabled`，保留 `forgetting.autoMode`。分组管理在「专题记忆」，建议页不再挂载旧的索引与分组。新版人设卡与核心记忆页省去注入顺序说明，编辑冲突时在原处刷新对照。

- 新版通过 `diagnostics.suggestionsVersion` 识别能力。`getMemoryView({review:"normal"|"all"})` 在同一只读快照上返回目录与建议，按当前卡筛选可写专题，不调用模型，不写热度。旧首启协议和全量覆盖校验仍保留给兼容客户端。
- `src/organize/suggestions.mjs` 保留中英文词边界，优先匹配组名与已确认成员。新组必须共用短语。分值用于排序和判定相近候选，不解释为概率。默认保护当前归属、锁定、置顶和单独显示。仅显式复查放开已归组限制。疑似重复只按标题或较长简介归一化判定。
- `onboardingMark` 的 ignore / restore 分支复核会话绑定与最新建议。状态存于 `stateRoot/suggestions/<scope hex>.json`，保存规则版本、目标、来源专题版本等的组合哈希。独立于全局首启标志。忽略后相同建议在已忽略列表中，显著变化会以新建议重新出现。
- 调整复用 `group-adjustment`。从建议发起的预览带 `expectedSignature`，目录改变要求重查，确认阶段沿用计划校验与撤销。组名修复只提供草稿。正文编辑和归档仍要求各自的版本与权限。
- 统计区间为近 30 天。同卡读取至少 3 次的篇目跳过新建组、移入及确认归属等组归属建议（仅显式复查放开已归组限制，不放宽读取次数），仍参与已有组的匹配证据。已折叠且无保护限制的高频篇可建议单独显示。仅将有专题标识的 read 计为阅读，group_list 单列。折叠效果重算正式目录，按水位采样次数估算净节省，扣除已有组每次查组的新增成员字符，分别展示额外查组零次与一次。采样受节流限制，不等同真实对话轮数，未知缓存、工具封装和计费不作推断。证据不足时不提供总收益估算。长期未用要求完整观察窗口并复用温度引擎 canCool。

### 1.10 专题面板

- `ShioriSection` 在 active 会话收到 `diagnostics.directoryVersion` 后挂载 `Library`。无相应能力的旧服务端走兼容面板。原有状态、设置、会话切换、诊断与时间线沿用原组件和授权链。主题、分栏、筛选与选择状态仅在浏览器内维护。
- `Directory06` 复用 `getMemoryView`。指定 `topicKey` 按需取得一篇正文和版本，`searchText` 只增加匹配的专题标识，二者不调用模型阅读工具。目录标识绑定工作区、会话、卡和启动代际。切换时重新挂载，正文请求有序号检查。当前筛选计主组数量，组内也列附加成员。
- `previewPlan` 的 `group-adjustment` 增加独立的保留策略调整和 `edit-topic`。创建使用空版本，编辑带读取版本。确认时 `executePlan` 只允许内容计划携带正文，服务端比较审批时的正文摘要。计划账不保存正文，成功编辑写内容活动。普通归组和内容编辑的撤销能力在历史记录中区分。
- 专题归档仍经 `archive-topic`，面板附带读取时的版本和绑定，归档前复核。归档来源沿用现有字段，旧档缺失来源按原存储解释。提交回执和刷新独立，已提交时仅重试读取，记录失败时可用原操作补记。
- 回归入口为 `test/plugin/directory-panel.test.mjs`、`test/plugin/ui-directory.test.mjs` 和 `test/plugin/ui-temperature.test.mjs`。浏览器半体保留手写 ModuleLoader 入口，样式在内联副本及 `client/shiori.css` 同步。

## 2. 源码目录与数据落盘索引

### 2.1 源码结构（`src/` & `client/`）

| 目录 / 文件                        | 先读什么、解决什么问题                                                                                                                                     |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.mjs`                        | 插件入口。`apply()` 串起配置规范化、真实根校验、旧模型缓存迁移、live refs、controller 与 RPC；先从这里看装配顺序                                           |
| `client/index.js`                  | 单文件原生 React 面板。概览、人设卡、核心记忆、专题记忆、闪回图谱、整理建议、已归档、最近变更、召回诊断与设置。无独立构建步骤                                                |
| `src/plugin/controller.mjs`        | 运行主流程：active 注册、waterfall、pre-step、工具分派、语义重建、状态快照与诊断                                                                           |
| `src/plugin/config.mjs`            | 配置 Schema、生产预算上限、水位派生、根规则与字段级校验；改默认值或配置路径先读这里                                                                        |
| `src/plugin/scope.mjs`             | 可信 scope、persona 映射与 `isSubagentAgent`；身份、子代理门控问题集中在这里                                                                               |
| `src/plugin/persona.mjs`           | L0 人设卡读写、revision 与最近有效投影                                                                                                                     |
| `src/plugin/state.mjs`             | scope 状态账本；文件名使用 scopeId 的 UTF-8 hex                                                                                                            |
| `src/plugin/protocol.mjs`          | 管理 RPC 输入输出契约；`client-rpc.mjs` 冻结客户端方法清单并在挂载时交叉断言                                                                               |
| `src/plugin/management.mjs`        | 面板业务门面：状态、图谱、候选、计划、时间线、温度与销毁                                                                                                   |
| `src/host/tools.mjs`               | L0/L1/L3 的 11 个模型工具；**输入参数以这里与 `src/sparks/tools.mjs` 为准**                                                                                |
| `src/host/seat.mjs`                | 多宿主写权座位、心跳、回收；不是简单的进程启动顺序锁                                                                                                       |
| `src/host/compress-probe.mjs`      | 会话压缩证据；`contextEpoch` 只由成功压缩证据推进                                                                                                          |
| `src/core/`                        | `config.mjs` 基础默认与关系校验，`budget.mjs` 水位，`render.mjs` L1 渲染，`keys.mjs` 命名，`groups.mjs` 组管理纯逻辑，`errors.mjs` 稳定错误助手                  |
| `src/storage/`                     | `store.mjs` 文件事务，`lockfile.mjs` 跨进程锁，`journal.mjs` 两阶段日志，`paths.mjs` 路径边界，`purge.mjs` 危险删除                                        |
| `src/service/index.mjs`            | 组合 Core 与 Storage 的高层读写服务；`src/runtime/` 是另一套高层运行时装配器，不是生产 controller 主调用层                                                   |
| `src/sparks/`                      | `store.mjs` 单文件卡库与 CAS；`match.mjs` 确定性 0/1 跳召回；`delivery.mjs` 扫描、投递与提交状态机；`graph.mjs` 图谱；`tools.mjs` 8 个工具                 |
| `src/semantic/`                    | `local.mjs` 懒加载 ONNX，`store.mjs` 派生向量索引，`index.mjs` 召回编排；失败回退字面匹配                                                                  |
| `src/plugin/tool-surface.mjs` | 工具筛选、声明压缩、字符统计。工具执行仍绑定原始定义 |
| `src/core/index-projection.mjs` | 生成常驻目录、直读与折叠集合、降级诊断 |
| `src/plugin/group-adjustment.mjs` | 将面板动作转成预览、执行与撤销计划 |
| `src/organize/suggestions.mjs` | 读取使用事件、匹配组、估算目录收益，不写专题 |
| `src/acceptance/` | 验收场景、证据与重放，生产装配不从这里启动 |
| `src/organize/`                    | 候选分析、队列、受审计划与执行                                                                                                                             |
| `src/forgetting/`                  | `params.mjs` 12 参数唯一源头，`decay.mjs` 衰减，`topic-temperature.mjs` 温度，`auto.mjs` 自动调度，`executor.mjs` 有界执行，`cold-search.mjs` 冷库只读检索 |
| `src/timeline/`、`src/completion/` | 合并审计时间线；压缩世代与扫描水位                                                                                                                         |
| `test/`                            | 按 core/host/storage/service/integration/runtime/completion/acceptance/sparks/organize/forgetting/plugin/semantic 分目录钉住契约                           |

### 2.2 业务数据根（`dataRoot`）文件清单

| 相对路径                              | 责任模块               | 说明                                                                                         |
| ------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------- |
| `.shiori-lock`、`.shiori-lock.guard`  | `storage/lockfile.mjs` | Core/Topic 写锁与守卫；默认等待 10 秒、50ms 重试                                             |
| `.shiori-seats/<pid>-<id>.json`       | `host/seat.mjs`        | 多宿主座位；心跳 2 秒、stale 6 秒、takeover 60 秒、release 4 秒                              |
| `persona/<scopeId>.md`                | `plugin/persona.mjs`   | L0 人设；同目录 `.ops/<scopeId>/` 为操作账，`.state/<scopeId>.lastvalid.json` 为最近有效投影 |
| `scopes/<scopeId>/core.md`            | `storage/store.mjs`    | L1 正文；无私有 core 时可回落 global                                                         |
| `scopes/<scopeId>/topics/<key>.md`    | `storage/store.mjs`    | L3 正文，YAML 头含 `title` / `summary` / `archivedAt` / `archiveOrigin` / `retention` / `group` / `pinned` 等                |
| `scopes/<scopeId>/groups.json`        | `storage/groups.mjs`   | Topic 组清单与版本哈希；结构校验等纯逻辑在 `core/groups.mjs`                       |
| `journal/<operationId>.json`          | `storage/journal.mjs`  | Core/Topic 的 prepared → committing → committed 日志                                         |
| `staging/<operationId>/`              | `storage/store.mjs`    | 新内容与原文件备份，提交后清理                                                               |
| `state/current.json`                  | `storage/store.mjs`    | 当前提交 generation                                                                          |
| `sparks/.shiori-lock`                 | `sparks/store.mjs`     | Spark 专用锁，与 Core/Topic 锁分开                                                           |
| `sparks/scopes/<scopeId>/sparks.json` | `sparks/store.mjs`     | `records` 卡片表与 `ops` 写操作账                                                            |
| `models/<org>/<model>/`               | `semantic/local.mjs`   | 本地模型；显式 `cacheDir` 优先，否则 `<dataRoot>/models`                                     |

### 2.3 运行状态根（`stateRoot`）文件清单

| 相对路径                        | 责任模块                | 说明                                             |
| ------------------------------- | ----------------------- | ------------------------------------------------ |
| `tool-ops/<scopeHex>.json`      | `plugin/state.mjs`      | 写工具幂等重放账                                 |
| `l2/<scopeHex>.json`            | `plugin/state.mjs`      | L2 扫描、投递去重、命中计数与会话世代            |
| `projections/<scopeHex>.json`   | `plugin/state.mjs`      | 最近合法 L1 投影，超限手改时安全回退             |
| `waterline/<scopeHex>.json`     | `plugin/state.mjs`      | L1 水位低频采样                                  |
| `queues/<scopeHex>.json`        | `plugin/state.mjs`      | 候选队列快照                                     |
| `plans/<scopeHex>.json`         | `plugin/state.mjs`      | 带签名摘要的计划账；不要手改                     |
| `analyze-ops/<scopeHex>.json`   | `plugin/state.mjs`      | 分析操作幂等账                                   |
| `diagnostics/<scopeHex>.json`   | `plugin/state.mjs`      | scope 诊断记录                                  |
| `suggestions/<scopeHex>.json`   | `plugin/state.mjs`      | 当前卡已忽略建议指纹，不存专题正文              |
| `topic-activity.jsonl`          | `storage/topic-activity.mjs` | 专题读取、修改、检索与参数变更事件账         |
| `onboarding.json`               | `plugin/state.mjs`      | 整理向导的关闭、完成与提案标记                |
| `auto-organize.json`            | `plugin/state.mjs`      | 自动冷却评估锚与 run 审计                       |
| `completion-state-<encoded>.json` | `completion/index.mjs` | 压缩探针状态；encoded 为 `encodeURIComponent(scopeId)`，超长时为 SHA-256 hex |
| `semantic/<scopeId>.json`       | `semantic/store.mjs`    | Spark 句向量索引，注意此处用原 scopeId，不是 hex |
| `completion-lock-<encoded>.json` 及水位文件 | `completion/index.mjs` | 压缩与水位运行文件；controller 调用该模块      |

## 3. 核心流水线与子系统机制

这一章解释“一轮对话如何用上记忆”以及“记忆如何安全地变化”。这里先说明顺序、取舍和失败时的行为，再在关键位置标出参数、常量与源码入口；完整配置表见第 4 章。

### 3.1 单轮对话记忆装配与闪回流水线

可以把一轮会话看成四个连续动作：**先确认是谁在用 → 再放入常驻记忆 → 接着挑出与当前问题有关的卡片 → 最后根据压缩结果决定哪些卡片可以再次出现**。

**先确认当前会话的可信身份**

控制器从宿主提供的信息确定本轮使用哪一份记忆，而不是相信模型在请求里自报的身份。选择顺序是“会话指定的人设优先，其次匹配工作区，再用默认人设，最后回落到全局记忆”，分别对应 `sessionPersonas`、`workspacePersonas`、`defaultPersona` 与 `global`。工作区匹配遵循最长路径边界，避免把同一目录下的兄弟目录也当成同一个工作区。入口是 `src/plugin/scope.mjs`。

如果宿主明确标记当前会话是子代理，后续的记忆注入与自动召回会跳过：不读取人设和核心，不写注入缓存，也不投递闪回卡。判定集中在 `isSubagentAgent()`：`header.origin === "subagent"`，或 `header.delegationDepth` 是大于 0 的整数。这个限制只针对记忆的自动注入与召回，**不阻止子代理主动调用记忆工具**。宿主没有提供子代理标记，或标记形状无法识别时，按普通会话处理，避免因为宿主版本差异改变顶层会话行为。

**再装配每轮都能看到的内容**

启用完整模式后，控制器向系统提示词注册两段内容：`shiori:persona` 的 order 为 `0`，`shiori:core` 的 order 为 `0.5`，即开头放人设，随后放记忆核心与专题索引。专题索引是读取专题时自动生成的目录，不是人工维护在核心正文里的第二份内容。

如果核心文件被外部改得过大，控制器不会把超长内容硬塞进提示词，也不会静默截断，而是无条件使用 `projections/` 中最近一次合法保存的完整视图；如果连这份视图都没有或也已超限，就明确报告无法装配。这样优先保住已有上下文，同时让问题可见。`budgets.core.cacheLockFallback` 当前只是保留配置字段，生产装配路径没有读取它，不能把它当作回退开关。完整预算关系见 4.2。

**接着挑选本轮值得想起的卡片**

在模型生成回答之前，插件只检查本轮新增的用户正文。系统指令、助手回复、工具结果、历史消息和插件附件都不参与触发词匹配，避免记忆被注入内容反向唤醒。

筛选分两步：

1. **直接命中**：卡片必须属于当前记忆范围、仍在生效、没有被合并或替代。满足这些条件后，先保留全部字面命中，再从未 seen 的命中里按触发词挑选种子卡；已 seen 命中不占种子名额，但最多可选 3 张作为扩散锚点。匹配会统一文本形式，英文不区分大小写，单个英文词按完整单词判断；一张卡有多个触发词命中时，优先采用最长的那一个，长度相同按卡片编号排序。默认最多选 3 张种子卡。
2. **向外看一跳**：从种子卡和本周期已经命中、但不再重复投递的卡片出发，寻找它们明确关联的卡片，或带有相同实体标签的卡片。明确关联优先于标签共现；一个标签如果出现得过于普遍，就不再用来扩散。默认最多补充 2 张关联卡。

已投递的命中卡仍可作为扩散起点，但不占种子名额。因此，排在前面的旧卡片不会把后面尚未见过的新卡片全部挤掉。候选会先去重、稳定排序，再按名额截断，保证传入卡片的排列顺序不会改变最终结果。实现中的关键约束如下：

| 机制             | 参数 / 常量                                       | 当前值                 |
| ---------------- | ------------------------------------------------- | ---------------------- |
| 单轮卡片总数上限 | `spark.maxCards`                                  | 5                      |
| 种子卡上限       | `MAX_SEEDS`，配置项 `spark.seedCount`             | 3                      |
| 关联卡上限       | `MAX_RELATED`，配置项 `spark.linkCount`           | 2                      |
| 已命中锚点上限   | `MAX_ANCHORS`                                     | 3                      |
| 泛化标签阈值     | `ENTITY_GENERALIZED_THRESHOLD`                    | 出现次数 >5 不扩散     |
| 投递去重键       | `scopeId/sessionId/contextEpoch/sparkId/revision` | 整体比较，不做反向解析 |

**最后记录投递，并等待下一次机会**

一张卡从准备投递到真正送达，会经历 `pending → accepted → committed` 三个阶段。记录里同时保存所属记忆范围、会话、压缩周期、卡片及其版本。只要这些信息没有变化，同一周期就不会反复投递；卡片内容更新后，则可以被视为新版本再次投递。

上下文成功压缩后，插件才推进该会话的 `contextEpoch`，让此前投递过的卡片重新获得机会。这里只认宿主提供的压缩成功证据，不能由召回模块自行猜测；失败、零块、无块证据与 metaConflict 都不会推进。

以上逻辑集中在 `src/sparks/match.mjs` 与 `src/sparks/delivery.mjs`，压缩证据由 `src/host/compress-probe.mjs` 提供。诊断中的 `literalHitIds` 会保留所有字面命中的卡片编号，包括已 seen 命中，以及因名额限制未能投递的命中，便于区分“没有识别出来”和“识别了但没选中”。

自动冷却的调度在顺序上不受子代理注入门控影响。如果关闭了闪回投递但开启了遗忘功能，模型调用前仍会观察可信用户轮次并判断是否该调度冷却，只是不投递闪回卡。调度仍要求本轮存在 `source.kind === "user"` 的消息、遗忘已开启、插件已启动且未被禁用；心跳或引擎室轮次不会触发。

### 3.2 关键子系统约定

**写入与恢复：允许重试，也允许进程中途退出**

写记忆时，插件先确认自己要修改的仍是刚才读到的版本，再检查写入后的完整内容是否超出预算。随后把新内容和原文件备份放进暂存区，开始记录事务，并逐步替换正式文件、提交结果、清理暂存内容。

如果进程在中间退出，下次启动会检查未完成的事务，能够安全继续的就继续，需要回退的就回退。但若发现正式文件已经被外部修改，插件会停止恢复，而不是用旧备份覆盖用户的改动。

同一次写入重试时，调用方可以复用一个操作编号，让服务端直接返回首次结果，避免重复保存。这个编号不是每次都必须手工提供；省略时服务端会生成，但**重试同一次写入时必须沿用原值**。

**多宿主：共用目录时只允许一个写入者**

写权不是简单按进程启动先后决定，而是比较仍存活宿主写入座位的时间；时间相同再比较实例编号，确保选择稳定。没有写权的宿主不会继续修改文件，而是转为只读并明确报告被占用。

短暂的心跳延迟不会立刻触发夺权，否则一次普通卡顿就可能造成两个写入者。只有心跳持续异常、进程退出或编号被复用等情况下，才进入回收流程。若座位目录本身不可写，插件会降级运行，但此时“跨宿主只允许一个写入者”的保证已经减弱，必须通过诊断发现，不能当作仍然成立。

实现位于 `src/host/seat.mjs`；具体等待时间见 4.3。

**整理与遗忘：建议和自动执行是两条路**

卡片的主动整理需要经过“提出候选 → 预览计划 → 用户确认执行”，不会在后台悄悄合并或删除。

专题还有一条受控的自动路径：可以只记录和分析，可以只提出建议，也可以在条件满足后直接执行归档或还原。默认每轮最多处理 20 条，保留最近 50 次运行记录，并支持撤销。自动执行只允许改变专题的归档状态，不会改写正文、拆篇、合并或删除分组；用户手动归档的专题也不会被自动还原。

卡片本身区分常青与短期两类。常青卡不随时间衰减，短期卡会根据年龄和使用次数逐渐失去活跃度。归档只是退出日常触发范围，需要时仍可通过冷搜索找回。

**语义召回：增强匹配，但不成为单点故障**

插件支持关闭语义召回、使用本地模型和预留外部接口三种配置；目前真正实现的是前两种，外部接口会明确报告尚未实现。

本地模型按需加载，不阻塞插件启动。模型下载、加载或推理失败时，本轮退回触发词匹配，对话仍可继续。句向量索引是派生数据，丢失后可以重建；模型文件则不是，需要妥善保留。

**管理面板：返回真实状态，不把降级说成成功**

面板通过固定的一组管理方法读取状态、图谱、计划、温度与时间线。方法清单由协议、客户端和控制器共同校验，任何一侧漏改都会在挂载时暴露。

生产影子模式仍挂载完整管理 RPC，但除状态诊断与 `getTemperatureSettings` 等明确放行的只读方法外，业务数据方法会被 active 守卫拒绝，因此不能浏览记忆正文。工具已经注册，也不代表磁盘写入一定可用；目录不可写等降级情况必须以实际诊断为准。

### 3.3 组成员、模型缓存与数据销毁

- **组管理更完整**：现在可以列出、创建、修改、删除和修复专题分组。一个专题可以加入多个组，group_manage 的计数按主组去重并含归档，memory_read 读取指定组时包含主组与附加组成员。删除非空组时，成员迁移与删组在当前服务中作为同一个事务完成；只有对接旧服务时，才保留“先迁移、再删组”的兼容路径。
- **模型缓存跟记忆数据走**：旧模型缓存位于已安装的 `@huggingface/transformers` 包目录内的 `.cache`，迁移时搬到当前配置的目录（显式 `cacheDir`，否则 `<dataRoot>/models`）；迁移成功后写 marker，后续启动跳过，失败仅告警并允许下次重试。旧安装目录里的缓存可能已被搬走。显式指定缓存目录时，必须是绝对路径且不能包含上级目录跳转。模型下载完成后，会自动重建一次句向量索引。
- **默认根来源可追溯**：配置在补全默认目录之前记录路径是用户指定还是自动生成，面板按原值展示，避免把内部对象直接显示给用户。
- **管理方法扩展到 21 个**：0.4 增加数据销毁，0.5 又增加初始化、温度和自动冷却相关方法。数据销毁要求用户精确确认当前业务数据目录，只删除该目录，不触碰运行状态和宿主配置。
- **影子之外不再有默认未配置态**：正常加载时，空目录配置会自动解析为默认双根；只有绕过正常加载流程的嵌入调用，才可能进入未配置状态。

### 3.4 子代理与客户端入口

- **子代理不再自动继承主会话记忆**：统一通过宿主标记识别子代理，跳过人设、核心与闪回的自动注入。判断只看子代理来源和委派深度，不把“存在父会话”当作依据，因为普通分叉会话也可能带有该字段。工具调用不受影响；自动冷却在顺序上不受该门控阻挡，但仍只观察可信用户轮次。
- **图谱概览增加簇间关系**：在原有分组概览上，把卡片之间的关联汇总为分组与分组之间的连线，线条粗细表示关联数量。level 1 跳过同簇边；level 2 保留现有跨簇 incident edges，簇内详情不因本次概览增强而重写。旧响应缺少这项数据时不画线。
- **侧边栏入口改为可选**：默认不注册侧边栏的记忆入口，开启后由客户端订阅配置并即时注册，关闭时立即释放槽位。该开关不改变主界面槽位，也不影响详情页入口。

## 4. 参数与配置去哪里查

参数分三层：**用户可配的宿主设置**、**容量与水位预算**、**源码内部常量**。新增字段必须同时考虑 Schemastery Schema、`TOP_LEVEL_KEYS`、字段级 normalize、controller 校验与面板；只改 Schema 会留下运行时第二套真相。

### 4.1 第一层：宿主基础与功能开关（`cordis.patch.yml` / 插件设置页）

| 参数路径                             | 默认值                       | 语义与生效边界                                                            |
| ------------------------------------ | ---------------------------- | ------------------------------------------------------------------------- |
| `toolMode`                           | `"full"`                     | full（19 工具）/ standard（12）/ lite（10），volatile；装配时读快照，重启 DSH 生效 |
| `mode`                               | `"shadow"`                   | active 才注册工具与注入；装配期决策                                       |
| `allowActive`                        | `false`                      | active 的显式确认                                                         |
| `dataRoot` / `stateRoot`             | `null`                       | 各自补 `<DSH_HOME>/shiori-data` 与 `shiori-state`；真实路径不得相同或嵌套 |
| `ownerId`                            | `"local"`                    | 部署配置中的可信单用户标识，模型不可传                                    |
| `defaultPersona`                     | `null`                       | 默认人设；null 回落 global                                                |
| `sessionPersonas`                    | `[]`                         | `{sessionId, persona}`；会话级最高优先级                                  |
| `workspacePersonas`                  | `[]`                         | `{workspace, persona}`；绝对工作区路径，最长边界匹配                      |
| `budgets`                            | 见 4.2                       | 标为 volatile，但运行插件多消费装配快照，不要假设保存即采用               |
| `l2.enabled`                         | `false`                      | L2 自动投递总开关                                                         |
| `l2.clustersVersion`                 | `1`                          | 图谱分簇规则版本；服务端现算，供消费方判断是否重算                        |
| `organize.enabled`                   | `false`                      | 候选/计划/执行                                                            |
| `forgetting.enabled`                 | `false`                      | 遗忘功能；显式 `includeArchived` 冷搜不受它限制                           |
| `forgetting.autoMode`                | `"suggest"`                  | off/suggest/auto；只有 enabled 与调度条件满足才有自动行为                 |
| `forgetting.policy.baseHalfLifeDays` | `30`                         | ephemeral 基础半衰期                                                      |
| `forgetting.policy.maxHalfLifeDays`  | `240`                        | 使用次数加成后的上限                                                      |
| `forgetting.policy.archiveScore`     | `0.25`                       | 保持率低于此值进入归档提议                                                |
| `semantic.provider`                  | `"none"`                     | none/local/api；api 未实现                                                |
| `semantic.local.model`               | `"Xenova/bge-small-zh-v1.5"` | 仓库 id，local 开启后按需下载                                             |
| `semantic.local.dims`                | `512`                        | 必须与模型输出维度一致                                                    |
| `semantic.local.dtype`               | `"fp32"`                     | fp32/fp16/q8；模型体积以实际下载制品为准                           |
| `semantic.local.cacheDir`            | `""`                         | 空串用 `<dataRoot>/models`；非空必须绝对且无 `..` 段                      |
| `semantic.local.mirror`              | `"https://hf-mirror.com/"`   | 非空下载镜像                                                              |
| `semantic.minSimilarity`             | `0.55`                       | 实际校验 `(0, 1]`；Schema 描述中的 `0.01–1` 不是严格下界                  |
| `semantic.api.endpoint` / `keyRef`   | `null` / `null`              | 预留契约；keyRef 是引用名，不存明文密钥                                   |
| `temperature`                        | 见下表                       | 整块 volatile，面板先预览后应用；保存本身不触发 auto                      |
| `ui.sidebarEntry`                    | `false`                      | 侧边栏入口；整块 volatile，面板切换即时增删槽位                            |

**volatile 不等于立即改变运行策略。** 人设映射 live refs 下一次调用读取；温度与 forgetting 在执行层实时解包。budgets、mode、allowActive、defaultPersona 等仍受装配快照或重载边界约束，应以对应实现和测试为准。`ui` 是例外：客户端只把快照里的 `ui.sidebarEntry` 当作侧边栏槽位的开关信号，订阅到变化就经 slots disposer 即时增删入口，不读装配期快照。

**volatile 是宿主投影的前提（0.5.2）。** 宿主 `dsh-settings` 的 form 只投影 `meta.volatile` 的子树（`volatileForm(schema)` + `projectForm`），并且只收纳「至少一个 volatile 字段」的命名空间。未标记的段不会出现在 `describe` 的 value 里，客户端读到的就是 `undefined`——0.5.1 的 `ui` 正因此恒判 false。凡是要被面板读到或写入的段都必须整块标记；标记后值以 cosmokit 引用对象交给插件，读取处统一经 `unwrapVolatile` 解包。

12 项温度参数唯一源头是 `src/forgetting/params.mjs` 的 `DEFAULT_TEMPERATURE_PARAMS` / `PARAM_SPECS`：

| 参数                  | 默认 | 范围       | 含义                      |
| --------------------- | ----:| ---------- | ------------------------- |
| `s0Days`              | 30   | 7–90 天    | 新生 Topic 初始有效半衰期 |
| `sMaxDays`            | 180  | 60–365 天  | 间隔巩固上限              |
| `consolidateGain`     | 0.5  | 0–1        | 间隔巩固增益              |
| `readAlpha`           | 0.35 | 0.1–0.6    | read 加热系数             |
| `updatedFloor`        | 85   | 50–100     | 修改后的温度保底          |
| `readDedupHours`      | 24   | 6–72 小时  | read 去重窗口             |
| `coolThreshold`       | 25   | 10–40      | 冷却线                    |
| `restoreThreshold`    | 50   | 30–80      | 恢复线                    |
| `minCooldownDays`     | 30   | 7–90 天    | 最小冷却年龄              |
| `minRestoreGraceDays` | 14   | 3–30 天    | 手动恢复保护期            |
| `maxOpsPerRun`        | 20   | 1–50 整数  | 单轮最大执行条数          |
| `evaluateEveryHours`  | 24   | 6–168 小时 | 距上次成功评估的周期      |

交叉约束：`sMaxDays > s0Days`、`restoreThreshold >= coolThreshold + 10`、`minRestoreGraceDays <= minCooldownDays`。非法值不 clamp。

### 4.2 第二层：容量预算与水位参数（`budgets.*`）

基础默认与关系校验在 `src/core/config.mjs/DEFAULT_CONFIG`；生产上限与水位派生的默认值在 `src/plugin/config.mjs/BUDGET_CEILINGS` 及 normalize。

| 路径                     | 默认  | 上限 / 关系                    | 作用                                     |
| ------------------------ | -----:| ------------------------------ | ---------------------------------------- |
| `persona.maxChars`       | 12000 | ≤60000                         | L0 最大字符                              |
| `core.hardCapChars`      | 10000 | 正整数                         | L1 完整渲染硬顶                          |
| `core.targetChars`       | 8000  | softChars ≤ target < hardChars | 整理目标                                 |
| `core.softChars`         | 7500  | ≥1，≤target                    | 软水位；显式值优先                       |
| `core.hardChars`         | 9000  | ≥2，>soft，<hardCapChars       | 硬水位；等于 hardCap 也拒绝              |
| `core.softRatio`         | 0.75  | 0 < softRatio < hardRatio < 1  | 未给 softChars 时派生                    |
| `core.hardRatio`         | 0.90  | 同上                           | 未给 hardChars 时派生                    |
| `core.cacheLockFallback` | false | boolean                        | 保留字段；生产 L1 装配路径不读取，当前不影响投影回退       |
| `spark.maxChars`         | 600   | ≤600                           | 单轮附件总字符                           |
| `spark.inlineMaxChars`   | 100   | ≤100                           | 单卡全文；超出只给 summary               |
| `spark.maxCards`         | 5     | ≤5                             | 单轮卡数                                 |
| `spark.seedCount`        | 3     | ≤3                             | 种子数                                   |
| `spark.linkCount`        | 2     | ≤2                             | 关联数；seedCount + linkCount ≤ maxCards |

水位与 ratio 同时给定时，**softChars/hardChars 是权威**；ratio 由水位回推，避免双源真相。

### 4.3 第三层：源码内部硬编码常量（调优与排障查这里）

| 常量                                        | 值        | 位置                    | 排障意义                         |
| ------------------------------------------- | ---------:| ----------------------- | -------------------------------- |
| `SEAT_HEARTBEAT_MS`                         | 2000ms    | `host/seat.mjs`         | 座位心跳                         |
| `SEAT_STALE_MS`                             | 6000ms    | `host/seat.mjs`         | 心跳老化起点，不等于立即夺权     |
| `SEAT_TAKEOVER_MS`                          | 60000ms   | `host/seat.mjs`         | PID 疑似复用的接管窗口           |
| `SEAT_RELEASE_MS`                           | 4000ms    | `host/seat.mjs`         | 前座位退出后的升格等待           |
| `MAX_KEY_CHARS`                             | 128       | `storage/paths.mjs`     | key/scope/operationId 长度边界   |
| `MAX_SEEDS` / `MAX_RELATED` / `MAX_ANCHORS` | 3 / 2 / 3 | `sparks/match.mjs`      | 即使调用方传更大值也钳制         |
| `ENTITY_GENERALIZED_THRESHOLD`              | 5         | `sparks/match.mjs`      | 出现次数 **>5** 的 entity 不扩散 |
| `SEMANTIC_REBUILD_BATCH`                    | 20        | `plugin/controller.mjs` | 向量重建每批卡数                 |
| `ANALYZE_CANDIDATE_LIMIT`                   | 1000      | `plugin/management.mjs` | 单次分析候选上限                 |
| `TIMELINE_JOURNAL_SCAN_LIMIT`               | 4000      | `timeline/index.mjs`    | 时间线扫描 journal 上限          |

## 5. 状态、审计记录与错误码怎么看、怎么查

### 5.1 审计记录位置与常用查询命令

Core/Topic 看 `<dataRoot>/journal/`，Spark 看 `sparks.json` 的 `ops`，L2 看 `<stateRoot>/l2/<scopeHex>.json`，工具重放看 `tool-ops`。面板「最近变更」与「投递体检」是更方便的入口。

```bash
# 用实际路径替换默认根；查看多宿主座位
ls -l ~/.dsh/shiori-data/.shiori-seats/

# 最近的事务文件（文件名含 operationId，内部 phase 才是提交真相）
ls -lt ~/.dsh/shiori-data/journal/ | head

# 查看某 scope 的 Spark 摘要（不要只凭 ops 推断卡片状态）
node --input-type=module -e '
  import fs from "node:fs";
  const p = process.env.HOME + "/.dsh/shiori-data/sparks/scopes/amber/sparks.json";
  const db = JSON.parse(fs.readFileSync(p, "utf8"));
  console.log({ records: Object.keys(db.records ?? {}).length, ops: Object.keys(db.ops ?? {}).length });
'

# 查看 L2 会话世代账；scopeHex 是 UTF-8 hex
node --input-type=module -e '
  import fs from "node:fs";
  const scope = "amber";
  const hex = Buffer.from(scope, "utf8").toString("hex");
  const p = process.env.HOME + "/.dsh/shiori-state/l2/" + hex + ".json";
  const db = JSON.parse(fs.readFileSync(p, "utf8"));
  console.log({ sessionEpochs: db.sessionEpochs, committed: Object.keys(db.committed ?? {}).length });
'
```

**排障纪律**：优先读 `error.code` 与 `error.details`（如 `details.reason`、`details.file`、`details.ioCode`），不要把本地化 message 当稳定接口。写失败与写后刷新失败要分开判断，不能把刷新异常报成写入失败。

### 5.2 常用错误码（`Error.code`）速查字典

#### A. 写入冲突、容量超限与参数校验

| `error.code`                          | 原因                                     | 处理                                                   |
| ------------------------------------- | ---------------------------------------- | ------------------------------------------------------ |
| `REVISION_CONFLICT`                   | expectedRevision 或队列版本落后          | 重读最新 revision 与正文，再基于新内容修改             |
| `BUDGET_REJECTED`                  | L0/L1/L2 超预算                          | 下沉专题、压缩卡片或调整水位；不要绕过预算直接覆盖文件 |
| `BUDGET_EXCEEDED`                  | 当前仅保留在协议错误码词表，未发现运行时抛出点 | 不要以它为实际写入错误的唯一判据；优先处理 BUDGET_REJECTED |
| `INVALID_INPUT`                       | 类型、必填项、未知键、路径或交叉关系错误 | 按字段名与 details 修正；不要猜 message 子串           |
| `NOT_FOUND`                           | 专题、卡片或计划不存在                   | 专题先 create；确认 scope 与对象类型                   |

#### B. 多宿主锁、挂载模式与权限拦截

| `error.code`     | 原因                           | 处理                                                                                          |
| ---------------- | ------------------------------ | --------------------------------------------------------------------------------------------- |
| `HOST_LOCKED`    | 其他座位持有写权               | 在写权宿主操作，或关闭它并等待 release 窗口                                                   |
| `LOCK_BUSY`      | 文件锁等待超时                 | 查持锁进程与锁年龄；不要在有活动写者时手删锁                                                  |
| `NOT_CONFIGURED` | 嵌入路径未配置根               | 正常 apply 会补默认根；检查直构/嵌入调用方                                                    |
| `UNSUPPORTED`    | 功能关闭或 active 根不可写降级 | 检查 mode、allowActive、organize/forgetting 开关与根权限；19 工具注册不等于业务写路径一定可用 |
| `UNAUTHORIZED`   | 数据销毁要求 owner principal        | 换用 owner 身份；不要通过 payload 伪造身份                       |
| `AUTHORIZATION_REQUIRED` | 整理计划或向导执行被取消、授权被撤销 | 重新发起并确认最新计划，检查调用 signal 是否已中止           |

管理 RPC 在业务层外还有传输错误码：`shiori/rpc-stopped`、`shiori/unauthorized`、`shiori/invalid-session`、`shiori/unsupported`；未分类异常会包装为 `INTERNAL`。这些码用于区分 RPC 停止、连接身份、宿主会话与方法可用性，不要与上面的业务错误码混为一谈。

#### C. 磁盘状态与文件系统异常

| `error.code`           | 原因                                      | 处理                                                                     |
| ---------------------- | ----------------------------------------- | ------------------------------------------------------------------------ |
| `INVALID_STATE`        | 账本损坏、YAML/UTF-8 格式错误、状态不一致 | 看 details.file；stateRoot 派生状态可在备份后重建，dataRoot 对照备份修复 |
| `IO_ERROR`             | ENOSPC、EACCES、EPERM 等                  | 查空间、权限与 details.ioCode                                            |
| `SEMANTIC_UNAVAILABLE` | 语义依赖、模型完整性、磁盘或推理失败      | 当前召回回退字面；修复模型后重建索引                                     |
| `NOT_IMPLEMENTED`      | 调用了预留能力，如 semantic.provider=api  | 改用 local 或等待实现，不要当作网络错误重试                              |

## 6. 高频故障排查速查表（Troubleshooting）

| 现象                         | 先查                                       | 判据与处理                                                                                           |
| ---------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| 改 hardCap 后启动失败        | `INVALID_INPUT` 字段                       | 水位默认按 ratio 派生；保持 `softChars ≤ targetChars < hardChars < hardCapChars`                     |
| 所有写操作 `HOST_LOCKED`     | 座位 JSON、诊断                            | 按 startedAt/instanceId 找持有者；关闭后等约 4 秒，PID 复用等 takeover 窗口                          |
| 手改 core 后仍显示旧内容     | 水位与 projections                         | 完整渲染超硬顶会回退最近合法投影；也可检查宿主其他人设段覆盖                                         |
| Spark 命中却不投递           | l2.enabled、scope、epoch、revision、投递账 | 同世代已 seen、卡归档/redirect、种子名额截断都会影响投递；literalHitIds 可区分“没识别”与“命中未入槽” |
| local 没有模糊召回           | provider、模型、索引、阈值                 | 首次开启不必阻塞计算历史卡；点击重建。失败回退字面不等于语义已成功                                   |
| 面板保存成功但策略没变       | 生效边界与诊断                             | volatile 只代表可热写；budgets/mode 等按装配快照，人设映射下一次调用读取                             |
| shadow 下面板无正文或没有工具 | 模式与挂载路径                             | shadow 仍挂载管理 RPC，但业务数据方法被 active 守卫拒绝，且不注册 19 工具；先切 active 并重启，不要误判为安装失败                          |
| 清除 dataRoot 后运行账还在   | 删除边界                                   | `destroyData` 只删 dataRoot；要清现场需另行处理 stateRoot，操作前确认路径                            |

## 7. 升级和恢复演练

1. 备份前停止共用这份业务数据的宿主，保存插件配置、dataRoot 与 stateRoot。后者包括撤销、诊断和使用历史，不能仅凭业务文件完整恢复。复测一律将两根指向独立副本。
2. 以 Node 24、已安装的宿主依赖、Git 和 tar 运行 `node scripts/verify-upgrade.mjs`。本地需有 v0.5.3 对应提交 `e310121`。脚本通过模拟绑定加载两版真实控制器，核对启动前后哈希、组键、目录装配、升级后新增正文与恢复副本。实际宿主投递需另外验证。
3. 只回退目录时先预览 expand-all。版本降级前另存升级后的双根和配置，移除旧版不接受的 toolMode（含 full）。0.5.3 重写组清单会丢弃 indexMode。不要让两个版本交替写同一库。
4. 交付前运行 `npm test`、`npm run test:release`、`npm run verify:package`。分别检查主池和串行池，区分跳过与通过。核对 package.json 的 files，仓库截图和技术文档不在安装包中。
