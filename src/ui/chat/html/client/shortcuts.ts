export const shortcutsClient = `
(function (NS) {
  'use strict';

  var bindings = {
    scrollTop: 'Alt+KeyA',
    scrollBottom: 'Alt+KeyE',
    focusInput: 'Alt+KeyI',
    previousSession: 'Alt+KeyP',
    nextSession: 'Alt+KeyN',
    closeSession: 'Alt+KeyW',
    restoreClosed: 'Alt+KeyT'
  };
  var installed = false;
  var navigationKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];

  function fromEvent(event) {
    if (!event || event.isComposing || event.keyCode === 229 || event.key === 'Dead'
        || (event.getModifierState && event.getModifierState('AltGraph'))) { return null; }
    var code = event.code || '';
    var valid = (code.length === 4 && code.slice(0, 3) === 'Key' && code.charAt(3) >= 'A' && code.charAt(3) <= 'Z')
      || (code.length === 6 && code.slice(0, 5) === 'Digit' && code.charAt(5) >= '0' && code.charAt(5) <= '9')
      || navigationKeys.indexOf(code) >= 0;
    if (!valid) { return null; }
    // macOS 的 Option 会产出真实字符（Option+A → å），而默认 Alt 快捷键正是字母键。
    // 键面字符与物理 code 的字母不一致 ⇒ 这次按下的意图是输入，不是快捷键。
    // 方向键 / Home / End 等非字母 code 不受影响。
    if (code.length === 4 && code.slice(0, 3) === 'Key') {
      var typed = typeof event.key === 'string' ? event.key : '';
      if (typed.length === 1 && typed.toLowerCase() !== code.charAt(3).toLowerCase()) { return null; }
    }
    // Shift 只能叠加：仅 Shift 的绑定会吞掉正常的大写文本输入。
    if (!event.ctrlKey && !event.altKey && !event.metaKey) { return null; }
    var modifiers = [];
    if (event.ctrlKey) { modifiers.push('Ctrl'); }
    if (event.altKey) { modifiers.push('Alt'); }
    if (event.shiftKey) { modifiers.push('Shift'); }
    if (event.metaKey) { modifiers.push('Meta'); }
    modifiers.push(code);
    return modifiers.join('+');
  }

  function applyPrefs(prefs) {
    if (!prefs || !prefs.shortcuts) { return; }
    var next = prefs.shortcuts;
    Object.keys(bindings).forEach(function (action) {
      if (Object.prototype.hasOwnProperty.call(next, action)) { bindings[action] = next[action]; }
    });
  }

  function visible(id) {
    var node = document.getElementById && document.getElementById(id);
    return !!node && !node.hidden;
  }

  function blocked(event) {
    if ((NS.settingsPanel && NS.settingsPanel.isOpen && NS.settingsPanel.isOpen())
        || (NS.popover && NS.popover.isOpen && NS.popover.isOpen())) { return true; }
    var overlays = ['imageLightbox', 'ctxMenu', 'history', 'cwdMenu', 'slashPopup', 'stopConfirm'];
    for (var i = 0; i < overlays.length; i++) {
      if (visible(overlays[i])) { return true; }
    }
    if (document.querySelector && document.querySelector('.picker-menu.open')) { return true; }
    var target = event.target;
    if (target && target.closest) {
      if (target.closest('#elicDrawer, #permDrawer, #outline, #outlineSidebar')) { return true; }
      if (target.closest('input, textarea, select, [contenteditable]') && !target.closest('#composer')) { return true; }
    }
    return false;
  }

  /**
   * [CUSTOM- 固定功能键：F2 重命名会话 / F3 会话历史 / F4 目录地址栏。
   * 它们是无修饰的属性键，不进可配置快捷键表（设置录制器只收带修饰的组合）。
   */
  function fixedAction(event) {
    if (!event || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || event.key === 'Dead') { return null; }
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) { return null; }
    if (event.key === 'F2') { return 'renameSession'; }
    if (event.key === 'F3') { return 'toggleHistory'; }
    if (event.key === 'F4') { return 'toggleCwd'; }
    return null;
  }

  /**
   * [CUSTOM- 固定键的门控与 blocked() 不同：按 F3/F4 时对应的抽屉往往**正开着**，
   * 那正是"再按一次收起"要处理的状态，不能把 history/cwdMenu 当成"有浮层所以不响应"。
   * 其余（设置面板 / 通用浮层 / 图片放大 / 右键菜单 / 表单与权限抽屉）仍然让位。
   */
  function blockedFixed(event, action) {
    if ((NS.settingsPanel && NS.settingsPanel.isOpen && NS.settingsPanel.isOpen())
        || (NS.popover && NS.popover.isOpen && NS.popover.isOpen())) { return true; }
    var overlays = ['imageLightbox', 'ctxMenu', 'slashPopup', 'stopConfirm'];
    for (var i = 0; i < overlays.length; i++) {
      if (visible(overlays[i])) { return true; }
    }
    var target = event.target;
    if (target && target.closest) {
      if (target.closest('#elicDrawer, #permDrawer, #settingsPanel, #outline, #outlineSidebar')) { return true; }
      // F2 在别处的输入框里不抢键（输入卡本身除外 —— 那是最常见的位置）。
      if (action === 'renameSession'
          && target.closest('input, textarea, select, [contenteditable]')
          && !target.closest('#composer')) { return true; }
    }
    return false;
  }

  function execute(action, event) {
    if (action === 'scrollTop' && NS.scroll && NS.scroll.jumpToTop) { NS.scroll.jumpToTop(); }
    else if (action === 'scrollBottom' && NS.scroll && NS.scroll.jumpToLatest) { NS.scroll.jumpToLatest(); }
    else if (action === 'focusInput') {
      // [CUSTOM- Alt+I cycles focus between the composer and the message panel:
      // input → messages → input. Focused inside the composer moves to the transcript;
      // anywhere else (including the transcript) moves back to the input.
      var active = document.activeElement;
      var inComposer = !!(active && active.closest && active.closest('#composer'));
      if (inComposer) {
        if (NS.scroll && NS.scroll.focusMessages) { NS.scroll.focusMessages(); }
      } else if (NS.composer && NS.composer.isComposable
          && NS.composer.isComposable() && NS.composer.focusInput) { NS.composer.focusInput(); }
    }
    else if (action === 'previousSession' && NS.tabs && NS.tabs.activateRelative) { NS.tabs.activateRelative(-1); }
    else if (action === 'nextSession' && NS.tabs && NS.tabs.activateRelative) { NS.tabs.activateRelative(1); }
    // 与 tab 上的 × / 中键 / 右键 Close 共用 closeModel 那条路（草稿丢弃、待恢复遗忘、
    // 运行中二次确认都在那里，不另写一份）。
    else if (action === 'closeSession' && NS.tabs && NS.tabs.closeActive) { NS.tabs.closeActive(); }
    // F2：与右键菜单 Rename 同一个浮层（草稿/待恢复没有会话，renameActive 自己返回 false）。
    else if (action === 'renameSession' && NS.tabs && NS.tabs.renameActive) { NS.tabs.renameActive(event); }
    // F3 / F4：与点 ↺ / 地址栏同一个开关（再按一次收起）。两个抽屉互斥，
    // 键盘切换时手动把另一个先收掉 —— 点击路径靠 document 的"点外面关闭"，
    // 按键不产生 click。
    else if (action === 'toggleHistory') {
      if (NS.directoryMenu && NS.directoryMenu.close) { NS.directoryMenu.close(); }
      if (NS.sessionMenu && NS.sessionMenu.toggle) { NS.sessionMenu.toggle(); }
    }
    else if (action === 'toggleCwd') {
      if (NS.sessionMenu && NS.sessionMenu.reset) { NS.sessionMenu.reset(); }
      if (NS.directoryMenu && NS.directoryMenu.toggle) { NS.directoryMenu.toggle(); }
    }
    // 还原上一个关闭的会话：宿主持有撤销栈（关会话的地方只有它），这里只需发一个面板级请求。
    else if (action === 'restoreClosed' && NS.bridge && NS.bridge.post) { NS.bridge.post({ type: 'restoreLastClosed' }); }
  }

  function onKeyDown(event) {
    if (!event || event.defaultPrevented) { return; }
    // 固定功能键先判：它们不受"抽屉开着"影响（那正是再按一次要收起的状态）。
    var fixed = fixedAction(event);
    if (fixed) {
      if (blockedFixed(event, fixed)) { return; }
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) { execute(fixed, event); }
      return;
    }
    if (blocked(event)) { return; }
    var shortcut = fromEvent(event);
    if (!shortcut) { return; }
    var actions = Object.keys(bindings);
    for (var i = 0; i < actions.length; i++) {
      if (bindings[actions[i]] !== shortcut) { continue; }
      // 重复 keydown 仍要挡住冒泡（否则工作台会收到连发），但动作只执行一次。
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) { execute(actions[i], event); }
      return;
    }
  }

  function init() {
    if (installed || !document.addEventListener) { return; }
    installed = true;
    document.addEventListener('keydown', onKeyDown);
  }

  NS.shortcuts = { init: init, applyPrefs: applyPrefs, fromEvent: fromEvent };
})(window.__vac = window.__vac || {});
`;
