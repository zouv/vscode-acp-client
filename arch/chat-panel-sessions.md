# Chat 面板 · 会话目录与重开路径

> **这是什么**：`arch/chat-panel.md` §5.13–§5.15、§5.48 的**拆出部分**。
> §5.24（历史选择器的目录过滤）已再拆到 [`chat-panel-history-dirs.md`](chat-panel-history-dirs.md)（2026-12-07，体量超 25,000 字）。
> 主文件已到 488 行，超了 `ARCHITECTURE.md` §0 那条「体量铁律」（超过 ~400 行即拆分）。
>
> **为什么这几节放在一起**：它们是同一个主题的几面——**会话与它的工作目录**。
> 建会话时选目录（§5.15）、已存在会话的目录从哪来（§5.14）、重开会话时那条 replay 链
> 怎么测（§5.13）、以及重载后的恢复（§5.48）。它们共享同一个前提：
> **cwd 是会话级属性、且由协议固定在创建时**。
>
> **§5.x 的编号原样保留**（与 `chat-panel.md` 同一套编号，跨文件连续），所以各处引用只需换文件名。
>
> **配套（面板分册群，均沿用同一套 §5.x 编号）**：面板的整体架构、文件职责、消息纪律、安全约定、
> 权限卡、大纲/引导条、以及面板审计的结论表，都在 [`chat-panel.md`](./chat-panel.md)（§5.1–§5.12）；
> 记录区见 [`chat-panel-records.md`](./chat-panel-records.md)；
> 输入侧与抽屉见 [`chat-panel-input.md`](./chat-panel-input.md)；
> 会话状态、诊断与几何见 [`chat-panel-state.md`](./chat-panel-state.md)；
> 任务路由见 [`../ARCHITECTURE.md`](../ARCHITECTURE.md)。

---

### 5.13 replay 路径：怎么测、怎么重抓、以及那条「重开后正文消失」的真根因（CUSTOM-20260925-053..055）

**这一节回答两个问题**：这条路径以前为什么查不出来、以及下次该怎么查。

**病灶（055）**：`contentBlocks.isBlankText()` 的 `return true` / `return false` 是**反的**，
于是 `if (!merges && isBlankText(text)) return null;` 这条「看不见就不建记录」的守卫，
实际做的是**「看得见就不建记录」**。实时路径靠一个巧合掩盖了它（agent 实时先发一个空白分片，
按反判据"不是空白"⇒ 记录被建出来，之后正文走合并分支），而 `session/load` 的 replay 是
**单块真切正文、前面没有空白** ⇒ 助手正文与 Thought 记录**整条被丢**。
完整复盘见 `docs/pitfalls.md` #22 —— 那一节比这里更该读。

**两条重开路径本来就不同**（这是所有相关排查的第一道分岔，别再重复怀疑）：

| 重开方式 | 走哪条路 | 客户端看到什么 |
|---|---|---|
| 会话**仍 live**（在另一个标签里） | `loadSession` 只 `focusSession` | 宿主 store 的**快照** hydrate → 应与实时完全一致 |
| 会话**已关闭**（或本窗口从未打开） | `session/load` → **replay** | 由 replay 流**重建**的 transcript |
| `resume`（agent 不支持 load） | 无 history，只有提示 notice | 几近空白（**这是设计如此**，不是 bug） |

**这一层怎么自动测**（`src/test/chat-panel.test.ts`，`CUSTOM-20260925-054`）：

- 在**真 Extension Host**（`npm test` 已提供）里构造真实的 `SessionManager` / `ConnectionManager` /
  `AgentManager` / `ChatPanelHost`，用桩 `ChatSurface` 拦下宿主**准备发给 webview 的每一条消息**。
- 用 `src/test/fixtures/claude-code-session-load.json` 驱动——**真实 agent 抓的**字节。
- 断言四件事：replay 的正文不得被静默丢弃 / 不得留下永远 `streaming` 的记录 /
  快照与增量一致 / live 对照组同样不丢。外加一条**诊断**：打印 live 与 replay 的**通知类型直方图**。
- **下次再有人报「重开不一样」**：先看那条直方图。`replay:` 里有没有 `agent_message_chunk`／
  `agent_thought_chunk`？**有 = 我们丢了**（看 `isBlankText` 那类守卫、合并条件、客户端过滤）；
  **没有 = agent 没回放**（那时该做的是别把它渲染成"像是丢了内容"）。
  这一步把"猜"换成了"读一行日志"。

**夹具怎么重抓**（协议形状变了才需要）：

```bash
node scripts/capture-acp-replay.mjs --out src/test/fixtures/claude-code-session-load.json
```

它会**真的拉起 agent、花额度、并在该 agent 的会话历史里留一个新会话**，所以是一次性动作。
它把 live 与 replay 两段流写进同一个文件（测试要靠这一点做对比），并且**在一次性临时目录里跑**。

**这一层不测什么（写在文件头，也写在这）**：**不做 DOM 测试**。
它能判定的三类问题全在协议流上可判，而这样测试不依赖 webview、跑得快、不会因布局细节而脆。
**布局类问题**（空白条 / 条目被压扁 / diff 被折叠 / 按钮化后外观错位）仍只能人工验收——
`docs/03-验收清单.md` 里的那些项**仍然有效，不要因为"有测试了"就跳过**。

**同族的收尾（053）**：`user_message_chunk` 到达时要 `finalizeEntries({only:'assistant'})`，
`session-load-end` 时要 `finalizeEntries()`——replay 是**有限**流，结束后不可能还有东西在流式。
两处都不做的话，记录会永远停在 `streaming: true`，把 `aria-busy` 钉在 true、**读屏从此静默**。
**INV-I：replay 路径上不许留下 `streaming: true` 的记录**（`ChatPanelHost` 的两处 finalize +
测试里的 `no entry is left dangling as streaming` 是它的守卫）。

**回放期间不向 webview 逐条推送（2026-11-08）**：`SessionManager.isLoading(sessionId)` 为真时，
`ChatPanelHost.post` 丢弃该会话的 `append / appendText / revise / toolUpdate / markdownRendered`
（记录仍全部落进宿主 `TranscriptStore`）。加载遮罩本来盖住内容，而逐条推送会灌满 webview 的
FIFO 消息队列 —— 用户在加载中切换 tab 时，客户端先本地高亮新 tab 再发 `focusSession`，
宿主的 `focus` 回包会排在那条洪流后面，看起来就是「消息面板一直停在旧会话的加载态，直到加载结束才切过去」。
`session-load-end` 现在只在**该会话仍是焦点**时 `pushFocus()` 补一份快照（含已收尾记录与预渲染 html）；
焦点已被切走 ⇒ 什么都不发，绝不把焦点抢回来。`prefillReplayMarkdown` 也只对当前有主 surface
显示的会话下发 `revise`（否则静默写入 store，下次 focus 快照带上）。
**ToolInvocationStore.finalizeOpen** 在 `session-load-end` / `finalizeTurn` 给没有终态的工具盖 `endedAt`：
回放最后一条工具或一轮被取消时，Task 的区间不能一直开到 `now`，否则它会把之后所有工具调用吞进嵌套窗口。

**历史选择器的「替换」顺序（2026-11-08）**：`handleOpenHistorySession` 先判定要不要替换当前聚焦会话
（`isSessionRunning` 为真或 `isLoading` 为真 ⇒ **不替换**，新会话作为额外 tab 打开），再用
`openExistingSession` 打开目标；**只有打开成功之后**才关闭旧会话。开失败（`session/load` 抛错）时旧 tab
原样保留。多根会话的 `additionalDirectories` 现在随 `SessionHistoryStore` 持久化
（`setAdditionalDirectories`），重开时从缓存取回并传给 `session/load` / `session/resume`；
`session/list` 不带这个信息，所以第一次打开前就存在的会话仍由 agent 自己记忆。
宿主还用 `openingHistorySessions` 丢弃同一会话的并发打开请求：`openExistingSession` 会加入在途的
open，而 `openedLive` 在它 resolve 之后**强制聚焦**——重复点击（历史行/恢复 tab）会因此变成
"加载完成后把焦点抢回去"，正是加载中切 tab 时必须避免的形状。

### 5.14 每会话工作目录（CUSTOM-20260925-056..057）

**为什么需要**：多标签并发会话从 010 起就能用，但**所有会话共用同一个 cwd**——
`getWorkspaceCwd()` 硬编码「工作区第一个文件夹」，被四处调用点各自调用。于是"不同会话用不同目录"
做不到，而用户的真实工作方式就是跨项目切换（「Open previous session」里 245 条会话横跨多个仓库）。

**协议是支持的，而且实测确认过。** `NewSessionRequest.cwd` 的原文是
*"The working directory for this session"*——**会话级**属性，与 agent 进程的 cwd 无关。
2026-09-25 用 `scripts/probe-session-cwd.mjs` 实测（进程在 A、会话声明 B）：
`pwd`、`ls`、读相对路径**全部落在 B**，A 那边的东西一个都没出现 ⇒ **`honours-session-cwd`**。
**这一条是整个特性的前提**：若适配器沿用进程 cwd，就必须按 (agent, cwd) 分进程，
`agentProcesses` 的键要变——那是量级不同的改动。**协议形状或适配器版本变化后请重跑探针。**

**cwd 的解析链**（`SessionManager`）：

| 场景 | 取值 |
|---|---|
| `createSession(agent, {cwd})` | 显式 cwd → 否则 `resolveDefaultCwd()` |
| `loadSession` / `resumeSession` | 调用方给的 cwd → 否则**本地历史缓存里那条会话自己的 cwd** → 否则 `resolveDefaultCwd()` |
| `resolveDefaultCwd()` | `vac.defaultWorkingDirectory`（**校验：必须是绝对路径且存在**，否则拒绝并记日志）→ **活动编辑器所在的 workspace folder** → **最后编辑过的 workspace folder**（编辑器区聊天面板激活时 `activeTextEditor` 为空）→ 第一个工作区文件夹 → `process.cwd()` |
| 进程 spawn（`ensureConnected`） | 作为**偏好**传入；只影响首次 spawn，进程在会话间复用 |

**一个被顺带修掉的现网 bug**：历史选择器展示的是 agent 侧 `session/list`（**跨目录**），
而点开时宿主从不传 cwd ⇒ 告诉 agent 的是**当前工作区**，
一条属于 `<another workspace>` 的会话会被当成住在这里重开。
行的 `cwd` 早就取到了（只用在 tooltip 上），只是没被使用。现在客户端在行上写 `data-open-cwd` 并回传。
**注意**：这条链还有第二层兜底——`loadSession` 会查本地历史缓存；
但**跨工作区的会话不在那个缓存里**（`workspaceState` 是按工作区分桶的），
所以**客户端回传的那一份是主力，缓存只是兜底**，两者都不能省。

**已知边界（本轮不修）**：

- **列表的"全集"由 agent 与它的存储共同决定**：agent 的 `session/list` **不含仍在其他窗口开着的会话**
  （实测见 `scripts/probe-session-list.mjs` 的**磁盘 ↔ agent 对账**：本项目 8 个转录文件、
  agent 只报 6 个、`disk-only = 2`、`agent-only = 0`）。094 起从**转录目录**补这一块，
  但仍有边界：① **只补当前工作目录那一个 slug**（别的目录的会话仍只能靠 agent 报）；
  ② **只有 Claude Code**（那是它的私有存储）；③ 转录格式变了就只退化成"没有补充"。
  **再有人报"列表少了"，先跑那个探针**——它把"agent 没报"和"我们过滤掉了"一次分开。
- **从转录目录补出来的行可能还在别处开着**：tooltip 里写明"read from the transcript folder — the agent did
  not list it"。打开它（`session/load`）会与另一个写入方共用同一个转录文件——官方插件同样允许这么做，
  但这是**有代价的**，所以标记必须保留、不能省成"看起来和别的行一样"。

- **cwd 在会话创建后不可改**（协议只提供 `session/new` / `session/load` 时的 `additionalDirectories`，
  没有"改 cwd"）。所以 UI 上它只能是"新建时选"，已发出消息的会话里它是只读的。
- **打开历史会话会按需连接（083）**：`openExistingSession` 在**读能力之前**先
  `await ensureConnected(agentName, opts.cwd)`。原因见 `pitfalls.md` #30：
  `session/load` / `resume` 的能力来自 ACP 的 `initialize` 握手，**没连接过 ⇒ 缓存里没有 ⇒
  旧代码把它读成"这个 agent 不支持"**。历史选择器未连接时列的是**本地缓存**（设计如此，
  计数行写着 "from the local cache"），所以那会儿每一条都点得动、每一条都失败。
  `opts.cwd` 顺带作为进程启动的偏好 ⇒ 跨目录的会话在它自己的目录里被打开。
  **已知体验缺口**：连接 + 重放期间没有 loading 反馈（要补的话该给客户端一条状态，别在记录区打印噪声）。
- **`recentDirectories()` 只在 `workspaceState` 里**，因此只记得**本工作区曾用过**的目录；
  新工作区开局是空的。要跨工作区就得走 agent 侧 `session/list`（下一步 058 会合并两者）。
- **`session/close` 不会把会话从 agent 历史里移除**（[图1] 里两条我抓包留下的空会话是证据）。
  这也是「点 `+` 立刻建会话、改目录就重建」被否掉的原因：那样每改一次目录就留一个空会话。
  改为**草稿页**（058）：发出第一条消息时才建会话。
- **`additionalDirectories`（一个会话挂多个目录）** 是实验性能力，本轮不做。

### 5.15 草稿页与目录选择（CUSTOM-20260925-058）

**一句话**：点 `+` 不再立刻建会话，而是开一个**本地草稿页**；在那一页上选好工作目录，**发出第一条消息时**
才 `session/new({cwd})`。

**为什么不是"先建会话、改目录就重建"**（这是本节最该记住的一条）：
ACP 没有"改会话 cwd"的请求——cwd 只在 `session/new` / `session/load` 时给定——所以"改目录"只能**重建**。
而 **`session/close` 不会把会话从 agent 的历史里移除**：用户的「Open previous session」列表里
那两条 `In two sentences: w…` / `File byte size markdown table` 就是我两次抓包留下的空会话。
于是"每改一次目录就重建"会给用户的历史里留下一条垃圾会话——**改三次就三条**。

| 关注点 | 规则 |
|---|---|
| 草稿是什么 | **纯客户端状态**（`boot.ts` 的 `drafts` / `focusedDraftId`），宿主不知道它，也没有 `sessionId` |
| 存活性 | **`sessionsChanged` / `boot` 不得把它冲掉**。服务端列表按定义不含草稿——所以 `tabs.setSessions` 刻意**不碰** drafts，草稿走独立的 `setDrafts` / `setDraftFocus`。漏了的表现是"点 `+` 后标签闪一下就没了" |
| 两个模式互斥 | `composer` 的 `setFocus` 清 `draft`、`setDraft` 清 `sessionId`——因为 `send()` 按 `state.draft` 分支，留一个陈旧的会让发送走错路 |
| 发出第一条 | `createDraftAndSend {draftId, agentName, cwd, text}` → 宿主 `createSession(agent,{cwd,focus:true})` → **复用 `handleSendPrompt`**（`recordFirstPrompt` / 附件 / `finalizeTurn` 都在里面） |
| **首条消息的界面时序（2026-11-11）** | `session/new` 一回来就发 `draftResolved` 并画用户气泡；模式/模型/推理强度与草稿选择的应用（`applyDraftConfiguration`）变成 `handleSendPrompt` 的**发送前闸门**（`beforeSend`），只挡 `session/prompt`、不挡界面。原先这些 `set_config_option` 串在 `draftResolved` 前面，是 `session/new` 之后用户看到的第二段等待。**「首轮必须跑在用户选的配置上」不变** |
| 应答相关性 | `draftResolved {draftId, sessionId}` / `draftFailed {draftId, message}`。**`draftId` 不能省**：`createSession` 会连带触发 `session-created → sessionsChanged → focus`，靠"收到新 focus 就删草稿"在慢/失败路径上会留下孤儿草稿或误删 |
| 失败时 | 草稿**和已输入的文字都保留**——composer 在发送时只**视觉上**清空输入框（文字先存进草稿表），`draftFailed` 时若用户没重新输入就把文字还原；成功则 `draftResolved` 后忘掉。这样回车立刻有反馈，而建会话失败仍然一个字不丢 |
| **目录搜索命中但缺目录本身（2026-11-19）** | `Use this directory`（`data-cwd-use-query`）不再只在"无结果"时出现：搜索文本像路径、且过滤后的候选里没有它本身（例如输入 `/old`，结果只有 `/old/project`）时同样给出——用户复制来的目录不必先清空搜索就能采用。目录同一性用客户端 `pathKey`（分隔符归一、去尾分隔符、折叠大小写）近似宿主的 `directoryKey`，只用于本地去重判断，不做真正的过滤 key |
| **目录搜索无结果（2026-11-11）** | 除 `Clear search` 外还提供 `Use this directory`（`data-cwd-use-query`）：直接把搜索框里的文本当作本会话（或新草稿）的工作目录。文本先 trim、去掉 Explorer「复制为路径」自带的成对引号；仅在它像路径时出现（开头 `/`、`~`、盘符 `X:\`，或含 `/` / `\`）——裸词是搜索词，不是目录。路径不存在时由 `session/new` 报错走 `draftFailed`，不在这里静默吞掉 |
| 消息位置 | 三条请求都**非会话作用域**，因此在 `verifySession` 守卫**之前**（§5.4 规则二）；四条应答都**定向**给发起请求的那个面 |
| 目录候选 | 工作区文件夹（**含多根**，此前只用了 `workspaceFolders[0]`）/ 最近用过（本地 `recentDirectories` 与 agent 侧 `session/list` 的 cwd **合并**——前者是 `workspaceState` 作用域的，新工作区开局为空）/ 默认目录 / 「浏览…」走宿主 `showOpenDialog`（webview 打不开） |
| **目录候选的刷新（203）** | 这份列表会变（Browse 选的目录、刚用过的目录要等宿主把它们算进最近列表），所以**每次打开抽屉都回头问一次**：先用手上那份渲染（列表永远瞬间出来），回复到了再重渲染。**只在"还没数据"与"打开时"问** —— boot 在切草稿/切会话时也会调 `refresh`，那时抽屉是关的，不能每次都付一次宿主往返（它的回复可能带一次 `session/list`）。此前 `choices` 是**一次拉取、终身缓存**（连 `reset()` 都不清）⇒ 当天新用过的目录永远进不了「Recently used」（用户报的就是它） |
| **「Recently used」删一条（2026-10-28）** | 行右侧的垃圾桶按钮（与主按钮是**兄弟**，button 不能嵌套）：点完本地立刻拿掉、再发 `removeRecentDirectory`。列表是**派生**的（会话条目的 cwd + agent 的 `session/list`），所以宿主记的是"不想再看到"（`vac.recentCwdDismissed.v1`）并在两个来源合并时统一过滤；同一目录再新建会话即自动恢复。**去重按 `directoryKey`（见上）**：`F:/x` 与 `f:/x` 只留第一条（2026-10-28 用户报的重复行），删除也按同一性生效。 |
| **目录收藏（2026-12-07）** | 「Favorites」分组在「Recently used」上面；历史行星标切换收藏，收藏行右侧实心星移除。客户端先改 `choices.favorites` 再发 `setDirectoryFavorite`，宿主写 `vac.favoriteCwds.v1` 并重发候选；按 `directoryKey` 去重。 |
| 已开始的会话 | 目录**只读**（协议固定），抽屉里点候选 = 在那个目录里开一个**新草稿**（不假装能改） |
| 空态 Connect | 改为 `ensureConnected` + 草稿：只拉进程、**不建会话**（按钮的意义"我这个 agent 起得来吗"靠 `ensureConnected` 仍会抛错来保留）；该 agent 已有会话则聚焦最新那条 |
| 键盘 | `#cwdBtn` 是真 `<button>`（047 的规矩）；三个抽屉（outline / history / cwd）**互斥**，开一个关掉另外两个 |
| **地址栏色块与抽屉对齐（2026-11-23）** | `#cwdBtn` 做成**有底色 + 圆角的色块**（`--vscode-input-background`，hover / 打开各加深一档；`:disabled` 退回透明，空态仍是"一句说明"），把目录路径与两侧图标按钮在视觉上隔开；`directoryMenu.show()` 在 `drawer.hidden = false` 之后调 `alignDrawer()`，按按钮相对 `.session-header` 的几何写 `left` + `width`、`right: auto` ⇒ 抽屉的左右边缘与色块**逐像素对齐**（window resize 时重算）。验收：`preview-records.mjs` 的 `#cwdmenuprobe` 读 `dxLeft` / `dxRight` / 宽度 / 圆角。**悬停底色**：`.nest-toggle.off` 与 `:hover` 同权重且排在后面，会盖掉悬停色（Tail / 自动展开 / Times 三个关着的按钮"没有悬停反馈"）——悬停选择器用 `:not(.on)` 提权，开着的按钮保持 `.on` 底框 |
| **切回会话标签（080）** | 点会话标签只发一条 `focusSession`，**渲染完全依赖宿主的 `focus` 应答**；而 `SessionManager.focusSession` 在"**已经是这个会话**"时 early-return（只在**变化**时 emit）。草稿是客户端私有的、宿主不知道它存在 ⇒ 宿主"我这边已经是 A 了"就不回话 ⇒ 面板永远停在草稿页，A 的标签看起来是坏的。修法是宿主侧 `focusSession(sessionId, { force: true })`（manager 自己对 newConversation/loadSession/resume 用的同一条惯用法）。**规矩：客户端显式请求的聚焦，宿主必须回话**——客户端的"我在看什么"不是宿主状态的函数（草稿/空白页就是反例）。守卫不放宽：未知会话照旧丢弃 |

**草稿的固有代价 —— 已被 补上**：草稿没有 `sessionId`，而模式 / 模型 /
斜杠命令都是 agent 在 `session/new` 时（或之后的通知里）下发的，所以草稿页本来只有输入框。
现在由宿主按 agent 留一份"上一次会话的快照"来填（`listDraftOptions` → `draftOptions`），
用户选的值随 `createDraftAndSend` 一起走、建出会话后逐项校验再应用 —— 见
[`chat-panel.md`](./chat-panel.md) §5.32。**仍然成立的部分**：从没在任何一个窗口里跑过该 agent
（也没有历史快照文件）时，草稿页依旧只有输入框；一旦某处建出第一条会话，快照落文件并广播
`draftOptionsChanged`，已打开的草稿会自动补全。

### 5.24 历史选择器的目录过滤（CUSTOM-20260926-079）

> 已拆到 [`chat-panel-history-dirs.md`](chat-panel-history-dirs.md)（目录同一性 / 候选 / 过滤 / 验收）。

### 5.48 会话恢复：重载/关闭后问一句要不要恢复上次的 tab（CUSTOM-20261009-209）

**为什么需要它**：`Reload Window`（或关掉编辑器再打开）会让扩展宿主重启 ⇒ agent 子进程被杀、
`SessionManager` 的内存态（`sessions` / `activeSessionId` / `agentProcesses` …）**全清**。而此前
**没有任何"上次开着哪些会话、最后聚焦哪一个"的持久化**（`SessionHistoryStore` 是"见过的会话"，
`uiPrefs.tabOrder` 只是顺序）⇒ 重开面板时只能走 CUSTOM-20260930-131 那条：**当场建一个新的空会话**，
用户开着的 N 个 tab 全丢，还在 agent 历史里白留一条。

| 关注点 | 规则 |
|---|---|
| 快照存哪 | globalState `vac.openSessions.v1`：`{ sessions: [{agentName, sessionId, cwd, title}], focused }`，**顺序就是 tabOrder 的顺序**（那样恢复出来的 tab 才回到原位）。写点：`session-created` / `session-closed` / `active-session-changed`，**防抖 300ms**（focus 会因为切标签频繁发生）。`liveSessionsInTabOrder()` / `buildSummaries()` 只读 `getMainLiveSessions()`，Side 不进 tabs、快照或恢复提示 |
| Side 隔离 | `origin === 'side'` 不写主会话默认配置与 openSessions 快照；`refreshLiveSessionIds()` 仍用 `getLiveSessions()` 包含全部 Side，避免后台 transcript 被 LRU 淘汰。Side 单面板内按创建顺序显示多个 tab，不读写主 `tabOrder`；源会话关闭只联动清理其子 Side。`releaseSideSession()` 清指定 Side 的 UI prefs 与意外 tabOrder 残留，Side 不注册 serializer |
| 不许把快照写空 | **只有"本生命周期里出现过会话"之后**才允许写空表 —— 否则重载后刚启动、一个会话都还没有的那一瞬间就会把上一次的快照抹掉（而那正是要读它的时刻）。`sawLiveSession` 就是这道闸 |
| 端给客户端 | `pushBoot` 加两个字段：`recoverable`（`recoverableSessions()`：快照里**现在不活**的那些——活着的已经是 tab 了；已被答复过或设置为 `never` 时返回空）与 `restorePref`。一条可恢复的都没有时不带 `recoverable` |
| 问不问 | 客户端：面板**空着**（无聚焦会话、无草稿）且设置不是 `never` 时才问。卡片的 `restore` 相位**压过 `ready`**（那张"Claude Code is ready"要让位）。设置项 `vac.restoreSessionsOnOpen`（ask/always/never，默认 ask），读写走 125 那套 `PanelPrefsIO` 注入缝 |
| 谁让位 | 提问待决期间：①宿主 `handleConnectAgent` **跳过 createSession**（否则用户既拿到新空会话又被打扰）；②客户端 `connection === 'connected'` 那句 `startDraft()` 也跳过（草稿页会把提问顶掉）。按 `+`（draftIntent）例外 —— 那是用户明确要一张新草稿。**2026-12-05 起没有任何可恢复会话时也不建真实会话**：连接只拉起进程，客户端开 New Session 草稿页，首条消息才 `session/new` |
| 编辑区面板恢复 | 侧边栏视图由 VS Code 自己持久化；编辑区的 `vac-chat-editor` 是 `WebviewPanel`，必须注册 `WebviewPanelSerializer`（配 `package.json` 的 `onWebviewPanel:vac-chat-editor` 激活事件）才会在 Reload / 重开 IDE 后回来。`ChatEditorPanel.restore(panel)` 接管面板、挂监听并 `attachSurface`；会话内容仍由本节的恢复快照 / 草稿页决定，序列化器不额外建会话 |
| 恢复加载（2026-12-17） | 点【Restore】宿主先把**上次聚焦的那条** `openExistingSession` 起来（面板立刻有内容），客户端把 N 条变成本地 `restoring` tab；其余快照条目存入 `restoreQueue`，随后 `restoreRemainingSnapshotSessions` **按快照顺序在后台逐条加载其余会话**（`openSnapshotSession(entry, true)` → `openExistingSession(..., { focus: false })`，不抢焦点、每条之间让出事件循环；`SessionManager.loadSession/resumeSession` 新增 `focus` 参数）。**快照保护**：目标会话的 `session-created` 会 debounce 重写 `openSessions`，因此 `saveOpenSessions` 会把 `restoreQueue` 中尚未加载的条目按原顺序合并回去（否则后台队列会把它们当作"已被关掉"全部跳过，这是 1.23.2 的实测回归）；`forgetRestorable`/`dismissSessions`/加载失败会从队列移除。加载完成的会话经 `session-created`/`refreshSessions` 让真 tab 顶替本地 tab；用户点击仍在后台打开的 tab 时，`openingHistorySessions` Map 等待同一 Promise 完成后聚焦该会话。 |
| 恢复中的面板提示（2026-12-02） | 用户点【Restore】后，`boot.restoreChoice` 立刻 `stateCard.setRestoring(true)`；宿主不管 eager 那条 load 成功还是失败，都回 `restoreFinished { sessionId, ok, snapshot: true }`，boot 收到后置回 false。期间 `phase()` 为 `restoring`（压过 `ready`），卡片显示 "Restoring N sessions…" + 转圈、按钮与自动连接开关退场；此前这段时间卡片会滑到 "X is ready"，看起来像已经恢复完成。 |

| 顺序 | 待恢复的 tab 与真会话**放进同一张 `tabOrder` 排名**（`tabModels()` 先把两者合成一个列表再排）—— 否则恢复出来的会全挤到真会话后面。**拖拽排序同样包含它们**（2026-11-10）：待恢复 tab 可拖、也是落点边界，否则会出现「未 load 的几条拖不动、别的 tab 也插不进去」的死角 |
| `keepOthers` | `handleOpenHistorySession` 的**替换语义（099）只属于历史选择器**（那是导航，不该越点越多）。恢复是"多开" ⇒ 新增 `keepOthers` 跳过"关掉当前聚焦会话"那一段；其余（preload times → `openExistingSession`）一字未改 |
| 关掉一个未加载的 | 只丢本地那条 + `forgetRestorable`（宿主把它从快照里摘掉）—— 否则下次重载还会拿它问你，而用户的动作明确是"不要它"。会话**已经活了**时反之：`setSessions` 里让真 tab 顶替那条本地 tab |
| 【New session】 | `dismissSessions`（清快照 + 本次不再问；宿主同时取消排队中的防抖写入并广播 `sessionsDismissed`）+ 客户端 `startDraft()` ⇒ 停在**全新草稿页**，目录 / 额外目录 / 模式模型都可先配置，**不立刻建真实会话**（旧版是 `connectAgent`，会立即建一个空会话） |
| 记住选择 | 卡片上勾了「Remember my choice」再点按钮 ⇒ Restore → `always`、New session → `never`（写设置并回话广播，另一个面/设置面板改了也跟上） |
| 跨面退场 | `sessionsDismissed` 是广播：另一个已打开的面收到后清空本地 `recoverSessions` 并让卡片退场。**不清** `tabs.setRestoring` —— 已点过 Restore 的本地待恢复 tab 仍然可点开 |

> 既有漂移（本轮未修）：`vac.restoreSessionsOnOpen = 'always'` 目前仍会显示恢复卡片（`recoverableSessions()` 只排除 `never`）；`never` 下连接时仍会直接建真实会话。
| 失败不纠缠 | `startRestore` 里那条加载失败（会话在 agent 侧已经没了）⇒ 把它从快照里摘掉 + 报错，下次不再问 |

**不做**：不恢复草稿页（未发出的内容只在客户端，重载即失 —— 同浏览器不恢复未提交表单）。
草稿 tab **可以**拖拽（2026-11-12 起：客户端维护 `draftOrder` 与 `draftAfter` 锚点，见 `tabs.ts` 的 `tabModels`），
待恢复 tab 也与真会话共用 `tabOrder`。草稿顺序只活在客户端内存里，不进宿主 `tabOrder`（刷新即失，与草稿本身一致）；
会话落点折算成"前面有几条会话"，草稿落点按左侧最近的会话做锚点。

**首条消息发出后的落点（`tabs.adoptDraftPosition`，2026-11-16 / 2026-12-05 修订）**：草稿在被 `draftResolved`
移除之前，先用它**在渲染出来的条带里的位置**给新会话占位 —— `visualOrderAroundDraft` 读 `layoutSlots()` 的
DOM 顺序（分组段按成员展开），邻居只取非草稿 tab，然后同时写 `tabOrder` 与 `tabGroups.layout`
（`tokenForTabId` 把分组成员映射回组 token）。**不要退回用 `tabModels()` 算邻居**：分组页签上线后
逻辑顺序与视觉顺序可能不一致（分组段可以夹在两个未分组页签之间，`tabOrder` 也可能还留着已关闭的 id），
按逻辑顺序算会把新页签放到用户没看见的位置。条带尚未渲染草稿时退回 `tabModels()`。
真机诊断：`[vac] draft adopt <draftId> -> <sessionId> at=… left=… right=… next=…`。

**验收**：客户端桩 8 条（卡片提问态与退场规则、两个按钮 + 勾选把回答交给 boot、New session 开草稿
且不建会话、Remember 写 never、New session 文案、待恢复 tab 的排序/点击/关闭、活了就让位）；
宿主 8 条（设置消毒、快照写盘并端给下一个窗口、`keepOthers` 不关别的、有快照时不自动建会话而
`never` 时照建、三条消息落地、`sessionsDismissed` 双面广播、dismiss 取消排队中的快照写入、
`startRestore` 只加载聚焦那条）；
真 Chromium `#restorecard` / `#restorecardprobe`（相位/文案/三个待恢复 tab + 点一下发出去的是
`startRestore`）。
