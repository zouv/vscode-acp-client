// [CUSTOM- Agent map（2026-11-09）：底栏 "N Agents" 徽标 + 子 agent 树面板。
//
// 全部状态来自宿主下发的 `agentMap` 快照；本模块只渲染、不推断。
// 面板**关闭时不渲染也不量布局**；只有面板打开时才起 1s 的 elapsed 计时器。
export const agentMapClient = `
(function (NS) {
  'use strict';

  var btn = null;
  var panel = null;
  var closeBtn = null;
  var subtitle = null;
  var list = null;
  var detail = null;
  var splitter = null;
  var resizeX = null;
  var resizeY = null;
  var focusId = null;
  var snapshot = null;
  var open = false;
  var selectedId = null;
  var elapsedCells = [];
  var tickTimer = null;
  var layoutBySession = {};
  var rowsById = {};
  var MIN_WIDTH = 260;
  var MIN_HEIGHT = 180;
  var MIN_DETAIL = 48;
  var RESERVED_LIST = 96;

  function countOf(nodes) {
    var total = 0;
    for (var i = 0; i < nodes.length; i++) {
      total += 1 + countOf(nodes[i].children || []);
    }
    return total;
  }

  function stateLabel(state) {
    if (state === 'requires_action') { return 'Needs input'; }
    if (state === 'running') { return 'Running'; }
    if (state === 'idle') { return 'Idle'; }
    if (state === 'failed') { return 'Failed'; }
    if (state === 'cancelled') { return 'Cancelled'; }
    return 'Unknown';
  }

  function isRunning(state) {
    return state === 'running' || state === 'requires_action';
  }

  function fmtNumber(value) {
    if (typeof value !== 'number' || !isFinite(value)) { return ''; }
    if (value < 1000) { return String(Math.round(value)); }
    if (value < 1000000) { return (value / 1000).toFixed(value < 10000 ? 1 : 0) + 'k'; }
    return (value / 1000000).toFixed(1) + 'M';
  }

  function fmtCost(amount) {
    if (typeof amount !== 'number' || !isFinite(amount)) { return ''; }
    return '$' + (amount < 0.01 ? amount.toFixed(4) : amount.toFixed(2));
  }

  function elapsedMs(node) {
    if (isRunning(node.state) && typeof node.startedAt === 'number') {
      return Math.max(0, Date.now() - node.startedAt);
    }
    if (typeof node.durationMs === 'number') { return node.durationMs; }
    if (typeof node.startedAt === 'number' && typeof node.endedAt === 'number') {
      return Math.max(0, node.endedAt - node.startedAt);
    }
    return null;
  }

  function elapsedText(node) {
    var ms = elapsedMs(node);
    return ms === null ? '—' : NS.dom.duration(ms);
  }

  function tokenText(node) {
    if (typeof node.totalTokens === 'number') { return fmtNumber(node.totalTokens) + ' tok'; }
    if (typeof node.contextUsed === 'number' && typeof node.contextSize === 'number') {
      return fmtNumber(node.contextUsed) + '/' + fmtNumber(node.contextSize);
    }
    return '—';
  }

  function displayName(node) {
    if (node.title) { return node.title; }
    if (node.description) { return node.description; }
    return String(node.agentId || '').slice(0, 8);
  }

  function renderBadge() {
    if (!btn) { return; }
    var total = snapshot ? countOf(snapshot.agents || []) : 0;
    btn.hidden = !focusId || total === 0;
    if (btn.hidden) { return; }
    var running = typeof snapshot.running === 'number' ? snapshot.running : 0;
    // [CUSTOM- 统一成底栏 pill 样式（与 picker-btn 同规格）；显示子代理总数，
    // 运行中用 class 高亮 + tooltip 写清，避免"有历史 agent 却显示 0 Agents"。
    NS.dom.clear(btn);
    var glyph = NS.icons && NS.icons.icon
      ? NS.icons.icon('agent', 'picker-icon')
      : null;
    if (glyph) { btn.appendChild(glyph); }
    btn.appendChild(NS.dom.el('span', 'picker-label',
      total + (total === 1 ? ' Agent' : ' Agents')));
    btn.title = total + (total === 1 ? ' agent' : ' agents') + ' · ' + running + ' running';
    btn.className = 'agent-map-btn' + (running > 0 ? ' running' : '') + (open ? ' open' : '');
  }

  function stopTick() {
    if (tickTimer !== null && window.clearInterval) { window.clearInterval(tickTimer); }
    tickTimer = null;
  }

  function startTick() {
    if (tickTimer !== null || !window.setInterval) { return; }
    tickTimer = window.setInterval(function () {
      for (var i = 0; i < elapsedCells.length; i++) {
        var cell = elapsedCells[i];
        var ms = elapsedMs(cell.node);
        cell.el.textContent = ms === null ? '—' : NS.dom.duration(ms);
      }
    }, 1000);
  }

  function field(label, value) {
    var row = NS.dom.el('div', 'agent-map-field');
    row.appendChild(NS.dom.el('span', 'agent-map-field-label', label));
    row.appendChild(NS.dom.el('span', 'agent-map-field-value', value));
    return row;
  }

  function findNode(list, id) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].agentId === id) { return list[i]; }
      var found = findNode(list[i].children || [], id);
      if (found) { return found; }
    }
    return null;
  }

  function renderDetail() {
    if (!detail) { return; }
    NS.dom.clear(detail);
    var node = snapshot && selectedId ? findNode(snapshot.agents || [], selectedId) : null;
    if (splitter) { splitter.hidden = !node; }
    if (!node) { detail.hidden = true; return; }
    detail.hidden = false;
    detail.appendChild(field('State', stateLabel(node.state)));
    detail.appendChild(field('Duration', elapsedText(node)));
    if (node.model) { detail.appendChild(field('Model', node.model)); }
    var tokens = tokenText(node);
    detail.appendChild(field('Tokens', tokens));
    if (typeof node.toolUses === 'number') { detail.appendChild(field('Tool calls', fmtNumber(node.toolUses))); }
    var cost = fmtCost(node.costUsd);
    if (cost) { detail.appendChild(field('Cost', cost)); }
    if (node.description) { detail.appendChild(field('Description', node.description)); }
    if (node.summary) { detail.appendChild(field('Summary', node.summary)); }
    if (node.lastToolName) { detail.appendChild(field('Last tool', node.lastToolName)); }
    if (node.error) { detail.appendChild(field('Error', node.error)); }
    if (isRunning(node.state) && node.canCancel) {
      var stop = NS.dom.el('button', 'agent-map-stop', 'Stop');
      stop.type = 'button';
      stop.setAttribute('data-agent-id', node.agentId);
      detail.appendChild(stop);
    }
  }

  function rowNode(node, depth) {
    var row = rowsById[node.agentId];
    if (!row) {
      row = NS.dom.el('div', 'agent-map-row');
      row.setAttribute('data-agent-id', node.agentId);
      var dot = NS.dom.el('span', 'agent-map-dot');
      var name = NS.dom.el('span', 'agent-map-name');
      var time = NS.dom.el('span', 'agent-map-time');
      var tokens = NS.dom.el('span', 'agent-map-tokens');
      row.appendChild(dot);
      row.appendChild(name);
      row.appendChild(time);
      row.appendChild(tokens);
      row._name = name;
      row._time = time;
      row._tokens = tokens;
      rowsById[node.agentId] = row;
    }
    var cls = 'agent-map-row state-' + node.state + (node.agentId === selectedId ? ' selected' : '');
    if (row.className !== cls) { row.className = cls; }
    row.style.paddingLeft = depth > 0 ? (depth * 14) + 'px' : '';
    var label = displayName(node);
    if (row._name.textContent !== label) { row._name.textContent = label; }
    var timeText = elapsedText(node);
    if (row._time.textContent !== timeText) { row._time.textContent = timeText; }
    var tokenLabel = tokenText(node);
    if (row._tokens.textContent !== tokenLabel) { row._tokens.textContent = tokenLabel; }
    // [CUSTOM- 只有 running 的 elapsed 会变：历史行不参与 1s 重写。
    if (isRunning(node.state) && typeof node.startedAt === 'number') {
      elapsedCells.push({ node: node, el: row._time });
    }
    return row;
  }

  function appendRows(nodes, depth, out) {
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      out.push(rowNode(node, depth));
      appendRows(node.children || [], depth + 1, out);
    }
  }

  function renderPanel() {
    if (!panel || !list) { return; }
    var agents = snapshot ? (snapshot.agents || []) : [];
    var total = countOf(agents);
    if (total === 0) { closePanel(); return; }
    if (subtitle) { subtitle.textContent = total + ' agents · click an agent for details'; }
    elapsedCells = [];
    var rows = [];
    appendRows(agents, 0, rows);
    // Reuse row nodes so a 200ms snapshot does not rebuild an 80-row list and
    // throw away the scroll position while sub-agents are streaming.
    for (var i = 0; i < rows.length; i++) {
      if (list.childNodes[i] !== rows[i]) {
        list.insertBefore(rows[i], list.childNodes[i] || null);
      }
    }
    while (list.childNodes.length > rows.length) {
      list.removeChild(list.childNodes[list.childNodes.length - 1]);
    }
    var live = {};
    for (var r = 0; r < rows.length; r++) {
      live[rows[r].getAttribute('data-agent-id')] = true;
    }
    for (var id in rowsById) {
      if (Object.prototype.hasOwnProperty.call(rowsById, id) && !live[id]) { delete rowsById[id]; }
    }
    if (selectedId && !findNode(agents, selectedId)) { selectedId = null; }
    renderDetail();
  }

  function layoutKey() { return focusId || 'default'; }

  function currentLayout() {
    var key = layoutKey();
    if (!layoutBySession[key] || typeof layoutBySession[key] !== 'object') { layoutBySession[key] = {}; }
    return layoutBySession[key];
  }

  function clamp(value, min, max) {
    if (value < min) { return min; }
    if (value > max) { return max; }
    return value;
  }

  function parentWidth() {
    var parent = panel && panel.parentNode;
    return parent && parent.clientWidth ? parent.clientWidth : 0;
  }

  function maxPanelHeight() {
    var viewport = window.innerHeight || 900;
    return Math.max(MIN_HEIGHT, viewport - 120);
  }

  function persistLayout() {
    if (NS.boot && NS.boot.persistUi) {
      NS.boot.persistUi({ agentMapLayoutBySession: layoutBySession });
    }
  }

  function applyLayout() {
    if (!panel) { return; }
    var stored = currentLayout();
    if (typeof stored.width === 'number' && stored.width > 0) {
      var maxW = parentWidth();
      var width = maxW > 0 ? clamp(stored.width, Math.min(MIN_WIDTH, maxW), maxW) : stored.width;
      panel.style.width = Math.round(width) + 'px';
      panel.style.right = 'auto';
    } else {
      panel.style.width = '';
      panel.style.right = '';
    }
    if (typeof stored.height === 'number' && stored.height > 0) {
      panel.style.height = Math.round(clamp(stored.height, MIN_HEIGHT, maxPanelHeight())) + 'px';
    } else {
      panel.style.height = '';
    }
    if (detail) {
      if (typeof stored.detailHeight === 'number' && stored.detailHeight > 0) {
        detail.style.height = Math.round(clamp(stored.detailHeight, MIN_DETAIL, 900)) + 'px';
      } else {
        detail.style.height = '';
      }
    }
  }

  function beginDrag(event, onMove, onEnd) {
    if (!event || (typeof event.button === 'number' && event.button !== 0)) { return; }
    if (event.preventDefault) { event.preventDefault(); }
    if (event.stopPropagation) { event.stopPropagation(); }
    var startX = typeof event.clientX === 'number' ? event.clientX : 0;
    var startY = typeof event.clientY === 'number' ? event.clientY : 0;
    var startWidth = panel.offsetWidth || 0;
    var startHeight = panel.offsetHeight || 0;
    var startDetail = detail ? (detail.offsetHeight || 0) : 0;
    if (document.body && document.body.classList) { document.body.classList.add('agent-map-resizing'); }
    function move(e) {
      if (!e) { return; }
      var dx = (typeof e.clientX === 'number' ? e.clientX : startX) - startX;
      var dy = (typeof e.clientY === 'number' ? e.clientY : startY) - startY;
      onMove(dx, dy, { startWidth: startWidth, startHeight: startHeight, startDetail: startDetail });
      if (e.preventDefault) { e.preventDefault(); }
    }
    function up() {
      document.removeEventListener('pointermove', move, true);
      document.removeEventListener('pointerup', up, true);
      document.removeEventListener('pointercancel', up, true);
      if (document.body && document.body.classList) { document.body.classList.remove('agent-map-resizing'); }
      if (onEnd) { onEnd(); }
      persistLayout();
    }
    document.addEventListener('pointermove', move, true);
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
  }

  function initResizeHandles() {
    if (splitter) {
      splitter.addEventListener('pointerdown', function (event) {
        if (!detail || detail.hidden) { return; }
        var maxDetail = Math.max(MIN_DETAIL, (panel.offsetHeight || 0) - RESERVED_LIST);
        beginDrag(event, function (dx, dy, start) {
          var next = clamp(start.startDetail - dy, MIN_DETAIL, maxDetail);
          detail.style.height = Math.round(next) + 'px';
          currentLayout().detailHeight = Math.round(next);
        });
      });
    }
    if (resizeX) {
      resizeX.addEventListener('pointerdown', function (event) {
        var maxW = parentWidth() || Math.max(MIN_WIDTH, 720);
        beginDrag(event, function (dx, dy, start) {
          var next = clamp(start.startWidth + dx, Math.min(MIN_WIDTH, maxW), maxW);
          panel.style.width = Math.round(next) + 'px';
          panel.style.right = 'auto';
          currentLayout().width = Math.round(next);
        });
      });
    }
    if (resizeY) {
      resizeY.addEventListener('pointerdown', function (event) {
        beginDrag(event, function (dx, dy, start) {
          var next = clamp(start.startHeight - dy, MIN_HEIGHT, maxPanelHeight());
          panel.style.height = Math.round(next) + 'px';
          currentLayout().height = Math.round(next);
          if (detail && !detail.hidden) {
            var stored = currentLayout().detailHeight || detail.offsetHeight || 0;
            var maxDetail = Math.max(MIN_DETAIL, next - RESERVED_LIST);
            var clamped = clamp(stored, MIN_DETAIL, maxDetail);
            if (clamped !== stored) {
              detail.style.height = Math.round(clamped) + 'px';
              currentLayout().detailHeight = Math.round(clamped);
            }
          }
        });
      });
    }
  }

  function openPanel() {
    if (!panel) { return; }
    var total = snapshot ? countOf(snapshot.agents || []) : 0;
    if (total === 0) { return; }
    open = true;
    panel.hidden = false;
    applyLayout();
    renderBadge();
    renderPanel();
    startTick();
  }

  function closePanel() {
    open = false;
    if (panel) { panel.hidden = true; }
    stopTick();
    renderBadge();
  }

  function togglePanel() {
    if (open) { closePanel(); } else { openPanel(); }
  }

  function setFocus(sessionId) {
    if (sessionId === focusId) { return; }
    focusId = sessionId || null;
    snapshot = null;
    selectedId = null;
    rowsById = {};
    if (list) { NS.dom.clear(list); }
    closePanel();
    applyLayout();
    renderBadge();
    if (focusId) { NS.bridge.post({ type: 'requestAgentMap', sessionId: focusId }); }
  }

  function setSnapshot(message) {
    if (!message || message.sessionId !== focusId) { return; }
    snapshot = { running: typeof message.running === 'number' ? message.running : 0, agents: message.agents || [] };
    if (selectedId && !findNode(snapshot.agents, selectedId)) { selectedId = null; }
    renderBadge();
    if (open) { renderPanel(); }
  }

  function choose(agentId) {
    selectedId = agentId;
    renderPanel();
  }

  function stopAgent(agentId) {
    if (!focusId || !agentId) { return; }
    NS.bridge.post({ type: 'stopAgent', sessionId: focusId, agentId: agentId });
  }

  function init() {
    btn = NS.dom.qs('agentMapBtn');
    panel = NS.dom.qs('agentMapPanel');
    closeBtn = NS.dom.qs('agentMapClose');
    subtitle = NS.dom.qs('agentMapSubtitle');
    list = NS.dom.qs('agentMapList');
    detail = NS.dom.qs('agentMapDetail');
    splitter = NS.dom.qs('agentMapSplitter');
    resizeX = NS.dom.qs('agentMapResizeX');
    resizeY = NS.dom.qs('agentMapResizeY');
    if (NS.boot && NS.boot.recallUi) {
      var ui = NS.boot.recallUi();
      var saved = ui && ui.agentMapLayoutBySession;
      if (saved && typeof saved === 'object') {
        for (var key in saved) {
          if (Object.prototype.hasOwnProperty.call(saved, key) && saved[key] && typeof saved[key] === 'object') {
            layoutBySession[key] = saved[key];
          }
        }
      }
    }
    if (splitter) { splitter.hidden = true; }
    initResizeHandles();
    if (btn) {
      btn.addEventListener('click', function (event) {
        if (event && event.preventDefault) { event.preventDefault(); }
        // [CUSTOM- openPanel 会重建按钮子节点（图标 + 标签），点击命中子节点时 target 会被摘离
        // DOM，冒泡到 document 后 btn.contains(target) 变 false 反而立刻关闭面板。
        if (event && event.stopPropagation) { event.stopPropagation(); }
        togglePanel();
      });
    }
    if (closeBtn) {
      closeBtn.addEventListener('click', function (event) {
        if (event && event.stopPropagation) { event.stopPropagation(); }
        closePanel();
      });
    }
    if (panel) {
      panel.addEventListener('click', function (event) {
        var target = event && event.target;
        var stop = target && target.closest ? target.closest('.agent-map-stop') : null;
        if (stop) {
          if (event.stopPropagation) { event.stopPropagation(); }
          stop.disabled = true;
          stopAgent(stop.getAttribute('data-agent-id'));
          return;
        }
        var row = target && target.closest ? target.closest('.agent-map-row') : null;
        if (row) {
          if (event.stopPropagation) { event.stopPropagation(); }
          choose(row.getAttribute('data-agent-id'));
        }
      });
    }
    document.addEventListener('click', function (event) {
      if (!open) { return; }
      var target = event && event.target;
      if (panel && panel.contains(target)) { return; }
      if (btn && btn.contains(target)) { return; }
      closePanel();
    }, false);
    document.addEventListener('keydown', function (event) {
      if (!open || !event || event.key !== 'Escape') { return; }
      if (event.preventDefault) { event.preventDefault(); }
      if (event.stopPropagation) { event.stopPropagation(); }
      closePanel();
    }, true);
  }

  NS.agentMap = {
    init: init,
    setFocus: setFocus,
    setSnapshot: setSnapshot,
    open: openPanel,
    close: closePanel,
    isOpen: function () { return open; }
  };
})(window.__vac = window.__vac || {});
`;
