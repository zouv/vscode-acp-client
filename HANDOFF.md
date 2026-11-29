# 接力进度 / Handoff

> **这是什么**：AI 断点续作的「交接包」。只放**还在路上**的状态；计划归 `ROADMAP.md`，发布细节归 `CHANGELOG.md`。
> **冷启动 4 步**：读 `AGENTS.md` → 按 `ARCHITECTURE.md` §0.5 路由只读相关文件 → 读本文件「当前任务 / 下一步」→ 从下一步第一条动作开始。
> **维护约定**：每完成一个子步骤即时更新；本文件超过 150 行视为堆积超标。

## 状态快照

- **最近更新**：2026-11-29
- **整体状态**：v1.19.3 已发布；**未发版的「提供商分组」已实现**（`vac.modelProviders`，Claude + Codex），自动验证全绿，**真实 agent 联调未做**（见「当前任务」）。
- **当前分支（必填）**：`main`。
- **最后验证状态**（2026-11-29）：`npm run lint` / `npm run typecheck` ✅；`npm run test:unit` **477 / 51 文件** ✅；`npm test`（真实宿主）**867 passing / 0 failing** ✅；`node scripts/check-webview-client.mjs` ✅；`sh check-docs.sh` ✅。

## 当前任务（In Progress）

- **提供商分组（`vac.modelProviders`）真机联调 + 发布**（实现与自动验证已完成，未发版）：
  - 位置：`config/ModelProviders.ts`、`agents/ProviderRouting.ts`、`config/AgentConfig.ts`（派生名解析）、`core/SessionManager.metaFor` / `routeSessionAgent`、`ChatPanelHost.handleSetProviderList` / `providerChoicesFor`、`settingsPanel.openProviderEditor`、`client/modelOrder.*ProviderModel`。
  - 已修（2026-11-29，待真机复验）：Done / 关闭卡在 Saving（`canonicalJson` 比较 + 宿主归一化后按回执重画）；刚配好的提供商在草稿页菜单看不到（保存后广播 `draftOptionsChanged`；不适用/无模型的提供商改为列出并附说明）；编辑器不再丢掉手写的 `headers` / `env`；`vac.modelProviders` 改为**只认** `~/.vac/config.json`（`GLOBAL_ONLY_SETTING_KEYS`），工作区/用户层同名值被忽略。
  - 待验证 0（回归）：Model providers 编辑 → Done 应立刻关闭子面板；打开草稿页 → 模型菜单出现该提供商分组；配一个 `openai` 提供商应看到"only available to Codex agents"说明；模型菜单里各提供商应为分段（名称 + 协议标签 + 分隔线，行缩进）。
  - 待验证 0f（2026-11-29 新改动，表单预览对齐 Claude Code）：让 agent 发一个带选项 preview 的 AskUserQuestion，窄面板应为上下排、宽面板（≥576px）左右排；悬停/键盘切换选项时预览跟着换；多选不出现预览面板。
  - 待验证 0e（2026-11-29 新增）：同一供应商填 Anthropic + OpenAI 两个端点后，Claude 与 Codex 各开一条会话，确认两者都真的走对 URL（打开 `vac.logTraffic` 看 `_meta.claudeCode.options` 与进程启动 env）。
  - 待验证 0d（2026-11-29 新改动）：同一 id 的 anthropic / openai 两份配置都能保存（旧数据里被丢的那份要重新加）；提供商会话的模型按钮始终显示 "(供应商) 模型名"。
  - 待验证 0c（2026-11-29 新改动）：Model providers 里连续 Add provider / Add model、边输入边看是否还会闪一下或被覆盖（不应再重建卡片；非法条目只在下方提示）；API key 的眼睛可切明文；模型按钮显示 "(供应商) 模型名"；提供商会话的模型菜单有该提供商一段（不再空白）。
  - 待验证 0b（2026-11-29 新改动）：草稿页点地址栏左侧 Agent 图标 → 弹出列表可切换（只影响该草稿，不写全局默认）；切换后模型/命令候选与历史抽屉都跟着换 agent；会话页该图标不可点、悬停写明"fixed for this session"；草稿页与 Codex 会话并存时打开历史抽屉，列表与图标都应是地址栏那个 agent 的（不再串台）。
  - 待验证 1（Claude）：设置面板 Advanced → Model providers 加一个 anthropic 提供商（baseUrl + key + 模型），草稿页模型菜单出现该分组，选中后建会话；确认请求真走该 baseUrl（`vac.logTraffic` 打开看 `_meta.claudeCode.options`）；重启后从历史重开该会话仍走同一提供商。
  - 待验证 2（Codex）：加一个 openai 提供商，建会话确认起了**独立进程**（日志 `Spawning agent "Codex CLI@<id>"`）、会话可恢复、默认 Codex 会话不受影响。
  - 待验证 3：删掉还被历史引用的提供商后，打开旧会话应退回基础 agent（不崩）。
  - 已知风险：Claude 若本机未登录且只用第三方提供商，`initialize` 阶段的登录检查是否放行未实测（`ANTHROPIC_AUTH_TOKEN` 已给占位值）；Codex 只支持 Responses 协议。
  - 完成后：`CHANGELOG [未发布]` 归入版本号 → 清 HANDOFF 这一段。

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

1. `npm run dev:host` 先跑一遍 `npm test`（真实宿主），再按「当前任务」里提供商分组的 3 条联调；顺带验收 v1.19.3：流式输出时页签右键菜单 / 改名浮层保持打开；F2/F3/F4 开/关；搜索条打开时 F3 行为；空态 F4 无反应；标题栏两个按钮已消失。
2. 按「当前任务」里 v1.19.x 四条做真机验收；发现问题在 `CHANGELOG.md` 的 `[未发布]` 记修复并补测试。
3. 验收通过后继续 `ROADMAP.md`：P1-8 连接健壮性 → P1-9 SDK 更新类型 → P1-3 打包瘦身。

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
