// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 工具调用渲染：状态图标、kind 标签、命令、locations chips、content / diff / terminal。
// 旧面板对工具调用**完全不渲染详情**；这里把 ACP 能给的都摊开。
// diff 由客户端自行计算（ACP 的 Diff 只给 path/oldText/newText，没有行号也没有 hunk）：
// 先裁掉公共前后缀，再对中段跑 LCS；过大时退化为整块替换。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 '\\'**。
export const toolCallViewClient = `
(function (NS) {
  'use strict';

  var MAX_LCS_LINES = 400;
  var MAX_RENDER_LINES = 2000;

  var STATUS_GLYPH = {
    pending: '\\u25f7',
    in_progress: '\\u25d0',
    completed: '\\u2713',
    failed: '\\u2717'
  };

  var STATUS_TITLE = {
    pending: 'Pending \\u2014 waiting for the agent to start this tool call',
    in_progress: 'Running \\u2014 this tool call is in progress',
    completed: 'Completed',
    failed: 'Failed'
  };

  var KIND_LABEL = {
    read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search',
    execute: 'Run', think: 'Think', fetch: 'Fetch', switch_mode: 'Mode', other: 'Tool'
  };

  // [CUSTOM- Kept in step with SafeMarkdown's SAFE_LINK_SCHEME
  // (src/ui/chat/markdown.ts) and the host's allowlist in
  // ChatPanelHost.handleOpenLink — a link the host would reject must never
  // render as a clickable chip.
  var OPENABLE_SCHEME = /^(https?:|mailto:)/i;

  // 工具输出里**真的是** markdown 表格时要变成真表格。
  //
  // 现象（用户报）：Bash 卡片的 OUT 里明明是一张 markdown 表格，却按字面显示（竖线、
  // '|---|---|' 全都看得见）。根因**不是**"没渲染 markdown" —— 渲染了：Claude Code 把 stdout
  // 包在一条三反引号围栏（语言标 console）里发过来（抓包原文的 text 字段就是以三反引号 +
  // console 开头、以三反引号结尾，里面是 '=== 14.1 表 ===' 与那张表格），而 066 建立的规则把
  // 围栏渲染成**代码块**（等宽 + Copy，那是刻意的：不要露出字面围栏），围栏里的 md 语法因此
  // 就是字面量。
  //
  // 判据刻意窄（用户 2026-10-09 选定）：**整段恰好就是一个围栏**、且围栏内容里真有一行 GFM
  // 表格分隔行（'|---|---|' 那种只由竖线/短横/冒号组成的行）时，才拆掉围栏、把内容按 markdown
  // 渲染。于是
  // · 'node scripts/xxx.mjs' 这类"脚本自己打印 markdown"的输出 → 真表格；
  // · 'ls -la' / 'git diff' / 代码片段 → 照旧是代码块（'#' 开头的注释不会变成标题、
  // '-' 开头的行不会变成列表 —— 那些正是"一律拆"的代价）。
  // 只在**工具卡片 / content 记录**这条渲染路上生效：助手正文里的围栏不动（那是引用，不是产出）。
  //
  // ⚠️ 本文件嵌在模板字符串里：注释与代码里都**不要出现裸反引号**（它会直接结束模板串，
  // pitfall #11），所以下面的围栏字面量用 String.fromCharCode 拼出来。
  var FENCE = String.fromCharCode(96, 96, 96);
  var TABLE_SEPARATOR = /^[ \\t]*\\|[\\s:|-]+\\|[ \\t]*$/m;

  /** True when this text carries a GFM table (a separator row of pipes and dashes). */
  function hasTableRow(text) {
    return TABLE_SEPARATOR.test(String(text === null || text === undefined ? '' : text));
  }

  /**
   * [CUSTOM- The markdown source for one tool-output text: the text
   * itself, or the inside of its fence when the whole text is a single fence whose
   * content is a markdown table. See the block comment above.
   */
  function toolMarkdownSource(text, tool) {
    var value = String(text === null || text === undefined ? '' : text);
    // Read text must remain byte-identical to the host-owned content for language inference.
    if (tool && tool.kind === 'read') { return value; }
    var lines = value.trim().split('\\n');
    if (lines.length < 3) { return value; }
    // First line opens a fence, last line is exactly the closing fence.
    if (lines[0].indexOf(FENCE) !== 0) { return value; }
    if (lines[lines.length - 1].trim() !== FENCE) { return value; }
    var inner = lines.slice(1, lines.length - 1).join('\\n');
    return hasTableRow(inner) ? inner : value;
  }

  function splitLines(text) {
    if (text === null || text === undefined) { return []; }
    var value = String(text);
    if (value.length === 0) { return []; }
    return value.split('\\n');
  }

  function computeDiff(oldText, newText) {
    var a = splitLines(oldText);
    var b = splitLines(newText);

    var start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) { start++; }
    var endA = a.length;
    var endB = b.length;
    while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }

    var midA = a.slice(start, endA);
    var midB = b.slice(start, endB);
    var tooLarge = midA.length > MAX_LCS_LINES || midB.length > MAX_LCS_LINES;

    var ops = [];
    var i;
    if (tooLarge) {
      for (i = 0; i < midA.length; i++) { ops.push({ t: 'del', a: i }); }
      for (i = 0; i < midB.length; i++) { ops.push({ t: 'add', b: i }); }
    } else {
      ops = lcsOps(midA, midB);
    }

    var rows = [];
    var oldNo = 1;
    var newNo = 1;
    var added = 0;
    var removed = 0;
    for (i = 0; i < start; i++) {
      rows.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: a[i] });
    }
    for (i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.t === 'ctx') { rows.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: midA[op.a] }); }
      else if (op.t === 'del') { rows.push({ type: 'del', oldNo: oldNo++, newNo: '', text: midA[op.a] }); removed++; }
      else { rows.push({ type: 'add', oldNo: '', newNo: newNo++, text: midB[op.b] }); added++; }
    }
    for (i = endA; i < a.length; i++) {
      rows.push({ type: 'ctx', oldNo: oldNo++, newNo: newNo++, text: a[i] });
    }
    return { rows: rows, added: added, removed: removed, tooLarge: tooLarge };
  }

  function lcsOps(midA, midB) {
    var n = midA.length;
    var m = midB.length;
    var dp = [];
    var i, j;
    for (i = 0; i <= n; i++) {
      var row = [];
      for (j = 0; j <= m; j++) { row.push(0); }
      dp.push(row);
    }
    for (i = n - 1; i >= 0; i--) {
      for (j = m - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var out = [];
    var x = 0;
    var y = 0;
    while (x < n && y < m) {
      if (midA[x] === midB[y]) { out.push({ t: 'ctx', a: x }); x++; y++; }
      else if (dp[x + 1][y] >= dp[x][y + 1]) { out.push({ t: 'del', a: x }); x++; }
      else { out.push({ t: 'add', b: y }); y++; }
    }
    while (x < n) { out.push({ t: 'del', a: x }); x++; }
    while (y < m) { out.push({ t: 'add', b: y }); y++; }
    return out;
  }

  // [CUSTOM- 'tool' 是 223 落下的病：renderDiff 里用 tool.kind 判默认展开，
  // 却没把 tool 传进来 —— 于是每渲染一张 Edit/Write/Delete/Move 卡的 diff 都抛
  // ReferenceError（tool is not defined），hydrate 循环当场断掉、后面的条目全渲染不出来
  // （用户报的"有一部分内容看不到 + 拉不到底"）。补齐参数。
  function renderDiff(item, key, tool) {
    var el = NS.dom.el;
    var wrap = el('div', 'diff');
    // [CUSTOM- Identity used to carry the user's expansion state
    // across a body rebuild (see fillToolBody). The ACP Diff item gives no id,
    // so the caller-supplied positional key plus the path is the best available
    // handle — and it stays stable under reordering within one tool call.
    if (key) { wrap.setAttribute('data-expand-key', key); }
    var result = computeDiff(item.oldText, item.newText);

    // [CUSTOM- A real <button>: Enter/Space toggle the body for
    // free, and aria-expanded describes the state to a screen reader. The card
    // head was click-only before.
    var head = el('button', 'diff-head');
    head.type = 'button';
    head.setAttribute('data-diff-toggle', '1');
    // [CUSTOM- aria-expanded 必须与 body.hidden 同步：默认展开时它是 'true'。
    var defaultOpen = tool.kind === 'edit' || tool.kind === 'delete' || tool.kind === 'move';
    head.setAttribute('aria-expanded', defaultOpen ? 'true' : 'false');
    // [CUSTOM- caret 必须与 body.hidden 同步：默认展开时它是 ▾。
    var caret = el('span', 'tool-caret', defaultOpen ? '\\u25be' : '\\u25b8');
    head.appendChild(caret);
    var path = el('span', 'diff-path', item.path || '(new file)');
    path.title = item.path || '';
    head.appendChild(path);
    var stat = el('span', 'diff-stat');
    var addSpan = el('span', 'diff-add', '+' + result.added);
    var delSpan = el('span', 'diff-del', '  -' + result.removed);
    stat.appendChild(addSpan);
    stat.appendChild(delSpan);
    head.appendChild(stat);
    wrap.appendChild(head);

    var body = el('div', 'diff-body');
    // [CUSTOM- Edit/Write 卡的正文默认展开（用户 2026-10-09：外层卡片折叠时，
    // 里面的 diff 也折叠，要看到改动必须点两次）。正文默认展开后，外层卡片一点开就能看到 diff。
    // 只改 Edit/Write（kind 是 edit / delete / move 的调用），Bash 的输出照旧默认收起（118 定案：
    // 长会话会变成一堵命令输出墙）。
    var defaultOpen = tool.kind === 'edit' || tool.kind === 'delete' || tool.kind === 'move';
    body.hidden = !defaultOpen;
    if (result.rows.length > MAX_RENDER_LINES) {
      body.appendChild(el('div', 'diff-note', 'Diff too large to render (' + result.rows.length + ' lines). Open the file to inspect it.'));
    } else {
      for (var i = 0; i < result.rows.length; i++) {
        var r = result.rows[i];
        var line = el('div', 'diff-line ' + r.type);
        line.appendChild(el('span', 'diff-no', String(r.oldNo)));
        line.appendChild(el('span', 'diff-no', String(r.newNo)));
        line.appendChild(el('span', 'diff-code', r.text));
        body.appendChild(line);
      }
      if (result.tooLarge) {
        body.appendChild(el('div', 'diff-note', 'Large diff: shown as a full replacement rather than a minimal edit.'));
      }
    }
    wrap.appendChild(body);
    return wrap;
  }

  /** [CUSTOM- Blank = whitespace OR zero-width characters. */
  function isBlank(text) {
    var s = String(text === undefined || text === null ? '' : text);
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      // 0x200b..0x200d zero-width space/joiners, 0x2060 word joiner, 0xfeff BOM
      if (code === 0xfeff || code === 0x2060 || (code >= 0x200b && code <= 0x200d)) { continue; }
      // Anything that is not whitespace (and not one of the above) is visible.
      if (s.charAt(i).trim().length > 0) { return false; }
    }
    return true;
  }

  /**
   * Render one entry of a tool call's content collection.
   *
   * 'key' is an optional stable identity supplied by the caller, used only by
   * the diff renderer to survive a body rebuild ().
   */
  /**
   * [CUSTOM- Tool results arrive as MARKDOWN, not plain text.
   *
   * Claude Code wraps shell output in a '''console fence (12 of them in the
   * captured replay), so rendering the text verbatim showed the literal backticks
   * and lost the code-block styling and Copy button. Tool text therefore goes
   * through the SAME round-trip as assistant prose ('SafeMarkdown' on the host,
   * sanitized again on this side) instead of a second, weaker renderer.
   *
   * Two caches, both cleared per session:
   * · mdCache  - key -> rendered HTML, so a body rebuild (which happens whenever
   * bodySignature changes) puts the HTML straight back;
   * · mdPending - key -> { entryId, text, hosts } for the next renderMarkdown batch.
   *   'hosts' is a LIST because the same tool text can be on screen in two places at
   *   once: the inline card and the Details rail copy. One request must feed both.
   *   Slots (mdActive) stay per placement, so one copy moving to a new text never
   *   detaches the other copy's host from the text they still share.
   */
  var mdCache = {};
  var mdPending = {};
  // [CUSTOM- key -> 这次请求带的 sessionId（请求已发出、回填未到）。
  // 与 transcriptView 的同名机制同理：pending 列表每帧被整份重发时，宿主会对同一段
  // 工具输出重复渲染；大会话回放里几百条 item 每帧重发一次是那条"最后一条不渲染"
  // 链路上的放大器。key 里带文本指纹 ⇒ 文本一变就是另一个 key，天然允许重问。
  var mdInFlight = {};
  // [CUSTOM- slot -> current key; an older reply must never repaint a newer node.
  var mdActive = {};

  /**
   * [CUSTOM- The round-trip key must identify the TEXT, not just the slot.
   *
   * It used to be 'entryId#itemIndex' — a POSITION. But a tool's output GROWS: the
   * agent streams a fragment and then sends the final text for the same item (18 of
   * the 27 'tool_call_update's in the captured replay carry content, and one
   * toolCallId goes 35 -> 268 characters). With a positional key the first fragment's
   * HTML was served forever, so the reader saw the beginning of every tool output and
   * nothing at all until the first round trip came back.
   *
   * The host echoes this key back verbatim (it is opaque to it), so folding a
   * fingerprint of the text into the key ALSO ties every reply to the exact text it
   * was rendered from — a late reply for an older fragment cannot be mistaken for the
   * current one.
   *
   * A string too large to fingerprint cheaply (fingerprintText bails at 256 KB) is
   * rendered as plain text instead: caching it would mean trusting a key we cannot
   * compute.
   */
  function markdownKey(contextKey, text) {
    var fp = fingerprintText(text);
    return fp === null ? null : (contextKey || '') + '#' + fp;
  }

  function addHost(entry, host) {
    if (!entry || !host || entry.hosts.indexOf(host) >= 0) { return; }
    entry.hosts.push(host);
  }

  function removeHost(entry, host) {
    if (!entry || !entry.hosts) { return; }
    var at = entry.hosts.indexOf(host);
    if (at >= 0) { entry.hosts.splice(at, 1); }
  }

  /** Salt the cache key with all host-published Read paths so late locations invalidate it. */
  function readContextKey(tool) {
    if (!tool || tool.kind !== 'read') { return ''; }
    var locations = tool.locations || [];
    if (locations.length === 0) { return ''; }
    var parts = [];
    for (var i = 0; i < locations.length; i++) {
      var fp = fingerprintText(locations[i].path || '');
      if (fp === null) { return ''; }
      parts.push(fp);
    }
    return '@read:' + parts.join(',');
  }

  /** Re-render this host from the cache, or queue it for the next round-trip. */
  function markdownText(host, slot, entryId, text, contextKey) {
    var cacheKey = markdownKey(contextKey, text);
    var previous = mdActive[slot];
    if (previous && previous !== cacheKey && mdPending[previous]) {
      // [CUSTOM- This placement no longer shows that text. Detach only THIS host;
      // the other host (inline card / Details copy) may still be showing it.
      removeHost(mdPending[previous], host);
      if (mdPending[previous].hosts.length === 0) {
        delete mdPending[previous];
        delete mdInFlight[previous];
      }
    }
    mdActive[slot] = cacheKey;
    if (cacheKey === null) {
      host.textContent = text;
      return;
    }
    if (Object.prototype.hasOwnProperty.call(mdCache, cacheKey)) {
      applyRendered(host, mdCache[cacheKey]);
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(mdPending, cacheKey)) {
      mdPending[cacheKey] = { entryId: entryId, text: text, hosts: [host] };
      // [CUSTOM- ASK FOR IT. This queue used to be write-only from the
      // tool side: 'transcriptView.flushPending' only ever fires while an assistant /
      // thought record tracks its markdown, so a tool body's text was requested **only
      // if an assistant finalize happened to follow it**. A turn that ends on a tool
      // call (or a replayed card whose assistant entries already have html) left every
      // tool body permanently BLANK — an empty OUT box, with no error anywhere.
      // Coalesced to one frame, which also merges several items into one round-trip.
      scheduleMarkdown();
      return;
    }
    // The same text asked again (the body was rebuilt / the Details copy joined):
    // the request already exists, so just register this node as another recipient.
    addHost(mdPending[cacheKey], host);
  }

  var markdownFlushPending = false;

  /** One request per frame, however many items were queued (see markdownText). */
  function scheduleMarkdown() {
    if (markdownFlushPending) { return; }
    markdownFlushPending = true;
    NS.dom.schedule(function () {
      markdownFlushPending = false;
      if (!NS.boot || !NS.boot.requestMarkdown) { return; }
      if (!hasPendingMarkdown()) { return; }
      NS.boot.requestMarkdown();
    });
  }

  function streamingAncestor(node) {
    var current = node;
    while (current && current.getAttribute) {
      if (current.getAttribute('data-streaming') === 'true') { return true; }
      current = current.parentNode;
    }
    return false;
  }

  function applyRendered(host, html) {
    NS.dom.setSanitizedHtml(host, html);
    // Code blocks need their Copy button and tables their scroll wrapper - the same
    // decoration assistant bubbles get.
    NS.links.decorateScrollables(host);
    // Tool output can contain Mermaid too; a running tool defers until updateTool.
    if (NS.mermaid && NS.mermaid.decorate) { NS.mermaid.decorate(host, streamingAncestor(host)); }
  }

  /** Items to ask the host for (merged with the assistant bubbles' own batch). */
  /**
   * [CUSTOM- The items to ask the host to render.
   *
   * 'sessionId' is NOT optional and not decoration: the host validates every item with
   * 'verifySession' and **silently skips the ones without one** (protocol.ts declares it
   * as a required field). The tool items used to omit it while the assistant ones carried
   * it, so every tool body's markdown request was dropped on arrival — the card kept an
   * empty .tool-text forever, with no error on either side. The transcript's own items
   * have always passed it; this list is built inside toolCallView, which does not know
   * the focused session, so the caller (boot) hands it in.
   */
  function pendingMarkdownItems(sessionId) {
    var out = [];
    for (var key in mdPending) {
      if (!Object.prototype.hasOwnProperty.call(mdPending, key)) { continue; }
      // [CUSTOM- 同一段文本只问一次。sessionId 一并比较：带着 null 发出去的那批
      // 会被宿主丢掉，调用方拿到会话身份后必须允许用新身份重发。
      // hasOwnProperty 是必需的：没有记录时 mdInFlight[key] 与 sessionId 都可能
      // 是 undefined，直接比较会把**所有**条目当成"已在飞"而一条都不发。
      if (Object.prototype.hasOwnProperty.call(mdInFlight, key) && mdInFlight[key] === sessionId) { continue; }
      mdInFlight[key] = sessionId;
      out.push({ entryId: mdPending[key].entryId, sessionId: sessionId, key: key, text: mdPending[key].text });
    }
    return out;
  }

  /** Cheap "anything still waiting?" that does NOT mark anything in flight. */
  function hasPendingMarkdown() {
    for (var key in mdPending) {
      if (Object.prototype.hasOwnProperty.call(mdPending, key)) { return true; }
    }
    return false;
  }

  /** The host rendered one of them: cache it and paint every still-connected host. */
  function applyMarkdown(key, html) {
    var item = mdPending[key];
    // [CUSTOM- 这就是对那条在飞请求的回答（哪怕 pending 已因文本变化而消失）。
    delete mdInFlight[key];
    // The key names the text, so this HTML belongs to that text and no other. A reply
    // whose request is gone (the text changed meanwhile) has nothing left to attach to
    // — caching it anyway is exactly how the stale-HTML bug would come back.
    if (!item) { return; }
    mdCache[key] = html;
    delete mdPending[key];
    var hosts = item.hosts || [];
    for (var i = 0; i < hosts.length; i++) {
      if (hosts[i] && hosts[i].parentNode) { applyRendered(hosts[i], html); }
    }
  }

  /** Session switch: rendered HTML belongs to the previous transcript. */
  function resetMarkdown() {
    mdCache = {};
    mdPending = {};
    mdInFlight = {};
    mdActive = {};
  }

  function renderContentItem(item, key, entryId, tool, slotPrefix) {
    var el = NS.dom.el;
    if (item.type === 'diff') { return renderDiff(item, key, tool); }

    if (item.type === 'terminal') {
      // [CUSTOM- A real <button> -> keyboard reachable.
      var chip = el('button', 'chip', '\\u25b6 terminal ' + item.terminalId);
      chip.type = 'button';
      chip.setAttribute('data-terminal', item.terminalId);
      chip.title = 'Open the terminal output for this tool call';
      var wrapTerm = el('div', 'chip-row');
      wrapTerm.appendChild(chip);
      return wrapTerm;
    }

    var block = item.block;
    if (!block) { return el('span', ''); }
    // [CUSTOM- A blank text block is invisible content: rendering
    // it produced an empty .tool-text strip (margin 3px 0 with nothing inside).
    // Cosmetic only, so an empty inline span is enough — no need to hide nodes.
    if (block.type === 'text') {
      if (isBlank(block.text)) { return el('span', ''); }
      // [CUSTOM- 'md' 类必须一起给：.tool-text 是 white-space: pre-wrap，而拿到
      // markdown 的宿主走 setSanitizedHtml（元素化）。pre-wrap 会把 marked 输出的块间换行
      // 再渲染一遍（表格每行下多一行空白、单元格内按原文换行），那是"看起来怪"的真因。
      var textHost = el('div', 'tool-text md');
      // [CUSTOM- Markdown, not raw text - see markdownText above.
      // [CUSTOM- …and a console fence that holds a markdown table is unwrapped
      // first, so the table renders as a table instead of as literal pipes in a code block.
      markdownText(textHost, (slotPrefix || '') + (entryId || '') + '#' + (key || ''), entryId || '',
        toolMarkdownSource(block.text, tool), readContextKey(tool));
      return textHost;
    }
    if (block.type === 'image') {
      // [CUSTOM- A compact thumbnail + filename instead of the picture at
      // full size: 'max-width: 100%' made one 1344x695 screenshot fill the whole panel
      // and push the rest of the conversation off the screen. Clicking opens the
      // lightbox (097) — the whole chip is the hit target, not just the thumbnail.
      var imgChip = el('button', 'content-image-chip');
      imgChip.type = 'button';
      imgChip.setAttribute('data-zoom-src', block.dataUri);
      imgChip.setAttribute('data-zoom-alt', block.name || 'image');
      imgChip.title = (block.name || 'image') + ' \\u2014 click to enlarge';
      var thumb = document.createElement('img');
      thumb.className = 'content-thumb';
      thumb.src = block.dataUri;
      thumb.alt = block.name || 'image';
      imgChip.appendChild(thumb);
      imgChip.appendChild(el('span', 'content-image-name', block.name || 'image'));
      return imgChip;
    }
    if (block.type === 'resource_link') {
      // [CUSTOM- 'path' 由扩展侧判定（本地文件，含相对路径）。
      // 这里只负责把点击导向正确的通道：本地文件走 data-path -> openFile，
      // 可放行协议走 data-href -> openLink。两者都不是就做成**静态 chip**——
      // 此前一律写 data-href，于是点一个本地文件只会弹出
      // 'Blocked link with unsupported scheme: file' 而什么都不打开。
      // [CUSTOM- 只有**能点**的才做成 <button>；打不开的用 <span>，
      // 否则它会白白占一个 tab 停靠位（键盘用户一路 Tab 过去全是死控件）。
      var openable = !!block.path || OPENABLE_SCHEME.test(String(block.uri || ''));
      var linkChip = openable
        ? el('button', 'chip', (block.title || block.name || block.uri))
        : el('span', 'chip chip-static', (block.title || block.name || block.uri));
      if (openable) { linkChip.type = 'button'; }
      if (block.path) {
        linkChip.setAttribute('data-path', block.path);
        // [CUSTOM- 2026-10-30：卡片里的 resource_link 也带区间（发送时挂在 uri 的
        // '#L12-40' 片段上，宿主的内容块转换把它解析成 line/endLine）。
        if (block.line) {
          linkChip.setAttribute('data-line', String(block.line));
          linkChip.setAttribute('data-end-line', String(block.endLine || block.line));
        }
        linkChip.title = block.path;
      } else if (openable) {
        linkChip.setAttribute('data-href', block.uri);
        linkChip.title = block.uri;
      } else {
        linkChip.title = String(block.uri || '') + ' (this link type cannot be opened)';
      }
      var row = el('div', 'chip-row');
      // [CUSTOM- 本地文件 chip 前面加个 '</>' 图标（与官方插件的文件 tag 同款）。
      // 只给**文件**加：真正的链接（data-href）没有"文件"这层意思，给它一个代码图标会误导。
      if (block.path && NS.icons && NS.icons.icon) {
        var chipIcon = NS.icons.icon('file', 'chip-icon');
        // [CUSTOM- **插在最前面**：'el('button', 'chip', text)' 已经把文件名写进去了，
        // 用 appendChild 会把图标放到名字**后面**（用户截图里就是这样反的）。
        if (chipIcon) { linkChip.insertBefore(chipIcon, linkChip.firstChild); }
      }
      row.appendChild(linkChip);
      return row;
    }
    if (block.type === 'resource') {
      if (block.text !== undefined) { return el('div', 'tool-text', block.text); }
      return el('div', 'tool-text', block.uri + ' (' + (block.byteLength || 0) + ' bytes)');
    }
    if (block.type === 'audio') {
      return el('div', 'tool-text', 'audio ' + (block.mimeType || '') + ' (' + (block.byteLength || 0) + ' bytes)');
    }
    return el('span', '');
  }

  /**
   * [CUSTOM- The single builder for a tool card's body.
   *
   * 'render' and 'update' used to build it twice, independently — which is how
   * 'locations' came to be rendered on first paint and then dropped by every
   * later update (the update path never re-emitted the chips, and its
   * 'NS.dom.clear(body)' removed the ones already there). One builder makes
   * that class of drift impossible.
   */
  /**
   * [CUSTOM- What the card head shows as its label.
   *
   * The agent's own description when it published one ("List files in the working
   * directory" — the official panel shows exactly this), otherwise the ACP title
   * (for an 'execute' call that is the command line, for other tools it is already
   * a human title like "Read file.txt"). Never empty: the caller falls back to the
   * toolCallId, as before.
   *
   * The title stays available on hover ('title.title' in render/update), so the
   * command is never MORE than one hover away — it is also printed in the IN
   * section of the body.
   */
  function headLabel(tool) {
    return tool.description || tool.title || '';
  }

  /**
   * [CUSTOM- Put the agent's description in the card head, when it
   * reported one. Same add/remove/update shape as 'applyToolName' — the
   * description arrives on a LATER update than the card's first paint (the
   * captured replay shows the command first, the description two updates in), so
   * this must be able to patch an existing head.
   */
  function applyHeadLabel(head, tool) {
    var title = head.querySelector('.tool-title');
    if (!title) { return; }
    var label = headLabel(tool);
    if (label) { title.textContent = label; title.title = tool.title || ''; }
  }

  /**
   * [CUSTOM- One labelled IN / OUT section.
   *
   * The section carries the label; the children are ordinary body nodes (a command
   * div, a chip row, rendered content items) so nothing about how they render
   * changes — the markdown round-trip in particular is untouched.
   */
  function toolSection(kind, label, children) {
    var seg = NS.dom.el('div', 'tool-seg tool-seg-' + kind);
    seg.appendChild(NS.dom.el('span', 'tool-seg-label', label));
    for (var i = 0; i < children.length; i++) { seg.appendChild(children[i]); }
    return seg;
  }

  /**
   * [CUSTOM- Is there anything in 'items' the reader will actually see?
   *
   * A blank text block renders an empty node ([CUSTOM-: blank blocks are
   * invisible), and a text item whose markdown is still in flight is blank until the
   * reply lands — so "items exist" is NOT the same as "there is something to show".
   * That difference decides whether the OUT section needs the raw-output fallback.
   */
  function hasVisibleItem(items) {
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (item.type === 'diff' || item.type === 'terminal') { return true; }
      var block = item.block;
      if (!block) { continue; }
      if (block.type === 'text' && isBlank(block.text)) { continue; }
      return true;
    }
    return false;
  }

  function fillToolBody(body, tool, entryId, slotPrefix) {
    var el = NS.dom.el;
    NS.dom.clear(body);
    var outputs = [];
    var locations = tool.locations || [];
    if (locations.length > 0) {
      var row = el('div', 'chip-row');
      for (var i = 0; i < locations.length; i++) {
        var loc = locations[i];
        // [CUSTOM- A real <button> -> keyboard reachable.
        var chip = el('button', 'chip', loc.name + (loc.line ? ':' + loc.line : ''));
        chip.type = 'button';
        chip.setAttribute('data-path', loc.path);
        if (loc.line) {
          chip.setAttribute('data-line', String(loc.line));
          // ACP 的 ToolCallLocation 只有单行：框选整行，与输入框单行引用一致。
          chip.setAttribute('data-end-line', String(loc.line));
        }
        chip.title = loc.path + (loc.line ? ':' + loc.line : '');
        row.appendChild(chip);
      }
      outputs.push(row);
    }
    var items = tool.items || [];
    for (var j = 0; j < items.length; j++) {
      // [CUSTOM- A blank text item is skipped rather than rendered: it
      // contributed an empty node, which (now that the body is labelled) showed up as
      // an OUT box with nothing in it.
      var item = items[j];
      if (item.type === 'content' && item.block && item.block.type === 'text' && isBlank(item.block.text)) { continue; }
      // Positional key so a rebuilt diff keeps the user's expansion state.
      var itemKey = 'i' + j + ':' + (item.path || '');
      var rendered = renderContentItem(item, itemKey, entryId, tool, slotPrefix);
      // [CUSTOM- Tag a markdown text host with its slot so a later update whose
      // layout is unchanged can re-render just this host (see patchBodyContent).
      if (item.type === 'content' && item.block && item.block.type === 'text' && rendered.setAttribute) {
        rendered.setAttribute('data-tool-item', itemKey);
        rendered.setAttribute('data-text-sig', signatureText(item.block.text));
      }
      outputs.push(rendered);
    }
    var commandLine = '' + (tool.command || '');
    // [CUSTOM- Nothing renderable, but the agent did report output text:
    // show it. Without this the OUT section can be an empty box on a call whose output
    // the agent sent in a shape we do not render (see ToolCallView.output).
    // [CUSTOM- 含 GFM 表格时走同一条 markdown 往返（否则原样等宽）——同一个判据，
    // 两个来源（内容块 / 原始输出）不能各判各的。
    if (!hasVisibleItem(items) && tool.output) {
      if (hasTableRow(tool.output)) {
        var rawHost = el('div', 'tool-text md');
        rawHost.setAttribute('data-tool-item', 'raw');
        markdownText(rawHost, (slotPrefix || '') + (entryId || '') + '#raw', entryId || '', tool.output, readContextKey(tool));
        outputs.push(rawHost);
      } else {
        var rawPre = el('pre', 'tool-raw', tool.output);
        rawOutputs.set(rawPre, String(tool.output));
        outputs.push(rawPre);
      }
    }
    if (!commandLine && outputs.length === 0) {
      body.appendChild(el('div', 'diff-note', 'No detail reported for this tool call.'));
      return body;
    }
    // [CUSTOM- IN / OUT, the shape the official Claude Code panel
    // uses for a command: what went in, then what came back.
    //
    // The labels appear only when there IS a command. A Read / Edit / Search card
    // has no input line, and calling its content "OUT" would be a claim about the
    // direction of the call that this client does not actually know — those keep
    // the unlabelled layout they have always had (no regression for non-execute
    // tools).
    if (tool.command) {
      body.appendChild(toolSection('in', 'IN', [el('div', 'tool-command', tool.command)]));
      if (outputs.length > 0) { body.appendChild(toolSection('out', 'OUT', outputs)); }
      return body;
    }
    // [CUSTOM- A delegating call has no command line, so its body is the
    // sub-agent's report — name it. Without a label the report reads exactly like prose
    // the main agent wrote itself, which is the confusion the marker exists to remove.
    if (tool.subagent && tool.subagent.type && outputs.length > 0) {
      body.appendChild(toolSection('out', 'Sub-agent report', outputs));
      return body;
    }
    for (var k = 0; k < outputs.length; k++) { body.appendChild(outputs[k]); }
    return body;
  }

  /**
   * [CUSTOM- Expansion state of the nested collapsibles inside a
   * tool body, keyed by 'data-expand-key'.
   *
   * A running command receives a 'tool_call_update' on every output chunk, and
   * the body is rebuilt each time; without this, a diff the user just opened
   * re-collapsed under their cursor on the next chunk.
   */
  function captureExpansion(body) {
    var out = {};
    if (!body || !body.querySelectorAll) { return out; }
    var blocks = body.querySelectorAll('[data-expand-key]');
    for (var i = 0; i < blocks.length; i++) {
      var inner = blocks[i].querySelector('.diff-body');
      if (inner) { out[blocks[i].getAttribute('data-expand-key')] = !inner.hidden; }
    }
    return out;
  }

  function applyExpansion(body, state) {
    if (!body || !body.querySelectorAll) { return; }
    var blocks = body.querySelectorAll('[data-expand-key]');
    for (var i = 0; i < blocks.length; i++) {
      var block = blocks[i];
      var key = block.getAttribute('data-expand-key');
      if (!Object.prototype.hasOwnProperty.call(state, key)) { continue; }
      var open = state[key];
      var inner = block.querySelector('.diff-body');
      if (!inner || inner.hidden === !open) { continue; }
      inner.hidden = !open;
      // [CUSTOM- Keep aria-expanded in step with the restored state.
      var diffHead = block.querySelector('.diff-head');
      if (diffHead) { diffHead.setAttribute('aria-expanded', open ? 'true' : 'false'); }
      var caret = block.querySelector('.tool-caret');
      if (caret) { caret.textContent = open ? '\\u25be' : '\\u25b8'; }
    }
  }

  // [CUSTOM- Above this length a string is not hashed at all:
  // fingerprinting becomes the caller's "rebuild unconditionally" case instead
  // of risking a wrong cache hit. 256K chars is far past any normal diff, so in
  // practice every real card gets the fast path.
  var HASH_LIMIT = 262144;

  /**
   * [CUSTOM- FNV-1a hash of a string, plus its length — or null
   * when the string is too long to hash cheaply.
   *
   * Length alone is NOT a usable change signal: an update that rewrites a diff
   * (or a command, or a text block) with the SAME number of characters would
   * produce an identical signature and leave the old rendering on screen
   * forever. Hashing costs one O(n) pass, which is far cheaper than re-running
   * the LCS and rebuilding up to MAX_RENDER_LINES DOM rows.
   */
  function fingerprintText(value) {
    if (value === null || value === undefined) { return '-'; }
    var s = String(value);
    if (s.length > HASH_LIMIT) { return null; }
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    }
    return h + ':' + s.length;
  }

  // [CUSTOM- Signature fingerprints are bounded: up to SIG_FULL chars are hashed
  // whole; past that, head + tail + a strided sample + the length. A signature only
  // decides "rebuild or not" and is recomputed on every output chunk of a running
  // command, so it must not cost O(total output) each time. (Markdown cache KEYS
  // still use the exact fingerprintText.)
  var SIG_FULL = 65536;
  var SIG_EDGE = 16384;
  var SIG_STRIDE = 97;

  function hashRange(s, from, to, step) {
    var h = 2166136261;
    for (var i = from; i < to; i += step) {
      h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    }
    return h;
  }

  /** Never null: large values use the bounded form described above. */
  function signatureText(value) {
    if (value === null || value === undefined) { return '-'; }
    var s = String(value);
    if (s.length <= SIG_FULL) { return fingerprintText(s); }
    return hashRange(s, 0, SIG_EDGE, 1) + '.' + hashRange(s, s.length - SIG_EDGE, s.length, 1)
      + '.' + hashRange(s, SIG_EDGE, s.length - SIG_EDGE, SIG_STRIDE) + ':' + s.length;
  }

  /** How the raw-output fallback is rendered: '' (not at all) | 'md' | 'raw'. */
  function outputMode(tool) {
    if (hasVisibleItem(tool.items || []) || !tool.output) { return ''; }
    return hasTableRow(tool.output) ? 'md' : 'raw';
  }

  /**
   * [CUSTOM- Cheap identity of everything the body renders, in two parts:
   * · layout — the body's STRUCTURE (which nodes exist and everything that is not a
   * text host's text). A change means the body is rebuilt.
   * · content — the texts of the markdown text items and of the raw output. A
   * content-only change is patched into the existing nodes (patchBodyContent):
   * a running command streams output on every update, and a rebuild per chunk
   * re-ran every diff, re-asked markdown and lost the reader's selection/scroll.
   *
   * Most 'tool_call_update's change only the status, which lives in the head, and
   * cost neither. INV-H: every field the body RENDERS must be in one of the two
   * parts, or a change to it leaves the card permanently stale.
   */
  function bodySignature(tool) {
    // [CUSTOM- The leading 'cmd:' is a HASH, not a length —
    // see fingerprintText for why a length is not a safe change signal.
    var parts = ['cmd:' + signatureText(tool.command)];
    // [CUSTOM- The body's Read markdown key depends on kind; INV-H applies.
    parts.push('kind:' + (tool.kind || ''));
    // [CUSTOM- 正文那一段的标签取决于它（子 agent 的报告要标出来）—— INV-H：
    // 正文渲染读到的每个字段都得在这儿，漏一个就是"卡片永久停在旧样子"。
    parts.push('sub:' + ((tool.subagent && tool.subagent.type) || ''));
    var mode = outputMode(tool);
    parts.push('outmode:' + mode);
    var content = [];
    var locations = tool.locations || [];
    for (var i = 0; i < locations.length; i++) {
      parts.push('loc:' + signatureText(locations[i].path) + ':' + (locations[i].line || 0));
    }
    var items = tool.items || [];
    for (var j = 0; j < items.length; j++) {
      var item = items[j];
      if (item.type === 'diff') {
        parts.push('diff:' + item.path + ':' + signatureText(item.oldText) + ':' + signatureText(item.newText));
      } else if (item.type === 'terminal') {
        parts.push('term:' + item.terminalId);
      } else if (item.block) {
        var block = item.block;
        var textual = item.type === 'content' && block.type === 'text';
        // Every field any renderer reads, so a change cannot slip past the
        // signature (an under-covered field = permanently stale card). An image's
        // data URI is fingerprinted in the bounded form, never stringified.
        parts.push('blk:' + block.type
          + ':' + (textual ? (isBlank(block.text) ? 'blank' : 'text') : signatureText(block.text))
          + ':' + (block.type === 'image' ? signatureText(block.dataUri) : '')
          + ':' + (block.uri || '')
          + ':' + (block.name || '')
          + ':' + (block.title || '')
          + ':' + (block.mimeType || '')
          + ':' + (block.byteLength || 0));
        if (textual) { content.push('t' + j + ':' + signatureText(block.text)); }
      }
    }
    if (mode) { content.push('out:' + signatureText(tool.output)); }
    var layout = parts.join('|');
    return { layout: layout, full: layout + '||' + content.join('|') };
  }

  // [CUSTOM- Collapsed tool cards keep only their head until the reader opens them.
  // Building every body eagerly (and re-building it on every output chunk) was the
  // long-session jank source: hundreds of hidden markdown hosts cost DOM construction
  // and markdown round-trips for cards nobody has open.
  var lazyBodies = new WeakMap();

  /**
   * Build a collapsed card's body on first open. Returns true when this call built it.
   * Idempotent; also refreshes the body signature to the latest tool view model.
   */
  function materializeBody(body) {
    if (!body) { return false; }
    var pending = lazyBodies.get(body);
    if (!pending) { return false; }
    lazyBodies.delete(body);
    fillToolBody(body, pending.tool, pending.entryId, pending.slotPrefix);
    var wrap = body.parentNode;
    if (wrap && wrap.setAttribute) {
      var signature = bodySignature(pending.tool);
      wrap.setAttribute('data-body-sig', signature.full);
      wrap.setAttribute('data-body-layout', signature.layout);
    }
    return true;
  }

  // [CUSTOM- pre.tool-raw -> the output text it shows, for the append-only patch.
  var rawOutputs = new WeakMap();

  function itemHost(body, key) {
    var hosts = body.querySelectorAll('.tool-text');
    for (var i = 0; i < hosts.length; i++) {
      if (hosts[i].getAttribute('data-tool-item') === key) { return hosts[i]; }
    }
    return null;
  }

  /**
   * [CUSTOM- Same layout, new texts: patch the existing hosts instead of
   * rebuilding the body. A markdown host keeps its current HTML until the new
   * rendering arrives (no blank flash); raw output that only GREW gets just the
   * new suffix appended, so a selection or inner scroll inside it survives.
   * Returns false when a host is missing — the caller then rebuilds.
   */
  function patchBodyContent(body, tool, entryId, slotPrefix) {
    var items = tool.items || [];
    for (var j = 0; j < items.length; j++) {
      var item = items[j];
      if (item.type !== 'content' || !item.block || item.block.type !== 'text' || isBlank(item.block.text)) { continue; }
      var key = 'i' + j + ':' + (item.path || '');
      var host = itemHost(body, key);
      if (!host) { return false; }
      var fp = signatureText(item.block.text);
      if (host.getAttribute('data-text-sig') === fp) { continue; }
      markdownText(host, (slotPrefix || '') + (entryId || '') + '#' + key, entryId || '',
        toolMarkdownSource(item.block.text, tool), readContextKey(tool));
      host.setAttribute('data-text-sig', fp);
    }
    var mode = outputMode(tool);
    if (mode === 'md') {
      var mdHost = itemHost(body, 'raw');
      if (!mdHost) { return false; }
      markdownText(mdHost, (slotPrefix || '') + (entryId || '') + '#raw', entryId || '', tool.output, readContextKey(tool));
    } else if (mode === 'raw') {
      var pre = body.querySelector('.tool-raw');
      if (!pre) { return false; }
      var next = String(tool.output);
      var shown = rawOutputs.get(pre);
      var last = pre.lastChild;
      if (typeof shown === 'string' && next.length >= shown.length && next.lastIndexOf(shown, 0) === 0
        && last && last.nodeType === 3 && last.appendData) {
        if (next.length > shown.length) { last.appendData(next.slice(shown.length)); }
      } else if (shown !== next) {
        pre.textContent = next;
      }
      rawOutputs.set(pre, next);
    }
    return true;
  }

  /** Status glyph plus its hover tip; the tip is rewritten wherever the glyph is. */
  function applyStatusTip(span, status) {
    var text = STATUS_TITLE[status] || 'Status';
    span.title = text;
    span.setAttribute('aria-label', text);
  }

  /** Build the status span for a fresh card head. */
  function statusSpan(status) {
    var span = NS.dom.el('span', 'tool-status tc-' + status, STATUS_GLYPH[status] || '\\u2022');
    applyStatusTip(span, status);
    return span;
  }

  /** Build the DOM for a tool call. */
  function render(tool, entryId, options) {
    var el = NS.dom.el;
    var slotPrefix = options && options.slotPrefix ? String(options.slotPrefix) : '';
    var lazy = !!(options && options.lazy);
    var wrap = el('div', 'tool');
    wrap.setAttribute('data-tool-id', tool.toolCallId);
    if (tool.parentId) { wrap.setAttribute('data-parent-id', tool.parentId); }

    // [CUSTOM- A real <button> — see the diff head above.
    var head = el('button', 'tool-head');
    head.type = 'button';
    head.setAttribute('data-tool-toggle', '1');
    head.setAttribute('aria-expanded', 'false');
    // [CUSTOM- Type icon first, then the caret/status/kind/title.
    // The head is never cleared wholesale (update only rewrites the status,
    // kind and title spans), so the icon survives every patch.
    var icon = NS.icons && NS.icons.toolIcon ? NS.icons.toolIcon() : null;
    if (icon) { head.appendChild(icon); }
    head.appendChild(el('span', 'tool-caret', '\\u25b8'));
    head.appendChild(statusSpan(tool.status));
    head.appendChild(el('span', 'tool-kind', KIND_LABEL[tool.kind] || 'Tool'));
    // [CUSTOM- The agent's own tool name, when it reported one.
    applyToolName(head, tool);
    // [CUSTOM- …and the sub-agent marker, when this call delegated.
    applySubagent(head, tool);
    var title = el('span', 'tool-title', headLabel(tool) || tool.toolCallId);
    title.title = tool.title || '';
    head.appendChild(title);
    applyDuration(head, tool);
    if (tool.inferredParent) {
      head.appendChild(inferredMarker());
    }
    // [CUSTOM- Details rail entry point. A real <button> in the head ROW (not inside
    // the head button — nested buttons are invalid) so it is keyboard reachable.
    // stopPropagation keeps it from reaching the card's own toggle delegates.
    var headRow = el('div', 'tool-head-row');
    headRow.appendChild(head);
    var detailBtn = el('button', 'tool-open-detail', '\\u2922');
    detailBtn.type = 'button';
    detailBtn.title = 'Open details in the sidebar';
    detailBtn.setAttribute('aria-label', 'Open details in the sidebar');
    detailBtn.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      if (NS.detailPane) { NS.detailPane.open(entryId); }
    });
    headRow.appendChild(detailBtn);
    wrap.appendChild(headRow);

    var body = el('div', 'tool-body');
    // [CUSTOM- Collapsed by default, for EVERY kind — including a
    // command-line call. 117 opened those automatically (the official panel shows
    // IN/OUT inline) and the user rejected it: a long session turns into a wall of
    // command output. IN/OUT is one click away, and the head shows the agent's
    // description so the reader knows what is behind the caret.
    body.hidden = true;
    if (lazy) {
      lazyBodies.set(body, {tool: tool, entryId: entryId, slotPrefix: slotPrefix});
    } else {
      fillToolBody(body, tool, entryId, slotPrefix);
      var signature = bodySignature(tool);
      wrap.setAttribute('data-body-sig', signature.full);
      wrap.setAttribute('data-body-layout', signature.layout);
    }
    wrap.appendChild(body);
    return wrap;
  }

  /**
   * [CUSTOM- Put the agent's own tool name in the card head ("Bash" /
   * "Read" / "Edit"), when it reported one.
   *
   * It sits NEXT TO the kind chip rather than replacing it: the kind is ACP's
   * coarse vocabulary (Run / Read / Edit / Search), the name is the specific tool,
   * and both are useful — the kind is what a non-Claude agent can always provide.
   * Absent for any agent that publishes no _meta, so the chip has to be
   * addable, removable AND patchable (a placeholder card becomes the real card via
   * 'update', which is the path that once lost 'locations').
   */
  function applyToolName(head, tool) {
    var name = tool.toolName || '';
    var node = head.querySelector('.tool-name');
    if (!name) {
      if (node && node.parentNode) { node.parentNode.removeChild(node); }
      return;
    }
    if (node) { node.textContent = name; return; }
    node = NS.dom.el('span', 'tool-name', name);
    var title = head.querySelector('.tool-title');
    if (title) { head.insertBefore(node, title); } else { head.appendChild(node); }
  }

  /**
   * [CUSTOM- Mark a card whose call delegated to a **sub-agent**.
   *
   * The user's question ("有的消息是主 agent 输出，有的是子 agent 输出，能区分吗？") has a
   * partial answer in the data: ACP has no "who said this" field, but Claude Code returns a
   * sub-agent's report as the RESULT of the delegating call and names the sub-agent there.
   * So the card gets a chip — the head is visible even when the card is collapsed, which is
   * exactly where "whose words are these?" is asked. The tooltip carries the rest of what
   * the same payload reported (id / model / tokens / wall time).
   *
   * Same add/remove/patch shape as 'applyToolName': the head is never rebuilt, so the chip
   * has to be creatable, removable AND patchable.
   */
  function applySubagent(head, tool) {
    var sub = tool.subagent;
    var node = head.querySelector('.tool-subagent');
    if (!sub || !sub.type) {
      if (node && node.parentNode) { node.parentNode.removeChild(node); }
      return;
    }
    var label = 'subagent \\u00b7 ' + sub.type;
    if (node) { node.textContent = label; }
    else {
      node = NS.dom.el('span', 'tool-subagent', label);
      var title = head.querySelector('.tool-title');
      if (title) { head.insertBefore(node, title); } else { head.appendChild(node); }
    }
    var details = ['Sub-agent ' + sub.type];
    if (sub.model) { details.push(sub.model); }
    if (typeof sub.tokens === 'number') { details.push(sub.tokens + ' tokens'); }
    if (typeof sub.durationMs === 'number' && NS.dom && NS.dom.duration) {
      var took = NS.dom.duration(sub.durationMs);
      if (took) { details.push(took); }
    }
    if (sub.agentId) { details.push(sub.agentId); }
    // [CUSTOM- The instruction the main agent gave it (rawInput.prompt),
    // truncated so the tooltip stays scannable. The full text is in the card body
    // (the first content item of an Agent call is the prompt itself).
    if (sub.prompt) {
      var snippet = String(sub.prompt).replace(/\s+/g, ' ').trim();
      if (snippet.length > 200) { snippet = snippet.slice(0, 197) + '…'; }
      details.push('Prompt: ' + snippet);
    }
    node.title = details.join(' \\u00b7 ');
  }

  /**
   * [CUSTOM- Put the call's duration in the card head, once it has
   * finished. A still-running call shows nothing: the pulsing status glyph already
   * says "in progress", and a live counter would mean a ticking re-render.
   *
   * Used by BOTH render and update — the duration appears on the update that
   * reports completion, so the update path must be able to create the span (the
   * same gap that made 027's shell permanent).
   */
  function applyDuration(head, tool) {
    // [CUSTOM- 工具自己报的耗时（秒）优先于 host 算的 elapsedMs
    // （后者含传输与渲染开销）。两者都在时显示工具的版本。
    var ms = tool.toolElapsedSeconds !== undefined
      ? tool.toolElapsedSeconds * 1000
      : tool.elapsedMs;
    var label = NS.dom.duration(ms);
    var node = head.querySelector('.tool-time');
    if (!label) {
      if (node && node.parentNode) { node.parentNode.removeChild(node); }
      return;
    }
    if (!node) {
      node = NS.dom.el('span', 'tool-time');
      head.appendChild(node);
    }
    node.textContent = label;
    node.title = tool.toolElapsedSeconds !== undefined
      ? 'Reported by the tool: ' + label
      : 'This tool call took ' + label;
  }

  function inferredMarker() {
    var marker = NS.dom.el('span', 'tool-inferred', '?');
    marker.title = 'Sub-agent relationship inferred — ACP has no nesting concept, so this link '
      + 'was derived from tool timings and outputs and may be wrong.';
    return marker;
  }

  /** Apply a fresh view model to an existing card. */
  function update(node, tool, entryId, options) {
    if (!node) { return; }
    var slotPrefix = options && options.slotPrefix ? String(options.slotPrefix) : '';

    // Parent link can appear (or disappear) on any update, since the strategy
    // re-runs and a parent's output may only reveal the link at its end.
    if (tool.parentId) {
      node.setAttribute('data-parent-id', tool.parentId);
    } else {
      node.removeAttribute('data-parent-id');
    }
    var head = node.querySelector('.tool-head');
    var existingMarker = node.querySelector('.tool-inferred');
    if (head && tool.inferredParent && !existingMarker) {
      head.appendChild(inferredMarker());
    } else if (existingMarker && !tool.inferredParent) {
      existingMarker.parentNode.removeChild(existingMarker);
    }

    var status = node.querySelector('.tool-status');
    if (status) {
      status.className = 'tool-status tc-' + tool.status;
      status.textContent = STATUS_GLYPH[tool.status] || '\\u2022';
      applyStatusTip(status, tool.status);
    }
    // [CUSTOM- The kind label is patchable too: a card built from a
    // placeholder starts as "Tool" and must pick up the real kind (Read / Edit /
    // Run / …) when the view model finally arrives.
    var kind = node.querySelector('.tool-kind');
    if (kind) { kind.textContent = KIND_LABEL[tool.kind] || 'Tool'; }
    // [CUSTOM- Same reason as the kind label above: a card built from
    // a placeholder starts without a tool name and must pick it up on the update
    // that finally carries the view model.
    if (head) { applyToolName(head, tool); applySubagent(head, tool); }
    // [CUSTOM- ...and the description, which arrives on a later update
    // than the first paint (see headLabel). The old inline version overwrote the
    // label with tool.title only, which would have reverted a described card to the
    // command line on every subsequent chunk.
    if (head) { applyHeadLabel(head, tool); }
    // [CUSTOM- The duration only exists once the call has finished,
    // which arrives on an update — so it has to be applied here too.
    if (head) { applyDuration(head, tool); }
    var body = node.querySelector('.tool-body');
    if (body) {
      // [CUSTOM- Keep the deferred tool view in step while the card stays collapsed.
      // The body (and its body signature) is built only when the card is opened; once
      // built, the normal incremental update path below keeps it current.
      var lazy = lazyBodies.get(body);
      if (lazy) {
        lazy.tool = tool;
        if (entryId) { lazy.entryId = entryId; }
        if (slotPrefix) { lazy.slotPrefix = slotPrefix; }
        if (body.hidden) {
          var inTranscriptDeferred = !node.closest || !!node.closest('.messages');
          if (inTranscriptDeferred && node.parentNode) { refreshGroupingSoon(node.parentNode); }
          return;
        }
        materializeBody(body);
      }
      // [CUSTOM- Rebuild through the shared builder (so 'locations'
      // arriving late are actually rendered) while carrying over the user's
      // expansion state — and skip the whole rebuild when nothing the body
      // renders has changed (which is the common case: updates usually only
      // move the status).
      var signature = bodySignature(tool);
      var previous = node.getAttribute('data-body-sig');
      var previousLayout = node.getAttribute('data-body-layout');
      if (previous !== signature.full) {
        var patched = previousLayout === signature.layout && patchBodyContent(body, tool, entryId, slotPrefix);
        if (!patched) {
          var expansion = captureExpansion(body);
          fillToolBody(body, tool, entryId, slotPrefix);
          applyExpansion(body, expansion);
        }
        node.setAttribute('data-body-sig', signature.full);
        node.setAttribute('data-body-layout', signature.layout);
      }
    }
    // [CUSTOM- Coalesced, not synchronous: this runs on every
    // output chunk of a running command (see refreshGroupingSoon).
    // Only the transcript copy owns the grouping indicators: the Details copy lives
    // outside #messages and would otherwise report "no children" and hide the
    // header's sub-agent toggle.
    var inTranscript = !node.closest || !!node.closest('.messages');
    if (inTranscript && node.parentNode) { refreshGroupingSoon(node.parentNode); }
  }

  /**
   * [CUSTOM- Coalesced 'refreshGrouping' — at most one full walk
   * per animation frame.
   *
   * 'refreshGrouping' is a 'querySelectorAll' over the whole transcript, and
   * 'update()' used to run it **synchronously** on every tool update — which is
   * the common case, since a running command emits one update per output chunk.
   * 'transcriptView' already coalesced it for the append path via the shared
   * rAF queue; the coalescer now lives here, next to the function it coalesces,
   * so both paths use it and there is no second copy to forget.
   */
  var groupingPending = false;
  var groupingRoot = null;

  function refreshGroupingSoon(root) {
    if (root) { groupingRoot = root; }
    if (groupingPending) { return; }
    groupingPending = true;
    NS.dom.schedule(function () {
      groupingPending = false;
      var target = groupingRoot;
      groupingRoot = null;
      if (target) { refreshGrouping(target); }
    });
  }

  /**
   * Recompute grouping indicators across a transcript.
   *
   * Children stay in the transcript in arrival (chronological) order — that is
   * the honest ordering given the links are inferred — and grouping is applied
   * purely visually: indentation, a connector, and a step count on the parent.
   * The "flat" toggle only flips a class, so no re-render is needed.
   */
  function refreshGrouping(root) {
    if (!root || !root.querySelectorAll) { return; }
    var cards = root.querySelectorAll('.tool[data-tool-id]');
    var counts = {};
    var i;
    for (i = 0; i < cards.length; i++) {
      var pid = cards[i].getAttribute('data-parent-id');
      if (pid) { counts[pid] = (counts[pid] || 0) + 1; }
    }

    var anyChildren = false;
    for (i = 0; i < cards.length; i++) {
      var card = cards[i];
      var id = card.getAttribute('data-tool-id');
      var n = counts[id] || 0;
      if (n > 0) { anyChildren = true; }

      var badge = card.querySelector('.tool-steps');
      if (n > 0) {
        if (!badge) {
          var head = card.querySelector('.tool-head');
          if (head) {
            badge = NS.dom.el('span', 'tool-steps');
            head.appendChild(badge);
          }
        }
        if (badge) { badge.textContent = n + (n === 1 ? ' step' : ' steps'); }
      } else if (badge && badge.parentNode) {
        badge.parentNode.removeChild(badge);
      }
    }

    // The toggle only makes sense when something is actually grouped.
    var toggle = NS.dom.qs('nestToggle');
    if (toggle) { toggle.hidden = !anyChildren; }
  }

  NS.toolCallView = {
    render: render,
    update: update,
    materialize: materializeBody,
    refreshGrouping: refreshGrouping,
    // [CUSTOM- The coalesced form — the one every caller should
    // use unless it is already inside a rAF pass (transcriptView's delegate).
    refreshGroupingSoon: refreshGroupingSoon,
    isBlank: isBlank,
    // [CUSTOM- Tool text rides the same markdown round-trip as
    // assistant prose: these three are what boot.ts and transcriptView need.
    pendingMarkdownItems: pendingMarkdownItems,
    applyMarkdown: applyMarkdown,
    resetMarkdown: resetMarkdown,
    // Reused by transcriptView for 'content' entries (non-text message
    // blocks) so there is exactly one renderer per ContentBlock variant.
    renderContentItem: renderContentItem
  };
})(window.__vac = window.__vac || {});
`;
