# 任务 → 代码入口（分册）

> 由 ARCHITECTURE.md §2 拆出；先看 ARCH §0.5 作用域路由。
> **§2.5 聊天 UI 已拆到 [`task-index-chat.md`](task-index-chat.md)**（2026-12-07，体量超 25,000 字）。

## 2. 按「我要做什么」反查代码位置（任务 → 入口）

> 行号会随改动漂移；**优先按「函数名 / 注释锚点」搜索**，行号仅作初始定位。
>
> **自愈规则（铁律）**：若按本表的函数名搜不到 / 对不上（已改名或删除）→ **以 grep/代码为准**，
> 完成任务后**顺手把本表这一行订正**。宁可信代码、修本表，也不要迁就一张过期的表。

### 2.1 进程与连接（`src/core/AgentManager.ts`、`AgentConnector.ts`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 改启动命令 / 环境变量 / cwd | `launch()`、`spawnAgent()` | Windows 与类 Unix 分支不同 |
| 修「npx/tool 找不到」 | `resolveUnixShell()` | 类 Unix 走 login shell 以加载 nvm/Homebrew |
| 修进程残留 / 关不干净 | `terminateTree()`；宿主退出兜底 `AgentManager.trackDying` / `killSurvivors` | 类 Unix 杀进程组（`exit` 时同步 SIGKILL 未退出者），Windows 用 `taskkill /T /F` |
| 改 agent 是否已连接的判定 | `AgentConnector.isConnected` / `agentIdOf` | 以**进程索引**为准，不是「有没有会话」 |
| 避免一个 agent 被并发拉起两个进程 | `AgentConnector.ensure()` | 单飞（single-flight）合并 |
| 首次连接慢 / npx 启动开销 | `AgentManager.spawnAgent`（缓存命中走 `node <entry>`）+ `scheduleInstall`/`runInstall`；纯逻辑在 `AgentInstall.ts` | 实测 npx 11–17s vs 直启 0.6s；缓存目录 `globalStorage/agents/`，7 天过期 |
| 控制面 RPC 排队 | `AgentConnector.enqueue()` | new/load/resume/fork/close/delete 等控制面调用串行，**prompt 不排**；每任务截止后队列前进；认证弹框在队列外（`withAuthRetry` 包 `enqueue`，不反过来） |
| 修 Windows 启动参数 / `%` 展开 / PATH 大小写 | `launchCommand()` + `TerminalCommand.resolveWindowsCommand` / `cmdShimCommandLine` / `mergeEnv` | 不再 `shell:true`；含 `%`、`"`、换行的参数对 `.cmd` 垫片直接报错 |

### 2.2 协议与握手（`src/core/ConnectionManager.ts`；超时/恢复见 [分册](connection-lifecycle.md)）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 声明/收回客户端能力 | `connect()` 里的 `clientCapabilities` | 含 `fs`、`terminal`、`elicitation.form`、`subagents`、`session.configOptions.boolean`。**别声明 `_meta.terminal_output(_delta)`**：Claude 适配器会因此改走 `_meta` 终端输出 |
| 声明 `clientInfo` | 同上，`clientInfo` | 版本取自 `BuildInfo.readPackageVersion()` |
| 读 agent 扩展能力（steering 等） | `connect()` 里的 `_meta` 解析 | `InitializeResponse._meta.steering.supported` |
| 抓协议流水 | `tapStream()` | 双向 TransformStream，落 `VAC Traffic` 通道 + 日志文件 |
| SDK 自己关了连接（进程还活着） | `ConnectionManager.watchClose` / `onConnectionLost` → `SessionManager.handleAgentGone(name, kill=true)` | 与 `agent-closed` 共用恢复/拆除分支；先 detach 的一方生效，另一方 no-op |

### 2.3 会话生命周期（`src/core/SessionManager.ts`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 新建会话 / 复用已有会话 | `createSession()` / `connectToAgent()` | `connectToAgent` 有活会话就复用；`session/new` 失败**只抛错、不杀进程**（同进程的其它会话要活着） |
| 打开历史会话 | `openExistingSession()` | **唯一决策点**：live → focus，否则 load，再否则 resume；同 id 并发打开经 `openings`（`liveOrJoin`/`shareOpen`）共享一次 RPC，后到者得 `'live'` |
| 重放历史 / 轻量恢复 | `loadSession()` / `resumeSession()`（实体 `loadSessionNow` / `resumeSessionNow`） | load 走 `session-load-start/end`，面板显示覆盖层；`additionalDirectories` 经 `directoriesParam`（能力门控 + 绝对路径）在 new/load/resume/自动恢复统一传（fork 原样沿用源会话已被接受的额外根） |
| 关闭单个会话 / 断开整个 agent | `closeSession()` / `disconnectAgent()` | 先结算权限/表单；有在途轮次时先 `cancelTurn`；**先本地 `removeSession` 再 best-effort `session/close`**（15s 截止） |
| 删除会话（真删） | `deleteSession()` | 先 cancel/close 活会话 → best-effort `session/delete`（能力 `delete`）→ 清本地缓存 |
| 普通分叉 / 临时 Side | `forkSession()` / `forkSideSession()`，共用 `requestFork()` | `session/fork`（能力 `fork`）；普通 fork 可带 `messageId` 并重放，Side 从不带 messageId、不 load/resume/focus/写历史；主会话查询用 `getMainLiveSessions()` |
| 认证失败（-32000） | `authError.ts`：`isAuthRequiredError`；`auth.ts`：`runAuthFlow`；`SessionManager.withAuthRetry` | 只认 code -32000；new / list / load / resume / prompt 都经 `withAuthRetry` 认证后重试一次，认证 UI 不占控制面队列 |
| API key 认证 / 登出 | `auth.ts`：`takesApiKey` / `setAuthSecrets` / `forgetApiKey`；`SessionManager.logout` + 命令 `vac.logoutAgent` | key 走 `authenticate._meta['api-key'].apiKey`（codex-acp 约定），**流量日志里按键名脱敏**（`LogPrivacy.redactTraffic`，流量日志默认关闭）；`logout` 需能力 `auth.logout` |
| 焦点切换 | `focusSession()` | `active-session-changed` 的唯一出口 |
| 每会话工作目录 | `resolveDefaultCwd()` / `sessionCwd()` / `cwd.ts:pickDefaultCwd` / `cwd.ts:preferredWorkspaceFolder` | 会话级属性，与进程 cwd 无关；多根下默认跟随活动编辑器（其次最后编辑过的目录） |
| 地址栏 Agent 标识 / 草稿切换 Agent | `client/tabs.ts` 的 `renderCwd` / `currentAgent` / `openDraftAgentMenu` / `renderDraftAgentMenu` + `client/boot.ts` 的 `NS.draft.setAgent`（`draft.agentPinned`）+ `client/sessionMenu.ts`（`listHistory` / `supplementHistory` 带 `agentName`） | 草稿可点图标切换（只影响该草稿）；会话锁定；历史抽屉按地址栏的 agent 列，避免 Claude/Codex 串台 |
| 自定义模型注入 | `metaFor(agentName)` | 经 `AgentProfile` 按 kind 分化；模型取 `agentCustomModels(连接名)`（提供商连接就是它那一组），提供商连接另加 Claude 的路由 env |
| **提供商分组（`vac.modelProviders`）** | `config/ModelProviders.ts` + `agents/ProviderRouting.ts` + `config/AgentConfig.ts`（`getAgentConfig` 解析派生名 `agent@providerId`）+ `SessionManager.metaFor` / `routeSessionAgent` + `ChatPanelHost.handleSetProviderList` / `providerChoicesFor` + `settingsPanel.openProviderEditor` / `canonicalJson` + `composer.renderProviderModels` / `menuNote` + `client/modelOrder.{encode,decode}ProviderModel` | 每个提供商一条派生连接；Claude 与基础 agent 同进程（会话 `_meta.claudeCode.options.settings.env` 压过用户 settings.json），Codex 每提供商一条进程（`CODEX_CONFIG` / `MODEL_PROVIDER` / `VAC_PROVIDER_API_KEY`，key 不进 `CODEX_CONFIG`）；Provider 值只存跨 IDE 全局文件（0600），唯一性按「id + 协议」；一份配置可用 `anthropicBaseUrl` / `openaiBaseUrl` 同时服务两种协议（`providerEndpointFor` 选端点）；草稿页模型菜单按提供商分组，值 `vac-provider:<id>:<modelId>` 选中即锁定提供商；不适用/无模型的提供商照样列出并附说明；保存后广播 `draftOptionsChanged` 让打开的草稿重取候选 |
| 设配置项（含布尔） | `setConfigOption()` | UI 一律传字符串；选项 `type==='boolean'` 时按 `{type:'boolean', value}` 上线（SDK 契约） |

### 2.4 发消息与轮次（`src/core/SessionManager.ts`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 发一轮 prompt | `sendPrompt()` | 有在途轮次则抛错；进出分别 emit `turn-state-changed`；可选的第三参 `onDispatched` 在 prompt **首次真正上线**时回调一次（auth 重试不重复），面板据此在发送时清附件、而不是等整轮结束 |
| 取消当前轮次 | `cancelTurn()` | **先回答待决权限/表单**，再发 `session/cancel`；轮次在途时两桥 `holdCancelled`，cancel 后晚到的请求直接答 cancelled，轮次结束 `releaseCancelHold` 解除 |
| 轮次中补发消息 | `steerPrompt()` / `supportsSteering()` | 走 `extMethod('_session/steering')`；返回 `'idle'` 表示要回落成普通 prompt |
| 轮次是否进行中 | `hasRunningTurn()` / `isTurnInFlight()` | UI 的 Stop 按钮与 `vac.turnInProgress` 靠它 |
| 流式更新分发 | `handlers/SessionUpdateHandler.ts:handleUpdate` | 单订阅者抛错不影响其它 |

### 2.5 聊天 UI（`src/ui/chat/**`）

> 已拆到 [`task-index-chat.md`](task-index-chat.md)（任务 → 位置表）。改聊天 UI 时只读那份分册。

### 2.6 能力实现（`src/handlers/`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 读文件（含未保存内容） | `FileSystemHandler.readTextFile` / `openDocument` / `FileSlice.sliceLines` | 优先 `workspace.textDocuments` 中 `file:` scheme 的文档；非绝对路径报错；不做工作区边界限制（additionalDirectories 需要） |
| 写文件 | `FileSystemHandler.writeTextFile` | 写完以 preview 打开 |
| 终端创建/输出/结束 | `TerminalHandler.createTerminal` / `readOutput` / `waitForTerminalExit` | `readOutput` 不抛异常，供面板调用；已释放终端保留在共享 `RetainedPool`（最多 10 个） |
| 权限自动批准 | `PermissionHandler.requestPermission` | 读 `vac.autoApprovePermissions` |
| 权限面板/弹框分流 | `PermissionBridge.request` / `canPresent` / `setSessionResolver`；`ElicitationBridge` 同构 | presenter 只对「屏幕上的会话」返回 true；**子会话 id 经 `ChatPanelHost.subagentParents` 解析到父会话**后才判归属，否则请求会落到窗口顶部 QuickPick |
| 权限/表单归属（子会话） | `PermissionBridge.setSessionResolver` / `ElicitationBridge.setSessionResolver` + `ChatPanelHost` 构造器注册 | `Pending` 同时保留原始 id（撤销/取消用）与 `panelSessionId`（记录锚点）；`cancelSession` / `hasPendingFor` 双匹配 |
| 面板内确认/输入浮层 | `html/client/popover.ts` 的 `NS.popover.confirm` / `prompt` | 非模态；删除/关闭运行中/重命名/设置破坏性动作共用；`settingAction` 的 `confirm` 文案由宿主 `SettingItem` 提供 |
| 表单字段扁平化 | `ElicitationBridge.fieldsOf` / `optionOf` | JSON Schema → 五种字段；选项的 description 与 preview 都保留 |
| sub-agent 子会话 / 取消子会话 | `ChatPanelHost.onSessionUpdate` 的 `subagent_update` 分支 + `subagentParents`（**仅** `SUBAGENT_TRANSCRIPT_KINDS` 内的 tool_call / message / thought / subagent_update 别名回父会话，子会话的 usage/plan/标题/模式/配置一律丢弃）、`SessionManager.cancelSubagent` | draft 能力；卡片由 `TranscriptStore.upsertSubagent` 建；并行子会话的正文字段按 `origin` 隔离合帧；**只带 state 的更新不得复活被 500 条窗口淘汰的卡**（标签回填自 Agent map，`announced:false`），否则重开长会话底部堆出 `Sub-agent · unnamed` |

### 2.7 侧边栏树（`src/ui/SessionTreeProvider.ts`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 树的一级/二级节点 | `agentNodes` / `agentChildren` | 二级来源见下两行 |
| agent 侧会话列表 | `agentSourced` / `fetchList` / `loadMore` | 需要 `session/list` 能力；`error` 态渲染 `errorLeaf`（Retry = `vac.refreshSessions`），**只在 idle/invalidate 时重取** —— 否则 VS Code 反复要 children 会变成对失败 `session/list` 的 ~50ms 重试环 |
| 本地缓存会话列表 | `localSourced` / `localItem` | 需要 load/resume 能力 |
| 能力探测 | `probe()` | 探测前会 `ensureConnected` |
| 刷新节流 | `refresh()` | 50ms 合并，避免风暴 |

### 2.8 配置与 agent 接入（`src/agents/`、`src/config/`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 加一个 agent | `inferAgentKind()` + `AgentProfile.ts` + `package.json(contributes.configuration.vac.agents)` | 先跑 `scripts/probe-agent-init.mjs --agent "<命令>" --session` 看它声明的能力/认证方式/配置项，再判断有没有 **专有 `_meta` 需求** |
| 改 agent 排序 | `AgentConfig.getAgentNames` | 只把第一个 Claude 提前，不全排序 |
| 适配器换包 / 旧配置迁移 | `AgentMigration.ts` 的 `REPLACEMENTS` + `AgentConfig.offerAgentMigration` | 只改写用户显式配置的 scope（全局 / 工作区）；默认值直接改 `package.json` |
| 改设置项 | `package.json(contributes.configuration)` | 前缀必须 `vac.` |
| 改设置项的作用域 / 覆盖提示 | `SettingScope.ts` 的 `resolveSetting` / `writeSetting`；面板侧 `ChatPanelHost.settingsItems` 的 `scope`/`source` + `html/client/settingsPanel.ts` | 顺序：工作区 > 用户 > `~/.vac/config.json` > `package.json` 默认；面板写**当前生效层** |
| 新增跨 IDE 全局配置键 | `GlobalSettings.ts` 的 `GLOBAL_SETTING_KEYS` + `setGlobalValue`；再在 `SettingScope.CONFIG_SETTING_KEYS` 登记 | 白名单之外的键不落 `~/.vac`；密钥永不进这里 |

### 2.9 Dashboard（`src/dashboard/`）

| 我要改的东西 | 关键函数 / 锚点 | 备注 |
|---|---|---|
| 统计口径 / 窗口 / 聚合 | `usage/UsageIndex.ts` | 纯逻辑，配 `.spec.ts` |
| 转录根目录 | `defaultClaudeProjectsDir` / `defaultCodexSessionsDir` | 分别认 `CLAUDE_CONFIG_DIR` / `CODEX_HOME`，否则 `~/.claude` / `~/.codex` |
| Claude 转录解析 | `usage/ClaudeUsageSource.ts`、`usage/JsonlUsageSource.ts` | 增量只读新增字节 |
| Codex 转录解析 | `usage/CodexUsageSource.ts` | 按回合 `token_count` 差值 |
| 价格与成本估算 | `usage/pricing.ts`（`PRICING_AS_OF`） | 是**估值**，UI 标 "est." |
| 扫描编排 / 文件监听 | `usage/UsageService.ts`（`setEnabled` / `replaceSources` / `refresh` / `startWatching`） + `extension.ts` 配置队列 | enabled 门控、单飞/防抖、AbortSignal；禁用停止 watcher/扫描，换目录等待旧任务与落盘再重建 |
| HTML / 客户端脚本 | `DashboardHtml.ts` + `DashboardHtml.spec.ts` / `DashboardClient.spec.ts` | 无外部依赖，手写脚本 |
| 视图与消息 | `DashboardViewProvider.ts` | 无 `retainContextWhenHidden` |

---
