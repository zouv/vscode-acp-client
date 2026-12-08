# Chat 面板 · 历史选择器的目录过滤（分册）

> 由 [`chat-panel-sessions.md`](chat-panel-sessions.md) 拆出（2026-12-07，体量超 25,000 字）。
> **§5.24 编号原样保留**；跨文件引用按本文件名查找。导航见 [`chat-panel.md`](chat-panel.md) 顶部分册表。
### 5.24 历史选择器的目录过滤（CUSTOM-20260926-079）

**为什么需要**：这个列表是 **agent 侧的**（跨目录），实测 232 条会话横跨多个仓库——
没有过滤就得在两百多行里找一条。

**一句话**：header **左侧**一个 chip 兼管"开关"与"选目录"（`All folders` / `<目录名>`），计数行
（`4 of 264 sessions · from the agent + local sources`）紧跟在它右边；过滤是**纯客户端的 key 比较**，
key 由宿主算好。

`UiPrefs.historyDisplayLimit` 限制**已加载**、经目录与文本筛选后的渲染行数，0 不限；`sessionMenu.applyPrefs` 在抽屉非加载时即时重绘。它不改变 ACP 分页、缓存、目录候选或搜索范围，不删除历史。`UiPrefs.historyWidth`（默认 600，320–1200）是抽屉宽度：客户端写 inline `width`，CSS `max-width: calc(100% - 12px)` 让窄面板自动收缩；同样经 `applyPrefs` 即时生效。

| 关注点 | 规则 |
|---|---|
| 控件形态 | **一个 chip 兼管两件事**（`📁 All folders ▾` / `📁 <目录名> ▾`）：点开菜单，首项 `All folders` 就是关闭过滤。"开启"与"选一个目录"本来就是同一个动作，拆成"勾选框 + 下拉框"是两步操作 |
| 何时出现 | **只要列表里有目录候选就显示**（2026-12-03 起；此前是"候选 ≥ 2，或过滤正生效"，于是草稿页只有一个目录时整颗 chip 消失，「All folders」根本打不开）。用 `hidden` 属性（`.picker-btn` 的 `display` 被全局 `[hidden]{display:none!important}` 压住，这是 pitfall #13 的正确用法） |
| 候选从哪来 | **只来自列表里真实出现过的目录** + 当前会话的目录（**0 条也在**）。过滤一个列表里没有会话的目录只会得到空列表，所以「浏览…」在这里是死路；而"默认目录不在菜单里"会像一个坏掉的控件。**排序：名称字母序**（[142]：原先 current → 条数降序 → 名称，前两个键把字母序盖住了，看起来就像"根本没排序"；当前目录只保留 `current` 标记——客户端据此高亮它——不置顶）。**2026-11-19**：客户端 `sortedOptions` 再排一次（幂等）：宿主已排过，但补扫/未来来源可能绕过它；`Unknown folder` 永远最后 |
| 候选怎么显示 | `label` 而不是 `name`：**两个目录同名时标签向左长**（`work/Project` vs `archive/Project`）——第一个真实列表里 "Project" 就出现了两次（同一仓库的两份检出），两个一模一样的标签根本没法选。唯一的名字保持原样（不长） |
| **点击落在哪里，要问派发时的路径** | 关闭判定用 `event.composedPath()`，**不是 `drawer.contains(event.target)`**：选中目录会重建菜单行，把正在冒泡的那个按钮摘下来，而 `contains` 对游离节点恒为 false ⇒ 这次点击被判成"点了外面"、**整个列表关掉**（用户复验当场发现的那个 bug）。派发路径在事件派发瞬间就固定了，所以它仍然答得出"这次点击在不在抽屉里"。完整教训见 `pitfalls.md` #28 |
| 目录同一性 | `historyDirs.directoryKey`：反斜杠→正斜杠、去尾分隔符（`D:\x\` = `D:\x`；`C:\`/`C:`/`C:/` 都折成 `c:`）、**大小写只在 win32/darwin 折叠**（linux 的 `/Home` 与 `/home` 是两个目录）。**刻意不用 `path.normalize`**：它在不同平台上行为不同，会让行为与测试都变成环境相关的 |
| 谁算 key | **宿主**。客户端只比较两个 key —— 于是"这两个路径算不算同一个目录"只有一个地方需要想清楚。列表本来就在客户端，**换目录不产生任何往返**（那会是一次 `session/list`） |
| 记忆策略 | **开关持久化**（`vscode.setState`，同 `Times`/`Sub-agents`）；**[155] 默认值为"开"**——只有用户显式选过一次 `All folders`（存成 `historyFolderFilter: false`）才不再自动筛，那次选择会被记住；**目录每次打开都重新取**。记住目录会在切到别的项目后继续过滤一个已无关的文件夹。**空态的「Show all folders」是临时逃生口、不写偏好**（`applyFilter('', false)`，只在本次打开显示全部），只有目录菜单里的「All folders」才持久化关过滤 |
| 默认目录 | **[155] 来自地址栏**：客户端把 header 的 `#cwdBtn` 正显示的目录（聚焦草稿的 `cwd`，否则聚焦会话的）随 `listHistory { cwd }` 送上来，宿主按它标记 `current` 候选，客户端据此设默认过滤 —— **"用户看到的"与"默认筛的"同源**（草稿的目录是客户端私有的，宿主本来猜不到，058）。客户端没送（没有聚焦会话 / 会话没有 cwd）⇒ 未过滤，**不会**替用户挑一个目录；宿主侧的 `historyFilterCwd`（聚焦会话属于该 agent 时用它的 cwd，否则第一个工作区文件夹）**降级为兜底**，只为不带 `cwd` 的调用保留。默认筛到某个目录时**同样会按需补扫磁盘**（`requestSupplement`，与手动选目录同一入口）——否则"默认目录不是第一个工作区文件夹"时会缺掉 094 补出来的那些磁盘会话 |
| 计数行 | 未过滤：`232 sessions · from the agent`（不变）；过滤：`12 of 232 sessions · from the agent`——**总数不能省**，只写"12 sessions"会像 agent 丢了两百多条 |
| **列表来源是并集（092）** | `source: 'agent' \| 'local' \| 'merged'`（`merged` = 有多个来源贡献）。连上 agent 时是 **agent 列表 ∪ 转录目录 ∪ 本地缓存**：靠前者优先（agent 是"会话还在不在"的权威），只有后面来源知道的行带 `fromDisk` / `fromCache` 标记（tooltip 里说明），按 `updatedAt` 倒序。**为什么必须并集**：agent 的 `session/list` **不是全集**——实测（091 的探针）227 条里没有缺 cwd 的，但本项目磁盘上 8 个会话只报了 6 个，少掉的正是**仍在其他窗口开着的**那些 |
| **第三个来源：转录目录（094）** | Claude Code 把每个工作目录的会话放在 `<CLAUDE_CONFIG_DIR 或 ~/.claude>/projects/<路径里非字母数字都换成 '-' 的 slug>/<sessionId>.jsonl`。**官方插件看到的就是这个目录**，所以这里补上它（`diskSessions.ts`）。三条硬约束：**只对 `transcriptStore: 'claude'` 的 agent**（按 kind，见 `AgentProfile`；目录用该 agent 配置 env 里的 `CLAUDE_CONFIG_DIR`）；**初始只扫当前工作目录对应的那一个 slug**（与本地缓存同作用域）；**095 起按过滤目录按需补扫**——客户端过滤到具体目录时发 `supplementHistory { cwd }`，宿主 `readDiskHistory(agent, cwd?)` 按该目录扫描并增量返回（`historySupplement`），解决多根/跨目录场景下扫错目录的问题；**任何失败都只是"没有补充"**，绝不影响 agent 的那份列表。读取用**按行流式**、超长行跳过（转录能到几十 MB，且**第一行本身就可能很大**——按字符切一刀会读不到任何记录，探针的第一版就是这么错的） |
| **没有目录的行（093）** | `dirKey` 为空（agent 没报 cwd）的行**不属于任何候选**——但"不知道它在哪个目录"**不等于**"它在别的目录"，静默丢弃是把猜测当规则。现在：菜单末尾多一个 `Unknown folder (N)` 候选（哨兵 key `~unknown`，真实 key 必含分隔符、撞不了车），选中即筛出这些行；用真实目录过滤时计数行补一句 `· N without a folder` |
| 空结果 | 一行「No sessions in this folder」+ 一行可点的「Show all folders」（chip 不显眼，不能只靠它）。「Show all folders」走独立标记 `data-show-all` → `applyFilter('', false)`：**临时显示全部、不写 `historyFolderFilter`**（下次打开仍按地址栏目录自动过滤） |
| 挂载位置 | 菜单挂在 `.outline-head` **内部**：它已是定位元素（`position: sticky`），`top: 100%` 正好落在 header 下面——不量高度、没有常量偏移（pitfalls #24）。chip 与菜单是 `.outline-head-info`（`render()` 清空回填的计数容器）的**兄弟**，所以重渲染不会把它们清掉（077 的形态）。**[2026-10-19] 头部顺序 = DOM 顺序**：chip 在前（最左），`.outline-head-info` 在它右边；菜单锚点随之从 `right: 0` 改为 `left: 0`（`#historyFilterMenu.picker-menu.down`）。**2026-11-19**：`#historyRestore` 紧跟在 chip 右侧（`renderChip` 末尾调 `renderRestore`）。**[141] 但它必须能"溢出"浮层**：浮层 `#history` 原本是 `overflow-y: auto` 的滚动容器，而菜单的包含块（head）在它里面 ⇒ 菜单被裁成"head 底边到浮层底边"那么几行（历史列表越短它越矮，用户实测只剩两三行）。修法是把滚动**下移**到 `.outline-list`：`#history` 变成 flex column + `overflow: visible`，于是它不再裁剪任何后代，菜单高度交回自己的 `max-height` 单独控制。**只写在 `#history` 上**（`#outline` / `#cwdMenu` 里没有这种嵌套菜单，不动通用规则） |
| **「还原到当前会话目录」（2026-11-19）** | 头部 chip 右侧的 `#historyRestore`（图标 `restore`，向左返回箭头）：`currentOption()` 取宿主标了 `current: true` 的那条，`askedCwd`（地址栏当前目录）存在且 `filterKey !== current.key` 时显示；点击 `applyFilter(current.key)` 回到当前目录（与菜单里选它同一条路径，会持久化 `historyFolderFilter`）。地址栏没有目录（`askedCwd` 为空）时隐藏——宿主兜底猜的目录不是"用户看到的当前目录"，不提供还原 |
| **观感与历史列表区分（141）** | 两者都吃 `--vscode-dropdown-*` 那套 token（底色 / 边框 / 圆角 / 阴影几乎同值），叠在一起分不清谁是谁。给菜单加 `.filter-menu`，只把边框换成 `--vscode-focusBorder`——**不是画环**（环在这个面板里是键盘焦点，062 的教训），借的是 `.filter-chip.on` 那套"当前项"语义 |
| **谁画在上面（层叠，[141] 的第二件事）** | 菜单"被列表盖住"与"被裁掉"是两条独立的病因。历史行外套的 `.session-row` 带 `position: relative`（悬停的 Archive/Rename 图标要一个定位祖先），于是**每一行都是"定位元素、`z-index: auto`"**，与同样 `z-index: auto` 的 `.outline-head` 落在**同一个绘制步**；同一步内按 DOM 顺序画，而 `.outline-list` 排在 head 之后 ⇒ **行画在 head 之上**，行的悬停底色与右端图标直接压在菜单上（点下去命中的也是行，不是菜单项）。菜单自己的 `z-index: 20` **救不了**：`position: sticky` 让 head 自成层叠上下文，菜单被封在里面（抬到 999 也照样被盖）。能动的只有 head 这一层：`#history .outline-head { z-index: 2 }` ⇒ 整棵子树（chip + 菜单）进入"`z-index` > 0"那一步、画在所有 auto 的行之上。**只写 `#history`**（`#outline` / `#cwdMenu` 里没有 `.session-row`，没有这个竞争）。验收档 `#historyfilter`：走真路径建行 + 真点击 chip，探针用 `elementFromPoint` 读"那一点上最上面是谁"——**只能量不能推**（pitfall #31） |
| **菜单用 `.open` 类，不是 `hidden` 属性** | `.picker-menu` 自带 `display: none`，与 `.open` 的 `display` 是同一层级的竞争。写错的表现是"菜单永远不出现"，而它看起来像 JS 没跑——正是 pitfall #13 的反面 |
| 选中后菜单**不关闭** | 换目录通常是**连着比几个**（比较两个、或再试下一个），关掉就变成"重开→选→重开→选"。选中后菜单**原地刷新**：计数行、列表、以及菜单里那一项的激活标记都跟着变（这是用户 F5 复验时提的第一条修改）。焦点要还给新激活的那一行——重建会销毁刚点的按钮，焦点掉回文档后下一次 Tab 会从面板顶部重新开始。**点击抽屉里的别处**才收起它（标准下拉行为；chip 自己 stopPropagation，菜单行当然不能收起自己所在的菜单） |
| 行的删除 / 改名（2026-10-29） | Delete 先弹面板内 `NS.popover.confirm`（不可撤销），Rename 先弹 `NS.popover.prompt`（预填当前标题）；确认 / 提交后才发 `deleteSession` / `renameSession { title }`。宿主不再弹原生 modal / InputBox —— 触发点就在列表里，没必要挡住整个 IDE。共用组件见 `html/client/popover.ts` |
| Esc | **分层**：菜单开着时只收菜单，再按一次才收抽屉。否则一次 Esc 会把整份列表连同浏览位置一起丢掉 |
| 宿主回复 | `handleListHistory` 的三条路径（agent / 本地缓存 / 出错回退）合并成一个 `postHistory`——三处各自拼装正是"其中一处漏了 `dirKey`"的写法，而漏掉的表现是**那些行在过滤后凭空消失**。协议只做追加（请求侧 `cwd?`（[155] 地址栏目录）、回复侧 `dirKey?` / `directories?`），`directories` 里 `current: true` 的那条即默认目录，不需要另开字段 |

| **文本搜索（2026-11-05）** | `#historySearch` 放在 `.outline-head` 与 `.outline-list` 之间（静态行，`render()` 只清 `.outline-head-info`，不会清它）。`visibleRows` 先目录过滤，再用 `NS.dom.textMatches(query,[title,sessionId,cwd,folderName(cwd)])` 做多词 AND；计数 `N of M`；空结果给 `Clear search`（`data-clear-search`）；Esc 分层：菜单 → 搜索词 → 抽屉；query 每次打开重置、不持久化。`#cwdMenu` 同形（`#cwdSearch` 过滤 workspace/recent 两组，`Browse…` 始终可达，搜索不触发 `refresh()`）。**2026-12-02**：`textMatches` 加了两层模糊规则——① 「分隔符透明」：`-` `_` `.` 与空白在两边比较时都被去掉，搜索框里搜 `deskbox` 能命中 `desk-box`；② 「按序跳字」：分隔符去掉后 token 的字符可以带间隔按顺序出现，搜 `deehar` 能命中 `Deepseek-harness`（该层只对 ≥3 字符的 token 生效，避免一两个字母把所有行都搜出来）。两个抽屉共用同一份匹配，见 `dom.ts` 的 `compactText` / `isSubsequence` |
| **下拉高度上限（2026-11-05）** | `#history` / `#cwdMenu` 不再固定在 `50vh`：`NS.dom.fitDrawer(drawer)` 在 `show()` 时按 `viewport - drawer.top - 8px` 写 inline `max-height`，即“下拉顶部到 Chat 面板底部的剩余高度”；窗口 resize 时对打开中的抽屉重算。列表仍只滚动 `.outline-list`。 |

**已知边界（本轮不做）**：

- **本地缓存那条路只有本工作区的会话**（`workspaceState` 按工作区分桶，`list(agent, workspaceCwd())`），
  所以未连接时过滤往往只有"当前目录"一个候选（**chip 现在仍会显示**，只是菜单里只有它自己 +
  `All folders`）。跨目录要靠 agent 侧 `session/list`。
- **别处的 cwd 比较仍然是精确 `===`**（`SessionHistoryStore.list` 的按目录过滤、`recentDirectories` 的去重、
  文件 chip 的路径）：`D:\x\` 与 `D:\x` 在那几处仍是两个目录。本轮**只给历史过滤器**引入归一化，
  没有顺手改它们——那会改变会话列表与"最近使用目录"的既有行为，需要单独一轮。
  `directoryKey` 已经是那个现成的工具（纯函数、已测）。


