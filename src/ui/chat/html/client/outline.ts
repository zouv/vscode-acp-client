// 会话大纲抽屉：新增客户端模块。
// 对话变长后唯一的回溯入口：标题栏的 ☰ 按钮拉出「用户消息」列表，点击跳转，当前项高亮。
//
// [CUSTOM- 新增钉住式右侧栏：下拉头部「固定到右侧」把大纲从临时下拉钉成
// 常驻右栏（宽度可调、可持久化）；内容从「只收 user」扩到「user + assistant」，每项带
// 类型图标 + hover 全文。两种形态并存。
// [CUSTOM- 持久化搬到扩展宿主 globalState（setUiPref/uiPrefs 消息）——webview
// 本地 setState 只活在同一实例 reload，窗口重载/编辑器面板重开就丢。
//
// 三个必须遵守的点：
// 1. **列表顺序来自 transcriptView.ordered()**（显式数组），不要用 Object.keys 的顺序。
// 2. **布局读取只发生在 rAF 回调里**（NS.dom.schedule）。scroll 事件本身只置脏位——
// 在 scroll 处理函数里读 offsetTop 会让每一帧都强制重排。
// 3. **跳转后必须 pinned = false**（scroll.jumpTo 已处理），否则流式分片会把视口拽回底部。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**，禁用反引号。
export const outlineClient = `
(function (NS) {
  'use strict';

  var MAX_ITEMS = 200;
  var LABEL_MAX = 80;
  // [CUSTOM- 原生 tooltip 上限：全文可能到 64KB，巨型 tooltip 没有用。
  // 500 字足够「悬停看更多」，又不会糊一脸。
  var TITLE_MAX = 500;
  var MIN_WIDTH = 180;
  var MAX_WIDTH_RATIO = 0.5;
  // [CUSTOM- Details 模式的默认宽度：不小于 420px；与大纲宽度分开记。
  var MIN_DETAIL_WIDTH = 420;

  var drawer = null;      // #outline 下拉浮层
  var sidebar = null;     // #outlineSidebar 右侧常驻栏
  var button = null;      // #outlineBtn ☰
  var pinBtn = null;      // #outlinePin 固定到右侧
  var unpinBtn = null;    // #outlineUnpin 取消固定
  var resizeEl = null;    // #outlineResize 调宽手柄
  var drawerHead = null;  // 下拉的 .outline-head
  var drawerList = null;  // 下拉的 .outline-list
  var sideHead = null;    // 侧栏的 .outline-head
  var sideList = null;    // 侧栏的 .outline-list
  var sideTabs = null;    // 侧栏的 .outline-tabs
  var detailRoot = null;  // #detailPane（详情栏容器）
  var paneButtons = [];   // [data-rail-pane] 分段按钮
  var messagesEl = null;  // #messages 滚动容器
  var messageArea = null; // #messageArea（宽度钳制基准）

  var mode = 'popup';     // 'popup' | 'sidebar'（持久化）
  var isOpen = false;     // 当前形态是否可见
  var width = 240;        // 侧栏宽度 px（持久化）
  // [CUSTOM- 右栏两种内容模式；宽度各自记忆。
  // 「大纲宽度」仍走宿主 uiPrefs（既有行为），「详情宽度」是客户端本地状态
  // （vscode.setState，由 detailPane.ts 读写），拖动时只写当前所有者的那一份。
  var pane = 'outline';   // 'outline' | 'details'
  var widthOwner = 'outline';
  var detailWidth = 0;

  /** IME 合成中（含死键 / AltGraph）的 Escape 属于输入法，不是大纲的快捷键。 */
  function composing(event) {
    return !!(event && (event.isComposing || event.keyCode === 229 || event.key === 'Dead'
      || (event.getModifierState && event.getModifierState('AltGraph'))));
  }
  // [CUSTOM- 侧栏的**开/关**按会话记 + 一个默认值（与 Times 200 同一套语义）：
  // · openBySession —— 用户在那个会话里最后一次的开/关；
  // · openDefault   —— 用户最后一次在**任何地方**做的选择；没有记录的会话用它。
  // 为什么必须按会话：侧栏里是**这个会话**的对话大纲，A 开着不代表 B 要开着（用户明确要求）。
  // 为什么"关"也必须落盘（这是两个 bug 的公共根因）：以前关侧栏只改 isOpen（'mode' 仍是
  // sidebar），于是 ①重启后 'applyPrefs' 把它重新算成 'mode === 'sidebar'' ⇒ 自己回来；
  // ②宿主的 'uiPrefs' 是**广播**的（任何 'setUiPref' 之后都会回一次），客户端收到就走
  // 'applyPrefs' ⇒ 同一句又把 isOpen 算成 true。于是"点一下 Times / 拖一下 tab"就能让刚关掉的
  // 侧栏弹回来（用户报的第 1 条）。现在 isOpen 从**这两份持久状态**推出来，回话只是让两边收敛。
  var openBySession = {};
  var openDefault = false;
  // 本面知道的会话 id + 宿主的偏好到没到（见 seedKnown）。
  var known = [];
  var prefsSeen = false;
  // 重复的旧投影不能再次触发 seedKnown，否则空表会造成持续回写。
  var lastPrefsKey = null;
  // [CUSTOM- 焦点会话（boot 在焦点咽喉点喂进来，与 stickyUser.setSession 同形）。
  var currentSessionId = null;
  var dragging = false;   // 是否正在拖调宽手柄
  var dragStartX = 0;
  var dragStartW = 0;
  var tops = null;        // 缓存的 [{ id, top }]，DOM 变化后置 null 惰性重建
  // 'messages' = user/assistant；'cards' = 全部记录（含工具卡/思考/计划等）。
  var tab = 'messages';
  var tabContainers = [];
  var cardsPending = false;
  var scrollQueued = false;

  var CARD_ICON = {
    content: 'document',
    permission: 'notice',
    elicitation: 'document',
    subagent: 'agent',
    compact: 'archive'
  };

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  // [CUSTOM- 回退时刻（atIsElapsed）的格式：0 起的相对毫秒，前缀 '+' 读作计时。
  function elapsedLabel(ms) {
    var totalSec = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(totalSec / 3600);
    var m = Math.floor((totalSec % 3600) / 60);
    var s = totalSec % 60;
    if (h > 0) { return '+' + h + ':' + pad(m) + ':' + pad(s); }
    return '+' + m + ':' + pad(s);
  }

  function timeLabel(at, elapsed) {
    if (!at) { return ''; }
    if (elapsed) { return elapsedLabel(at); }
    var d = new Date(at);
    // [CUSTOM- 显示到秒级；时间已移到每项最右，不再抢占正文左侧空间。
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  /**
   * [CUSTOM- Whitespace-collapsed text cut to 'max' (+ ellipsis). Collapses a
   * bounded head only (the body can be 64KB and this runs per row); a head that
   * collapses to <= max falls back to the whole text, so the result is identical.
   */
  function collapsed(value, max) {
    var raw = String(value || '');
    var head = max * 4;
    var text = raw.slice(0, head).replace(/\\s+/g, ' ').trim();
    if (text.length <= max && raw.length > head) { text = raw.replace(/\\s+/g, ' ').trim(); }
    if (text.length > max) { text = text.slice(0, max) + '\\u2026'; }
    return text;
  }

  function labelOf(entry) {
    return collapsed(entry && entry.text, LABEL_MAX) || '(empty message)';
  }

  // [CUSTOM- 悬停时的全文（截到 TITLE_MAX）。
  function titleOf(entry) {
    return collapsed(entry && entry.text, TITLE_MAX);
  }

  /** Anchor entries, in transcript order. Messages tab: user + assistant. */
  function messageAnchors() {
    var out = [];
    if (!NS.transcriptView.ordered) { return out; }
    var ids = NS.transcriptView.ordered();
    for (var i = 0; i < ids.length; i++) {
      var entry = NS.transcriptView.entry(ids[i]);
      if (entry && (entry.kind === 'user' || entry.kind === 'assistant')) { out.push(entry); }
    }
    return out;
  }

  /** Cards tab: every record, described by transcriptView.cardInfo. */
  function cardAnchors() {
    var out = [];
    if (!NS.transcriptView.ordered || !NS.transcriptView.cardInfo) { return out; }
    var ids = NS.transcriptView.ordered();
    for (var i = 0; i < ids.length; i++) {
      var info = NS.transcriptView.cardInfo(ids[i]);
      if (info) { out.push(info); }
    }
    return out;
  }

  function anchors() {
    return tab === 'cards' ? cardAnchors() : messageAnchors();
  }

  /**
   * [CUSTOM- "Is there anything to navigate?" — the precondition for
   * EVERY form of this outline.
   *
   * 045 applied it to the ☰ button only. That was fine while the popup was the only
   * form: with no button there was no outline. 076 made the outline pinnable, and the
   * docked column never learned the rule — so a panel with **no session at all** (or a
   * fresh session) showed a docked "OUTLINE / No messages yet" column beside the empty
   * state, squeezing it out of the middle of the panel.
   *
   * Cached rather than read per call: renderVisibility() runs on show/hide/pin/unpin
   * and must not walk the transcript. syncButton() (called from invalidate, i.e. on
   * every transcript change) is the only writer.
   */
  var anchorsPresent = false;

  /** The ☰ button only makes sense once there is something to navigate. */
  function syncButton() {
    // [ / 075] O(1)：计数由 transcriptView 维护（messageAnchorCount
    // 覆盖 user+assistant），不要在每次 append 上全量走 anchors()。
    // Cards can exist without any user/assistant message (a tool-only transcript).
    var messages = NS.transcriptView.messageAnchorCount();
    var cards = NS.transcriptView.cardCount ? NS.transcriptView.cardCount() : 0;
    anchorsPresent = messages > 0 || cards > 0;
    if (button) { button.hidden = !anchorsPresent; }
    renderVisibility();
  }

  function rowSignature(entry, cards) {
    if (cards) {
      return entry.id + '\\u0001' + entry.kind + '\\u0001' + (entry.status || '') + '\\u0001' + entry.typeLabel
        + '\\u0001' + entry.label + '\\u0001' + (entry.at || 0) + (entry.atIsElapsed ? 'e' : '');
    }
    return entry.id + '\\u0001' + entry.kind + '\\u0001' + labelOf(entry) + '\\u0001' + titleOf(entry)
      + '\\u0001' + (entry.at || 0) + (entry.atIsElapsed ? 'e' : '');
  }

  // [CUSTOM- What each list last showed. A transcript change that leaves every
  // visible row the same (a streamed chunk past the label/title cut) must not
  // rebuild 200 buttons — that also dropped hover and keyboard focus per chunk.
  var renderedSig = new WeakMap();

  function renderInto(head, list, onlyIfChanged) {
    var cards = tab === 'cards';
    var items = anchors();
    var hidden = 0;
    if (items.length > MAX_ITEMS) {
      hidden = items.length - MAX_ITEMS;
      items = items.slice(hidden);
    }
    var sigParts = [tab, String(hidden)];
    for (var r = 0; r < items.length; r++) { sigParts.push(rowSignature(items[r], cards)); }
    var sig = sigParts.join('\\u0002');
    if (onlyIfChanged && renderedSig.get(list) === sig) { return; }
    renderedSig.set(list, sig);
    NS.dom.clear(list);
    NS.dom.clear(head);
    var noun = cards ? 'card' : 'message';
    head.appendChild(NS.dom.el('span', 'outline-count',
      items.length === 0
        ? (cards ? 'No cards yet' : 'No messages yet')
        : items.length + ' ' + noun + (items.length === 1 ? '' : 's')));
    if (hidden > 0) {
      head.appendChild(NS.dom.el('span', 'outline-more', '\\u2026 ' + hidden + ' earlier hidden'));
    }
    for (var i = 0; i < items.length; i++) {
      var entry = items[i];
      // [CUSTOM- 真 <button>：Enter/Space 免费，且进入 tab 顺序。
      // [CUSTOM- 行上带 kind 类：这是"这一行是**谁说的**"在列表里的唯一载体。
      // 之前只有图标那一小格带 kind（076/077），于是整排看起来一模一样（用户报"用户消息区分度
      // 不明显"）—— 样式需要按 kind 给**整行**换字重/颜色/缩进，所以类要挂在行上。
      if (cards) {
        var statusClass = String(entry.status || '').replace(/[^a-z0-9_-]/gi, '');
        var cardRow = NS.dom.el('button', 'outline-item outline-card kind-' + entry.kind
          + (statusClass ? ' status-' + statusClass : ''));
        cardRow.type = 'button';
        cardRow.setAttribute('data-jump-id', entry.id);
        cardRow.setAttribute('data-card-kind', entry.kind);
        if (entry.status) { cardRow.setAttribute('data-card-status', entry.status); }
        cardRow.title = entry.typeLabel + ' \\u00b7 ' + entry.label;
        var cardIcon = NS.icons.icon(CARD_ICON[entry.kind] || entry.kind, 'outline-kind outline-kind-' + entry.kind);
        if (cardIcon) { cardRow.appendChild(cardIcon); }
        cardRow.appendChild(NS.dom.el('span', 'outline-type', entry.typeLabel));
        cardRow.appendChild(NS.dom.el('span', 'outline-text', entry.label));
        cardRow.appendChild(NS.dom.el('span',
          entry.atIsElapsed ? 'outline-time elapsed' : 'outline-time',
          timeLabel(entry.at, entry.atIsElapsed)));
        list.appendChild(cardRow);
        continue;
      }
      var row = NS.dom.el('button', 'outline-item kind-' + entry.kind);
      row.type = 'button';
      row.setAttribute('data-jump-id', entry.id);
      // [CUSTOM- 悬停显示更多：原生 title（截到 TITLE_MAX）。
      var title = titleOf(entry);
      if (title) { row.title = title; }
      // [CUSTOM- 类型图标（user/assistant）。加 kind 后缀类便于
      // 按类型着色（user 蓝 / assistant 灰，见 styles.ts .outline-kind-user/-assistant）。
      var icon = NS.icons.icon(entry.kind, 'outline-kind outline-kind-' + entry.kind);
      if (icon) { row.appendChild(icon); }
      // [CUSTOM- 时间移到最右：正文 flex:1 占满左侧，时间紧凑靠右。
      row.appendChild(NS.dom.el('span', 'outline-text', labelOf(entry)));
      // [CUSTOM- 回退时刻挂 elapsed 类换色（见 styles.ts .outline-time.elapsed）。
      row.appendChild(NS.dom.el('span', entry.atIsElapsed ? 'outline-time elapsed' : 'outline-time', timeLabel(entry.at, entry.atIsElapsed)));
      list.appendChild(row);
    }
    tops = null;
  }

  /** Render the visible surface (dropdown or sidebar), if any. */
  function render(onlyIfChanged) {
    if (!isOpen) { return; }
    if (mode === 'sidebar') { renderInto(sideHead, sideList, onlyIfChanged); }
    else { renderInto(drawerHead, drawerList, onlyIfChanged); }
  }

  // [CUSTOM- invalidate() fires per streamed chunk: coalesce its re-render to one
  // per frame (and to nothing when the rows did not change, see renderInto).
  var renderQueued = false;
  function renderSoon() {
    if (renderQueued) { return; }
    renderQueued = true;
    NS.dom.schedule(function () {
      renderQueued = false;
      render(true);
    });
  }

  /** Show exactly the section the current pane owns (outline list vs detail). */
  function syncPane() {
    var details = pane === 'details';
    if (sideTabs) { sideTabs.hidden = details; }
    if (sideHead) { sideHead.hidden = details; }
    if (sideList) { sideList.hidden = details; }
    if (detailRoot) { detailRoot.hidden = !details; }
    for (var i = 0; i < paneButtons.length; i++) {
      var on = paneButtons[i].getAttribute('data-rail-pane') === pane;
      if (on) { paneButtons[i].classList.add('active'); } else { paneButtons[i].classList.remove('active'); }
      paneButtons[i].setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }

  /** Sync .hidden and the button's .on state to isOpen/mode/有没有可导航的东西。 */
  function renderVisibility() {
    // [CUSTOM- Nothing to navigate ⇒ no form of this outline is shown,
    // whichever it is (see anchorsPresent). The MODE is a preference and survives —
    // the pinned column comes back by itself with the first message.
    // Details mode is different: it is a content surface, so an empty state is a
    // legitimate thing to show and the "no anchors" rule must not hide the rail.
    var navOk = pane === 'details' ? true : anchorsPresent;
    var live = isOpen && navOk;
    var railMode = mode === 'sidebar' || pane === 'details';
    if (drawer) { drawer.hidden = !(live && mode === 'popup' && pane === 'outline'); }
    if (sidebar) { sidebar.hidden = !(live && railMode); }
    if (button) { button.classList.toggle('on', live); }
    syncPane();
    // [CUSTOM- 写在 sidebar.hidden 之后：输入区的版心对齐要知道侧栏**此刻**
    // 是不是真的占着宽度（见 applyReserve）。
    applyReserve();
  }

  function hiddenNode(node) {
    var current = node;
    while (current && current !== messagesEl) {
      if (current.hidden) { return true; }
      current = current.parentNode;
    }
    return false;
  }

  /** Measure each anchor's position. Only ever called from the rAF pass. */
  function measure() {
    var items = anchors();
    var next = [];
    for (var i = 0; i < items.length; i++) {
      var node = NS.transcriptView.node(items[i].id);
      if (node && !hiddenNode(node)) { next.push({ id: items[i].id, top: node.offsetTop - messagesEl.offsetTop }); }
    }
    tops = next;
  }

  function setActiveIn(list, id) {
    if (!list) { return; }
    var rows = list.querySelectorAll('.outline-item');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var on = row.getAttribute('data-jump-id') === id;
      if (on) { row.classList.add('active'); } else { row.classList.remove('active'); }
    }
  }

  function setActive(id) {
    setActiveIn(drawerList, id);
    setActiveIn(sideList, id);
    revealActive();
  }

  /**
   * [CUSTOM- Keep the highlighted row inside its own scroll view.
   *
   * Reported: scrolling the conversation to the bottom highlighted the right row but
   * the list never followed it, so the mark sat off-screen and the outline looked
   * stuck. Only the outline's OWN scroll container is touched — 'scrollIntoView'
   * would walk up and scroll '#messages' too, yanking the conversation under the
   * reader. The move is the minimum needed (only when the row is out of view), so a
   * row the user just CLICKED never re-centres the list under the cursor.
   *
   * The two forms scroll different elements: the popup scrolls the drawer itself
   * ('.outline' carries the overflow), the pinned column scrolls its list
   * ('.outline-sidebar .outline-list' is the 'flex: 1; overflow-y: auto' box).
   */
  function revealActive() {
    var container = mode === 'sidebar' ? sideList : drawer;
    if (!container || !container.querySelector) { return; }
    var active = container.querySelector('.outline-item.active');
    if (!active || !active.getBoundingClientRect) { return; }
    var box = container.getBoundingClientRect();
    var row = active.getBoundingClientRect();
    if (row.top < box.top) {
      container.scrollTop -= box.top - row.top;
    } else if (row.bottom > box.bottom) {
      container.scrollTop += row.bottom - box.bottom;
    }
  }

  /** Highlight the anchor the viewport is currently inside (binary search). */
  function syncActive() {
    if (tops === null) { measure(); }
    if (!tops || tops.length === 0) { setActive(null); return; }
    // [CUSTOM- Scrolled to the very bottom ⇒ the LAST anchor is the
    // one being read. Reported: "我已经拉到底了，右侧选中的是倒数第二个" — the
    // top-of-viewport rule below stops at the second-to-last row whenever the last
    // message is shorter than the viewport (its top is above the fold, so the row
    // whose top is nearest the viewport top IS the second-to-last one).
    // 'clientHeight > 0' guards the un-measurable case (a hidden panel reports 0
    // for both, which would otherwise read as "at the bottom").
    if (messagesEl.clientHeight > 0
      && messagesEl.scrollTop + messagesEl.clientHeight >= messagesEl.scrollHeight - 4) {
      setActive(tops[tops.length - 1].id);
      return;
    }
    var y = messagesEl.scrollTop + 8;
    var lo = 0;
    var hi = tops.length - 1;
    var found = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (tops[mid].top <= y) { found = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    setActive(tops[found < 0 ? 0 : found].id);
  }

  /** Coalesced scroll pass: layout reads happen here, never in the handler. */
  function onScroll() {
    if (!isOpen || scrollQueued) { return; }
    scrollQueued = true;
    NS.dom.schedule(function () {
      scrollQueued = false;
      if (isOpen) { syncActive(); }
    });
  }

  function jump(id) {
    var node = NS.transcriptView.reveal
      ? NS.transcriptView.reveal(id)
      : NS.transcriptView.node(id);
    if (!node) { return; }
    tops = null;
    NS.scroll.jumpTo(node);
    if (NS.rail && NS.rail.reflow) { NS.rail.reflow(); }
    setActive(id);
    // [CUSTOM- 侧栏是常驻导航：跳转后不关；下拉维持「跳完收起」。
    if (mode === 'popup') { hide(); }
  }

  function show() {
    isOpen = true;
    // [CUSTOM- 打开侧栏 = 一次**持久的**选择（下拉是临时的，不动这套状态）。
    if (mode === 'sidebar') { rememberSidebarOpen(true); }
    widthOwner = pane === 'details' ? 'details' : 'outline';
    renderVisibility();
    applyWidth();
    render();
    // [CUSTOM- Reopening the rail shows what was there: in Details mode the
    // controller restores the remembered entry (or paints the empty state).
    if (NS.detailPane && NS.detailPane.onPaneChanged) { NS.detailPane.onPaneChanged(pane); }
    NS.dom.schedule(function () { if (isOpen) { tops = null; syncActive(); } });
  }

  /** 隐藏当前可见形态（isOpen = false）。下拉是临时的；**侧栏的关闭要记下来并落盘**（见 204）。 */
  function hide() {
    if (!isOpen) { return; }
    isOpen = false;
    if (mode === 'sidebar') { rememberSidebarOpen(false); }
    renderVisibility();
  }

  /** 关闭下拉浮层。会话切换（boot.ts 调 close）时的语义：只针对临时下拉；
      钉住的侧栏要保持常驻，所以 sidebar 模式下这是 no-op。 */
  function close() {
    if (mode === 'popup') { hide(); }
  }

  function toggle() { if (isOpen) { hide(); } else { show(); } }

  /** [CUSTOM- 详情栏的宽度：只在 details 所有者生效，且不小于大纲宽度。
      客户端本地持久化，不走 host uiPrefs（与大纲宽度分开记）。 */
  function maxWidth(forDetails) {
    if (!messageArea || !messageArea.clientWidth) { return 9999; }
    var half = Math.max(MIN_WIDTH, Math.floor(messageArea.clientWidth * MAX_WIDTH_RATIO));
    // [CUSTOM- The Details default is 420px; on a narrow panel the outline's
    // "half the message area" cap would silently shrink it below its own minimum.
    return forDetails ? Math.max(MIN_DETAIL_WIDTH, half) : half;
  }

  function clampWidth(value, forDetails) {
    return clamp(value, MIN_WIDTH, maxWidth(forDetails));
  }

  function setDetailWidth(value) {
    if (typeof value !== 'number' || !isFinite(value)) { return; }
    detailWidth = clampWidth(value, true);
    if (widthOwner === 'details') { applyWidth(); }
  }

  /** 大纲宽度（详情控制器只读它，用于把两份宽度一起放进客户端状态）。 */
  function getOutlineWidth() { return width; }

  function setOutlineWidth(value) {
    if (typeof value !== 'number' || !isFinite(value)) { return; }
    width = clampWidth(value, false);
    if (widthOwner !== 'details') { applyWidth(); }
  }

  /** 该用哪一份宽度：详情模式用详情宽度，其余用大纲宽度。 */
  function activeWidth() {
    return widthOwner === 'details' && detailWidth ? detailWidth : width;
  }

  function ensureDetailWidth() {
    if (!detailWidth) { detailWidth = clampWidth(Math.max(width, MIN_DETAIL_WIDTH), true); }
    return detailWidth;
  }

  /** [CUSTOM- 分段控件 [Outline][Details]。切到 Details 不会丢大纲的宽度。 */
  function setPane(next) {
    pane = next === 'details' ? 'details' : 'outline';
    if (pane === 'details') {
      ensureDetailWidth();
      widthOwner = 'details';
      if (!isOpen) {
        isOpen = true;
        mode = 'sidebar';
        rememberSidebarOpen(true);
      }
    } else {
      widthOwner = 'outline';
    }
    syncPane();
    applyWidth();
    renderVisibility();
    if (isOpen) { render(); }
    if (NS.detailPane && NS.detailPane.onPaneChanged) { NS.detailPane.onPaneChanged(pane); }
    NS.dom.schedule(function () { if (isOpen) { tops = null; syncActive(); } });
  }

  /** [CUSTOM- 「在详情栏里打开」的唯一入口：强制常驻右栏 + Details 模式。 */
  function openRail() {
    mode = 'sidebar';
    isOpen = true;
    rememberSidebarOpen(true);
    pane = 'details';
    ensureDetailWidth();
    widthOwner = 'details';
    syncPane();
    applyWidth();
    renderVisibility();
    render();
    if (NS.detailPane && NS.detailPane.onPaneChanged) { NS.detailPane.onPaneChanged('details'); }
    NS.dom.schedule(function () { if (isOpen) { tops = null; syncActive(); } });
  }

  /** [CUSTOM- 钉住：下拉 → 常驻右栏。 */
  function pin() {
    mode = 'sidebar';
    isOpen = true;
    renderVisibility();
    render();
    rememberSidebarOpen(true);
    NS.dom.schedule(function () { if (isOpen) { tops = null; syncActive(); } });
  }

  /** [CUSTOM- 取消固定：收起侧栏，回到下拉形态（不自动展开下拉）。 */
  function unpin() {
    mode = 'popup';
    isOpen = false;
    renderVisibility();
    rememberSidebarOpen(false);
  }

  /** [CUSTOM- 这个会话的侧栏该不该显示（没有记录就跟默认值走）。 */
  function sidebarOpenFor(sessionId) {
    if (sessionId && Object.prototype.hasOwnProperty.call(openBySession, sessionId)) {
      return openBySession[sessionId] === true;
    }
    return openDefault === true;
  }

  /**
   * [CUSTOM- 把"已开启的会话"落定（2026-10-28）：拨/固定侧栏只影响当前会话，
   * 只有**下一个新开的会话**才继承新默认值（与 client/times.ts 的 seedKnown 同一件事）。
   */
  function seedKnown() {
    if (!prefsSeen) { return; }
    var changed = false;
    for (var i = 0; i < known.length; i++) {
      var id = known[i];
      if (!Object.prototype.hasOwnProperty.call(openBySession, id)) {
        openBySession[id] = openDefault === true;
        changed = true;
      }
    }
    if (changed) { persistPrefs(); }
  }

  /** 会话列表的旁观者（boot 在 sessionsChanged 处调）。 */
  function noteSessions(sessions) {
    var ids = [];
    for (var i = 0; i < sessions.length; i++) {
      var id = sessions[i] && sessions[i].sessionId;
      if (id) { ids.push(id); }
    }
    known = ids;
    seedKnown();
  }

  /**
   * [CUSTOM- 记一笔"用户对侧栏做了什么"，并落盘。
   * 一律**两处都写**：这个会话名下 + 默认值（新会话沿用最后一次的选择）—— 与 Times 同一套语义。
   * 只由**用户动作**调（show/hide/pin/unpin）；'applyPrefs' 是收别人的话，不许调它（否则回话会写回自己）。
   */
  function rememberSidebarOpen(on) {
    openDefault = on === true;
    if (currentSessionId) { openBySession[currentSessionId] = openDefault; }
    persistPrefs();
  }

  /**
   * [CUSTOM- 换会话：侧栏跟着**那个会话**的记录走。
   * boot 在焦点咽喉点调（与 'stickyUser.setSession' 同一形态）——换会话、切草稿、回到空态都经过它。
   */
  function setSession(sessionId) {
    currentSessionId = sessionId || null;
    if (currentSessionId && known.indexOf(currentSessionId) < 0) { known.push(currentSessionId); }
    seedKnown();
    if (mode !== 'sidebar') { return; }   // 下拉形态有自己的开关，不受影响
    var next = sidebarOpenFor(currentSessionId);
    if (next === isOpen) { return; }
    isOpen = next;
    renderVisibility();
    if (isOpen) {
      render();
      NS.dom.schedule(function () { if (isOpen) { tops = null; syncActive(); } });
    }
  }

  function makeTabButton(value, label) {
    var button = NS.dom.el('button', 'outline-tab', label);
    button.type = 'button';
    button.setAttribute('data-outline-tab', value);
    button.setAttribute('role', 'tab');
    button.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      setTab(value, true);
    });
    return button;
  }

  function buildTabs(container) {
    if (!container) { return; }
    NS.dom.clear(container);
    container.appendChild(makeTabButton('messages', 'Messages'));
    container.appendChild(makeTabButton('cards', 'Cards'));
  }

  function syncTabs() {
    for (var c = 0; c < tabContainers.length; c++) {
      var buttons = tabContainers[c].querySelectorAll('.outline-tab');
      for (var i = 0; i < buttons.length; i++) {
        var on = buttons[i].getAttribute('data-outline-tab') === tab;
        if (on) { buttons[i].classList.add('active'); } else { buttons[i].classList.remove('active'); }
        buttons[i].setAttribute('aria-selected', on ? 'true' : 'false');
      }
    }
  }

  /** Switch the outline's data source; only a user click persists the choice. */
  function setTab(next, persist) {
    if (next !== 'messages' && next !== 'cards') { return; }
    if (next === tab) { return; }
    tab = next;
    tops = null;
    syncTabs();
    syncButton();
    render();
    if (persist) { persistPrefs(); }
    NS.dom.schedule(function () {
      if (!isOpen) { return; }
      tops = null;
      syncActive();
    });
  }

  /** Tool status/title updates only matter to the Cards tab; coalesce them. */
  function noteToolUpdate() {
    if (!isOpen || tab !== 'cards' || cardsPending) { return; }
    cardsPending = true;
    NS.dom.schedule(function () {
      cardsPending = false;
      if (isOpen && tab === 'cards') {
        tops = null;
        render();
      }
    });
  }

  // [CUSTOM- 持久化搬到扩展宿主 globalState：webview 本地 setState 只在
  // 同一实例 reload 时存活，窗口重载 / 编辑器面板关闭重开都会丢。发一条非会话作用域的
  // 'setUiPref'，宿主存 globalState，boot 时通过 'uiPrefs' 消息带回。
  function persistPrefs() {
    if (NS.bridge && NS.bridge.post) {
      NS.bridge.post({
        type: 'setUiPref',
        outlineMode: mode,
        outlineWidth: width,
        // [CUSTOM- "侧栏开/关"也一起落盘（整份表 + 一个默认值，同 Times）。
        outlineOpenBySession: openBySession,
        outlineOpenDefault: openDefault === true,
        outlineTab: tab
      });
    }
  }

  /** 应用宿主带回来的偏好（boot 后由 boot.ts 调一次，之后**每次** setUiPref 的广播也会到这儿）。 */
  function applyPrefs(prefs) {
    var prefsKey = JSON.stringify([
      prefs && prefs.outlineMode, prefs && prefs.outlineWidth,
      prefs && prefs.outlineOpenBySession, prefs && prefs.outlineOpenDefault,
      prefs && prefs.outlineTab
    ]);
    if (prefsKey === lastPrefsKey) { return; }
    lastPrefsKey = prefsKey;
    if (!prefs) { return; }
    prefsSeen = true;
    mode = prefs.outlineMode === 'sidebar' ? 'sidebar' : 'popup';
    if (prefs.outlineTab === 'cards' || prefs.outlineTab === 'messages') { tab = prefs.outlineTab; }
    if (prefs.outlineOpenBySession && typeof prefs.outlineOpenBySession === 'object') {
      var next = {};
      for (var key in prefs.outlineOpenBySession) {
        if (Object.prototype.hasOwnProperty.call(prefs.outlineOpenBySession, key)) {
          next[key] = prefs.outlineOpenBySession[key] === true;
        }
      }
      openBySession = next;
    }
    if (typeof prefs.outlineOpenDefault === 'boolean') { openDefault = prefs.outlineOpenDefault; }
    // 旧记录（203 之前）里没有这两项：那时"钉住"等于"每个会话都开着"，所以按 mode 补一次默认值，
    // 免得升级后用户的侧栏无声消失（之后由用户的下一次动作接管）。
    else if (mode === 'sidebar' && !hasOpenState()) { openDefault = true; }
    if (typeof prefs.outlineWidth === 'number') { width = clamp(prefs.outlineWidth, MIN_WIDTH, 9999); }
    seedKnown();
    applyWidth();
    // [CUSTOM- **不再**是 isOpen = (mode === 'sidebar')：那一句让"任何一次回话"
    // 都变成"重新打开侧栏"（用户报的第 1 条：点一下 Times 就弹回来）。开/关一律从上面那两份
    // 按会话的状态推出来 —— 回话只是让两端收敛，不再是"命令"。
    if (mode === 'sidebar') { isOpen = sidebarOpenFor(currentSessionId); }
    syncTabs();
    renderVisibility();
    if (isOpen) {
      render();
      NS.dom.schedule(function () { if (isOpen) { tops = null; syncActive(); } });
    }
  }

  /** 这份记录里已经有"按会话的开/关"了吗（迁移判据，见 applyPrefs）。 */
  function hasOpenState() {
    for (var key in openBySession) {
      if (Object.prototype.hasOwnProperty.call(openBySession, key)) { return true; }
    }
    return false;
  }

  function applyWidth() {
    if (sidebar) { sidebar.style.width = activeWidth() + 'px'; }
    applyReserve();
  }

  /**
   * [ / 138 / 143] 把大纲栏宽度复述给 CSS（底部**预留功能区**的宽度用它）。
   *
   * 为什么非得由 JS 说一遍：CSS 读不到 flex 项的**实测**宽度，而右下角那块预留区的左边界要
   * 与钉住的大纲栏左边界落在同一条竖线上 —— 两个宽度必须是同一个来源（pitfall #19）。
   *
   * 语义演进：135 写的是"侧栏占用宽度"（给 .composer 的 padding-right 做中线补偿）；138 起
   * 底部栏改成两列 flex，主列宽度天然等于"面板宽 − 预留区宽"，中线自动对齐，于是直接写
   * **预留区宽度**；143 起**只在钉住且可见时**才给宽度，其余时候写 0 —— 没有大纲就没有那根
   * 竖线，输入卡随之居中（用户要求）。
   *
   * 幂等。两个调用点覆盖了"什么时候会变"的全部路径：宽度变化（applyWidth）与显示/隐藏变化
   * （renderVisibility，它是 sidebar.hidden 的唯一写者，所以钉住 / 取消钉住都会走到这里）。
   */
  function applyReserve() {
    // 桩 DOM（src/test/chat-client.test.ts）的 document.body.style 是普通对象、没有
    // setProperty ⇒ 这里必须判空跳过，否则一条新代码就能把整个客户端逻辑测试打红。
    if (!document.body || !document.body.style || !document.body.style.setProperty) { return; }
    var visible = !!(sidebar && !sidebar.hidden);
    document.body.style.setProperty('--vac-aside-w', visible ? (activeWidth() + 'px') : '0px');
  }

  var dragOwner = 'outline';
  /** [CUSTOM- 调宽手柄：拖左变宽、拖右变窄（负号决定方向）。
      拖动只写**当前模式**的宽度；详情模式落盘到客户端本地，不覆盖大纲宽度。 */
  function initResize() {
    if (!resizeEl || !sidebar) { return; }
    resizeEl.addEventListener('pointerdown', function (event) {
      event.preventDefault();
      dragging = true;
      dragStartX = event.clientX;
      dragStartW = activeWidth();
      dragOwner = widthOwner;
      if (resizeEl.setPointerCapture) { resizeEl.setPointerCapture(event.pointerId); }
    });
    resizeEl.addEventListener('pointermove', function (event) {
      if (!dragging) { return; }
      var next = clampWidth(dragStartW - (event.clientX - dragStartX), dragOwner === 'details');
      if (dragOwner === 'details') { detailWidth = next; } else { width = next; }
      applyWidth();
    });
    resizeEl.addEventListener('pointerup', function (event) {
      if (!dragging) { return; }
      dragging = false;
      if (resizeEl.releasePointerCapture) { resizeEl.releasePointerCapture(event.pointerId); }
      if (dragOwner === 'details') {
        if (NS.detailPane && NS.detailPane.onWidthCommitted) {
          NS.detailPane.onWidthCommitted(detailWidth);
        }
      } else {
        persistPrefs();
        // [CUSTOM- 客户端本地也留一份（vscode.setState），与详情宽度一起。
        if (NS.boot && NS.boot.persistUi) { NS.boot.persistUi({ outlineWidthLocal: width }); }
      }
      // 宽度变化会改变 #messages 的折行 → 左 rail 圆点要重对齐。
      if (NS.rail && NS.rail.reflow) { NS.rail.reflow(); }
    });
  }

  /** Transcript mutated (append / revise / hydrate): positions are stale. */
  function invalidate() {
    tops = null;
    syncButton();
    if (isOpen) { renderSoon(); }
  }

  function onClick(event) {
    var row = event.target;
    while (row) {
      if (row.getAttribute && row.getAttribute('data-jump-id')) {
        event.preventDefault();
        jump(row.getAttribute('data-jump-id'));
        return;
      }
      row = row.parentNode;
    }
  }

  function init(messages, drawerEl, buttonEl) {
    messagesEl = messages;
    drawer = drawerEl;
    button = buttonEl;
    drawerList = drawer.querySelector('.outline-list');
    // [CUSTOM- 钉住按钮并进了 .outline-head（"N messages" 同一行），
    // 计数放 .outline-head-info 子容器里，这样 render() 清 head 不会抹掉钉住按钮。
    drawerHead = drawer.querySelector('.outline-head-info');
    sidebar = NS.dom.qs('outlineSidebar');
    if (sidebar) {
      sideList = sidebar.querySelector('.outline-list');
      sideHead = sidebar.querySelector('.outline-head');
      sideTabs = sidebar.querySelector('.outline-tabs');
      detailRoot = NS.dom.qs('detailPane');
      paneButtons = sidebar.querySelectorAll ? sidebar.querySelectorAll('[data-rail-pane]') : [];
      for (var p = 0; p < paneButtons.length; p++) {
        (function (control) {
          control.addEventListener('click', function (event) {
            event.preventDefault();
            event.stopPropagation();
            setPane(control.getAttribute('data-rail-pane'));
          });
        })(paneButtons[p]);
      }
    }
    pinBtn = NS.dom.qs('outlinePin');
    unpinBtn = NS.dom.qs('outlineUnpin');
    resizeEl = NS.dom.qs('outlineResize');
    messageArea = NS.dom.qs('messageArea');
    tabContainers = [];
    var tabHosts = drawer.querySelectorAll ? drawer.querySelectorAll('[data-outline-tabs]') : [];
    for (var t = 0; t < tabHosts.length; t++) { tabContainers.push(tabHosts[t]); }
    if (sidebar && sidebar.querySelectorAll) {
      var sidebarTabs = sidebar.querySelectorAll('[data-outline-tabs]');
      for (var s = 0; s < sidebarTabs.length; s++) { tabContainers.push(sidebarTabs[s]); }
    }
    for (var b = 0; b < tabContainers.length; b++) { buildTabs(tabContainers[b]); }
    syncTabs();
    syncPane();

    button.addEventListener('click', function (event) {
      event.preventDefault();
      toggle();
    });
    drawer.addEventListener('click', onClick);
    if (sidebar) { sidebar.addEventListener('click', onClick); }
    messages.addEventListener('scroll', onScroll);
    if (pinBtn) {
      pinBtn.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        pin();
      });
    }
    if (unpinBtn) {
      unpinBtn.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        // [CUSTOM- 详情模式下 ✕ 只关栏，保留「Details」这一模式（再次打开还是它）；
        // 大纲模式维持原有的「取消固定、回到下拉」语义。
        if (pane === 'details') { hide(); } else { unpin(); }
      });
    }
    initResize();

    // Capture + stopPropagation: Escape must close the surface instead of
    // cancelling the running turn (composer listens on the textarea).
    // [CUSTOM- In Details mode Escape closes the detail (back to Outline) and never
    // hides the whole rail; the detail controller declines when a popover/drawer or
    // an input owns the keystroke.
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || !isOpen || composing(event)) { return; }
      if (pane === 'details') {
        var handled = NS.detailPane && NS.detailPane.handleEscape
          ? NS.detailPane.handleEscape(event) : false;
        if (handled) {
          event.preventDefault();
          event.stopPropagation();
        }
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      hide();
    }, true);
    // [CUSTOM- 点击外部只关临时下拉；钉住的侧栏是常驻面板，
    // 在 transcript 里点来点去不该把它关掉。
    document.addEventListener('click', function (event) {
      if (!isOpen || mode !== 'popup') { return; }
      if (drawer.contains(event.target) || button.contains(event.target)) { return; }
      hide();
    });

    // [CUSTOM- 初始偏好不再从 webview 本地读：boot 后宿主通过
    // 'uiPrefs' 消息调 applyPrefs 带回（跨窗口重载 / 编辑器面板重开都存活）。
    renderVisibility();
  }

  NS.outline = {
    init: init,
    toggle: toggle,
    open: show,
    close: close,
    isOpen: function () { return isOpen; },
    invalidate: invalidate,
    applyPrefs: applyPrefs,
    setTab: setTab,
    noteToolUpdate: noteToolUpdate,
    // [CUSTOM- 焦点会话（boot 在焦点咽喉点喂）：侧栏的开/关是按会话记的。
    setSession: setSession,
    // [CUSTOM- 会话列表的旁观者：给"已开启的会话"落定开/关状态（2026-10-28）。
    noteSessions: noteSessions,
    // [CUSTOM- 两模式右栏（Details 栏）的最小 API：详情控制器只通过这里
    // 打开右栏、读写自己的宽度；大纲宽度仍归宿主 uiPrefs。
    setPane: setPane,
    pane: function () { return pane; },
    openRail: openRail,
    getWidth: function () { return activeWidth(); },
    setDetailWidth: setDetailWidth,
    getDetailWidth: function () { return detailWidth; },
    getOutlineWidth: getOutlineWidth,
    setOutlineWidth: setOutlineWidth
  };
})(window.__vac = window.__vac || {});
`;
