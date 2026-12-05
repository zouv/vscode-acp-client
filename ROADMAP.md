# 开发路线图 / Roadmap · vscode-acp-client

> **这是什么**：本项目**总体开发计划**的单一事实源——要做什么、做到哪了、还剩什么。
>
> **三文档分工（别重复存放同一内容）**：
> - **本文件（ROADMAP）**= 计划与完成度：条目粒度，✅ + 日期 + 一句话结论；**不堆实现细节**。
> - **`CHANGELOG.md`** = 发布变更记录：面向使用者、按版本组织（Keep a Changelog），细节归这里。
> - **`HANDOFF.md`** = 会话接力：只留「还在路上」的活（当前状态/待验证/下一步），不放已完成清单。
>
> **维护铁律（见 AGENTS.md §5.2）**：任务/里程碑完成 → 对应条目打 ✅ + 日期；新规划/优先级调整 → 更新大纲表；已完成的实现细节写 CHANGELOG，本文件只留条目级摘要。

---

## 总进度（2026-11-04 更新）

**M1 独立化重构已交付 ✅ + v1.0.1 已发布 ✅（2026-10-12）**；此后 M2/M3/M4/M5 均已完成，
**v1.4.0 已发布（2026-10-21）**：设置面板、新输出自动展开、连接预热 + 本地运行时缓存、
会话中键关闭、首帧提示，以及仓库内个人/本机信息清理。**v1.4.1（2026-10-22）**：设置子面板排版、
Edit 对齐，以及 `docs/dev-workflow.md` 的「隐私与个人信息」检查指南。下一阶段：Marketplace 上架、
Codex 端到端、宿主实测验收与打包瘦身。**2026-10-25**：项目体检后完成底层 P0 修复（P1-5）与 agent 差异收敛（P1-6），
Codex 支持（P1-1）只剩真机验证；体检出的其余缺口记为 P1-7～P1-9、P2-6～P2-9。
**v1.5.0（2026-10-25）**：Codex 换新适配器、API Key 认证与登出、命令输出渲染，底层 P0 修复（P1-5 / P1-6）。
**v1.6.0（2026-10-27）**：用户反馈两批落地——会话 tab 右键「同目录新建 / 复制」、每 agent 默认 Effort、
单行选区的文件行引用、地址栏按钮观感统一；四个选择器图标与两行选项、Agent 自定义 picker、
Recently used 条数可配、tab/目录提示分色、Markdown 渲染预设。明细见 `CHANGELOG [1.6.0]`。
**v1.8.0（2026-10-28）**：消息面板交互——滚轮不再被卡片内滚动条打断（点进卡片才滚它）、
一张卡只留一条滚动条、地址栏 **Tail** 自动追尾按钮、Tail/Times/自动展开/大纲严格会话级、
最近目录去重与可删除、地址栏图标重画。明细见 `CHANGELOG [1.8.0]`。
**v1.8.2（2026-10-28）**：输入卡交互——空输入 / 纯空白时 **Send 灰置**、`/` 命令面板点空白即收起、
**Effort 图标**换形放大；另修复地址栏开关会把设置面板刚写入的偏好重置回默认值。
明细见 `CHANGELOG [1.8.2]`。
**v1.9.0（2026-11-02）**：项目审查整改、连接恢复与长会话渲染优化；依赖审计清零，保持 VS Code 1.85 兼容。明细见 `CHANGELOG [1.9.0]`。
**v1.9.1（2026-11-03）**：消息区滚动体验修复——横向滚动条与横向-only 内容不再截获纵向滚轮，补齐中键嵌套保护、Tail 追尾和压缩会话完整历史回放。明细见 `CHANGELOG [1.9.1]`。
**v1.9.2（2026-11-03）**：Jump / Tail 语义修正——Tail 关闭时 Jump to latest 恢复当前会话追尾且不改新会话默认值；修正草稿/关闭会话的 Tail 归属与重载偏好顺序。明细见 `CHANGELOG [1.9.2]`。
**v1.10.0（2026-11-04）**：Side Chat 临时侧边会话发布——`/side` 与消息选区右键打开基于 ACP fork 的旁路会话；单面板多标签、UUID + 来源标题、Main/Side 工具栏状态隔离与关闭清理已完成，真实 agent 人工验收待做。明细见 `CHANGELOG [1.10.0]`。
**v1.11.0（2026-11-05）**：聊天面板增强——Mermaid 图表（限高/50–200% 缩放/原文切换）、代码块语法高亮、历史会话与目录抽屉搜索、大纲 Messages/Cards 双 tab、Tail 两角 + 淡渐隐；同步修复滚动条拖拽与 Tail 抢视口、底部中键/滚轮误关 Tail，两个下拉改为按面板剩余高度滚动。明细见 `CHANGELOG [1.11.0]`。
**v1.14.2（2026-11-11）**：新建会话首条消息的界面时序优化（回车即清空输入框、会话一就绪就切页签/显示消息，配置应用只挡发送）、目录搜索无结果可直接采用搜索框路径、输入框图片/文件引用在 prompt 发出时即清空。明细见 `CHANGELOG [1.14.2]`。
**v1.14.1（2026-11-10）**：Mermaid 稳定性与页签拖拽修复——修复图表/原文切换与双击工具栏空白导致的 webview 渲染进程崩溃（灰屏），Diagram/Source 固定靠右；重启后待恢复页签可拖拽、其余页签可插入其排序；Agents 徽标移到模型选择器右侧。明细见 `CHANGELOG [1.14.1]`。
**v1.15.0（2026-11-12）**：上下文用量 Tip（点圆环弹出图表：增长曲线 / 本轮 token 构成 / 费用 / 额度 / `/compact` 与 Dashboard 入口，圆环按提示与输出双色）、页签右键「New Session to the Right」、New Session in This Folder 改为预填目录的草稿、草稿页签可拖拽排序、页签多时按浏览器方式压缩宽度。明细见 `CHANGELOG [1.15.0]`。
**v1.16.0（2026-11-13）**：Webview 灰屏自救命令（只重建面板，不动扩展宿主与在跑轮次）、多根工作区默认 cwd 跟随活动编辑器 + `vac.autoAddWorkspaceFolders`（默认关）、输入卡 Files or folders 支持目录、Custom models 移除行内上下按钮并保留手柄键盘排序、模型菜单内置项与自定义模型顺序修正。明细见 `CHANGELOG [1.16.0]`。
**v1.16.1（2026-11-13）**：修复设置面板写入 `vac.*` 配置时键被重复加 section 前缀（“not a registered configuration”）。明细见 `CHANGELOG [1.16.1]`。

---

## ✅ 已交付里程碑

- **v1.21.3**（2026-12-05）：状态圆点提示、页签落点修正。
- **v1.21.2**（2026-12-03）：文件路径链接右键 Copy path、点击链接不再让消息卡片跳动、置顶卡链接不再误跳、历史目录筛选 chip 单候选时可见，见 `CHANGELOG`。
- **v1.21.1**（2026-12-03）：`/` 命令列表分组展示、页签分组与未分组页签交错顺序、浮动插入线、分组内活动页签组色、二级菜单悬停修复，见 `CHANGELOG`。
- **v1.21.0**（2026-12-03）：会话页签分组（群组模式）、列表搜索模糊匹配、上下文圆环悬停/点击、`/` 与恢复中状态修复、链接右键复制，见 `CHANGELOG`。
- **v1.20.0**（2026-11-29）：按提供商分组（`vac.modelProviders`，Claude + Codex，一份配置可双端点）、草稿页切换 Agent、模型菜单分段与 "(供应商) 模型名"、表单预览对齐 Claude Code，见 `CHANGELOG`。
- **v1.19.3**（2026-11-27）：聊天面板固定功能键 F2/F3/F4、流式输出不再关闭右键菜单/浮层、移除标题栏 New Conversation / Attach File 两个按钮，见 `CHANGELOG`。
- **v1.19.2**（2026-11-23）：长会话首条消息裁剪修复、会话目录地址栏色块与抽屉对齐、开关按钮悬停底色，见 `CHANGELOG`。
- **v1.19.0**（2026-11-21）：Codex/Claude 对齐、适配器 fork、默认 Agent，见 `CHANGELOG`。
- **v1.18.0**（2026-11-19）：历史列表/目录/模型交互增强，见 `CHANGELOG`。
- **v1.16.0**（2026-11-13）：灰屏自救、多根工作区、目录附件与模型菜单排序，见 `CHANGELOG`。
- **v1.15.0**（2026-11-12）：上下文用量 Tip、页签右键新建/拖拽，见 `CHANGELOG`。
- **v1.14.2**（2026-11-11）：首条消息时序、目录搜索直用与引用清理，见 `CHANGELOG [1.14.2]`。
- **v1.12.0**（2026-11-06）：Chat 快捷键、Read 高亮、模型排序与历史上限，见 `CHANGELOG`。
- **v1.11.0**（2026-11-05）：Mermaid、高亮、双列搜索、大纲双 tab、Tail 与滚动修复，见 `CHANGELOG [1.11.0]`。

### v1.10.0 ~ v1.9.0 · Side Chat / Tail·Jump / 滚动与压缩回放 / 审查整改 ✅（2026-11-02 ~ 11-04）

Side Chat 临时会话、Tail 与 Jump 归属、消息区滚动与压缩历史完整回放、审查 14 项缺陷修复均已交付；真实 agent 与真机布局验收未执行。明细见 `CHANGELOG [1.10.0]` / `[1.9.2]` / `[1.9.1]` / `[1.9.0]`。


### v1.8.2 · 输入卡交互优化（2026-10-28）

Send 在输入框为空或只有空白/换行（且无附件）时灰置（轮次中的 Stop 始终可点）；`/` 命令面板
支持点空白处收起；Effort 选择器图标换成三根递增的信号条并放大到 14px。另修复：点地址栏
Tail / Times / 自动展开 / 大纲开关会把设置面板刚写入的偏好（如 Markdown style）重置回默认值。
细节见 `CHANGELOG [1.8.2]`。

### v1.8.1 · Markdown 预设与滚动条（2026-10-28）

设置 → Appearance 的 **Markdown style** 重做并扩充为 **Follow editor / GitHub / Obsidian / Typora /
Atom / Minimal / Things** 七档：每档同时改排版与配色，明暗主题各有一套取值，高对比度主题回落编辑器配色。
面板内所有滚动区（工具卡、推理块、代码块、宽表格）统一为细滚动条；地址栏 Tail 按钮移到自动展开左侧。
细节见 `CHANGELOG [1.8.1]`。

### v1.8.0 · 消息面板交互（2026-10-28）

滚轮在卡片上不再被卡片内的滚动条吃掉：**点进**卡片才滚卡片、指针移出即回到面板；一张卡片只留一条
纵向滚动条。新增地址栏 **Tail**（自动追尾，滚动即取消）。Tail / Times / 自动展开 / 大纲改为严格的
会话级状态（只影响当前会话，新会话才继承）。目录抽屉「Recently used」可按目录同一性去重、可单条删除。
细节见 `CHANGELOG [1.8.0]`。

### v1.6.0 · 会话操作与输入体验（2026-10-27）

会话 tab 右键 **New Session in This Folder / Duplicate**；设置 → Chat 的每 agent 默认 Effort 与
**Recently used 目录条数（3–16）**；输入卡模式/模型/Effort 与 Agent 选择器换成图标 + 名称/说明两行；
会话 tab 与目录图标悬停提示分色；设置 → Appearance 的 **Markdown 渲染预设**（editor / github /
compact / reading）。细节见 `CHANGELOG [1.6.0]`。

### M5 · 设置面板与交互（2026-10-21，v1.4.0）

Tab 栏右侧**设置面板**（General/Chat/Appearance/Advanced，左侧分组导航；固定尺寸；配置项与面板偏好双向同步；
默认目录带系统选择器；第二批补齐子代理分组、输入卡尺寸、每个 agent 默认模型、发送快捷键、自定义模型列表
与 Agent 配置编辑器、运行时缓存操作）、**新输出自动展开**（地址栏开关，按会话记忆 + 卡片类型白名单 +
展开限高，历史回放不展开）、会话 tab **中键关闭**（运行中会话弹原生二次确认）、打开面板即自动连接、
`+` 紧跟最后一个 tab、首帧 `Starting VAC…` 占位，以及仓库内个人/本机信息清理。
细节见 `CHANGELOG [1.4.0]`。

### M4 · 体验修复与诊断（2026-10-21，v1.4.0）

用户一轮 5 项反馈：滚动疑难问题的定向埋点（`cov`/`gap`/`wheel`/`heal-skip`）、**连接预热 + npx 本地运行时缓存**
（实测 11–17s → ~0.6s）、恢复会话的 IDE 环境标注、会话 tab **Copy Session ID**、草稿页模型选择先落位与模型变更诊断。
细节见 `CHANGELOG [1.4.0]`；真机验收步骤见 `HANDOFF.md`。

### M3 · ACP 能力补齐（2026-10-16）

`session/delete`（真删除会话）、`session/fork`（从助手消息分叉）与 **sub-agent 子会话**（声明 draft
`subagents` 能力 + 卡片/取消）三项落地；fork 适配器升级到上游 **v0.91.0**（保留自研 `_meta.extraModels`）。
另产出 [`docs/acp-protocol.md`](docs/acp-protocol.md) —— ACP 协议接口 + claude-agent-acp 功能对照表
（逐条标「已用 / 值得补 / 暂不用」）。细节见 `CHANGELOG [1.3.0]`。

### M2 · 上架前打磨（2026-10-13）

v1.0.3：修「目录筛选菜单被会话行盖住」（绘制顺序）、插件正式图标（侧边栏 / 徽标 / 编辑区标签页
三处，此前 `resources/icon.png` 是坏文件）、README 重写为开源项目门面。细节见 `CHANGELOG [1.0.3]`。

v1.0.4：会话 tab 目录徽标的字号分档与圆角（含「3 个字母被挤成两行」的修复）、默认 Claude Code
适配器换源、README 与全仓库文档去除前身 fork 痕迹。细节见 `CHANGELOG [1.0.4]`。

v1.1.0：对齐 Claude Code 的 AskUserQuestion 面板 —— 表单选项的 **preview 就地展开**、回答后的
**回执卡标出所选**（可折叠 + `Answered · N questions`）、宿主侧**结构化答案落库**；另修订会话 tab
目录徽标的排版（3 字母「上 2 下 1」、4 字母 2x2 贴紧、悬停补状态）并把 Dashboard 的「在编辑区打开
聊天」搬进视图标题栏。细节见 `CHANGELOG [1.1.0]`。

### M1 · 独立仓库 + 底层重构 + Dashboard 骨架（2026-10-12）

重建为自主演进的仓库：底层按性能与扩展性重写，双渲染路径合并为单一
Chat 面板子系统，新增侧边栏 Dashboard（用量统计）。细节见 `CHANGELOG [1.0.1]`。

- 版权：仓库只保留本项目自己的 MIT 版权。
- 构建：webpack → esbuild；新增 vitest 纯逻辑测试层。
- 命名空间：`acpc.*` → `vac.*`（命令 / 配置 / 视图 / 上下文键 / Memento key）。

---

## 📋 总体开发大纲（按优先级）

### 🔴 阻塞项（等外部条件）

| # | 任务 | 说明 |
|---|------|------|
| - | （暂无） | - |

### 🟡 近期规划

| # | 任务 | 说明 |
|---|------|------|
| P1-1 | Codex 链路端到端验证 | 🚧 2026-10-25：换新包、握手探针实测能力、API Key 认证 + 登出、`_meta` 终端输出渲染已完成；2026-11-19 默认切到 `github:zouv/codex-acp#main`（跟踪上游 2.8.0）并补齐 UI 侧差异（agent 文案、Fork/Rewind 门禁、自定义模型过滤、`/compact`、模型名回退）；**剩真机跑一轮带命令的会话**，并核对 `CodexUsageSource` 口径 |
| P1-2 | 宿主实测验收 | `npm run dev:host` 目视验收 Dashboard 与聊天面板的渲染、统计数字是否对得上 |
| P1-3 | 打包体积瘦身 | `dist/extension.js` 当前生产包约 1.71 MiB（2026-11-01），主要来自 ACP SDK 全量引入；评估按需引入或裁剪 |
| ~~P1-4~~ | ~~首次发布~~ | ✅ 已完成（2026-10-12）：v1.0.1 已打 GitHub Release 并附 `.vsix`；市场发布见 P2-5 |
| ~~P1-5~~ | ~~底层 P0 修复~~ | ✅ 2026-10-25：`session/new` 失败不再杀进程、布尔配置项按协议上线、认证重试覆盖 load/resume/prompt |
| ~~P1-6~~ | ~~agent 差异收进 `AgentProfile`~~ | ✅ 2026-10-25：转录补全与嵌套策略按 kind（`transcriptStore` / `nesting`），不再按名字 |
| ~~P1-7~~ | ~~终端与写文件健壮性~~ | ✅ 2026-11-01：shell-free argv、进程树回收、UTF-8 解码、释放资源；dirty 文档拒绝写入，clean 文档 WorkspaceEdit + save。终端输出保留到扩展销毁 |
| P1-8 | 连接健壮性 | ✅ 2026-11-02：initialize 超时、有界退避 resume 恢复（不重发 prompt）、手动恢复去重、配置重载提示；取消/晚到防护、销毁、两桥、ownership 与 traffic 默认关闭。仅 resume-capable agent 自动恢复，真实账号验收另做 |
| P1-9 | SDK 新更新类型 | `plan_update` / `plan_removed`（声明 `plan`，Codex 才发结构化计划）、`notice`、`compaction_*`（compaction 已于 2026-11-02 接入为独立 compact 记录）；评估 SDK 2.x 升级 |
| ~~P1-10~~ | ~~Codex 与 Claude 的 UI 体验对齐~~ | ✅ 2026-11-19：空态卡按 agent 命名、消息级 Fork/Rewind 按 `AgentProfile.messageFork` 门禁（Claude/Codex 均支持）、自定义模型按 `customModels` 过滤、`/compact` 按 `availableCommands` 显隐、Dashboard 新增 `vac.dashboard.codexSessionsDir`、补齐 OpenAI 定价与模型名回退；`vac.agents` 排序改为尊重配置顺序 |

### 🟢 远期 / 增强

| # | 任务 | 说明 |
|---|------|------|
| P2-1 | Dashboard 第二轮 | 按 `docs/dashboard-design.md` 的扩展点补：按项目/模型的时间趋势、导出、更细的成本拆分 |
| P2-2 | 价格表校验 | `dashboard/usage/pricing.ts` 的 `PRICING_AS_OF` 与各档价格需按官方口径复核。2026-11-19 已补 Codex/OpenAI 常用型号（gpt-5-codex、gpt-5.1-codex、o3、o4-mini 等） |
| P2-3 | 更多 agent 接入 | 保持「加 agent 只动 `agents/AgentProfile.ts` + 配置」这一约束不被破坏；能力位现有 `transcriptStore` / `nesting` / `messageFork` / `customModels` |
| P2-4 | ~~记录区长对话性能~~ | ✅ 2026-11-02：增量文本、合帧、预览与 prose 缓存、流式 Markdown 稳定块/尾块及原生正文渲染窗口；保留记录 DOM（非 DOM 卸载式虚拟列表），详见 `arch/chat-performance.md` |
| P2-5 | 上架 VS Code Marketplace | 注册 publisher、准备图标与截图、按 vsce publish 流程发布。**图标已就绪**（2026-10-13，`resources/icon.{svg,png}` 由 `npm run icon` 生成）；截图待补 |
| P2-6 | Diff 审阅 | 工具卡的 diff 用 VS Code diff 编辑器打开；接受 / 拒绝；按轮次回滚 |
| P2-7 | 会话级 MCP 注入 | `vac.mcpServers` 配置 → `session/new` 的 `mcpServers`（按 agent 的 `mcpCapabilities` 过滤） |
| P2-8 | 编辑器上下文 | 发送选区 / 当前文件 / Problems 诊断到聊天；评估 `document/did*`（UNSTABLE） |
| P2-9 | 拆分 `ChatPanelHost` | 4.4k 行：按设置 / 历史 / 恢复 / 草稿 / 更新投影拆控制器，host 只做路由 |
| ~~P2-10~~ | ~~上下文用量面板~~ | ✅ 2026-11-12：输入卡圆环可点击，弹出用量 Tip（增长曲线 / 本轮 token 构成 / 费用 / 额度 / `/compact` 与 Dashboard 入口）。细节见 `CHANGELOG [1.15.0]`，实现说明见 `arch/chat-panel-usage.md` §5.59 |
