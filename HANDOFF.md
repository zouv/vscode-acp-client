# 接力进度 / Handoff

> **这是什么**：AI 断点续作的「交接包」。只放**还在路上**的状态；计划归 `ROADMAP.md`，发布细节归 `CHANGELOG.md`。
> **冷启动 4 步**：读 `AGENTS.md` → 按 `ARCHITECTURE.md` §0.5 路由只读相关文件 → 读本文件「当前任务 / 下一步」→ 从下一步第一条动作开始。
> **维护约定**：每完成一个子步骤即时更新；本文件超过 150 行视为堆积超标。

## 状态快照

- **最近更新**：2026-12-03
- **整体状态**：**v1.21.0 已发布**（2026-12-03，提交 `600c1b4`，标签 `v1.21.0`，Release 附 `vscode-acp-client-1.21.0.vsix`）：会话页签分组（群组模式）、列表搜索模糊匹配、上下文圆环悬停/点击、`/` 命令面板与恢复中状态修复、链接右键复制。**真机验收未做**（见「当前任务」）。
- **当前分支（必填）**：`main`。
- **最后验证状态**（2026-12-03，本轮改动）：`npm run lint` / `npm run typecheck` ✅；`npm run test:unit` **484 / 52 文件** ✅；`npm test`（真实宿主）**878 passing / 0 failing** ✅；`node scripts/check-webview-client.mjs` ✅；`sh check-docs.sh` ✅。

## 当前任务（In Progress）

- **`/` 命令列表展示 + 页签交错顺序（2026-12-03，未提交）**：`renderSlash` 改为 Commands / Skills 分组标题 + 图标 + 命令名 + 单行省略描述；`tabGroups.layout` 支持分组段与未分组页签交错，拖动落点改用整条栏共用的浮动插入线（`.tab-insert`），修分组图标左侧与组间空隙的判定；分组内活动页签整圈用组色。已补 `chat-client` 回归测试，见 `CHANGELOG [未发布]`。

- **右键菜单二级菜单悬停修复（2026-12-03，未提交）**：`contextMenu.ts` 的 `makeMenuItem` 增加 `inSub` 参数——只有根菜单项在悬停时收起二级菜单；二级菜单子项不再关掉自己的菜单。已补回归测试，见 `CHANGELOG [未发布]`。
- **分组页签高亮 / 跨组拖拽落点修复（2026-12-03，未提交）**：分组内活动页签整圈改用组色（不再混主题蓝）；跨组拖动同时显示目标组高亮 + 目标组内插入线，拖出分组也能看到未分组区的落点线。见 `CHANGELOG [未发布]`。

- **会话页签分组（群组模式，2026-12-03）——实现与自动验证完成，待真机验收**：
  - 已实现：未分组页签在前、分组段（组徽标 + 成员）随后；点击组图标收起/展开；收起活动组后焦点回退；右键页签的 **Group** 一级菜单（新建/移动/移出在二级）；右键组图标改名 / **Color** 二级菜单（带颜色块）/ 删除（可勾选同时关闭会话，默认不勾）；组图标拖动排序；页签跨组拖动或拖出为未分组；恢复提问期间隐藏分组图标（Restore 恢复 / New session 丢弃）；组定义、归属与收起状态存 `UiPrefs.tabGroups`。
  - 同时：页签拖动不再有跟随鼠标的浮影（源页签淡化 + 插入线 / 目标组高亮）；右键菜单加分隔线；Markdown 链接右键可 **Copy link address**。
  - 真机验收点：① 分组段底色/底线/徽标（浅色 + 深色）；② 收起/展开与焦点回退；③ Group 二级菜单新建/移动/移出；④ 组图标 Color 二级菜单颜色块与生效；⑤ Delete Group 勾选关闭会话；⑥ 拖动页签跨组/拖出/组内排序；⑦ 拖动组图标排序；⑧ 恢复卡片出现时无分组图标，Restore 后恢复、New session 后丢弃；⑨ 拖动时无跟随鼠标的浮影；⑩ 菜单分隔线与链接 Copy。
  - 设计参考：`D:/Git/zgame/zgame_ai_coding/ai-gather/ux-ui-design-standards/docs/modules/06-grouped-tab-strip/README.md`（只取群组模式）。
- **上下文圆环点击恢复 + 点击反馈（2026-12-03）**：悬停预览保留；点击钉住/再点关闭；点击时圆环脉冲反馈，面板打开期间保留底色。待真机确认观感。

- **面板五项改进的真机验收（实现与自动验证已完成，待人工确认）**：
  1. 目录地址栏 / 会话历史抽屉搜索：输入 `deskbox` 应命中 `desk-box`，输入 `deehar` 应命中 `Deepseek-harness`（`_`、`.`、空格同理）；两处行为一致。
  2. 会话页签右键 → `New Session in This Folder`：新草稿应继承源会话的目录**和 agent**；草稿页地址栏的 Agent 图标仍可切换。
  3. 页签栏右侧默认 Agent 按钮：应有与地址栏目录栏相同的底色圆角色块，显示品牌图标 + 下拉三角（**不显示 Agent 工具名**）；打开菜单时描边高亮。
  4. 输入框下方 `/` 按钮：弹出命令列表后**再点一次收起**；点击列表项应把 `/命令 ` 写进输入框（悬停高亮不再让点击失效）。
  5. 输入框上下文圆环：**悬停即显示**信息面板、移出关闭；点击不再触发面板（点面板外 / Esc 仍可关闭）。
  6. 新开面板点 "Restore 1 session"：恢复完成前中间应显示 **"Restoring 1 session…" + 转圈**，不再提前显示 "Claude Code is ready"；恢复完成后回到正常内容。
  - 涉及文件：`html/client/dom.ts`、`tabs.ts`、`contextMenu.ts`、`boot.ts`、`composer.ts`、`contextTip.ts`、`html/styles.ts`、`tabs.spec.ts`、`dom.spec.ts`、`src/test/chat-client.test.ts`。

- **v1.20.0 真机联调与验收（实现、自动验证与发布均已完成；以下只列待人工确认的点）**：
  - 0（回归）：Model providers 编辑 → Done 应立刻关掉子面板；草稿页模型菜单出现提供商分组（名称 + 协议标签 + 分隔线，行缩进）；配一个 `openai` 提供商给 Claude 用时显示"only available to Codex agents"。
  - 0b：草稿页点地址栏 Agent 图标 → 弹出列表可切换（只影响该草稿）；切换后模型/命令候选与历史抽屉都跟着换；会话页该图标不可点、悬停写明 "fixed for this session"；草稿页与 Codex 会话并存时历史列表不再串台。
  - 0c：Model providers 连续 Add provider / Add model、边输入边看是否还会闪或被覆盖（不应再重建卡片；非法条目只在下方提示）；API key 的眼睛可切明文；提供商会话的模型菜单有该提供商一段（不再空白），按钮显示 "(供应商) 模型名"。
  - 0d：同一 id 的 anthropic / openai 两份配置都能保存（旧数据里被丢的那份要重新加）。
  - 0e：同一供应商填 Anthropic + OpenAI 两个端点后，Claude 与 Codex 各开一条会话，确认两者都走对 URL（`vac.logTraffic` 看 `_meta.claudeCode.options` 与进程启动 env）。
  - 0f（表单预览对齐 Claude Code）：让 agent 发一个带选项 preview 的 AskUserQuestion，窄面板上下排、宽面板（≥576px）左右排；悬停/键盘切换选项时预览跟着换；多选不出现预览面板。
  - 1（Claude）：加一个 anthropic 提供商（baseUrl + key + 模型），选中后建会话；确认请求真走该 baseUrl；重启后从历史重开仍走同一提供商。
  - 2（Codex）：加一个 openai 提供商，建会话确认起了**独立进程**（日志 `Spawning agent "Codex CLI@<id>"`）、会话可恢复、默认 Codex 会话不受影响。
  - 3：删掉还被历史引用的提供商后，打开旧会话应退回基础 agent（不崩）。
  - 已知风险：Claude 若本机未登录且只用第三方提供商，`initialize` 阶段的登录检查是否放行未实测（`ANTHROPIC_AUTH_TOKEN` 已给占位值）；Codex 只支持 Responses 协议。

- **v1.19.3 真机验收（实现、自动验证与发布均已完成）**：
  1. **流式输出不再关浮层**：`html/client/dom.ts` 新增 `isTranscriptScroll`，`contextMenu.ts` / `popover.ts` / `tabs.ts`（默认 Agent 菜单）的 document `scroll` 监听忽略来自记录区（含工具卡内层）的自动追尾滚动；其他滚动 / 点击 / resize 仍关闭。
  2. **移除视图标题栏按钮**：`package.json` 的 `view/title` 删掉 `vac.newConversation` 与 `vac.attachFile`（命令仍在命令面板）。
  3. **固定功能键**：`html/client/shortcuts.ts` 的 `fixedAction` / `blockedFixed`：F2 → `tabs.renameActive`（与右键 Rename 同一浮层）、F3 → `sessionMenu.toggle`（搜索条打开时 F3 归 `findBar` 的"下一个命中"）、F4 → `directoryMenu.toggle`（空态 `#cwdBtn` disabled 不响应）；对应 JS 模块已导出 `toggle` / `renameActive`。
  4. 真机验收点：流式输出时右键页签菜单保持打开；改名浮层不再被输出打断；F2/F3/F4 各按两次开/关；搜索条打开时 F3 仍是下一个命中；空态按 F4 无反应；标题栏只剩 Open-in-editor / Stop / Disconnect 等原有按钮。
- **v1.19.0 / v1.19.1 / v1.19.2 / v1.18.0 真机验收**（实现、自动验证与发布均已完成）：
  1. **草稿快照**：重载 → 默认 Agent 选 Codex → 点 `+`，模型 / 推理强度 / 模式选择器与 `/` 命令是否出现；若仍空，查 `~/.vac/vac.log` 的 `listDraftOptions for Codex CLI:` 行。
  2. **Agent 标识**：页签悬停时 ID 前有品牌图标；地址栏目录前有图标（草稿跟默认 agent）；历史抽屉标题行只有图标、悬停显示名称；Agents 树根节点有品牌图标。默认 Agent 下拉的图标/勾选是否居中对齐；浅色/深色主题各看一眼。
  3. **v1.19.0 遗留 7 条**：只配 Codex 的空态文案；Codex Fork/Rewind；模型菜单有自定义模型；Tip 模型名与 `/compact`；`codexSessionsDir` 重扫；默认 Agent 双向同步；下拉不被裁切。
  4. **v1.18.0 复验 4 条**：自定义模型新增后立即出现在草稿候选；目录抽屉前缀路径的 `Use this directory`；历史列表宽度 600 与面板收缩；历史目录菜单排序与「还原」。

> 更早的验收细节见 `docs/03-验收清单.md`；更早的会话记录查 git log。

## 阻塞 / 待决策

- **上架前的截图**：README 与 Marketplace 列表都还没有截图（`ROADMAP.md` P2-5）。

## 下一步（Next Steps）

1. `npm run dev:host` 验收本轮面板三项改进（搜索 `deskbox` 命中 `desk-box`；New Session in This Folder 继承 agent；默认 Agent 按钮新样式），同时跑一遍 `npm test`（真实宿主）。
2. 按「当前任务」里提供商分组的 3 条联调；顺带验收 v1.19.3：流式输出时页签右键菜单 / 改名浮层保持打开；F2/F3/F4 开/关；搜索条打开时 F3 行为；空态 F4 无反应；标题栏两个按钮已消失。
3. 按「当前任务」里 v1.19.x 四条做真机验收；发现问题在 `CHANGELOG.md` 的 `[未发布]` 记修复并补测试。
4. 验收通过后继续 `ROADMAP.md`：P1-8 连接健壮性 → P1-9 SDK 更新类型 → P1-3 打包瘦身。

## 如何运行 / 测试（Quick Verify）

- 运行：`npm run dev:host`（宿主内 `Ctrl+R` 重载）。
- 构建：`npm run compile`；生产打包 `npm run package`；`npm run vsix`（产物落 `release/`）。
- 图标：`npm run icon`（改 `scripts/make-icon.mjs` 的 `MARKS` 后重跑；`resources/icon.*` 是生成物）。
- 校验：`npm run test:unit`（vitest，秒级）· `npm test`（编译 + lint + 真实宿主；shell 带 `ELECTRON_RUN_AS_NODE=1` 时用 `env -u ELECTRON_RUN_AS_NODE npm test`；最低宿主 `VSCODE_TEST_VERSION=1.85.0`）。
- lint / 类型：`npm run lint` · `npm run typecheck`；文档体检：`sh check-docs.sh`。
- agent 探针：`node scripts/probe-agent-init.mjs --agent "npx -y github:zouv/codex-acp#main" --session --extra-model vac-probe-model`（会留一个空会话；输出含本机模型配置，别提交）。

## 关键决策记录（仍未过时）

- **继续走 ACP**：不用 Anthropic 专有 SDK；当前只接 Claude 与 Codex。
- **agent 差异集中在 `agents/AgentProfile.ts`**：UI 需要的差异按 kind 取（`transcriptStore` / `nesting` / `messageFork` / `customModels`），**不按配置名判断**；能力位随 `SessionMeta` 下发。
- **消息级 fork 是 ACP 的 AIR 扩展**：`_meta.jetbrains.air.fork`（`version: 1` + `messageId`），Claude 与 codex-acp 都认；`messageFork=false` 的 agent 保留菜单但提示不支持，宿主同时拒绝。
- **Codex 用量不是 `usage_update`**：只在 `PromptResponse.usage` 与 `_meta.quota` 给单轮 token，圆环/Tip 数据不完整；要完全对齐需适配器补 `usage_update`（优先上游 PR）。
- **两个适配器都走 fork 的 `#main`**：`zouv/claude-agent-acp` 与 `zouv/codex-acp` 的 main 跟踪上游，仅在上游未支持时保留定制；同步流程见 `docs/dev-workflow.md`。
- **Codex 自定义模型由 fork 承担**：`_meta.extraModels` 随 `session/new|load|resume` 下发，fork 追加进 model 配置项；官方 npm 包不支持，迁移表会换到 fork。
- **不声明 `_meta.terminal_output(_delta)`**：Codex 不声明也会发；Claude 会因此改走 `_meta` 终端输出、改变 Bash 渲染。
- **图标只有一个几何源**：`scripts/make-icon.mjs` 同时产出 SVG 与 PNG；PNG 必须以二进制提交（`.gitattributes` 已钉）。
- **列表浮层谁画在上面**：靠抬 `#history .outline-head` 的 `z-index`；详见 `arch/chat-panel-sessions.md` §5.24。
- **草稿快照以文件为准**（2026-11-21）：`globalState` 按窗口缓存，跨窗口不可靠；`<globalStorage>/draft-options.json` 是权威副本。

## 待解问题 / 给用户的提问（Open Questions）

- Dashboard 价格表（`PRICING_AS_OF = '2026-01'`）需按官方口径复核。
- 是否在首个发布版本保留 `vac.restoreSessionsOnOpen` 的默认 `ask` 行为。
- `doc-audit` skill 的扫描范围仍是「5 份根文档 + `docs/00-目录.md`」，**未覆盖 `arch/*.md`**。
- 活跃会话豁免 LRU；agent terminal ID 总数仍无硬限。真机验收重点核对大结果截断与 Windows batch 参数限制。
