// 草稿页的目录选择抽屉：新增客户端模块。
// 形态照抄 sessionMenu.ts（021/033 那套 `.outline*` 样式与抽屉交互）——两者是同一类东西：
// 标题栏下沿的一个浮层。
//
// 它只负责「选」，不负责「存」：选中的目录交给 `NS.draft.setCwd()` / `NS.draft.start()`。
//
// **两条踩过的坑，改这个文件前必读**（ 的第一次实现就栽在这里）：
// 1. **数据更新不许门控于 `open`。** 初版在 `setChoices` 里先判 `if (!open) return;`，
// 而草稿页出现时抽屉本来就是关的（`focusDraft` 直接调 `refresh`，不经过 `show`）⇒
// **默认目录永远没被采用**，头部一直显示 "Default directory"。
// 2. **系统文件夹对话框是会抢焦点的异步交互。** 初版在 `setPicked` 里同样先判 `open`，
// 于是"对话框返回时抽屉恰好是关的"就把用户的选择**静默丢弃**了。
// 现在无论抽屉开没开都应用结果，只在需要重绘时才看 `open`。
// 两条是同一个反模式：**把数据更新挂在 UI 状态上，失败还不出声**。它们的症状都极其安静。
//
// 单一真相源：本模块**只存 `draftId`**，当前目录在渲染时从 `NS.draft.get(draftId)` 现读——
// 不缓存第二份 draft 对象（同族问题见 pitfalls #19）。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**，禁用反引号。
export const directoryMenuClient = `
(function (NS) {
  'use strict';

  var button = null;
  var drawer = null;
  var headEl = null;
  var listEl = null;
  var choices = null;
  /** Which draft this drawer is choosing for; null = an already-started session. */
  var draftId = null;
  var open = false;
  var pending = false;
  var searchEl = null;
  var searchClearEl = null;
  var query = '';

  /** IME 合成中（含死键 / AltGraph）的 Escape 属于输入法，不是抽屉快捷键。 */
  function composing(event) {
    return !!(event && (event.isComposing || event.keyCode === 229 || event.key === 'Dead'
      || (event.getModifierState && event.getModifierState('AltGraph'))));
  }

  function currentDraft() {
    if (!draftId || !NS.draft || !NS.draft.get) { return null; }
    return NS.draft.get(draftId);
  }

  function closeOtherDrawers() {
    if (NS.outline && NS.outline.close) { NS.outline.close(); }
    if (NS.sessionMenu && NS.sessionMenu.reset) { NS.sessionMenu.reset(); }
  }

  /**
   * Apply a directory. **Never gated on the drawer being open** — see the header
   * note; the choice comes back from a focus-stealing dialog.
   */
  function applyPath(path) {
    if (!path) { return; }   // the user cancelled the native picker
    if (!NS.draft) {
      // Should be unreachable (boot defines NS.draft before any click can land).
      // Audible on purpose: a silent return here is exactly how the original bug
      // hid — see pitfalls #23.
      console.warn('[vac] directory pick ignored: draft support is not loaded');
      return;
    }
    if (drawer && open) { close(); }
    if (draftId) { NS.draft.setCwd(draftId, path); }
    else { NS.draft.start(path); }
  }

  function choose(path) { applyPath(path); }

  /** 收藏状态（按目录同一性比较，与宿主的 directoryKey 同义）。 */
  function isFavorite(path) {
    return !!choices && listsPath(choices.favorites || [], path);
  }

  /**
   * [CUSTOM- 收藏 / 取消收藏（2026-12-07）。点完本地立刻切图标并重绘，再请宿主持久化；
   * 宿主回来一份新候选时以它为准确认。
   */
  function setFavorite(path, favorite) {
    if (choices) {
      var key = pathKey(path);
      var next = [];
      var list = choices.favorites || [];
      for (var i = 0; i < list.length; i++) {
        if (pathKey(list[i]) !== key) { next.push(list[i]); }
      }
      if (favorite) { next.push(path); }
      choices.favorites = next;
    }
    render();
    NS.bridge.post({ type: 'setDirectoryFavorite', path: path, favorite: !!favorite });
  }

  /** 行右侧的小按钮（收藏 / 删除），共用一套按钮与图标的规格。 */
  function actionButton(className, title, ariaLabel, iconName, iconClass) {
    var btn = NS.dom.el('button', className);
    btn.type = 'button';
    btn.title = title;
    if (ariaLabel) { btn.setAttribute('aria-label', ariaLabel); }
    var icon = NS.icons && NS.icons.icon ? NS.icons.icon(iconName, iconClass) : null;
    if (icon) { btn.appendChild(icon); } else { btn.textContent = '\\u00d7'; }
    return btn;
  }

  function makeRow(label, path, className, actions) {
    var item = NS.dom.el('button', 'outline-item' + (className ? ' ' + className : ''));
    item.type = 'button';
    if (path) { item.setAttribute('data-cwd-choice', path); item.setAttribute('title', path); }
    else { item.setAttribute('data-cwd-browse', '1'); }
    item.appendChild(NS.dom.el('span', 'outline-text', label));
    item.addEventListener('click', function (event) {
      event.preventDefault();
      if (path) { choose(path); return; }
      // Ask the HOST to open the native picker (the webview cannot).
      pending = true;
      render();
      NS.bridge.post({ type: 'pickDirectory' });
    });
    if (!actions || !path) { return item; }
    // [CUSTOM- 「Recently used」行右侧的删除（2026-10-28）。button 不能嵌 button，
    // 所以行的动作是**兄弟**：主按钮 + 收藏/删除按钮，外面套一层 flex 的 .outline-row。
    // 点完本地立刻拿掉这一行（不等往返），宿主那边记下"不想再看到"并重发候选。
    var row = NS.dom.el('div', 'outline-row');
    row.appendChild(item);
    if (actions.favorite) {
      var favorite = isFavorite(path);
      var toggle = actionButton(
        'outline-favorite' + (favorite ? ' on' : ''),
        favorite ? 'Remove from favorites' : 'Add to favorites',
        (favorite ? 'Remove ' : 'Add ') + path + (favorite ? ' from favorites' : ' to favorites'),
        favorite ? 'starFilled' : 'star',
        'outline-favorite-icon',
      );
      toggle.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        setFavorite(path, !favorite);
      });
      row.appendChild(toggle);
    }
    if (actions.remove) {
      var fromFavorites = actions.remove === 'favorite';
      var remove = actionButton(
        'outline-remove' + (fromFavorites ? ' outline-remove-favorite' : ''),
        fromFavorites ? 'Remove from favorites' : 'Remove from this list',
        'Remove ' + path + (fromFavorites ? ' from favorites' : ' from recently used'),
        fromFavorites ? 'starFilled' : 'trash',
        'outline-remove-icon',
      );
      remove.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        if (fromFavorites) { removeFavorite(path); } else { removeRecent(path); }
      });
      row.appendChild(remove);
    }
    return row;
  }

  /** 从「Recently used」里删掉一条：本地先移除，再让宿主持久化并回一份新候选。 */
  function removeRecent(path) {
    if (choices && choices.recent) {
      var key = pathKey(path);
      var next = [];
      for (var i = 0; i < choices.recent.length; i++) {
        if (pathKey(choices.recent[i]) !== key) { next.push(choices.recent[i]); }
      }
      choices.recent = next;
    }
    render();
    NS.bridge.post({ type: 'removeRecentDirectory', path: path });
  }

  /** 从「Favorites」里删掉一条（与 removeRecent 同形）。 */
  function removeFavorite(path) {
    if (choices && choices.favorites) {
      var key = pathKey(path);
      var next = [];
      for (var i = 0; i < choices.favorites.length; i++) {
        if (pathKey(choices.favorites[i]) !== key) { next.push(choices.favorites[i]); }
      }
      choices.favorites = next;
    }
    render();
    NS.bridge.post({ type: 'setDirectoryFavorite', path: path, favorite: false });
  }

  function group(label, paths, removeKind, withFavorite) {
    if (!paths || paths.length === 0) { return; }
    listEl.appendChild(NS.dom.el('div', 'outline-group', label));
    for (var i = 0; i < paths.length; i++) {
      listEl.appendChild(makeRow(paths[i], paths[i], '', {
        remove: removeKind || null,
        favorite: withFavorite === true,
      }));
    }
  }

  function filteredPaths(paths) {
    var out = [];
    if (!paths) { return out; }
    for (var i = 0; i < paths.length; i++) {
      if (NS.dom.textMatches(query, [paths[i]])) { out.push(paths[i]); }
    }
    return out;
  }

  function syncSearchClear() {
    if (searchClearEl) { searchClearEl.hidden = !query; }
  }

  function clearSearch() {
    query = '';
    if (searchEl) { searchEl.value = ''; }
    syncSearchClear();
    render();
  }

  /** The search text as a path: trimmed, with Explorer-style wrapping quotes removed. */
  function directPath() {
    var path = String(query || '').replace(/^\\s+|\\s+$/g, '');
    if (path.length >= 2) {
      var first = path.charAt(0);
      var last = path.charAt(path.length - 1);
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        path = path.slice(1, -1);
      }
    }
    return path;
  }

  /**
   * Only offer "use this directory" for something that can plausibly be a
   * filesystem path — a bare word is a search term, not a directory. A path the
   * agent rejects still fails loudly on the draft card (draftFailed), so this is
   * a convenience filter, not validation.
   */
  function looksLikeDirectoryPath(path) {
    if (!path) { return false; }
    var first = path.charAt(0);
    if (first === '/' || first === '~') { return true; }
    if (path.length > 2 && path.charAt(1) === ':' && (path.charAt(2) === '/' || path.charAt(2) === '\\\\')) {
      return true;
    }
    return path.indexOf('/') >= 0 || path.indexOf('\\\\') >= 0;
  }

  /**
   * Identity for "is this exact directory already listed". Mirrors the host's
   * 'directoryKey' closely enough for a UI convenience: separators unified, trailing
   * separators dropped (a lone root survives), case folded. The host remains the
   * authority for the real filter keys.
   */
  function pathKey(path) {
    var s = String(path || '').replace(/^\\s+|\\s+$/g, '');
    var unified = s.split('\\\\').join('/');
    while (unified.length > 1 && unified.charAt(unified.length - 1) === '/') {
      unified = unified.slice(0, -1);
    }
    return unified.toLowerCase();
  }

  function listsPath(paths, path) {
    var key = pathKey(path);
    for (var i = 0; i < paths.length; i++) {
      if (pathKey(paths[i]) === key) { return true; }
    }
    return false;
  }

  /** The "adopt the typed path" row shared by the no-result and result states. */
  function useQueryRow(path) {
    var use = NS.dom.el('button', 'outline-item', 'Use this directory');
    use.type = 'button';
    use.setAttribute('data-cwd-use-query', '');
    use.setAttribute('title', path);
    use.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      applyPath(path);
    });
    return use;
  }

  function render() {
    if (!drawer) { return; }
    NS.dom.clear(headEl);
    NS.dom.clear(listEl);
    headEl.appendChild(NS.dom.el('span', 'outline-count', pending ? 'Loading\\u2026' : 'Working directory'));
    if (pending) { return; }

    var folders = filteredPaths((choices && choices.workspaceFolders) || []);
    var favorites = filteredPaths((choices && choices.favorites) || []);
    var recent = filteredPaths((choices && choices.recent) || []);
    var draft = currentDraft();
    var direct = directPath();
    var directUsable = !!query && looksLikeDirectoryPath(direct);
    var candidates = folders.concat(favorites, recent);

    if (query && candidates.length === 0) {
      var shown = query.length > 80 ? query.slice(0, 80) + '\\u2026' : query;
      listEl.appendChild(NS.dom.el('div', 'outline-group', 'No directories match "' + shown + '"'));
      // [CUSTOM- 搜索没命中时，用户手里往往已经有一个候选目录（从资源管理器复制来的）。
      // 除了清空搜索，再给一条"就用这个目录"：直接把它作为本会话（或新草稿）的工作目录。
      if (directUsable) { listEl.appendChild(useQueryRow(direct)); }
      var clear = NS.dom.el('button', 'outline-item', 'Clear search');
      clear.type = 'button';
      clear.setAttribute('data-clear-cwd-search', '');
      clear.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        clearSearch();
        if (searchEl && searchEl.focus) { searchEl.focus(); }
      });
      listEl.appendChild(clear);
    } else if (directUsable && !listsPath(candidates, direct)) {
      // [CUSTOM- 有结果、但搜到的不是用户输入的那个目录（例如输入 /old、结果只有
      // /old/project）：同样把输入当作候选目录给出来，而不是逼用户先清空搜索。
      listEl.appendChild(useQueryRow(direct));
    }

    if (draftId) {
      listEl.appendChild(NS.dom.el('div', 'outline-group',
        'This session will be created in: ' + ((draft && draft.cwd) || 'the default directory')));
      group('Workspace folders', folders);
      group('Favorites', favorites, 'favorite');
      group('Recently used', recent, 'recent', true);
      listEl.appendChild(makeRow('Browse\\u2026', null, 'outline-browse'));
      return;
    }

    // A session that has already started cannot have its directory changed: the
    // protocol fixes it at creation, so the candidates below open a NEW draft instead.
    group('Workspace folders', folders);
    group('Favorites', favorites, 'favorite');
    group('Recently used', recent, 'recent', true);
    listEl.appendChild(makeRow('Another directory\\u2026', null, 'outline-browse'));
  }

  /** Point the drawer at a draft (or at nothing = "an existing session"). */
  function refresh(forDraft) {
    draftId = forDraft ? forDraft.draftId : null;
    var hadChoices = !!choices;
    if (!hadChoices) { pending = true; }
    render();
    // [CUSTOM- **每开一次都回头问一次**（先渲染手上这份，回复到了再重渲染）。
    //
    // 这份候选会变：Browse 选过的目录、刚用过的目录都要等宿主把它们算进最近列表 —— 而 'choices'
    // 以前是"一次拉取、终身缓存"（'reset()' 都不清），于是**当天新用过的目录永远进不了
    // 「Recently used」**。用户报的正是它：「刚通过 Browse 选择的目录（还发起了对话），最近使用里
    // 没有这个记录」。
    //
    // 只在**第一次**（还没数据）与**打开时**问：boot 在切草稿/切会话时也会调这里（那时抽屉是关的），
    // 那条路径上一次都不能多问 —— 宿主的回复里可能带一次 'session/list'（真 RPC）。
    if (!hadChoices || open) { NS.bridge.post({ type: 'listDirectoryChoices' }); }
  }

  /**
   * [CUSTOM- 2026-11-23] 抽屉与地址栏色块的**左右边缘对齐**。
   *
   * 地址栏现在是一块有底色的圆角色块（见 styles.ts 的 .session-title），抽屉是它的
   * 下拉——宽度对不上会读成两个不相干的浮层。'.outline' 默认用 left/right 拉伸，
   * 这里按按钮相对 offsetParent（.session-header，position: relative）的几何写
   * left + width，right 置 auto。只在真有布局时写（stub DOM / 隐藏的面返回 0）。
   */
  function alignDrawer() {
    if (!drawer || !button || !button.getBoundingClientRect) { return; }
    var rect = button.getBoundingClientRect();
    if (!rect || !(rect.width > 0)) { return; }
    var left = button.offsetLeft;
    var parent = drawer.offsetParent;
    if (parent && parent.getBoundingClientRect) {
      var parentRect = parent.getBoundingClientRect();
      left = rect.left - parentRect.left - (parent.clientLeft || 0);
    }
    drawer.style.left = Math.round(left) + 'px';
    drawer.style.right = 'auto';
    drawer.style.width = Math.round(rect.width) + 'px';
  }

  function show() {
    open = true;
    drawer.hidden = false;
    alignDrawer();
    if (NS.dom.fitDrawer) { NS.dom.fitDrawer(drawer); }
    button.classList.add('on');
    query = '';
    if (searchEl) { searchEl.value = ''; }
    syncSearchClear();
    // [CUSTOM- 2026-11-16] 打开抽屉即聚焦搜索框：用户来这里的下一步通常是输入目录名，
    // 少一次点击/一次 Tab。放在 refresh 之前——焦点不依赖候选数据（它可能还在路上）。
    if (searchEl && searchEl.focus) { searchEl.focus(); }
    closeOtherDrawers();
    refresh(currentDraft());
  }

  function close() {
    if (!open) { return; }
    open = false;
    pending = false;
    drawer.hidden = true;
    button.classList.remove('on');
  }

  function toggle() {
    // 与点地址栏同一个开关；空态下那一格是 disabled（见 tabs.renderHeader），
    // 键也不能绕过它去开一个"没有会话"的抽屉。
    if (!button || button.hidden || button.disabled) { return false; }
    if (open) { close(); } else { show(); }
    return true;
  }

  /**
   * Reply to listDirectoryChoices.
   *
   * **The draft adopts the default here, regardless of whether the drawer is
   * open** — that is what gives the header a real path from the start (and the
   * send path uses the same default). Gating this on 'open' was the first bug
   * this module had: the header sat on "Default directory" forever.
   */
  function setChoices(message) {
    choices = message || null;
    pending = false;
    var draft = currentDraft();
    if (draft && !draft.cwd && choices && choices.defaultCwd && NS.draft) {
      NS.draft.setCwd(draftId, choices.defaultCwd);
    }
    // [CUSTOM- 2026-11-13] Multi-root workspaces: when vac.autoAddWorkspaceFolders
    // is on, seed the OTHER workspace folders as this draft's additional roots.
    // Once per draft only — the user can remove them, and we must not put them
    // back on the next choices refresh. Existing user additions win.
    if (draft && choices && choices.autoAddWorkspaceFolders === true && draft.autoDirsSeeded !== true) {
      draft.autoDirsSeeded = true;
      var existing = draft.additionalDirectories || [];
      if (existing.length === 0 && NS.draft && NS.draft.setAdditionalDirectories) {
        var folders = choices.workspaceFolders || [];
        var others = [];
        for (var i = 0; i < folders.length; i++) {
          if (folders[i] !== draft.cwd) { others.push(folders[i]); }
        }
        if (others.length > 0) { NS.draft.setAdditionalDirectories(draftId, others); }
      }
    }
    if (open) { render(); }
  }

  /**
   * Reply to pickDirectory; null means the user cancelled.
   * **Applied whether or not the drawer is still open** — the native dialog
   * steals focus, so its result must not depend on our UI state.
   */
  function setPicked(path) {
    pending = false;
    if (!path) { if (open) { render(); } return; }
    applyPath(path);
  }

  function init() {
    button = NS.dom.qs('cwdBtn');
    drawer = NS.dom.qs('cwdMenu');
    if (drawer) {
      headEl = drawer.querySelector('.outline-head');
      listEl = drawer.querySelector('.outline-list');
    }
    searchEl = NS.dom.qs('cwdSearch');
    searchClearEl = NS.dom.qs('cwdSearchClear');
    if (searchEl) {
      searchEl.addEventListener('input', function () {
        query = String(searchEl.value || '');
        syncSearchClear();
        render();
      });
    }
    if (searchClearEl) {
      searchClearEl.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        clearSearch();
        if (searchEl && searchEl.focus) { searchEl.focus(); }
      });
    }
    if (button) {
      button.addEventListener('click', function (event) { event.preventDefault(); toggle(); });
    }
    if (window.addEventListener) {
      window.addEventListener('resize', function () {
        // 面板变宽/变窄时地址栏色块也跟着变：抽屉的 left/width 必须重算。
        if (open) { alignDrawer(); }
        if (open && NS.dom.fitDrawer) { NS.dom.fitDrawer(drawer); }
      });
    }
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && open && !composing(event)) {
        event.preventDefault();
        event.stopPropagation();
        if (query) { clearSearch(); return; }
        close();
      }
    }, true);
    document.addEventListener('click', function (event) {
      if (!open) { return; }
      if (drawer.contains(event.target) || button.contains(event.target)) { return; }
      close();
    });
    close();
  }

  /** Focus changed: the drawer belongs to the previous session/draft. */
  function reset() { close(); draftId = null; }

  NS.directoryMenu = {
    init: init,
    reset: reset,
    refresh: refresh,
    setChoices: setChoices,
    setPicked: setPicked,
    // [CUSTOM- F4：与点地址栏同一个开关（再按一次收起）。
    toggle: toggle,
    close: close
  };
})(window.__vac = window.__vac || {});
`;
