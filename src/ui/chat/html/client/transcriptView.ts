// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 记录渲染：user / assistant / thought / tool / plan / content / notice / permission 八类。
// 维护 entryId → {对象, DOM 节点} 映射，使 revise / toolUpdate 能就地打补丁而不是重绘整条时间线。
// 同时追踪「还没有渲染成 HTML 的 assistant 记录」，由扩展侧 SafeMarkdown 往返渲染
// （CSP 只允许带 nonce 的内联脚本，marked 不能进 webview 包）。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**。
export const transcriptViewClient = `
(function (NS) {
  'use strict';

  var nodes = {};
  var objects = {};
  var pending = {};
  // [CUSTOM- entryId -> 这次渲染请求**是针对哪段文本**发出的。
  //
  // 回填报文里只有 entryId（没有文本指纹），所以"这份 html 是哪一版的渲染结果"只能靠这里记。
  // 记录文本一变，旧的那份 html 就作废了 —— 而作废这件事**传不过来**：宿主 store 合并时确实把
  // last.html 置成 undefined（见 TranscriptStore.appendAssistantChunk），但 JSON.stringify
  // 会丢掉 undefined 键，客户端那份副本于是永远以为"我手里这版 html 还是最新的"。
  // 后果就是记录冻在**第一段的渲染结果**上，后面收到的内容一个字都不显示（用户报的"消息
  // 显示不全"）。工具卡那条路 084 已经用"key 里带文本指纹"治过，助手/思考这条一直没治。
  // 详见 pitfalls #49。
  // ⚠️ 本文件是嵌在模板字符串里的客户端代码，注释里也**不能出现反引号**（pitfalls #11）。
  var asked = {};
  // [CUSTOM- entryId -> 已经在**飞行中**的那段文本（请求已发出、回填未到）。
  // 没有它时，回放期间每一帧都会把整份 pending 再发一次（真机日志：3 秒内 200 次请求、
  // 每次带 31→391 条），宿主对同一条记录重复渲染几十遍，最后一条（永远排在批尾）
  // 迟迟轮不到 —— 用户看到的就是"最后一条停在原文"。同一段文本只问一次；文本变了
  //（pending 里的值不同）或回填到了（patch 带 html）就清掉，所以不会吞掉重试。
  var inFlight = {};
  var sessionId = null;
  var messagesEl = null;
  // Weak keys do not retain evicted DOM nodes or session histories.
  var renderedProseHtml = new WeakMap();
  // [CUSTOM- Settled, collapsed thought bodies are built only when the reader opens them.
  // A long session's old reasoning blocks were otherwise re-parsed and inserted into the
  // DOM on every hydrate, even though they stay folded behind <details>.
  var lazyThoughts = new WeakMap();
  var streamFrames = {};
  var streamDom = new WeakMap();
  var streamTimer = null;

  function scheduleStreamMarkdown() {
    if (streamTimer !== null) { return; }
    streamTimer = setTimeout(function () { streamTimer = null; flushPending(); }, 120);
  }

  /** Stable blocks retain their DOM; only the mutable final block is replaced. */
  function applyStreamBody(body, entry) {
    var frame = streamFrames[entry.id];
    if ((!entry.streaming && entry.html) || !frame || String(entry.text || '').indexOf(frame.source) !== 0) { return false; }
    delete tails[entry.id];
    renderedProseHtml.delete(body);
    var state = streamDom.get(body);
    var compatible = !!state && state.blocks.length <= frame.blocks.length;
    for (var i = 0; compatible && i < state.blocks.length; i++) {
      if (state.blocks[i] !== frame.blocks[i]) { compatible = false; }
    }
    if (!compatible) {
      NS.dom.clear(body);
      state = { blocks: [], tail: NS.dom.el('div', 'stream-tail'), extra: NS.dom.el('div', 'stream-extra'), tailHtml: null };
      body.appendChild(state.tail);
      body.appendChild(state.extra);
      streamDom.set(body, state);
    }
    var selection = window.getSelection ? window.getSelection() : null;
    if (state.source && selection && String(selection.toString() || '')
      && state.tail.contains && (state.tail.contains(selection.anchorNode) || state.tail.contains(selection.focusNode))) {
      // The user is reading/selecting the mutable block. Keep it until release;
      // newly appended text remains visible in the raw suffix, without duplication.
      setStreamingText(state.extra, entry.id + ':stream-extra', String(entry.text || '').slice(state.source.length));
      return true;
    }
    for (var b = state.blocks.length; b < frame.blocks.length; b++) {
      var block = NS.dom.el('div', 'stream-block');
      NS.dom.setSanitizedHtml(block, frame.blocks[b]);
      NS.links.decorateScrollables(block);
      body.insertBefore(block, state.tail);
      state.blocks.push(frame.blocks[b]);
    }
    if (state.tailHtml !== frame.tailHtml) {
      NS.dom.setSanitizedHtml(state.tail, frame.tailHtml);
      NS.links.decorateScrollables(state.tail);
      state.tailHtml = frame.tailHtml;
    }
    state.source = frame.source;
    setStreamingText(state.extra, entry.id + ':stream-extra', String(entry.text || '').slice(frame.source.length));
    return true;
  }

  function preserveCompletedStream(body, entry) {
    var state = streamDom.get(body);
    if (!entry.streaming && state && state.source === entry.text
      && entry.html === state.blocks.join('') + state.tailHtml) {
      renderedProseHtml.set(body, entry.html);
    }
  }

  /**
   * Host frames are deltas: blocks[start..] for one parser generation, and the
   * source as a LENGTH of the text both sides share. A legacy frame carries the
   * full source string and every block (start 0).
   */
  function streamSourceOf(entry, frame) {
    var text = String(entry.text || '');
    if (typeof frame.source === 'string') { return text.indexOf(frame.source) === 0 ? frame.source : null; }
    if (typeof frame.sourceLength !== 'number' || frame.sourceLength < 0 || frame.sourceLength > text.length) { return null; }
    return text.slice(0, frame.sourceLength);
  }

  function applyStreamItem(item) {
    var entry = objects[item.entryId];
    var frame = item.stream;
    var sent = inFlight[item.entryId];
    var length = typeof frame.source === 'string' ? frame.source.length : frame.sourceLength;
    // Never clear a newer settled request when an older streaming reply arrives.
    if (sent && sent.streaming && String(sent.text || '').length === length) { delete inFlight[item.entryId]; }
    if (!entry || !entry.streaming || item.sessionId !== sessionId
      || !Array.isArray(frame.blocks) || typeof frame.tailHtml !== 'string') { return; }
    var source = streamSourceOf(entry, frame);
    if (source === null) { return; }
    var old = streamFrames[item.entryId];
    if (old && old.source.length > source.length) { return; }
    var start = typeof frame.start === 'number' ? frame.start : 0;
    var blocks;
    if (start <= 0) { blocks = frame.blocks; }
    else if (old && old.generation === frame.generation && old.blocks.length >= start) {
      blocks = old.blocks.slice(0, start).concat(frame.blocks);
    } else {
      // The blocks this delta builds on are gone (reset / another parser state):
      // forget the frame so the next request asks for the full list.
      delete streamFrames[item.entryId];
      pending[item.entryId] = entry.text;
      scheduleStreamMarkdown();
      return;
    }
    frame = { source: source, blocks: blocks, tailHtml: frame.tailHtml,
      generation: typeof frame.generation === 'number' ? frame.generation : null };
    streamFrames[item.entryId] = frame;
    var node = nodes[item.entryId];
    var body = node && node.querySelector(entry.kind === 'thought' ? '.thought-body' : '.bubble-body');
    if (body) {
      if (entry.kind === 'thought') { applyThoughtBody(body, entry); }
      else { applyAssistant(body, entry, node); }
    }
    if (pending[item.entryId] === frame.source) { delete pending[item.entryId]; }
    else { scheduleStreamMarkdown(); }
  }
  // [CUSTOM- Explicit append order. Object key order is NOT usable
  // here: entry ids are strings but Object.keys ordering guarantees only cover
  // integer-like keys, and the outline must list turns in the order they were
  // placed (a mis-ordered outline silently jumps to the wrong message).
  var order = [];
  // [CUSTOM- entryId -> { text, node }: the streaming text tail we
  // can extend in place instead of rewriting the whole string per chunk.
  var tails = {};
  // [CUSTOM- entryId -> true once we have asked the extension for
  // a tool view model (ask once; a missing invocation must not loop).
  var requestedViews = {};
  // [CUSTOM- entryId -> record node, for user messages whose fold was
  // decided by the fallback proxy because the panel had no layout yet. Cleared by
  // resolvePendingFolds (or reset).
  var pendingFolds = {};
  // [CUSTOM- Running count of user entries. The outline's "is
  // there anything to navigate?" check used to walk EVERY entry on every
  // append/revise — and 'append'/'revise' fire per streamed message. Counting
  // here (the only place entries are added) makes it O(1). Maintained in
  // place() and zeroed in reset(); 'patch' never changes an entry's kind, so
  // the count cannot drift.
  var userCount = 0;
  // [CUSTOM- 大纲现在收 user+assistant（不再只收 user），这条计数也
  // 覆盖两者。与 userCount 并列：userCount 仍是 rail/其它路径的语义，别合并。
  var messageCount = 0;
  // [CUSTOM- Screen-reader pacing. 'aria-live' on #messages would
  // otherwise announce EVERY streamed chunk (the bubble's text is rewritten
  // dozens of times per reply, and a reader would hear the whole answer
  // repeatedly from the start). 'aria-busy=true' while any entry is still
  // streaming makes assistive tech defer announcements until the entry settles,
  // at which point the finished text is announced once — which is what a reader
  // actually wants. A counter rather than a scan, because this is updated on
  // every streamed chunk.
  var streamingCount = 0;
  var lastBusy = null;
  // 转录内容版本号。
  // 置顶条每一帧都要一份"用户消息列表"，而它此前每次都走一遍 ordered() 全表 + 逐条 entry()
  //（滚动每一帧、每次折叠都付一次）。内容只在 place()（唯一新增点）与 reset() 变化，所以用版本号
  // 把它们绑起来：置顶条只在版本变了时重建那份列表 —— pitfall #27 的正解是让**会改它的那处代码**
  // 自己举手，而不是让读的人去列"什么会让它变"。
  var contentVersion = 0;

  // 用户消息折叠状态：**唯一的真相**（记录与置顶卡共用）。
  //
  // 用户 2026-10-04 报："对话在悬浮状态时点了折叠按钮，消息面板里对应的那条还是展开的（预期一致）"。
  // 根因是两边各存一份、谁也不读谁：
  // · 记录这边根本没有存储 —— details.open 只在建的时候写成 true，重建（patch/hydrate/切会话）
  // 就回到展开，用户手动折过的状态**本来就保不住**；
  // · 卡片那边是 stickyUser 的 collapsedBySession，只喂克隆体。
  // 于是"点卡片 = 折消息"这件事在数据结构上就没有落点。现在把这一位收在这里（记录层的所有者），
  // 两边都**读它**、任何一侧的 toggle 都**写它**：
  // · 键 = 会话 + 条目（沿用 166/172 定下的粒度："每张卡各记各的"、"切走再切回各自记得"）；
  // · reset() **不清**它（切会话回来还要用）；换会话只换 foldSessionId；
  // · 幂等：写相同的值直接返回 —— 这是打断"程序化改写 details.open → 又触发一次 toggle →
  // 又回写"这条来回震荡的关键（写 DOM 只在值真的不同时才做，同样是为它）。
  var foldBySession = {};
  var foldSessionId = null;

  /** [CUSTOM- 当前转录属于哪个会话（折叠状态按它分桶；boot 在焦点咽喉点同步）。 */
  function setFoldSession(id) {
    foldSessionId = id || null;
  }

  /** [CUSTOM- 这条用户消息被用户折起来了吗（记录与卡片共用这一个答案）。 */
  function userCollapsed(entryId) {
    var bySession = foldSessionId ? foldBySession[foldSessionId] : null;
    return !!(bySession && bySession[entryId]);
  }

  /**
   * [CUSTOM- 写折叠状态，并把**另一边**同步过去。
   *
   * 调用来自两处：记录自己的 details 的 toggle，以及置顶卡克隆体的 toggle。两边都写同一个
   * 函数 ⇒ 无论用户点的是哪一个，两边都跟着变（用户要的"保持一致"）。写相同的值直接返回：
   * 程序化地改 details.open 也会触发一次 toggle，没有这条守卫就会来回震荡。
   */
  function setUserCollapsed(entryId, collapsed) {
    var on = collapsed === true;
    if (foldSessionId) {
      var bySession = foldBySession[foldSessionId] || (foldBySession[foldSessionId] = {});
      if (!!bySession[entryId] === on) { return; }
      bySession[entryId] = on;
    }
    // ① 记录本体（用户可能是在卡片上点的）。
    var node = nodeOf(entryId);
    var det = node && node.querySelector ? node.querySelector('details.user-fold') : null;
    if (det && det.open === on) { det.open = !on; }
    // ② 置顶卡（用户可能是在记录上点的）。卡片没有这一条时它自己会无视。
    if (NS.stickyUser && NS.stickyUser.onFoldChanged) { NS.stickyUser.onFoldChanged(entryId); }
    // ③ 折叠改了内容高度，两处缓存会因此过期（都是"几何变了但没有任何事件"那一族，pitfall #27）：
    // 视口的贴底判定（176 的入口）与大纲的锚点表。rail 的圆点**不在这里刷新** —— 它观察着
    // 这条记录节点，ResizeObserver 会带着"变了哪一个"来找我们（见 180 的增量重排）。
    if (NS.scroll && NS.scroll.reflowNow) { NS.scroll.reflowNow(); }
    if (NS.outline && NS.outline.invalidate) { NS.outline.invalidate(); }
  }

  // [CUSTOM- 新输出自动展开（2026-10-21）：状态由 client/autoExpand.ts 喂进来。
  // 只作用于 **live** 路径（append / patch / updateTool）；hydrate（历史回放）刻意不碰 ——
  // 打开大会话就整屏展开既卡又抢滚动位置（用户选的是"仅新输出"）。
  var autoExpandOn = false;
  var autoExpandKinds = [];

  function setAutoExpand(on, kinds) {
    autoExpandOn = on === true;
    autoExpandKinds = [];
    for (var i = 0; kinds && i < kinds.length; i++) {
      var kind = String(kinds[i]);
      if (autoExpandKinds.indexOf(kind) < 0) { autoExpandKinds.push(kind); }
    }
  }

  function wantsKind(kind) { return autoExpandOn && autoExpandKinds.indexOf(kind) >= 0; }

  /** 展开一张刚到达的卡片：只切折叠状态（details.open / hidden），不读几何。 */
  function expandEntry(node, kind) {
    if (!node) { return; }
    if (kind === 'thought' && wantsKind('thought')) {
      // 推理块的记录节点**自己就是** <details>。
      if (node.open !== undefined) { node.open = true; }
      else {
        var det = node.querySelector ? node.querySelector('details.thought') : null;
        if (det) { det.open = true; }
      }
      materializeThoughtNode(node);
      markAutoExpanded(node);
    }
    if (kind === 'tool' && wantsKind('tool')) { expandToolCard(node); }
  }

  /** 打上标记：只有"自动展开"的卡才吃 --vac-*-expand-h 的限高，手动点开的不受限。 */
  function markAutoExpanded(node) {
    if (!node) { return; }
    if (node.classList && node.classList.add) { node.classList.add('auto-expanded'); return; }
    var cls = typeof node.className === 'string' ? node.className : '';
    if (cls.indexOf('auto-expanded') < 0) {
      node.className = (cls ? cls + ' ' : '') + 'auto-expanded';
    }
  }

  function expandToolCard(node) {
    if (!node || !node.querySelector) { return; }
    markAutoExpanded(node);
    var body = node.querySelector('.tool-body');
    var head = node.querySelector('.tool-head');
    if (body && body.hidden) {
      if (NS.toolCallView && NS.toolCallView.materialize) { NS.toolCallView.materialize(body); }
      body.hidden = false;
      if (head) { head.setAttribute('aria-expanded', 'true'); }
      var caret = head && head.querySelector ? head.querySelector('.tool-caret') : null;
      if (caret) { caret.textContent = '\\u25be'; }
    }
    if (!wantsKind('diff') || !node.querySelectorAll) { return; }
    var heads = node.querySelectorAll('.diff-head[data-diff-toggle]');
    for (var i = 0; i < heads.length; i++) {
      var diffHead = heads[i];
      var diffBody = diffHead.parentNode && diffHead.parentNode.querySelector
        ? diffHead.parentNode.querySelector('.diff-body')
        : null;
      if (!diffBody || !diffBody.hidden) { continue; }
      diffBody.hidden = false;
      diffHead.setAttribute('aria-expanded', 'true');
      var diffCaret = diffHead.querySelector ? diffHead.querySelector('.tool-caret') : null;
      if (diffCaret) { diffCaret.textContent = '\\u25be'; }
    }
  }

  // Only these keys may be copied onto a stored entry. Narrowing the write
  // prevents a future message shape from silently corrupting entry objects.
  // [CUSTOM- 这四个替换型键名必须与**记录字段名**逐字相同
  // （plan -> entries / content -> blocks）。曾经写的是 'plan' / 'content'，
  // 于是 patch 落进 entry.plan 而 buildPlan 读 entry.entries —— 更新静默丢弃
  // （patch() 不认识的那个键只是被拷进对象，没有任何报错）。
  // 改这里之前先对照 src/ui/chat/transcript/types.ts 的 EntryPatch。
  // [CUSTOM- 'elicitation' 与记录字段名逐字相同（表单卡的 patch）。
  var PATCH_KEYS = ['text', 'html', 'streaming', 'elapsedMs', 'entries', 'blocks', 'permission', 'elicitation', 'title', 'description', 'state', 'canCancel', 'trigger', 'preTokens', 'error'];

  function init(container) {
    messagesEl = container;
  }

  // --- 时间显示（）--------------------------------------
  // 每条记录都已经带 'at'（TranscriptStore 在 append 时打的时间戳），只是从来没显示过。
  // 两个层次：**hover 看完整时刻**（零成本、零噪声），以及头部「Times」开关打开后
  // 每条前面显示 HH:MM。

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  // [CUSTOM- 回退时刻的格式：从回放起点 0 起的相对毫秒，读作计时而非钟点（前缀 '+'）。
  function elapsedLabel(ms) {
    var totalSec = Math.max(0, Math.round(ms / 1000));
    var h = Math.floor(totalSec / 3600);
    var m = Math.floor((totalSec % 3600) / 60);
    var s = totalSec % 60;
    if (h > 0) { return '+' + h + ':' + pad2(m) + ':' + pad2(s); }
    return '+' + m + ':' + pad2(s);
  }

  function clockLabel(at, elapsed) {
    if (!at) { return ''; }
    if (elapsed) { return elapsedLabel(at); }
    var d = new Date(at);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fullStamp(at, elapsed) {
    if (!at) { return ''; }
    if (elapsed) { return 'elapsed ' + elapsedLabel(at); }
    var d = new Date(at);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }

  // 时长的格式化在 NS.dom.duration（最底层模块）——toolCallView 也要用，而模块加载顺序
  // 只允许依赖指向前方。

  /** [CUSTOM- Reflect the streaming state; writes only on change. */
  function refreshBusy() {
    if (!messagesEl) { return; }
    var busy = streamingCount > 0 ? 'true' : 'false';
    if (busy === lastBusy) { return; }
    lastBusy = busy;
    messagesEl.setAttribute('aria-busy', busy);
  }

  // [CUSTOM- The coalescer moved into toolCallView (it owns
  // refreshGrouping, so it should own the coalescing too, and update() needs it
  // as well). This stays as the transcript's own entry point so the messages
  // container is resolved in exactly one place.
  function refreshGroupingSoon() {
    if (messagesEl) { NS.toolCallView.refreshGroupingSoon(messagesEl); }
  }

  function reset() {
    if (streamTimer !== null) { clearTimeout(streamTimer); streamTimer = null; }
    streamFrames = {};
    streamDom = new WeakMap();
    nodes = {};
    objects = {};
    pending = {};
    // [CUSTOM- 渲染请求与记录一起作废：留着旧 entryId 的"问过哪段文本"，
    // 只会让新会话里同名 id 的第一次回填被误判成旧文本的。
    asked = {};
    inFlight = {};
    order = [];
    tails = {};
    requestedViews = {};
    pendingFolds = {};
    userCount = 0;
    messageCount = 0;
    streamingCount = 0;
    // [CUSTOM- 记录整批换掉：也让置顶条的缓存失效。
    contentVersion++;
    // Must be cleared too: a stale id would tag the next markdown batch with
    // the previous session, and the extension would render it for a session
    // the webview then filters out.
    sessionId = null;
    if (messagesEl) { NS.dom.clear(messagesEl); }
    // [CUSTOM- Those nodes are gone: drop their layout observations
    // too. ResizeObserver holds strong references to what it observes, so a
    // session switch would otherwise keep every discarded node alive.
    if (NS.rail && NS.rail.resetNodes) { NS.rail.resetNodes(); }
    refreshBusy();
    // [CUSTOM- Rendered tool HTML belongs to the previous session.
    if (NS.toolCallView && NS.toolCallView.resetMarkdown) { NS.toolCallView.resetMarkdown(); }
  }

  function hasPending() {
    for (var key in pending) {
      if (Object.prototype.hasOwnProperty.call(pending, key)) { return true; }
    }
    return false;
  }

  function markPending(entry) {
    var text = entry.text;
    if (!text) { return; }
    if (entry.html !== undefined && entry.html !== null && entry.html !== '') { return; }
    // [CUSTOM- compact is already settled when it is created; it needs the same
    // markdown round-trip as an assistant or thought body.
    if (entry.kind === 'compact') {
      asked[entry.id] = text;
      pending[entry.id] = text;
      scheduleMarkdown();
      return;
    }
    if (entry.kind === 'assistant' || (entry.kind === 'thought' && entry.streaming)) { asked[entry.id] = text; pending[entry.id] = text; scheduleMarkdown(); return; }
    // [CUSTOM- A thought renders markdown through the same round-trip,
    // but only once it has SETTLED and the reader opens it. A collapsed thought is
    // invisible; building/rendering it eagerly was a large long-session cost.
    if (entry.kind === 'thought' && entry.streaming === false) {
      var node = nodes[entry.id];
      var body = node && node.querySelector ? node.querySelector('.thought-body') : null;
      if (body && lazyThoughts.has(body)) { return; }
      asked[entry.id] = text; pending[entry.id] = text; scheduleMarkdown();
    }
  }

  /** Build a settled thought body on first expand and ask for markdown when needed. */
  function materializeThoughtBody(body) {
    if (!body) { return false; }
    var entryId = lazyThoughts.get(body);
    if (!entryId) { return false; }
    var entry = objects[entryId];
    if (!entry) { lazyThoughts.delete(body); return false; }
    lazyThoughts.delete(body);
    applyThoughtBody(body, entry);
    markPending(entry);
    return true;
  }

  function materializeThoughtNode(node) {
    var body = node && node.querySelector ? node.querySelector('.thought-body') : null;
    return materializeThoughtBody(body);
  }

  function flushPending() {
    if (!hasPending() || !NS.boot) { return; }
    NS.boot.requestMarkdown();
  }

  // 记录落地时**自己**去要渲染，不要等下一次 patch。
  //
  // 118 给工具卡的正文修过同一个病（toolCallView 的 scheduleMarkdown），助手/思考这一侧当时漏了：
  // markPending 在 place() 里入队，而全项目唯一的 flushPending 只在 trackMarkdown（patch 路径）
  // 里被调 ⇒ 一条记录若"最后一次 DOM 更新就是它自己的 append"，它的 markdown 请求**永远发不出去**，
  // 界面上只剩原文，而且两侧都不报任何错。**一轮里的最后一条记录正好是这个形状**（收尾的 revise
  // 若晚到、或这一轮根本不是本面板发起的，就再也没有 patch 了）。
  var markdownFlushPending = false;

  /** One request per frame, however many records were queued. */
  function scheduleMarkdown() {
    if (markdownFlushPending) { return; }
    markdownFlushPending = true;
    NS.dom.schedule(function () {
      markdownFlushPending = false;
      flushPending();
    });
  }

  // markdown 回填的**应用**分帧（一次回填可能是 100+ 条）。
  //
  // 为什么必须分：大会话重放时每落一条记录都会排一次请求，攒到下一次 rAF 就成了一大批
  // （2026-10-08 真机日志里是 139 条），而**每一条**都要解析 HTML、按白名单消毒、插进 DOM，
  // 并且读一次几何（patch 收尾的 follow() 读 scrollHeight、refreshPreview 读 textContent）——
  // 在一条几百条记录、两千多个工具卡的会话里，这几百次"写一段又读一次几何"交错起来就是几百次
  // **强制整页重排**。整批跑完是一个几十秒的**长任务**，而长任务期间浏览器会把输入事件压后、
  // 甚至丢掉 —— 现场就是"loading 里点 tab 没反应"（日志实证：客户端连续 50 秒一行日志都没有，
  // 恢复后攒下的 4 条回填一次性涌出；同一份转录的 markdown 在宿主侧渲染只要 0.6 秒，所以卡的
  // 不是宿主，是这里）。
  //
  // 按时间片跑（每片 ≤ MARKDOWN_SLICE_MS），剩下的排到下一帧 ⇒ 单任务不超过一帧，输入始终能被
  // 处理。应用顺序与到达顺序一致（队列本身就是顺序）。看门狗见 client/perf.ts。
  var MARKDOWN_SLICE_MS = 8;
  var markdownQueue = [];
  var markdownHead = 0;
  var markdownDraining = false;

  /** 一条回填：工具正文按它的稳定 key，记录正文按 entryId（147：两者都不该按聚焦会话过滤）。 */
  function applyMarkdownItem(item) {
    if (item.key) { NS.toolCallView.applyMarkdown(item.key, item.html); }
    else if (item.stream) { applyStreamItem(item); }
    else { patch(item.entryId, { html: item.html }); }
  }

  /**
   * 一片落完之后的收尾。**刻意只有这三个"排到下一帧、可重复调用"的便宜货**：
   * · reassert —— restoreTarget 为空时是空操作；
   * · follow —— 只置脏位 + 排帧；stream/tool 正文长高后靠它继续保持 Tail 置底；
   * · stickyUser.schedule —— 置标志 + 排帧。
   * 'rail.reflow()' **不在这里**：它会让 rail 在**每一帧**做一遍全量量测，而这条链本来就由 070 的
   * ResizeObserver 盯着每个记录节点（内容变高它自己会重排）—— 每片再点名一次等于把同一件事做两遍。
   * 量出来过：真面板 + 600 条记录下，逐片点名时那一趟量测自己就成了 50ms+ 的长任务（probe
   * '#mdsliceprobe'），而整批结束时点一次就够了。
   */
  function afterMarkdownSlice() {
    // [CUSTOM- Markdown grew the transcript, so a restored scroll position
    // has to be re-applied (no-op once the user scrolled).
    NS.scroll.reassert();
    NS.scroll.follow();
    // [CUSTOM- 回填 markdown 会长高下方内容 ⇒ 置顶卡的位置要重算。
    NS.stickyUser.schedule();
  }

  /** 整批落完之后的收尾（这里才是 rail 那一趟全量量测的位置）。 */
  function afterMarkdownDrained() {
    // [CUSTOM- ...and the rail's cached dot positions are stale
    // (text became HTML, heights changed). Measure-only, no rebuild.
    NS.rail.reflow();
  }

  function drainMarkdown() {
    if (markdownDraining || markdownHead >= markdownQueue.length) { return; }
    markdownDraining = true;
    NS.dom.schedule(function () {
      markdownDraining = false;
      if (NS.perf) { NS.perf.phase('markdown-apply'); }
      var started = Date.now();
      var applied = 0;
      // 至少做一条：单片也要有进展，哪怕某一条自己就超了预算（否则队列永远排不空）。
      while (markdownHead < markdownQueue.length
        && (applied === 0 || Date.now() - started < MARKDOWN_SLICE_MS)) {
        var item = markdownQueue[markdownHead];
        // 先推游标再干活：某一条抛错**不能**让它被每帧重试一次（那是个死循环，而且日志会刷屏）。
        markdownHead++;
        applied++;
        try { applyMarkdownItem(item); }
        catch (e) {
          console.warn('[vac] applyMarkdown failed for '
            + String(item && (item.key || item.entryId)) + ': ' + e);
        }
      }
      afterMarkdownSlice();
      if (markdownHead >= markdownQueue.length) {
        markdownQueue = [];
        markdownHead = 0;
        afterMarkdownDrained();
        return;
      }
      drainMarkdown();
    });
  }

  /** 收到一批回填（host 的 markdownRendered）：入队后按时间片落地。 */
  function queueMarkdown(items) {
    for (var i = 0; i < items.length; i++) { markdownQueue.push(items[i]); }
    drainMarkdown();
  }

  /**
   * [CUSTOM- The fold triangle for a <details>.
   *
   * A REAL element rather than 'summary::before': a pseudo-element always paints
   * BEFORE the content, so the type icon (which icons.attach prepends to the
   * summary) ended up to the LEFT of the caret. Building the caret first and
   * letting the icon prepend itself yields [icon][caret][label].
   *
   * It is empty on purpose - the glyph and its direction are CSS-driven off the
   * parent's [open] state, so toggling needs no JS.
   */
  function foldCaret() {
    return NS.dom.el('span', 'fold-caret');
  }

  function buildThought(entry) {
    var details = document.createElement('details');
    details.className = 'thought';
    details.open = !!entry.streaming;
    var summary = document.createElement('summary');
    summary.appendChild(foldCaret());
    if (entry.streaming) {
      summary.appendChild(NS.dom.el('span', 'thought-spin'));
      summary.appendChild(document.createTextNode('Thinking\\u2026'));
    } else {
      summary.appendChild(document.createTextNode(thoughtLabel(entry)));
    }
    details.appendChild(summary);
    var body = NS.dom.el('div', 'thought-body');
    if (entry.streaming) {
      applyThoughtBody(body, entry);
    } else {
      lazyThoughts.set(body, entry.id);
    }
    details.addEventListener('toggle', function () {
      if (details.open) { materializeThoughtBody(body); }
    });
    details.appendChild(body);
    return details;
  }

  /**
   * [CUSTOM- The reasoning body: same markdown round-trip as an
   * assistant bubble (extension-side SafeMarkdown, client-side sanitize), so the
   * agent's backticks and '- ' list markers stop showing up as literal text.
   *
   * Falls back to the raw text while the block is streaming, and when html has not
   * arrived yet - which is also what makes a stored snapshot without html render.
   */
  function applyThoughtBody(body, entry) {
    if (applyStreamBody(body, entry)) { body.className = 'thought-body md'; return; }
    preserveCompletedStream(body, entry);
    streamDom.delete(body);
    var hasHtml = entry.html !== undefined && entry.html !== null && entry.html !== '';
    if (hasHtml) {
      // The bubble is now HTML: any text node we were appending to is gone, so the
      // delta bookkeeping must go with it (same rule as applyAssistant).
      delete tails[entry.id];
      body.className = 'thought-body md';
      if (renderedProseHtml.get(body) !== entry.html) {
        NS.dom.setSanitizedHtml(body, entry.html);
        NS.links.decorateScrollables(body);
        renderedProseHtml.set(body, entry.html);
      }
      return;
    }
    renderedProseHtml.delete(body);
    body.className = 'thought-body';
    setStreamingText(body, entry.id, entry.text || '');
  }

  // [CUSTOM- The official Claude plugin's compact row: a collapsed details
  // block, muted and italic, with the summary markdown inside. It is its own
  // record kind - not a tool card and not a user message.
  function compactLabel(entry) {
    var parts = ['Compacted chat'];
    if (entry.trigger === 'manual' || entry.trigger === 'auto') { parts.push(entry.trigger); }
    if (typeof entry.preTokens === 'number' && isFinite(entry.preTokens)) {
      parts.push(Math.round(entry.preTokens / 1000) + 'k tokens freed');
    }
    return parts.join(' \\u00b7 ');
  }

  function applyCompactBody(body, entry) {
    var hasHtml = entry.html !== undefined && entry.html !== null && entry.html !== '';
    if (hasHtml) {
      body.className = 'compact-body md';
      if (renderedProseHtml.get(body) !== entry.html) {
        NS.dom.setSanitizedHtml(body, entry.html);
        NS.links.decorateScrollables(body);
        renderedProseHtml.set(body, entry.html);
      }
      return;
    }
    renderedProseHtml.delete(body);
    body.className = 'compact-body';
    body.textContent = entry.text || (entry.error ? '' : 'Conversation was compacted to free up context.');
  }

  function buildCompact(entry) {
    var wrap = NS.dom.el('div', 'entry entry-compact');
    var details = document.createElement('details');
    details.className = 'compact';
    var summary = document.createElement('summary');
    summary.className = 'compact-summary';
    summary.appendChild(foldCaret());
    summary.appendChild(NS.dom.el('span', 'compact-label', compactLabel(entry)));
    details.appendChild(summary);
    var body = NS.dom.el('div', 'compact-body');
    applyCompactBody(body, entry);
    details.appendChild(body);
    if (entry.error) { details.appendChild(NS.dom.el('div', 'compact-error', entry.error)); }
    wrap.appendChild(details);
    return wrap;
  }

  function patchCompact(node, entry) {
    var details = node.querySelector('.compact');
    if (!details) { return; }
    var label = details.querySelector('.compact-label');
    var nextLabel = compactLabel(entry);
    if (label && label.textContent !== nextLabel) { label.textContent = nextLabel; }
    var body = details.querySelector('.compact-body');
    if (body) { applyCompactBody(body, entry); }
    var oldError = details.querySelector('.compact-error');
    if (entry.error) {
      if (oldError) { oldError.textContent = entry.error; }
      else { details.appendChild(NS.dom.el('div', 'compact-error', entry.error)); }
    } else if (oldError && oldError.parentNode) {
      oldError.parentNode.removeChild(oldError);
    }
  }

  /**
   * [CUSTOM- Markdown bookkeeping for a record that renders through
   * the round-trip. Shared by the assistant and thought branches because they need
   * the same two rules:
   * · html arrived -> stop asking for it (otherwise every later patch re-renders);
   * · the record settled WITHOUT html -> ask now. The finalize patch carries only
   * { streaming, elapsedMs }, so a check that looked at 'html' alone would never
   * ask for a thought's markdown at all.
   */
  function trackMarkdown(entryId, entry, changes) {
    if (entry.streaming && entry.text && !entry.html) {
      pending[entryId] = entry.text;
      scheduleStreamMarkdown();
      return;
    }
    if (entry.html) { delete streamFrames[entryId]; }
    // [CUSTOM- 只有"渲染的就是当前这段文本"的回填才算数（asked 没记录时按
    // 老规矩照收：那说明 html 不是这条请求要回来的）。旧文本的回填既不该落到正文上，
    // 也不该把我们新排的请求顶掉。
    var hasHtml = changes.html !== undefined && changes.html !== null;
    var fresh = hasHtml && (asked[entryId] === undefined || asked[entryId] === entry.text);
    if (fresh) {
      delete pending[entryId];
      delete asked[entryId];
      return;
    }
    // 过期回填（或压根没有回填）：把那次请求**清掉**。留着它（它问的是一段已经不存在的
    // 文本）会让下面那条自愈判据永远不成立 —— 记录停在原文，谁也不再来要一次。
    delete pending[entryId];
    // [CUSTOM- 已经有 html 就不要再问：定稿的 revise 不带 html 键，而正文在回放/流式期间
    // 往往已经渲染过。旧写法只判 streaming，于是 391 条**同时定稿**时会一条一条再问一遍
    // （每条还同步 flush 一次），正是"最后一条永远轮不到"的放大器。
    // [CUSTOM- 用 scheduleMarkdown 而不是 flushPending：一次 finalize 批次可能有几百条，
    // 每条同步发一次请求 = 几百次整批往返。合到下一帧只发一次。
    if ((entry.kind === 'compact' || entry.streaming === false) && entry.text && !entry.html) {
      // [CUSTOM- 定稿是一次天然的**重试点**：万一上次请求被宿主静默丢掉（未知会话 /
      // 单项异常），在飞记录会把它永远按住。这里清掉再排一次，重试次数被"每条记录
      // 定稿一次"天然限制住，不会打转。
      delete inFlight[entryId];
      asked[entryId] = entry.text;
      pending[entryId] = entry.text;
      scheduleMarkdown();
    }
  }

  /**
   * [CUSTOM- A multi-line USER message folds like a thought block.
   *
   * The first line lives in the <summary> and the REST live in the body - the
   * whole text is deliberately NOT repeated, which would show it twice while
   * expanded.
   *
   * A single-line message folds too, with an EMPTY body: the caret is the same on every
   * message ( - the affordance used to be hidden for one-liners, and a
   * hidden control per message is what the reader reported), while the thing that used to
   * gate it - "is there anything to hide" - now gates only the pinned bar's shrink button.
   *
   * Open by default: a message the user just sent must not appear hidden.
   *
   * [CUSTOM- The body is an INLINE span, so expanding continues the
   * same text flow: the split point is an implementation detail and must not show
   * up as an extra line break.
   *
   * [CUSTOM- The judgement is no longer "is there a \\n / is the text
   * longer than N chars". Both of those are PROXIES for "does it look multi-line",
   * and a proxy is blind to the case the user reported twice: a message with no
   * newline anywhere (shorter than any threshold) that wraps to three lines in a
   * narrow sidebar. Pitfalls #25, one round later.
   *
   * So the direct signal is used instead: the folded structure is built FIRST
   * (caret and icon present - they take horizontal room, and building them later
   * would measure a different width than the one that renders), inserted, and then
   * MEASURED. If it turns out to occupy one line, it is reverted to a plain bubble.
   */
  function buildUserBubble(entry) {
    var details = document.createElement('details');
    details.className = 'user-fold';
    // [CUSTOM- 折叠状态来自共用存储（不再是写死的 true）：重建/切回会话时才记得住。
    details.open = !userCollapsed(entry.id);
    // [CUSTOM- toggle **不冒泡**，所以只能逐节点挂；这里是唯一造 user-fold 的地方
    //（settleUserFold 复用同一个节点、不重建），漏掉它就等于两边静默不同步。
    details.addEventListener('toggle', function () { setUserCollapsed(entry.id, !details.open); });
    var summary = NS.dom.el('summary', 'bubble');
    // Caret before the label, so the prepended icon lands leftmost (see foldCaret).
    summary.appendChild(foldCaret());
    // [CUSTOM- 图片 chip 进 bubble，**在 caret 之后、正文之前**。
    var attachments = entry.attachments || [];
    for (var i = 0; i < attachments.length; i++) {
      summary.appendChild(NS.toolCallView.renderContentItem(
        { type: 'content', block: attachments[i] }, 'a' + i, entry.id));
    }
    // [CUSTOM- 正文从**第二行**开始：caret 与图标放在第一行，
    // 正文包一个 .bubble-body（display:block）撑出新行。
    var body = NS.dom.el('span', 'bubble-body');
    body.appendChild(document.createTextNode(entry.text || ''));
    summary.appendChild(body);
    // [CUSTOM- 正文不触发折叠（用户 2026-10-09 报："点击任意位置都折叠，
    // 没法框选文字内容"）。正文（.bubble-body）在 <summary> 里 —— 这是折叠态"首行预览"的
    // 要求（064/108：折叠后 summary 占恰好一行并省略号截断）—— 而原生 <details> 的规矩是
    // "点 summary 就切换"，于是在正文里划选 == 点它，读者刚要选的内容反被折起来。
    // 助手气泡（114）靠"正文不在 summary 里"绕开了这件事；用户气泡的预览必须留在 summary
    // 里，就在这层把**正文那一片**从切换区里摘出去（对 summary 的 click 做 preventDefault
    // 能拦掉原生的开合）：
    // · 展开态：正文区一切点击都不折叠 —— 可自由框选；
    // · 折叠态：整行（含那一行预览）仍是切换区 —— "第一行就是全部"的形态，用户要求它能点；
    // · 手里已有选区（从正文一路拖到行尾空白再松手，同样算划选）：一律不折叠。
    summary.addEventListener('click', function (event) {
      var target = event.target;
      var inBody = !!(target && target.closest && target.closest('.bubble-body'));
      var selection = window.getSelection ? window.getSelection() : null;
      var hasSelection = !!(selection && String(selection.toString() || '').length > 0);
      if ((inBody && details.open) || hasSelection) { event.preventDefault(); }
    });
    details.appendChild(summary);
    return details;
  }

  /** The text node of a summary, inside the .bubble-body wrapper. */
  function textNodeOf(host) {
    if (!host) { return null; }
    // [CUSTOM- 正文被包进了 .bubble-body，图标/caret/图片 chip 都在外面。
    var body = host.querySelector ? host.querySelector('.bubble-body') : null;
    var scope = body || host;
    for (var i = 0; i < scope.childNodes.length; i++) {
      if (scope.childNodes[i].nodeType === 3) { return scope.childNodes[i]; }
    }
    return null;
  }

  /**
   * Line boxes covered by text[0..len) of this text node, or 0 when unmeasurable
   * (no createRange, or the node has no layout yet - a hidden panel reports height
   * 0 for everything).
   *
   * A range ending exactly at a line boundary can report an extra zero-height rect
   * on the following line. Counting those would make every prefix look like it
   * spilled onto two lines, which is why they are filtered rather than counted.
   */
  function rangeLines(textNode, len) {
    if (!textNode || !document.createRange) { return 0; }
    var range;
    try {
      range = document.createRange();
      range.setStart(textNode, 0);
      range.setEnd(textNode, len);
    } catch (e) { return 0; }
    var rects = range.getClientRects ? range.getClientRects() : null;
    if (!rects) { return 0; }
    var lines = 0;
    for (var i = 0; i < rects.length; i++) {
      if (rects[i].height > 0) { lines++; }
    }
    return lines;
  }

  /** Longest prefix of the text that still sits on ONE rendered line (or -1). */
  function firstLineEnd(textNode, text) {
    // Every probe walks the whole text node, so a pathological 64KB message (the
    // store's per-entry clamp) is not worth probing: let the caller fall back.
    if (text.length > FOLD_MEASURE_LIMIT) { return -1; }
    var lo = 1;
    var hi = text.length;
    var best = -1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (rangeLines(textNode, mid) <= 1) { best = mid; lo = mid + 1; }
      else { hi = mid - 1; }
    }
    return best;
  }

  /** Pull a measured split back to a word boundary (and off a surrogate pair). */
  function tidySplit(text, split) {
    if (split <= 0) { return 0; }
    if (split >= text.length) { return 0; }
    var space = text.lastIndexOf(' ', split);
    if (space > split / 2) { split = space + 1; }
    // Never cut a surrogate pair in half: the two halves would render as two
    // replacement glyphs once summary and body are separate nodes.
    var code = text.charCodeAt(split - 1);
    if (code >= 0xd800 && code <= 0xdbff) { split--; }
    return split;
  }

  /** A logical line break with something visible after it: multi-line by definition. */
  function newlineSplit(text) {
    var nl = text.indexOf('\\n');
    if (nl < 0) { return null; }
    if (NS.toolCallView.isBlank(text.slice(nl + 1))) { return null; }
    return { split: nl, drop: 1 };
  }

  /** Roughly one panel width worth of text (fallback only, see planFold). */
  var FOLD_PREVIEW_CHARS = 160;
  /** Above this length the layout probe is skipped in favour of the fallback. */
  var FOLD_MEASURE_LIMIT = 2000;
  /** [CUSTOM- Cap on the collapsed preview of an assistant message (DOM size). */
  var ASSISTANT_PREVIEW_CHARS = 240;

  /** [CUSTOM- The old proxy judgement, kept for the unmeasurable case. */
  function heuristicFold(text) {
    var hard = newlineSplit(text);
    if (hard) { return hard; }
    if (text.length <= FOLD_PREVIEW_CHARS) { return null; }
    // Prefer a word boundary: the expanded body continues from here, so cutting a
    // word in half would be visible once it is expanded.
    var head = text.slice(0, FOLD_PREVIEW_CHARS);
    var space = head.lastIndexOf(' ');
    return { split: space > FOLD_PREVIEW_CHARS / 2 ? space + 1 : FOLD_PREVIEW_CHARS, drop: 0 };
  }

  /**
   * [CUSTOM- Where to fold this message, plus whether the answer came
   * from a real measurement.
   *
   * 'drop' is the number of characters AT the split that belong to neither half.
   * It is 1 when the split lands on a line break: the boundary between <summary>
   * and the body already renders as a line break, so keeping the '\\n' as well
   * would add one blank line the moment the block is expanded.
   *
   * Order: a logical break wins (exact, and no measurement can improve on it), then
   * the measured line count, then - only when nothing can be measured - the old
   * proxy, flagged so the caller can re-decide later.
   */
  function planFold(textNode, text) {
    var hard = newlineSplit(text);
    if (hard) { return { plan: hard, measured: true }; }
    if (textNode) {
      var total = rangeLines(textNode, text.length);
      if (total > 0) {
        // [CUSTOM- It fits on ONE line: the whole text stays in the
        // summary and nothing goes to the body. The caret is kept anyway - every
        // message now has the same affordance (the user asked for it), and for a
        // message that wraps at a narrower width collapsing is a real action: the
        // collapsed summary does not wrap. tidySplit() cannot express this case,
        // because it answers 0 for "split at the very end".
        if (total <= 1) { return { plan: { split: text.length, drop: 0 }, measured: true }; }
        var tidied = tidySplit(text, firstLineEnd(textNode, text));
        if (tidied > 0) { return { plan: { split: tidied, drop: 0 }, measured: true }; }
      }
    }
    return { plan: heuristicFold(text), measured: false };
  }

  /** Replace a folded record with a plain bubble (measured as one line after all). */
  function unfoldUser(wrapper, details, text) {
    var bubble = NS.dom.el('div', 'bubble');
    // [CUSTOM- 单行也一样：正文包 .bubble-body、图片 chip 跟着走。
    var body = NS.dom.el('span', 'bubble-body');
    body.appendChild(document.createTextNode(text));
    bubble.appendChild(body);
    var summary = details.querySelector('summary');
    putIcon(bubble, summary ? takeIcon(summary) : null);
    if (summary) {
      var chips = summary.querySelectorAll('.content-image-chip');
      for (var i = 0; i < chips.length; i++) {
        bubble.insertBefore(chips[i], body);
      }
    }
    if (details.parentNode === wrapper) {
      wrapper.insertBefore(bubble, details);
      wrapper.removeChild(details);
    }
  }

  /**
   * [CUSTOM- Decide and apply one user record's fold. MUST run after
   * the record is in the DOM: the decision is a measurement.
   *
   * Idempotent, and safe to call again: it restores the pristine text into the
   * summary before re-deciding, so the re-decide path (resolvePendingFolds) sees
   * the same input the first pass did.
   */
  function settleUserFold(wrapper, entry) {
    if (!wrapper || !wrapper.querySelector) { return; }
    var text = entry.text || '';
    var details = wrapper.querySelector('details.user-fold');
    var summary = details ? details.querySelector('summary') : null;
    var textNode = summary ? textNodeOf(summary) : null;
    if (!details || !textNode) {
      // First pass: the caller put a plain bubble (or nothing) here.
      details = buildUserBubble(entry);
      // NOT firstElementChild: place() prepends the .rec-time stamp, so that would
      // be the timestamp span and this would DELETE it. Ask for the bubble instead —
      // the same trap the test helper hit ().
      var previous = wrapper.querySelector('.bubble, details.user-fold');
      if (previous) {
        putIcon(details.querySelector('summary'), takeIcon(previous));
        wrapper.removeChild(previous);
      }
      wrapper.appendChild(details);
      summary = details.querySelector('summary');
      textNode = summary ? textNodeOf(summary) : null;
    } else {
      var body = details.querySelector('.fold-body');
      if (body) { details.removeChild(body); }
      textNode.data = text;
    }
    var decided = planFold(textNode, text);
    // 'heuristic' is a promise to try again once the panel has a real size; see
    // resolvePendingFolds. 'done' means the answer came from layout and is final.
    wrapper.setAttribute('data-fold', decided.measured ? 'done' : 'heuristic');
    if (!decided.measured) { pendingFolds[entry.id] = wrapper; }
    if (!decided.plan) {
      unfoldUser(wrapper, details, text);
      return;
    }
    if (textNode) { textNode.data = text.slice(0, decided.plan.split); }
    // [CUSTOM- An empty remainder gets NO .fold-body element: the element
    // means "there is hidden text behind this caret", and the pinned bar's shrink button
    // is gated on its presence (a control that does nothing is worse than none).
    var rest = text.slice(decided.plan.split + decided.plan.drop);
    if (rest) { details.appendChild(NS.dom.el('span', 'fold-body', rest)); }
  }

  /**
   * [CUSTOM- Re-decide the records whose fold came from the fallback
   * proxy because they were hydrated while the panel had no layout (background
   * editor group, webview not yet revealed). Called by the rail's ResizeObserver -
   * which observes exactly the event we are waiting for (a record getting a real
   * size) - and one-shot per record: a measured answer is final.
   */
  function resolvePendingFolds() {
    for (var id in pendingFolds) {
      if (!Object.prototype.hasOwnProperty.call(pendingFolds, id)) { continue; }
      var node = pendingFolds[id];
      var entry = objects[id];
      if (!node || !node.parentNode || !entry) { delete pendingFolds[id]; continue; }
      var box = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if (!box || box.height === 0) { continue; }
      delete pendingFolds[id];
      settleUserFold(node, entry);
    }
  }

  function thoughtLabel(entry) {
    var seconds = Math.max(0, Math.round((entry.elapsedMs || 0) / 1000));
    return seconds > 0 ? 'Thought for ' + seconds + 's' : 'Thought';
  }

  function buildPlan(entry) {
    var wrap = NS.dom.el('div', 'plan');
    wrap.appendChild(NS.dom.el('div', 'plan-title', 'Plan'));
    var entries = entry.entries || [];
    for (var i = 0; i < entries.length; i++) {
      var item = entries[i];
      var mark = item.status === 'completed' ? '\\u2713' : (item.status === 'in_progress' ? '\\u25d0' : '\\u25cb');
      var row = NS.dom.el('div', 'plan-row ' + (item.status || 'pending'));
      row.appendChild(NS.dom.el('span', 'plan-mark', mark));
      row.appendChild(NS.dom.el('span', 'plan-text', item.content || ''));
      wrap.appendChild(row);
    }
    return wrap;
  }

  /** Non-text message content (image / resource / …) in its own entry. */
  function buildContent(entry) {
    var wrap = NS.dom.el('div', 'entry entry-content');
    var blocks = entry.blocks || [];
    var rendered = 0;
    for (var i = 0; i < blocks.length; i++) {
      // [CUSTOM- Blank text blocks are invisible: rendering them
      // left a bare strip behind (the extension now filters them out, this is
      // the backstop for snapshots that already contain one).
      if (blocks[i] && blocks[i].type === 'text' && NS.toolCallView.isBlank(blocks[i].text)) { continue; }
      wrap.appendChild(NS.toolCallView.renderContentItem(
        { type: 'content', block: blocks[i] }, 'c' + i, entry.id));
      rendered++;
    }
    if (rendered === 0) {
      wrap.appendChild(NS.dom.el('div', 'tool-text', '(empty content)'));
    }
    return wrap;
  }

  // [CUSTOM- sub-agent 子会话卡（ACP draft subagent_update）。子会话**自己的输出内联在父
  // 会话里**（宿主把子会话别名回父会话再渲染），所以卡片只承担身份、工作状态与取消 —— 不做
  // 折叠、也不重复那份输出。
  var SUBAGENT_STATE_LABEL = {
    running: 'Running',
    idle: 'Idle',
    requires_action: 'Needs input'
  };

  function subagentTitle(entry) {
    return 'Sub-agent · ' + (entry.title || 'unnamed');
  }

  /** The card is cancellable only while it is actually working and the agent allows it. */
  function subagentCancelHidden(entry) {
    return !entry.canCancel || entry.state === 'idle' || entry.state === 'unknown';
  }

  function subagentCancelBtn(entry) {
    var btn = NS.dom.el('button', 'subagent-cancel', 'Cancel');
    btn.type = 'button';
    btn.hidden = subagentCancelHidden(entry);
    btn.addEventListener('click', function (event) {
      // The card sits in the transcript: without this the click would also hit the record.
      event.preventDefault();
      event.stopPropagation();
      // postForSession：会话作用域消息，裸 post 不带 sessionId 会被宿主的守卫丢掉。
      NS.bridge.postForSession({ type: 'cancelSubagent', subagentSessionId: entry.subagentSessionId });
    });
    return btn;
  }

  function buildSubagent(entry) {
    var card = NS.dom.el('div', 'subagent');
    var head = NS.dom.el('div', 'subagent-head');
    head.appendChild(NS.dom.el('span', 'subagent-title', subagentTitle(entry)));
    var state = NS.dom.el('span', 'subagent-state',
      SUBAGENT_STATE_LABEL[entry.state] || entry.state || 'Unknown');
    state.setAttribute('data-state', entry.state || 'unknown');
    head.appendChild(state);
    head.appendChild(subagentCancelBtn(entry));
    card.appendChild(head);
    if (entry.description) { card.appendChild(NS.dom.el('div', 'subagent-desc', entry.description)); }
    return card;
  }

  function patchSubagent(node, entry) {
    var card = node.querySelector('.subagent');
    if (!card) { return; }
    var title = card.querySelector('.subagent-title');
    if (title) { title.textContent = subagentTitle(entry); }
    var state = card.querySelector('.subagent-state');
    if (state) {
      state.textContent = SUBAGENT_STATE_LABEL[entry.state] || entry.state || 'Unknown';
      state.setAttribute('data-state', entry.state || 'unknown');
    }
    var cancel = card.querySelector('.subagent-cancel');
    if (cancel) { cancel.hidden = subagentCancelHidden(entry); }
    var desc = card.querySelector('.subagent-desc');
    if (entry.description && desc) { desc.textContent = entry.description; }
    else if (entry.description) { card.appendChild(NS.dom.el('div', 'subagent-desc', entry.description)); }
  }

  function build(entry) {
    if (entry.kind === 'user') {
      var userEntry = NS.dom.el('div', 'entry entry-user');
      userEntry.appendChild(buildUserBubble(entry));
      return userEntry;
    }
    if (entry.kind === 'assistant') {
      // [CUSTOM- Foldable, like a user message (see buildAssistantFold).
      var aEntry = NS.dom.el('div', 'entry entry-assistant');
      aEntry.appendChild(buildAssistantFold(entry));
      return aEntry;
    }
    if (entry.kind === 'thought') { return buildThought(entry); }
    if (entry.kind === 'compact') { return buildCompact(entry); }
    if (entry.kind === 'plan') { return buildPlan(entry); }
    if (entry.kind === 'content') { return buildContent(entry); }
    // [CUSTOM- Permission card (panel-side replacement for the
    // window-level QuickPick).
    if (entry.kind === 'permission') {
      var permWrap = NS.dom.el('div', 'entry entry-permission');
      permWrap.appendChild(NS.permissionView.render(entry.permission || {}));
      return permWrap;
    }
    // Form card (ACP elicitation / AskUserQuestion).
    if (entry.kind === 'elicitation') {
      var elicWrap = NS.dom.el('div', 'entry entry-elicitation');
      elicWrap.appendChild(NS.elicitationView.render(entry.elicitation || {}));
      return elicWrap;
    }
    if (entry.kind === 'notice') {
      return NS.dom.el('div', 'entry entry-notice ' + entry.level, entry.text);
    }
    if (entry.kind === 'subagent') {
      var subWrap = NS.dom.el('div', 'entry entry-subagent');
      subWrap.appendChild(buildSubagent(entry));
      return subWrap;
    }
    if (entry.kind === 'tool') {
      var placeholder = NS.dom.el('div', 'tool');
      placeholder.setAttribute('data-tool-id', entry.toolCallId);
      return placeholder;
    }
    return NS.dom.el('div', 'entry');
  }

  // [CUSTOM- The type icon lives INSIDE the content host, so every
  // rewrite of that host (streaming text, markdown html) has to put it back.
  // Keeping it here avoids restructuring any entry's layout.
  function takeIcon(host) {
    var icon = host.querySelector('.rec-icon');
    if (icon && icon.parentNode) { icon.parentNode.removeChild(icon); }
    return icon;
  }

  function putIcon(host, icon) {
    if (icon) { host.insertBefore(icon, host.firstChild); }
  }

  /**
   * [CUSTOM- An assistant message folds like a user message: the same real
   * caret, the same "collapsed means one visible line", and OPEN by default - an answer
   * that just arrived must not be hidden.
   *
   * One thing is deliberately NOT the same: the content is not INSIDE the <summary>.
   * A user bubble holds inert text, so its whole line can be the click target. This
   * content is markdown HTML (links, code Copy buttons, image chips) and, worse,
   * selecting text inside a <summary> IS a click on it - a reader highlighting an
   * answer would collapse it. So the summary stays a small header row ([icon][caret])
   * and the body is its sibling.
   *
   * The collapse itself is a CSS line clamp, not a measured text split: a character
   * offset means nothing inside rendered markdown (paragraphs, code blocks, tables),
   * and a preview copy of the first line would put that text in the DOM twice.
   */
  function buildAssistantFold(entry) {
    var details = document.createElement('details');
    details.className = 'msg-fold';
    details.open = true;
    var summary = NS.dom.el('summary', 'msg-head');
    // Caret before the label, so the prepended icon lands leftmost (see foldCaret).
    summary.appendChild(foldCaret());
    // [CUSTOM- The FIRST LINE, for the collapsed state only (CSS hides it while
    // the record is open). It has to live in the summary: a closed <details> hides every
    // child but the summary by itself, and that hiding is NOT overridable by author CSS -
    // 115 tried a display override on the body and the body stayed invisible.
    summary.appendChild(NS.dom.el('span', 'msg-preview'));
    details.appendChild(summary);
    var body = NS.dom.el('div', 'bubble-body');
    // Appended BEFORE applyAssistant: the preview is refreshed from inside it, and that
    // lookup needs the body in its tree (see refreshPreview).
    details.appendChild(body);
    applyAssistant(body, entry, details);
    return details;
  }

  /**
   * [CUSTOM- Keep the collapsed preview in step with the body.
   *
   * Runs at the end of applyAssistant - the ONLY place the body's content changes (first
   * paint and every patch), so there is exactly one sync point.
   *
   * The text comes from the RENDERED body, not from entry.text: a markdown heading would
   * otherwise preview as "## ...". The first ELEMENT child is used when there is one (that is
   * the first block of rendered markdown); plain streaming text has none, so it falls back to
   * the whole text node. One line, capped - the element is a one-line glimpse, and a copy of
   * a 64KB message would otherwise sit in the DOM a second time.
   */
  function refreshPreview(record, body, rawText) {
    var preview = record && record.querySelector ? record.querySelector('.msg-preview') : null;
    if (!preview) { return; }
    var first = body.firstElementChild;
    // Streaming previews only need 240 chars; do not read the accumulated DOM text.
    var text = rawText !== undefined ? String(rawText).slice(0, ASSISTANT_PREVIEW_CHARS)
      : String((first && first.textContent) || body.textContent || '');
    var nl = text.indexOf('\\n');
    if (nl >= 0) { text = text.slice(0, nl); }
    if (text.length > ASSISTANT_PREVIEW_CHARS) { text = text.slice(0, ASSISTANT_PREVIEW_CHARS); }
    var nextPreview = text.trim();
    if (preview.textContent !== nextPreview) { preview.textContent = nextPreview; }
  }

  function applyAssistant(body, entry, record) {
    if (applyStreamBody(body, entry)) {
      body.className = 'bubble-body md';
      refreshPreview(record, body, entry.text || '');
      return;
    }
    preserveCompletedStream(body, entry);
    streamDom.delete(body);
    // [CUSTOM- An EMPTY html string is not a rendered message.
    // markdown.render() can return '' (blank-ish input), and treating that as
    // "we have HTML" turned the bubble into an empty bordered box - one of the
    // two shapes the "blank bars" report showed. Fall back to the raw text.
    var hasHtml = entry.html !== undefined && entry.html !== null && entry.html !== '';
    if (hasHtml) {
      // The host becomes sanitized HTML: any text node we were appending to is gone,
      // so the delta bookkeeping must go with it.
      delete tails[entry.id];
      // [CUSTOM- No takeIcon/putIcon dance here any more: the type icon
      // lives in the summary now (icons.attach targets .msg-head), so rewriting the
      // body cannot touch it in the first place.
      body.className = 'bubble-body md';
      // Finalize / elapsed-time patches frequently carry the same HTML. Preserve its
      // DOM (selection, code-copy controls, scroll offsets), rather than sanitize twice.
      if (renderedProseHtml.get(body) !== entry.html) {
        NS.dom.setSanitizedHtml(body, entry.html);
        NS.links.decorateScrollables(body);
        renderedProseHtml.set(body, entry.html);
        refreshPreview(record, body);
      }
      refreshPreview(record, body);
      return;
    }
    renderedProseHtml.delete(body);
    body.className = 'bubble-body';
    setStreamingText(body, entry.id, entry.text || '');
    refreshPreview(record, body, entry.text || '');
  }

  /**
   * [CUSTOM- Streaming text is monotonic, so a new chunk is almost
   * always "the old string plus a suffix". Re-assigning textContent each time
   * rewrites the whole accumulated reply (O(n^2) per reply) and re-creates the
   * text node. Appending only the suffix keeps it O(delta).
   *
   * Falls back to a full replace whenever the prefix relation does not hold:
   * · no previous text node (first paint / hydrate / reset / after HTML)
   * · not a prefix - e.g. the 64KB clamp rewrites the trailing marker
   * · the host element was replaced (plan/content rebuilds swap nodes)
   */
  function setStreamingText(host, entryId, next) {
    var tail = tails[entryId];
    if (tail && tail.node.parentNode === host && next.length >= tail.text.length
      && next.indexOf(tail.text) === 0) {
      var delta = next.slice(tail.text.length);
      if (delta.length > 0) { tail.node.appendData(delta); }
      tail.text = next;
      return;
    }
    delete tails[entryId];
    var icon = takeIcon(host);
    host.textContent = next;
    putIcon(host, icon);
    // Remember the node we just created so the next chunk can extend it. It is
    // the LAST child now (the icon, when present, sits in front of it).
    var first = host.lastChild;
    if (first && first.nodeType === 3) { tails[entryId] = { text: next, node: first }; }
  }

  /**
   * [CUSTOM- A tool entry without its view model used to render as
   * a bare tool box — an empty shell that updateTool could never repair (it only
   * patches the status / title / body, none of which exist in a shell). That is
   * what "the tool call isn't displayed" looked like.
   *
   * Two things happen here instead: a minimal but *real* card is built from the
   * entry's own id (so it never renders blank), and the extension is asked once
   * for the actual view model — which then arrives as a toolUpdate and patches
   * this card through the normal path.
   */
  function placeholderToolView(entry) {
    if (!requestedViews[entry.id]) {
      requestedViews[entry.id] = true;
      console.warn('[vac] tool entry without toolView, requesting it:', entry.id, entry.toolCallId);
      NS.bridge.postForSession({ type: 'needToolView', entryId: entry.id, toolCallId: entry.toolCallId });
    }
    return {
      toolCallId: entry.toolCallId,
      title: entry.toolCallId,
      kind: 'other',
      status: 'pending',
      command: null,
      locations: [],
      items: []
    };
  }

  /**
   * [CUSTOM- Let the rail observe this record for layout changes.
   *
   * Called from every place that puts a node into #messages or replaces one: the
   * two creation sites (hydrate / append) and the four rebuild-in-place sites
   * (append's shell -> card, patch's plan, patch's content, updateTool). A missed
   * call is invisible — that record's rail dot simply stops moving after the next
   * unfold, which is the bug this exists to fix. Must run AFTER the node is in the
   * DOM: observing a detached node measures 0 and would park its dot at the top.
   */
  function watchNode(node) {
    if (node && NS.rail && NS.rail.watch) { NS.rail.watch(node); }
  }

  function syncNodeMetadata(node, entry) {
    node.setAttribute('data-kind', entry.kind);
    node.setAttribute('data-entry-id', entry.id);
    node.setAttribute('data-streaming', entry.streaming ? 'true' : 'false');
    if (entry.kind === 'assistant' || entry.kind === 'thought' || entry.kind === 'tool') {
      node.setAttribute('data-render-window', 'true');
    }
    NS.icons.attach(node, entry);
  }

  // Tool entries have no 'streaming' field; their body is still growing until the call ends.
  function toolRunning(tool) {
    return !!tool && (tool.status === 'pending' || tool.status === 'in_progress');
  }

  function isStreamingEntry(entry, toolView) {
    if (entry && entry.kind === 'tool') { return toolRunning(toolView || entry.toolView); }
    return !!(entry && entry.streaming);
  }

  /** Mermaid renders only once the record has settled (or the tool call ended). */
  function decorateMermaid(node, streaming) {
    if (node && NS.mermaid && NS.mermaid.decorate) { NS.mermaid.decorate(node, !!streaming); }
  }

  function place(entry, toolView) {
    var node;
    if (entry.kind === 'tool') {
      node = NS.toolCallView.render(toolView || placeholderToolView(entry), entry.id, { lazy: true });
    } else {
      node = build(entry);
    }
    // [CUSTOM- The wall-clock stamp of every record. The element is
    // ALWAYS in the DOM; a class on #messages decides whether it is visible (the
    // same mechanism the sub-agent toggle uses), so flipping the toggle never has
    // to re-render anything. Hover shows the full timestamp regardless.
    if (entry.at) {
      // [CUSTOM- The stamp rides on the record's TITLE ROW instead of being a
      // block of its own. A tool card puts it inside .tool-head, after the elapsed time, so
      // the line reads "2.2s 11:57"; every other record floats it to the top-right corner
      // (see the .rec-time rules) — which is what "no longer takes a whole line" means.
      // [CUSTOM- 回退时刻（atIsElapsed）换格式 + 挂 elapsed 类换色，见 styles.ts。
      var elapsed = !!entry.atIsElapsed;
      var stamp = NS.dom.el('span', elapsed ? 'rec-time elapsed' : 'rec-time', clockLabel(entry.at, elapsed));
      // [CUSTOM- It goes in the record's TITLE ROW, which is the one part
      // that stays visible in every state: a collapsed details hides everything that is
      // not its summary, so a stamp placed beside the details would disappear exactly
      // when the reader turned Times on to look for it (a collapsed thought block was
      // doing just that).
      var toolHead = node.querySelector('.tool-head');
      var summary = toolHead ? null : node.querySelector('summary');
      if (toolHead) {
        // A tool card reads "2.2s 11:57" — appended, so the stamp follows the elapsed time.
        toolHead.appendChild(stamp);
      } else if (summary) {
        // Prepended inside the summary: absolute positioning makes its DOM order
        // irrelevant, and this keeps "the body is the summary's last child" true.
        summary.insertBefore(stamp, summary.firstChild);
      } else {
        node.insertBefore(stamp, node.firstChild);
      }
      node.title = fullStamp(entry.at, elapsed);
    }
    syncNodeMetadata(node, entry);
    if (entry.kind === 'tool') {
      node.setAttribute('data-streaming', toolRunning(toolView || entry.toolView) ? 'true' : 'false');
    }
    objects[entry.id] = entry;
    nodes[entry.id] = node;
    order.push(entry.id);
    // [CUSTOM- 内容变了：置顶条的缓存该重建了（见 contentVersion 的注释）。
    contentVersion++;
    // [CUSTOM- The one place entries are added, so the one place
    // the outline's anchor count can change.
    if (entry.kind === 'user') { userCount++; }
    if (entry.kind === 'user' || entry.kind === 'assistant') { messageCount++; }
    // [CUSTOM- ...and the one place the streaming count can grow.
    if (entry.streaming) { streamingCount++; }
    refreshBusy();
    markPending(entry);
    return node;
  }

  /** Render a full snapshot (session switch, boot). */
  /**
   * [CUSTOM- 由 boot 用**当前消息自带的** sessionId 校正会话身份。
   *
   * reset() 有意把 sessionId 清空（见那里的注释：旧的 id 会把下一批 markdown 打上前一个会话的
   * 标签），但**只有 hydrate（快照路径）会把它设回来** —— 于是"重开面板 / 切会话之后新到的记录"
   * 这段时间里它一直是 null，markdown 请求于是带着 null 发出去，宿主 verifySession 不认、**静默
   * 丢弃**。实测 Output 的原话：
   * chat-panel: dropped markdown item <id>:2:2 (unknown session null)
   * 表现就是"最后一条只显示原文、重开会话却正常"（重开走 hydrate，sessionId 有值）。
   * 每条带记录的消息本来就带 sessionId，用它校正最可靠；同值则什么都不做。
   */
  function setSessionId(next) {
    if (!next || next === sessionId) { return; }
    sessionId = next;
  }

  function hydrate(snapshot) {
    reset();
    if (!snapshot) { return; }
    sessionId = snapshot.sessionId;
    // [CUSTOM- 折叠状态按会话分桶 —— 快照路径自己就知道是哪个会话。
    setFoldSession(snapshot.sessionId);
    var entries = snapshot.entries || [];
    // [CUSTOM- User-message folds are decided by MEASUREMENT, so they
    // are settled once the whole snapshot is in the DOM - settling inside the loop
    // would force one layout per message while the appends keep re-dirtying it.
    // It is still synchronous: boot reads this container's geometry the moment
    // hydrate() returns (scroll restore + rail), so those heights must be final.
    var folds = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var node = place(entry, entry.toolView);
      messagesEl.appendChild(node);
      watchNode(node);
      decorateMermaid(node, isStreamingEntry(entry, entry.toolView));
      if (entry.kind === 'user') { folds.push({ node: node, entry: entry }); }
    }
    for (var f = 0; f < folds.length; f++) {
      settleUserFold(folds[f].node, folds[f].entry);
    }
    refreshGroupingSoon();
    // [CUSTOM- No unconditional toBottom() here: the scroll target
    // is now a decision (restore the remembered position vs. stick to bottom)
    // and it belongs to boot.applyFocus. Leaving it here made scroll memory
    // silently ineffective - every session switch landed at the bottom.
  }

  /**
   * Append — but be idempotent. The extension re-sends an entry it mutated in
   * place (streaming text lives in one entry), so a blind appendChild would
   * leave an orphaned node behind and duplicate the text.
   */
  function append(entry, toolView) {
    if (!messagesEl) { return; }
    if (objects[entry.id]) {
      if (entry.kind === 'tool' && toolView) {
        var existing = nodes[entry.id];
        if (existing && existing.parentNode && !existing.querySelector('.tool-head')) {
          // The card exists only as an empty shell (it was placed before its
          // view model was available). updateTool can only patch
          // .tool-status/.tool-title/.tool-body, so it can NEVER repair a shell
          // -- which is why a shell used to be permanent. Rebuild instead.
          var rebuilt = NS.toolCallView.render(toolView, entry.id, { lazy: true });
          objects[entry.id].toolView = toolView;
          syncNodeMetadata(rebuilt, objects[entry.id]);
          existing.parentNode.replaceChild(rebuilt, existing);
          nodes[entry.id] = rebuilt;
          watchNode(rebuilt);
          decorateMermaid(rebuilt, toolRunning(toolView));
          if (autoExpandOn) { expandEntry(rebuilt, 'tool'); }
          refreshGroupingSoon();
        } else {
          updateTool(entry.id, toolView);
        }
      } else {
        patch(entry.id, entry);
      }
      return;
    }
    var placed = place(entry, toolView);
    messagesEl.appendChild(placed);
    watchNode(placed);
    decorateMermaid(placed, isStreamingEntry(entry, toolView));
    // [CUSTOM- 自动展开：在 follow 之前改高度，视口按最终尺寸跟到底。
    if (autoExpandOn) { expandEntry(placed, entry.kind); }
    // [CUSTOM- The fold decision for a user message is a measurement.
    if (entry.kind === 'user') { settleUserFold(placed, entry); }
    if (entry.kind === 'tool') { refreshGroupingSoon(); }
    NS.scroll.follow();
  }

  function patch(entryId, changes) {
    var entry = objects[entryId];
    var node = nodes[entryId];
    if (!entry || !node || !changes) {
      // [CUSTOM- 这里原来是**静默返回** —— 宿主明明回了 html，只要这一侧找不到
      // entry/node 就当作没发生，界面上永远停在原文，而 Output 里一个字都没有。这条日志是
      // 定位"最后一条不渲染"的关键：有它说明回填到了客户端但落不了地，没它说明回填根本没到。
      console.warn('[vac] patch dropped: entry=' + !!entry + ' node=' + !!node
        + ' changes=' + !!changes + ' id=' + entryId);
      return;
    }

    // [CUSTOM- Capture before the copy: a streaming -> settled
    // transition is the moment to let assistive tech speak.
    var wasStreaming = !!entry.streaming;
    for (var i = 0; i < PATCH_KEYS.length; i++) {
      var key = PATCH_KEYS[i];
      if (Object.prototype.hasOwnProperty.call(changes, key)) { entry[key] = changes[key]; }
    }
    // [CUSTOM- 两条作废规则，都是宿主 store 已有的语义在客户端这侧的补课
    // （宿主那边合并时把 html 置回 undefined，但 undefined 过不了 JSON，客户端收不到这个信号）。
    // ① 回填只认领"针对当前文本"的那一份 —— 否则正文会被一份旧渲染覆盖回去；
    // ② 文本变了而这一版没带新 html ⇒ 手里的 html 已经作废，丢掉它，让正文跟着**文本**走
    // （流式期间显示原文，收尾时 trackMarkdown 会把完整文本要来重渲染）。
    // ① 回填只认领"针对当前文本"的那一份。只在**确知**它过时（问过、且问的不是这段文本）
    // 时丢弃 —— asked 没记录的情况（例如 html 来自快照）一律照收，别把正常的回填误伤。
    // [CUSTOM- 同一条 patch 里**带着文本**的 html 是宿主自己渲染的（回放预渲染 /
    // 快照补齐）：它渲染的就是那次给到的 text，没有"客户端问过哪一段"这回事，一律照收。
    // 这条通道存在的理由见宿主 prefillReplayMarkdown：请求→回填那条往返会静默断掉，
    // 而宿主手上有权威文本与渲染器，回放结束可以直接把记录补齐。
    if (changes.html !== undefined && changes.html !== null
      && changes.text === undefined
      && asked[entryId] !== undefined && asked[entryId] !== entry.text) {
      entry.html = undefined;
    }
    if (changes.text !== undefined && changes.html === undefined && entry.html !== undefined) {
      entry.html = undefined;
    }
    // [CUSTOM- 这份回填（哪怕是过期的）就是对"在飞的那次请求"的回答：清掉它，
    // 让 pending 里仍是当前文本的条目能在下一帧重新发问，而不是被去重逻辑永远按住。
    if (changes.html !== undefined && changes.html !== null) { delete inFlight[entryId]; }
    if (wasStreaming !== !!entry.streaming) {
      streamingCount += entry.streaming ? 1 : -1;
      if (streamingCount < 0) { streamingCount = 0; }
      refreshBusy();
    }

    if (entry.kind === 'assistant') {
      // [CUSTOM- The content host is the body INSIDE the fold, not the
      // record's bubble (which does not exist any more - the details carries the look).
      var bodyEl = node.querySelector('.bubble-body');
      if (bodyEl) { applyAssistant(bodyEl, entry, node); }
      trackMarkdown(entryId, entry, changes);
    } else if (entry.kind === 'thought') {
      var body = node.querySelector('.thought-body');
      var lazyThought = !!(body && lazyThoughts.has(body));
      var collapseThought = wasStreaming && entry.streaming === false && !wantsKind('thought');
      if (body && lazyThought && entry.streaming) {
        materializeThoughtBody(body);
        lazyThought = false;
      }
      if (body && !lazyThought && !collapseThought) {
        applyThoughtBody(body, entry);
        // [CUSTOM- Shared with the assistant branch: without it, the
        // finalize revise would re-render the raw text over the markdown that had
        // just arrived - the block would visibly revert to literal backticks at the
        // exact moment it settles.
        trackMarkdown(entryId, entry, changes);
      } else if (lazyThought || collapseThought) {
        delete pending[entryId];
        delete asked[entryId];
        delete inFlight[entryId];
      }
      var summary = node.querySelector('summary');
      if (summary && entry.streaming === false) {
        // [CUSTOM- Replace only the label, keep the decorations: this
        // rewrite (streaming -> "Thought for Ns") used to clear the whole summary,
        // which wiped the icon on every finalized block.
        // [CUSTOM- Keep **every element** child (icon, caret) and drop
        // only text + the streaming spinner. The previous version named the icon
        // explicitly, which would have silently wiped the caret added this round -
        // "keep the elements" cannot fall behind the way a name list does.
        var keep = [];
        for (var s = 0; s < summary.childNodes.length; s++) {
          var child = summary.childNodes[s];
          if (child.nodeType !== 1) { continue; }
          if (child.className === 'thought-spin') { continue; }
          keep.push(child);
        }
        NS.dom.clear(summary);
        for (var k = 0; k < keep.length; k++) { summary.appendChild(keep[k]); }
        summary.appendChild(document.createTextNode(thoughtLabel(entry)));
        // Auto-collapse: a finished reasoning block must stop occupying the
        // viewport. Its finalize fires exactly when the answer starts (or the
        // turn ends), which is precisely when the reader wants it out of the
        // way. The node itself IS the <details> element, so set .open on it.
        // [CUSTOM- 但用户开了「新输出自动展开」并勾了推理块时，这条折叠**不生效** ——
        // 那正是他要的相反语义（2026-10-21）。
        if (!wantsKind('thought') && wasStreaming) { node.open = false; }
        if (body && collapseThought && !lazyThought) {
          streamDom.delete(body);
          renderedProseHtml.delete(body);
          delete tails[entryId];
          NS.dom.clear(body);
          lazyThoughts.set(body, entryId);
        }
      }
    } else if (entry.kind === 'plan') {
      var rebuilt = buildPlan(entry);
      syncNodeMetadata(rebuilt, entry);
      node.parentNode.replaceChild(rebuilt, node);
      nodes[entryId] = rebuilt;
      watchNode(rebuilt);
    } else if (entry.kind === 'content') {
      var rebuiltContent = buildContent(entry);
      syncNodeMetadata(rebuiltContent, entry);
      node.parentNode.replaceChild(rebuiltContent, node);
      nodes[entryId] = rebuiltContent;
      watchNode(rebuiltContent);
    } else if (entry.kind === 'compact') {
      patchCompact(node, entry);
      // A text change clears the stored html; this re-requests the summary's
      // markdown (markPending also handles the initial append).
      trackMarkdown(entryId, entry, changes);
    } else if (entry.kind === 'elicitation') {
      // [CUSTOM- Patch the existing card in place, like the permission
      // card: the field the user is aiming at must not be replaced mid-answer.
      var elicCard = node.querySelector('.elic');
      if (elicCard) { NS.elicitationView.applyState(elicCard, entry.elicitation || {}); }
    } else if (entry.kind === 'permission') {
      // [CUSTOM- Patch the existing card in place (rather than
      // rebuilding) so the button the user is aiming at never moves/disappears
      // mid-click. The data-kind attribute is already on the wrapper.
      var card = node.querySelector('.perm');
      if (card) { NS.permissionView.applyState(card, entry.permission || {}); }
    } else if (entry.kind === 'subagent') {
      // [CUSTOM- In place, for the same reason as the permission card: the Cancel
      // button must not move under the pointer when a state patch arrives.
      patchSubagent(node, entry);
    }
    nodes[entryId].setAttribute('data-streaming', entry.streaming ? 'true' : 'false');
    decorateMermaid(nodes[entryId], !!entry.streaming);
    NS.scroll.follow();
  }

  /**
   * [CUSTOM- A streamed text delta (host 'appendText'). 'offset' is the length the
   * host text had before this suffix. Overlap with what we already hold (the same
   * range also arrived inside a whole 'append') is fine; a gap or a divergent overlap
   * returns false and the caller asks the host for the whole entry. Same effect as
   * the whole-entry append it replaces: text grows and the record is streaming.
   */
  function appendText(entryId, offset, text) {
    var entry = objects[entryId];
    if (!entry || typeof offset !== 'number' || typeof text !== 'string') { return false; }
    var current = String(entry.text || '');
    if (offset > current.length) { return false; }
    var end = offset + text.length;
    if (end <= current.length) {
      if (current.slice(offset, end) !== text) { return false; }
      if (!entry.streaming) { patch(entryId, { streaming: true }); }
      return true;
    }
    var overlap = current.length - offset;
    if (overlap > 0 && current.slice(offset) !== text.slice(0, overlap)) { return false; }
    patch(entryId, { text: current + text.slice(overlap), streaming: true });
    return true;
  }

  function updateTool(entryId, tool) {
    var node = nodes[entryId];
    var entry = objects[entryId];
    // [CUSTOM- Keep the stored view model in step with the patch:
    // the conversation rail reads its status field to colour the dot, and tool
    // status is not part of PATCH_KEYS.
    if (entry) { entry.toolView = tool; }
    if (!node || !entry) { return; }
    // [CUSTOM- A card that was placed before its view model existed
    // is a bare tool shell, and update can only patch an existing head. The
    // append path learned this in 018; this path was the remaining gap, which is
    // why such a card stayed empty forever.
    if (tool && !node.querySelector('.tool-head')) {
      var rebuilt = NS.toolCallView.render(tool, entryId);
      syncNodeMetadata(rebuilt, entry);
      if (node.parentNode) { node.parentNode.replaceChild(rebuilt, node); }
      nodes[entryId] = rebuilt;
      watchNode(rebuilt);
      refreshGroupingSoon();
    } else {
      NS.toolCallView.update(node, tool, entryId);
    }
    // [CUSTOM- 正文重建（空壳卡）会把折叠面重置成收起 —— 自动展开且勾了工具卡时补回来。
    if (wantsKind('tool')) { expandToolCard(nodes[entryId]); }
    var running = toolRunning(tool);
    nodes[entryId].setAttribute('data-streaming', running ? 'true' : 'false');
    decorateMermaid(nodes[entryId], running);
    NS.scroll.follow();
  }

  /** Assistant entries still awaiting markdown, for the extension round-trip. */
  function pendingMarkdown() {
    var out = [];
    for (var id in pending) {
      if (!Object.prototype.hasOwnProperty.call(pending, id)) { continue; }
      // [CUSTOM- 同一段文本只问一次：回填按 FIFO 回来，期间每帧重发只是把同一份活
      // 重复排到宿主队列里（O(n^2)），并把批尾那条的记录一直往后挤。文本变了
      //（pending[id] 与在飞的那份不同）或回填到了（patch 清掉 inFlight）才会再问。
      // 会话身份也算在内：带着 null sessionId 发出去的那次会被宿主整条丢掉，
      // setSessionId 校正之后必须允许用新身份重发（否则那条记录永远停在原文）。
      var sent = inFlight[id];
      var isStreaming = !!(objects[id] && objects[id].streaming);
      if (sent && sent.sessionId === sessionId && (sent.text === pending[id] || (isStreaming && sent.streaming))) { continue; }
      inFlight[id] = { sessionId: sessionId, text: pending[id], streaming: isStreaming };
      if (isStreaming) {
        // [CUSTOM- The host holds the same text (it is the source of every delta), so a
        // streaming request names a LENGTH plus a short tail check instead of uploading
        // the whole growing body, and says which stable blocks it already has.
        var asking = String(pending[id] || '');
        var item = { entryId: id, sessionId: sessionId, text: '', streaming: true,
          textLength: asking.length, check: asking.slice(-16) };
        var held = streamFrames[id];
        if (held && typeof held.generation === 'number') {
          item.streamGeneration = held.generation;
          item.streamBlocks = held.blocks.length;
        }
        out.push(item);
        continue;
      }
      out.push({ entryId: id, sessionId: sessionId, text: pending[id], streaming: isStreaming });
    }
    return out;
  }

  // [CUSTOM- Ordered accessors for the conversation outline.
  function ordered() { return order; }
  function entryOf(id) { return objects[id]; }
  function nodeOf(id) { return nodes[id]; }
  // [CUSTOM- O(1) replacement for the outline's full walk.
  function userAnchorCount() { return userCount; }
  function messageAnchorCount() { return messageCount; }

  /** Compact one-line description for the Cards tab; all kinds share this shape. */
  function cardInfo(id) {
    var entry = objects[id];
    if (!entry) { return null; }
    var label = '';
    var typeLabel = entry.kind;
    var status = '';
    if (entry.kind === 'tool') {
      var tool = entry.toolView || {};
      label = tool.description || tool.title || entry.toolCallId || 'Tool call';
      typeLabel = tool.toolName || tool.kind || 'tool';
      status = tool.status || '';
    } else if (entry.kind === 'thought') {
      label = thoughtLabel(entry);
      typeLabel = 'thinking';
    } else if (entry.kind === 'compact') {
      label = compactLabel(entry);
      typeLabel = 'compact';
    } else if (entry.kind === 'subagent') {
      label = subagentTitle(entry);
      typeLabel = 'sub-agent';
      status = entry.state || '';
    } else if (entry.kind === 'plan') {
      var firstPlan = entry.entries && entry.entries[0];
      label = (firstPlan && firstPlan.content) || 'Plan';
      typeLabel = 'plan';
    } else if (entry.kind === 'content') {
      var block = entry.blocks && entry.blocks[0];
      label = (block && (block.name || block.uri || block.text)) || 'Content';
      typeLabel = 'content';
    } else if (entry.kind === 'permission') {
      label = (entry.permission && entry.permission.title) || 'Permission request';
      typeLabel = 'permission';
      status = (entry.permission && entry.permission.status) || '';
    } else if (entry.kind === 'elicitation') {
      label = (entry.elicitation && entry.elicitation.message) || 'Question';
      typeLabel = 'form';
      status = (entry.elicitation && entry.elicitation.status) || '';
    } else if (entry.kind === 'notice') {
      label = entry.text || 'Notice';
    } else if (entry.kind === 'user') {
      label = entry.text || 'User message';
    } else if (entry.kind === 'assistant') {
      label = entry.text || 'Assistant message';
    }
    // Collapse a bounded head only (the outline asks for up to 200 of these per
    // render); a head that collapses to <= 160 chars falls back to the whole text.
    var rawLabel = String(label || '');
    label = rawLabel.slice(0, 640).replace(/\\s+/g, ' ').trim();
    if (label.length <= 160 && rawLabel.length > 640) { label = rawLabel.replace(/\\s+/g, ' ').trim(); }
    if (label.length > 160) { label = label.slice(0, 160) + '\\u2026'; }
    return {
      id: entry.id,
      kind: entry.kind,
      label: label || 'Card',
      typeLabel: typeLabel,
      status: status,
      at: entry.at,
      atIsElapsed: entry.atIsElapsed
    };
  }

  function cardCount() { return order.length; }

  /** Unhide a card folded under a parent tool before jumping to it. */
  function reveal(id) {
    var node = nodes[id];
    if (!node) { return null; }
    var current = node.parentNode;
    while (current && current !== messagesEl) {
      if (current.hidden) {
        current.hidden = false;
        var head = current.querySelector ? current.querySelector('.tool-head') : null;
        if (head) {
          head.setAttribute('aria-expanded', 'true');
          var caret = head.querySelector('.tool-caret');
          if (caret) { caret.textContent = '\\u25be'; }
        }
      }
      current = current.parentNode;
    }
    return node;
  }

  NS.transcriptView = {
    init: init,
    reset: reset,
    hydrate: hydrate,
    append: append,
    patch: patch,
    // [CUSTOM- host 'appendText' (streamed text delta); false = ask for a resync.
    appendText: appendText,
    updateTool: updateTool,
    pendingMarkdown: pendingMarkdown,
    // [CUSTOM- 收到一批回填（host 的 markdownRendered）—— 唯一的生产调用点在 boot。
    queueMarkdown: queueMarkdown,
    // [CUSTOM- boot 用每条带记录的消息自带的 sessionId 校正它（reset 之后会是 null）。
    setSessionId: setSessionId,
    // [CUSTOM- 折叠状态的唯一真相（置顶卡与记录共用；boot 在焦点咽喉点同步会话）。
    setFoldSession: setFoldSession,
    userCollapsed: userCollapsed,
    setUserCollapsed: setUserCollapsed,
    // [CUSTOM- 新输出自动展开：状态由 client/autoExpand.ts 推进来（只作用于 live 路径）。
    setAutoExpand: setAutoExpand,
    // [CUSTOM- Called by the rail when a record gains a real size.
    resolvePendingFolds: resolvePendingFolds,
    ordered: ordered,
    entry: entryOf,
    node: nodeOf,
    userAnchorCount: userAnchorCount,
    messageAnchorCount: messageAnchorCount,
    cardInfo: cardInfo,
    cardCount: cardCount,
    reveal: reveal,
    // [CUSTOM- 内容版本（place/reset 里自增）：置顶条据此缓存用户消息列表。
    version: function () { return contentVersion; }
  };
})(window.__vac = window.__vac || {});
`;
