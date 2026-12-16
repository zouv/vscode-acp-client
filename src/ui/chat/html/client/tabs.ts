// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 多会话标签行 + agent 选择器 + 会话头（标题 / usage 条）。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**。
export const tabsClient = `
(function (NS) {
  'use strict';

  var tabsEl = null;
  var stripEl = null;
  // [CUSTOM- 默认 Agent（vac.defaultAgent）的页签栏图标与下拉。
  var defaultAgentBtn = null;
  var defaultAgentMenu = null;
  // [CUSTOM- 草稿页地址栏上的 **Agent 切换**菜单（点品牌图标弹出；会话开始后图标不可点）。
  var draftAgentMenu = null;
  var draftAgentAnchor = null;
  var draftAgentDraftId = null;
  var tipEl = null;
  var cwdBtn = null;

  // [CUSTOM- 'drafts' are LOCAL tabs: a new session that does not
  // exist yet. They are client state on purpose — the host knows nothing about
  // them, so 'sessionsChanged' / 'boot' must never clear this list.
  var state = {
    sessions: [], focusedId: null, drafts: [], focusedDraftId: null,
    // [CUSTOM- 宿主的 vac.agents + 生效的 vac.defaultAgent；页签栏右侧的默认 Agent 图标用。
    agentChoices: [], defaultAgent: null,
  };
  // [CUSTOM- 「待恢复的会话」：本地 tab（宿主里还不存在），带 sessionId/agentName/cwd/title。
  // 与草稿一样是纯客户端状态 —— 点它才真去 load（懒恢复）；收到那个会话的 focus/sessionsChanged 时让位。
  var restoring = [];
  // [CUSTOM- 手工 tab 顺序（会话 id 数组）：宿主 globalState 里那份的本地副本
  // （uiPrefs 消息带回，见 applyPrefs）。**不在表里的会话按原顺序排在其后** —— 新会话永远
  // 不会因为"你没拖过它"而消失或跑到最前。
  var tabOrder = [];
  // [CUSTOM- 2026-12-03 页签分组（群组模式）：组定义 + 会话归属 + 收起状态。
  // 与 tabOrder 同一条工作区级 uiPrefs；草稿不参与（纯本地、没有稳定会话 id）。
  // 组顺序 = groups 数组顺序（创建顺序）；页签栏先渲染未分组，再按组顺序渲染分组段。
  var tabGroups = { groups: [], assignments: {}, collapsed: [], layout: [] };
  var groupSeq = 0;
  // [CUSTOM- 受控色板：只存 token id，CSS 变量让浅色/深色主题各自适配；不接受任意 hex。
  var GROUP_COLORS = [
    { id: 'blue', label: 'Blue', css: 'var(--vscode-charts-blue)' },
    { id: 'purple', label: 'Purple', css: 'var(--vscode-charts-purple)' },
    { id: 'green', label: 'Green', css: 'var(--vscode-charts-green)' },
    { id: 'orange', label: 'Orange', css: 'var(--vscode-charts-orange)' },
    { id: 'red', label: 'Red', css: 'var(--vscode-charts-red)' },
    { id: 'yellow', label: 'Yellow', css: 'var(--vscode-charts-yellow)' }
  ];
  // [CUSTOM- 草稿（本地页）的顺序与锚点（2026-11-12）。它们没有会话 id，不能进 tabOrder；
  // 但用户要求草稿也能拖拽、并且"新建到某个会话右侧"能生效，所以：
  // · draftOrder：草稿之间的相对顺序；
  // · draftAfter：draftId → 锚点 id（某个会话 / 待恢复 tab；'__front__' = 排在最前）。
  //   没有锚点的草稿追加在末尾（与旧行为一致）。纯客户端内存，刷新即丢（草稿本来也不持久化）。
  var draftOrder = [];
  var draftAfter = {};
  // 拖动中的会话 id。
  var dragId = null;
  // [CUSTOM- 2026-12-03] 正在拖动的分组图标 / 原生拖影抑制 / 恢复提问期间先不显示分组。
  var dragGroupId = null;
  var dragGhost = null;
  var insertEl = null;
  var groupsSuspended = true;
  // [CUSTOM- 宿主解析出的默认目录（随 boot 到达）。**没有聚焦会话**时地址栏
  // 显示它 —— 连接适配器（npx 下载）那几十秒里面板正是"已连接、还没有会话"，那时整格空着
  // 会看着像坏了（090 当初把这一格隐藏，代价就是这个）。它同时是草稿页地址栏的兜底文案。
  var defaultCwd = '';
  // [CUSTOM- Set when a tab was moved to by ARROW KEY, so the next
  // render can put DOM focus back on it (see setFocus).
  var tabFocusExpected = false;
  // [CUSTOM- 快捷键懒恢复的**全局单飞**闸门：任何一个恢复在途时，activateRelative
  // 一律 no-op。否则连续按键会让多个 load 晚到、依次把会话焦点抢回去。点击 tab 不走这里。
  // 宿主无论成败都会回 'restoreFinished'；pending 不设超时，避免慢加载时重复请求。
  var restorePending = {};
  // [CUSTOM- 快捷键从 tab 栏发起懒恢复时，真正的切换要等 load 回来；
  // 记住"恢复完成后把焦点还给新的活动 tab"，但用户若已把焦点移进输入框就不抢。
  // 意图从请求起一直保留到完成/取消；只有成功回执后才启动独立短超时清理。
  var RESTORE_FOCUS_INTENT_MS = 5000;
  var restoreFocusAfterId = {};
  var restoreFocusTimers = {};

  /**
   * [CUSTOM- Ordered tab models: real sessions first, then drafts.
   *
   * One list so that roving tabindex and the arrow keys work across BOTH kinds —
   * otherwise a focused draft would leave every real tab at 'tabIndex = -1' and
   * Tab could not reach them.
   */
  function tabModels() {
    var i;
    // [CUSTOM- 会话按**手工顺序**排（tabOrder 里没有的按原顺序接在后面）。
    // [CUSTOM- **待恢复的会话与真会话一起排**：它们本来就在上次那张 tabOrder 里，
    // 一起排队才恢复得出原来的位置（否则恢复出来的 tab 会全挤在真会话后面）。
    var entries = [];
    for (i = 0; i < state.sessions.length; i++) {
      entries.push({ kind: 'session', id: state.sessions[i].sessionId, summary: state.sessions[i] });
    }
    for (i = 0; i < restoring.length; i++) {
      entries.push({ kind: 'restore', id: restoring[i].sessionId, restore: restoring[i] });
    }
    var sideTabs = state.sessions.length > 0 && !!state.sessions[0].sideChat;
    if (tabOrder.length > 0 && !sideTabs) {
      var rank = {};
      for (i = 0; i < tabOrder.length; i++) { rank[tabOrder[i]] = i; }
      var known = [], unknown = [];
      for (i = 0; i < entries.length; i++) {
        if (rank[entries[i].id] === undefined) { unknown.push(entries[i]); }
        else { known.push(entries[i]); }
      }
      known.sort(function (a, b) { return rank[a.id] - rank[b.id]; });
      entries = known.concat(unknown);
    }
    // [CUSTOM- 草稿不再是"永远最后"：按 draftOrder 排，再按 draftAfter 的锚点插进
    // entries（同锚点按 draftOrder 依次排在锚点后面；'__front__' = 插到最前；
    // 锚点不存在的退回末尾）。这是"新建 Session 到右侧"与草稿拖拽排序的共同基础。
    var drafts = [];
    for (i = 0; i < state.drafts.length; i++) {
      drafts.push({ kind: 'draft', id: state.drafts[i].draftId, draft: state.drafts[i] });
    }
    var draftRank = {};
    for (i = 0; i < draftOrder.length; i++) { draftRank[draftOrder[i]] = i; }
    drafts.sort(function (a, b) {
      var ra = draftRank[a.id] === undefined ? 1e9 : draftRank[a.id];
      var rb = draftRank[b.id] === undefined ? 1e9 : draftRank[b.id];
      return ra - rb;
    });
    var insertTail = {};
    for (i = 0; i < drafts.length; i++) {
      var model = drafts[i];
      var anchor = draftAfter[model.id];
      if (anchor === '__front__') {
        var fpos = insertTail['__front__'] === undefined ? 0 : insertTail['__front__'];
        entries.splice(fpos, 0, model);
        insertTail['__front__'] = fpos + 1;
        continue;
      }
      var at = anchor ? indexOfModelId(entries, anchor) : -1;
      if (at < 0) { entries.push(model); continue; }
      var pos = insertTail[anchor] === undefined ? at + 1 : insertTail[anchor];
      entries.splice(pos, 0, model);
      insertTail[anchor] = pos + 1;
    }
    return entries;
  }

  function indexOfModelId(models, id) {
    for (var i = 0; i < models.length; i++) { if (models[i].id === id) { return i; } }
    return -1;
  }

  // --- Tab groups (grouped tab strip, 2026-12-03) --------------------------

  function groupById(id) {
    if (!id) { return null; }
    for (var i = 0; i < tabGroups.groups.length; i++) {
      if (tabGroups.groups[i].id === id) { return tabGroups.groups[i]; }
    }
    return null;
  }

  function groupColorCss(color) {
    for (var i = 0; i < GROUP_COLORS.length; i++) {
      if (GROUP_COLORS[i].id === color) { return GROUP_COLORS[i].css; }
    }
    return GROUP_COLORS[0].css;
  }

  /** Two-character badge: initials of words, else the first two characters. */
  function groupBadge(name) {
    var text = String(name || '').replace(/\\s+/g, ' ').replace(/^\\s+|\\s+$/g, '');
    if (!text) { return '?'; }
    var parts = text.split(' ');
    if (parts.length > 1 && parts[0] && parts[1]) {
      return (parts[0].charAt(0) + parts[1].charAt(0)).toUpperCase();
    }
    return text.slice(0, 2);
  }

  /** A tab's group id, or null. Drafts never belong to a group. */
  function groupOfTabId(id) {
    if (!id || kindOfTabId(id) === 'draft') { return null; }
    var groupId = tabGroups.assignments[id];
    return groupById(groupId) ? groupId : null;
  }

  function isGroupCollapsed(groupId) {
    return tabGroups.collapsed.indexOf(groupId) >= 0;
  }

  /** Drafts are always visible; a session/restore tab is hidden only by its group. */
  function isModelVisible(model) {
    if (model.kind === 'draft') { return true; }
    var groupId = groupOfTabId(model.id);
    return !groupId || !isGroupCollapsed(groupId);
  }

  function visibleModelIds(models) {
    models = models || tabModels();
    var out = {};
    for (var i = 0; i < models.length; i++) {
      if (isModelVisible(models[i])) { out[models[i].id] = true; }
    }
    return out;
  }

  function groupToken(groupId) { return 'group:' + groupId; }
  function tabToken(sessionId) { return 'tab:' + sessionId; }

  /** Seed the mixed visual order when an older record has no layout: ungrouped tabs
   *  first, then the groups (the pre-layout behaviour). */
  function ensureLayout(models) {
    if (tabGroups.layout && tabGroups.layout.length > 0) { return; }
    var layout = [];
    var i;
    for (i = 0; i < models.length; i++) {
      if (models[i].kind !== 'draft' && !groupOfTabId(models[i].id)) {
        layout.push(tabToken(models[i].id));
      }
    }
    for (i = 0; i < tabGroups.groups.length; i++) { layout.push(groupToken(tabGroups.groups[i].id)); }
    tabGroups.layout = layout;
  }

  function indexOfLayoutItem(items, id) {
    for (var i = 0; i < items.length; i++) {
      if (items[i].kind === 'tab' && items[i].model.id === id) { return i; }
    }
    return -1;
  }

  /** Drafts are client-local and stay anchored to a tab (or the front / the end). */
  function insertDraftItems(items) {
    var rank = {};
    var i;
    for (i = 0; i < draftOrder.length; i++) { rank[draftOrder[i]] = i; }
    var drafts = state.drafts.slice().sort(function (a, b) {
      var ra = rank[a.draftId] === undefined ? 1e9 : rank[a.draftId];
      var rb = rank[b.draftId] === undefined ? 1e9 : rank[b.draftId];
      return ra - rb;
    });
    var offsets = {};
    for (i = 0; i < drafts.length; i++) {
      var draft = drafts[i];
      var item = { kind: 'tab', model: { kind: 'draft', id: draft.draftId, draft: draft } };
      var anchor = draftAfter[draft.draftId];
      if (anchor === '__front__') {
        var front = offsets['__front__'] === undefined ? 0 : offsets['__front__'];
        items.splice(front, 0, item);
        offsets['__front__'] = front + 1;
        continue;
      }
      var at = anchor ? indexOfLayoutItem(items, anchor) : -1;
      if (at < 0) { items.push(item); continue; }
      var pos = offsets[anchor] === undefined ? at + 1 : offsets[anchor];
      items.splice(pos, 0, item);
      offsets[anchor] = pos + 1;
    }
  }

  /**
   * [CUSTOM- 2026-12-03] The strip's visual items in stored layout order.
   * Group segments are atomic; ungrouped tabs (and drafts) are individual items, so a
   * group may sit between two ungrouped tabs. tabGroups.layout holds this order;
   * groups/tabs missing from it are appended (new groups, reopened sessions).
   */
  function layoutItems(models) {
    ensureLayout(models);
    var byId = {};
    var i;
    for (i = 0; i < models.length; i++) { byId[models[i].id] = models[i]; }
    var items = [];
    var seenGroups = {};
    var seenTabs = {};
    var tokens = tabGroups.layout || [];
    for (i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      if (typeof token !== 'string') { continue; }
      if (token.indexOf('group:') === 0) {
        var groupId = token.slice(6);
        var group = groupById(groupId);
        if (group && !seenGroups[groupId]) {
          items.push({ kind: 'group', group: group });
          seenGroups[groupId] = true;
        }
      } else if (token.indexOf('tab:') === 0) {
        var id = token.slice(4);
        var model = byId[id];
        if (model && model.kind !== 'draft' && !groupOfTabId(id) && !seenTabs[id]) {
          items.push({ kind: 'tab', model: model });
          seenTabs[id] = true;
        }
      }
    }
    for (i = 0; i < tabGroups.groups.length; i++) {
      var g = tabGroups.groups[i];
      if (!seenGroups[g.id]) {
        items.push({ kind: 'group', group: g });
        seenGroups[g.id] = true;
      }
    }
    for (i = 0; i < models.length; i++) {
      var m = models[i];
      if (m.kind === 'draft' || groupOfTabId(m.id) || seenTabs[m.id]) { continue; }
      items.push({ kind: 'tab', model: m });
      seenTabs[m.id] = true;
    }
    insertDraftItems(items);
    return items;
  }

  /** Plain snapshot for the wire: never send the in-memory objects themselves. */
  function groupsSnapshot() {
    var assignments = {};
    for (var key in tabGroups.assignments) {
      if (Object.prototype.hasOwnProperty.call(tabGroups.assignments, key)) {
        assignments[key] = tabGroups.assignments[key];
      }
    }
    return {
      groups: tabGroups.groups.map(function (group) {
        return { id: group.id, name: group.name, color: group.color };
      }),
      assignments: assignments,
      collapsed: tabGroups.collapsed.slice(),
      layout: (tabGroups.layout || []).slice()
    };
  }

  function persistTabGroups() {
    NS.bridge.post({ type: 'setUiPref', tabGroups: groupsSnapshot() });
  }

  /** Remove one 'tab:' / 'group:' token from the layout (no-op when absent). */
  function removeLayoutToken(token) {
    var at = tabGroups.layout.indexOf(token);
    if (at >= 0) { tabGroups.layout.splice(at, 1); }
  }

  /** Insert a token right after another one, or append when the anchor is absent. */
  function insertLayoutTokenAfter(anchorToken, token) {
    if (tabGroups.layout.indexOf(token) >= 0) { return; }
    var at = anchorToken ? tabGroups.layout.indexOf(anchorToken) : -1;
    if (at >= 0) { tabGroups.layout.splice(at + 1, 0, token); }
    else { tabGroups.layout.push(token); }
  }

  /** Replace one token with zero or more tokens (used when deleting a group). */
  function replaceLayoutToken(token, next) {
    var at = tabGroups.layout.indexOf(token);
    if (at < 0) { tabGroups.layout = tabGroups.layout.concat(next); return; }
    var args = [at, 1].concat(next);
    Array.prototype.splice.apply(tabGroups.layout, args);
  }

  /** Defensive copy of what the host echoes back: unknown groups/colors are dropped. */
  function normalizeTabGroups(raw) {
    var out = { groups: [], assignments: {}, collapsed: [], layout: [] };
    var ids = {};
    var list = raw && raw.groups && raw.groups.length ? raw.groups : [];
    for (var i = 0; i < list.length; i++) {
      var group = list[i] || {};
      var id = typeof group.id === 'string' ? group.id : '';
      if (!id || ids[id]) { continue; }
      ids[id] = true;
      out.groups.push({
        id: id,
        name: typeof group.name === 'string' && group.name ? group.name : 'Group',
        color: typeof group.color === 'string' ? group.color : 'blue'
      });
    }
    var assignments = raw && raw.assignments && typeof raw.assignments === 'object'
      ? raw.assignments : {};
    for (var key in assignments) {
      if (Object.prototype.hasOwnProperty.call(assignments, key)
          && typeof assignments[key] === 'string' && ids[assignments[key]]) {
        out.assignments[key] = assignments[key];
      }
    }
    var collapsed = raw && raw.collapsed && raw.collapsed.length ? raw.collapsed : [];
    for (var c = 0; c < collapsed.length; c++) {
      if (typeof collapsed[c] === 'string' && ids[collapsed[c]]
          && out.collapsed.indexOf(collapsed[c]) < 0) {
        out.collapsed.push(collapsed[c]);
      }
    }
    var rawLayout = raw && raw.layout && raw.layout.length ? raw.layout : [];
    for (var l = 0; l < rawLayout.length; l++) {
      var token = rawLayout[l];
      if (typeof token !== 'string' || out.layout.indexOf(token) >= 0) { continue; }
      if (token.indexOf('group:') === 0) {
        if (!ids[token.slice(6)]) { continue; }
      } else if (token.indexOf('tab:') !== 0) {
        continue;
      }
      out.layout.push(token);
    }
    return out;
  }

  /** Collapse state changes are the only group change that is purely visual. */
  function toggleGroupCollapse(groupId) {
    var group = groupById(groupId);
    if (!group) { return; }
    var at = tabGroups.collapsed.indexOf(groupId);
    if (at >= 0) { tabGroups.collapsed.splice(at, 1); }
    else { tabGroups.collapsed.push(groupId); }
    persistTabGroups();
    renderTabs();
    ensureFocusVisible();
  }

  function assignSessionToGroup(sessionId, groupId) {
    if (!sessionId || !groupById(groupId)) { return false; }
    tabGroups.assignments[sessionId] = groupId;
    // The tab leaves the ungrouped layout slot; it now renders inside the segment.
    removeLayoutToken(tabToken(sessionId));
    // A tab moved into a collapsed group must become visible (GROUPTAB-030).
    var at = tabGroups.collapsed.indexOf(groupId);
    if (at >= 0) { tabGroups.collapsed.splice(at, 1); }
    persistTabGroups();
    renderTabs();
    return true;
  }

  function removeSessionFromGroup(sessionId) {
    if (!sessionId || !tabGroups.assignments[sessionId]) { return false; }
    var groupId = tabGroups.assignments[sessionId];
    delete tabGroups.assignments[sessionId];
    // [CUSTOM- 2026-12-03] Back to a bare ungrouped tab, right after the group segment
    // it came from (the user can drag it elsewhere).
    insertLayoutTokenAfter(groupToken(groupId), tabToken(sessionId));
    persistTabGroups();
    renderTabs();
    return true;
  }

  function createGroupForSession(sessionId, name) {
    var clean = String(name || '').replace(/^\\s+|\\s+$/g, '').slice(0, 80);
    if (!clean) { return null; }
    var id = 'g-' + Date.now().toString(36) + '-' + (++groupSeq);
    var color = GROUP_COLORS[tabGroups.groups.length % GROUP_COLORS.length].id;
    tabGroups.groups.push({ id: id, name: clean, color: color });
    if (sessionId) {
      tabGroups.assignments[sessionId] = id;
      // The new group inherits the tab's visual slot; the tab is then its member.
      var at = tabGroups.layout.indexOf(tabToken(sessionId));
      if (at >= 0) { tabGroups.layout.splice(at, 1, groupToken(id)); }
      else { tabGroups.layout.push(groupToken(id)); }
    } else {
      tabGroups.layout.push(groupToken(id));
    }
    persistTabGroups();
    renderTabs();
    return id;
  }

  function renameGroup(groupId, name) {
    var group = groupById(groupId);
    var clean = String(name || '').replace(/^\\s+|\\s+$/g, '').slice(0, 80);
    if (!group || !clean) { return false; }
    group.name = clean;
    persistTabGroups();
    renderTabs();
    return true;
  }

  function setGroupColor(groupId, color) {
    var group = groupById(groupId);
    if (!group) { return false; }
    var known = false;
    for (var i = 0; i < GROUP_COLORS.length; i++) {
      if (GROUP_COLORS[i].id === color) { known = true; break; }
    }
    if (!known) { return false; }
    group.color = color;
    persistTabGroups();
    renderTabs();
    return true;
  }

  /** Deleting a group moves its sessions back to ungrouped (assignments are dropped).
   *  'closeSessions' is opt-in (the confirm dialog's checkbox, default off). */
  function deleteGroup(groupId, closeSessions) {
    var at = -1;
    for (var i = 0; i < tabGroups.groups.length; i++) {
      if (tabGroups.groups[i].id === groupId) { at = i; break; }
    }
    if (at < 0) { return false; }
    if (closeSessions === true) {
      var s;
      for (s = 0; s < state.sessions.length; s++) {
        var sessionId = state.sessions[s].sessionId;
        if (sessionId && tabGroups.assignments[sessionId] === groupId) {
          NS.bridge.post({ type: 'closeSession', sessionId: sessionId });
        }
      }
      var keptRestoring = [];
      for (s = 0; s < restoring.length; s++) {
        var restoreId = restoring[s].sessionId;
        if (restoreId && tabGroups.assignments[restoreId] === groupId) {
          NS.bridge.post({ type: 'forgetRestorable', sessionId: restoreId });
        } else {
          keptRestoring.push(restoring[s]);
        }
      }
      restoring = keptRestoring;
    }
    tabGroups.groups.splice(at, 1);
    // The group's members become bare tabs in the segment's slot, keeping their order.
    var memberIds = [];
    var models = tabModels();
    var modelIndex = {};
    for (var mi = 0; mi < models.length; mi++) { modelIndex[models[mi].id] = mi; }
    var assigned = [];
    for (var key in tabGroups.assignments) {
      if (Object.prototype.hasOwnProperty.call(tabGroups.assignments, key)
          && tabGroups.assignments[key] === groupId) {
        assigned.push(key);
      }
    }
    assigned.sort(function (a, b) {
      var ra = modelIndex[a] === undefined ? 1e9 : modelIndex[a];
      var rb = modelIndex[b] === undefined ? 1e9 : modelIndex[b];
      return ra - rb;
    });
    for (var ai = 0; ai < assigned.length; ai++) {
      memberIds.push(tabToken(assigned[ai]));
      delete tabGroups.assignments[assigned[ai]];
    }
    replaceLayoutToken(groupToken(groupId), memberIds);
    var collapsedAt = tabGroups.collapsed.indexOf(groupId);
    if (collapsedAt >= 0) { tabGroups.collapsed.splice(collapsedAt, 1); }
    persistTabGroups();
    renderTabs();
    return true;
  }

  /**
   * [CUSTOM- The active tab must not stay hidden inside a collapsed group
   * (GROUPTAB-028): fall back to the nearest visible tab on the left, then right.
   * Nothing is auto-expanded to find a candidate.
   */
  function ensureFocusVisible() {
    var focused = state.focusedId;
    if (!focused) { return; }
    var groupId = groupOfTabId(focused);
    if (!groupId || !isGroupCollapsed(groupId)) { return; }
    var models = tabModels();
    var at = indexOfModelId(models, focused);
    if (at < 0) { return; }
    var visible = visibleModelIds();
    var fallback = null;
    for (var i = at - 1; i >= 0; i--) {
      if (visible[models[i].id]) { fallback = models[i]; break; }
    }
    if (!fallback) {
      for (var j = at + 1; j < models.length; j++) {
        if (visible[models[j].id]) { fallback = models[j]; break; }
      }
    }
    if (!fallback) { return; }
    if (fallback.kind === 'draft') { if (NS.draft && NS.draft.focus) { NS.draft.focus(fallback.id); } }
    else { activateModel(fallback); }
  }

  /** 草稿只活在客户端：清掉已经不存在的 draftId，新增的按 drafts 原顺序接在后面。 */
  function syncDraftOrder() {
    var alive = {};
    var i;
    for (i = 0; i < state.drafts.length; i++) { alive[state.drafts[i].draftId] = true; }
    var kept = [];
    for (i = 0; i < draftOrder.length; i++) {
      if (alive[draftOrder[i]]) { kept.push(draftOrder[i]); }
    }
    for (i = 0; i < state.drafts.length; i++) {
      if (kept.indexOf(state.drafts[i].draftId) === -1) { kept.push(state.drafts[i].draftId); }
    }
    draftOrder = kept;
    for (var id in draftAfter) {
      if (Object.prototype.hasOwnProperty.call(draftAfter, id) && !alive[id]) { delete draftAfter[id]; }
    }
  }

  function isActiveModel(model) {
    return model.kind === 'session'
      ? model.id === state.focusedId
      : model.id === state.focusedDraftId;
  }

  function activateModel(model, trackRestore) {
    if (model.kind === 'draft') {
      if (NS.draft) { NS.draft.focus(model.id); }
      return;
    }
    // [CUSTOM- 待恢复的 tab：点它才真去把那个会话 load 回来（懒恢复）。
    // 'keepOthers: true' —— 恢复是"多开"，不该像历史选择器那样关掉当前聚焦的那个（099）。
    if (model.kind === 'restore') {
      var r = model.restore || {};
      var open = {
        type: 'openHistorySession',
        agentName: r.agentName,
        sessionId: model.id,
        cwd: r.cwd,
        title: r.title,
        keepOthers: true
      };
      // 只有快捷键路径要求宿主回 'restoreFinished'；手动点击维持原协议。
      if (trackRestore) { open.trackRestore = true; }
      NS.bridge.post(open);
      return;
    }
    if (model.id !== state.focusedId) {
      // [CUSTOM- 先本地切 tab/地址栏，再发请求：宿主回 'focus' 之前的那次绘制就能看到
      // 新 tab 高亮（旧写法要等消息往返 + 整份记录重渲染完才重绘，点击像"卡了一下"）。
      // 宿主回包会再走一次 setFocus（同值，幂等）；切到非 live 会话失败时，下一次
      // sessionsChanged/focus 会把高亮纠正回来。
      setFocus(model.summary);
      NS.bridge.post({
        type: model.summary && model.summary.sideChat ? 'sideFocus' : 'focusSession',
        sessionId: model.id
      });
    }
  }

  function clearRestoreFocusIntent(id) {
    if (!id) { return; }
    delete restoreFocusAfterId[id];
    if (Object.prototype.hasOwnProperty.call(restoreFocusTimers, id)) {
      if (window.clearTimeout) { window.clearTimeout(restoreFocusTimers[id]); }
      delete restoreFocusTimers[id];
    }
  }

  /**
   * 'keepFocusIntent'：恢复成功的路径里 setSessions 先到、focus 后到，
   * 此时不能把"完成后再还焦点"的意图一起丢掉（setFocus 会消费它）。
   */
  function releaseRestore(id, keepFocusIntent) {
    if (!id) { return; }
    delete restorePending[id];
    if (!keepFocusIntent) { clearRestoreFocusIntent(id); }
  }

  /** 焦点在 tab 栏内？（快捷键发起时用它决定切换后要不要把焦点还给新活动 tab。） */
  function focusInTabs() {
    if (!tabsEl) { return false; }
    var active = document.activeElement;
    if (!active) { return false; }
    return active === tabsEl || (tabsEl.contains ? tabsEl.contains(active) : false);
  }

  /** 恢复完成时：焦点仍在 tab 栏、或已掉到 body（DOM 重建）才还焦点；在输入框里不抢。 */
  function focusAllowedAfterRestore() {
    var active = document.activeElement;
    if (!active) { return true; }
    if (active === document.body) { return true; }
    return focusInTabs();
  }

  function markRestoreFocusIntent(id) {
    if (!id) { return; }
    clearRestoreFocusIntent(id);
    // [CUSTOM- 意图从请求发出起一直保留到恢复完成/取消：真正 load 可能远超任何固定
    // 短窗口，过早过期会让慢恢复完成时焦点掉到 body。清理计时器只在成功回执后启动。
    restoreFocusAfterId[id] = true;
  }

  function armRestoreFocusIntentTimeout(id) {
    if (!id || !window.setTimeout) { return; }
    if (Object.prototype.hasOwnProperty.call(restoreFocusTimers, id)) {
      if (window.clearTimeout) { window.clearTimeout(restoreFocusTimers[id]); }
      delete restoreFocusTimers[id];
    }
    restoreFocusTimers[id] = window.setTimeout(function () { clearRestoreFocusIntent(id); }, RESTORE_FOCUS_INTENT_MS);
  }

  function consumeRestoreFocusIntent(id) {
    if (!id || !Object.prototype.hasOwnProperty.call(restoreFocusAfterId, id)) { return false; }
    clearRestoreFocusIntent(id);
    return true;
  }

  function hasPendingRestore() {
    for (var id in restorePending) {
      if (Object.prototype.hasOwnProperty.call(restorePending, id)) { return true; }
    }
    return false;
  }

  /** 标记一次恢复请求；已有在途请求时返回 false（调用方跳过重复发送）。 */
  function holdRestore(id) {
    if (Object.prototype.hasOwnProperty.call(restorePending, id)) { return false; }
    restorePending[id] = true;
    return true;
  }

  /**
   * [CUSTOM- 快捷键恢复的完结通知（宿主只对带 trackRestore 的请求回这条，且保证必回）。
   * 失败立刻解锁并清焦点意图，下一次快捷键可立即重试；成功只解 pending，把"还焦点"
   * 意图留给紧随其后的 focus 消息消费。pending 不靠超时解锁，避免真实 load 超时后重复请求。
   */
  function finishRestore(sessionId, ok) {
    if (!sessionId) { return false; }
    if (ok === false) {
      releaseRestore(sessionId);
      return false;
    }
    releaseRestore(sessionId, true);
    // 成功回执早于 focus 时才开始清理窗口；focus 已到则意图早被消费、不会启动。
    if (Object.prototype.hasOwnProperty.call(restoreFocusAfterId, sessionId)) {
      armRestoreFocusIntentTimeout(sessionId);
    }
    return true;
  }

  /**
   * [CUSTOM- 相对当前活动 tab 前进 / 后退，首尾循环。快捷键与未来入口共用。
   *
   * 顺序就是 tabModels() 的顺序（live → 待恢复 → draft；Side 面板内是 Side 顺序）。
   * 懒恢复是异步的：**只要还有一个在途，整个快捷键路径就 no-op** —— 不允许越过它
   * 去加载别的恢复，也不允许切到别的会话，避免晚到的 load 依次抢回焦点。
   * 成功/失败由 focus 或 restoreFinished 解锁；输入框和 tab 栏各自保留原焦点。
   */
  function activateRelative(direction) {
    var step = direction === -1 ? -1 : (direction === 1 ? 1 : 0);
    if (!step || hasPendingRestore()) { return false; }
    var models = tabModels();
    if (models.length < 2) { return false; }
    var base = -1;
    for (var i = 0; i < models.length; i++) {
      if (isActiveModel(models[i])) { base = i; break; }
    }
    if (base < 0) { base = step > 0 ? -1 : 0; }
    var next = models[(base + step + models.length) % models.length];
    if (isActiveModel(next)) { return false; }
    var fromTabs = focusInTabs();
    if (next.kind === 'restore') {
      if (!holdRestore(next.id)) { return false; }
      if (fromTabs) { markRestoreFocusIntent(next.id); }
      activateModel(next, true);
      return true;
    }
    if (fromTabs) { tabFocusExpected = true; }
    activateModel(next);
    return true;
  }

  function closeModel(model, anchor, event) {
    if (model.kind === 'draft') {
      if (NS.draft) { NS.draft.drop(model.id); }
      return;
    }
    // [CUSTOM- 关掉一个"还没加载"的：只丢本地那条，并让宿主把它从快照里忘掉
    // —— 否则下次重载还会拿它问你（而用户的动作明确是"不要它"）。
    if (model.kind === 'restore') {
      dropRestoring(model.id);
      NS.bridge.post({ type: 'forgetRestorable', sessionId: model.id });
      return;
    }
    var close = function () {
      NS.bridge.post({
        type: model.summary && model.summary.sideChat ? 'sideClose' : 'closeSession',
        sessionId: model.id
      });
    };
    // [CUSTOM- 2026-10-29：运行中的会话先问一句，但问在面板内（非模态浮层），
    // 不再用宿主 modal 挡住整个 IDE。summary.running 与宿主 isSessionRunning 同源
    // （轮次在飞或后台任务未结束），四个关闭入口都汇到这里，一次覆盖全部。
    var running = !!(model.summary && model.summary.running);
    if (running && NS.popover && NS.popover.confirm) {
      var title = model.summary && model.summary.title ? model.summary.title : model.id;
      if (NS.popover.confirm({
        message: 'Close "' + title + '"? The agent is still working — closing cancels the current turn.',
        confirmLabel: 'Close',
        danger: true,
        anchor: anchor,
        event: event,
        onConfirm: close
      })) { return; }
    }
    close();
  }

  // 会话 tab 右键菜单的入口（见 contextMenu.itemsFor）。
  // 模型解析留在本模块：菜单只拿得到 DOM 元素，而"这个元素是哪一条、关掉它意味着什么"
  // （草稿=丢弃 / 待恢复=本地忘掉 / 真会话=closeSession）是这里独有的知识。
  /** The model behind a tab element, by whichever id attribute its kind carries. */
  function modelOfNode(node) {
    if (!node || !node.getAttribute) { return null; }
    var id = node.getAttribute('data-session-id') || node.getAttribute('data-draft-id')
      || node.getAttribute('data-restore-id');
    if (!id) { return null; }
    var models = tabModels();
    for (var i = 0; i < models.length; i++) { if (models[i].id === id) { return models[i]; } }
    return null;
  }

  /** 菜单 Close：与 tab 上的 × 同一条路（closeModel 按 kind 分派）。 */
  function closeTabNode(node, event) {
    var model = modelOfNode(node);
    if (model) { closeModel(model, node, event); }
  }

  /**
   * [CUSTOM- 关闭当前活动的 tab（Alt+W）：草稿丢弃、待恢复遗忘、运行中二次确认
   * 全部复用 closeModel —— 快捷键只是"找到活动模型"的另一个入口，不是第二条关闭路径。
   */
  function closeActive() {
    var models = tabModels();
    for (var i = 0; i < models.length; i++) {
      if (isActiveModel(models[i])) {
        closeModel(models[i], activeTabNode(), null);
        return true;
      }
    }
    return false;
  }

  /**
   * [CUSTOM- F2：给当前活动 tab 上的会话改名。与右键菜单的 Rename 走同一个
   * 面板内输入浮层（startRename）；草稿/待恢复没有会话，返回 false 什么也不做。
   */
  function renameActive(event) {
    // Side 面板的 tab 没有改名入口（右键菜单同样不提供）：临时会话跟着来源关闭，
    // 给它改名只会写一条没人再读的本地覆盖。
    var onSide = !!(document.body && document.body.classList
      && document.body.classList.contains('surface-side'));
    if (onSide) { return false; }
    var node = activeTabNode();
    if (!node) { return false; }
    return startRename(node, event);
  }

  /**
   * [CUSTOM- 2026-10-29：改名改成面板内输入浮层（原来弹宿主 InputBox，抢焦点、
   * 盖住窗口顶部）。tab 右键菜单与历史行共用同一形态；提交后由宿主应用并回
   * 'sessionAction'，tab 名靠 'sessionsChanged' 同步。
   */
  function startRename(tabEl, event) {
    if (!tabEl || !tabEl.getAttribute || !NS.popover || !NS.popover.prompt) { return false; }
    var sessionId = tabEl.getAttribute('data-session-id');
    if (!sessionId) { return false; }
    var labelEl = tabEl.querySelector ? tabEl.querySelector('.tab-label') : null;
    var current = labelEl ? String(labelEl.textContent || '') : '';
    return NS.popover.prompt({
      title: 'Rename Session',
      message: 'New name for this session',
      value: current,
      confirmLabel: 'Rename',
      anchor: tabEl,
      event: event,
      onSubmit: function (value) {
        var title = String(value === undefined || value === null ? '' : value).trim();
        // 清空 / 没改都当"没改"（与宿主原来的 InputBox 语义一致）。
        if (!title || title === current) { return; }
        NS.bridge.post({ type: 'renameSession', sessionId: sessionId, title: title });
      }
    });
  }

  function init() {
    tabsEl = NS.dom.qs('tabs');
    // [CUSTOM- 整条标签栏（含最后一个 tab 右边的空白）才是落点容器，见 installDrag。
    stripEl = NS.dom.qs('tabStrip');
    defaultAgentBtn = NS.dom.qs('defaultAgentBtn');
    defaultAgentMenu = NS.dom.qs('defaultAgentMenu');
    draftAgentMenu = NS.dom.qs('draftAgentMenu');
    cwdBtn = NS.dom.qs('cwdBtn');
    // [CUSTOM- 会话 tab / 目录图标的悬停提示要**分色**（SessionId、State 用灰色），
    // 原生 title 做不到分段着色 —— 用一条自绘的浮层（2026-10-27）。
    tipEl = NS.dom.el('div', 'tab-tip');
    tipEl.hidden = true;
    document.body.appendChild(tipEl);

    NS.dom.qs('newTab').addEventListener('click', function () {
      // [CUSTOM- '+' opens a LOCAL DRAFT instead of creating a
      // session immediately. The directory is chosen on that page, and creating
      // the session there and then would mean "change the directory" has to
      // close and recreate it — and 'session/close' does NOT remove a session
      // from the agent's history, so every change would leave an empty one
      // behind. The session is created on the first send instead.
      //
      // [CUSTOM- …but only once the agent is up. Opening a draft while
      // offline produced a page whose composer was still disabled (nothing can be sent
      // without a process), which reads as "I clicked + and cannot type". So an offline
      // '+' connects first and leaves its intent behind: boot opens the draft when the
      // connection lands. Already connected = unchanged, immediate draft.
      if (NS.stateCard && !NS.stateCard.isConnected()) {
        NS.stateCard.beginConnect(true);
        return;
      }
      if (NS.draft) { NS.draft.start(); }
      // [CUSTOM- New session = the user wants to type. (focus() on
      // a disabled textarea is a harmless no-op.)
      if (NS.composer) { NS.composer.focusInput(); }
    });

    if (defaultAgentBtn) {
      defaultAgentBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        if (!defaultAgentMenu) { return; }
        var open = defaultAgentMenu.className.indexOf('open') !== -1;
        closeDefaultAgentMenu();
        if (!open) {
          defaultAgentMenu.className = 'picker-menu default-agent-menu open';
          if (defaultAgentBtn) { defaultAgentBtn.className = 'tab-settings tab-agent on'; }
          renderDefaultAgentMenu();
          placeDefaultAgentMenu();
        }
      });
    }
    // 点菜单外任意处收起（菜单项自己的 click 会 stopPropagation）。
    document.addEventListener('click', function () { closeDefaultAgentMenu(); closeDraftAgentMenu(); });
    document.addEventListener('scroll', function (event) {
      // A long menu scrolls itself; that must not dismiss it. Any other scroll
      // moves the anchor (or the panel) and closes it. [CUSTOM- …except the
      // transcript's own auto-follow: streamed output scrolls it on every chunk,
      // and these floaters are position:fixed — they do not drift with it.
      if (NS.dom.isTranscriptScroll && NS.dom.isTranscriptScroll(event)) { return; }
      hideTip();
      var insideMenu = !!(defaultAgentMenu && event && event.target
        && defaultAgentMenu.contains && defaultAgentMenu.contains(event.target));
      if (!insideMenu) { closeDefaultAgentMenu(); closeDraftAgentMenu(); }
    }, true);
    window.addEventListener('resize', function () {
      hideTip(); closeDefaultAgentMenu(); closeDraftAgentMenu(); updateDensity();
    });

    // [CUSTOM- The tablist keyboard contract: arrows move the
    // selection, Delete closes. Needed because the roving tabindex deliberately
    // leaves only the ACTIVE tab in the tab order.
    // [CUSTOM- …and it spans drafts too, hence 'tabModels()'.
    tabsEl.addEventListener('keydown', function (event) {
      var index = modelIndexOf(event.target);
      if (index < 0) { return; }
      var models = tabModels();
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        // 带修饰键的箭头留给 document 级快捷键（例如 Alt+Arrow 导航），
        // 这里既不消费也不切换，让它继续冒泡。
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) { return; }
        event.preventDefault();
        if (models.length < 2) { return; }
        var next = (index + (event.key === 'ArrowRight' ? 1 : -1) + models.length) % models.length;
        tabFocusExpected = true;
        activateModel(models[next]);
        return;
      }
      if (event.key === 'Delete') {
        event.preventDefault();
        closeModel(models[index], event.target, event);
      }
    });

    // [CUSTOM- 拖拽排序的落点监听挂在**条带**上，不挂在每个 tab 上（见 installDrag）。
    installDrag();
    // [CUSTOM- 竖向滚轮横向翻 tab 条（见 installWheel）。
    installWheel();
  }

  /**
   * [CUSTOM- 会话 tab 溢出时，竖向鼠标滚轮在条带上横向滚动。
   *
   * 真正的滚动容器是内层 #tabs（#tabStrip 自己是 overflow: hidden，这样 + / 设置按钮
   * 永远固定在右边）。只处理"纯竖向"滚轮：横向触控板手势（deltaX）与 Shift/Ctrl/Meta 组合
   * 保持原生（与 scroll.ts 的门控同一取舍），滚到边界或没有溢出时也不 preventDefault。
   */
  function installWheel() {
    if (!stripEl || !tabsEl || !stripEl.addEventListener) { return; }
    stripEl.addEventListener('wheel', function (event) {
      if (!event || event.deltaY === 0 || event.deltaX) { return; }
      if (event.ctrlKey || event.metaKey || event.shiftKey) { return; }
      var max = tabsEl.scrollWidth - tabsEl.clientWidth;
      if (!(max > 1)) { return; }
      var delta = event.deltaY;
      if (event.deltaMode === 1) { delta = delta * 16; }
      else if (event.deltaMode === 2) { delta = delta * tabsEl.clientWidth; }
      var before = tabsEl.scrollLeft || 0;
      if ((delta < 0 && before <= 0) || (delta > 0 && before >= max)) { return; }
      if (event.preventDefault) { event.preventDefault(); }
      tabsEl.scrollLeft = Math.max(0, Math.min(max, before + delta));
      hideTip();
    }, { passive: false });
  }

  function tabLabel(summary) {
    if (summary.sideChat) {
      var parent = summary.sideChat.parentTitle || summary.sideChat.parentSessionId;
      return parent + ' · ' + summary.sessionId.slice(0, 8);
    }
    if (summary.title && summary.title.length > 0) { return summary.title; }
    if (summary.sessionId) { return summary.sessionId.slice(0, 8); }
    return 'session';
  }

  /**
   * [CUSTOM- 目录标识：取目录名单词的头几个字母（最多 4 个，2x2 布局）。
   *
   * 规则（用户指定）：按非字母数字切分取每段首字母，大写。如：
   * 'alpha-beta-gamma' → 'ABG'（3 段）
   * 'AbcDeFg' → 'ADF'（按驼峰拆：Abc / De / Fg）
   * 'abc-de-fg' → 'ADF'
   * 'a' → 'A'，'ab' → 'AB'
   *
   * 与"取前 4 个字符"不同：按单词边界取首字母，用户一眼能认出是哪个目录。
   * 拆词不用正则 lookbehind（本文件要走 check-webview-client.mjs 的 new Function 解析，
   * lookbehind 在它的目标解析里会报 Unexpected token）—— 用两轮拆分。
   */
  function directoryAbbrev(cwd) {
    if (!cwd || typeof cwd !== 'string') { return ''; }
    // [CUSTOM- 模板串里的反斜杠要双写：这里写四个，客户端拿到两个，
    // 正则才是 /[\\/]/（同时匹配反斜杠与正斜杠）。只写两个的话客户端收到 /[\/]/ ——
    // 只匹配正斜杠，Windows 路径整条不拆（实测：D 盘路径不拆分，缩写成 DGZX 而不是 Y）。
    var parts = cwd.split(/[\\\\/]/).filter(Boolean);
    if (parts.length === 0) { return ''; }
    var name = parts[parts.length - 1];
    // 第一轮：按非字母数字切；第二轮：按驼峰边界再切。
    var words = [];
    var rough = name.split(/[^a-zA-Z0-9]+/);
    for (var r = 0; r < rough.length; r++) {
      var seg = rough[r];
      if (!seg) { continue; }
      var cur = '';
      for (var c = 0; c < seg.length; c++) {
        var ch = seg[c];
        if (cur && ch >= 'A' && ch <= 'Z' && seg[c - 1] >= 'a' && seg[c - 1] <= 'z') {
          words.push(cur); cur = '';
        }
        cur += ch;
      }
      if (cur) { words.push(cur); }
    }
    var letters = [];
    for (var i = 0; i < words.length && letters.length < 4; i++) {
      var w = words[i];
      if (w.length === 0) { continue; }
      letters.push(w[0].toUpperCase());
    }
    return letters.join('');
  }

  function dotClass(summary) {
    // 而早先把 running 映射成"颜色 + 整体脉动"时，两件事被挤进了同一个信号里。
    var cls = 'tab-dot';
    // 优先级：等人回答 > 轮次在跑 > 载入历史 > 后台有新输出 > 平常。
    // 「等人回答」排最前是因为只有它**没有任何东西会自己往前走**。
    if (summary.waiting) { cls += ' waiting'; }
    else if (summary.running) { cls += ' running'; }
    else if (summary.loading) { cls += ' loading'; }
    else if (summary.unread) { cls += ' attention'; }
    // 外圈：轮次在跑，或正在 replay 载入——都算"这个会话正在做事"。
    if (summary.running || summary.loading) { cls += ' busy'; }
    return cls;
  }

  /**
   * [CUSTOM-229 dot 用**颜色**说状态，而颜色是读不出名字的（且没有图例）。所以把同一份
   * 状态**也说给 tooltip**：悬停时除了目录路径，还要能读到"这个色块现在是什么意思"。
   * 优先级与 dotClass 逐条对齐 —— 两处一旦不一致，颜色和文字就会互相打脸。
   */
  function dotStatusText(summary) {
    if (summary.waiting) { return 'Waiting for your answer'; }
    if (summary.running) {
      var subagents = typeof summary.subagentsRunning === 'number' ? summary.subagentsRunning : 0;
      if (subagents > 0) { return subagents === 1 ? '1 sub-agent running' : subagents + ' sub-agents running'; }
      return 'Turn in progress';
    }
    if (summary.loading) { return 'Loading history'; }
    if (summary.unread) { return 'New output in the background'; }
    return 'Idle';
  }

  /**
   * [CUSTOM- The index in the COMBINED tab list that a keydown
   * originated from, or -1. Replaces the session-only lookup: a focused draft
   * would otherwise make every real tab unreachable by arrow key.
   */
  function modelIndexOf(node) {
    while (node && node !== tabsEl) {
      if (node.getAttribute) {
        var id = node.getAttribute('data-session-id') || node.getAttribute('data-draft-id')
          || node.getAttribute('data-restore-id');
        if (id) {
          var models = tabModels();
          for (var i = 0; i < models.length; i++) {
            if (models[i].id === id) { return i; }
          }
          return -1;
        }
      }
      node = node.parentNode;
    }
    return -1;
  }

  function activeTabNode() {
    var nodes = tabsEl.querySelectorAll('.tab.active');
    return nodes.length > 0 ? nodes[0] : null;
  }

  // [CUSTOM- 手工排序：按住左键把一个 tab 拖到目标位置上。
  //
  // 用原生 HTML5 拖拽（不需要自定义"长按"计时器），并在落点那一侧画一条 2px 指示线
  // （styles.ts 的 .drop-before / .drop-after）。顺序落盘走宿主的 setUiPref
  // （globalState，与大纲偏好同一条记录）⇒ 两个面看到同一条顺序。
  //
  // [CUSTOM- 落点从"命中了哪个 tab 元素"改成**指针在条带上的横坐标**。
  // 198 把 dragover/drop 挂在每个 .tab 自己身上，而 '.tabs' 是 'flex: 0 0 auto'：
  // 最后一个 tab 右边的空白属于 .tab-strip、tab 之间还有 2px 的缝，指针一旦落在这些地方
  // 就**没有 drop 目标**（松手即复位），而指示线又没有 dragleave 清除 —— 现场就是
  // "线还在、松手却没插进去"。现在条带里的任何位置都是落点。
  function allTabNodes() {
    var nodes = stripEl ? stripEl.querySelectorAll('.tab') : [];
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      // [CUSTOM- 2026-11-12 草稿也参与落点：它们现在可以拖拽、也可以被插到会话右侧，
      // 所以视觉顺序（含草稿）才是落点计算的依据。kind 区分"落到会话之间"与"落到草稿之间"。
      // [CUSTOM- 2026-11-10] 待恢复（还没 load）的 tab 与真会话共用同一张 tabOrder，算落点。
      if (!nodes[i].getAttribute) { continue; }
      var draftId = nodes[i].getAttribute('data-draft-id');
      var id = nodes[i].getAttribute('data-session-id')
        || nodes[i].getAttribute('data-restore-id') || draftId;
      if (id) { out.push({ node: nodes[i], id: id, kind: draftId ? 'draft' : 'session' }); }
    }
    return out;
  }

  /** 可见 id 的类型：草稿（客户端本地）还是会话/待恢复（走宿主 tabOrder）。 */
  function kindOfTabId(id) {
    for (var i = 0; i < state.drafts.length; i++) {
      if (state.drafts[i].draftId === id) { return 'draft'; }
    }
    return 'session';
  }

  /** 指针的横坐标；拿不到（合成的/老事件）返回 null —— 没有坐标就别猜落点。 */
  function pointerX(event) {
    var x = event && event.clientX;
    return (typeof x === 'number' && isFinite(x)) ? x : null;
  }

  /** [CUSTOM- 2026-12-03] Suppress Chromium's drag image: the tab must not follow the
   *  pointer. The source tab dims and the insertion line does the talking. */
  function suppressDragImage(event) {
    if (!event || !event.dataTransfer || !event.dataTransfer.setDragImage) { return; }
    if (!dragGhost) {
      dragGhost = NS.dom.el('div', 'tab-drag-ghost');
      if (document.body && document.body.appendChild) { document.body.appendChild(dragGhost); }
    }
    try { event.dataTransfer.setDragImage(dragGhost, 0, 0); } catch (e) { /* 桩 DOM */ }
  }

  /** Group segments in DOM order. The ungrouped run has data-group-id = null. */
  function groupSegments() {
    var out = [];
    if (!tabsEl || !tabsEl.querySelectorAll) { return out; }
    var nodes = tabsEl.querySelectorAll('.tab-group');
    for (var i = 0; i < nodes.length; i++) {
      var id = nodes[i].getAttribute ? nodes[i].getAttribute('data-group-id') : null;
      out.push({ node: nodes[i], groupId: id || null });
    }
    return out;
  }

  /** Element children of a container (works with the real DOM and the test stub). */
  function elementChildren(container) {
    var out = [];
    if (!container) { return out; }
    var nodes = container.childNodes || container.children || [];
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (node && (node.nodeType === undefined || node.nodeType === 1)) { out.push(node); }
    }
    return out;
  }

  function nodeHasClass(node, cls) {
    return !!node && (' ' + String(node.className || '') + ' ').indexOf(' ' + cls + ' ') >= 0;
  }

  /** Top-level layout slots in DOM order: group segments and bare (ungrouped) tabs. */
  function layoutSlots() {
    var slots = [];
    var nodes = elementChildren(tabsEl);
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      if (nodeHasClass(node, 'tab-group') && node.getAttribute && node.getAttribute('data-group-id')) {
        slots.push({ kind: 'group', id: node.getAttribute('data-group-id'), node: node });
      } else if (nodeHasClass(node, 'tab')) {
        var id = tabIdOfNode(node);
        if (id) {
          slots.push({
            kind: node.getAttribute('data-draft-id') ? 'draft' : 'tab',
            id: id, node: node,
          });
        }
      }
    }
    return slots;
  }

  function rectOf(node) {
    return node && node.getBoundingClientRect ? node.getBoundingClientRect() : null;
  }

  /** Slot insertion index from the pointer (slots passed when their midpoint is left of x). */
  function slotIndexAt(x) {
    var slots = layoutSlots();
    var index = 0;
    for (var i = 0; i < slots.length; i++) {
      var rect = rectOf(slots[i].node);
      if (!rect || !(rect.width > 0) || x > rect.left + rect.width / 2) { index += 1; }
    }
    return { index: index, slots: slots };
  }

  function slotBoundaryX(info) {
    var slots = info.slots;
    if (slots.length === 0) { return null; }
    if (info.index < slots.length) {
      var rect = rectOf(slots[info.index].node);
      return rect ? rect.left : null;
    }
    var last = rectOf(slots[slots.length - 1].node);
    return last ? last.left + last.width : null;
  }

  /** The group segment whose rect contains x (no nearest-gap guessing). */
  function segmentContaining(x) {
    var segments = groupSegments();
    for (var i = 0; i < segments.length; i++) {
      var rect = rectOf(segments[i].node);
      if (rect && rect.width > 0 && x >= rect.left && x <= rect.left + rect.width) {
        return segments[i];
      }
    }
    return null;
  }

  function tabIdOfNode(node) {
    return node.getAttribute('data-session-id')
      || node.getAttribute('data-restore-id')
      || node.getAttribute('data-draft-id');
  }

  /** Insertion index among a segment's visible tabs (source tab excluded).
   *  Sessions ignore draft tabs: the session order has no drafts in it. */
  function segmentInsertIndex(segment, x, fromId, includeDrafts) {
    if (!segment || !segment.node.querySelectorAll) { return 0; }
    var tabs = segment.node.querySelectorAll('.tab');
    var index = 0;
    for (var i = 0; i < tabs.length; i++) {
      var id = tabIdOfNode(tabs[i]);
      if (!id || id === fromId) { continue; }
      if (!includeDrafts && tabs[i].getAttribute('data-draft-id')) { continue; }
      var rect = tabs[i].getBoundingClientRect ? tabs[i].getBoundingClientRect() : null;
      if (!rect || !(rect.width > 0)) { continue; }
      if (x > rect.left + rect.width / 2) { index += 1; }
    }
    return index;
  }

  /** Boundary inside an expanded group segment for a member insertion index. */
  function memberBoundaryX(segment, localIndex, fromId, includeDrafts) {
    var tabs = segment && segment.node.querySelectorAll ? segment.node.querySelectorAll('.tab') : [];
    var others = [];
    for (var i = 0; i < tabs.length; i++) {
      var id = tabIdOfNode(tabs[i]);
      if (!id || id === fromId) { continue; }
      if (!includeDrafts && tabs[i].getAttribute('data-draft-id')) { continue; }
      others.push(tabs[i]);
    }
    if (others.length === 0) {
      var segRect = rectOf(segment.node);
      return segRect ? segRect.left : null;
    }
    var at = Math.max(0, Math.min(localIndex, others.length));
    if (at < others.length) {
      var rect = rectOf(others[at]);
      return rect ? rect.left : null;
    }
    var last = rectOf(others[others.length - 1]);
    return last ? last.left + last.width : null;
  }

  function ensureInsertEl() {
    if (insertEl) { return insertEl; }
    insertEl = NS.dom.el('div', 'tab-insert');
    insertEl.hidden = true;
    if (document.body && document.body.appendChild) { document.body.appendChild(insertEl); }
    return insertEl;
  }

  /** One floating insertion line for the whole strip, positioned at a viewport x. */
  function showInsertAt(boundaryX) {
    var el = ensureInsertEl();
    if (!el) { return; }
    if (boundaryX === null || boundaryX === undefined) { el.hidden = true; return; }
    var strip = rectOf(tabsEl);
    if (!strip) { el.hidden = true; return; }
    el.style.left = Math.round(boundaryX) + 'px';
    el.style.top = Math.round(strip.top + 3) + 'px';
    el.style.height = Math.max(8, Math.round(strip.height - 6)) + 'px';
    el.hidden = false;
  }

  function hideInsert() {
    if (insertEl) { insertEl.hidden = true; }
  }

  /** Where a dragged tab would land: inside a group, or a mixed layout slot. */
  function resolveTabDrop(x) {
    var isDraft = dragId ? kindOfTabId(dragId) === 'draft' : false;
    var segment = segmentContaining(x);
    if (segment) {
      // [CUSTOM- 2026-12-03] Dropping over the group ICON means "before this segment"
      // (line belongs on its left, per the user's report), not "join the group".
      // A collapsed group is only a pill, so any point on it joins (appends to) the
      // group instead — otherwise it could never receive a tab.
      var pill = segment.node.querySelector ? segment.node.querySelector('.tab-group-pill') : null;
      var pillRect = rectOf(pill);
      var hasMembers = segment.node.querySelectorAll
        ? segment.node.querySelectorAll('.tab').length > 0 : false;
      var onPill = hasMembers && !isGroupCollapsed(segment.groupId)
        && pillRect && pillRect.width > 0
        && x >= pillRect.left && x <= pillRect.left + pillRect.width;
      if (!onPill) {
        var memberIndex = isGroupCollapsed(segment.groupId)
          ? 1e9
          : segmentInsertIndex(segment, x, dragId, isDraft);
        return {
          groupId: segment.groupId,
          memberIndex: memberIndex,
          segment: segment,
          boundaryX: memberBoundaryX(segment, memberIndex, dragId, isDraft),
        };
      }
    }
    var info = slotIndexAt(x);
    return {
      groupId: null,
      layoutIndex: info.index,
      slots: info.slots,
      boundaryX: slotBoundaryX(info),
    };
  }

  function resolveGroupDrop(x) {
    var info = slotIndexAt(x);
    return { index: info.index, slots: info.slots, boundaryX: slotBoundaryX(info) };
  }

  function clearGroupFeedback() {
    var segments = groupSegments();
    for (var i = 0; i < segments.length; i++) {
      segments[i].node.className = String(segments[i].node.className || '')
        .replace(/ (drop-target|drop-before|drop-after|dragging)/g, '');
    }
  }

  /** 横坐标对应的插入位（0..n，n = 插到最后）与此刻屏幕上的会话 id 顺序。 */
  function boundaryFor(x) {
    var tabs = allTabNodes();
    var ids = [];
    var index = 0;
    for (var i = 0; i < tabs.length; i++) {
      ids.push(tabs[i].id);
      var rect = tabs[i].node.getBoundingClientRect ? tabs[i].node.getBoundingClientRect() : null;
      var mid = (rect && typeof rect.left === 'number' && typeof rect.width === 'number')
        ? rect.left + rect.width / 2
        : null;
      // 量不出中点时按"已经过了它"算，落点只会往右偏、不会是随机的。
      if (mid === null || x > mid) { index += 1; }
    }
    return { index: index, ids: ids };
  }

  /**
   * [CUSTOM- 2026-12-03] Drag feedback: same-group / ungrouped gets the insertion
   * line; a different group gets a whole-segment highlight. Drafts cannot be dropped
   * into a group (they have no stable session id yet).
   */
  function updateDragFeedback(x) {
    clearGroupFeedback();
    if (!dragId) { return; }
    var drop = resolveTabDrop(x);
    // Drafts have no stable session id: they cannot join a group.
    if (drop.groupId && kindOfTabId(dragId) === 'draft') {
      hideInsert();
      return;
    }
    showInsertAt(drop.boundaryX);
    if (drop.groupId && drop.segment && groupOfTabId(dragId) !== drop.groupId) {
      drop.segment.node.className = String(drop.segment.node.className || '') + ' drop-target';
    }
  }

  function endDrag() {
    dragId = null;
    dragGroupId = null;
    hideInsert();
    var tabs = allTabNodes();
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].node.className = String(tabs[i].node.className || '').replace(/ (dragging|drop-before|drop-after)/g, '');
    }
    clearGroupFeedback();
  }

  function removeFromList(list, id) {
    var at = list.indexOf(id);
    if (at >= 0) { list.splice(at, 1); }
  }

  /** Join a group at a member index: assignment + tabOrder (group member order). */
  function dropTabIntoGroupAt(fromId, groupId, memberIndex) {
    tabGroups.assignments[fromId] = groupId;
    removeLayoutToken(tabToken(fromId));
    var collapsedAt = tabGroups.collapsed.indexOf(groupId);
    if (collapsedAt >= 0) { tabGroups.collapsed.splice(collapsedAt, 1); }

    var models = tabModels();
    var order = [];
    var i;
    for (i = 0; i < models.length; i++) {
      if (models[i].kind !== 'draft' && models[i].id !== fromId) { order.push(models[i].id); }
    }
    var members = [];
    for (i = 0; i < order.length; i++) {
      if (groupOfTabId(order[i]) === groupId) { members.push(order[i]); }
    }
    var at = Math.max(0, Math.min(memberIndex, members.length));
    if (members.length > 0 && at < members.length) {
      var anchor = members[at];
      var pos = order.indexOf(anchor);
      if (pos >= 0) { order.splice(pos, 0, fromId); } else { order.push(fromId); }
    } else if (members.length > 0) {
      var last = members[members.length - 1];
      var lastPos = order.indexOf(last);
      if (lastPos >= 0) { order.splice(lastPos + 1, 0, fromId); } else { order.push(fromId); }
    } else {
      order.push(fromId);
    }
    tabOrder = order;
    NS.bridge.post({ type: 'setUiPref', tabOrder: order, tabGroups: groupsSnapshot() });
    renderTabs();
  }

  /** Expand a layout token list into the session order (group segments expand in place). */
  function sessionOrderFromLayout(tokens) {
    var membersByGroup = {};
    var i;
    for (i = 0; i < tabGroups.groups.length; i++) { membersByGroup[tabGroups.groups[i].id] = []; }
    var models = tabModels();
    for (i = 0; i < models.length; i++) {
      if (models[i].kind === 'draft') { continue; }
      var gid = groupOfTabId(models[i].id);
      if (gid && membersByGroup[gid]) { membersByGroup[gid].push(models[i].id); }
    }
    var order = [];
    for (i = 0; i < tokens.length; i++) {
      var token = tokens[i];
      if (token.indexOf('group:') === 0) {
        order = order.concat(membersByGroup[token.slice(6)] || []);
      } else if (token.indexOf('tab:') === 0) {
        order.push(token.slice(4));
      }
    }
    return order;
  }

  /** Leave groups: place a bare tab token at the mixed layout slot the pointer chose. */
  function dropTabToLayout(fromId, drop) {
    var wasAssigned = !!tabGroups.assignments[fromId];
    var beforeLayout = (tabGroups.layout || []).slice();
    delete tabGroups.assignments[fromId];
    var tokens = [];
    var tokenIndex = 0;
    var slots = drop.slots || [];
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i];
      if (slot.kind === 'draft') { continue; }
      if (i < drop.layoutIndex) { tokenIndex += 1; }
      tokens.push(slot.kind === 'group' ? groupToken(slot.id) : tabToken(slot.id));
    }
    var existing = tokens.indexOf(tabToken(fromId));
    var insertAt = tokenIndex;
    if (existing >= 0) {
      tokens.splice(existing, 1);
      if (existing < insertAt) { insertAt -= 1; }
    }
    insertAt = Math.max(0, Math.min(insertAt, tokens.length));
    tokens.splice(insertAt, 0, tabToken(fromId));
    tabGroups.layout = tokens;

    var nextOrder = sessionOrderFromLayout(tokens);
    var changed = wasAssigned || beforeLayout.length !== tokens.length;
    for (var l = 0; l < tokens.length && !changed; l++) {
      if (beforeLayout[l] !== tokens[l]) { changed = true; }
    }
    if (!changed) {
      var beforeOrder = [];
      var models = tabModels();
      for (var m = 0; m < models.length; m++) {
        if (models[m].kind !== 'draft') { beforeOrder.push(models[m].id); }
      }
      changed = beforeOrder.length !== nextOrder.length;
      for (var c = 0; c < nextOrder.length && !changed; c++) {
        if (beforeOrder[c] !== nextOrder[c]) { changed = true; }
      }
    }
    if (!changed) { renderTabs(); return; }
    tabOrder = nextOrder;
    NS.bridge.post({ type: 'setUiPref', tabOrder: nextOrder, tabGroups: groupsSnapshot() });
    renderTabs();
  }

  function dropOn(x) {
    var fromId = dragId;
    var fromKind = fromId ? kindOfTabId(fromId) : null;
    var drop = fromId ? resolveTabDrop(x) : null;
    var boundary = boundaryFor(x);
    endDrag();
    // 诊断常驻（本仓库的既有风格，见 scroll# / markdownRendered）：真机若仍"松手复位"，
    // 这一行与 dragStart 那一行合起来就能区分三种断法 —— dragstart 没跑 / drop 没到 /
    // 落了但顺序被别的东西覆盖（那就看日志里这条之后的 uiPrefs 回话）。
    console.warn('[vac] tabdrag drop from=' + String(fromId) + ' group=' + String(drop ? drop.groupId : null)
      + ' order=' + boundary.ids.join(','));
    if (!fromId || !drop) { return; }
    if (fromKind === 'draft') {
      // Drafts have no stable session id: they stay outside groups.
      if (drop.groupId) { return; }
      dropDraftAt(fromId, boundary.index, boundary.ids);
      return;
    }
    if (drop.groupId) {
      dropTabIntoGroupAt(fromId, drop.groupId, drop.memberIndex);
      return;
    }
    dropTabToLayout(fromId, drop);
  }

  /**
   * [CUSTOM- 草稿的落点（纯客户端，不写宿主 tabOrder）：
   * · 锚点 = 落点左侧最近的非草稿 tab；拖到整条末尾 = 没有锚点（排在末尾）；
   * · 拖到最前、左侧只有草稿时用 '__front__'；
   * · 同锚点的草稿之间用 draftOrder 决定先后，落点相邻的草稿决定插在它前面还是后面。
   */
  function dropDraftAt(fromId, index, ids) {
    var anchor = null;
    var i;
    for (i = index - 1; i >= 0; i--) {
      if (ids[i] !== fromId && kindOfTabId(ids[i]) !== 'draft') { anchor = ids[i]; break; }
    }
    if (index >= ids.length) {
      delete draftAfter[fromId];
    } else if (anchor) {
      draftAfter[fromId] = anchor;
    } else if (index <= 0) {
      draftAfter[fromId] = '__front__';
    } else {
      var leftId = null;
      for (i = index - 1; i >= 0; i--) { if (ids[i] !== fromId) { leftId = ids[i]; break; } }
      if (leftId && draftAfter[leftId]) { draftAfter[fromId] = draftAfter[leftId]; }
      else { delete draftAfter[fromId]; }
    }

    var order = draftOrder.slice();
    var at = order.indexOf(fromId);
    if (at >= 0) { order.splice(at, 1); }
    var leftDraft = null;
    for (i = index - 1; i >= 0; i--) {
      if (ids[i] !== fromId && kindOfTabId(ids[i]) === 'draft') { leftDraft = ids[i]; break; }
    }
    var rightDraft = null;
    for (i = index; i < ids.length; i++) {
      if (ids[i] !== fromId && kindOfTabId(ids[i]) === 'draft') { rightDraft = ids[i]; break; }
    }
    if (leftDraft) {
      var li = order.indexOf(leftDraft);
      if (li >= 0) { order.splice(li + 1, 0, fromId); } else { order.push(fromId); }
    } else if (rightDraft) {
      var ri = order.indexOf(rightDraft);
      if (ri >= 0) { order.splice(ri, 0, fromId); } else { order.unshift(fromId); }
    } else {
      order.push(fromId);
    }
    draftOrder = order;
    renderTabs();
  }

  /** 宿主 globalState 里那份顺序与分组（随 boot 的 uiPrefs 到达）。两项独立到达。 */
  function applyPrefs(prefs) {
    var changed = false;
    var order = prefs && prefs.tabOrder;
    if (order && order.length) {
      tabOrder = order.slice();
      changed = true;
    }
    if (prefs && prefs.tabGroups) {
      tabGroups = normalizeTabGroups(prefs.tabGroups);
      changed = true;
    }
    if (!changed) { return; }
    renderTabs();
    // [CUSTOM- 另一个面 / 重载恢复的收起状态可能把当前活动的分组收起来：焦点回退。
    ensureFocusVisible();
  }

  /**
   * [CUSTOM- 2026-12-05] The strip's tabs in the order the user actually sees
   * them, with each group segment expanded to its members in place (drafts
   * included). Reads the rendered strip — since grouped tabs the visual order
   * comes from 'tabGroups.layout', not from 'tabModels()', and the two can
   * disagree (a group segment may sit between ungrouped tabs, or tabOrder may
   * still carry ids that are not on screen).
   *
   * Returns null when the strip has not rendered the draft (caller falls back
   * to the logical 'tabModels()' order).
   */
  function visualOrderAroundDraft(draftId) {
    var slots = layoutSlots();
    if (slots.length === 0) { return null; }
    var models = tabModels();
    var members = {};
    var i;
    for (i = 0; i < models.length; i++) {
      if (models[i].kind === 'draft') { continue; }
      var groupId = groupOfTabId(models[i].id);
      if (groupId) { (members[groupId] = members[groupId] || []).push(models[i].id); }
    }
    var ids = [];
    var at = -1;
    for (i = 0; i < slots.length; i++) {
      var slot = slots[i];
      if (slot.kind === 'group') {
        var list = members[slot.id] || [];
        for (var m = 0; m < list.length; m++) { ids.push(list[m]); }
      } else if (slot.kind === 'draft' && slot.id === draftId) {
        at = ids.length;
        ids.push(slot.id);
      } else {
        ids.push(slot.id);
      }
    }
    return at < 0 ? null : { ids: ids, at: at };
  }

  /** The layout token a rendered tab lives under (a group member -> group token). */
  function tokenForTabId(id) {
    var groupId = groupOfTabId(id);
    return groupId ? groupToken(groupId) : tabToken(id);
  }

  /**
   * [CUSTOM- 2026-11-16] 草稿的首条消息发出后，用**这个草稿当前所在的位置**
   * 给新会话在 tabOrder 与 layout 里占位。
   *
   * 草稿是纯客户端 tab，不在宿主的 tabOrder 里；新会话（有 sessionId 之后）第一次出现时
   * 这段顺序里没有它 ⇒ tabModels 把它当"未知"追加到末尾。用户看到的就是"我明明把
   * New Session 拖到中间了，发出第一条消息它又跳到最后"。
   *
   * [CUSTOM- 2026-12-05] 邻居现在取自**渲染出来的条带**（分组段按成员展开），而不是
   * 'tabModels()'：分组页签上线后，逻辑顺序与视觉顺序可能不一致（分组段可以夹在两个
   * 未分组页签之间），按逻辑顺序算落点会把新页签放到用户没看见的位置。
   *
   * 把新 sessionId 插到草稿两侧邻居之间，**同时保留 tabOrder 里已有的 id**（包括当前
   * 没有打开的会话 —— 它们的位置要留给以后重新打开时用）。必须在草稿被移除**之前**
   * 调用（resolveDraft 的第一行）。
   */
  function adoptDraftPosition(draftId, sessionId) {
    if (!draftId || !sessionId) { return false; }
    var sideTabs = state.sessions.length > 0 && !!state.sessions[0].sideChat;
    if (sideTabs) { return false; }
    var models = tabModels();
    var i;
    var visual = visualOrderAroundDraft(draftId);
    if (!visual) {
      var fallbackAt = -1;
      var fallbackIds = [];
      for (i = 0; i < models.length; i++) {
        fallbackIds.push(models[i].id);
        if (models[i].kind === 'draft' && models[i].id === draftId) { fallbackAt = i; }
      }
      if (fallbackAt < 0) { return false; }
      visual = { ids: fallbackIds, at: fallbackAt };
    }

    // Neighbours in the visual order; other drafts are not stops.
    var left = null;
    var right = null;
    for (i = visual.at - 1; i >= 0; i--) {
      var lid = visual.ids[i];
      if (lid !== sessionId && kindOfTabId(lid) !== 'draft') { left = lid; break; }
    }
    for (i = visual.at + 1; i < visual.ids.length; i++) {
      var rid = visual.ids[i];
      if (rid !== sessionId && kindOfTabId(rid) !== 'draft') { right = rid; break; }
    }

    // Start from the persisted order (closed sessions included), then append any
    // rendered session that was never dragged / persisted, in rendered order.
    var next = [];
    var seen = {};
    for (i = 0; i < tabOrder.length; i++) {
      var id = tabOrder[i];
      if (!id || id === sessionId || seen[id]) { continue; }
      seen[id] = true;
      next.push(id);
    }
    for (i = 0; i < visual.ids.length; i++) {
      var vid = visual.ids[i];
      if (vid === sessionId || kindOfTabId(vid) === 'draft' || seen[vid]) { continue; }
      seen[vid] = true;
      next.push(vid);
    }

    var rightAt = right ? next.indexOf(right) : -1;
    var leftAt = left ? next.indexOf(left) : -1;
    var insertAt;
    if (rightAt >= 0) { insertAt = rightAt; }
    else if (leftAt >= 0) { insertAt = leftAt + 1; }
    else if (!left && right) { insertAt = 0; }
    else { insertAt = next.length; }
    next.splice(insertAt, 0, sessionId);

    tabOrder = next;
    // [CUSTOM- 2026-12-03] The draft's visual slot in the mixed layout becomes the
    // new session's slot. Without this the session would fall back to the layout end.
    ensureLayout(models);
    var layoutToken = tabToken(sessionId);
    if (tabGroups.layout.indexOf(layoutToken) < 0) {
      var rightToken = right ? tokenForTabId(right) : '';
      var leftToken = left ? tokenForTabId(left) : '';
      var rightTokenAt = rightToken ? tabGroups.layout.indexOf(rightToken) : -1;
      var leftTokenAt = leftToken ? tabGroups.layout.indexOf(leftToken) : -1;
      if (rightTokenAt >= 0) { tabGroups.layout.splice(rightTokenAt, 0, layoutToken); }
      else if (leftTokenAt >= 0) { tabGroups.layout.splice(leftTokenAt + 1, 0, layoutToken); }
      else if (!left && right) { tabGroups.layout.splice(0, 0, layoutToken); }
      else { tabGroups.layout.push(layoutToken); }
    }
    // [CUSTOM- 诊断常驻（与 tabdrag 同一条规矩）：真机再报"落点不对"时，日志里能直接
    // 看到草稿在哪、两侧邻居是谁、最终插到哪。
    console.warn('[vac] draft adopt ' + draftId + ' -> ' + sessionId
      + ' at=' + visual.at + ' left=' + String(left) + ' right=' + String(right)
      + ' next=' + next.join(','));
    // 先落盘再重渲染（与 dropOn 同一条规矩）：即使这一帧渲染失败，顺序也已经交上去了。
    NS.bridge.post({ type: 'setUiPref', tabOrder: next, tabGroups: groupsSnapshot() });
    return true;
  }

  /** [CUSTOM- 2026-12-03] Group reorder feedback: the same floating insertion line. */
  function markGroupDrop(x) {
    clearGroupFeedback();
    var info = resolveGroupDrop(x);
    showInsertAt(info.boundaryX);
  }

  function dropGroupOn(x) {
    var fromId = dragGroupId;
    var info = resolveGroupDrop(x);
    var before = (tabGroups.layout || []).slice();
    endDrag();
    if (!fromId) { return; }
    var tokens = [];
    var count = 0;
    for (var i = 0; i < info.slots.length; i++) {
      var slot = info.slots[i];
      if (slot.kind === 'draft') { continue; }
      if (slot.kind === 'group' && slot.id === fromId) { continue; }
      tokens.push(slot.kind === 'group' ? groupToken(slot.id) : tabToken(slot.id));
      if (i < info.index) { count += 1; }
    }
    var at = Math.max(0, Math.min(count, tokens.length));
    tokens.splice(at, 0, groupToken(fromId));
    tabGroups.layout = tokens;
    // Keep the groups array order aligned with the segment order.
    var byId = {};
    for (var g = 0; g < tabGroups.groups.length; g++) { byId[tabGroups.groups[g].id] = tabGroups.groups[g]; }
    var ordered = [];
    for (var t = 0; t < tokens.length; t++) {
      if (tokens[t].indexOf('group:') === 0) {
        var id = tokens[t].slice(6);
        if (byId[id]) { ordered.push(byId[id]); }
      }
    }
    if (ordered.length === tabGroups.groups.length) { tabGroups.groups = ordered; }
    var same = before.length === tokens.length;
    for (var s = 0; s < tokens.length && same; s++) { if (before[s] !== tokens[s]) { same = false; } }
    if (same) { renderTabs(); return; }
    persistTabGroups();
    renderTabs();
  }

  /**
   * [CUSTOM- 落点容器是整条标签栏：dragover / drop / dragleave 都挂在它身上。
   * 每个 tab 自己只留 dragstart（谁被拖）与 dragend（拖动结束归位清理）。
   */
  function installDrag() {
    if (!stripEl) { return; }
    stripEl.addEventListener('dragover', function (event) {
      if (!dragId && !dragGroupId) { return; }
      var x = pointerX(event);
      if (x === null) { return; }
      if (event.preventDefault) { event.preventDefault(); }
      if (event.dataTransfer) { event.dataTransfer.dropEffect = 'move'; }
      if (dragGroupId) { markGroupDrop(x); return; }
      updateDragFeedback(x);
    });
    stripEl.addEventListener('drop', function (event) {
      if (!dragId && !dragGroupId) { return; }
      var x = pointerX(event);
      if (x === null) { return; }
      if (event.preventDefault) { event.preventDefault(); }
      if (dragGroupId) { dropGroupOn(x); return; }
      dropOn(x);
    });
    stripEl.addEventListener('dragleave', function (event) {
      // 子节点之间移动也会冒上来（relatedTarget 仍在条带内）—— 只有真离开条带才清指示线。
      if (!dragId && !dragGroupId) { return; }
      var to = event.relatedTarget;
      if (to && stripEl.contains && stripEl.contains(to)) { return; }
      hideInsert();
      clearGroupFeedback();
    });
  }

  function dragStart(tab, model, event) {
    // 从关闭按钮起拖不该搬走整个 tab（用户点的是 ×）。
    if (event.target && event.target.closest && event.target.closest('.tab-close')) {
      if (event.preventDefault) { event.preventDefault(); }
      return;
    }
    dragId = model.id;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      // 有些浏览器不给 dataTransfer 挂数据就取消整次拖拽 —— 写个占位值最稳。
      try { event.dataTransfer.setData('text/plain', model.id); } catch (e) { /* 桩 DOM 没有它 */ }
    }
    // [CUSTOM- 2026-12-03] 不再让页签跟着鼠标飘：源页签淡化 + 落点指示线表达拖动。
    suppressDragImage(event);
    tab.className = String(tab.className || '') + ' dragging';
    console.warn('[vac] tabdrag start=' + model.id);
  }

  function renderTabs() {
    if (!tabsEl) { return; }
    // 重建会移除触发悬停的节点，mouseleave 不会再到达 —— 先收起自绘提示。
    hideTip();
    NS.dom.clear(tabsEl);
    var models = tabModels();
    // [CUSTOM- 2026-12-03] Restore prompt is up: do not show group icons until the
    // user chooses. Restore brings the groups back with the tabs; New session
    // discards them (boot calls setGroupsSuspended / discardGroups).
    if (groupsSuspended) {
      var flat = [];
      for (var fv = 0; fv < models.length; fv++) {
        if (isModelVisible(models[fv]) || models[fv].kind === 'draft') { flat.push(models[fv]); }
      }
      var flatSeen = false;
      for (var fa = 0; fa < flat.length; fa++) { if (isActiveModel(flat[fa])) { flatSeen = true; break; } }
      for (var fi = 0; fi < flat.length; fi++) {
        tabsEl.appendChild(buildTabNode(flat[fi], fi, flatSeen));
      }
      updateDensity();
      return;
    }

    // Panel members by group, in model order; the segment renders them as one run.
    var membersByGroup = {};
    var gi;
    for (gi = 0; gi < tabGroups.groups.length; gi++) { membersByGroup[tabGroups.groups[gi].id] = []; }
    for (var mi = 0; mi < models.length; mi++) {
      if (models[mi].kind === 'draft') { continue; }
      var memberGroup = groupOfTabId(models[mi].id);
      if (memberGroup && membersByGroup[memberGroup]) { membersByGroup[memberGroup].push(models[mi]); }
    }

    var items = layoutItems(models);
    // Roving tabindex: exactly ONE tab in the tab order across both kinds (the
    // standard tablist pattern, and arrow keys move between them) so Tab does
    // not stop once per session on the way to the composer.
    var visible = [];
    for (var ii = 0; ii < items.length; ii++) {
      if (items[ii].kind === 'tab') {
        visible.push(items[ii].model);
      } else {
        var segGroup = items[ii].group;
        if (!isGroupCollapsed(segGroup.id)) {
          var segMembers = membersByGroup[segGroup.id] || [];
          for (var sm = 0; sm < segMembers.length; sm++) { visible.push(segMembers[sm]); }
        }
      }
    }
    var activeSeen = false;
    for (var i = 0; i < visible.length; i++) { if (isActiveModel(visible[i])) { activeSeen = true; break; } }
    var visibleIndex = {};
    for (var vi = 0; vi < visible.length; vi++) { visibleIndex[visible[vi].id] = vi; }

    // [CUSTOM- 2026-12-03] Layout order interleaves bare ungrouped tabs and group
    // segments (so a group can sit between two ungrouped tabs). Empty groups keep their
    // pill: without a separate manager, the pill is the only way to rename/delete them.
    for (var itemIndex = 0; itemIndex < items.length; itemIndex++) {
      var item = items[itemIndex];
      if (item.kind === 'tab') {
        if (visibleIndex[item.model.id] !== undefined) {
          tabsEl.appendChild(buildTabNode(item.model, visibleIndex[item.model.id], activeSeen));
        }
        continue;
      }
      var group = item.group;
      var collapsed = isGroupCollapsed(group.id);
      var members = membersByGroup[group.id] || [];
      var segment = NS.dom.el('div', 'tab-group' + (collapsed ? ' collapsed' : ''));
      segment.setAttribute('data-group-id', group.id);
      if (segment.style && segment.style.setProperty) {
        segment.style.setProperty('--vac-group-color', groupColorCss(group.color));
      }
      var pill = NS.dom.el('button', 'tab-group-pill');
      pill.type = 'button';
      pill.setAttribute('data-group-pill', '');
      pill.setAttribute('data-group-id', group.id);
      pill.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      pill.title = group.name + ' (' + members.length
        + (members.length === 1 ? ' session' : ' sessions') + ') \\u2014 click to '
        + (collapsed ? 'expand' : 'collapse') + ', right-click to manage';
      pill.setAttribute('aria-label', pill.title);
      var badge = NS.dom.el('span', 'tab-group-badge', groupBadge(group.name));
      badge.setAttribute('aria-hidden', 'true');
      pill.appendChild(badge);
      pill.addEventListener('click', (function (groupId) {
        return function (event) {
          if (event && event.preventDefault) { event.preventDefault(); }
          if (event && event.stopPropagation) { event.stopPropagation(); }
          toggleGroupCollapse(groupId);
        };
      })(group.id));
      // [CUSTOM- 2026-12-03] 拖动组图标给分组排序（点击仍是收起/展开，阈值由原生拖拽管）。
      pill.setAttribute('draggable', 'true');
      pill.addEventListener('dragstart', (function (groupId, segmentEl) {
        return function (event) {
          if (event && event.stopPropagation) { event.stopPropagation(); }
          dragGroupId = groupId;
          if (event && event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            try { event.dataTransfer.setData('text/plain', groupId); } catch (e) { /* 桩 DOM */ }
          }
          suppressDragImage(event);
          segmentEl.className = String(segmentEl.className || '') + ' dragging';
        };
      })(group.id, segment));
      pill.addEventListener('dragend', function () { endDrag(); });
      segment.appendChild(pill);
      if (!collapsed) {
        for (var mg = 0; mg < members.length; mg++) {
          if (visibleIndex[members[mg].id] !== undefined) {
            segment.appendChild(buildTabNode(members[mg], visibleIndex[members[mg].id], activeSeen));
          }
        }
      }
      tabsEl.appendChild(segment);
    }
    updateDensity();
  }

  /** One tab node; the group rendering composes these under their own segments. */
  function buildTabNode(model, index, activeSeen) {
        var active = isActiveModel(model);
        var isDraft = model.kind === 'draft';
        var isRestore = model.kind === 'restore';
        var side = !isDraft && !isRestore && !!(model.summary && model.summary.sideChat);
        var label = isDraft ? 'New session'
          : (isRestore ? tabLabel(model.restore) : tabLabel(model.summary));
        var idAttr = isDraft ? 'data-draft-id' : (isRestore ? 'data-restore-id' : 'data-session-id');
        // [CUSTOM- A real <button>, not a div with a click handler:
        // the strip was unreachable by keyboard before, and Enter/Space on a
        // button fires 'click' natively (no keydown branch needed).
        var tab = NS.dom.el('button', 'tab' + (isDraft ? ' tab-draft' : '')
          + (isRestore ? ' tab-restore' : '') + (active ? ' active' : ''));
        tab.type = 'button';
        tab.setAttribute('role', 'tab');
        tab.setAttribute(idAttr, model.id);
        // [CUSTOM- 2026-10-29] 右键菜单 "Copy working directory" 用；草稿/待恢复没有真正的会话目录。
        if (!isDraft && !isRestore && model.summary && model.summary.cwd) {
          tab.setAttribute('data-cwd', model.summary.cwd);
        }
        // [CUSTOM- 2026-12-02] 右键 'New Session in This Folder' 会连同这个会话的
        // agent 一起继承（目录之外再带上 agent 类型），菜单运行时代码从这里读。
        if (!isDraft && !isRestore && model.summary && model.summary.agentName) {
          tab.setAttribute('data-agent', model.summary.agentName);
        }
        // [CUSTOM- 2026-10-29] 未读标记也写到 tab 上：即使 running 的优先级让圆点暂时是蓝色，
        // 右键菜单仍能知道"已经标记过未读"并置灰。
        if (!isDraft && !isRestore && model.summary && model.summary.unread) {
          tab.setAttribute('data-unread', '');
        }
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
        // [CUSTOM- 2026-11-12：紧凑模式下标题文字会被隐藏（只留目录徽标），
        // aria-label 让屏幕阅读器仍然读得到这个 tab 的名字。
        tab.setAttribute('aria-label', label);
        tab.tabIndex = active || (!activeSeen && index === 0) ? 0 : -1;
        // [CUSTOM- 自绘悬停提示（2026-10-27）：标签名正常色，会话 id 灰色。
        // [CUSTOM- 2026-11-22：会话 id 前带该会话所属 agent 的品牌图标（页签本身不再加图标，
        // 免得把每个 tab 撑长）；草稿/待恢复的 id 行同样带上，悬停即可确认"这是谁"。
        var tipAgentName = isDraft ? (model.draft.agentName || state.defaultAgent)
          : (isRestore ? model.restore.agentName : (model.summary && model.summary.agentName));
        var tipAgentKind = tipAgentName ? agentKindOf(tipAgentName) : null;
        var tabLines = isDraft
          ? [{ text: model.draft.cwd || 'Default directory' },
            { text: '(not created yet)', dim: true, icon: tipAgentKind }]
          : (isRestore
            ? [{ text: label },
              { text: model.id, dim: true, icon: tipAgentKind }]
              .concat(model.restore.app ? [{ text: '(' + model.restore.app + ')', dim: true }] : [])
              .concat([{ text: '(not loaded yet \\u2014 click to open)', dim: true }])
            : (side
              ? [{ text: 'From ' + (model.summary.sideChat.parentTitle || model.summary.sideChat.parentSessionId) },
                { text: 'Side: ' + model.id, dim: true, icon: tipAgentKind },
                { text: 'Inherited: ' + model.summary.sideChat.forkedAt, dim: true }]
              : [{ text: label }, { text: model.id, dim: true, icon: tipAgentKind }]));

        // [CUSTOM- 目录标识：dot 里写目录缩写，一个字母一个 span
        // （3 个走「上 2 下 1」、4 个走 2x2，靠 styles.ts 那套两列网格排）。
        // 228：字母数写进 data-len —— styles.ts 按它分档字号、并决定走单行还是两行网格。
        // 229：dot 同时承载状态色，所以 tooltip 是**两行、各带标签**：目录路径 + 当前状态
        // （颜色读不出名字，得让悬停能问）。没有 cwd 的会话只留状态那一行。
        var dot = NS.dom.el('span', isDraft ? 'tab-dot draft'
          : (isRestore ? 'tab-dot restore' : dotClass(model.summary)));
        var dotLines = null;
        if (!isDraft && !isRestore) {
          var abbrev = directoryAbbrev(model.summary.cwd);
          if (abbrev.length > 0) { dot.setAttribute('data-len', String(abbrev.length)); }
          for (var li = 0; li < abbrev.length; li++) {
            dot.appendChild(NS.dom.el('span', 'dir-letter', abbrev[li]));
          }
          // [CUSTOM- 2026-10-27：路径不再带 'Dir:' 前缀，State 文字用次要色。
          dotLines = (model.summary.cwd ? [{ text: model.summary.cwd }] : [])
            .concat([{ text: 'State: ' + dotStatusText(model.summary), dim: true }]);
        }
        // [CUSTOM- 同一层 mouseover 决定这次悬停讲的是「tab」还是「目录图标」：
        // mouseenter 不冒泡，从图标移回 tab 背景时不会再触发一次，提示会消失。
        tab.addEventListener('mouseover', function (event) {
          var target = event && event.target;
          var onDot = dotLines && target
            && (target === dot || (dot.contains && dot.contains(target)));
          showTip(onDot ? dot : tab, onDot ? dotLines : tabLines);
        });
        tab.addEventListener('mouseleave', hideTip);
        tab.addEventListener('focus', function () { showTip(tab, tabLines); });
        tab.addEventListener('blur', hideTip);
        tab.appendChild(dot);
        tab.appendChild(NS.dom.el('span', 'tab-label', label));

        var close = NS.dom.el('button', 'tab-close', '\\u00d7');
        close.type = 'button';
        close.title = isDraft ? 'Discard this draft'
          : (isRestore ? 'Forget this session (do not offer it again)' : 'Close this session');
        close.setAttribute('aria-label', (isDraft ? 'Discard ' : 'Close ') + label);
        // [CUSTOM- OUT of the tab order. The × lives inside the tab button,
        // so with the default tabindex every session's close button was its own tab stop
        // — ten sessions meant ten extra stops on the way to the composer, defeating the
        // roving tabindex the strip is built around (and a stray Enter on the way closed
        // a session). Delete/Backspace already closes the focused tab.
        close.tabIndex = -1;
        close.addEventListener('click', function (event) {
          event.stopPropagation();
          closeModel(model, close, event);
        });
        tab.appendChild(close);

        tab.addEventListener('click', function () {
          if (!active) { activateModel(model); }
        });
        // [CUSTOM- 中键关闭（2026-10-21）：与 × / Delete / 右键 Close 汇入同一个
        // closeModel（草稿、待恢复、真会话各自的语义都不变）。
        // mousedown 里先阻止默认行为 —— 否则 WebView 会进入中键自动滚动。
        tab.addEventListener('mousedown', function (event) {
          if (event.button === 1 && event.preventDefault) { event.preventDefault(); }
        });
        tab.addEventListener('auxclick', function (event) {
          if (event.button !== 1) { return; }
          if (event.preventDefault) { event.preventDefault(); }
          if (event.stopPropagation) { event.stopPropagation(); }
          closeModel(model, tab, event);
        });
        // [CUSTOM- 手工排序。2026-11-12 起**草稿也能拖**（它现在有 draftOrder / draftAfter，
        // 见 tabModels）；Side 仍不参与（Side 面板有自己的顺序语义）。
        // [CUSTOM- 2026-11-10] 待恢复（未 load）的 tab 也参与：它和真会话共用 tabOrder，
        // 不让拖就会留下"恢复出来的几条永远钉在原位/别的 tab 插不进去"的死角。Side 仍不参与。
        // [CUSTOM- 这里只留"谁被拖"与"拖完清理"；落点（dragover/drop/dragleave）
        // 在条带上，见 installDrag。
        if (!side) {
          tab.setAttribute('draggable', 'true');
          tab.addEventListener('dragstart', function (event) { dragStart(tab, model, event); });
          tab.addEventListener('dragend', function () { endDrag(); });
        }
        var groupId = groupOfTabId(model.id);
        if (groupId) { tab.setAttribute('data-group-id', groupId); }
        return tab;
  }

  /**
   * [CUSTOM- 页签密度（2026-11-12）：tab 多时先压缩宽度（浏览器式），压到只剩省略号
   * 仍放不下就隐藏标签文字，最后隐藏关闭按钮；都不行才退回横向滚动（.tabs 的
   * overflow-x 兜底）。读 scrollWidth 会同步 reflow，但只在重绘时做两次、tab 数量有限。
   * 桩 DOM 没有布局（scrollWidth / clientWidth 为 0）⇒ 不切换任何密度类。
   */
  function updateDensity() {
    if (!tabsEl) { return; }
    tabsEl.className = 'tabs';
    if (!tabsEl.scrollWidth || !tabsEl.clientWidth) { return; }
    if (tabsEl.scrollWidth <= tabsEl.clientWidth + 1) { return; }
    tabsEl.className = 'tabs compact';
    if (tabsEl.scrollWidth <= tabsEl.clientWidth + 1) { return; }
    tabsEl.className = 'tabs compact tight';
  }

  /**
   * [CUSTOM- 自绘悬停提示（2026-10-27）。原生 title 只能整段同色，而用户要求
   * 会话 tab 的 SessionId、目录图标的 State 用灰色 —— 只能渲染成一条浮层。
   * 'lines' 里每项是 { text, dim, icon }；dim = 次要色，icon = agent kind（品牌图标）。
   */
  function hideTip() {
    if (tipEl) { tipEl.hidden = true; }
  }

  function showTip(anchor, lines) {
    if (!tipEl || !anchor || !lines || lines.length === 0) { return; }
    NS.dom.clear(tipEl);
    for (var i = 0; i < lines.length; i++) {
      var line = NS.dom.el('div', 'tab-tip-line' + (lines[i].dim ? ' dim' : ''));
      if (lines[i].icon) {
        var glyph = agentGlyph(lines[i].icon, 'tab-tip-icon');
        if (glyph) { line.appendChild(glyph); }
      }
      line.appendChild(NS.dom.el('span', 'tab-tip-text', lines[i].text || ''));
      tipEl.appendChild(line);
    }
    tipEl.hidden = false;
    var rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : { left: 0, bottom: 0, width: 0 };
    var width = tipEl.getBoundingClientRect ? tipEl.getBoundingClientRect().width : 0;
    var viewport = window.innerWidth || 800;
    var left = Math.max(4, Math.min(rect.left || 0, viewport - width - 8));
    tipEl.style.left = left + 'px';
    tipEl.style.top = ((rect.bottom || 0) + 6) + 'px';
  }

  /** Icon kind for an agent: the profile kind when known, else the generic glyph. */
  function agentIconKind(kind) {
    return kind === 'claude' ? 'claude' : kind === 'codex' ? 'codex' : 'agent';
  }

  /** [CUSTOM- 2026-11-22] Brand glyph for an agent kind (shape mapping lives in icons.ts). */
  function agentGlyph(kind, className) {
    if (!NS.icons || !NS.icons.icon) { return null; }
    var shape = NS.icons.shapeForAgent ? NS.icons.shapeForAgent(kind) : agentIconKind(kind);
    return NS.icons.icon(shape, className);
  }

  function agentKindOf(name) {
    for (var i = 0; i < state.agentChoices.length; i++) {
      if (state.agentChoices[i].name === name) { return state.agentChoices[i].kind || null; }
    }
    for (var j = 0; j < state.sessions.length; j++) {
      if (state.sessions[j].agentName === name) { return state.sessions[j].agentKind || null; }
    }
    return null;
  }

  function agentDescription(name) {
    var kind = agentKindOf(name);
    if (kind === 'claude') { return 'Claude Code agent'; }
    if (kind === 'codex') { return 'OpenAI Codex agent'; }
    return 'ACP agent';
  }

  function closeDefaultAgentMenu() {
    if (defaultAgentMenu) { defaultAgentMenu.className = 'picker-menu default-agent-menu'; }
    if (defaultAgentBtn) { defaultAgentBtn.className = 'tab-settings tab-agent'; }
  }

  /**
   * [CUSTOM- The menu lives inside .tab-strip, whose overflow:hidden would clip
   * an absolutely positioned dropdown. It is position:fixed, so place it under
   * the button (flip above when the viewport is short) and keep it inside the
   * horizontal bounds.
   */
  function placeDefaultAgentMenu() {
    if (!defaultAgentBtn || !defaultAgentMenu) { return; }
    if (!defaultAgentBtn.getBoundingClientRect || !defaultAgentMenu.getBoundingClientRect) { return; }
    var rect = defaultAgentBtn.getBoundingClientRect();
    var box = defaultAgentMenu.getBoundingClientRect();
    var viewportWidth = window.innerWidth || 800;
    var viewportHeight = window.innerHeight || 600;
    var width = box.width || 240;
    var height = box.height || 0;
    var left = Math.max(4, Math.min(rect.right - width, viewportWidth - width - 8));
    var top = rect.bottom + 4;
    if (height > 0 && top + height > viewportHeight - 8) {
      top = Math.max(8, rect.top - height - 4);
    }
    defaultAgentMenu.style.left = left + 'px';
    defaultAgentMenu.style.top = top + 'px';
  }

  function renderDefaultAgentButton() {
    if (!defaultAgentBtn) { return; }
    var name = state.defaultAgent;
    defaultAgentBtn.hidden = !name;
    NS.dom.clear(defaultAgentBtn);
    if (!name) { return; }
    var glyph = NS.icons && NS.icons.icon
      ? NS.icons.icon(agentIconKind(agentKindOf(name)), 'btn-icon')
      : null;
    if (glyph) { defaultAgentBtn.appendChild(glyph); }
    // [CUSTOM- 2026-12-02 用户要求：与会话目录栏同一套观感 —— 品牌图标 + 下拉三角，
    // 一眼看出这是一颗可切换的下拉按钮，而不是一个"点了不知道会发生什么"的图标。
    // 只显示图标与三角：agent 工具名不占页签栏宽度，名称在悬停提示与菜单里。
    var caret = NS.icons && NS.icons.icon ? NS.icons.icon('chevron', 'tab-agent-caret') : null;
    if (caret) { defaultAgentBtn.appendChild(caret); }
    var title = 'Default agent: ' + name + ' (click to change)';
    defaultAgentBtn.title = title;
    defaultAgentBtn.setAttribute('aria-label', title);
  }

  function renderDefaultAgentMenu() {
    if (!defaultAgentMenu) { return; }
    NS.dom.clear(defaultAgentMenu);
    defaultAgentMenu.appendChild(NS.dom.el('div', 'picker-title', 'Default agent'));
    for (var i = 0; i < state.agentChoices.length; i++) {
      (function (choice) {
        var active = choice.name === state.defaultAgent;
        var item = NS.dom.el('button', 'picker-item' + (active ? ' active' : ''), '');
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', active ? 'true' : 'false');
        var glyph = NS.icons && NS.icons.icon
          ? NS.icons.icon(agentIconKind(choice.kind), 'picker-icon')
          : null;
        if (glyph) { item.appendChild(glyph); }
        var body = NS.dom.el('span', 'picker-item-body');
        body.appendChild(NS.dom.el('span', 'picker-item-label', choice.name));
        body.appendChild(NS.dom.el('span', 'picker-item-desc', agentDescription(choice.name)));
        item.appendChild(body);
        if (active) {
          var check = NS.icons && NS.icons.icon ? NS.icons.icon('check', 'picker-check') : null;
          if (check) { item.appendChild(check); }
        }
        item.addEventListener('click', function (event) {
          event.stopPropagation();
          closeDefaultAgentMenu();
          // Optimistic: the host echoes the value back in the 'agents' / 'settings' messages.
          state.defaultAgent = choice.name;
          renderDefaultAgentButton();
          NS.bridge.post({ type: 'setSetting', key: 'vac.defaultAgent', value: choice.name });
        });
        defaultAgentMenu.appendChild(item);
      })(state.agentChoices[i]);
    }
  }

  function setAgentChoices(payload) {
    var agents = payload && payload.agents ? payload.agents : [];
    state.agentChoices = agents;
    state.defaultAgent = payload && payload.defaultAgent
      ? payload.defaultAgent
      : (agents.length > 0 ? agents[0].name : null);
    renderDefaultAgentButton();
    if (defaultAgentMenu && defaultAgentMenu.className.indexOf('open') !== -1) {
      renderDefaultAgentMenu();
      placeDefaultAgentMenu();
    }
  }

  /**
   * [CUSTOM- 没有聚焦会话/草稿时地址栏显示的那一份内容：宿主解析出的默认目录，
   * 宿主值到达前先给一句文案（与 058 草稿页原本的兜底同一句）。单点函数是为了让
   * 'renderHeader(null)' / 'renderDraftHeader' / 'currentCwd' 三处**同源**（pitfalls #19）。
   */
  function defaultCwdLabel() {
    return defaultCwd || 'Default directory';
  }

  /**
   * [CUSTOM- 2026-11-22] 地址栏（#cwdBtn）的内容：**Agent 品牌图标 + 目录文本**渲染在同一个
   * 按钮里，图标紧贴路径、不额外占宽度 —— 读起来是"这个 agent 在这个目录"，而不是两个控件。
   * 图标 aria-hidden：可读名称走按钮自己的 aria-label/title（含 agent 名）。
   */
  function renderCwd(text, title, agentName, agentTip, pickDraftId) {
    NS.dom.clear(cwdBtn);
    var kind = agentName ? agentKindOf(agentName) : null;
    var glyph = kind ? agentGlyph(kind, 'session-agent-icon') : null;
    if (glyph) {
      var badge = NS.dom.el('span', 'session-agent');
      badge.setAttribute('aria-hidden', 'true');
      badge.appendChild(glyph);
      cwdBtn.appendChild(badge);
      if (agentTip) {
        badge.title = agentTip;
        title = (title ? title + '\\n' : '') + agentTip;
      }
      // [CUSTOM- 草稿页：图标即 Agent 切换入口（点它弹列表）。会话开始后不可点 ——
      // provider / agent 在创建时锁定，换 agent 只能新建会话。
      if (pickDraftId) {
        // [CUSTOM- 一颗小三角：只看图标看不出"这里能点开一个列表"，加上它就明显了。
        var caret = NS.icons && NS.icons.icon ? NS.icons.icon('chevron', 'session-agent-caret') : null;
        if (caret) { badge.appendChild(caret); }
        badge.setAttribute('aria-hidden', 'false');
        badge.setAttribute('role', 'button');
        badge.setAttribute('tabindex', '0');
        badge.setAttribute('aria-label', agentTip || 'Agent');
        badge.setAttribute('data-agent-pick', '');
        var open = function (event) {
          // 地址栏本身点开目录抽屉：切换 Agent 不能顺带把抽屉也打开。
          if (event && event.stopPropagation) { event.stopPropagation(); }
          if (event && event.preventDefault) { event.preventDefault(); }
          openDraftAgentMenu(badge, pickDraftId);
        };
        badge.addEventListener('click', open);
        badge.addEventListener('keydown', function (event) {
          if (!event || (event.key !== 'Enter' && event.key !== ' ')) { return; }
          open(event);
        });
      }
    }
    cwdBtn.appendChild(NS.dom.el('span', 'session-title-text', text));
    cwdBtn.title = title || '';
    // [CUSTOM- 含图标时给按钮一个不会把"图标"读成路径字符的可读名。
    cwdBtn.setAttribute('aria-label', agentName ? agentName + ': ' + text : text);
  }

  function renderHeader(summary) {
    if (!summary) {
      // [CUSTOM- 这一格**不再隐藏**（090 的相反决定）。那时面板是"已连接、
      // 还没有会话"—— 连接适配器（npx 下载）那几十秒正是这个状态：整格空着像坏了，而且
      // 这一行唯一的弹性项就是它（.session-title 是 flex: 1），隐藏它会把 Times 那一组
      // 右侧控件整组拽到左边。090 的顾虑是"能点开目录抽屉、抽屉却在讲一个没有会话的面板"
      // —— 改用 disabled 解决：按钮在事件层面点不动，抽屉根本打不开。
      cwdBtn.hidden = false;
      cwdBtn.disabled = true;
      renderCwd(defaultCwdLabel(), defaultCwd
        ? defaultCwd + '\\nThe next session will be created here'
        : 'Working directory', null);
      return;
    }
    cwdBtn.hidden = false;
    cwdBtn.disabled = false;
    renderCwd(summary.cwd || '', summary.cwd || '', summary.agentName,
      summary.agentName
        ? 'Agent: ' + summary.agentName + ' (fixed for this session \u2014 start a new session to switch)'
        : null);
  }

  /**
   * [CUSTOM- The directory the header (the "address bar") is showing
   * right now, or null when it shows none.
   *
   * Read off the same state renderHeader/renderDraftHeader render from, so "what
   * the history filter defaults to" cannot drift away from "what the user sees up
   * there" (pitfalls #19). A DRAFT's directory is client-local (058), so this is
   * also the only side that can answer for a draft page at all.
   */
  function currentCwd() {
    var i;
    for (i = 0; i < state.drafts.length; i++) {
      if (state.drafts[i].draftId === state.focusedDraftId) { return state.drafts[i].cwd || null; }
    }
    for (i = 0; i < state.sessions.length; i++) {
      if (state.sessions[i].sessionId === state.focusedId) { return state.sessions[i].cwd || null; }
    }
    // [CUSTOM- 空态现在**也显示**一个目录（默认目录），所以这里跟着答它 ——
    // 否则"用户看到的"与"历史默认筛的"就分家了，而 155 整条规则建立在这两者同源上。
    return defaultCwd || null;
  }

  /** [CUSTOM- Header for a draft: it shows the directory it WILL use. */
  function renderDraftHeader(draft) {
    // [CUSTOM- A draft HAS a directory to show (and to pick), so the button
    // comes back even though there is no session yet.
    cwdBtn.hidden = false;
    cwdBtn.disabled = false;
    // [CUSTOM- 还没选过目录时显示**真正的默认目录**（宿主值），与空态那一格
    // 同一份文案 —— 草稿的抽屉收到 choices 后也会把 defaultCwd 采用成自己的 cwd（058）。
    // [CUSTOM- 2026-11-22] 草稿还没有会话，用它的目标 agent（默认 agent）显示图标。
    var draftAgent = draft && draft.agentName ? draft.agentName : state.defaultAgent;
    renderCwd(draft && draft.cwd ? draft.cwd : defaultCwdLabel(),
      'This session will be created in this directory\\n(not created yet)', draftAgent,
      draftAgent ? 'Agent: ' + draftAgent + ' (click to change for this new session)' : null,
      draft ? draft.draftId : null);
  }

  /**
   * [CUSTOM- 地址栏此刻**显示的是哪个 agent**：草稿用它的目标 agent，会话用它的 agent，
   * 空态用默认 agent。会话历史抽屉必须问这个值 —— 否则宿主拿"上一次聚焦的会话"去列，
   * 用户在草稿页选了 Claude 却看到 Codex 的历史（图标也跟着对不上）。
   */
  function currentAgent() {
    var i;
    for (i = 0; i < state.drafts.length; i++) {
      if (state.drafts[i].draftId === state.focusedDraftId) {
        return state.drafts[i].agentName || state.defaultAgent || null;
      }
    }
    for (i = 0; i < state.sessions.length; i++) {
      if (state.sessions[i].sessionId === state.focusedId) { return state.sessions[i].agentName || null; }
    }
    return state.defaultAgent || null;
  }

  function closeDraftAgentMenu() {
    if (draftAgentMenu) { draftAgentMenu.className = 'picker-menu default-agent-menu'; }
    draftAgentAnchor = null;
    draftAgentDraftId = null;
  }

  /** Fixed-position dropdown under the address-bar badge (the bar itself is not clipped). */
  function placeDraftAgentMenu(anchor) {
    if (!draftAgentMenu || !anchor || !anchor.getBoundingClientRect) { return; }
    if (!draftAgentMenu.getBoundingClientRect) { return; }
    var rect = anchor.getBoundingClientRect();
    var box = draftAgentMenu.getBoundingClientRect();
    var viewportWidth = window.innerWidth || 800;
    var viewportHeight = window.innerHeight || 600;
    var width = box.width || 240;
    var height = box.height || 0;
    var left = Math.max(4, Math.min(rect.left, viewportWidth - width - 8));
    var top = rect.bottom + 4;
    if (height > 0 && top + height > viewportHeight - 8) { top = Math.max(8, rect.top - height - 4); }
    draftAgentMenu.style.left = left + 'px';
    draftAgentMenu.style.top = top + 'px';
  }

  function renderDraftAgentMenu() {
    if (!draftAgentMenu) { return; }
    NS.dom.clear(draftAgentMenu);
    draftAgentMenu.appendChild(NS.dom.el('div', 'picker-title', 'Agent for this new session'));
    var current = currentAgent();
    for (var i = 0; i < state.agentChoices.length; i++) {
      (function (choice) {
        var active = choice.name === current;
        var item = NS.dom.el('button', 'picker-item' + (active ? ' active' : ''), '');
        item.type = 'button';
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', active ? 'true' : 'false');
        var glyph = NS.icons && NS.icons.icon
          ? NS.icons.icon(agentIconKind(choice.kind), 'picker-icon')
          : null;
        if (glyph) { item.appendChild(glyph); }
        var body = NS.dom.el('span', 'picker-item-body');
        body.appendChild(NS.dom.el('span', 'picker-item-label', choice.name));
        body.appendChild(NS.dom.el('span', 'picker-item-desc', agentDescription(choice.name)));
        item.appendChild(body);
        if (active) {
          var check = NS.icons && NS.icons.icon ? NS.icons.icon('check', 'picker-check') : null;
          if (check) { item.appendChild(check); }
        }
        item.addEventListener('click', function (event) {
          event.stopPropagation();
          var draftId = draftAgentDraftId;
          closeDraftAgentMenu();
          if (draftId && NS.draft && NS.draft.setAgent) { NS.draft.setAgent(draftId, choice.name); }
        });
        draftAgentMenu.appendChild(item);
      })(state.agentChoices[i]);
    }
  }

  function openDraftAgentMenu(anchor, draftId) {
    if (!draftAgentMenu || !anchor) { return; }
    closeDefaultAgentMenu();
    draftAgentAnchor = anchor;
    draftAgentDraftId = draftId;
    draftAgentMenu.className = 'picker-menu default-agent-menu open';
    renderDraftAgentMenu();
    placeDraftAgentMenu(anchor);
  }

  /** [CUSTOM- 2026-11-22] Re-render the focused draft header (its agent just changed). */
  function refreshFocusedDraft() {
    if (!state.focusedDraftId) { return; }
    for (var i = 0; i < state.drafts.length; i++) {
      if (state.drafts[i].draftId === state.focusedDraftId) {
        renderDraftHeader(state.drafts[i]);
        return;
      }
    }
  }

  function setSessions(sessions) {
    // [CUSTOM- 重建 tab 条会移除当前聚焦的节点；焦点若在 tab 栏内，重绘后要还回去。
    var keepTabFocus = focusInTabs();
    state.sessions = sessions || [];
    // [CUSTOM- 某个待恢复的会话已经活了（用户点了它、或它被别处 load 回来）⇒
    // 真 tab 顶替本地那条，别两处并存。
    var live = {};
    var i;
    for (i = 0; i < state.sessions.length; i++) {
      live[state.sessions[i].sessionId] = true;
      // [CUSTOM- 只收割"会话已活"这一事实，**不解 pending**：Sessions 注册可能早于
      // 真正的 focus / load 完成，此时解除单飞会让下一次按键发出重复请求。
      // pending 只由真正的 focus 或 restoreFinished 释放；focus 意图在 setFocus 消费。
    }
    var kept = [];
    for (i = 0; i < restoring.length; i++) { if (!live[restoring[i].sessionId]) { kept.push(restoring[i]); } }
    restoring = kept;
    if (keepTabFocus) { tabFocusExpected = true; }
    renderTabs();
    if (keepTabFocus) { restoreFocusIfExpected(); }
  }

  /** [CUSTOM- 建一批"待恢复"的本地 tab（点 Restore 时由 boot 调）。 */
  function setRestoring(list) {
    restoring = (list || []).slice();
    // 已经不在列表里的（被关掉 / 宿主放弃）不再锁着，下一次还能重新请求。
    var known = {};
    var i;
    for (i = 0; i < restoring.length; i++) { known[restoring[i].sessionId] = true; }
    var held = [];
    for (var id in restorePending) {
      if (Object.prototype.hasOwnProperty.call(restorePending, id) && !known[id]) { held.push(id); }
    }
    for (i = 0; i < held.length; i++) { releaseRestore(held[i]); }
    renderTabs();
  }

  function dropRestoring(sessionId) {
    releaseRestore(sessionId);
    var kept = [];
    for (var i = 0; i < restoring.length; i++) {
      if (restoring[i].sessionId !== sessionId) { kept.push(restoring[i]); }
    }
    restoring = kept;
    renderTabs();
  }

  function setFocus(summary) {
    // [CUSTOM- 宿主对同一会话的 focus 回包会再次触发本函数并重绘 tab 条；
    // 若此刻焦点在 tab 栏内（例如快捷键刚把焦点放上去），重绘后必须还回去，
    // 否则焦点掉到 body，下一次快捷键/键盘导航就断了。
    var keepTabFocus = focusInTabs();
    var refocusAfterRestore = summary ? consumeRestoreFocusIntent(summary.sessionId) : false;
    if (summary) { releaseRestore(summary.sessionId); }
    if (keepTabFocus || (refocusAfterRestore && focusAllowedAfterRestore())) { tabFocusExpected = true; }
    state.focusedId = summary ? summary.sessionId : null;
    if (summary) { state.focusedDraftId = null; }
    renderTabs();
    renderHeader(summary);
    restoreFocusIfExpected();
  }

  /**
   * [CUSTOM- Drafts are LOCAL, so the server-driven 'setSessions'
   * must leave them alone — that is the whole reason this is a separate entry
   * point rather than part of 'state.sessions'.
   */
  function setDrafts(drafts, focusedDraftId) {
    state.drafts = drafts || [];
    state.focusedDraftId = focusedDraftId || null;
    syncDraftOrder();
    renderTabs();
  }

  /**
   * [CUSTOM- 把新草稿插到某个 tab 右侧（右键菜单的 "New Session to the Right" 与
   * "New Session in This Folder"）。锚点只是客户端内存，不写宿主 tabOrder。
   */
  function placeDraftAfter(draftId, anchorId) {
    if (!draftId) { return; }
    if (anchorId) { draftAfter[draftId] = anchorId; } else { delete draftAfter[draftId]; }
    if (draftOrder.indexOf(draftId) === -1) { draftOrder.push(draftId); }
    renderTabs();
  }

  /** Focus a draft (client-local, no host round-trip). */
  function setDraftFocus(draft) {
    state.focusedId = null;
    state.focusedDraftId = draft ? draft.draftId : null;
    renderTabs();
    renderDraftHeader(draft);
    restoreFocusIfExpected();
  }

  /**
   * [CUSTOM- The host's resolved default directory (rides on 'boot').
   * Only the state that actually shows it needs a repaint: with a session or a draft
   * focused the address bar is showing something else, and the next render will pick
   * the new value up anyway (it is read, never copied).
   */
  function setDefaultCwd(value) {
    var next = typeof value === 'string' ? value : '';
    if (next === defaultCwd) { return; }
    defaultCwd = next;
    if (!state.focusedId && !state.focusedDraftId) { renderHeader(null); }
  }

  function restoreFocusIfExpected() {
    // [CUSTOM- Arrow navigation changed the selection, but the
    // re-render dropped DOM focus to <body>; put it back on the new active tab
    // so the next arrow key still works. Only done when the move came from the
    // keyboard — a mouse click should not steal focus.
    if (!tabFocusExpected) { return; }
    tabFocusExpected = false;
    var active = activeTabNode();
    if (active) { active.focus(); }
  }

  /** Let boot's draft path reuse the keyboard focus restore. */
  function expectTabFocus() { tabFocusExpected = true; }

  /**
   * [CUSTOM- Focus the first real session, if there is one.
   * Used when the last draft is discarded and something has to take over.
   */
  function focusFirstSession() {
    var models = tabModels();
    for (var i = 0; i < models.length; i++) {
      if (models[i].kind === 'session') {
        NS.bridge.post({ type: 'focusSession', sessionId: models[i].id });
        return true;
      }
    }
    return false;
  }

  NS.tabs = {
    init: init,
    setSessions: setSessions,
    // [CUSTOM- 宿主的 vac.agents + 生效的 vac.defaultAgent；页签栏右侧的默认 Agent 图标/下拉。
    setAgentChoices: setAgentChoices,
    refreshFocusedDraft: refreshFocusedDraft,
    defaultAgentName: function () { return state.defaultAgent; },
    setFocus: setFocus,
    setDrafts: setDrafts,
    setDraftFocus: setDraftFocus,
    expectTabFocus: expectTabFocus,
    focusFirstSession: focusFirstSession,
    // [CUSTOM- The history picker's filter default comes from here.
    currentCwd: currentCwd,
    // [CUSTOM- 地址栏显示的 agent（会话历史必须按它列，否则草稿页会列出别的 agent 的历史）。
    currentAgent: currentAgent,
    // [CUSTOM- 手工 tab 顺序：宿主 globalState 那份，随 uiPrefs 消息到达。
    applyPrefs: applyPrefs,
    // [CUSTOM- 空态地址栏显示的那份默认目录（随 boot 消息到达）。
    setDefaultCwd: setDefaultCwd,
    // [CUSTOM- 待恢复的会话（本地 tab）：由 boot 的 restoreChoice 喂。
    setRestoring: setRestoring,
    // [CUSTOM- 会话 tab 右键菜单的 Close 入口（见 contextMenu.itemsFor）。
    closeTabNode: closeTabNode,
    // [CUSTOM- 快捷键 Alt+W：关闭当前活动 tab（与 × / 中键 / 右键 Close 同一条 closeModel）。
    closeActive: closeActive,
    // [CUSTOM- 会话 tab 右键菜单的 Rename 入口（面板内输入浮层）。
    startRename: startRename,
    // [CUSTOM- F2：重命名当前活动 tab 的会话（与右键 Rename 同一个浮层）。
    renameActive: renameActive,
    // [CUSTOM- 前/后一个 tab（-1 / +1，首尾循环），快捷键入口。
    activateRelative: activateRelative,
    // [CUSTOM- 快捷键懒恢复的完结结果（宿主 'restoreFinished' 消息消费）。
    finishRestore: finishRestore,
    // [CUSTOM- 右键菜单「在右侧新建 Session」：把刚创建的草稿插到指定 tab 右边。
    placeDraftAfter: placeDraftAfter,
    // [CUSTOM- 草稿首条消息建出真会话后，按草稿原来的位置给它占位（见函数注释）。
    adoptDraftPosition: adoptDraftPosition,
    // [CUSTOM- 2026-12-03 页签分组：右键菜单读/写分组状态（见 contextMenu.itemsFor）。
    groupInfoForSession: function (sessionId) {
      var groupId = groupOfTabId(sessionId);
      var groups = tabGroups.groups.map(function (group) {
        return { id: group.id, name: group.name, color: group.color };
      });
      return { groupId: groupId, groups: groups };
    },
    groupColorChoices: function () {
      return GROUP_COLORS.map(function (color) {
        return { id: color.id, label: color.label, css: color.css };
      });
    },
    groupName: function (groupId) {
      var group = groupById(groupId);
      return group ? group.name : '';
    },
    groupDetails: function (groupId) {
      var group = groupById(groupId);
      return group ? { id: group.id, name: group.name, color: group.color } : null;
    },
    assignSessionToGroup: assignSessionToGroup,
    removeSessionFromGroup: removeSessionFromGroup,
    createGroupForSession: createGroupForSession,
    renameGroup: renameGroup,
    setGroupColor: setGroupColor,
    deleteGroup: deleteGroup,
    toggleGroupCollapse: toggleGroupCollapse,
    // [CUSTOM- 2026-12-03 恢复提问期间隐藏分组图标；New session 时把分组一起丢弃。
    setGroupsSuspended: function (value) {
      var next = value === true;
      if (next === groupsSuspended) { return; }
      groupsSuspended = next;
      renderTabs();
    },
    discardGroups: function () {
      tabGroups = { groups: [], assignments: {}, collapsed: [], layout: [] };
      groupsSuspended = false;
      persistTabGroups();
      renderTabs();
    }
  };
})(window.__vac = window.__vac || {});
`;
