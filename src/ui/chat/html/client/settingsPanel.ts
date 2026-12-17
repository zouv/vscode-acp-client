// 设置面板（2026-10-21）：Tab 栏右侧的齿轮打开，左侧分组导航 + 右侧设置行。
//
// 数据与写入都在宿主（见 ChatPanelHost.settingsItems / handleSetSetting）：本模块只渲染、
// 把改动回传。每次写完宿主会重发整张表，所以控件显示的永远是真实值（值被夹紧过也能回显）。
// 用 overlay + panel 的原生 hidden 控制显隐；Esc 与点遮罩关闭。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**，禁用反引号。
export const settingsPanelClient = `
(function (NS) {
  'use strict';

  var GROUPS = [
    { id: 'general', label: 'General' },
    { id: 'chat', label: 'Chat' },
    { id: 'appearance', label: 'Appearance' },
    { id: 'shortcuts', label: 'Shortcuts' },
    { id: 'advanced', label: 'Advanced' }
  ];

  var overlay = null;
  var navEl = null;
  var bodyEl = null;
  var closeBtn = null;
  var gear = null;
  // 子面板（自定义模型 / Agent 配置这类长编辑器）
  var subOverlay = null;
  var subTitle = null;
  var subBody = null;
  var subClose = null;
  var items = [];
  var active = 'general';
  // 模型编辑器还没提交的最终状态：Esc/点遮罩关闭时 change 事件不一定触发，
  // 关面板前按 DOM 里的真实值补一次提交（与上次提交相同的快照则跳过）。
  var modelCommit = null;
  // [CUSTOM- 提供商分组编辑器（vac.modelProviders）的未提交状态，形状与 modelCommit 同源。
  var providerCommit = null;
  // [CUSTOM- 模型排序请求的 id：多个 surface 都会收到 settings 广播，各自本地计数会撞号，
  // 所以用随机 UUID（不可用时退回「时间 + 随机 + 序号」），只让发起面认领自己的回执。
  var modelRequestSeq = 0;
  var modelDragRow = null;
  var modelDropIndicatorRow = null;
  // 快捷键录制（同一时刻只允许一个）：recording = { key, item, button, onBlur }。
  // 宿主每次 setSetting 后会重发整张表，所以录制结束前必须先退出录制态，否则
  // 重渲染出来的新按钮没有监听器，状态里却还挂着"正在录制"（幽灵录制）。
  var recording = null;
  // 客户端本地告警（录制冲突/不支持的键）与宿主 warning 共用同一行提示。
  var localWarnings = {};
  var rowWarnings = {};

  var SHORTCUT_ARROWS = {
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right'
  };

  var MODIFIER_CODES = {
    ControlLeft: true, ControlRight: true, ShiftLeft: true, ShiftRight: true,
    AltLeft: true, AltRight: true, MetaLeft: true, MetaRight: true,
    AltGraph: true, OSLeft: true, OSRight: true
  };

  function T(text, vars) {
    if (NS.i18n && NS.i18n.t) { return NS.i18n.t(text, vars); }
    if (typeof text !== 'string' || !vars) { return text; }
    var out = text;
    for (var key in vars) {
      if (Object.prototype.hasOwnProperty.call(vars, key)) {
        out = out.split('{' + key + '}').join(String(vars[key]));
      }
    }
    return out;
  }

  /** 设置面板的所有文本都经这里创建：英文原文按共享词典翻成当前语言（默认英文原样返回）。 */
  function el(tag, cls, text) {
    return NS.dom.el(tag, cls, text === undefined ? undefined : T(text));
  }

  function isOpen() { return !!overlay && overlay.hidden === false; }

  function open() {
    if (!overlay) { return; }
    applyStaticLabels();
    overlay.hidden = false;
    NS.bridge.post({ type: 'getSettings' });
    renderNav();
    renderBody();
    if (closeBtn && closeBtn.focus) { closeBtn.focus(); }
  }

  function close() {
    if (!overlay) { return; }
    if (recording) { stopRecording(false); }
    // [CUSTOM- 写失败不是死锁：关闭整个设置面板时给出显式丢弃确认，确认后两层一起关。
    if (modelCommit && modelCommit.error) {
      discardModelChanges(function () {
        overlay.hidden = true;
        if (gear && gear.focus) { gear.focus(); }
      });
      if (isEditorOpen()) { return; }
      return;
    }
    if (providerCommit && providerCommit.error) {
      discardProviderChanges(function () {
        overlay.hidden = true;
        if (gear && gear.focus) { gear.focus(); }
      });
      if (isEditorOpen()) { return; }
      return;
    }
    closeEditor();
    // [CUSTOM- 模型编辑器在保存中/冲突/错误时会拒绝关闭（要保留草稿与选择按钮）；
    // 此时主面板也不能消失，否则那层 UI 跟着被藏掉，用户就再也看不到冲突。
    if (isEditorOpen()) { return; }
    overlay.hidden = true;
    if (gear && gear.focus) { gear.focus(); }
  }

  function setItems(next, language) {
    if (language !== undefined && NS.i18n) { NS.i18n.setLanguage(language); }
    // 宿主重渲染 = 设置面板的权威状态变了：先收掉录制，避免旧按钮被换掉后还留下
    // 一个没有 UI 的"幽灵录制"。用户提交新键位前已经主动退出录制，二者不会打架。
    if (recording) { stopRecording(false); }
    // [CUSTOM- 模型列表的写入回执随同一次 settings 广播回来；只认自己那条 requestId。
    if (modelCommit && next) {
      for (var i = 0; i < next.length; i++) {
        if (next[i] && next[i].key === modelCommit.key && next[i].modelSync) {
          applyModelSync(next[i].modelSync);
          break;
        }
      }
    }
    if (providerCommit && next) {
      for (var j = 0; j < next.length; j++) {
        if (next[j] && next[j].key === providerCommit.key && next[j].providerSync) {
          applyProviderSync(next[j].providerSync);
          break;
        }
      }
    }
    localWarnings = {};
    items = next || [];
    var groups = groupsWithItems();
    if (groups.indexOf(active) < 0) { active = groups[0] || 'general'; }
    if (isOpen()) { applyStaticLabels(); renderNav(); renderBody(); }
  }

  function groupsWithItems() {
    var out = [];
    for (var i = 0; i < GROUPS.length; i++) {
      if (itemsFor(GROUPS[i].id).length > 0) { out.push(GROUPS[i].id); }
    }
    return out;
  }

  function itemsFor(group) {
    var out = [];
    for (var i = 0; i < items.length; i++) {
      if (items[i].group === group) { out.push(items[i]); }
    }
    return out;
  }

  function groupLabel(id) {
    for (var i = 0; i < GROUPS.length; i++) {
      if (GROUPS[i].id === id) { return T(GROUPS[i].label); }
    }
    return id;
  }

  /** 静态骨架里的标题 / 无障碍文案也跟着语言走。 */
  function applyStaticLabels() {
    var panel = NS.dom.qs('settingsPanel');
    if (panel && panel.setAttribute) { panel.setAttribute('aria-label', T('Settings')); }
    var title = panel && panel.querySelector ? panel.querySelector('.settings-title') : null;
    if (title) { title.textContent = T('Settings'); }
    if (closeBtn) {
      closeBtn.title = T('Close settings');
      closeBtn.setAttribute('aria-label', T('Close settings'));
    }
    var subPanel = NS.dom.qs('settingsSubPanel');
    if (subPanel && subPanel.setAttribute) { subPanel.setAttribute('aria-label', T('Settings editor')); }
    if (subClose) {
      subClose.title = T('Close');
      subClose.setAttribute('aria-label', T('Close'));
    }
    if (gear) { gear.setAttribute('aria-label', T('Settings')); }
  }

  function renderNav() {
    if (!navEl) { return; }
    NS.dom.clear(navEl);
    var groups = groupsWithItems();
    for (var i = 0; i < groups.length; i++) {
      var id = groups[i];
      var btn = el('button', 'settings-tab' + (id === active ? ' active' : ''), groupLabel(id));
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', id === active ? 'true' : 'false');
      (function (group) {
        btn.addEventListener('click', function () {
          active = group;
          renderNav();
          renderBody();
        });
      })(id);
      navEl.appendChild(btn);
    }
  }

  function renderBody() {
    if (!bodyEl) { return; }
    NS.dom.clear(bodyEl);
    rowWarnings = {};
    if (active === 'shortcuts') {
      bodyEl.appendChild(el('div', 'settings-group-note',
        'Bindings use physical key positions, so on non-QWERTY layouts the recorded letter can differ from the printed key. On macOS, Option combinations (including the Alt+E/I/N defaults) can be intercepted as special-character input; rebind them if needed. Click a binding and press the new combination; Escape cancels.'));
    }
    var list = itemsFor(active);
    for (var i = 0; i < list.length; i++) {
      bodyEl.appendChild(renderRow(list[i]));
    }
  }

  function renderRow(item) {
    var row = el('div', 'settings-row' + (item.indent ? ' indent' : ''));
    var text = el('div', 'settings-text');
    var title = el('div', 'settings-label-row');
    title.appendChild(el('div', 'settings-label', item.label || item.key));
    var scope = renderScope(item);
    if (scope) { title.appendChild(scope); }
    text.appendChild(title);
    if (item.description) { text.appendChild(el('div', 'settings-desc', item.description)); }
    var override = overrideText(item);
    if (override) {
      var line = el('div', 'settings-override');
      line.appendChild(el('span', '', override));
      var inspect = el('button', 'settings-link', 'Inspect');
      inspect.type = 'button';
      inspect.addEventListener('click', function () { openInspect(item); });
      line.appendChild(inspect);
      text.appendChild(line);
    }
    // [CUSTOM- 摘要放在文字列（不是控件列）：这样 Edit… 与其它设置的控件右缘对齐。
    if (item.type === 'models' || item.type === 'providers' || item.type === 'json') {
      var valueList = Object.prototype.toString.call(item.value) === '[object Array]' ? item.value : [];
      var summary = item.type === 'json'
        ? T('JSON object')
        : item.type === 'providers'
          ? T('{n} provider(s)', { n: valueList.length })
          : T('{n} model(s)', { n: valueList.length });
      text.appendChild(el('div', 'settings-desc settings-summary', summary));
    }
    var warningText = localWarnings[item.key] || item.warning || '';
    var warningEl = el('div', 'settings-warning', warningText);
    warningEl.hidden = !warningText;
    rowWarnings[item.key] = warningEl;
    text.appendChild(warningEl);
    row.appendChild(text);
    row.appendChild(renderControl(item));
    return row;
  }

  /** [CUSTOM- 存储作用域胶囊：All IDEs / This IDE / Workspace / Default。点开看每一层。 */
  function renderScope(item) {
    var label = '';
    var cls = '';
    if (item.source) {
      var effective = item.source.effective;
      if (effective === 'workspace') { label = 'Workspace'; cls = 'workspace'; }
      else if (effective === 'global') { label = 'All IDEs'; cls = 'global'; }
      else if (effective === 'default') { label = 'Default'; cls = 'default'; }
      else { label = 'This IDE'; cls = 'ide'; }
    } else if (item.scope === 'global') {
      label = 'All IDEs';
      cls = 'global';
    } else if (item.scope === 'ide' || item.scope === 'panel') {
      label = 'This IDE';
      cls = 'ide';
    }
    if (!label) { return null; }
    var chip = el('button', 'settings-scope settings-scope-' + cls, label);
    chip.type = 'button';
    chip.title = T('Where this value comes from');
    chip.setAttribute('aria-label', T('Where this value comes from'));
    chip.addEventListener('click', function () { openInspect(item); });
    return chip;
  }

  /** 只在"生效层高于该项默认层"时提示，普通的本层取值不打扰。 */
  function overrideText(item) {
    if (!item.source) { return ''; }
    var effective = item.source.effective;
    if (effective === 'workspace' && item.scope !== 'workspace') {
      return 'Overridden by workspace settings';
    }
    if (effective === 'user' && item.scope === 'global') {
      return 'Overridden by this IDE user settings';
    }
    if (effective === 'global' && item.scope === 'ide') {
      return 'Overridden by the cross-IDE global settings';
    }
    return '';
  }

  function inspectValue(value) {
    if (value === undefined) { return T('not set'); }
    if (Object.prototype.toString.call(value) === '[object Array]') { return T('{n} item(s)', { n: value.length }); }
    if (value && typeof value === 'object') { return T('JSON object'); }
    if (typeof value === 'boolean') { return value ? 'true' : 'false'; }
    return String(value);
  }

  function layerTitle(layer) {
    if (layer === 'workspace') { return 'Workspace'; }
    if (layer === 'user') { return 'This IDE (user)'; }
    if (layer === 'global') { return 'All IDEs (global)'; }
    return 'Built-in default';
  }

  function layerFile(entry) {
    if (entry && entry.file) { return entry.file; }
    var layer = entry && entry.layer;
    if (layer === 'workspace') { return '.vscode/settings.json'; }
    if (layer === 'user') { return 'settings.json'; }
    if (layer === 'global') { return '~/.vac/config.json'; }
    return 'package.json';
  }

  function writeTargetText(target) {
    if (target === 'workspace') { return 'workspace settings'; }
    if (target === 'global') { return 'the cross-IDE global config'; }
    if (target === 'panel') { return 'this IDE panel preferences'; }
    return 'this IDE user settings';
  }

  function inspectRow(item, layer, source) {
    var row = el('div',
      'settings-inspect-row' + (layer.layer === source.effective ? ' active' : ''));
    row.appendChild(el('div', 'settings-inspect-layer', layerTitle(layer.layer)));
    row.appendChild(el('div', 'settings-inspect-file', layerFile(layer)));
    row.appendChild(el('div', 'settings-inspect-value', inspectValue(layer.value)));
    var actions = el('div', 'settings-inspect-actions');
    if (layer.layer !== 'default') {
      var open = el('button', 'settings-link', 'Open');
      open.type = 'button';
      (function (target) {
        open.addEventListener('click', function () {
          NS.bridge.post({ type: 'settingAction', action: 'openSettingFile', layer: target });
        });
      })(layer.layer);
      actions.appendChild(open);
    }
    if (layer.layer !== 'default' && layer.value !== undefined) {
      var remove = el('button', 'settings-link', 'Remove');
      remove.type = 'button';
      (function (target) {
        remove.addEventListener('click', function () {
          NS.bridge.post({
            type: 'settingAction', action: 'removeSettingLayer', key: item.key, layer: target,
          });
          closeEditor();
        });
      })(layer.layer);
      actions.appendChild(remove);
    }
    row.appendChild(actions);
    return row;
  }

  /** 每一层的来源、当前生效层、写回目标。 */
  function openInspect(item) {
    if (!subOverlay || !subBody) { return; }
    modelCommit = null;
    if (subTitle) { subTitle.textContent = T('Where this value comes from'); }
    NS.dom.clear(subBody);
    var editor = el('div', 'settings-editor');
    editor.appendChild(el('div', 'settings-editor-intro', item.label || item.key));
    var source = item.source;
    if (!source) {
      editor.appendChild(el('div', 'settings-inspect-note',
        'This is a panel preference for this IDE. It lives in the extension global state, so another IDE (Insiders / VSCodium) has its own copy.'));
    } else {
      var table = el('div', 'settings-inspect');
      for (var i = 0; i < source.layers.length; i++) {
        table.appendChild(inspectRow(item, source.layers[i], source));
      }
      editor.appendChild(table);
      editor.appendChild(el('div', 'settings-inspect-note',
        T('Edits are written to: {target}.', { target: T(writeTargetText(source.writeTarget)) })));
      if (item.scope === 'global' && source.effective !== 'global') {
        var make = el('button', 'settings-action settings-inspect-promote',
          'Make this the default for all IDEs');
        make.type = 'button';
        make.addEventListener('click', function () {
          NS.bridge.post({ type: 'settingAction', action: 'makeSettingGlobal', key: item.key });
          closeEditor();
        });
        editor.appendChild(make);
      }
    }
    var footer = el('div', 'settings-editor-footer');
    var done = el('button', 'settings-action', 'Done');
    done.type = 'button';
    done.addEventListener('click', closeEditor);
    footer.appendChild(done);
    editor.appendChild(footer);
    subBody.appendChild(editor);
    subOverlay.hidden = false;
  }

  function send(key, value) {
    NS.bridge.post({ type: 'setSetting', key: key, value: value });
  }

  function shortcutDisabled(value) {
    return value === null || value === undefined || value === '';
  }

  /** 宿主存的规范串（Alt+KeyA）转成人看的形式（Alt+A）；空格/方向键也转。 */
  function displayShortcut(value) {
    if (shortcutDisabled(value)) { return 'Disabled'; }
    var parts = String(value).split('+');
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (part.indexOf('Key') === 0 && part.length === 4) {
        out.push(part.slice(3));
      } else if (part.indexOf('Digit') === 0 && part.length === 6) {
        out.push(part.slice(5));
      } else {
        out.push(SHORTCUT_ARROWS[part] || part);
      }
    }
    return out.join('+');
  }

  function shortcutAria(item) {
    return T('{label}: {shortcut}. Click to record.', {
      label: item.label || item.key,
      shortcut: displayShortcut(item.value),
    });
  }

  function shortcutButtonClass(value, isRecording) {
    var cls = 'settings-shortcut-record';
    if (isRecording) { cls += ' recording'; }
    else if (shortcutDisabled(value)) { cls += ' is-disabled'; }
    return cls;
  }

  function isPureModifier(event) {
    var key = event.key || '';
    if (key === 'Control' || key === 'Shift' || key === 'Alt'
      || key === 'Meta' || key === 'AltGraph' || key === 'OS') {
      return true;
    }
    return MODIFIER_CODES[event.code] === true;
  }

  function hasRequiredModifier(event) {
    return event.ctrlKey === true || event.altKey === true || event.metaKey === true;
  }

  function isAltGraphEvent(event) {
    if (event.key === 'AltGraph') { return true; }
    if (event.getModifierState) {
      try {
        if (event.getModifierState('AltGraph')) { return true; }
      } catch (e) { /* some hosts reject unknown modifier names */ }
    }
    return false;
  }

  /** 规范串统一由快捷键分发器提供，设置面板不再维护第二份解析规则。 */
  function shortcutFromEvent(event) {
    return NS.shortcuts && typeof NS.shortcuts.fromEvent === 'function'
      ? NS.shortcuts.fromEvent(event)
      : null;
  }

  function setWarning(key, text) {
    localWarnings[key] = text || '';
    var warningNode = rowWarnings[key];
    if (warningNode) {
      warningNode.textContent = T(text || '');
      warningNode.hidden = !text;
    }
  }

  function conflictingItem(key, value) {
    for (var i = 0; i < items.length; i++) {
      var other = items[i];
      if (other.key === key || other.group !== 'shortcuts') { continue; }
      if (shortcutDisabled(other.value)) { continue; }
      if (String(other.value) === value) { return other; }
    }
    return null;
  }

  function startRecording(item, button) {
    if (recording) { stopRecording(false); }
    setWarning(item.key, '');
    recording = { key: item.key, item: item, button: button, onBlur: null };
    button.className = shortcutButtonClass(item.value, true);
    button.textContent = T('Press keys\\u2026');
    button.setAttribute('aria-pressed', 'true');
    button.setAttribute('aria-label',
      T('Recording shortcut. Press a key combination; Escape cancels.'));
    var onBlur = function () {
      if (recording && recording.button === button) { cancelRecording(false); }
    };
    recording.onBlur = onBlur;
    if (button.addEventListener) { button.addEventListener('blur', onBlur); }
    if (button.focus) { button.focus(); }
  }

  function stopRecording(refocus) {
    if (!recording) { return null; }
    var rec = recording;
    recording = null;
    setWarning(rec.key, '');
    if (rec.button) {
      if (rec.onBlur && rec.button.removeEventListener) {
        rec.button.removeEventListener('blur', rec.onBlur);
      }
      rec.button.className = shortcutButtonClass(rec.item.value, false);
      rec.button.textContent = displayShortcut(rec.item.value);
      rec.button.setAttribute('aria-pressed', 'false');
      rec.button.setAttribute('aria-label', shortcutAria(rec.item));
      if (refocus && rec.button.focus) { rec.button.focus(); }
    }
    return rec;
  }

  function cancelRecording(refocus) {
    stopRecording(refocus);
  }

  function onWindowBlur() {
    if (recording) { cancelRecording(false); }
  }

  /**
   * 录制期间在 window 捕获阶段吞掉所有按键：设置面板的其它快捷键、聊天动作、
   * 以及宿主工作台都不会收到它们。Escape 只取消录制，不关面板。
   */
  function onRecordingKeyDown(event) {
    if (!recording) { return; }
    // 输入法合成与 AltGraph 必须原样放行：不 preventDefault、不停止传播，
    // 否则会吞掉正在进行的输入（尤其是带死键/组合键的键盘布局）。
    if (event.isComposing || event.keyCode === 229 || event.key === 'Dead' || isAltGraphEvent(event)) { return; }
    if (event.key === 'Tab') {
      // 不 preventDefault：让焦点正常离开，按钮的 blur 会完成收尾。
      cancelRecording(false);
      if (event.stopPropagation) { event.stopPropagation(); }
      if (event.stopImmediatePropagation) { event.stopImmediatePropagation(); }
      return;
    }
    if (event.preventDefault) { event.preventDefault(); }
    if (event.stopPropagation) { event.stopPropagation(); }
    if (event.stopImmediatePropagation) { event.stopImmediatePropagation(); }

    if (event.repeat) { return; }
    if (event.key === 'Escape') { cancelRecording(true); return; }
    if (isPureModifier(event)) { return; }

    var value = shortcutFromEvent(event);
    if (value === null || value === undefined) {
      setWarning(recording.key, hasRequiredModifier(event)
        ? 'Unsupported key. Use Ctrl, Alt or Meta (Shift may be combined) plus A-Z, 0-9, an arrow key, Home, End, PageUp, or PageDown.'
        : 'Add at least one modifier: Ctrl, Alt or Meta. Shift alone would intercept capital letters.');
      return;
    }
    var conflict = conflictingItem(recording.key, value);
    if (conflict) {
      setWarning(recording.key, T('"{binding}" is already used by "{label}". Choose another combination.', {
        binding: displayShortcut(value),
        label: conflict.label || conflict.key,
      }));
      return;
    }
    var rec = recording;
    // 先退出录制再把值交给宿主：宿主的重渲染不能留下一个"幽灵录制"。
    stopRecording(false);
    send(rec.key, value);
  }

  function renderShortcutControl(item, wrap) {
    wrap.className += ' settings-shortcut-control';
    var record = el('button', shortcutButtonClass(item.value, false), displayShortcut(item.value));
    record.type = 'button';
    record.title = T('Click to record a new shortcut. Escape cancels.');
    record.setAttribute('aria-label', shortcutAria(item));
    record.addEventListener('click', function () {
      if (recording && recording.key === item.key) { cancelRecording(true); return; }
      startRecording(item, record);
    });
    wrap.appendChild(record);

    var reset = el('button', 'settings-link settings-shortcut-reset', 'Reset');
    reset.type = 'button';
    reset.title = T('Restore the default shortcut');
    reset.addEventListener('click', function () {
      setWarning(item.key, '');
      send(item.key, 'default');
    });
    wrap.appendChild(reset);

    var disable = el('button', 'settings-link settings-shortcut-disable', 'Disable');
    disable.type = 'button';
    disable.title = T('Disable this shortcut');
    disable.addEventListener('click', function () {
      setWarning(item.key, '');
      send(item.key, null);
    });
    if (shortcutDisabled(item.value)) { disable.hidden = true; }
    wrap.appendChild(disable);
    return wrap;
  }

  function renderControl(item) {
    var wrap = el('div', 'settings-control');
    if (item.type === 'shortcut') {
      return renderShortcutControl(item, wrap);
    }
    if (item.type === 'boolean') {
      var box = el('input', 'settings-check');
      box.type = 'checkbox';
      box.checked = item.value === true;
      box.addEventListener('change', function () { send(item.key, box.checked === true); });
      wrap.appendChild(box);
      return wrap;
    }
    if (item.type === 'select') {
      var select = el('select', 'settings-select');
      var options = item.options || [];
      for (var i = 0; i < options.length; i++) {
        var opt = el('option', '', options[i].label);
        opt.setAttribute('value', String(options[i].value));
        if (String(options[i].value) === String(item.value)) { opt.selected = true; }
        select.appendChild(opt);
      }
      select.addEventListener('change', function () { send(item.key, select.value); });
      wrap.appendChild(select);
      return wrap;
    }
    if (item.type === 'number') {
      var num = el('input', 'settings-number');
      num.type = 'number';
      // 大纲宽度 160–480；自动展开的限高 0（不限）–2000；其余行由宿主给范围。
      var outlineWidth = item.key === 'panel.outlineWidth';
      num.setAttribute('min', String(item.min !== undefined ? item.min : (outlineWidth ? 160 : 0)));
      num.setAttribute('max', String(item.max !== undefined ? item.max : (outlineWidth ? 480 : 2000)));
      // 小跨度（<= 50，例如目录条数 0–30）用 1；尺寸类（几百）仍用 10。
      // [CUSTOM- 宿主显式给的 step 优先（历史显示上限等需要精确 1 步进）。
      var smallRange = item.max !== undefined
        && item.max - (item.min === undefined ? 0 : item.min) <= 50;
      var step = typeof item.step === 'number' && item.step > 0
        ? item.step
        : (smallRange ? 1 : 10);
      num.setAttribute('step', String(step));
      num.value = String(item.value === undefined || item.value === null ? '' : item.value);
      num.addEventListener('change', function () { send(item.key, num.value); });
      wrap.appendChild(num);
      return wrap;
    }
    if (item.type === 'text') {
      var input = el('input', 'settings-text-input');
      input.type = 'text';
      input.value = String(item.value === undefined || item.value === null ? '' : item.value);
      input.addEventListener('change', function () { send(item.key, input.value); });
      wrap.appendChild(input);
      // [CUSTOM- 目录类文本项给一个系统目录选择器（2026-10-21）。
      if (item.key === 'vac.defaultWorkingDirectory') {
        var browse = el('button', 'settings-action', 'Browse\\u2026');
        browse.type = 'button';
        browse.addEventListener('click', function () {
          NS.bridge.post({ type: 'settingAction', action: 'pickDefaultWorkingDirectory' });
        });
        wrap.appendChild(browse);
      }
      return wrap;
    }
    if (item.type === 'json' || item.type === 'models' || item.type === 'providers') {
      // [CUSTOM- 编辑器单独弹子面板（2026-10-21）：模型一多，内联列表会把主面板撑爆。
      // 摘要已放在文字列，这里只留按钮，右缘与其它控件对齐。
      var edit = el('button', 'settings-action', 'Edit\\u2026');
      edit.type = 'button';
      edit.addEventListener('click', function () { openEditor(item); });
      wrap.appendChild(edit);
      return wrap;
    }
    if (item.type === 'action') {
      var label = T(item.actionLabel || 'Run');
      var button = el('button', 'settings-action', label);
      button.type = 'button';
      button.addEventListener('click', function (event) {
        var send = function () {
          NS.bridge.post({ type: 'settingAction', action: String(item.key).replace(/^action\\./, '') });
        };
        // [CUSTOM-20261029] 破坏性动作（清缓存 / 重置偏好）先问一句；问在面板内，
        // 不用宿主 modal（它会挡住整个 IDE）。
        if (item.confirm && NS.popover && NS.popover.confirm && NS.popover.confirm({
          message: T(item.confirm),
          confirmLabel: label,
          danger: true,
          anchor: button,
          event: event,
          onConfirm: send
        })) { return; }
        send();
      });
      wrap.appendChild(button);
      return wrap;
    }
    // info：只读值
    wrap.appendChild(el('span', 'settings-value',
      item.value === undefined || item.value === null ? '\\u2014' : String(item.value)));
    return wrap;
  }

  /** 自定义模型列表的一行：拖拽手柄 / id / 显示名 / 描述 / 删除。 */
  function modelRow(model) {
    var row = el('div', 'settings-model-row');
    var drag = el('span', 'settings-model-drag');
    // [CUSTOM- 拖拽手柄是 2 × 3 个圆点（SVG）；没有图标模块时退回同样的盲文点阵。
    var grip = NS.icons && NS.icons.icon ? NS.icons.icon('drag', 'settings-model-drag-icon') : null;
    if (grip) { drag.appendChild(grip); } else { drag.textContent = '\\u283f'; }
    drag.title = T('Drag to reorder (or focus and press arrow up / down)');
    drag.setAttribute('draggable', 'true');
    drag.setAttribute('tabindex', '0');
    drag.setAttribute('role', 'button');
    drag.setAttribute('aria-label', T('Reorder model'));
    drag.addEventListener('dragstart', function (event) {
      modelDragRow = row;
      row.className += ' dragging';
      if (event && event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        try { event.dataTransfer.setData('text/plain', 'model-row'); } catch (e) { /* best effort */ }
      }
    });
    drag.addEventListener('dragend', function () {
      modelDragRow = null;
      removeModelClass(row, 'dragging');
      clearModelDropIndicator();
    });
    // [CUSTOM- 2026-11-13] 右侧的上移/下移按钮去掉（拖拽已覆盖鼠标路径），
    // 键盘与无障碍改由手柄的 ↑/↓ 承担。
    drag.addEventListener('keydown', function (event) {
      var key = event && event.key;
      var delta = key === 'ArrowUp' ? -1 : (key === 'ArrowDown' ? 1 : 0);
      if (!delta) { return; }
      if (event.preventDefault) { event.preventDefault(); }
      moveModelRow(row, delta);
    });
    var id = el('input', 'settings-text-input settings-model-id');
    id.type = 'text';
    id.placeholder = T('model id');
    id.value = model && model.modelId ? String(model.modelId) : '';
    var name = el('input', 'settings-text-input settings-model-name');
    name.type = 'text';
    name.placeholder = T('display name');
    name.value = model && model.name ? String(model.name) : '';
    var desc = el('input', 'settings-text-input settings-model-desc');
    desc.type = 'text';
    desc.placeholder = T('description (optional)');
    desc.value = model && model.description ? String(model.description) : '';
    var remove = el('button', 'settings-model-remove', '\\u00d7');
    remove.type = 'button';
    remove.title = T('Remove');
    var changed = function () {
      queueModelCommit(false);
    };
    id.addEventListener('change', changed);
    name.addEventListener('change', changed);
    desc.addEventListener('change', changed);
    remove.addEventListener('click', function () {
      if (row.parentNode && row.parentNode.removeChild) { row.parentNode.removeChild(row); }
      changed();
    });
    row.appendChild(drag);
    row.appendChild(id);
    row.appendChild(name);
    row.appendChild(desc);
    row.appendChild(remove);
    return row;
  }

  /** DOM 顺序就是设置顺序；空 id 行与输入中的草稿都只在本地，不丢不并。 */
  function collectModels(list) {
    var out = [];
    var rows = list.querySelectorAll ? list.querySelectorAll('.settings-model-row') : [];
    for (var i = 0; i < rows.length; i++) {
      var inputs = rows[i].querySelectorAll ? rows[i].querySelectorAll('input') : [];
      var modelId = inputs[0] ? String(inputs[0].value || '').trim() : '';
      if (!modelId) { continue; }
      var entry = { modelId: modelId, name: (inputs[1] ? String(inputs[1].value || '').trim() : '') || modelId };
      var description = inputs[2] ? String(inputs[2].value || '').trim() : '';
      if (description) { entry.description = description; }
      out.push(entry);
    }
    return out;
  }

  /** 把宿主回执里的模型数组规范化成与 DOM 收集同形的快照，供"有没有改"比较。 */
  function canonicalModelValues(raw) {
    var list = Object.prototype.toString.call(raw) === '[object Array]' ? raw : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var entry = list[i] && typeof list[i] === 'object' ? list[i] : {};
      var modelId = typeof entry.modelId === 'string' ? entry.modelId.trim() : '';
      if (!modelId) { continue; }
      var name = typeof entry.name === 'string' ? entry.name.trim() : '';
      var description = typeof entry.description === 'string' ? entry.description.trim() : '';
      var row = { modelId: modelId, name: name || modelId };
      if (description) { row.description = description; }
      out.push(row);
    }
    return out;
  }

  function modelRequestId() {
    // 跨 surface 唯一：回执与 requestId 都经 settings 广播，两个面各自从 1 开始会撞车。
    try {
      if (typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
    } catch (e) { /* fall through to the random form */ }
    modelRequestSeq++;
    return String(Date.now()) + '-' + Math.random().toString(36).slice(2) + '-' + modelRequestSeq;
  }

  function moveModelRow(row, delta) {
    if (!modelCommit || !modelCommit.list) { return; }
    var list = modelCommit.list;
    var rows = list.querySelectorAll ? list.querySelectorAll('.settings-model-row') : [];
    var index = -1;
    for (var i = 0; i < rows.length; i++) { if (rows[i] === row) { index = i; break; } }
    var target = index + delta;
    if (index < 0 || target < 0 || target >= rows.length) { return; }
    var reference = rows[target];
    if (delta < 0) {
      list.insertBefore(row, reference);
    } else {
      list.insertBefore(row, reference.nextSibling || null);
    }
    announceModelMove(row);
    queueModelCommit(false);
  }

  function modelAnnounceName(row) {
    var inputs = row.querySelectorAll ? row.querySelectorAll('input') : [];
    var alias = inputs[1] ? String(inputs[1].value || '').trim() : '';
    var id = inputs[0] ? String(inputs[0].value || '').trim() : '';
    return alias || id || 'New model';
  }

  /** 拖拽/键盘排序后的屏幕阅读器播报：具体模型 + 所在序号。 */
  function announceModelMove(row) {
    var m = modelCommit;
    if (!m || !m.announceEl || !m.list) { return; }
    var rows = m.list.querySelectorAll ? m.list.querySelectorAll('.settings-model-row') : [];
    var index = -1;
    for (var i = 0; i < rows.length; i++) { if (rows[i] === row) { index = i; break; } }
    if (index < 0) { return; }
    m.announceEl.textContent = T('Moved model "{name}" to position {index} of {total}.', {
      name: modelAnnounceName(row),
      index: index + 1,
      total: rows.length,
    });
  }

  function dropTargetRow(list, y) {
    var rows = list.querySelectorAll ? list.querySelectorAll('.settings-model-row') : [];
    for (var i = 0; i < rows.length; i++) {
      var box = rows[i].getBoundingClientRect ? rows[i].getBoundingClientRect() : null;
      if (box && y < box.top + box.height / 2) { return rows[i]; }
    }
    return null;
  }

  function removeModelClass(node, name) {
    if (!node || !node.className) { return; }
    var parts = String(node.className).split(/\\s+/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i] && parts[i] !== name) { out.push(parts[i]); }
    }
    node.className = out.join(' ');
  }

  function clearModelDropIndicator() {
    if (!modelDropIndicatorRow) { return; }
    removeModelClass(modelDropIndicatorRow, 'settings-model-drop-before');
    removeModelClass(modelDropIndicatorRow, 'settings-model-drop-after');
    modelDropIndicatorRow = null;
  }

  function setModelDropIndicator(list, y) {
    var rows = list.querySelectorAll ? list.querySelectorAll('.settings-model-row') : [];
    var target = dropTargetRow(list, y);
    clearModelDropIndicator();
    if (!rows.length) { return; }
    var row = target || rows[rows.length - 1];
    row.className += target ? ' settings-model-drop-before' : ' settings-model-drop-after';
    modelDropIndicatorRow = row;
  }

  function installModelDrag(list) {
    list.addEventListener('dragover', function (event) {
      if (!modelDragRow || modelDragRow.parentNode !== list) { return; }
      if (event && event.preventDefault) { event.preventDefault(); }
      if (event && event.dataTransfer) { event.dataTransfer.dropEffect = 'move'; }
      setModelDropIndicator(list, event ? event.clientY : 0);
    });
    // 拖出列表或取消拖拽都必须清掉落点线，否则它会留在原地误导下一次拖拽。
    list.addEventListener('dragleave', function (event) {
      if (event && event.relatedTarget && list.contains && list.contains(event.relatedTarget)) { return; }
      clearModelDropIndicator();
    });
    list.addEventListener('drop', function (event) {
      if (!modelDragRow || modelDragRow.parentNode !== list) { clearModelDropIndicator(); return; }
      if (event && event.preventDefault) { event.preventDefault(); }
      var row = modelDragRow;
      var before = [];
      var currentRows = list.querySelectorAll('.settings-model-row');
      for (var i = 0; i < currentRows.length; i++) { before.push(currentRows[i]); }
      var oldIndex = before.indexOf(row);
      var target = event ? dropTargetRow(list, event.clientY) : null;
      if (target && target !== row) { list.insertBefore(row, target); }
      else if (!target) { list.appendChild(row); }
      var afterRows = list.querySelectorAll('.settings-model-row');
      var newIndex = -1;
      for (var j = 0; j < afterRows.length; j++) { if (afterRows[j] === row) { newIndex = j; break; } }
      clearModelDropIndicator();
      modelDragRow = null;
      removeModelClass(row, 'dragging');
      if (oldIndex !== newIndex) {
        announceModelMove(row);
        queueModelCommit(false);
      }
    });
  }

  function setModelStatus(kind, text) {
    var m = modelCommit;
    if (!m || !m.statusEl) { return; }
    var statusNode = m.statusEl;
    NS.dom.clear(statusNode);
    statusNode.className = 'settings-model-status' + (kind ? ' ' + kind : '');
    statusNode.hidden = !text;
    if (!text) { return; }
    statusNode.appendChild(el('div', 'settings-model-status-text', text));
    var actions = null;
    var action = function (label, handler) {
      if (!actions) {
        actions = el('div', 'settings-model-status-actions');
        statusNode.appendChild(actions);
      }
      var button = el('button', 'settings-link', label);
      button.type = 'button';
      button.addEventListener('click', function (event) { handler(event); });
      actions.appendChild(button);
    };
    if (kind === 'conflict') {
      action('Reload', reloadModelConflict);
      action('Overwrite', overwriteModelConflict);
    } else if (kind === 'error') {
      action('Retry', retryModelError);
      action('Discard', function () { discardModelChanges(); });
    }
  }

  function queueModelCommit(force) {
    var m = modelCommit;
    if (!m) { return; }
    m.pending = { value: collectModels(m.list), force: force === true };
    // 一次只允许一条在途；错误/冲突也暂停自动提交，等用户明确选择。
    if (m.inFlight !== null || m.conflict || m.error) { return; }
    flushModelCommit();
  }

  function flushModelCommit() {
    var m = modelCommit;
    if (!m || m.inFlight !== null || m.conflict || m.error) { return; }
    var pending = m.pending;
    if (!pending) { maybeCloseEditor(); return; }
    m.pending = null;
    var signature = JSON.stringify(pending.value);
    if (!pending.force && signature === m.valueSignature) {
      setModelStatus('', '');
      maybeCloseEditor();
      return;
    }
    m.inFlight = modelRequestId();
    setModelStatus('', 'Saving\\u2026');
    NS.bridge.post({
      type: 'setModelList',
      requestId: m.inFlight,
      baseline: m.baseline,
      value: pending.value,
      force: pending.force === true
    });
  }

  function applyModelSync(sync) {
    var m = modelCommit;
    if (!m || !sync || sync.requestId !== m.inFlight) { return; }
    m.inFlight = null;
    if (sync.status === 'saved') {
      if (typeof sync.baseline === 'string') { m.baseline = sync.baseline; }
      // CAS token 只给宿主比对；本地"有没有改"用独立的规范化值快照。
      if (sync.models) { m.valueSignature = JSON.stringify(canonicalModelValues(sync.models)); }
      m.conflict = false;
      m.conflictModels = null;
      m.conflictBaseline = null;
      m.error = null;
      setModelStatus('', '');
      flushModelCommit();
      maybeCloseEditor();
      return;
    }
    if (sync.status === 'conflict') {
      m.conflict = true;
      m.conflictModels = sync.models || [];
      m.conflictBaseline = typeof sync.baseline === 'string'
        ? sync.baseline
        : JSON.stringify(sync.models || []);
      setModelStatus('conflict',
        T(sync.message || 'Custom models changed elsewhere.')
        + ' ' + T('Reload the current list or overwrite it with your changes.'));
      return;
    }
    m.error = sync.message || T('Could not save custom models.');
    setModelStatus('error', T('Could not save custom models: {error}', { error: m.error }));
  }

  function reloadModelConflict() {
    var m = modelCommit;
    if (!m) { return; }
    m.baseline = m.conflictBaseline || JSON.stringify(m.conflictModels || []);
    var models = m.conflictModels || [];
    m.valueSignature = JSON.stringify(canonicalModelValues(models));
    m.conflict = false;
    m.conflictModels = null;
    m.conflictBaseline = null;
    m.error = null;
    m.pending = null;
    NS.dom.clear(m.list);
    for (var i = 0; i < models.length; i++) { m.list.appendChild(modelRow(models[i])); }
    setModelStatus('', '');
    maybeCloseEditor();
  }

  function overwriteModelConflict() {
    var m = modelCommit;
    if (!m) { return; }
    if (typeof m.conflictBaseline === 'string') { m.baseline = m.conflictBaseline; }
    m.conflict = false;
    m.conflictModels = null;
    m.conflictBaseline = null;
    m.error = null;
    m.pending = { value: collectModels(m.list), force: true };
    setModelStatus('', '');
    flushModelCommit();
  }

  function retryModelError() {
    var m = modelCommit;
    if (!m) { return; }
    m.error = null;
    // 失败后用户可能继续输入但没触发 change；Retry 必须以此刻 DOM 为准，
    // 不能用失败时那份旧快照（否则会把未失焦的新输入覆盖掉）。
    m.pending = { value: collectModels(m.list), force: false };
    setModelStatus('', '');
    flushModelCommit();
  }

  /** 写失败后唯一能退出错误态的动作：显式丢弃本地草稿（有改动时先确认）。 */
  function discardModelChanges(onDone) {
    var m = modelCommit;
    if (!m) { if (onDone) { onDone(); } return; }
    var dirty = JSON.stringify(collectModels(m.list)) !== m.valueSignature;
    var finish = function () {
      if (modelCommit === m) { hideEditor(); }
      if (onDone) { onDone(); }
    };
    if (!dirty) { finish(); return; }
    var message = T('Discard your unsaved custom model changes?');
    if (NS.popover && typeof NS.popover.confirm === 'function') {
      // 返回值只表示"确认框是否已被展示"；真正的丢弃只发生在 onConfirm。
      // 展示失败/被拒绝时必须保留草稿，不能落到 finish()。
      NS.popover.confirm({
        message: message,
        confirmLabel: T('Discard'),
        danger: true,
        onConfirm: finish
      });
      return;
    }
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm(message)) { finish(); }
      return;
    }
    // 没有任何确认手段：保留草稿并说明原因，绝不清空用户输入。
    setModelStatus('error', T('Could not show a discard confirmation. Your local changes were kept.'));
  }

  function maybeCloseEditor() {
    var m = modelCommit;
    if (!m || !m.closeAfterSave) { return; }
    if (m.inFlight !== null || m.conflict || m.error) { return; }
    // [CUSTOM- 用户在"已经在保存 / 点了 Done"之后继续输入但没触发 change 时，
    // 关面板前必须重新读 DOM：否则回执一到就会把刚输入的内容直接关掉丢掉。
    var local = JSON.stringify(collectModels(m.list));
    if (local !== m.valueSignature) {
      m.pending = { value: collectModels(m.list), force: false };
      flushModelCommit();
      return;
    }
    hideEditor();
  }

  function hideEditor() {
    modelCommit = null;
    providerCommit = null;
    subOverlay.hidden = true;
    if (subBody) { NS.dom.clear(subBody); }
  }

  function isEditorOpen() { return !!subOverlay && subOverlay.hidden === false; }

  /** 打开子面板：模型列表 / JSON 编辑器。主面板保持打开，子面板盖在它上面。 */
  function openEditor(item) {
    if (!subOverlay || !subBody) { return; }
    modelCommit = null;
    providerCommit = null;
    modelDragRow = null;
    if (item.type === 'providers') { openProviderEditor(item); return; }
    if (subTitle) { subTitle.textContent = T(item.label || item.key); }
    NS.dom.clear(subBody);
    var editor = el('div', 'settings-editor');
    if (item.description) {
      editor.appendChild(el('div', 'settings-editor-intro', item.description));
    }
    if (item.type === 'models') {
      // [CUSTOM- 表头 + 右对齐的动作（2026-10-21 排版调整）。
      editor.appendChild(el('div', 'settings-editor-intro',
        'Model id is sent to the agent; Alias is the label in the picker; Description is its subtitle and tooltip. Requests are sent to the agent tool’s own configured base URL (not Model providers). The agent must support extra models, and new entries become available in newly created or restored sessions. Drag the handle to set the picker order (keyboard: focus it and press arrow up / down).'));
      var head = el('div', 'settings-model-head');
      head.appendChild(el('span', '', ''));
      head.appendChild(el('span', '', 'Model id'));
      head.appendChild(el('span', '', 'Alias'));
      head.appendChild(el('span', '', 'Description'));
      head.appendChild(el('span', '', ''));
      editor.appendChild(head);

      var list = el('div', 'settings-models');
      var rows = Object.prototype.toString.call(item.value) === '[object Array]' ? item.value : [];
      for (var m = 0; m < rows.length; m++) {
        list.appendChild(modelRow(rows[m]));
      }
      editor.appendChild(list);
      installModelDrag(list);

      var statusEl = el('div', 'settings-model-status');
      statusEl.hidden = true;
      statusEl.setAttribute('role', 'status');
      statusEl.setAttribute('aria-live', 'polite');
      editor.appendChild(statusEl);

      var announceEl = el('div', 'settings-model-announce');
      announceEl.setAttribute('role', 'status');
      announceEl.setAttribute('aria-live', 'polite');
      editor.appendChild(announceEl);

      modelCommit = {
        key: item.key,
        item: item,
        list: list,
        statusEl: statusEl,
        announceEl: announceEl,
        baseline: typeof item.modelBaseline === 'string'
          ? item.modelBaseline
          : JSON.stringify(collectModels(list)),
        valueSignature: JSON.stringify(collectModels(list)),
        inFlight: null,
        pending: null,
        conflict: false,
        conflictModels: null,
        conflictBaseline: null,
        error: null,
        closeAfterSave: false
      };

      var add = el('button', 'settings-action settings-model-add', 'Add model');
      add.type = 'button';
      add.addEventListener('click', function () {
        // 空行只存在于本地：一提交就会被宿主的 normalize 丢掉（那不是"新增失败"）。
        var row = modelRow({ modelId: '', name: '', description: '' });
        list.appendChild(row);
        var first = row.querySelector ? row.querySelector('input') : null;
        if (first && first.focus) { first.focus(); }
      });
      editor.appendChild(add);

      var footer = el('div', 'settings-editor-footer');
      var done = el('button', 'settings-action', 'Done');
      done.type = 'button';
      done.addEventListener('click', closeEditor);
      footer.appendChild(done);
      editor.appendChild(footer);
    } else {
      var area = el('textarea', 'settings-json');
      area.rows = 14;
      area.value = JSON.stringify(item.value === undefined ? {} : item.value, null, 2);
      var error = el('div', 'settings-json-error');
      error.hidden = true;
      var actions = el('div', 'settings-editor-footer');
      var cancel = el('button', 'settings-action', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', closeEditor);
      var save = el('button', 'settings-action', 'Save');
      save.type = 'button';
      save.addEventListener('click', function () {
        var parsed;
        try {
          parsed = JSON.parse(area.value);
        } catch (e) {
          error.textContent = T('Invalid JSON: {error}', {
            error: (e && e.message ? e.message : T('parse error')),
          });
          error.hidden = false;
          return;
        }
        send(item.key, parsed);
        closeEditor();
      });
      // Cancel 在左、Save 在右（用户指定）。
      actions.appendChild(cancel);
      actions.appendChild(save);
      editor.appendChild(area);
      editor.appendChild(error);
      editor.appendChild(actions);
    }
    subBody.appendChild(editor);
    subOverlay.hidden = false;
    if (subClose && subClose.focus) { subClose.focus(); }
  }

  function closeEditor() {
    if (!subOverlay) { return; }
    // [CUSTOM- 写失败后 Esc/关闭不能永远卡住：先显式确认丢弃本地草稿，再收起子面板。
    if (modelCommit && modelCommit.error) {
      discardModelChanges();
      return;
    }
    // [CUSTOM- 模型编辑器：先把 DOM 真值排队提交，再决定能不能关。
    // 在途/冲突必须留下面板，否则"保留草稿 + Reload/覆盖"没有落点。
    if (providerCommit) {
      var providerLocal = canonicalJson(collectProviders(providerCommit.root));
      if (providerLocal !== providerCommit.valueSignature || providerCommit.inFlight !== null
        || providerCommit.pending || providerCommit.conflict || providerCommit.error) {
        providerCommit.closeAfterSave = true;
        queueProviderCommit(false);
        maybeCloseProviderEditor();
        return;
      }
      hideEditor();
      return;
    }
    if (modelCommit) {
      var local = JSON.stringify(collectModels(modelCommit.list));
      if (local !== modelCommit.valueSignature || modelCommit.inFlight !== null
        || modelCommit.pending || modelCommit.conflict || modelCommit.error) {
        modelCommit.closeAfterSave = true;
        queueModelCommit(false);
        maybeCloseEditor();
        return;
      }
      hideEditor();
      return;
    }
    subOverlay.hidden = true;
    if (subBody) { NS.dom.clear(subBody); }
  }


  /**
   * [CUSTOM- 键顺序无关的稳定序列化：比较"有没有改"不能用 JSON.stringify ——
   * 宿主回执里的键顺序（normalizeModelProviders 构造顺序）与 DOM 采集顺序不同，
   * 直接比会永远判"有改动"，于是保存成功后又被判成新改动、反复提交，面板看起来就是卡住。
   */
  function canonicalJson(value) {
    if (value === null || typeof value !== 'object') { return JSON.stringify(value); }
    if (Object.prototype.toString.call(value) === '[object Array]') {
      var items = [];
      for (var i = 0; i < value.length; i++) { items.push(canonicalJson(value[i])); }
      return '[' + items.join(',') + ']';
    }
    var keys = [];
    for (var key in value) {
      if (Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined) { keys.push(key); }
    }
    keys.sort();
    var parts = [];
    for (var k = 0; k < keys.length; k++) {
      parts.push(JSON.stringify(keys[k]) + ':' + canonicalJson(value[keys[k]]));
    }
    return '{' + parts.join(',') + '}';
  }

  // --- [CUSTOM- 提供商分组（vac.modelProviders）---------------------------------
  // 每个提供商一张卡片：名称 / id / 协议 / base URL / key（明文或环境变量名）/ 模型表。
  // 值可含明文 key，只落跨 IDE 全局文件（宿主保证）；写入与模型列表同一套 CAS 回执。

  function providerCard(provider, keyStatus) {
    var card = el('div', 'settings-provider-card');
    // 卡片没有 headers / env 的编辑控件：保存时原样带回去，别把 config.json 里手写的丢掉。
    card.vacProviderSource = provider && typeof provider === 'object' ? provider : {};
    var head = el('div', 'settings-provider-head');
    var name = el('input', 'settings-text-input settings-provider-name');
    name.type = 'text';
    name.placeholder = T('Provider name');
    name.value = provider && provider.name ? String(provider.name) : '';
    head.appendChild(name);
    var remove = el('button', 'settings-model-remove', '\\u00d7');
    remove.type = 'button';
    remove.title = T('Remove provider');
    head.appendChild(remove);
    card.appendChild(head);

    var fields = el('div', 'settings-provider-fields');

    function field(label, input) {
      var wrap = el('label', 'settings-provider-field');
      wrap.appendChild(el('span', 'settings-provider-field-label', label));
      wrap.appendChild(input);
      fields.appendChild(wrap);
      return input;
    }

    var id = el('input', 'settings-text-input settings-provider-id');
    id.type = 'text';
    id.placeholder = 'deepseek';
    id.value = provider && provider.id ? String(provider.id) : '';
    field('Id', id);

    var api = el('select', 'settings-select settings-provider-api');
    var apis = [{ value: 'anthropic', label: 'anthropic (Claude)' }, { value: 'openai', label: 'openai (Codex, Responses)' }];
    for (var a = 0; a < apis.length; a++) {
      var opt = el('option', '', apis[a].label);
      opt.setAttribute('value', apis[a].value);
      if (provider && provider.apiType === apis[a].value) { opt.selected = true; }
      api.appendChild(opt);
    }
    field('API', api);

    var base = el('input', 'settings-text-input settings-provider-base');
    base.type = 'text';
    base.placeholder = 'https://api.example.com';
    base.value = provider && provider.baseUrl ? String(provider.baseUrl) : '';
    field('Base URL', base);

    // [CUSTOM- 同一个网关往往同时提供 Anthropic 与 OpenAI 两种兼容端点：一份配置里
    // 补上另一协议的地址（可选），Claude 与 Codex 就能共用同一个 key 与模型表。
    var anthropicBase = el('input', 'settings-text-input settings-provider-anthropic-base');
    anthropicBase.type = 'text';
    anthropicBase.placeholder = 'https://api.example.com/anthropic';
    anthropicBase.value = provider && provider.anthropicBaseUrl ? String(provider.anthropicBaseUrl) : '';
    field('Anthropic base URL (optional)', anthropicBase);

    var openaiBase = el('input', 'settings-text-input settings-provider-openai-base');
    openaiBase.type = 'text';
    openaiBase.placeholder = 'https://api.example.com/v1';
    openaiBase.value = provider && provider.openaiBaseUrl ? String(provider.openaiBaseUrl) : '';
    field('OpenAI base URL (optional)', openaiBase);

    var key = el('input', 'settings-text-input settings-provider-key');
    key.type = 'password';
    key.placeholder = T('API key (plain text, stored in ~/.vac/config.json)');
    key.value = provider && provider.apiKey ? String(provider.apiKey) : '';
    // [CUSTOM- 密钥框默认掩码，右侧一颗"眼睛"按钮切换明文查看。
    var keyWrap = el('div', 'settings-secret');
    keyWrap.appendChild(key);
    var reveal = el('button', 'settings-secret-toggle');
    reveal.type = 'button';
    reveal.setAttribute('aria-pressed', 'false');
    reveal.title = T('Show key');
    reveal.setAttribute('aria-label', T('Show key'));
    var eye = NS.icons && NS.icons.icon ? NS.icons.icon('eye', 'settings-secret-icon') : null;
    if (eye) { reveal.appendChild(eye); } else { reveal.textContent = '\u25c9'; }
    reveal.addEventListener('click', function (event) {
      if (event && event.preventDefault) { event.preventDefault(); }
      var show = key.type === 'password';
      key.type = show ? 'text' : 'password';
      reveal.setAttribute('aria-pressed', show ? 'true' : 'false');
      reveal.title = T(show ? 'Hide key' : 'Show key');
      reveal.setAttribute('aria-label', T(show ? 'Hide key' : 'Show key'));
      reveal.className = 'settings-secret-toggle' + (show ? ' on' : '');
    });
    keyWrap.appendChild(reveal);
    field('API key', keyWrap);

    var keyEnv = el('input', 'settings-text-input settings-provider-keyenv');
    keyEnv.type = 'text';
    keyEnv.placeholder = T('or environment variable name');
    keyEnv.value = provider && provider.apiKeyEnv ? String(provider.apiKeyEnv) : '';
    field('Key env', keyEnv);

    card.appendChild(fields);

    if (keyStatus && keyStatus !== 'plain' && keyStatus !== 'none') {
      var hint = el('div', 'settings-provider-hint',
        keyStatus === 'env'
          ? 'Key taken from the environment variable (resolved).'
          : 'Environment variable is not set in the VS Code process — the agent will start without a key.');
      card.appendChild(hint);
    }

    var modelsHead = el('div', 'settings-model-head');
    modelsHead.appendChild(el('span', '', ''));
    modelsHead.appendChild(el('span', '', 'Model id'));
    modelsHead.appendChild(el('span', '', 'Alias'));
    modelsHead.appendChild(el('span', '', 'Description'));
    modelsHead.appendChild(el('span', '', ''));
    card.appendChild(modelsHead);

    var list = el('div', 'settings-models');
    var models = provider && Object.prototype.toString.call(provider.models) === '[object Array]' ? provider.models : [];
    for (var m = 0; m < models.length; m++) { list.appendChild(modelRow(models[m])); }
    card.appendChild(list);
    installModelDrag(list);

    var add = el('button', 'settings-action settings-model-add', 'Add model');
    add.type = 'button';
    add.addEventListener('click', function () {
      var row = modelRow({ modelId: '', name: '', description: '' });
      list.appendChild(row);
      var first = row.querySelector ? row.querySelector('input') : null;
      if (first && first.focus) { first.focus(); }
    });
    card.appendChild(add);

    var touch = function () { queueProviderCommit(false); };
    name.addEventListener('change', touch);
    id.addEventListener('change', touch);
    api.addEventListener('change', touch);
    base.addEventListener('change', touch);
    anthropicBase.addEventListener('change', touch);
    openaiBase.addEventListener('change', touch);
    key.addEventListener('change', touch);
    keyEnv.addEventListener('change', touch);
    remove.addEventListener('click', function () {
      if (card.parentNode && card.parentNode.removeChild) { card.parentNode.removeChild(card); }
      touch();
    });
    return card;
  }

  /** DOM 顺序即提供商顺序；空 id 的卡片留在本地（提交时宿主会丢掉，与模型行同一规矩）。 */
  function collectProviders(root) {
    var out = [];
    var cards = root.querySelectorAll ? root.querySelectorAll('.settings-provider-card') : [];
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var pick = function (cls) {
        var node = card.querySelector ? card.querySelector('.' + cls) : null;
        return node ? String(node.value || '').trim() : '';
      };
      var id = pick('settings-provider-id');
      if (!id) { continue; }
      var provider = {
        id: id,
        name: pick('settings-provider-name') || id,
        apiType: pick('settings-provider-api') || 'anthropic',
        baseUrl: pick('settings-provider-base'),
        models: collectModels(card)
      };
      var anthropicBase = pick('settings-provider-anthropic-base');
      if (anthropicBase) { provider.anthropicBaseUrl = anthropicBase; }
      var openaiBase = pick('settings-provider-openai-base');
      if (openaiBase) { provider.openaiBaseUrl = openaiBase; }
      var key = pick('settings-provider-key');
      if (key) { provider.apiKey = key; }
      var keyEnv = pick('settings-provider-keyenv');
      if (keyEnv) { provider.apiKeyEnv = keyEnv; }
      var source = card.vacProviderSource || {};
      if (source.headers && typeof source.headers === 'object') { provider.headers = source.headers; }
      if (source.env && typeof source.env === 'object') { provider.env = source.env; }
      out.push(provider);
    }
    return out;
  }

  function providerRequestId() { return modelRequestId(); }

  function setProviderStatus(kind, text) {
    var p = providerCommit;
    if (!p || !p.statusEl) { return; }
    var statusNode = p.statusEl;
    NS.dom.clear(statusNode);
    statusNode.className = 'settings-model-status' + (kind ? ' ' + kind : '');
    statusNode.hidden = !text;
    if (!text) { return; }
    statusNode.appendChild(el('div', 'settings-model-status-text', text));
    var actions = null;
    var action = function (label, handler) {
      if (!actions) {
        actions = el('div', 'settings-model-status-actions');
        statusNode.appendChild(actions);
      }
      var button = el('button', 'settings-link', label);
      button.type = 'button';
      button.addEventListener('click', function (event) { handler(event); });
      actions.appendChild(button);
    };
    if (kind === 'conflict') {
      action('Reload', reloadProviderConflict);
      action('Overwrite', overwriteProviderConflict);
    } else if (kind === 'error') {
      action('Retry', retryProviderError);
      action('Discard', function () { discardProviderChanges(); });
    }
  }

  function queueProviderCommit(force) {
    var p = providerCommit;
    if (!p) { return; }
    p.pending = { value: collectProviders(p.root), force: force === true };
    if (p.inFlight !== null || p.conflict || p.error) { return; }
    flushProviderCommit();
  }

  function flushProviderCommit() {
    var p = providerCommit;
    if (!p || p.inFlight !== null || p.conflict || p.error) { return; }
    var pending = p.pending;
    if (!pending) { maybeCloseProviderEditor(); return; }
    p.pending = null;
    if (!pending.force && canonicalJson(pending.value) === p.valueSignature) {
      setProviderStatus('', '');
      maybeCloseProviderEditor();
      return;
    }
    p.lastSent = pending.value;
    p.inFlight = providerRequestId();
    setProviderStatus('', 'Saving\\u2026');
    NS.bridge.post({
      type: 'setProviderList',
      requestId: p.inFlight,
      baseline: p.baseline,
      value: pending.value,
      force: pending.force === true
    });
  }

  function applyProviderSync(sync) {
    var p = providerCommit;
    if (!p || !sync || sync.requestId !== p.inFlight) { return; }
    p.inFlight = null;
    if (sync.status === 'saved') {
      if (typeof sync.baseline === 'string') { p.baseline = sync.baseline; }
      var dropped = 0;
      if (Object.prototype.toString.call(sync.providers) === '[object Array]') {
        // "有没有改"的参照是**这次提交的值**（宿主已接受该请求），不是宿主归一化后的结果：
        // 否则被宿主丢掉的条目会让 DOM 与参照永远不同，保存成功后又被判成新改动、反复提交。
        p.valueSignature = canonicalJson(
          p.lastSent !== null && p.lastSent !== undefined ? p.lastSent : sync.providers);
        // 宿主会丢掉不合法的条目（空 id / 非 http baseUrl）。**绝不能重画卡片**：
        // 用户正在编辑（刚点了 Add provider / Add model），重画会把还没保存的输入一起抹掉
        // —— 用户看到的就是"编辑中突然刷新、前面的配置被覆盖"。
        if (p.lastSent !== null && p.lastSent !== undefined) {
          var kept = {};
          for (var i = 0; i < sync.providers.length; i++) {
            var entry = sync.providers[i];
            if (entry && entry.id) { kept[String(entry.id)] = true; }
          }
          for (var j = 0; j < p.lastSent.length; j++) {
            var sent = p.lastSent[j];
            if (sent && sent.id && !kept[String(sent.id)]) { dropped++; }
          }
          // 队列里那份快照就是刚提交、已被宿主处理掉的那个：它已经不代表屏幕上的卡片了。
          if (p.pending && canonicalJson(p.pending.value) === canonicalJson(p.lastSent)) { p.pending = null; }
        }
        p.lastSent = null;
      }
      p.conflict = false;
      p.conflictProviders = null;
      p.conflictBaseline = null;
      p.error = null;
      setProviderStatus('', '');
      flushProviderCommit();
      maybeCloseProviderEditor();
      if (dropped > 0 && providerCommit === p && p.inFlight === null && !p.pending) {
        setProviderStatus('warn', T('Saved. {n} provider(s) were not saved — ids must be unique per protocol (one anthropic and one openai entry may share an id), and the base URL must be an http(s) address.', { n: dropped }));
      }
      return;
    }
    if (sync.status === 'conflict') {
      p.conflict = true;
      p.conflictProviders = Object.prototype.toString.call(sync.providers) === '[object Array]' ? sync.providers : [];
      p.conflictBaseline = typeof sync.baseline === 'string' ? sync.baseline : '';
      setProviderStatus('conflict',
        T(sync.message || 'Model providers changed elsewhere.')
        + ' ' + T('Reload the current list or overwrite it with your changes.'));
      return;
    }
    p.error = sync.message || T('Could not save model providers.');
    setProviderStatus('error', T('Could not save model providers: {error}', { error: p.error }));
  }

  function renderProviderCards(value) {
    var p = providerCommit;
    if (!p) { return; }
    NS.dom.clear(p.root);
    var list = Object.prototype.toString.call(value) === '[object Array]' ? value : [];
    var status = p.keyStatus || {};
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      p.root.appendChild(providerCard(entry, status[String(entry && entry.id)]));
    }
  }

  function reloadProviderConflict() {
    var p = providerCommit;
    if (!p) { return; }
    if (p.conflictBaseline) { p.baseline = p.conflictBaseline; }
    var providers = p.conflictProviders || [];
    p.valueSignature = canonicalJson(providers);
    p.conflict = false;
    p.conflictProviders = null;
    p.conflictBaseline = null;
    p.error = null;
    p.pending = null;
    renderProviderCards(providers);
    setProviderStatus('', '');
    maybeCloseProviderEditor();
  }

  function overwriteProviderConflict() {
    var p = providerCommit;
    if (!p) { return; }
    if (p.conflictBaseline) { p.baseline = p.conflictBaseline; }
    p.conflict = false;
    p.conflictProviders = null;
    p.conflictBaseline = null;
    p.error = null;
    p.pending = { value: collectProviders(p.root), force: true };
    setProviderStatus('', '');
    flushProviderCommit();
  }

  function retryProviderError() {
    var p = providerCommit;
    if (!p) { return; }
    p.error = null;
    p.pending = { value: collectProviders(p.root), force: false };
    setProviderStatus('', '');
    flushProviderCommit();
  }

  function discardProviderChanges(onDone) {
    var p = providerCommit;
    if (!p) { if (onDone) { onDone(); } return; }
    var dirty = canonicalJson(collectProviders(p.root)) !== p.valueSignature;
    var finish = function () {
      if (providerCommit === p) { hideEditor(); }
      if (onDone) { onDone(); }
    };
    if (!dirty) { finish(); return; }
    var message = T('Discard your unsaved provider changes?');
    if (NS.popover && typeof NS.popover.confirm === 'function') {
      NS.popover.confirm({
        message: message,
        confirmLabel: T('Discard'),
        danger: true,
        onConfirm: finish
      });
      return;
    }
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (window.confirm(message)) { finish(); }
      return;
    }
    setProviderStatus('error', T('Could not show a discard confirmation. Your local changes were kept.'));
  }

  function maybeCloseProviderEditor() {
    var p = providerCommit;
    if (!p || !p.closeAfterSave) { return; }
    if (p.inFlight !== null || p.conflict || p.error) { return; }
    var local = canonicalJson(collectProviders(p.root));
    if (local !== p.valueSignature) {
      p.pending = { value: collectProviders(p.root), force: false };
      flushProviderCommit();
      return;
    }
    hideEditor();
  }

  /** 提供商分组子面板：卡片列表 + Add provider + Done。 */
  function openProviderEditor(item) {
    if (!subOverlay || !subBody) { return; }
    modelCommit = null;
    modelDragRow = null;
    if (subTitle) { subTitle.textContent = T(item.label || item.key); }
    NS.dom.clear(subBody);
    var editor = el('div', 'settings-editor');
    if (item.description) {
      editor.appendChild(el('div', 'settings-editor-intro', item.description));
    }
    var root = el('div', 'settings-providers');
    editor.appendChild(root);
    var statusEl = el('div', 'settings-model-status');
    statusEl.hidden = true;
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    editor.appendChild(statusEl);

    providerCommit = {
      key: item.key,
      item: item,
      root: root,
      statusEl: statusEl,
      keyStatus: item.providerKeyStatus || {},
      baseline: typeof item.providerBaseline === 'string' ? item.providerBaseline : '',
      valueSignature: canonicalJson(Object.prototype.toString.call(item.value) === '[object Array]' ? item.value : []),
      lastSent: null,
      inFlight: null,
      pending: null,
      conflict: false,
      conflictProviders: null,
      conflictBaseline: null,
      error: null,
      closeAfterSave: false
    };
    renderProviderCards(item.value);

    var add = el('button', 'settings-action settings-provider-add', 'Add provider');
    add.type = 'button';
    add.addEventListener('click', function () {
      var card = providerCard({ id: '', name: '', apiType: 'anthropic', baseUrl: '', models: [] });
      root.appendChild(card);
      var first = card.querySelector ? card.querySelector('.settings-provider-id') : null;
      if (first && first.focus) { first.focus(); }
    });
    editor.appendChild(add);

    var footer = el('div', 'settings-editor-footer');
    var done = el('button', 'settings-action', 'Done');
    done.type = 'button';
    done.addEventListener('click', closeEditor);
    footer.appendChild(done);
    editor.appendChild(footer);

    subBody.appendChild(editor);
    subOverlay.hidden = false;
    if (subClose && subClose.focus) { subClose.focus(); }
  }

  function init() {
    overlay = NS.dom.qs('settingsOverlay');
    navEl = NS.dom.qs('settingsNav');
    bodyEl = NS.dom.qs('settingsBody');
    closeBtn = NS.dom.qs('settingsClose');
    gear = NS.dom.qs('settingsBtn');
    subOverlay = NS.dom.qs('settingsSubOverlay');
    subTitle = NS.dom.qs('settingsSubTitle');
    subBody = NS.dom.qs('settingsSubBody');
    subClose = NS.dom.qs('settingsSubClose');

    if (gear && NS.icons && NS.icons.icon) {
      NS.dom.clear(gear);
      var glyph = NS.icons.icon('settings', 'btn-icon');
      if (glyph) { gear.appendChild(glyph); }
      gear.setAttribute('aria-label', T('Settings'));
    }
    if (gear) {
      gear.addEventListener('click', function () { if (isOpen()) { close(); } else { open(); } });
    }
    if (closeBtn) { closeBtn.addEventListener('click', close); }
    if (overlay) {
      overlay.addEventListener('click', function (event) {
        if (event.target === overlay) { close(); }
      });
    }
    if (subClose) { subClose.addEventListener('click', closeEditor); }
    if (subOverlay) {
      subOverlay.addEventListener('click', function (event) {
        if (event.target === subOverlay) { closeEditor(); }
      });
    }
    if (typeof window !== 'undefined' && window.addEventListener) {
      // capture：先于 document/聊天动作拿到按键；录制期间 stopPropagation 后
      // 事件不会再落到 window 的其它监听器（含宿主工作台）。
      window.addEventListener('keydown', onRecordingKeyDown, true);
      window.addEventListener('blur', onWindowBlur, false);
    }
    if (document.addEventListener) {
      document.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape') { return; }
        // 子面板优先：Esc 先收起编辑器，再按一次才关设置面板。
        if (isEditorOpen()) {
          event.preventDefault();
          event.stopPropagation();
          closeEditor();
          return;
        }
        if (isOpen()) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }, true);
    }
  }

  NS.settingsPanel = {
    init: init,
    open: open,
    close: close,
    setItems: setItems,
    isOpen: isOpen,
    activeGroup: function () { return active; }
  };
})(window.__vac = window.__vac || {});
`;
