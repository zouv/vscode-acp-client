# 接力进度 / Handoff

> **这是什么**：AI 断点续作的「交接包」。只放**还在路上**的状态；计划归 `ROADMAP.md`，发布细节归 `CHANGELOG.md`。
> **冷启动 4 步**：读 `AGENTS.md` → 按 `ARCHITECTURE.md` §0.5 路由只读相关文件 → 读本文件「当前任务 / 下一步」→ 从下一步第一条动作开始。
> **维护约定**：每完成一个子步骤即时更新；本文件超过 150 行视为堆积超标。

## 状态快照

- **最近更新**：2026-12-08
- **整体状态**：**v1.22.0 已发布**（2026-12-08）。本版含目录抽屉收藏、会话内切换提供商、用户消息卡片最大高度与滚轮聚焦、模型选择器限宽与完整名称 Tip；自动验证已完成，真机验收待做。v1.21.5 及更早见 `CHANGELOG`。
- **当前分支（必填）**：`main`。
- **最后验证状态**（2026-12-08，用户消息高度 / 模型选择器后）：`npm run lint` ✅、`npm run typecheck` ✅、`npm run test:unit` ✅（486 / 52 文件）、`npm test` ✅（真实宿主 **898 passing**）、`node scripts/check-webview-client.mjs` ✅、`preview-records --wheel-scroll-probe` ✅（含 `user-unfocused` / `user-focused`）。`sh check-docs.sh` ✅；真机验收待做。

## 当前任务（In Progress）

- **2026-12-08 会话内切换提供商（实现与自动验证完成，待真机验收）**：已开始的会话在模型菜单选其它兼容提供商的模型 → 二次确认（可勾选交接上下文）→ 在目标派生连接 `<agent>@<providerId>` 上新开会话，同 cwd / 额外根；源会话保留，新标签落在右侧。菜单的「Agent default」分组显示基础 agent 的完整模型列表；草稿页按所选模型分组决定连接（Agent default 模型回到基础 agent，提供商模型走派生连接），按钮前缀与路由一致。涉及 `protocol.ts`、`ChatPanelHost.handleContinueSessionWithProvider` / `contextFromEntries` / `applyModelIfOffered`、`composer.ts`。真机验收：Claude / Codex 各切一次；取消勾选不带上下文；取消不建会话；新标签在源会话右侧。

- **2026-12-08 用户消息高度 / 模型选择器（实现与自动验证完成，待真机验收）**：① 用户消息 max height（默认 360，0 = 不限，上限 `min(px, 50vh)`）；`details.user-fold` / `.bubble` 加入滚轮焦点白名单，与工具卡一致（未聚焦滚记录区、点进只滚卡片、再点交还），并修 `pressLabel` 把 inline 正文点击误判成滚动条；`--wheel-scroll-probe` 的 `user-unfocused` / `user-focused` 已验。② 模型按钮 `max-width:160px`，`btn.title` 始终带完整模型名。真机：指针路过气泡滚记录区、点进后滚卡片；长模型名省略号 + 悬停完整名称。

- **2026-12-07 目录抽屉收藏（实现与自动验证完成，待真机验收）**：目录地址下拉新增「Favorites」分组（`Recently used` 上方）；历史行星标切换收藏，收藏行右侧实心星移除。涉及 `SessionHistoryStore`（`vac.favoriteCwds.v1`）、`historyDirs.favoriteDirectoryList`、`protocol.ts`、`ChatPanelHost`、`html/client/{directoryMenu,icons}.ts`、`styles.ts`。真机验收：星标切换 / 收藏分组 / 移除 / 重开与 Reload 后仍在 / 工作区隔离。

- **2026-12-06 `/` 命令弹层：搜索栏 + 光标处插入；`openFile` 遵循编辑器关联（已随 1.21.5 发布，待真机确认）**：
  - 状态：实现与自动验证完成（`npm test` 891 passing），已发布 1.21.5；真机验收未做。
  - 已实现：① `/` 按钮打开列表时显示 `.slash-search`，按 name / description / inputHint 过滤；名称命中排在描述命中前，并自动选中首个匹配项；直接在输入框打 `/query` 时搜索框隐藏，仍由 textarea 过滤。② `openSlash()` 记下光标/选区，`acceptSlash()` 用 `insertSlashAt()` 插回原位，不再清空输入框。③ `ChatPanelHost.handleOpenFile` 改用 `vscode.open`，遵循 `workbench.editorAssociations`；文本编辑器仍框选行区间，自定义编辑器无 TextEditor 时只打开。
  - 真机验收点：有正文/光标在中间时点 `/` 选命令 → 两侧保留、光标落在命令后；搜索框能过滤；MPE 关联下点 `.md` 链接按 Preview 打开。对应 `docs/03-验收清单.md` #267–#270。
  - 下一步：`npm run dev:host` 按上述四点验收；通过后把本条从「当前任务」清掉。

- **2026-12-05 窗口重载后保留编辑区 VAC Chat 面板 / 不再自动建空会话（已随 1.21.4 发布，待真机确认）**：
  1. `ChatViewProvider` 注册 `vac-chat-editor` 的 `WebviewPanelSerializer`（`package.json` 补 `onWebviewPanel:vac-chat-editor` 激活事件）；`ChatEditorPanel.restore(panel)` 接管重载交回的面板、挂监听并 `attachSurface`。侧边栏视图由 VS Code 自己持久化，未改；Side 仍不恢复。
  2. `ChatPanelHost.handleConnectAgent` 在没有活会话时不再 `createSession`：面板停在客户端 New Session 草稿页，首条消息才 `session/new`。这样 agent 历史里不再留空会话，重载后的恢复快照也不会把空标签端回来。
  3. 下一步：`npm run dev:host` 里开编辑区 VAC Chat → Reload Window，确认面板自动回来、恢复卡片 / New Session 草稿正常；再确认连接后不再出现空的 `session/new` 标签。

- **2026-12-05 工具卡状态提示 / New Session 落点（已随 1.21.3 发布，待真机确认）**：
  1. `toolCallView.ts` 的 `applyStatusTip` / `statusSpan`：状态圆点带 `title` + `aria-label`（Pending / Running / Completed / Failed），状态更新时一并改写；预览页已确认 `title="Completed"` 落在 `.tool-status` 上。
  2. `tabs.ts` 的 `adoptDraftPosition`：邻居改为 `visualOrderAroundDraft`（读 `layoutSlots()` 渲染顺序、分组段按成员展开），`tabOrder` 与 `tabGroups.layout` 同步落点；新增诊断 `[vac] draft adopt …`。**用户报的「新页签跑到前面」未能在发布前的模拟里复现**（用 VSCodium 真实 `tabOrder`/`tabGroups` 状态跑真 Chromium，新页签稳定落在末尾）；本次修的是逻辑顺序与视觉顺序可能漂移这一类。真机若仍出现，看 `~/.vac/vac.log` 的 `[vac] draft adopt` 行（at/left/right/next）。
  3. 下一步：`npm run dev:host` 里重复「页签栏末尾 + → 发首条消息」，确认页签留在原处；悬停状态圆点看提示文案。

- **v1.21.1 真机验收（实现与自动验证已完成，待人工确认）**：
  1. `/` 命令列表：Commands / Skills 分组标题、图标 + 命令名 + 单行省略描述；技能标记由适配器提供时归入 Skills。
  2. 页签拖动：未分组页签可落到两个分组之间；分组图标可拖到两个未分组页签之间；拖到分组图标左侧时插入线在图标左边。
  3. 分组内活动页签整圈使用组色（不再混主题蓝）。
  4. 右键 Group / Color 二级菜单：鼠标移入子项不再关闭菜单。

- **会话页签分组（群组模式，2026-12-03）——实现与自动验证完成，待真机验收**：
  - 已实现：未分组页签在前、分组段（组徽标 + 成员）随后；点击组图标收起/展开；收起活动组后焦点回退；右键页签的 **Group** 一级菜单（新建/移动/移出在二级）；右键组图标改名 / **Color** 二级菜单（带颜色块）/ 删除（可勾选同时关闭会话，默认不勾）；组图标拖动排序；页签跨组拖动或拖出为未分组；恢复提问期间隐藏分组图标（Restore 恢复 / New session 丢弃）；组定义、归属与收起状态存 `UiPrefs.tabGroups`。
  - 同时：页签拖动不再有跟随鼠标的浮影（源页签淡化 + 插入线 / 目标组高亮）；右键菜单加分隔线；Markdown 链接右键可 **Copy link address**。
  - 真机验收点：① 分组段底色/底线/徽标（浅色 + 深色）；② 收起/展开与焦点回退；③ Group 二级菜单新建/移动/移出；④ 组图标 Color 二级菜单颜色块与生效；⑤ Delete Group 勾选关闭会话；⑥ 拖动页签跨组/拖出/组内排序；⑦ 拖动组图标排序；⑧ 恢复卡片出现时无分组图标，Restore 后恢复、New session 后丢弃；⑨ 拖动时无跟随鼠标的浮影；⑩ 菜单分隔线与链接 Copy。
  - 设计参考：内部设计规范中的 Grouped Tab Strip 模块（只取群组模式）。
- **上下文圆环点击恢复 + 点击反馈（2026-12-03）**：悬停预览保留；点击钉住/再点关闭；点击时圆环脉冲反馈，面板打开期间保留底色。待真机确认观感。

> 更早的验收细节见 `docs/03-验收清单.md`；更早的会话记录查 git log。

## 阻塞 / 待决策

- **上架前的截图**：README 与 Marketplace 列表都还没有截图（`ROADMAP.md` P2-5）。

## 下一步（Next Steps）

1. `npm run dev:host` 验收会话内切换提供商：Claude / Codex 各切一次；确认框取消不建会话；取消勾选后新会话不带上下文；新标签落在源会话右侧；源会话仍可继续。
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
