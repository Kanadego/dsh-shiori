# dsh-shiori

> DeepSeek Harness（DSH）与 Antigravity 同机按授权共享长期记忆的记忆插件：把记忆从对话流里搬出来，按「常驻核心 / 闪回卡片 / 按需长文」分层存放，满了下沉、旧了归档。

[![host](https://img.shields.io/badge/DSH-0.2.1--rc.2%20%E2%80%93%200.4.x-blue)](https://github.com/deepseek-ai/deepseek-harness)
[![npm](https://img.shields.io/npm/v/dsh-shiori)](https://www.npmjs.com/package/dsh-shiori)
[![downloads](https://img.shields.io/npm/dm/dsh-shiori)](https://www.npmjs.com/package/dsh-shiori)
[![license](https://img.shields.io/badge/license-CC%20BY--NC--SA%204.0-green)](LICENSE)

---

## 30 秒上手

在 DSH 宿主中安装，而不是只在项目目录里执行 `npm install`。桌面端可以打开应用内的「添加插件」窗口，输入 `dsh-shiori`，保持安装源为「npm 官方源」并确认；这里也支持填写 GitHub 仓库地址或本地目录路径。安装完成后，从插件管理器进入 `dsh-shiori` 详情页确认已挂载。

命令行或 Web profile 也可以这样安装：

```powershell
# 把插件安装到指定 profile（推荐）
dsh plugin --profile web add dsh-shiori

# 确认 profile 的组合配置里确实有 shiori 挂载项
dsh --profile web --dump-config
```

插件默认以 `shadow` 模式挂载：可以查看运行状态与诊断，但不注入记忆、不注册模型工具，也不替你写记忆。要启用模型工具和写入，可在首次打开面板时按向导填写默认人设卡并点击启用，或在 profile 的 `cordis.patch.yml` 中同时设置 `mode: active` 与 `allowActive: true` 后重启宿主：

```yaml
- id: shiori
  name: dsh-shiori
  config:
    mode: active
    allowActive: true
    dataRoot: '<盘符>:/memory/shiori-data'   # 记忆正文，Markdown / JSON 明文
    stateRoot: '<盘符>:/memory/shiori-state' # 可重建的运行账本
```

两个根目录也可以省略，默认分别落到 `<DSH_HOME>/shiori-data` 与 `<DSH_HOME>/shiori-state`（`DSH_HOME` 未设置时为 `~/.dsh`），且必须是两个互不嵌套的绝对路径。

支持两种上手方式：
- **DSH 接入或双端共享**：按上述步骤在 DSH 启用后，将仓库中的 `antigravity/` 原生插件接入 Antigravity；首次打开「Shiori 记忆」面板时选择「接入已有库」，向导会自动发现本机 DSH 记忆库，确认并勾选共享人设卡即可双端互通。
- **仅用 Antigravity 独立运行**：无需安装或启动 DSH，直接接入 `antigravity/` 原生插件，从 Antigravity 左侧栏或侧边栏打开「Shiori 记忆」原生面板，选择「新建独立库」一键建库或按引导复制升级旧库即可完整使用。

完整操作步骤见 [使用指南](docs/USAGE-GUIDE.md)。

## 一张表看懂记忆分层

| 层级 | 存什么 | 怎么进上下文 | 满了 / 旧了怎么办 |
| --- | --- | --- | --- |
| **L0 人设卡** | 身份、性格与说话规则 | 每轮常驻最开头 | 整卡替换，按工作区/会话隔离；跨端冲突时自动冻结该卡 |
| **L1 记忆核心** | 当前重要事实与约定 + 专题索引 | 每轮常驻 | 超软水位提示下沉到专题；超硬上限拒绝写入或回退合法投影 |
| **L2 闪回卡** | 原子记忆：梗、外号、小事实 | 平时占 0 字；命中触发词或本地语义近邻时浮出 | 同一轮周期防刷屏冷却；短期卡按保持率归档 |
| **L3 专题** | 项目档案、长篇笔记 | 只在核心占一行索引；按需读取全文 | 冷专题可归档并保留全文供检索；分组折叠可合并为一行 |

## 核心保障

- **双端按授权共享**：DSH 与 Antigravity 可在同一台电脑上共享获勾选授权的人设与记忆；未授权项目、子代理与未知入口均无法接触私有内容。撤权立即阻断后续私有读写与注入。
- **并发与冲突可恢复**：改用短事务写入与崩溃恢复，两端同时修改不同内容互不阻塞；同内容并发修改时保留双方版本供用户三栏对照处理，人设卡冲突自动冻结该卡直至用户在管理面板中完成裁决。
- **本地向量按需共享**：多端共享同一个本地向量推理进程，闲置后自动回收；检索超时或服务不可用时自动退回关键词匹配，不阻塞对话。
- **数据明文、卸载不删记忆**：长期数据与运行状态分根存放，卸载插件默认保留全部记忆；升级前备份与安全回退指引见 [使用指南](docs/USAGE-GUIDE.md)。
- **工具三档与管理隔离**：模型可见工具提供完整（19）、标准（12）、轻量（10）三档，并按宿主能力与角色进一步裁剪；授权管理、人设裁决与删库等操作仅向用户亲自打开的 DSH 面板或 Antigravity 原生界面开放，对话中的模型工具永远不可见也不可调用。

## 文档导航

| 文档 | 读者 | 回答的问题 |
| --- | --- | --- |
| **本文件 [README.md](README.md)** | 用户、评估者 | Shiori 是什么？怎样快速安装与启用？ |
| **[使用指南（docs/USAGE-GUIDE.md）](docs/USAGE-GUIDE.md)** | 普通用户（无需编程基础） | 面板怎么点？怎么共享、处理冲突、备份与排查？ |
| **[设计手册（DESIGN.md）](DESIGN.md)** | 开发者、维护者 | 0.7 的架构、模块边界、事务与恢复机制及排障路径是什么？ |
| **[Agent 索引（AGENTS.md）](AGENTS.md)** | 编码 Agent | 任务从哪个文件读起？固定契约和验证命令是什么？ |
| **[更新日志（CHANGELOG.md）](CHANGELOG.md)** | 升级者、发布人员 | 0.7 与 0.6.x 及更早版本的完整变更历史是什么？ |

## 最新大版本更新

> 以下仅保留最新大版本摘要；`0.6.x` 及更早版本完整记录已拆移至 [CHANGELOG.md](CHANGELOG.md)。

<details open>
<summary><b>v0.7.0</b></summary>

- **双宿主按授权共享与 Antigravity 独立可用**：新增 Antigravity 原生插件（钩子、stdio MCP 与「Shiori 记忆」原生 MCP App 管理面板），既可与 DSH 同机按授权共享同一记忆库（首次启动支持自动发现本机 DSH 记忆库一键接入，并共享核心记忆预算），也可不装 DSH 独立完成初始化、管理与双向受控写入；支持多根工作区一致授权核验、首次勾选共享人设卡、按工作区与宿主分别设置默认人设与实时撤权。Antigravity 已有对话禁止中途换卡，且采用首注 + 正常轮次稳态零重注 / 增量注入 + 压缩后按锁存人设重注机制，避免重复注入人设与核心记忆。
- **管理面板、DSH 0.4 兼容与主题隔离**：兼容范围扩展至 DSH `0.2.1-rc.2` – `0.4.x`；DSH 管理面板（wire 28）与 Antigravity 原生 MCP App 面板均支持全量记忆、冲突、共享与设置管理，同时把授权/裁决等管理通道与模型工具严格隔离；新增双端亮暗色四组合主题隔离、三栏冲突对照与原地编辑合并、支持平移/缩放/复位/跨簇连线与撤销的同源闪回图谱，以及大白话召回诊断。
- **短事务并发与崩溃恢复**：默认写入协调切为短事务模式（保留旧版座位模式回退），支持多端并发写不同目标、崩溃后恢复核验、独立于状态目录的物理库锁与版本守卫。
- **冲突合并与后台任期租约**：专题与核心支持安全三方合并与五种人工裁决；人设卡出现不同并发修改时同事务冻结该卡。多实例按存储来源隔离，后台整理任务通过递增任期租约防止重复生效。
- **闪回检索与共享向量进程**：未配置时默认语义阈值调整为 0.60（保留用户显式值），长消息裁剪为至多 192 个码点并排除引用、代码围栏与日志块；新增 150ms 总预算与关键词兜底、四态投递账及多端共享本地向量进程（空闲 120 秒回收）。
- **升级与回退**：支持 0.6 库副本安全升级与版本隔离保护；升级前备份与回退指引见 [使用指南](docs/USAGE-GUIDE.md#upgrade-07) 与 [DESIGN.md](DESIGN.md)。

</details>

## 许可

[CC BY-NC-SA 4.0](LICENSE)（署名 · 非商业性使用 · 相同方式共享）
