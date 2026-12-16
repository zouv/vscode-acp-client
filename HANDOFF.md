# 接力进度 / Handoff

> **这是什么**：AI 断点续作的「交接包」。只放**还在路上**的状态；计划归 `ROADMAP.md`，发布细节归 `CHANGELOG.md`。
> **冷启动 4 步**：读 `AGENTS.md` → 按 `ARCHITECTURE.md` §0.5 路由只读相关文件 → 读本文件「当前任务 / 下一步」→ 从下一步第一条动作开始。
> **维护约定**：每完成一个子步骤即时更新；本文件超过 150 行视为堆积超标。

## 状态快照

- **最近更新**：2026-12-16
- **整体状态**：**v1.22.3 已发布**（2026-12-16）。本版修复权限抽屉超长标题与确认浮层超长文案遮挡按钮、优化输入栏底栏排版并统一 Agents 徽标；v1.22.2 及更早见 `CHANGELOG`。自动验证已完成，真机验收待做。
- **当前分支（必填）**：`main`。
- **最后验证状态**（2026-12-16）：`npm run lint` ✅、`npm run typecheck` ✅、`npm run test:unit` ✅（492 / 52 文件）、`npm test` ✅（真实宿主 **904 passing**）、`sh check-docs.sh` ✅；真机验收待做。

## 当前任务（In Progress）

- **2026-12-16 超长内容遮挡操作按钮排查 + 输入栏底栏排版（已随 1.22.3 发布，待真机验收）**：
  - 权限抽屉：`styles.ts` 的 `.perm-drawer-card` 加 `flex:1 1 auto; min-height:0`，抽屉内 `.perm-head` 限高内 `overflow-y:auto`，`.perm-actions` / `.perm-drawer-hint` 固定贴底；`.perm-btn` 加 `max-width:100%; overflow-wrap:anywhere`。预览 `#permdrawerlongprobe` 读数 `drawerH:320`、`buttonsInDrawer:true`。
  - 面板内确认浮层：`.popover` 加 `max-height:calc(100vh - 16px)` + 列 flex，`.popover-message` 自己滚、标题/勾选/输入/按钮不收缩，`.popover-actions` 允许折行。预览 `#popoverlongprobe` 读数 `withinViewport:true`、`actionsVisible:true`、`messageScrolls:true`。
  - 其余同族容器已核对：表单抽屉（`#eliclongprobe` 读数 `actionsVisible:true`）、大纲/历史/目录/菜单/工具卡/设置面板等均有各自滚动或无底部按钮；`#agentMapPanel`、`#contextTip` 限高可滚，未发现按钮不可达。
  - 输入栏底栏排版（2026-12-16）：`body.ts` 把 `+ /` 与上下文圆环+发送分别包进 `.composer-leading` / `.composer-tail`；`styles.ts` 统一 26px 控件规格/边框/圆角，`Sub Agent` 默认显示 `Main`；`agentMap.ts` 徽标改为图标+总数 pill。预览 `#composerbarprobe`：宽档 `rows:1`、窄档 `rows:2`、`buttonHeights:[26]`、`overflow:false`。
  - 真机：长命令触发权限请求确认按钮可见可点；长标题会话点删除确认按钮可见；观察宽/窄面板底栏换行、Agents 徽标与选择器观感一致。

- **2026-12-15 切会话滚动 / Alt+I / 子代理模型（实现与自动验证完成，待真机验收）**：
  - ① 切到长会话时 markdown 回填撑高导致滚动停在旧底部（本轮用户消息）：`scroll.ts` 新增 `pendingBottom` 跨 `afterMarkdownSlice` 重贴底/重对齐，`remember` 不记夹断值，`boot.applyFocus` 同会话 settle 中不 `remember`。
  - ② `Alt+I`：`shortcuts.ts` 在输入框与带 `tabindex=-1` 的 `#messages` 间循环；`scroll.focusMessages()`。
  - ③ Claude 子代理模型：`composer.ts` 的 Sub Agent 选择器（当前连接模型规则、`Same as main`）、`protocol.ts` / `ChatPanelHost.ts` / `SessionManager.ts` / `AgentProfile.ts`（`CLAUDE_CODE_SUBAGENT_MODEL`）；草稿随 `createDraftAndSend`，已有会话用带新 `_meta` 的 `session/resume` 应用并恢复原配置，运行中延后到轮次结束。Codex 暂不显示。
  - ④ 流式会话滚轮被 `reassert()` 拽回底部（已随 1.22.2 发布，待真机验收）：`scroll.ts` 的滚轮门控分支改为调用 `notePanelUserScroll()`（写 `userScrollAt`、`cancelTail('scroll')`、清 `pendingBottom` / `restoreAnchor` / 偏离 `expectedTop` 的 `restoreTarget`），因为 `writeTop` 的 scroll 事件被判成 `fromProgram`，`onScroll(fromUser)` 不会清待落定意图。回归测试：`src/test/chat-client.test.ts` 的 `scroll: 内层滚动卡片的焦点门控与自动追尾` 套件新增 2 条。
  - 真机验收：切到一个最后回复很长的会话确认不回到本轮用户消息；流式输出中在消息面板用滚轮上下滚，确认不再闪回底部；`Alt+I` 输入框↔消息面板；Claude 会话切子代理模型后派发子代理并核对生效、草稿首条消息生效、运行中切换轮次结束后生效。

- **2026-12-08 会话内切换提供商（实现与自动验证完成，待真机验收）**：已开始的会话在模型菜单选其它兼容提供商的模型 → 二次确认（可勾选交接上下文）→ 在目标派生连接 `<agent>@<providerId>` 上新开会话，同 cwd / 额外根；源会话保留，新标签落在右侧。菜单的「Agent default」分组显示基础 agent 的完整模型列表；草稿页按所选模型分组决定连接（Agent default 模型回到基础 agent，提供商模型走派生连接），按钮前缀与路由一致。涉及 `protocol.ts`、`ChatPanelHost.handleContinueSessionWithProvider` / `contextFromEntries` / `applyModelIfOffered`、`composer.ts`。真机验收：Claude / Codex 各切一次；取消勾选不带上下文；取消不建会话；新标签在源会话右侧。

- **2026-12-08 用户消息高度 / 模型选择器（实现与自动验证完成，待真机验收）**：① 用户消息 max height（默认 360，0 = 不限，上限 `min(px, 50vh)`）；`details.user-fold` / `.bubble` 加入滚轮焦点白名单，与工具卡一致（未聚焦滚记录区、点进只滚卡片、再点交还），并修 `pressLabel` 把 inline 正文点击误判成滚动条；`--wheel-scroll-probe` 的 `user-unfocused` / `user-focused` 已验。② 模型按钮 `max-width:160px`，`btn.title` 始终带完整模型名。真机：指针路过气泡滚记录区、点进后滚卡片；长模型名省略号 + 悬停完整名称。

- **2026-12-07 目录抽屉收藏（实现与自动验证完成，待真机验收）**：目录地址下拉新增「Favorites」分组（`Recently used` 上方）；历史行星标切换收藏，收藏行右侧实心星移除。涉及 `SessionHistoryStore`（`vac.favoriteCwds.v1`）、`historyDirs.favoriteDirectoryList`、`protocol.ts`、`ChatPanelHost`、`html/client/{directoryMenu,icons}.ts`、`styles.ts`。真机验收：星标切换 / 收藏分组 / 移除 / 重开与 Reload 后仍在 / 工作区隔离。

- **2026-12-06 `/` 命令弹层 / `openFile` 关联（已随 1.21.5 发布，待真机确认）**：搜索栏过滤 + 名称优先 + 光标处插入；`openFile` 改 `vscode.open`。验收点见 `docs/03-验收清单.md` #267–#270。

- **2026-12-05 窗口重载保留编辑区面板 / 不自动建空会话（已随 1.21.4 发布，待真机确认）**：`vac-chat-editor` 序列化恢复；连接无活会话时停在 New Session 草稿页、首条消息才 `session/new`。

- **v1.21.3 / v1.21.1 / 页签分组 / 上下文圆环（已发布，待真机确认）**：工具卡状态圆点提示、New Session 页签落点、`/` 命令分组、页签分组与拖动、圆环点击。验收点见 `docs/03-验收清单.md`；页签落点异常看 `~/.vac/vac.log` 的 `[vac] draft adopt`。

> 更早的验收细节见 `docs/03-验收清单.md`；更早的会话记录查 git log。

## 阻塞 / 待决策

- **上架前的截图**：README 与 Marketplace 列表都还没有截图（`ROADMAP.md` P2-5）。

## 下一步（Next Steps）

1. `npm run dev:host` 验收 2026-12-15 四项：长会话切换滚动位置、流式会话滚轮上滚不被 `reassert` 拽回底部、`Alt+I` 焦点循环、Claude 子代理模型（草稿 / 已有会话 / 运行中切换）。
2. `npm run dev:host` 验收会话内切换提供商：Claude / Codex 各切一次；确认框取消不建会话；取消勾选后新会话不带上下文；新标签落在源会话右侧；源会话仍可继续。
2. `npm run dev:host` 验收目录抽屉收藏：历史行星标 → 实心 + 收藏分组出现；再点取消；收藏行右侧移除；关掉抽屉再开、`Reload Window` 后收藏仍在；切换工作区后收藏按工作区隔离。
3. `npm run dev:host` 验收 `/` 命令搜索与光标插入（有正文/选区、光标在中间、搜索过滤、Esc/回车）以及 MPE 关联下的文件链接打开；对应 `docs/03-验收清单.md` #267–#270。
4. `npm run dev:host` 验收「Reload 后编辑区 VAC Chat 面板保留」与「连接不再自动建空会话」：开编辑区面板 → `Reload Window` → 面板应回来；恢复卡片 / New Session 草稿页正常；agent 历史里不应再新增空的 `session/new` 会话。
5. `npm run dev:host` 验收今天的工具卡状态圆点悬停文案（Running / Completed…）；页签栏末尾 `+` 发首条消息后新页签留在末尾（分组打开时也一样）。若复现「跑到前面」，抓 `~/.vac/vac.log` 里 `[vac] draft adopt` 那一行。
6. `npm run dev:host` 验收 v1.21.2：右键文件路径链接出现 **Copy path**（带行号复制 `path:line[-endLine]`）；点击正文链接不再让卡片跳动；置顶悬浮卡里的链接 / 文件 chip 不再触发跳转；历史抽屉只有一个目录候选时筛选 chip 仍可见、可打开 **All folders**。
7. 按「当前任务」里 v1.21.1 / 会话页签分组 / 上下文圆环三条做真机验收；发现问题在 `CHANGELOG.md` 的 `[未发布]` 记修复并补测试。
8. 验收通过后继续 `ROADMAP.md`：P1-8 连接健壮性 → P1-9 SDK 更新类型 → P1-3 打包瘦身。

## 如何运行 / 测试（Quick Verify）

- 运行：`npm run dev:host`（宿主内 `Ctrl+R` 重载）。
- 构建：`npm run compile`；生产打包 `npm run package`；`npm run vsix`（产物落 `release/`）。
- 图标：`npm run icon`（改 `scripts/make-icon.mjs` 的 `MARKS` 后重跑；`resources/icon.*` 是生成物）。
- 校验：`npm run test:unit`（vitest，秒级）· `npm test`（编译 + lint + 真实宿主；shell 带 `ELECTRON_RUN_AS_NODE=1` 时用 `env -u ELECTRON_RUN_AS_NODE npm test`；最低宿主 `VSCODE_TEST_VERSION=1.85.0`）。
- lint / 类型：`npm run lint` · `npm run typecheck`；文档体检：`sh check-docs.sh`。
- agent 探针：`node scripts/probe-agent-init.mjs --agent "npx -y github:zouv/codex-acp#main" --session --extra-model vac-probe-model`（会留一个空会话；输出含本机模型配置，别提交）。

## 关键决策记录（仍未过时）

- **文档去痕边界（2026-12-06）**：只清理工作区里的历史仓库具名、旧路径与旧命名空间；**不改写 git 历史**（彻底无痕暂不做）。历史坑点条目保留中性表述，不删除。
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
