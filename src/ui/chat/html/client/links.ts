// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 委托式交互：markdown 链接、文件/终端 chip、diff 与工具卡片的折叠、代码块复制按钮。
//
// 链接一律不带真实 href（SafeMarkdown 只写 data-href），点击后回传到扩展侧做协议白名单
// 再 openExternal——agent 输出里的 `command:` 链接等于把 IDE 变成远程命令执行，必须挡住。
// 复制也走扩展往返：webview 里的 navigator.clipboard 依赖文档焦点，不可靠。
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**。
export const linksClient = `
(function (NS) {
  'use strict';

  /** Wrap each rendered <pre> so a copy button can be positioned over it. */
  function decorateCodeBlocks(root) {
    if (!root) { return; }
    var pres = root.querySelectorAll('pre');
    for (var i = 0; i < pres.length; i++) {
      var pre = pres[i];
      // Mermaid owns the whole block (source/diagram toggle); wrapping it here
      // would leave a .code-wrap shell behind when the diagram module replaces it.
      if (pre.getAttribute('data-mermaid') !== null) { continue; }
      // Starts-with rather than equality: the wrapper also carries 'has-lang'
      // when a language label was added below.
      if (pre.parentNode && String(pre.parentNode.className).indexOf('code-wrap') === 0) { continue; }
      // [CUSTOM- Surface the fenced language. SafeMarkdown already
      // emits 'data-lang' (and validates it to a boring character set there) —
      // it was simply never rendered. No syntax highlighter is added: that
      // would mean a new dependency plus a CSP change.
      var lang = pre.getAttribute('data-lang');
      var wrap = NS.dom.el('div', lang ? 'code-wrap has-lang' : 'code-wrap');
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);
      if (lang) { wrap.appendChild(NS.dom.el('span', 'code-lang', lang)); }
      var btn = NS.dom.el('button', 'code-copy', 'Copy');
      btn.type = 'button';
      btn.setAttribute('data-code-copy', '1');
      wrap.appendChild(btn);
    }
  }

  /**
   * [CUSTOM- Give a wide markdown TABLE its own horizontal scroller.
   *
   * '.bubble pre' already had 'overflow-x: auto', but '.bubble table' only had
   * 'border-collapse' — so a table with many columns pushed the bubble (and with
   * it the whole panel) wider instead of scrolling inside itself.
   *
   * A wrapper rather than 'overflow-x' on the bubble itself, so the two scrollable
   * block types are handled the SAME way (see decorateCodeBlocks above) and the
   * bubble keeps its own overflow semantics.
   */
  function decorateTables(root) {
    if (!root || !root.querySelectorAll) { return; }
    var tables = root.querySelectorAll('table');
    for (var i = 0; i < tables.length; i++) {
      var table = tables[i];
      if (table.parentNode && String(table.parentNode.className).indexOf('table-wrap') === 0) { continue; }
      var wrap = NS.dom.el('div', 'table-wrap');
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    }
  }

  /**
   * Everything that needs a scroll container around it, in one call — so a future
   * block type cannot be remembered in one place and forgotten in another.
   */
  function decorateScrollables(root) {
    decorateCodeBlocks(root);
    decorateTables(root);
  }

  function closestWithAttr(node, attr) {
    var current = node;
    while (current && current !== document) {
      if (current.getAttribute && current.getAttribute(attr) !== null) { return current; }
      current = current.parentNode;
    }
    return null;
  }

  /** 权限/表单的动作只能由真正的按钮触发（委托分支的第二道门）。 */
  function isButton(node) {
    return !!node && String(node.tagName || '').toUpperCase() === 'BUTTON';
  }

  function onCopyClicked(button) {
    var wrap = button.parentNode;
    var code = wrap ? wrap.querySelector('code') : null;
    if (!code) { return; }
    // The one copy seam (host channel + local best effort + diagnostics).
    var text = code.textContent || '';
    if (NS.bridge.copy) { NS.bridge.copy(text); }
    else { NS.bridge.post({ type: 'copy', text: text }); }
    button.textContent = 'Copied';
    window.setTimeout(function () { button.textContent = 'Copy'; }, 1200);
  }

  function toggleBody(header, bodySelector) {
    var card = header.parentNode;
    var body = card ? card.querySelector(bodySelector) : null;
    // [CUSTOM- A tool head sits inside '.tool-head-row' (the ⤢ button must be a
    // SIBLING of the head button, not nested in it), so the body is not inside the
    // head's parent. Fall back to the row's parent ('.tool'), which also keeps the
    // parent/child collapse below working.
    if (!body && header.parentNode && header.parentNode.parentNode) {
      var wrap = header.parentNode.parentNode;
      body = wrap.querySelector ? wrap.querySelector(bodySelector) : null;
      if (body) { card = wrap; }
    }
    if (!body) { return; }
    body.hidden = !body.hidden;
    if (!body.hidden && NS.toolCallView && NS.toolCallView.materialize) {
      NS.toolCallView.materialize(body);
    }
    // [CUSTOM- The header is a <button> now, so the expanded state
    // is worth announcing. (Enter/Space activate it natively — a button's
    // activation dispatches a click, which is what this delegated handler sees,
    // so no separate keydown branch is needed.)
    header.setAttribute('aria-expanded', body.hidden ? 'false' : 'true');
    var caret = header.querySelector('.tool-caret');
    if (caret) { caret.textContent = body.hidden ? '\\u25b8' : '\\u25be'; }

    // Collapsing a parent also collapses the cards grouped under it, so the
    // indent never dangles without its parent.
    var id = card.getAttribute && card.getAttribute('data-tool-id');
    if (!id) { return; }
    var selector = '.tool[data-parent-id="' + (window.CSS && window.CSS.escape ? window.CSS.escape(id) : id) + '"]';
    var children = document.querySelectorAll(selector);
    for (var i = 0; i < children.length; i++) { children[i].hidden = body.hidden; }
  }

  function installDelegatedHandlers(root) {
    root.addEventListener('click', function (event) {
      var target = event.target;

      var copyBtn = closestWithAttr(target, 'data-code-copy');
      if (copyBtn) { event.preventDefault(); onCopyClicked(copyBtn); return; }

      var mermaidView = closestWithAttr(target, 'data-mermaid-view');
      if (mermaidView) {
        event.preventDefault();
        if (NS.mermaid) { NS.mermaid.showView(mermaidView); }
        return;
      }

      var mermaidZoom = closestWithAttr(target, 'data-mermaid-zoom-action');
      if (mermaidZoom) {
        event.preventDefault();
        if (NS.mermaid) { NS.mermaid.zoom(mermaidZoom); }
        return;
      }

      // 权限卡按钮。放在最前面：它们是
      // session 作用域的消息，且按钮上同时带 data-perm-id 与 data-perm-option。
      // [CUSTOM- 两处宿主（记录里的内联卡 .perm 与悬浮抽屉 .perm-drawer，
      // 与表单 152 逐条同构）：这里只把按钮解析到宿主，发送与"发送中"守卫都在
      // permissionView.answer —— 两处各自发送就是两份知识（pitfall #19）。
      var permBtn = closestWithAttr(target, 'data-perm-option');
      if (permBtn) {
        // 只认 BUTTON：data-* 已经从 sanitizer 的白名单里拿掉了，这是第二道门。
        if (!isButton(permBtn)) { return; }
        event.preventDefault();
        if (permBtn.disabled) { return; }
        var permHost = target.closest
          ? (target.closest('.perm') || target.closest('.perm-drawer'))
          : null;
        NS.permissionView.answer(
          permHost,
          permBtn.getAttribute('data-perm-id'),
          permBtn.getAttribute('data-perm-option')
        );
        return;
      }

      // 表单卡的三态按钮（Submit / Skip / Cancel）。
      // 放在权限按钮之后、其余委托之前：它同样是 session 作用域的消息，且按钮上带
      // data-elic-action 与 data-elic-id。收集字段值的活留在 elicitationView（它owner表单结构）。
      var elicBtn = closestWithAttr(target, 'data-elic-action');
      if (elicBtn) {
        if (!isButton(elicBtn)) { return; }
        event.preventDefault();
        if (elicBtn.disabled) { return; }
        // [CUSTOM- 表单有两处宿主：记录里的内联条（.elic）与悬浮抽屉
        // （.elic-drawer）。两者都带 data-elic-id，收集值的活仍是 elicitationView 的。
        var elicCard = target.closest
          ? (target.closest('.elic') || target.closest('.elic-drawer'))
          : null;
        NS.elicitationView.answer(elicCard, elicBtn.getAttribute('data-elic-action'));
        return;
      }

      var diffHead = closestWithAttr(target, 'data-diff-toggle');
      if (diffHead) { event.preventDefault(); toggleBody(diffHead, '.diff-body'); return; }

      var toolHead = closestWithAttr(target, 'data-tool-toggle');
      if (toolHead) { event.preventDefault(); toggleBody(toolHead, '.tool-body'); return; }

      var terminal = closestWithAttr(target, 'data-terminal');
      if (terminal) {
        event.preventDefault();
        // Session-scoped: postForSession stamps the focused session id so the
        // extension can resolve that session's connection + terminal handler.
        NS.bridge.postForSession({ type: 'openTerminal', terminalId: terminal.getAttribute('data-terminal') });
        return;
      }

      var pathNode = closestWithAttr(target, 'data-path');
      if (pathNode) {
        event.preventDefault();
        var line = pathNode.getAttribute('data-line');
        var endLine = pathNode.getAttribute('data-end-line');
        var message = {
          type: 'openFile',
          path: pathNode.getAttribute('data-path'),
          line: line ? parseInt(line, 10) : undefined
        };
        // [CUSTOM- 2026-10-29：只在真的带区间时才加字段 —— 现有断言要求
        // 无区间的消息形状保持不变（没有 endLine: undefined 这个键）。
        if (endLine) { message.endLine = parseInt(endLine, 10); }
        NS.bridge.postForSession(message);
        return;
      }

      var link = closestWithAttr(target, 'data-href');
      if (link) {
        event.preventDefault();
        NS.bridge.post({ type: 'openLink', href: link.getAttribute('data-href') });
        return;
      }
    });

    // [CUSTOM- 2026-12-03 鼠标点链接时别让锚点拿焦点。
    // 锚点一旦聚焦，浏览器会把它 scrollIntoView（整张消息卡片被拽动），并且
    // [data-render-window] 的 :focus-within 会把正文的 content-visibility 从 auto 翻成
    // visible —— 高度一变，周边文字跟着跳（用户报的"点击带链接的文本，整个卡片向上跳动"）。
    // 取消 mousedown 的默认动作只挡"聚焦 / 拖选"，click 照常派发；键盘 Tab 仍能聚焦，
    // 键盘用户不受影响（Enter 触发 click 的路径也不经过 mousedown）。
    root.addEventListener('mousedown', function (event) {
      if (!event || (typeof event.button === 'number' && event.button !== 0)) { return; }
      var target = event.target;
      if (!target || !target.closest) { return; }
      if (target.closest('[data-href], [data-path]')) { event.preventDefault(); }
    });
  }

  NS.links = {
    decorateScrollables: decorateScrollables,
    installDelegatedHandlers: installDelegatedHandlers
  };
})(window.__vac = window.__vac || {});
`;
