// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 客户端入口：vsCode bridge、消息分发、空态与加载遮罩。
//
// 消息纪律：所有会话作用域的消息都带 sessionId，客户端**只处理与当前聚焦会话匹配的消息**——
// 后台会话的流式更新不得污染前台视图。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**。
export const bootClient = `
(function (NS) {
  'use strict';

  var vscode = acquireVsCodeApi();

  // Defined first: every other module posts through this.
  NS.bridge = {
    post: function (message) { vscode.postMessage(message); }
  };

  // [CUSTOM- 复制走两条腿。宿主通道是权威（webview 的 navigator.clipboard 依赖文档焦点，
  // 所以它不能当唯一路径）；但 2026-10-19 用户实报"右键 Copy / Copy message 点了没反应"，
  // 而旧实现里宿主失败是**完全静默**的。同一段文本再本地 best-effort 写一次：点击的用户
  // 激活还在，宿主那条路万一失败也仍能落到剪贴板；两条写的是同一份内容，重复无害。
  // 日志与宿主侧 'copied N char(s)' / 'clipboard write failed' 合起来能一次定位断点。
  NS.bridge.copy = function (text) {
    var value = typeof text === 'string' ? text : '';
    if (!value) { return; }
    console.warn('[vac] copy: ' + value.length + ' char(s)');
    NS.bridge.post({ type: 'copy', text: value });
    try {
      var nav = typeof navigator !== 'undefined' ? navigator : null;
      if (nav && nav.clipboard && nav.clipboard.writeText) {
        var done = nav.clipboard.writeText(value);
        if (done && done.catch) { done.catch(function () { /* the host path is authoritative */ }); }
      }
    } catch (e) { /* same: the host path is still there */ }
  };

  // [CUSTOM- Forward the webview console + uncaught errors to the
  // extension's output channel. The webview console is invisible without Webview
  // DevTools, and every "why does the UI look wrong" investigation so far hit
  // exactly that wall. Capped so a per-entry warning cannot flood the channel.
  (function installLogBridge() {
    // [CUSTOM- 原来是"每次加载共 50 条"的**终身**上限。实测它被下面那条
    // 'renderMarkdown asked' 诊断在 200ms 内一次性烧光（真机日志里那 50 条全是它）⇒ 此后任何
    // 诊断（'form fields' 等）都进不了日志，排查时就会把「日志里没有」读成「没执行」（pitfalls #42）。
    // 改成**滚动窗口**：每个 WINDOW_MS 最多 MAX_PER_WINDOW 条，窗口一滑配额就回来 ——
    // 既挡住突发噪声，又不会把长命 webview（用户的窗口开了一整天）永久静音。
    var WINDOW_MS = 10000;
    var MAX_PER_WINDOW = 30;
    var windowStart = Date.now();
    var forwardedInWindow = 0;
    function forward(level, args) {
      var now = Date.now();
      if (now - windowStart >= WINDOW_MS) { windowStart = now; forwardedInWindow = 0; }
      if (forwardedInWindow >= MAX_PER_WINDOW) { return; }
      forwardedInWindow++;
      try {
        var text = Array.prototype.map.call(args, function (a) {
          if (typeof a === 'string') { return a; }
          try { return JSON.stringify(a); } catch (e) { return String(a); }
        }).join(' ');
        if (text.length > 400) { text = text.slice(0, 400) + '\\u2026'; }
        NS.bridge.post({ type: 'clientLog', level: level, message: text });
      } catch (e) { /* logging must never break the UI */ }
    }
    // [CUSTOM- 本 webview 拿到的文档是哪次构建渲染的 —— 宿主把它写进
    // '<body data-vac-build>'（见 utils/BuildInfo.ts 与 html/body.ts）。它必然是本窗口的第 1 条。
    var build = 'unknown';
    try {
      var bodyEl = document.body;
      if (bodyEl && bodyEl.getAttribute) { build = bodyEl.getAttribute('data-vac-build') || 'unknown'; }
    } catch (e) { /* 读不到就报 unknown：日志绝不该让 UI 挂掉 */ }
    forward('info', ['build ' + build]);
    var nativeWarn = console.warn;
    var nativeError = console.error;
    console.warn = function () { forward('warn', arguments); nativeWarn.apply(console, arguments); };
    console.error = function () { forward('error', arguments); nativeError.apply(console, arguments); };
    window.addEventListener('error', function (event) {
      forward('error', ['uncaught: ' + (event.message || '?') + ' @line ' + (event.lineno || 0)]);
    });
  })();

  var emptyState = null;
  var loadOverlay = null;
  var currentSessionId = null;

  // Defined after the bridge so it can stamp the focused session onto messages
  // that the extension treats as session-scoped (openFile / openTerminal).
  function postForSession(message) {
    if (currentSessionId && message.sessionId === undefined) {
      message.sessionId = currentSessionId;
    }
    NS.bridge.post(message);
  }
  NS.bridge.postForSession = postForSession;
  NS.bridge.currentSessionId = function () { return currentSessionId; };

  // [CUSTOM- 会话恢复（重载/关闭后重开面板）：上次开着的会话由宿主随 boot 带来，
  // 面板**空着**时在卡片上问一句。回答在这里落地 —— 因为"怎么建本地 tab"是客户端的事。
  var recoverSessions = [];
  var restorePref = 'ask';
  var restoreAnswered = false;

  /** 把"可恢复的会话 / 设置值 / 现在问不问"同步给卡片（问不问取决于面板是否空着）。 */
  function syncRestore() {
    var askable = !restoreAnswered && !currentSessionId && !focusedDraftId;
    // [CUSTOM- 2026-12-03] 恢复卡片还开着时先不显示分组图标：用户选 Restore 才把
    // 分组和会话页签一起带回来，选 New session 则分组一起丢弃（见 restoreChoice）。
    if (NS.tabs && NS.tabs.setGroupsSuspended) {
      NS.tabs.setGroupsSuspended(askable && recoverSessions.length > 0 && restorePref !== 'never');
    }
    if (!NS.stateCard || !NS.stateCard.setRestore) { return; }
    NS.stateCard.setRestore({
      sessions: recoverSessions,
      pref: restorePref,
      askable: askable,
    });
  }

  /**
   * 用户在卡片上回答了。
   * - 'remember'：把这次的选择记进设置（Restore ⇒ always、New session ⇒ never），下次不再问。
   * - restore：让宿主开始恢复（它把**上次聚焦的那条**加载起来），客户端把 N 条变成**本地 tab**
   * —— 其余的点开才加载（懒恢复）。
   * - fresh（卡片上叫 New session）：丢掉快照，开一个**本地草稿页**（不立刻建真实会话）；
   *   目录 / 额外目录 / 模式模型都可以先选，首条消息才创建会话。
   */
  function restoreChoice(kind, remember) {
    restoreAnswered = true;
    if (remember && NS.bridge && NS.bridge.post) {
      NS.bridge.post({ type: 'setRestorePref', value: kind === 'restore' ? 'always' : 'never' });
    }
    if (kind === 'fresh') {
      NS.bridge.post({ type: 'dismissSessions' });
      if (NS.tabs && NS.tabs.discardGroups) { NS.tabs.discardGroups(); }
      if (NS.draft && NS.draft.start) { NS.draft.start(); }
      if (NS.composer && NS.composer.focusInput) { NS.composer.focusInput(); }
      syncRestore();
      return;
    }
    NS.bridge.post({ type: 'startRestore' });
    if (NS.tabs && NS.tabs.setRestoring) { NS.tabs.setRestoring(recoverSessions.slice()); }
    // [CUSTOM- 2026-12-02 恢复期间面板必须说"正在恢复"：会话还没 load 完时
    // 空态卡片原本会滑到 "X is ready"，看起来像已经恢复好了。宿主 load 完（或失败）
    // 回 restoreFinished { snapshot: true }，见下面的消息分支。
    if (NS.stateCard && NS.stateCard.setRestoring) { NS.stateCard.setRestoring(true); }
    syncRestore();
  }

  function showEmpty(show) {
    // [CUSTOM- 状态卡接管消息区时，置顶副本必须让位：它是
    // .messages-column 的绝对定位子元素，transcriptView.reset() 清不掉它，而卡片
    // 没有背景 ⇒ 上一个会话的置顶卡会**透出来**。这里是它唯一的写者，别在别处再写。
    if (show && NS.stickyUser) { NS.stickyUser.reset(); }
    emptyState.style.display = show ? '' : 'none';
  }

  // [CUSTOM- Whether the panel's agent is up, as last told by the host
  // (boot / focus / sessionsChanged). It decides what the empty state SAYS: a sessionless
  // panel can still have a live agent process, and telling the user to connect one that
  // is already running is simply wrong.
  // [CUSTOM- The status card owns the wording now (client/stateCard.ts holds
  // the single copy of it); this function is only the channel that carries the flag over.
  function applyEmptyState(connected) {
    if (connected === undefined) { return; }
    if (NS.stateCard) { NS.stateCard.setConnected(connected === true); }
  }

  /** [CUSTOM- 空态卡上的 agent 名由宿主下发，客户端不再写死 "Claude Code"。 */
  function applyAgentLabel(label) {
    if (NS.stateCard && NS.stateCard.setAgent) { NS.stateCard.setAgent(label); }
  }

  /**
   * [CUSTOM- 默认 Agent（vac.defaultAgent）变化：页签栏图标、空态卡与草稿一起跟上。
   *
   * 草稿页可以从地址栏的 Agent 图标**单独**选一个 agent（draft.agentPinned）。那种选择
   * 只在用户自己改变默认 agent 时被清掉 —— 否则宿主任何一次 agents 广播都会把用户刚选的
   * agent 悄悄改回默认值。
   */
  var lastDefaultAgent = null;
  function applyAgentChoices(message) {
    var agents = message && message.agents ? message.agents : [];
    var defaultAgent = message && message.defaultAgent ? message.defaultAgent : null;
    if (NS.tabs && NS.tabs.setAgentChoices) {
      NS.tabs.setAgentChoices({ agents: agents, defaultAgent: defaultAgent });
    }
    applyAgentLabel(defaultAgent || undefined);
    var defaultChanged = lastDefaultAgent !== null && defaultAgent !== lastDefaultAgent;
    lastDefaultAgent = defaultAgent;
    // Unsent drafts are new sessions too: they follow the configured default.
    for (var i = 0; i < drafts.length; i++) {
      if (defaultChanged || !drafts[i].agentPinned) {
        drafts[i].agentName = defaultAgent;
        drafts[i].agentPinned = false;
      }
    }
    if (focusedDraftId && NS.tabs && NS.tabs.refreshFocusedDraft) { NS.tabs.refreshFocusedDraft(); }
    var focusedDraft = focusedDraftId ? draftById(focusedDraftId) : null;
    if (focusedDraft && !focusedDraft.agentPinned && NS.composer && NS.composer.setDraftAgent) {
      NS.composer.setDraftAgent(defaultAgent);
    }
  }

  /** [CUSTOM- 地址栏的 Agent 图标选了另一个 agent：只影响这一张草稿。 */
  function setDraftAgentChoice(draftId, agentName) {
    var draft = draftById(draftId);
    if (!draft || !agentName) { return; }
    draft.agentName = agentName;
    draft.agentPinned = true;
    if (focusedDraftId === draftId) {
      if (NS.tabs && NS.tabs.refreshFocusedDraft) { NS.tabs.refreshFocusedDraft(); }
      if (NS.composer && NS.composer.setDraftAgent) { NS.composer.setDraftAgent(agentName); }
    }
    renderDrafts();
  }

  function setLoading(loading) {
    loadOverlay.hidden = !loading;
    NS.composer.setLoading(loading);
  }

  function syncSideOrigin(summary) {
    var banner = NS.dom.qs('sideOrigin');
    if (!banner) { return; }
    var side = summary && summary.sideChat;
    banner.hidden = !side;
    if (!side) { return; }
    var parentTitle = typeof side.parentTitle === 'string' ? side.parentTitle.trim() : '';
    var title = side.parentSessionId + (parentTitle ? ' · ' + parentTitle : '');
    var source = NS.dom.qs('sideOriginSource');
    var time = NS.dom.qs('sideOriginTime');
    var when = new Date(side.forkedAt);
    var inheritedAt = isNaN(when.getTime()) ? String(side.forkedAt || '') : when.toLocaleString();
    if (source) { source.textContent = 'From ' + title; }
    if (time) { time.textContent = inheritedAt; }
    banner.title = 'Context inherited from ' + title + ' at ' + inheritedAt;
  }

  function noticeNode(level, text) {
    return { id: 'notice-' + Date.now() + '-' + Math.floor(Math.random() * 100000), kind: 'notice', level: level, at: Date.now(), text: text };
  }

  function applyFocus(summary, snapshot, meta) {
    // [CUSTOM- Remember the OUTGOING session's position before its
    // DOM is replaced - the same session may come back later (tab switch).
    // A duplicate focus for the SAME session while its restore is still settling
    // must not overwrite the saved position with the clamped height from before
    // markdown arrived.
    var nextSessionId = summary ? summary.sessionId : null;
    var sameSettling = currentSessionId === nextSessionId
      && !!(NS.scroll.isSettling && NS.scroll.isSettling());
    if (!sameSettling) { NS.scroll.remember(currentSessionId); }
    currentSessionId = nextSessionId;
    syncSideOrigin(summary);
    // [CUSTOM- Times 按会话记：换会话就要换成**那个会话**的值（没有记录就是默认值，
    // 草稿页与空态走的也是这一条）。状态机在 client/times.ts，这里只做"焦点变了"这一声通知。
    if (NS.times) { NS.times.setFocus(currentSessionId); }
    // [CUSTOM- Tail 也按会话记（同一咽喉点）。
    if (NS.tail) { NS.tail.setFocus(currentSessionId); }
    // [CUSTOM- 自动展开也是按会话记的（同 Times 的形态），同一个咽喉点。
    if (NS.autoExpand) { NS.autoExpand.setFocus(currentSessionId); }
    // [CUSTOM- 置顶条按会话记着自己的收缩状态 —— 在重置它之前把会话同步过去
    // （这是焦点变化唯一的咽喉点，与 elicitationView.setSession 同一形态）。
    if (NS.stickyUser && NS.stickyUser.setSession) { NS.stickyUser.setSession(currentSessionId); }
    // [CUSTOM- 面板空不空会变（切会话/回空态）⇒ 恢复提问的可见性跟着重算。
    syncRestore();
    // [CUSTOM- 右侧大纲栏的开/关也是**按会话**记的（用户要求），同一个咽喉点同步。
    if (NS.outline && NS.outline.setSession) { NS.outline.setSession(currentSessionId); }
    // [CUSTOM- Agent map（2026-11-09）：换会话就丢掉上一份快照并重新问宿主。
    if (NS.agentMap) { NS.agentMap.setFocus(currentSessionId); }
    NS.tabs.setFocus(summary);
    NS.composer.setFocus(summary, meta);
    // [CUSTOM- 这里原有一行 NS.tabs.renderUsage(meta)（顶部那条进度条）。
    // 顶部进度条已删除，上下文用量只由底部的圆环呈现（composer.setFocus 里画）。
    // Attachments ride along on meta so they survive a session switch.
    NS.composer.setAttachments((meta && meta.attachments) || []);

    if (!summary) {
      resetTranscript();
      // [CUSTOM- The outline goes with the transcript — including the
      // PINNED one. This early return used to skip both calls, so a pinned sidebar
      // kept showing "No messages yet" in a panel that has no session at all, and the
      // empty state was pushed out of the middle. invalidate() is what re-runs the
      // "is there anything to navigate" check that now governs every outline form.
      NS.outline.close();
      NS.outline.invalidate();
      // [CUSTOM- …and the pinned "last question", for the same reason:
      // it is a copy of a node that no longer exists.
      if (NS.stickyUser) { NS.stickyUser.reset(); }
      showEmpty(true);
      setLoading(false);
      return;
    }

    showEmpty(false);
    setLoading(!!summary.loading);
    if (snapshot) {
      // [CUSTOM- 详情副本引用的是上一份 DOM 里的节点：重建前先清掉，
      // 重建后由文件末尾的 setFocus 从「按会话记的 entryId」恢复。
      if (NS.detailPane && NS.detailPane.onTranscriptReset) { NS.detailPane.onTranscriptReset(); }
      // [CUSTOM- 切会话的"短暂延时"就是这一行：整份记录在**同步**重建（DOM + sanitize +
      // 折叠量测）。打一行耗时，真机上就能判断是记录多还是 markdown/工具卡重。正常切换
      // 一次一条，不会刷屏；排查完也留着（与 scroll# / markdownRendered 同类的诊断）。
      var hydrateAt = Date.now();
      NS.transcriptView.hydrate(snapshot);
      var hydrateMs = Date.now() - hydrateAt;
      console.warn('[vac] focus: hydrate ' + ((snapshot.entries || []).length)
        + ' entries in ' + hydrateMs + 'ms');
    } else {
      resetTranscript();
    }
    // Restore *after* hydrate: the decision needs the rebuilt DOM in place, and
    // a session with no memory falls back to "stick to the bottom".
    NS.scroll.restore(currentSessionId);
    // [CUSTOM- A session switch rebuilds the transcript, so the
    // outline is closed and its cached offsets dropped (they belong to the
    // previous session's DOM).
    NS.outline.close();
    NS.outline.invalidate();
    // [CUSTOM- The rail is rebuilt for the same reason.
    NS.rail.invalidate();
    // [CUSTOM- The pinned user message is a CLONE of a node that was just
    // replaced; reset, then re-decide once the restored scroll position is in place
    // (restore writes scrollTop, which fires a scroll event — this makes sure the very
    // first frame after a switch is right even if it does not).
    if (NS.stickyUser) {
      NS.stickyUser.reset();
      // [CUSTOM- 走 schedule() 而不是 dom.schedule(sync)：卡堆的重排现在也会被
      // 流式 chunk 触发，两条来源必须共用一个去重守卫（syncQueued）。
      NS.stickyUser.schedule();
    }
    // [CUSTOM- The history list belongs to the previous agent.
    NS.sessionMenu.reset();
    // [CUSTOM- 图片放大浮层里是**上一个会话**的图：切走就收起来
    // （154 的规矩：浮层属于它打开时那个会话）。
    if (NS.lightbox && NS.lightbox.close) { NS.lightbox.close(); }
    // [CUSTOM- 确认浮层属于它打开时的会话/行：切走就收起（同 lightbox 的规矩）。
    if (NS.popover && NS.popover.close) { NS.popover.close(); }
    // [CUSTOM- The directory drawer belonged to the previous
    // session/draft too.
    NS.directoryMenu.reset();
    // [CUSTOM- 详情栏按会话记：这里必须在 hydrate/reset 之后，
    // 才能判断"记着的那条 entry 还在不在"（不在就回空态）。
    if (NS.detailPane && NS.detailPane.setFocus) { NS.detailPane.setFocus(currentSessionId); }
    requestMarkdown();
  }

  /**
   * Keep the composer in step with the focused session's turn state. Without
   * this the Send button never flips to Stop (there is no other channel that
   * updates 'running'), so a mid-turn click re-sends and clears the draft.
   */
  function syncFocusedState(sessions) {
    if (!currentSessionId) { return; }
    for (var i = 0; i < sessions.length; i++) {
      if (sessions[i].sessionId === currentSessionId) {
        syncSideOrigin(sessions[i]);
        NS.composer.setRunning(!!sessions[i].running);
        NS.composer.setLoading(!!sessions[i].loading);
        setLoading(!!sessions[i].loading);
        return;
      }
    }
  }

  /**
   * Ask the extension to render every assistant entry that does not have HTML
   * yet. Round-tripping keeps 'marked' out of the webview bundle (the CSP only
   * allows the nonce'd inline script).
   */
  // [CUSTOM- 下面那条诊断的调用计数（见文件内 147 与 pitfalls #42）：
  // 它每次渲染都打一行，实测 200ms 内能打 50 行，把日志桥的转发配额吃光，
  // 于是后来的诊断（'form fields'）永远进不了日志。改成**只报前几次 + 每 25 次报一次**，
  // 保留"这条链路确实在跑"的信息量，同时不再淹掉别人。
  var markdownAsks = 0;
  // [CUSTOM- entryId -> last time an appendText mismatch asked for the whole entry.
  var resyncAsked = {};
  function requestMarkdown() {
    // [CUSTOM- 这里原来有一条 if (!currentSessionId) { return; }：聚焦会话为空
    // 时整批请求都发不出去。而 transcriptView 的 item **自带 sessionId**（请求方就是它），
    // 不需要借 boot 的聚焦状态 —— 那道守卫只会让"正文刚落地、聚焦还没同步好"的那一帧白白丢掉
    // 一次请求（pending 不清空，但下一次触发可能永远不会来，见 128）。
    var pending = NS.transcriptView.pendingMarkdown();
    // [CUSTOM- Tool text blocks queue on the same round-trip.
    if (NS.toolCallView && NS.toolCallView.pendingMarkdownItems) {
      // [CUSTOM- The tool items have no session of their own — stamp the
      // focused one on them here, or the host drops them (see pendingMarkdownItems).
      // 只有这些 item 依赖聚焦会话，所以守卫挪到了这里。
      if (currentSessionId) {
        pending = pending.concat(NS.toolCallView.pendingMarkdownItems(currentSessionId));
      }
    }
    if (pending.length === 0) { return; }
    NS.bridge.post({ type: 'renderMarkdown', items: pending });
    // [CUSTOM- 临时诊断（定位"最后一条不渲染"后可以删）：请求这一侧到底发没发、
    // 带的是哪条记录。与下面 markdownRendered / patch dropped 两条日志合起来能一次定位断点。
    // [CUSTOM- 加限流（见上面 markdownAsks）：前 3 次照报，之后每 25 次报一次。
    markdownAsks++;
    if (markdownAsks <= 3 || markdownAsks % 25 === 0) {
      console.warn('[vac] renderMarkdown asked: ' + pending.length + ' item(s) (call #' + markdownAsks + ') ['
        + pending.map(function (it) { return it.entryId; }).join(',') + ']');
    }
  }

  // Exposed so transcriptView can ask for rendering when a stream finalizes.
  NS.boot = {
    requestMarkdown: requestMarkdown,
    persistUi: persistUi,
    recallUi: recallUi,
    // [CUSTOM- 会话恢复：卡片上的两个按钮回答到这里（stateCard 只管画）。
    restoreChoice: restoreChoice
  };

  // --- Draft page () -------------------------------------
  //
  // A draft is a LOCAL new-session tab: no sessionId, no host-side session. Two
  // reasons it exists instead of creating the session on '+':
  // · a session's working directory is fixed at creation (the protocol has no
  // "change cwd"), so choosing it must happen BEFORE the session exists;
  // · 'session/close' does not remove a session from the agent's history, so
  // "create, then recreate on change" would leave an empty session behind
  // for every directory the user tried.
  //
  // Because it is local, it must survive every server-driven repaint:
  // 'sessionsChanged' and 'boot' carry the server's session list, which by
  // definition does not contain drafts. Losing them looks like "I clicked + and
  // the tab flashed away".
  var drafts = [];
  var focusedDraftId = null;
  var draftSeq = 0;
  // [CUSTOM- webview 文档重载后 draftSeq 会从 0 重来，旧 id（draft-1）与持久化的草稿
  // 文本撞车 ⇒ 已发出的首条消息在重载后又变回输入框里的文字。给每一轮文档一个种子。
  var draftSeed = Date.now().toString(36) + '-' + Math.floor(Math.random() * 100000).toString(36);

  function draftById(draftId) {
    for (var i = 0; i < drafts.length; i++) {
      if (drafts[i].draftId === draftId) { return drafts[i]; }
    }
    return null;
  }

  function renderDrafts() {
    NS.tabs.setDrafts(drafts, focusedDraftId);
  }

  /** Open a new draft and focus it. 'initialCwd' / 'initialAgent' pre-fill it. */
  function startDraft(initialCwd, initialAgent) {
    var draft = {
      draftId: 'draft-' + draftSeed + '-' + (++draftSeq),
      // New sessions use the configured default agent, not whichever session is focused.
      // [CUSTOM- 2026-12-02] …unless the caller names one explicitly ('New Session in
      // This Folder' inherits the source session's agent). That choice is PINNED so the
      // next default-agent broadcast (applyAgentChoices) does not silently reset it.
      agentName: initialAgent
        || (NS.tabs && NS.tabs.defaultAgentName ? NS.tabs.defaultAgentName() : null),
      agentPinned: !!initialAgent,
      cwd: initialCwd || null,
      additionalDirectories: [],
      // [CUSTOM- 2026-11-13] 'vac.autoAddWorkspaceFolders' seeds the other roots
      // once per draft (the user can remove them afterwards; we must not re-add).
      autoDirsSeeded: false,
    };
    drafts.push(draft);
    focusDraft(draft.draftId);
    return draft;
  }

  function focusDraft(draftId) {
    var draft = draftById(draftId);
    if (!draft) { return; }
    NS.scroll.remember(currentSessionId);
    currentSessionId = null;
    if (NS.tail) { NS.tail.setFocus(null); }
    focusedDraftId = draftId;
    NS.tabs.setDraftFocus(draft);
    NS.composer.setDraft(draft);
    resetTranscript();
    // [CUSTOM- 卡片留在中央，不再让位给一片空白：草稿页的「页面」就是它
    // （未连接时是提示、已连接时是引导）。这正是用户报的「连接成功后中间一片空白」。
    showEmpty(true);
    setLoading(false);
    NS.outline.close();
    NS.outline.invalidate();
    NS.rail.invalidate();
    NS.sessionMenu.reset();
    // Ask the host for candidates; the reply also fills in the default directory.
    NS.directoryMenu.refresh(draft);
    renderDrafts();
  }

  function setDraftCwd(draftId, cwd) {
    var draft = draftById(draftId);
    if (!draft) { return; }
    draft.cwd = cwd || null;
    // [CUSTOM- 2026-11-13] A directory cannot be both cwd and an additional root;
    // prune it when the user switches the draft's working directory.
    var dirs = draft.additionalDirectories || [];
    var kept = [];
    for (var i = 0; i < dirs.length; i++) {
      if (draft.cwd === null || dirs[i] !== draft.cwd) { kept.push(dirs[i]); }
    }
    if (kept.length !== dirs.length) {
      draft.additionalDirectories = kept;
      if (focusedDraftId === draftId) { NS.composer.setAdditionalDirectories(kept); }
    }
    if (focusedDraftId === draftId) {
      NS.tabs.setDraftFocus(draft);
      NS.composer.updateDraftCwd(draftId, draft.cwd);
    }
    renderDrafts();
  }

  // [CUSTOM- 草稿页显式勾选的额外根目录（additionalDirectories）。与 cwd 同一条路：
  // 真相在 draft 对象上，setter 改完再通知 composer 重渲染 chips。
  function setDraftAdditionalDirectories(draftId, dirs) {
    var draft = draftById(draftId);
    if (!draft) { return; }
    draft.additionalDirectories = dirs || [];
    if (focusedDraftId === draftId) {
      NS.composer.setAdditionalDirectories(draft.additionalDirectories);
    }
    renderDrafts();
  }

  function dropDraft(draftId) {
    var draft = draftById(draftId);
    if (!draft) { return; }
    var index = drafts.indexOf(draft);
    drafts.splice(index, 1);
    if (focusedDraftId !== draftId) { renderDrafts(); return; }

    focusedDraftId = null;
    var neighbour = drafts[index] || drafts[index - 1] || null;
    if (neighbour) {
      focusDraft(neighbour.draftId);
      // [CUSTOM- Only after the composer has moved off it: the discard
      // may not leave the dropped draft's text behind (its id is never reused).
      NS.composer.forgetDraft(draftId);
      return;
    }
    // Nothing local left: fall back to a live session, else to the empty state.
    if (NS.tabs.focusFirstSession && NS.tabs.focusFirstSession()) {
      NS.composer.forgetDraft(draftId);
      renderDrafts();
      return;
    }
    currentSessionId = null;
    NS.tabs.setFocus(null);
    NS.composer.setFocus(null, null);
    NS.composer.forgetDraft(draftId);
    resetTranscript();
    showEmpty(true);
    renderDrafts();
  }

  /** The first message was accepted: retire the tab (the session now exists). */
  function resolveDraft(draftId, sessionId) {
    var draft = draftById(draftId);
    if (draft) {
      // [CUSTOM- 2026-11-16] 草稿可能被用户拖到中间；新会话必须继承那个位置，
      // 否则第一次出现在 tabOrder 里时会被当"未知会话"追加到末尾（用户报的"又跳到最后"）。
      // 必须在 drafts.splice **之前**算视觉位置。
      if (sessionId && NS.tabs && NS.tabs.adoptDraftPosition) {
        NS.tabs.adoptDraftPosition(draftId, sessionId);
      }
      drafts.splice(drafts.indexOf(draft), 1);
    }
    if (focusedDraftId === draftId) { focusedDraftId = null; }
    // 'focus' normally arrived first (the host focuses the new session), which
    // already moved the composer to it — this is the safety net.
    NS.composer.resolveDraft();
    // [CUSTOM- 草稿文本按 draftId 存在 webview 本地状态里；resolveDraft 只清 textarea，
    // 不删那一份 ⇒ 重载（或 id 被复用）后已发出的首条消息会作为草稿文字回来。
    // 必须在这里 forget：焦点先走时 composer 已经不知道刚才是哪个 draftId 了。
    NS.composer.forgetDraft(draftId);
    // [CUSTOM- 建会话这条路走完了。成功时卡片马上就会藏起来（真会话接管），
    // 但相位本身必须复位 —— 否则下一个草稿页会带着上一轮的"建会话中"进来。
    if (NS.stateCard) { NS.stateCard.endCreating(); }
    renderDrafts();
  }

  /** Creating the session failed: keep the draft AND the typed text. */
  function failDraft(draftId, message) {
    NS.composer.failDraft(draftId);
    // [CUSTOM- The draft page's "page" is the status card. Appending a notice
    // to an empty transcript would be hidden behind the card (and showEmpty(false) hid the
    // card outright), so the failure goes where the user is actually looking.
    // [CUSTOM- 先收"建会话中"相位，再写错误 —— 反了的话卡片停在建会话相位上、
    // 报错被压在下面（顺序就是承重的，同 §5.28 里 focusSession 与 connection 那条）。
    if (NS.stateCard) { NS.stateCard.endCreating(); }
    if (NS.stateCard) { NS.stateCard.setError(message); }
    showEmpty(true);
    console.warn('[vac] draft failed:', draftId, message);
  }

  NS.draft = {
    start: startDraft,
    focus: focusDraft,
    // [CUSTOM- 卡片上的两个按钮回答到这里（stateCard 只管画）。
    // ⚠️ 它是 **NS.boot** 的成员（卡片调 NS.boot.restoreChoice）—— 别放进 NS.draft：
    // 本行的原位置在 NS.draft 里（drop: dropDraft 那一节），挪错过一次，症状是"点了没反应"。
    drop: dropDraft,
    setCwd: setDraftCwd,
    // [CUSTOM- 草稿页显式勾选的额外根目录（additionalDirectories）。
    setAdditionalDirectories: setDraftAdditionalDirectories,
    // [CUSTOM- Read-only accessor for the directory drawer: it
    // keeps only the draft id and reads the cwd from here, so there is exactly
    // one copy of "which directory will this draft use" (pitfalls #19).
    get: draftById,
    // [CUSTOM- Which draft is on screen, or null. The history picker
    // needs it: opening a session while on a draft page must retire THAT draft,
    // not the session the host still has focused.
    focusedId: function () { return focusedDraftId; },
    // Retire a draft that was consumed by something other than its own first
    // message (here: a history pick). Same shape as resolveDraft — no fallback to
    // another tab, because the caller is about to focus a real session.
    resolve: resolveDraft,
    // [CUSTOM- 草稿页的 Agent 切换（地址栏图标 → 菜单），只改这一张草稿。
    setAgent: setDraftAgentChoice
  };

  /**
   * Webview-local UI preferences. Survives a reload of this webview; the
   * extension host does not need to know about them.
   */
  function recallUi() {
    try { return vscode.getState() || {}; } catch (e) { return {}; }
  }

  function persistUi(patch) {
    var next = recallUi();
    for (var key in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, key)) { next[key] = patch[key]; }
    }
    try { vscode.setState(next); } catch (e) { /* state is best-effort */ }
  }

  /**
   * Sub-agent grouping is a visual preference: children stay in the transcript
   * in arrival order, and the toggle only flips a class. Links are inferred, so
   * being able to switch the grouping off is part of being honest about it.
   */
  function applyGrouping(flat) {
    var messages = NS.dom.qs('messages');
    var toggle = NS.dom.qs('nestToggle');
    if (messages) {
      if (flat) { messages.classList.add('flat-tools'); } else { messages.classList.remove('flat-tools'); }
    }
    if (toggle) { toggle.className = flat ? 'nest-toggle off' : 'nest-toggle on'; }
  }

  /**
   * [CUSTOM- Markdown 渲染预设（2026-10-27，2026-10-28 重做）：只给 body 打一个 data 属性，
   * styles.ts 里按它套用排版与配色覆盖。默认 'editor' = 完全沿用现有主题变量。
   */
  function applyMarkdownStyle(style) {
    var value = style === 'github' || style === 'obsidian' || style === 'typora'
      || style === 'atom' || style === 'minimal' || style === 'things' ? style : 'editor';
    if (document.body) { document.body.setAttribute('data-md-style', value); }
  }

  // [CUSTOM- 「Times」的整块状态机搬去了 client/times.ts（按会话记 + 默认值 +
  // 落盘 + 迁移）—— 它有自己的状态与控件，值得单独测（boot 的 init() 桩不出来）。
  // boot 只负责三声通知：init 时 init()、焦点变了 setFocus()、会话列表变了 noteSessions()。

  function onMessage(event) {
    var message = event.data;
    if (!message || !message.type) { return; }
    // [CUSTOM- 带记录的消息（append / revise / toolUpdate）都自带 sessionId ——
    // 用它把客户端的会话身份**校正**回来。原因见 transcriptView.setSessionId：reset() 会清空它，
    // 而只有快照（hydrate）会设回来，于是"重开面板 / 切会话之后新到的记录"整段时间里它是 null，
    // markdown 请求带着 null 发出去、被宿主静默丢弃（Output: dropped markdown item … unknown
    // session null），界面上就是"最后一条停在原文"。
    //
    // [CUSTOM- 只认**当前聚焦会话**的消息：队列里可能还压着别的会话的 append/revise
    // （刚被切走的那个），拿它盖章会让本会话的 markdown 请求带上别人的 sessionId ——
    // 宿主会把 html 落到那个会话的 store 里（条目找不到 ⇒ 静默不落盘），
    // 于是下次 hydrate 又得重问一遍（真机日志里 cdcb9416 的同两条被反复重问就是这么来的）。
    if (message.sessionId && message.sessionId === currentSessionId
      && (message.entries || message.entryId)
      && NS.transcriptView.setSessionId) {
      NS.transcriptView.setSessionId(message.sessionId);
    }

    // [CUSTOM- 快捷键懒恢复的完结结果（宿主只对带 trackRestore 的请求回这条）。
    // 放在 switch 之前：失败的会话可能从未注册，不能依赖任何会话作用域守卫。
    // 失败立刻解锁；成功只解 pending，还焦点留给紧随其后的 'focus'。
    if (message.type === 'restoreFinished') {
      var restored = message;
      if (restored.sessionId && NS.tabs && NS.tabs.finishRestore) {
        NS.tabs.finishRestore(restored.sessionId, restored.ok !== false);
      }
      // [CUSTOM- 2026-12-02 "Restore N sessions" 的快照恢复结局（宿主标 snapshot:true）：
      // 无论成败都把状态卡从"正在恢复"放下来，转回 ready / 具体错误。
      if (restored.snapshot && NS.stateCard && NS.stateCard.setRestoring) {
        NS.stateCard.setRestoring(false);
      }
      return;
    }

    switch (message.type) {
      case 'boot':
        // [CUSTOM- 上次开着的会话 + 恢复策略（都在 boot 上，定向发）。
        recoverSessions = message.recoverable || [];
        restorePref = message.restorePref || 'ask';
        NS.tabs.setSessions(message.sessions || []);
        if (NS.times) { NS.times.noteSessions(message.sessions || []); }
        if (NS.outline && NS.outline.noteSessions) { NS.outline.noteSessions(message.sessions || []); }
        if (NS.tail) { NS.tail.noteSessions(message.sessions || []); }
        if (NS.autoExpand) { NS.autoExpand.noteSessions(message.sessions || []); }
        // [CUSTOM- 没有聚焦会话时地址栏显示什么（宿主解析的默认目录）。
        if (NS.tabs && NS.tabs.setDefaultCwd) { NS.tabs.setDefaultCwd(message.defaultCwd); }
        applyEmptyState(message.agentConnected);
        applyAgentLabel(message.agentLabel);
        if (message.agents) { applyAgentChoices(message); }
        // [CUSTOM- Arm the auto-connect timer here: this is the only place
        // that knows all three inputs at once (agentConnected + focused + the setting).
        // noteBoot is idempotent — boot is delivered twice per document.
        if (NS.stateCard) {
          NS.stateCard.noteBoot({
            agentConnected: message.agentConnected === true,
            agentLabel: message.agentLabel,
            autoConnect: message.autoConnect,
            focused: !!message.focused
          });
        }
        applyFocus(message.focused, message.snapshot, message.meta);
        syncFocusedState(message.sessions || []);
        // [CUSTOM- 表单抽屉跟着记录走：快照重建后重新对账（切会话、重挂载、
        // 双 surface 都靠这一步，不需要宿主知道有抽屉这回事）。
        // [CUSTOM- 权限抽屉同一条路由（syncDrawers = 两个抽屉的唯一入口）。
        syncDrawers();
        break;

      // [CUSTOM- Outline pin/width prefs come back with boot.
      case 'uiPrefs':
        if (NS.i18n) { NS.i18n.setLanguage(message.language); }
        NS.outline.applyPrefs(message);
        // [CUSTOM- 同一条记录里还有 tab 的手工顺序（宿主在 setUiPref 之后
        // 也会广播一次，所以**另一个面**改了顺序这边立刻跟上）。
        if (NS.tabs && NS.tabs.applyPrefs) { NS.tabs.applyPrefs(message); }
        // [CUSTOM- 同一条记录里还有 Times 的两份状态（按会话 + 默认值）。
        if (NS.times) { NS.times.applyPrefs(message); }
        // [CUSTOM- 同一条记录里还有 Tail 的两份状态。
        if (NS.tail) { NS.tail.applyPrefs(message); }
        // [CUSTOM- 以及新输出自动展开的两份状态 + 全局卡片类型（设置面板改的就是它）。
        if (NS.autoExpand) { NS.autoExpand.applyPrefs(message); }
        // [CUSTOM- 子代理分组、发送快捷键、输入卡尺寸（2026-10-21 第二批设置）。
        if (typeof message.flatTools === 'boolean') { applyGrouping(message.flatTools); }
        if (NS.composer && NS.composer.applyUiPrefs) { NS.composer.applyUiPrefs(message); }
        if (NS.shortcuts) { NS.shortcuts.applyPrefs(message); }
        // [CUSTOM- 历史抽屉的显示上限：设置面板改动后同步刷新已打开的列表。
        if (NS.sessionMenu && NS.sessionMenu.applyPrefs) { NS.sessionMenu.applyPrefs(message); }
        // [CUSTOM- 记录区搜索的 "All cards" 勾选（跨面板持久化，新会话沿用）。
        if (NS.find && NS.find.applyPrefs) { NS.find.applyPrefs(message); }
        applyMarkdownStyle(message.markdownStyle);
        break;

      // [CUSTOM- 设置面板的数据（回复 getSettings，以及每次 setSetting 之后的重发）。
      case 'settings':
        if (NS.i18n) { NS.i18n.setLanguage(message.language); }
        if (NS.settingsPanel) { NS.settingsPanel.setItems(message.items || [], message.language); }
        break;

      // [CUSTOM- 自定义模型变了：输入卡菜单的别名/描述要立刻换，不能等下一次 meta。
      case 'customModels':
        if (NS.composer && NS.composer.setCustomModels) {
          NS.composer.setCustomModels(message.customModels || []);
        }
        break;

      // [CUSTOM- The auto-connect setting's live value: changed on the other
      // surface, or in the Settings UI. The boot-time value rides along with 'boot'.
      // [CUSTOM- 恢复策略改了（设置里改的，或另一个面上的卡片勾的）。
      case 'restorePref':
        restorePref = message.value || 'ask';
        if (NS.stateCard && NS.stateCard.setRestorePref) { NS.stateCard.setRestorePref(restorePref); }
        syncRestore();
        break;

      // [CUSTOM- 另一个面点了 New session（或清掉了恢复快照）：本面的恢复卡片也必须退场，
      // 否则它会留下一个点不动的死卡片。正在恢复的本地 tab 不清 —— 那些仍然可以点开。
      case 'sessionsDismissed':
        // [CUSTOM- 2026-12-03 另一个面选了 New session：页签分组与快照一起丢弃。
        if (recoverSessions.length > 0 && NS.tabs && NS.tabs.discardGroups) {
          NS.tabs.discardGroups();
        }
        recoverSessions = [];
        restoreAnswered = true;
        syncRestore();
        break;

      case 'autoConnectPref':
        if (NS.stateCard) { NS.stateCard.setAutoConnect(message.value === true); }
        break;

      case 'agents':
        applyAgentChoices(message);
        break;

      case 'sessionsChanged':
        NS.tabs.setSessions(message.sessions || []);
        if (NS.times) { NS.times.noteSessions(message.sessions || []); }
        if (NS.outline && NS.outline.noteSessions) { NS.outline.noteSessions(message.sessions || []); }
        if (NS.tail) { NS.tail.noteSessions(message.sessions || []); }
        if (NS.autoExpand) { NS.autoExpand.noteSessions(message.sessions || []); }
        applyEmptyState(message.agentConnected);
        applyAgentLabel(message.agentLabel);
        syncFocusedState(message.sessions || []);
        break;

      case 'focus':
        applyEmptyState(message.agentConnected);
        applyFocus(message.summary, message.snapshot, message.meta);
        // [CUSTOM- 另一个会话的表单不该跟着你走，也不该被丢掉：重新对账。
        syncDrawers();
        break;

      // [CUSTOM- Rewind 完成：宿主已把会话截断到这条提问之前，把原文交回输入框。
      // 只认当前会话 —— 焦点已经被新（fork 出来的）会话接走时才会命中。
      case 'rewindReady':
        if (message.sessionId === currentSessionId && NS.composer && NS.composer.setInputText) {
          NS.composer.setInputText(message.text);
        }
        break;

      case 'sideQuote':
        if (message.sessionId === currentSessionId
          && NS.composer && NS.composer.appendQuote) {
          NS.composer.appendQuote(message.text);
        }
        break;

      // [CUSTOM- 2026-10-29：宿主请求"停止确认"（侧边栏标题栏 Stop / 命令面板）。
      // 只认当前会话；真正的取消仍由 #stopConfirm 的 Stop 按钮发 cancelTurn。
      case 'stopAsk':
        if (message.sessionId === currentSessionId && NS.composer && NS.composer.showStopAsk) {
          NS.composer.showStopAsk(true);
        }
        break;

      case 'sessionClosed':
        if (message.sessionId === currentSessionId) {
          currentSessionId = null;
          if (NS.tail) { NS.tail.setFocus(null); }
          // [CUSTOM- Agent map 属于这个会话：一起清掉徽标与面板。
          if (NS.agentMap) { NS.agentMap.setFocus(null); }
          resetTranscript();
          showEmpty(true);
          NS.outline.invalidate();
          NS.rail.invalidate();
        }
        // [CUSTOM- Drop the remembered position of a session that
        // no longer exists (ids are never reused, so this is pure hygiene).
        NS.scroll.forget(message.sessionId);
        // [CUSTOM- Same for its draft.
        NS.composer.forgetDraft(message.sessionId);
        // [CUSTOM- 关掉的是聚焦会话时记录已清空 ⇒ 抽屉必须跟着消失。
        syncDrawers();
        break;

      case 'append': {
        if (message.sessionId !== currentSessionId) { break; }
        var entries = message.entries || [];
        var appendedForm = false;
        var appendedPermission = false;
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].kind === 'elicitation') { appendedForm = true; }
          if (entries[i].kind === 'permission') { appendedPermission = true; }
          NS.transcriptView.append(entries[i], entries[i].toolView);
          // [CUSTOM- The host may re-send a mutated tool entry through 'append'
          // (instead of 'toolUpdate'); keep an open Details copy in step as well.
          if (entries[i].kind === 'tool' && NS.detailPane && NS.detailPane.onEntryUpdated) {
            NS.detailPane.onEntryUpdated(entries[i].id);
          }
        }
        if (entries.length > 0) { showEmpty(false); }
        // [CUSTOM- Only the transcript-mutating cases invalidate the
        // outline: doing it for meta/attachments would re-render the drawer on
        // every token-derived message while it is open.
        NS.outline.invalidate();
        // [CUSTOM- The rail self-checks its marker signature, so a
        // chunk on an existing entry costs one cheap comparison and no layout read.
        NS.rail.invalidate();
        // [CUSTOM- 转录变了 ⇒ 置顶卡堆要重排：下游内容一变高，被顶出的那张卡的
        // 上夹（下一条用户消息的自然位置）就跟着变；追加的又正是新的用户消息本身。
        // 走 schedule（一帧一次 + syncQueued 去重）—— 流式的每条 chunk 都会到这里。
        NS.stickyUser.schedule();
        // [CUSTOM- 只在真的带了表单/权限时对账：流式的每一条 chunk 都走这里。
        if (appendedForm || appendedPermission) { syncDrawers(); }
        break;
      }

      // [CUSTOM- Streamed text delta: same downstream effects as the whole-entry
      // append it replaces. A delta that does not line up asks for the whole entry
      // (throttled per entry, so a persistent mismatch cannot spin).
      case 'appendText':
        if (message.sessionId === currentSessionId) {
          if (!NS.transcriptView.appendText(message.entryId, message.offset, message.text)) {
            var lastAsk = resyncAsked[message.entryId] || 0;
            if (Date.now() - lastAsk > 1000) {
              resyncAsked[message.entryId] = Date.now();
              NS.bridge.post({ type: 'resyncEntry', sessionId: message.sessionId, entryId: message.entryId });
            }
            break;
          }
          showEmpty(false);
          NS.outline.invalidate();
          NS.rail.invalidate();
          NS.stickyUser.schedule();
        }
        break;

      case 'revise':
        if (message.sessionId === currentSessionId) {
          NS.transcriptView.patch(message.entryId, message.patch);
          NS.outline.invalidate();
          NS.rail.invalidate();
          // [CUSTOM- 同 append：那条记录的高度可能变了（折叠结构/内容）。
          NS.stickyUser.schedule();
          // [CUSTOM- 表单结算（accepted/declined/cancelled）或转到弹框
          // （deferred）都走这条 revise —— 抽屉据此收起。
          // [CUSTOM- 权限结算（selected/cancelled）或 deferred 同理。
          if (message.patch && (message.patch.elicitation || message.patch.permission)) { syncDrawers(); }
        }
        break;

      case 'toolUpdate':
        if (message.sessionId === currentSessionId) {
          NS.transcriptView.updateTool(message.entryId, message.tool);
          // [CUSTOM- 详情副本用同一个视图模型再渲染/更新一次（不搬 DOM）。
          if (NS.detailPane && NS.detailPane.onEntryUpdated) { NS.detailPane.onEntryUpdated(message.entryId); }
          // [CUSTOM- A tool's status is what colours its rail dot.
          NS.rail.invalidate();
          if (NS.outline && NS.outline.noteToolUpdate) { NS.outline.noteToolUpdate(); }
          // [CUSTOM- 工具卡的收展会改变它下面那些用户消息的自然位置。
          NS.stickyUser.schedule();
        }
        break;

      case 'markdownRendered': {
        var items = message.items || [];
        // [CUSTOM- 临时诊断：宿主回填到了哪几条。
        console.warn('[vac] markdownRendered: ' + items.length + ' item(s) ['
          + items.map(function (it) { return it.entryId; }).join(',') + ']');
        // [CUSTOM- 交给记录层**分帧**应用（原来是在这里 for 一整个批次，大会话回放
        // 时那个批次有 100+ 条 ⇒ 几十秒的长任务，期间的输入事件被浏览器压后/丢掉）。
        NS.transcriptView.queueMarkdown(items);
        break;
      }

      // [CUSTOM- 编辑器里当前打开的文件（含选区行区间）→ 输入框的引用栏那一格。
      case 'activeFile':
        if (NS.composer && NS.composer.setActiveFile) { NS.composer.setActiveFile(message.file); }
        break;

      case 'meta':
        if (message.sessionId === currentSessionId) {
          NS.composer.setMeta(message.meta);
        }
        break;

      // [CUSTOM- Agent map 快照（宿主只在签名变化时合并发送，也响应按需拉取）。
      case 'agentMap':
        if (NS.agentMap) { NS.agentMap.setSnapshot(message); }
        break;

      case 'attachments':
        if (message.sessionId === currentSessionId) {
          NS.composer.setAttachments(message.attachments || []);
        }
        break;

      // [CUSTOM- Reply to the history picker (listHistory).
      case 'history':
        NS.sessionMenu.setHistory(message);
        break;

      // [CUSTOM- Per-directory disk supplement (incremental merge).
      case 'historySupplement':
        NS.sessionMenu.applySupplement(message);
        break;

      // [CUSTOM- 归档/改名做完了（宿主是执行方）—— 列表就地更新。
      case 'sessionAction':
        NS.sessionMenu.applyAction(message);
        break;

      // [CUSTOM- Draft page: directory candidates, the native
      // picker's result, and the outcome of "create the session and send".
      // All four are TARGETED at this document (the draft is this document's).
      case 'directoryChoices':
        NS.directoryMenu.setChoices(message);
        // [CUSTOM- additionalDirectories 菜单也要工作区根候选 —— 同一份数据喂两处。
        if (NS.composer && NS.composer.setDirectoryChoices) { NS.composer.setDirectoryChoices(message); }
        break;

      case 'directoryPicked':
        // [CUSTOM- purpose 区分「选 cwd」还是「选 additionalDirectories」。
        if (message.purpose === 'additionalDirectories' && NS.composer && NS.composer.setPickedDirectory) {
          NS.composer.setPickedDirectory(message.path || null);
        } else {
          NS.directoryMenu.setPicked(message.path || null);
        }
        break;

      case 'filesPicked':
        // [CUSTOM- 'Files or folders' 的选择器结果（kind 缺省 = files）。
        if (NS.composer && NS.composer.setPickedFiles) {
          NS.composer.setPickedFiles(message.paths || [], message.kind);
        }
        break;

      case 'draftResolved':
        // [CUSTOM- 2026-11-16] 带上 sessionId：草稿的位置要转交给这个新会话。
        resolveDraft(message.draftId, message.sessionId);
        break;

      // [CUSTOM- 草稿页的配置项/命令快照（回复 composer 发的 listDraftOptions）。
      // 不在下面过滤 currentSessionId：草稿本来就没有 sessionId。是否套用由 composer 按
      // draftId 自己判断（应答是异步的，用户可能已经换了草稿）。
      case 'draftOptions':
        NS.composer.setDraftOptions(message);
        break;

      // [CUSTOM- 2026-11-21] 宿主的快照更新了：让当前草稿重新请求一次。
      // 覆盖"草稿先打开、第一条会话后才产生快照"的时序（此前它会一直停在空输入卡）。
      case 'draftOptionsChanged':
        if (NS.composer.noteDraftOptionsChanged) { NS.composer.noteDraftOptionsChanged(message.agentName); }
        break;

      case 'draftFailed':
        failDraft(message.draftId, message.message);
        break;

      case 'error':        // A background session's failure must not land in the visible
        // transcript. The extension already recorded it in the store, so the
        // only job here is to show it when it belongs to the focused session.
        if (message.sessionId && message.sessionId !== currentSessionId) { break; }
        // [CUSTOM- With no session (and no draft) the failure belongs to the
        // status card: appending to an empty transcript AND hiding the card would leave the
        // user with a stray line in the middle of nothing — the look this change removes.
        if (!currentSessionId && !focusedDraftId) {
          if (NS.stateCard) { NS.stateCard.setError(message.message); }
          NS.composer.setRunning(false);
          setLoading(false);
          break;
        }
        NS.transcriptView.append(noticeNode('error', message.message));
        showEmpty(false);
        NS.composer.setRunning(false);
        setLoading(false);
        NS.outline.invalidate();
        NS.rail.invalidate();
        break;

      // [CUSTOM- One connection attempt's phase. The host answers on every
      // path (see protocol.ts): without that, a panel whose agent process is already up
      // would sit on "Connecting…" forever, because nothing else would ever speak.
      case 'connection': {
        if (NS.stateCard) { NS.stateCard.onConnection(message); }
        if (message.state === 'connected') {
          // The requirement behind this change: once connected, the composer must accept
          // input. With no session the draft page IS that state — its first message is what
          // creates the session (058). When the host focused a session instead, do not add
          // a spare tab next to it.
          // A '+' pressed while offline is honoured unconditionally: it asked for a NEW
          // draft, not for whichever session happens to be newest.
          var wanted = NS.stateCard ? NS.stateCard.takeDraftIntent() : false;
          // [CUSTOM- 但"恢复提问"还等着回答时**不要**开草稿：草稿页会把提问顶掉
          // （它一开面板就不空了），而用户此刻要回答的正是那个问题。按了 '+'（wanted）则照开。
          var asking = NS.stateCard && NS.stateCard.isRestorePending && NS.stateCard.isRestorePending();
          if (wanted || (!asking && !focusedDraftId && !currentSessionId)) { startDraft(); }
        }
        break;
      }

      default:
        break;
    }
  }

  /**
   * [CUSTOM- Attachments by drag & drop / paste.
   *
   * The only thing the webview can hand the extension is a PATH, so the whole
   * job here is turning a DataTransfer into one — and being loud when it cannot
   * be done. Silence is the failure mode this project keeps paying for: a drop
   * that does nothing leaves no trace anywhere the user can look (pitfall #15's
   * second lesson).
   */
  function fileUriToPath(uri) {
    var s = String(uri || '');
    if (s.slice(0, 7).toLowerCase() !== 'file://') { return null; }
    var rest = s.slice(7);
    // 'file://host/path' carries an authority; VS Code writes a third slash for
    // local files, so anything not starting with '/' has one to remove.
    if (rest.charAt(0) !== '/') {
      var slash = rest.indexOf('/');
      if (slash < 0) { return null; }
      rest = rest.slice(slash);
    }
    try { rest = decodeURIComponent(rest); } catch (e) { /* keep the raw form */ }
    // 'file:///C:/x' -> '/C:/x' -> 'C:/x'.
    // Deliberately NOT a regex: check-webview-client.mjs parses the RAW template
    // text (it does not evaluate the escapes), so a regex literal containing an
    // escaped slash there would look like it ends early and the checker would
    // report a bogus syntax error. Char-code tests have no such problem.
    var drive = rest.charCodeAt(1);
    var isLetter = (drive >= 65 && drive <= 90) || (drive >= 97 && drive <= 122);
    if (rest.charAt(0) === '/' && isLetter && rest.charAt(2) === ':') { rest = rest.slice(1); }
    return rest || null;
  }

  function pathsFromTransfer(dt) {
    var out = [];
    if (!dt) { return out; }
    var i;
    // 1) Drops that STARTED inside VS Code (explorer, editor tab, problems view)
    // carry the file URIs as text.
    var uriList = dt.getData ? dt.getData('text/uri-list') : '';
    if (uriList) {
      var lines = String(uriList).split(/\\r?\\n/);
      for (i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line || line.charAt(0) === '#') { continue; }
        var path = fileUriToPath(line);
        if (path) { out.push(path); }
      }
    }
    // 2) Cross-application drops only give File objects. VS Code's webview host
    // augments those with a real 'path'; when it is absent there is no
    // supported way to learn the location, and we say so rather than
    // pretending the drop worked.
    if (out.length === 0 && dt.files) {
      for (i = 0; i < dt.files.length; i++) {
        var file = dt.files[i];
        if (file && typeof file.path === 'string' && file.path) { out.push(file.path); }
      }
    }
    return out;
  }

  function transferHasFiles(event) {
    var dt = event.dataTransfer;
    if (!dt || !dt.types) { return false; }
    for (var i = 0; i < dt.types.length; i++) {
      if (dt.types[i] === 'Files' || dt.types[i] === 'text/uri-list') { return true; }
    }
    return false;
  }

  function attachPaths(paths, sessionId, draftId) {
    if (paths.length === 0) { return false; }
    // [CUSTOM- 显式传入的目标会话/草稿：粘贴是异步读文件，读回时用户可能已经切了会话，
    // 不能再读 currentSessionId（那会把 A 的文件挂到 B 上）。
    var targetSession = sessionId === undefined ? currentSessionId : sessionId;
    if (!targetSession) {
      var targetDraft = draftId === undefined ? focusedDraftId : draftId;
      // [CUSTOM- 草稿页同理（粘图那一条的兄弟）：先本地攒着，随首条消息交上去。
      if (NS.composer && NS.composer.addDraftPaths
        && NS.composer.addDraftPaths(paths, null, targetDraft)) { return true; }
      showLocalError('Attach File: no session is focused.');
      return false;
    }
    NS.bridge.postForSession({ type: 'attachPath', paths: paths, sessionId: targetSession });
    return true;
  }

  /**
   * [CUSTOM- 本面板自己产生的错误就地显示。
   *
   * 'error' 不是 webview → 宿主的协议消息（宿主会静默丢弃），所以这几条不能 post：
   * 有会话时进记录区（与宿主 'error' 消息同形），空态/草稿页则写在状态卡上。
   */
  function showLocalError(text) {
    if (!currentSessionId) {
      if (NS.stateCard) { NS.stateCard.setError(text); }
      showEmpty(true);
      return;
    }
    NS.transcriptView.append(noticeNode('error', text));
    showEmpty(false);
    NS.outline.invalidate();
    NS.rail.invalidate();
  }

  function installFileDrop(root) {
    root.addEventListener('dragover', function (event) {
      if (!transferHasFiles(event)) { return; }
      // Without preventDefault the browser refuses the drop entirely.
      event.preventDefault();
      if (event.dataTransfer) { event.dataTransfer.dropEffect = 'copy'; }
      root.classList.add('drop-active');
    });
    root.addEventListener('dragleave', function (event) {
      // Fires for descendant transitions too; only the root leaving counts.
      if (event.target === root) { root.classList.remove('drop-active'); }
    });
    root.addEventListener('drop', function (event) {
      if (!transferHasFiles(event)) { return; }
      event.preventDefault();
      root.classList.remove('drop-active');
      var paths = pathsFromTransfer(event.dataTransfer);
      if (paths.length === 0) {
        showLocalError('Could not read the dropped file location. Use VAC: Attach File instead.');
        return;
      }
      attachPaths(paths);
    });
  }

  function installImagePaste(input) {
    if (!input) { return; }
    // [CUSTOM- 剪贴板里的位图是无路径的 Blob，读成 data URL 交给宿主；
    // 有路径的文件粘贴仍走 attachPaths。
    input.addEventListener('paste', function (event) {
      var dt = event.clipboardData;
      if (!dt || !dt.files || dt.files.length === 0) { return; }
      // [CUSTOM- Excel / Office 会在文本旁附带一张位图：只要还有 text/plain，就让原生
      // 文本粘贴通过（否则整段文本被吞掉、只剩一张截图）。用户明确复制文件时没有文本。
      var text = '';
      try { text = dt.getData ? String(dt.getData('text/plain') || '') : ''; } catch (e) { text = ''; }
      if (text) { return; }
      // 在异步 FileReader 开始前固定目标：读回时用户可能已经切走。
      var pasteSession = currentSessionId;
      var pasteDraft = focusedDraftId;
      var paths = pathsFromTransfer(dt);
      if (paths.length > 0) {
        event.preventDefault();
        attachPaths(paths, pasteSession, pasteDraft);
        return;
      }
      var images = [];
      for (var i = 0; i < dt.files.length; i++) {
        var file = dt.files[i];
        if (!file) { continue; }
        // 旧行为允许 type 为空的 File；只有明确的非 image 才跳过。
        if (typeof FileReader !== 'undefined' && (!file.type || file.type.indexOf('image/') === 0)) {
          images.push(file);
        }
      }
      if (images.length === 0) {
        showLocalError('Could not read the pasted file. Drop it into the panel, or use VAC: Attach File instead.');
        return;
      }
      event.preventDefault();
      // 所有文件都读，不再只看 files[0]（多张截图一起粘贴时其余的不该凭空消失）。
      for (var j = 0; j < images.length; j++) {
        (function (pasted) {
          var reader = new FileReader();
          reader.onload = function () {
            attachImage(pasted.name || 'pasted-image.png', pasted.type || 'image/png',
              String(reader.result), pasteSession, pasteDraft);
          };
          reader.readAsDataURL(pasted);
        })(images[j]);
      }
    });
  }

  // [CUSTOM- 把剪贴板位图作为 image 附件发到宿主。缩略图留客户端本地缓存，
  // 全图 base64 交给宿主（宿主内存持有、发送时拼进 image ContentBlock）。
  function attachImage(name, mimeType, dataUrl, sessionId, draftId) {
    // [CUSTOM- 草稿页（新建会话）也可以粘图：那里还没有会话，宿主收不了会话作用域的
    // attachImage，于是先交给 composer 本地攒着（展示 chip），首条消息时随 createDraftAndSend 交上去。
    // 用户报的正是"New Session 的输入框没法粘贴图片" —— 以前这里直接报 "no session is focused"。
    var targetSession = sessionId === undefined ? currentSessionId : sessionId;
    var id = 'img-' + Date.now() + '-' + Math.floor(Math.random() * 100000);
    if (!targetSession) {
      var targetDraft = draftId === undefined ? focusedDraftId : draftId;
      if (NS.composer && NS.composer.addDraftImage
        && NS.composer.addDraftImage({
          id: id, name: name, mimeType: mimeType, dataUrl: dataUrl
        }, targetDraft)) {
        return;
      }
      showLocalError('Attach Image: no session is focused.');
      return;
    }
    if (NS.composer && NS.composer.rememberImage) { NS.composer.rememberImage(id, dataUrl); }
    NS.bridge.postForSession({
      type: 'attachImage', sessionId: targetSession,
      id: id, name: name, mimeType: mimeType, dataUrl: dataUrl
    });
  }

  /**
   * [CUSTOM- 让表单抽屉与记录对账。
   *
   * 抽屉**不是**真相：pending 的表单就是 transcript 里的一条记录，所以"该不该显示、显示哪一条"
   * 每次都由记录算出来。这样切会话 / 重挂载 / 双 surface 都不需要宿主参与，也不需要新协议。
   * 模块或容器缺失时静默跳过（桩 DOM 里没有 #elicDrawer）。
   */
  function syncElicitations() {
    if (!NS.elicitationView) { return; }
    // 会话身份先同步过去：抽屉据此只显示**属于当前会话**的表单（表单记录可能还躺在转录里，
    // 但那是别的会话的事）。放在这个唯一的入口上，就不必在每个调用点各记一次。
    if (NS.elicitationView.setSession) { NS.elicitationView.setSession(currentSessionId); }
    if (NS.elicitationView.sync) { NS.elicitationView.sync(); }
  }

  /**
   * [CUSTOM- 让权限抽屉与记录对账。与 syncElicitations 逐条同构（同一份理由：
   * 抽屉不是真相，pending 的权限就是转录里的一条记录），两个抽屉各有自己的模块与容器。
   */
  function syncPermissions() {
    if (!NS.permissionDrawer) { return; }
    if (NS.permissionDrawer.setSession) { NS.permissionDrawer.setSession(currentSessionId); }
    if (NS.permissionDrawer.sync) { NS.permissionDrawer.sync(); }
  }

  /**
   * [CUSTOM- 两个抽屉的**唯一**对账入口。所有"记录可能变了"的地方都调它，
   * 而不是分别记着"这里要同步表单、那里要同步权限"——那正是"漏了一处"的写法（pitfall #19）。
   */
  function syncDrawers() {
    syncElicitations();
    syncPermissions();
  }

  /**
   * [CUSTOM- 清空记录 —— 抽屉必须跟着对账。
   *
   * 抽屉是**记录的一部分**（记录驱动），所以记录被清掉就等于抽屉该收起来了。这个包装存在的
   * 理由是一次真实的漏修：切到草稿页（focusDraft）只调了 reset，抽屉于是留在屏幕上
   * （用户 2026-10-01 的图2 就是那个状态 —— 面板停在草稿页，浮框还在）。以后凡是清记录的地方
   * 都走这里，别再单独调 reset。
   */
  function resetTranscript() {
    NS.transcriptView.reset();
    // [CUSTOM- 记录清了，详情副本引用的节点也就不存在了。setFocus(null) 同时
    // 清掉当前检视项并回到空态；按会话记的 entryId 留给下一次 focus 恢复。
    if (NS.detailPane && NS.detailPane.setFocus) { NS.detailPane.setFocus(null); }
    syncDrawers();
  }

  function init() {
    emptyState = NS.dom.qs('emptyState');
    loadOverlay = NS.dom.qs('loadOverlay');
    // [CUSTOM- 长任务看门狗（"点了没反应"的常驻证据；不支持就静默不装）。
    if (NS.perf) { NS.perf.init(); }

    NS.scroll.init(NS.dom.qs('messages'), NS.dom.qs('jumpToLatest'));
    NS.transcriptView.init(NS.dom.qs('messages'));
    // [CUSTOM-
    NS.outline.init(NS.dom.qs('messages'), NS.dom.qs('outline'), NS.dom.qs('outlineBtn'));
    // [CUSTOM- Details 栏（右栏第二模式）：读本地宽度/按会话记忆，装容器。
    if (NS.detailPane) { NS.detailPane.init(); }
    // [CUSTOM-
    NS.rail.init(NS.dom.qs('messages'), NS.dom.qs('rail'), NS.dom.qs('railTrack'));
    // [CUSTOM- 连接状态卡（取代 sessionMenu 里的空态按钮）。
    if (NS.stateCard) { NS.stateCard.init(); }
    // [CUSTOM- 表单抽屉：接管 #elicDrawer 的委托点击 / Escape / 高度让位。
    if (NS.elicitationView) { NS.elicitationView.init(); }
    // [CUSTOM- 权限抽屉：接管 #permDrawer 的 Review 委托与高度让位。
    if (NS.permissionDrawer) { NS.permissionDrawer.init(); }
    // [CUSTOM- Connect button (empty state) + history picker.
    NS.sessionMenu.init();
    // [CUSTOM- Directory drawer for the draft page.
    NS.directoryMenu.init();
    NS.tabs.init();
    NS.composer.init();
    NS.links.installDelegatedHandlers(document.body);
    // [CUSTOM- Menu with context-appropriate items (no Cut/Paste).
    NS.contextMenu.install();
    // [CUSTOM- 通用浮层（确认 / 输入）：非模态，面板内会话操作与设置确认共用。
    if (NS.popover) { NS.popover.install(); }
    // [CUSTOM- 图片点击放大（lightbox）。
    if (NS.lightbox) { NS.lightbox.install(); }
    // [CUSTOM- 记录区搜索（Ctrl/Cmd+F）：Ctrl+F 打开、Enter/Shift+Enter 前后跳、
    // 搜索结果用 CSS Custom Highlight 上色。
    if (NS.find) { NS.find.init(); }
    // [CUSTOM- 最近一条用户消息悬浮置顶。
    if (NS.stickyUser) { NS.stickyUser.init(); }
    // [CUSTOM-
    installFileDrop(document.body);
    installImagePaste(NS.dom.qs('promptInput'));

    // [CUSTOM- 'composer.focusInput()' existed but was never
    // called anywhere: focusing the chat view (the vac-chat.focus keybinding,
    // or the automatic reveal when a file is attached) left the caret on
    // <body>, so the user had to click the textarea before typing — which made
    // the keybinding only half useful. Move the caret when the document gains
    // focus, but only if the composer can actually accept input and the user is
    // not in the middle of selecting transcript text.
    window.addEventListener('focus', function () {
      if (!NS.composer.isComposable()) { return; }
      var selection = window.getSelection && window.getSelection();
      if (selection && selection.type === 'Range') { return; }
      NS.composer.focusInput();
    });

    // Sub-agent grouping: default ON (grouped), user-switchable.
    var ui = recallUi();
    applyGrouping(ui.flatTools === true);
    var nestToggle = NS.dom.qs('nestToggle');
    if (nestToggle) {
      nestToggle.addEventListener('click', function () {
        var messages = NS.dom.qs('messages');
        var flat = !(messages && messages.classList.contains('flat-tools'));
        applyGrouping(flat);
        // [CUSTOM- 2026-10-21：分组开关也进了设置面板，所以两个写者要看到同一份真值 ——
        // 宿主的 UiPrefs 是权威，本地那份只留作旧版本迁移。
        persistUi({ flatTools: flat });
        NS.bridge.post({ type: 'setUiPref', flatTools: flat });
      });
    }

    // [CUSTOM- Wall-clock stamps per record, off by default.
    // A CLASS on #messages rather than re-rendering: the .rec-time spans are always
    // in the DOM (see transcriptView.place), so toggling is a pure style flip —
    // exactly the mechanism applyGrouping above uses.
    // [CUSTOM- 而它的"要不要显示"现在**不是**这一个哨位说了算：状态在宿主
    // globalState 里按会话记（client/times.ts），由这里的 init 与另外三声通知驱动
    // （applyFocus / uiPrefs / sessionsChanged）。
    if (NS.times) { NS.times.init(); }
    // [CUSTOM- Tail：按钮 + 状态机（按会话记），运行时追尾在 scroll.ts。
    if (NS.tail) { NS.tail.init(); }
    // [CUSTOM- 新输出自动展开：按钮 + 状态机（按会话记）；设置面板负责卡片类型。
    if (NS.autoExpand) { NS.autoExpand.init(); }
    // [CUSTOM- 设置面板：Tab 栏右侧齿轮 + 遮罩/导航/行渲染。
    if (NS.settingsPanel) { NS.settingsPanel.init(); }
    if (NS.shortcuts) { NS.shortcuts.init(); }
    // [CUSTOM- Agent map：底栏徽标 + 面板（按需渲染，init 只绑事件）。
    if (NS.agentMap) { NS.agentMap.init(); }
    // [CUSTOM- 上下文用量 Tip：点圆环弹出（按需渲染，init 只绑事件）。
    if (NS.contextTip) { NS.contextTip.init(); }
    // [CUSTOM- 2026-10-29：document 级 Escape 放在 init 末尾。浮层（popover/outline/
    // contextMenu/sessionMenu/settingsPanel/elicitation/lightbox）都在 capture 阶段或
    // 用 preventDefault 先消费；composer 只处理"没人消费的 Escape"。
    if (NS.composer) { NS.composer.installGlobalEscape(); }

    window.addEventListener('message', onMessage);
    NS.bridge.post({ type: 'ready' });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window.__vac = window.__vac || {});
`;
