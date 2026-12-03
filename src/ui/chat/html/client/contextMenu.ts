// [CUSTOM- 自定义右键菜单：新增客户端模块。
//
// **为什么要有它**：webview 里默认弹的是 **Chromium 的原生菜单**（Cut / Copy / Paste）。
// 它在这个面板上有两个问题：
// 1. **Cut / Paste 无意义**——面板内容除了输入框都是只读的；
// 2. **Copy 会"点了没反应"**——它复制的是**选区**，而右键时通常并没有选中文本；
// 于是用户得到一个看起来可用、实际什么都不做的菜单项。
//
// 自己的菜单按上下文给项，且**没有 Cut/Paste**：
// · Copy selection —— 复制当前选区（没选区时**禁用**，而不是装作能用）；
// · Copy message  —— 复制整条记录（用户/助手/推理/通知的正文）；
// · Copy code     —— 复制代码块内容；
// · Select all    —— 选中整个对话区，方便手动复制。
//
// 复制一律走**扩展侧的 `copy` 通道**（与代码块的 Copy 按钮同一条路）：webview 里的
// `navigator.clipboard` 依赖文档焦点，不可靠。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**，禁用反引号。
export const contextMenuClient = `
(function (NS) {
  'use strict';

  var menu = null;
  var itemsEl = null;
  // [CUSTOM- 2026-12-03 二级菜单（「分组」「颜色」这类）：一个与根菜单并列的浮层。
  var subEl = null;

  /** IME 合成中（含死键 / AltGraph）的 Escape 属于输入法，不是菜单快捷键。 */
  function composing(event) {
    return !!(event && (event.isComposing || event.keyCode === 229 || event.key === 'Dead'
      || (event.getModifierState && event.getModifierState('AltGraph'))));
  }

  function selectionText() {
    var selection = window.getSelection ? window.getSelection() : null;
    return selection ? String(selection.toString() || '') : '';
  }

  function copy(text) {
    if (!text) { return; }
    // [CUSTOM- 唯一的复制出口在 boot（宿主通道 + 本地 best-effort，并带诊断日志）；
    // 菜单这边只负责说明"复制什么"。
    if (NS.bridge.copy) { NS.bridge.copy(text); return; }
    NS.bridge.post({ type: 'copy', text: text });
  }

  function selectAll() {
    var messages = NS.dom.qs('messages');
    var selection = window.getSelection ? window.getSelection() : null;
    if (!messages || !selection || !selection.selectAllChildren) { return; }
    selection.removeAllRanges();
    selection.selectAllChildren(messages);
  }

  /** The entry a node belongs to (records carry data-entry-id, see transcriptView.place). */
  function entryIdOf(node) {
    if (!node || !node.closest) { return ''; }
    var holder = node.closest('[data-entry-id]');
    if (holder) { return holder.getAttribute('data-entry-id') || ''; }
    // [CUSTOM- 置顶悬浮卡是**另一棵树**：卡外壳（.sticky-card / .sticky-body）与
    // 它里面的克隆体都在 .sticky-user 下，而用户右键点中的常常是卡片那一圈留白/边框 ——
    // 那里没有 data-entry-id，菜单于是只剩一条**灰掉的** "Copy"（它复制的是**选区**，右键时
    // 通常没有选区）+ "Select all"，没有任何办法复制这条消息（用户报的就是这个）。
    // 卡片自己带着这条记录的 id（stickyUser 写的 data-sticky-id），在这一层认下来即可。
    var card = node.closest('.sticky-card');
    return card && card.getAttribute ? (card.getAttribute('data-sticky-id') || '') : '';
  }

  function entryTextOf(node) {
    var id = entryIdOf(node);
    if (!id || !NS.transcriptView.entry) { return ''; }
    var entry = NS.transcriptView.entry(id);
    return entry && typeof entry.text === 'string' ? entry.text : '';
  }

  /** [CUSTOM- 当前 agent 是否支持从某条消息处 fork（宿主随 meta 下发的 messageFork）。 */
  function messageForkAvailable() {
    return !!(NS.composer && NS.composer.canForkAtMessage && NS.composer.canForkAtMessage());
  }

  /** [CUSTOM- 保留菜单项但如实说明：消息级 fork 是 Claude 适配器的扩展，其它 agent 不认。 */
  function explainNoMessageFork(event) {
    if (NS.popover && NS.popover.alert) {
      NS.popover.alert({
        title: 'Not supported by this agent',
        message: 'Forking or rewinding at a message needs an agent extension this agent '
          + 'does not provide. Use the Duplicate session action on the session tab to copy '
          + 'the whole conversation instead.',
        event: event
      });
    }
  }

  function codeTextOf(node) {
    var wrap = node && node.closest ? node.closest('.code-wrap') : null;
    var code = wrap ? wrap.querySelector('code') : null;
    return code ? String(code.textContent || '') : '';
  }

  /**
   * [CUSTOM- 2026-12-03] 页签右键的「Group」一级菜单：新建 / 移动到已有分组 / 移出
   * 都收在二级菜单里（菜单项太多时更容易定位）。归属与分组配置由 tabs.ts 持有。
   */
  function groupItemsFor(sessionId, anchor) {
    if (!sessionId || !NS.tabs || !NS.tabs.groupInfoForSession) { return []; }
    var info = NS.tabs.groupInfoForSession(sessionId);
    var children = [{
      label: 'New Group\\u2026',
      run: function (event) {
        if (!NS.popover || !NS.popover.prompt) { return; }
        NS.popover.prompt({
          title: 'New Group',
          message: 'Name for this tab group (the badge shows its first two characters)',
          value: '',
          confirmLabel: 'Create',
          anchor: anchor,
          event: event,
          onSubmit: function (value) {
            var name = String(value === undefined || value === null ? '' : value).trim();
            if (name) { NS.tabs.createGroupForSession(sessionId, name); }
          }
        });
      }
    }];
    if (info.groups.length > 0) { children.push({ separator: true }); }
    for (var i = 0; i < info.groups.length; i++) {
      (function (group) {
        var current = info.groupId === group.id;
        children.push({
          label: current ? 'In Group: ' + group.name : 'Move to ' + group.name,
          disabled: current,
          disabledTitle: 'Already in this group',
          run: function () { NS.tabs.assignSessionToGroup(sessionId, group.id); }
        });
      })(info.groups[i]);
    }
    if (info.groupId) {
      children.push({ separator: true });
      children.push({
        label: 'Remove from Group',
        run: function () { NS.tabs.removeSessionFromGroup(sessionId); }
      });
    }
    return [{ label: 'Group', children: children }];
  }

  /** Right-click a group pill: rename, color (submenu with swatches) and delete. */
  function groupPillItems(groupId, anchor) {
    var details = NS.tabs && NS.tabs.groupDetails ? NS.tabs.groupDetails(groupId) : null;
    if (!details) { return []; }
    var items = [{
      label: 'Rename Group\\u2026',
      run: function (event) {
        if (!NS.popover || !NS.popover.prompt) { return; }
        NS.popover.prompt({
          title: 'Rename Group',
          message: 'Group name (the badge shows its first two characters)',
          value: details.name,
          confirmLabel: 'Rename',
          anchor: anchor,
          event: event,
          onSubmit: function (value) {
            var name = String(value === undefined || value === null ? '' : value).trim();
            if (name && name !== details.name) { NS.tabs.renameGroup(groupId, name); }
          }
        });
      }
    }];
    var colors = NS.tabs.groupColorChoices ? NS.tabs.groupColorChoices() : [];
    var colorChildren = [];
    for (var i = 0; i < colors.length; i++) {
      (function (color) {
        colorChildren.push({
          label: color.label,
          swatch: color.css,
          disabled: color.id === details.color,
          disabledTitle: 'Current color',
          run: function () { NS.tabs.setGroupColor(groupId, color.id); }
        });
      })(colors[i]);
    }
    if (colorChildren.length > 0) {
      items.push({ label: 'Color', children: colorChildren });
    }
    items.push({ separator: true });
    items.push({
      label: 'Delete Group',
      run: function (event) {
        var remove = function (closeSessions) { NS.tabs.deleteGroup(groupId, closeSessions === true); };
        if (NS.popover && NS.popover.confirm && NS.popover.confirm({
          title: 'Delete Group',
          message: 'Delete group "' + details.name + '"? Its sessions move back to ungrouped.',
          confirmLabel: 'Delete',
          cancelLabel: 'Cancel',
          danger: true,
          checkboxLabel: 'Also close the sessions in this group',
          checkboxChecked: false,
          anchor: anchor,
          event: event,
          onConfirm: remove
        })) { return; }
        remove(false);
      }
    });
    return items;
  }

  /**
   * Context-appropriate items. Only what actually applies is listed, so no item is
   * ever a no-op (that was the whole complaint about the native menu).
   */
  function itemsFor(target) {
    var sideSurface = !!(document.body && document.body.classList
      && document.body.classList.contains('surface-side'));
    // [CUSTOM- 2026-11-16] 图片放大层：右键给「Copy image / Close」。
    // 原生的「复制图片」被这套自定义菜单接管后不可达，用户点开大图后没有办法把图片
    // 放进剪贴板。复制实现在 lightbox.copy（canvas → PNG → Clipboard API + 兜底）。
    var lightbox = target && target.closest ? target.closest('.image-lightbox') : null;
    if (lightbox) {
      return [
        {
          label: 'Copy image',
          run: function () {
            if (NS.lightbox && NS.lightbox.copy) { NS.lightbox.copy(); }
          }
        },
        {
          label: 'Close',
          run: function () {
            if (NS.lightbox && NS.lightbox.close) { NS.lightbox.close(); }
          }
        }
      ];
    }
    // 三个上下文专属格。它们**必须**排在通用清单之前：
    // 这几处右键时通常没有选区，通用的 'Copy selection' 只会灰着（"有个 Copy 但点不动"——用户报的
    // 就是它），而用户要的拷贝内容与"选区"根本不是一回事：
    // 1) 大纲行（含下拉抽屉）：Copy = 这条消息的**正文**（整条记录，不是截断的标题）；
    // 2) 地址栏（#cwdBtn）：Copy = 它正显示的目录路径；
    // 3) 会话 tab：Close（关掉这个 tab，会话留在列表里）/ Rename（给这条会话改名）。
    // 选择器都带各自的 data-*，"是不是这一类"不靠猜（表格里都是真 button，不冲突）。
    var outlineRow = target && target.closest ? target.closest('.outline-item[data-jump-id]') : null;
    if (outlineRow) {
      var jumpId = outlineRow.getAttribute('data-jump-id');
      var entry = jumpId && NS.transcriptView && NS.transcriptView.entry
        ? NS.transcriptView.entry(jumpId) : null;
      var text = entry && typeof entry.text === 'string' ? entry.text : '';
      if (!text) {
        // 记录已经不在（会话被换掉之类）：退回行上可见的文本，绝不复制空串。
        var labelEl = outlineRow.querySelector ? outlineRow.querySelector('.outline-text') : null;
        text = labelEl ? String(labelEl.textContent || '') : '';
      }
      return [{ label: 'Copy', run: function () { copy(text); } }];
    }
    var addr = target && target.closest ? target.closest('.session-title') : null;
    if (addr) {
      // .session-title 就是 body.ts 的 #cwdBtn（地址栏按钮）——用类选择器是为了桩 DOM 也
      // 认（它只支持标签 / .class / [attr]，见 chat-client.test.ts 的 matchesOne）。
      // currentCwd() 是"地址栏此刻显示的是什么"的同源读口（155）；草稿页它的文案可能不是
      // 路径（如 "Default directory"），拿不到 cwd 时退回可见文本 —— 复制它自己显示的东西，
      // 与菜单项的语义一致。
      var path = NS.tabs && NS.tabs.currentCwd ? NS.tabs.currentCwd() : '';
      if (!path) { path = String(addr.textContent || ''); }
      return [{ label: 'Copy', run: function () { copy(path); } }];
    }
    // [CUSTOM- 2026-12-03] 分组图标（群组模式）：改名 / 颜色 / 删除。
    var groupPill = target && target.closest ? target.closest('[data-group-pill]') : null;
    if (groupPill) {
      var pillGroupId = groupPill.getAttribute('data-group-id') || '';
      return groupPillItems(pillGroupId, groupPill);
    }
    var tab = target && target.closest ? target.closest('.tab') : null;
    if (tab) {
      var tabItems = [];
      // Rename / 复制类动作只对**真会话** tab 有意义（草稿/待恢复的还没有会话，× 已是它们的语义）。
      // [CUSTOM- 2026-10-29] 用户要求的顺序：Rename 置顶、Close 置底；Mark as unread 紧跟
      // Rename；Copy working directory 在 Copy Session ID 上方。
      if (tab.getAttribute('data-session-id')) {
        if (!sideSurface) {
          tabItems.push({
            label: 'Rename',
            run: function (event) {
              if (NS.tabs && NS.tabs.startRename && NS.tabs.startRename(tab, event)) { return; }
              var tabLabelEl = tab.querySelector ? tab.querySelector('.tab-label') : null;
              NS.bridge.post({
                type: 'renameSession',
                sessionId: tab.getAttribute('data-session-id'),
                currentTitle: tabLabelEl ? String(tabLabelEl.textContent || '') : ''
              });
            }
          });
          // [CUSTOM- 2026-10-29] 手动标记未读：与后台输出点亮的是同一个 attention 圆点
          // （浅绿）；聚焦到该会话时由宿主清掉。已经是未读时置灰。
          var dot = tab.querySelector ? tab.querySelector('.tab-dot') : null;
          var alreadyUnread = tab.getAttribute('data-unread') !== null
            || !!(dot && String(dot.className || '').split(/\\s+/).indexOf('attention') >= 0);
          tabItems.push({
            label: 'Mark as unread',
            disabled: alreadyUnread,
            disabledTitle: 'Already marked as unread',
            run: function () {
              NS.bridge.postForSession({ type: 'markUnread', sessionId: tab.getAttribute('data-session-id') });
            }
          });
          // [CUSTOM- 2026-12-03 分隔线：菜单变长后分组定位。
          tabItems.push({ separator: true });
          // [CUSTOM- 2026-11-12 用户要求：在**当前 tab 右侧**开一个 New Session，
          // 使用默认目录。草稿是客户端本地的页签，不经过宿主建会话。
          tabItems.push({
            label: 'New Session to the Right',
            run: function () {
              if (!NS.draft || !NS.draft.start) { return; }
              var draft = NS.draft.start();
              var anchor = tab.getAttribute('data-session-id');
              if (draft && anchor && NS.tabs && NS.tabs.placeDraftAfter) {
                NS.tabs.placeDraftAfter(draft.draftId, anchor);
              }
            }
          });
          // [CUSTOM- 会话 tab 右键：在这个会话的目录里开一个 New Session。
          // 2026-11-12 起它**不再直接建会话**：只创建一个预填该目录的草稿（New Session 的
          // 初始状态），用户发出首条消息时才真正创建 —— 与 "+" 创建的路径完全一致。
          // [CUSTOM- 2026-12-02] 同时继承源会话的 agent 类型（草稿页地址栏仍可再改）。
          tabItems.push({
            label: 'New Session in This Folder',
            run: function () {
              if (!NS.draft || !NS.draft.start) { return; }
              var cwd = tab.getAttribute('data-cwd') || undefined;
              var agentName = tab.getAttribute('data-agent') || undefined;
              var draft = NS.draft.start(cwd, agentName);
              var anchor = tab.getAttribute('data-session-id');
              if (draft && anchor && NS.tabs && NS.tabs.placeDraftAfter) {
                NS.tabs.placeDraftAfter(draft.draftId, anchor);
              }
            }
          });
          // [CUSTOM- 复制会话 = 在末尾 fork（不带 messageId），新会话继承源会话的上下文与消息记录。
          tabItems.push({ separator: true });
          tabItems.push({
            label: 'Duplicate',
            run: function () {
              NS.bridge.postForSession({ type: 'duplicateSession', sessionId: tab.getAttribute('data-session-id') });
            }
          });
          // [CUSTOM- 2026-12-03 分组（群组模式）：一级菜单「Group」，新建/移动在二级。
          tabItems.push({ separator: true });
          var sessionForGroups = tab.getAttribute('data-session-id');
          var groupItems = groupItemsFor(sessionForGroups, tab);
          for (var g = 0; g < groupItems.length; g++) { tabItems.push(groupItems[g]); }
          tabItems.push({ separator: true });
        }
        // [CUSTOM- 2026-10-29] Copy working directory：没有 cwd 的会话置灰。
        var tabCwd = tab.getAttribute('data-cwd') || '';
        // [CUSTOM- 2026-11-16] Open working directory：交给宿主的 revealFileInOS，
        // 在系统文件管理器里打开这个会话的目录。与 Copy working directory 同一份 cwd。
        tabItems.push({
          label: 'Open working directory',
          disabled: !tabCwd,
          disabledTitle: 'This session has no working directory',
          run: function () { NS.bridge.post({ type: 'openDirectory', path: tabCwd }); }
        });
        tabItems.push({
          label: 'Copy working directory',
          disabled: !tabCwd,
          disabledTitle: 'This session has no working directory',
          run: function () { copy(tabCwd); }
        });
        // [CUSTOM- 会话 tab 上的 id 只在这里露出：草稿/待恢复的没有会话 id，自然不出现。
        tabItems.push({
          label: 'Copy Session ID',
          run: function () { copy(tab.getAttribute('data-session-id')); }
        });
      } else if (tab.getAttribute('data-restore-id') && !sideSurface) {
        // [CUSTOM- 2026-12-03] 待恢复的 tab 已有稳定 sessionId（只是还没 load），
        // 也能预先分组；其余真会话专有动作不出现。
        var restoreGroupItems = groupItemsFor(tab.getAttribute('data-restore-id'), tab);
        for (var rg = 0; rg < restoreGroupItems.length; rg++) { tabItems.push(restoreGroupItems[rg]); }
      }
      // Close 永远在最后（草稿/待恢复 tab 只有它）。
      if (tabItems.length > 0) { tabItems.push({ separator: true }); }
      tabItems.push({
        label: 'Close',
        run: function (event) {
          if (NS.tabs && NS.tabs.closeTabNode) { NS.tabs.closeTabNode(tab, event); }
        }
      });
      return tabItems;
    }
    // [CUSTOM- 历史列表的行（sessionMenu 的行也带 data-open-session）：悬停图标
    // 够不着的键盘用户（Shift+F10）走这里一样能归档/改名 —— 同一对动作、同一个出口。
    var historyRow = target && target.closest ? target.closest('.outline-item[data-open-session]') : null;
    if (historyRow) {
      var historyId = historyRow.getAttribute('data-open-session');
      var historyTitle = historyRow.getAttribute('data-open-title') || '';
      return [
        { label: 'Archive', run: function () { NS.bridge.post({ type: 'archiveSession', sessionId: historyId }); } },
        {
          label: 'Delete',
          // 与行上那颗悬停按钮同一个出口（真删除；确认在面板内，见 client/popover.ts）。
          run: function (event) {
            var remove = function () {
              NS.bridge.post({
                type: 'deleteSession', sessionId: historyId,
                agentName: historyRow.getAttribute('data-open-agent') || ''
              });
            };
            if (NS.popover && NS.popover.confirm && NS.popover.confirm({
              message: 'Delete session "' + (historyTitle || historyId) + '"? This cannot be undone.',
              confirmLabel: 'Delete',
              danger: true,
              anchor: historyRow,
              event: event,
              onConfirm: remove
            })) { return; }
            remove();
          }
        },
        {
          label: 'Rename',
          run: function (event) {
            if (NS.sessionMenu && NS.sessionMenu.startRename
              && NS.sessionMenu.startRename(historyRow, event)) { return; }
            NS.bridge.post({ type: 'renameSession', sessionId: historyId, currentTitle: historyTitle });
          }
        }
      ];
    }

    var items = [];
    var selected = selectionText();
    var sourceSessionId = NS.bridge.currentSessionId ? NS.bridge.currentSessionId() : '';
    var inMessages = !!(target && target.closest && target.closest('.messages'));
    // [CUSTOM- 2026-12-03 记录区里的 Markdown 链接（SafeMarkdown 写的是 data-href，
    // 不写真实 href）：右键给出可复制的链接地址。它不是选区，不能被 Copy selection 代替。
    var linkEl = target && target.closest ? target.closest('[data-href]') : null;
    var linkHref = linkEl ? String(linkEl.getAttribute('data-href') || '') : '';
    if (linkHref) {
      items.push({
        label: 'Copy link address',
        run: function () { copy(linkHref); }
      });
      items.push({ separator: true });
    }
    // [CUSTOM- 2026-12-03 文件路径链接（正文里的本地链接、引用 chip、工具卡 locations）
    // 走的是 data-path → openFile 通道，没有 data-href；右键同样要能复制地址。
    // 行号是这条通道的一部分（点它是"打开到这个位置"），复制时一并带上。
    var pathEl = target && target.closest ? target.closest('[data-path]') : null;
    var pathValue = pathEl ? String(pathEl.getAttribute('data-path') || '') : '';
    if (pathValue) {
      var pathLine = pathEl.getAttribute('data-line');
      var pathEndLine = pathEl.getAttribute('data-end-line');
      var pathText = pathValue;
      if (pathLine) {
        pathText += ':' + pathLine;
        if (pathEndLine && pathEndLine !== pathLine) { pathText += '-' + pathEndLine; }
      }
      items.push({
        label: 'Copy path',
        run: function () { copy(pathText); }
      });
      items.push({ separator: true });
    }
    // [CUSTOM- 通用项叫 'Copy selection'，不叫 'Copy'：用户看到一条**永远灰着**的
    // Copy 会问"这是干什么的"（实际上它就是复制当前选区，右键时通常没有选区）。
    // 标签本身说明语义，灰态才不显得像坏了。上下文专属的 Copy（大纲行 / 地址栏）
    // 语义不同 —— 它们复制的是条目内容与路径，不是选区。
    items.push({
      label: 'Copy selection', disabled: selected.length === 0,
      run: function () { copy(selected); }
    });
    if (!sideSurface && inMessages && selected.trim() && sourceSessionId) {
      items.push({
        label: 'Side Chat with Selection',
        run: function () {
          NS.bridge.post({ type: 'openSide', sessionId: sourceSessionId, selectedText: selected });
        }
      });
    }

    var message = entryTextOf(target);
    if (message) {
      items.push({ label: 'Copy message', run: function () { copy(message); } });
    }

    // [CUSTOM- 从这条记录 fork 出一个新会话。只有**助手**记录可 fork —— 适配器按助手消息
    // 定位分叉点（_meta.jetbrains.air.fork.messageId），用户/通知记录没有可对应的位置。
    // 只发 entryId：ACP 的 messageId 由宿主从记录里取（记录序列化因此不必带它）。
    var forkId = entryIdOf(target);
    var forkEntry = forkId && NS.transcriptView && NS.transcriptView.entry
      ? NS.transcriptView.entry(forkId) : null;

    // [CUSTOM- 详情栏（右栏 Details）：只有**记录里的工具卡**能打开，
    // 且必须已经有视图模型（空壳卡没有内容可看）。入口与卡头上的 ⤢ 是同一个控制器。
    if (forkEntry && forkEntry.kind === 'tool' && forkEntry.toolView
      && NS.detailPane) {
      items.push({
        label: 'Open in details',
        run: function () { NS.detailPane.open(forkId); }
      });
    }

    if (!sideSurface && forkEntry && forkEntry.kind === 'assistant') {
      items.push({
        label: 'Fork from here',
        // postForSession：这条是**会话作用域**消息，宿主会按 sessionId 校验后处理；
        // 裸 post 不带 sessionId，会被守卫静默丢掉（点了没反应）。
        run: function (event) {
          if (!messageForkAvailable()) { explainNoMessageFork(event); return; }
          NS.bridge.postForSession({ type: 'forkFromMessage', entryId: forkId });
        }
      });
    }

    // [CUSTOM- Rewind：把会话截断到这条**用户**消息之前，并把正文放回输入框。
    // 宿主用 fork 实现（在它上一条助手回复处截断），因此这里只发 entryId。
    // 文件改动不会回退 —— 适配器没有通过 ACP 暴露 rewindFiles，确认框里如实说明。
    if (!sideSurface && forkEntry && forkEntry.kind === 'user') {
      items.push({
        label: 'Rewind to here',
        run: function (event) {
          if (!messageForkAvailable()) { explainNoMessageFork(event); return; }
          var rewind = function () {
            NS.bridge.postForSession({ type: 'rewindTo', entryId: forkId });
          };
          if (NS.popover && NS.popover.confirm && NS.popover.confirm({
            title: 'Rewind to here',
            message: 'This removes this message and everything after it from the conversation, '
              + 'and puts the message back in the input box. File changes are not reverted.',
            confirmLabel: 'Rewind',
            cancelLabel: 'Cancel',
            danger: true,
            event: event,
            onConfirm: rewind
          })) { return; }
          rewind();
        }
      });
    }

    var code = codeTextOf(target);
    if (code) {
      items.push({ label: 'Copy code', run: function () { copy(code); } });
    }

    items.push({ label: 'Select all', run: selectAll });
    return items;
  }

  function closeSub() {
    if (subEl) { subEl.hidden = true; NS.dom.clear(subEl); }
  }

  function openSub(anchor, items, focusFirst) {
    if (!subEl || !anchor) { return; }
    NS.dom.clear(subEl);
    for (var i = 0; i < items.length; i++) { subEl.appendChild(makeMenuItem(items[i], true)); }
    subEl.hidden = false;
    var rect = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : null;
    if (!rect) { return; }
    var box = subEl.getBoundingClientRect ? subEl.getBoundingClientRect() : null;
    var width = (box && box.width) || 180;
    var height = (box && box.height) || 0;
    var viewportWidth = window.innerWidth || 800;
    var viewportHeight = window.innerHeight || 600;
    var left = rect.right + 2;
    if (left + width > viewportWidth - 8) { left = rect.left - width - 2; }
    left = Math.max(4, left);
    var top = rect.top;
    if (height > 0 && top + height > viewportHeight - 8) {
      top = Math.max(4, viewportHeight - height - 8);
    }
    subEl.style.left = left + 'px';
    subEl.style.top = top + 'px';
    if (focusFirst) {
      var first = subEl.querySelector('.ctx-item:not(:disabled)');
      if (first && first.focus) { first.focus(); }
    }
  }

  function makeMenuItem(item, inSub) {
    if (item.separator) {
      var sep = NS.dom.el('div', 'ctx-sep');
      sep.setAttribute('role', 'separator');
      return sep;
    }
    var hasChildren = !!(item.children && item.children.length);
    var btn = NS.dom.el('button', 'ctx-item' + (hasChildren ? ' has-sub' : ''));
    btn.type = 'button';
    if (item.swatch) {
      var swatch = NS.dom.el('span', 'ctx-swatch');
      if (swatch.style) { swatch.style.background = item.swatch; }
      btn.appendChild(swatch);
    }
    btn.appendChild(NS.dom.el('span', 'ctx-item-label', item.label));
    if (hasChildren) {
      btn.appendChild(NS.dom.el('span', 'ctx-sub-caret', '\\u25b8'));
    }
    if (item.disabled) {
      btn.disabled = true;
      btn.title = item.disabledTitle || 'Select some text first';
      return btn;
    }
    if (hasChildren) {
      var openIt = function (focusFirst) { openSub(btn, item.children, focusFirst); };
      btn.addEventListener('mouseenter', function () { openIt(false); });
      btn.addEventListener('focus', function () { openIt(false); });
      btn.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        openIt(true);
      });
      return btn;
    }
    // [CUSTOM- 2026-12-03 只有根菜单项在悬停时收起二级菜单。二级菜单里的子项也挂
    // mouseenter 的话，鼠标刚移进二级菜单就被它自己的子项关掉了（用户报的"来不及点"）。
    if (!inSub) { btn.addEventListener('mouseenter', closeSub); }
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      close();
      // 带上事件：浮层用它认出"打开自己的这一下"，否则同一次 click 冒泡到 document
      // 会被浮层的"点外面关闭"判据当成外部点击，刚开就关。
      item.run(event);
    });
    return btn;
  }

  function render(target) {
    closeSub();
    NS.dom.clear(itemsEl);
    var items = itemsFor(target);
    for (var i = 0; i < items.length; i++) { itemsEl.appendChild(makeMenuItem(items[i], false)); }
  }

  /** Keep the menu inside the viewport (flip up / left when it would overflow). */
  function place(x, y) {
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    var rect = menu.getBoundingClientRect();
    if (rect.bottom > window.innerHeight) { menu.style.top = Math.max(0, y - rect.height) + 'px'; }
    if (rect.right > window.innerWidth) { menu.style.left = Math.max(0, x - rect.width) + 'px'; }
  }

  function close() {
    closeSub();
    if (!menu || menu.hidden) { return; }
    menu.hidden = true;
  }

  function open(event) {
    if (!menu) { return; }
    render(event.target);
    menu.hidden = false;
    place(event.clientX, event.clientY);
    var first = itemsEl.querySelector('.ctx-item:not(:disabled)');
    if (first) { first.focus(); }
  }

  function install() {
    menu = NS.dom.qs('ctxMenu');
    if (!menu) { return; }
    itemsEl = menu.querySelector('.ctx-items');
    // [CUSTOM- 2026-12-03 二级菜单浮层（与根菜单并列、position:fixed）。
    subEl = NS.dom.el('div', 'ctx-submenu');
    subEl.setAttribute('role', 'menu');
    subEl.hidden = true;
    menu.appendChild(subEl);

    // Take the menu over from Chromium entirely: leaving the native one in place
    // would give two menus, and the native one offers Cut/Paste that mean nothing
    // here (see the file header).
    document.addEventListener('contextmenu', function (event) {
      if (event.target && event.target.closest && event.target.closest('.prompt-input')) { return; }
      event.preventDefault();
      open(event);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !menu.hidden && !composing(event)) {
        event.preventDefault();
        event.stopPropagation();
        // 层级：先收二级菜单，再收根菜单。
        if (subEl && !subEl.hidden) { closeSub(); return; }
        close();
      }
    }, true);
    // 键盘路径：上下移动、右开子菜单、左收子菜单（根菜单自身的 Escape 在 document 上）。
    menu.addEventListener('keydown', function (event) {
      if (!menu || menu.hidden || composing(event)) { return; }
      var inSub = !!(subEl && !subEl.hidden && subEl.contains && subEl.contains(event.target));
      var scope = inSub ? subEl : itemsEl;
      var buttons = scope.querySelectorAll('.ctx-item:not(:disabled)');
      var index = -1;
      for (var i = 0; i < buttons.length; i++) { if (buttons[i] === event.target) { index = i; } }
      if (event.key === 'ArrowDown') {
        if (event.preventDefault) { event.preventDefault(); }
        var down = buttons[(index + 1) % buttons.length];
        if (down && down.focus) { down.focus(); }
      } else if (event.key === 'ArrowUp') {
        if (event.preventDefault) { event.preventDefault(); }
        var up = buttons[(index - 1 + buttons.length) % buttons.length];
        if (up && up.focus) { up.focus(); }
      } else if (event.key === 'ArrowRight' && !inSub) {
        var parent = event.target && event.target.closest ? event.target.closest('.has-sub') : null;
        if (parent && parent.click) { if (event.preventDefault) { event.preventDefault(); } parent.click(); }
      } else if (event.key === 'ArrowLeft' && inSub) {
        if (event.preventDefault) { event.preventDefault(); }
        closeSub();
        var opener = itemsEl.querySelector('.has-sub');
        if (opener && opener.focus) { opener.focus(); }
      }
    });
    // Any click, scroll or resize dismisses it - a floating menu that outlives its
    // context is worse than no menu. EXCEPT scrolls coming from the transcript:
    // streamed output auto-follows and would otherwise close the menu on every
    // chunk (the menu is position:fixed, so it does not move with that scroll).
    document.addEventListener('click', close);
    document.addEventListener('scroll', function (event) {
      if (NS.dom.isTranscriptScroll && NS.dom.isTranscriptScroll(event)) { return; }
      close();
    }, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    close();
  }

  // itemsFor 是给桩 DOM 测试用的（"右键这一处会给哪些项"是这套菜单的全部语义，
  // 而菜单本身的显示/定位属于布局，见 preview-records.mjs）。
  NS.contextMenu = { install: install, close: close, itemsFor: itemsFor };
})(window.__vac = window.__vac || {});
`;
