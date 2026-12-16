// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 输入区：发送/停止、斜杠命令补全、配置选择器（ACP Session Config Options）、附件 chips。
//
// 与旧面板的差异：
// · 附件真正可用（旧面板的 file-attached 消息在 webview 侧**没有消费者**，端到端是死的）
// · 斜杠命令展示 input.hint（旧面板完全忽略 `input`）
// · 配置选择器支持 `type: 'boolean'`（旧面板只认 select）
//
// 注意：本文件是嵌在模板字符串里的客户端代码，**每个反斜杠都要写成 `\\`**。
export const composerClient = `
(function (NS) {
  'use strict';

  var input = null;
  // [CUSTOM- '/' 命令按钮（#slashBtn）：效果同「在输入框输入 /」。
  var slashBtn = null;
  var sendBtn = null;
  // [CUSTOM- 停止确认条（#stopConfirm）。
  var stopConfirmEl = null;
  // [CUSTOM- 2026-10-29：document 级 Escape 只装一次（boot 末尾调用 installGlobalEscape）。
  var globalEscapeInstalled = false;
  // [CUSTOM- "这个 agent 吃不了轮次中的补充消息"那条说明（#steerHint）。
  var steerHintEl = null;
  var slashPopup = null;
  // [CUSTOM- 2026-12-06 '/' 列表的搜索框与列表容器。搜索框只在“按 / 按钮打开”时出现：
  // 用户直接在输入框打 '/' 时，textarea 本身就是过滤入口。
  var slashSearch = null;
  var slashList = null;
  var attachmentsEl = null;
  // [CUSTOM- 编辑器里**当前打开的文件**（宿主推来的，见 ChatPanelHost.pushActiveFile）。
  // 它是一格「候选引用」：'+' 还没引用、'x' 已引用；点一下就把路径加进/移出这条消息。
  var activeFile = null;
  var pickersEl = null;
  var contextMeter = null;
  // [CUSTOM- '+' 菜单的 DOM：'#additionalDirectories' 是 chips 行，'#addBtn' 是
  // 入口按钮，'#addMenu' 是一级/二级共用的弹出菜单。
  var additionalDirectoriesEl = null;
  var addPicker = null;
  var addBtn = null;
  var addMenu = null;
  // 菜单层级：0 = 一级（工作区目录 / 文件或文件夹），1 = 二级（目录列表 + 返回 + Browse）。
  var addMenuLevel = 0;
  // [CUSTOM- The last usage we were given. The ring's "a turn is running"
  // outer arc is driven by setRunning, and that path never sees 'meta' — so the numbers
  // are kept here and redrawn from them.
  var lastUsage = null;
  // [CUSTOM- 图片附件的缩略图（id → dataUrl）。客户端本地缓存、随 reload 丢，
  // 纯展示用——宿主内存仍持有全图供发送，丢了这个只是 chip 缩略图回退成图标。
  var imageThumbs = {};

  var state = {
    sessionId: null,
    agentName: null,
    running: false,
    loading: false,
    // [CUSTOM- 发送快捷键（设置面板）：'enter' | 'ctrlEnter'。
    sendKey: 'enter',
    commands: [],
    configOptions: [],
    // [CUSTOM- 自定义模型别名（vac.customModels，来自 meta / draftOptions）。
    // 模型本身经 agent 的 '_meta.extraModels' 注入进入 model 配置项（见 SessionManager），
    // 这里只拿它做**显示名映射**：agent 把自定义模型列为裸 id，optionLabel 据此显示成 name。
    customModels: [],
    // [CUSTOM- 2026-12-08 「Agent default」这一组的自定义模型（跨连接共享）。
    // 提供商会话里 customModels 是当前提供商的模型，这一份才是切回默认连接时要用的。
    defaultCustomModels: [],
    // [CUSTOM- 2026-12-08 提供商会话里，「Agent default」分组要显示的 agent 模型候选
    // （来自宿主对基础 agent 的快照；切换提供商时不让它退化成只有一条 Continue）。
    agentDefaultModels: [],
    // [CUSTOM- 草稿页可选的提供商分组（宿主按 agent 的协议过滤）。
    modelProviders: [],
    // [CUSTOM- 会话所属提供商（meta.providerId）；非空时模型候选只属于它，也不接受全局
    // 自定义模型列表的推送（那是 Agent 默认路由那一组）。
    providerId: null,
    // [CUSTOM- 会话所属提供商的显示名（meta.providerName），用于 "(Provider) 模型" 标签。
    providerName: null,
    // [CUSTOM- 2026-12-08 草稿的初始 agent 可能是派生连接；这两个字段来自 draftOptions，
    // 只用于"还没选模型时"的显示，选了模型后以选择为准。
    draftProviderId: null,
    draftProviderName: null,
    baseAgentName: null,
    // [CUSTOM- 当前 agent 是否接受 '_meta.extraModels'（来自 meta / draftOptions）。
    // false 时即便设置里配了别名也不进模型候选——Codex 不认这些 id。
    customModelsSupported: false,
    // [CUSTOM- 当前 agent 是否支持消息级 fork（来自 meta）：Fork/Rewind 菜单据此提示。
    messageFork: false,
    // [CUSTOM- 子代理模型选择器（Claude 支持独立子代理模型；其余 agent 不显示）。
    subagentModelsSupported: false,
    subagentModel: null,
    attachments: [],
    slashIndex: 0,
    slashMatches: [],
    // [CUSTOM- 2026-12-06 openSlash() 的插入锚点：按钮打开列表时记下光标/选区，
    // 选中命令后插回原位，而不是覆盖整个输入框。
    slashFromButton: false,
    slashAnchor: null,
    slashSearch: '',
    // [CUSTOM- Draft mode: a new session that does not exist yet.
    // '{ draftId, cwd }' while the panel is on a draft, else null. The two modes
    // are mutually exclusive — 'setFocus' clears this and 'setDraft' clears
    // 'sessionId' — because 'send()' branches on it.
    draft: null,
    sideChat: false,
    /** A create-then-send is in flight; blocks a second send. */
    draftPending: false,
    // [CUSTOM- 当前 agent 是否吃"轮次进行中的补充消息"（steering，来自 meta）。
    // 它决定 running 时回车是**发出去**还是**原样待着并提示**（见 send / refreshSteerHint）。
    steering: false,
    // [CUSTOM- 额外根目录（additionalDirectories，多根工作区）。草稿页可编辑、
    // 已有会话只读；workspaceFolders 是菜单候选（来自 directoryChoices）。
    additionalDirectories: [],
    addDirectoriesReadonly: false,
    workspaceFolders: []
  };

  // [CUSTOM- Per-session drafts. Switching sessions used to clear
  // the textarea outright, so checking another tab lost whatever you had typed.
  // Persisted through the same webview-local state as the scroll memory.
  // [CUSTOM- …and per-DRAFT: a draft has no sessionId, which is exactly
  // how its text went missing (see ownerKey).
  var drafts = {};
  var draftTimer = null;
  // [CUSTOM- 当前聚焦草稿上用户已选的配置项（configId → value 字符串）。
  // 权威副本在 draft 对象上（见 setDraft）；这里只是"此刻那一个"的引用。
  var selections = {};

  /**
   * Who owns what is in the textarea right now: the focused draft, or the focused
   * session. A DRAFT HAS NO sessionId — keying the store by sessionId alone meant
   * 'stashDraft' silently did nothing while a draft was focused, so leaving a draft
   * discarded the typed text, and entering another draft showed the previous one's
   * text (nothing restored it either).
   */
  function ownerKey() {
    return state.draft ? state.draft.draftId : state.sessionId;
  }

  function stashDraft() {
    var key = ownerKey();
    if (key) { drafts[key] = input.value; }
  }

  function persistDraftsSoon() {
    if (draftTimer) { return; }
    draftTimer = window.setTimeout(function () {
      draftTimer = null;
      if (NS.boot && NS.boot.persistUi) { NS.boot.persistUi({ drafts: drafts }); }
    }, 300);
  }

  function restoreDraft(sessionId) {
    var text = sessionId ? drafts[sessionId] : undefined;
    input.value = text === undefined ? '' : text;
    autoGrow();
    refreshSendState();
  }

  /** Drop a closed session's draft (hygiene: ids are never reused). */
  function forgetDraft(sessionId) {
    if (!sessionId || drafts[sessionId] === undefined) { return; }
    delete drafts[sessionId];
    persistDraftsSoon();
  }

  function init() {
    input = NS.dom.qs('promptInput');
    sendBtn = NS.dom.qs('sendStopBtn');
    // [CUSTOM- 停止确认条（不可逆动作的第二步；见 showStopAsk）。
    stopConfirmEl = NS.dom.qs('stopConfirm');
    steerHintEl = NS.dom.qs('steerHint');
    slashPopup = NS.dom.qs('slashPopup');
    if (slashPopup) {
      slashSearch = slashPopup.querySelector('.slash-search');
      slashList = slashPopup.querySelector('.slash-list');
      if (!slashSearch) {
        slashSearch = NS.dom.el('input', 'slash-search');
        slashSearch.type = 'text';
        slashSearch.placeholder = 'Filter commands';
        slashSearch.setAttribute('aria-label', 'Filter commands');
        slashSearch.setAttribute('role', 'searchbox');
        slashSearch.hidden = true;
        slashSearch.addEventListener('input', onSlashSearchInput);
        slashSearch.addEventListener('keydown', onSlashSearchKeyDown);
        slashPopup.appendChild(slashSearch);
      }
      if (!slashList) {
        slashList = NS.dom.el('div', 'slash-list');
        slashPopup.appendChild(slashList);
      }
    }
    attachmentsEl = NS.dom.qs('attachments');
    pickersEl = NS.dom.qs('configPickers');
    contextMeter = NS.dom.qs('contextMeter');
    // [CUSTOM- 额外根目录（additionalDirectories）的 DOM。
    additionalDirectoriesEl = NS.dom.qs('additionalDirectories');
    addPicker = NS.dom.qs('addPicker');
    addBtn = NS.dom.qs('addBtn');
    addMenu = NS.dom.qs('addMenu');
    slashBtn = NS.dom.qs('slashBtn');

    input.addEventListener('keydown', onKeyDown);
    // [CUSTOM- IME（中文输入法）合成结束再量一次：合成期间 textarea 的 scrollHeight
    // 可能没跟上合成文本，偶现"输入了不增高"（autoGrow 依赖 scrollHeight）。
    input.addEventListener('compositionend', autoGrow);
    input.addEventListener('input', function () {
      stashDraft();
      persistDraftsSoon();
      // [CUSTOM- 一旦用户回到 textarea 打字，列表就回到“输入 /query 过滤”的模式；
      // 否则上一次按 / 按钮留下的搜索词会继续干扰这次输入。
      state.slashFromButton = false;
      state.slashAnchor = null;
      updateSlashPopup();
      // [CUSTOM- 空 / 只有空白与换行时 Send 要立刻灰掉（反之立刻点亮）。
      refreshSendState();
      // [CUSTOM- 那条说明的判据里有"输入框里有没有东西"，所以它跟着每次输入走。
      refreshSteerHint();
    });
    // [CUSTOM- Restore the per-session drafts (same webview-local
    // state the scroll memory uses; each document keeps its own copy).
    if (NS.boot && NS.boot.recallUi) {
      var ui = NS.boot.recallUi();
      if (ui && ui.drafts) { drafts = ui.drafts; }
    }
    sendBtn.addEventListener('click', function () {
      // [CUSTOM- 停止不再一键生效：先问一句（同 Escape 那条路）。
      if (state.running) { showStopAsk(); } else { send(); }
    });
    if (stopConfirmEl) {
      stopConfirmEl.addEventListener('click', function (event) {
        var btn = event.target && event.target.closest ? event.target.closest('[data-stop-confirm]') : null;
        if (!btn) { return; }
        if (btn.getAttribute('data-stop-confirm') === 'stop') { hideStopAsk(); cancel(); }
        else { hideStopAsk(); }
      });
    }
    document.addEventListener('click', function (event) {
      if (!pickersEl.contains(event.target)) { closeMenus(); }
      // [CUSTOM- '+' 菜单也随点外部收起。
      if (!addMenu || !addMenu.contains(event.target)) { closeAddMenu(); }
      // [CUSTOM- '/' 命令面板：点弹层与输入框之外的任意位置都收起（此前只有输入框里
      // 按 Esc 才关）。点输入框本身不关 —— 那是在改查询词，列表还得跟着过滤。
      if (slashPopup && !slashPopup.hidden
          && event.target !== input
          && (!slashBtn || event.target !== slashBtn)
          && !slashPopup.contains(event.target)) {
        hideSlash();
      }
    });
    // [CUSTOM- '+' 入口：按钮开一级菜单；菜单里点一级项切层级、二级项切换目录/Browse/返回。
    if (addBtn) {
      addBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        var wasOpen = addMenu && addMenu.className.indexOf('open') !== -1;
        closeAddMenu();
        if (!wasOpen && addMenu) {
          addMenuLevel = 0;
          renderAddMenu();
          addMenu.className = 'picker-menu open';
        }
      });
    }
    if (addMenu) {
      addMenu.addEventListener('click', function (event) {
        // [CUSTOM- 点菜单里的东西**必须**停在这里：下面 renderAddMenu() 会重建 DOM、
        // 把被点的那个元素摘掉，冒泡到 document 时 contains(event.target) 就变 false、菜单被
        // 「点外面」检查关掉（pitfalls #28 的重演）。stopPropagation 让 document 那条永远收不到。
        event.stopPropagation();
        var item = event.target && event.target.closest ? event.target.closest('[data-add-action],[data-add-dir],[data-add-pick]') : null;
        if (!item) { return; }
        var action = item.getAttribute('data-add-action');
        if (action === 'directories') { addMenuLevel = 1; renderAddMenu(); return; }
        if (action === 'files') { addMenuLevel = 2; renderAddMenu(); return; }
        // [CUSTOM- 'Files or folders' 的二级项：文件和目录分开选（win32 不允许同一个
        // 系统对话框里既选文件又选目录，否则文件选择会被退化成目录选择）。
        var pick = item.getAttribute('data-add-pick');
        if (pick) {
          closeAddMenu();
          NS.bridge.post({ type: 'pickFiles', kind: pick });
          return;
        }
        var path = item.getAttribute('data-add-dir');
        if (path === '__back__') { addMenuLevel = 0; renderAddMenu(); return; }
        if (path === '__browse__') {
          closeAddMenu();
          NS.bridge.post({ type: 'pickDirectory', purpose: 'additionalDirectories' });
          return;
        }
        toggleAdditionalDirectory(path);
      });
    }
    // [CUSTOM- '/' 命令入口：打开命令列表，再次点击同一颗按钮收起（2026-12-02）。
    if (slashBtn) {
      slashBtn.addEventListener('click', function (event) {
        event.stopPropagation();
        if (slashPopup && !slashPopup.hidden) { hideSlash(); return; }
        openSlash();
      });
    }
    // [CUSTOM- 底栏浮起来了，消息区要靠这个高度才知道该留多少底部空间。
    watchHeight();
  }

  function target() {
    return { sessionId: state.sessionId };
  }

  function canCompose() {
    // [CUSTOM- A draft has no sessionId yet but is perfectly
    // composable — its first message is what creates the session.
    return (!!state.sessionId || !!state.draft) && !state.loading;
  }

  // [CUSTOM- 输入框里有**可发送的内容**：文字去掉首尾空白后非空（纯换行 / 空格也算空），
  // 或者带了附件。与 send() 的门禁同一判据。
  function hasSendableContent() {
    return !!(input && input.value && input.value.trim().length > 0)
      || (state.attachments && state.attachments.length > 0);
  }

  /**
   * [CUSTOM- Send 按钮的灰置（2026-10-28 用户要求）：
   * · 没东西可发（空 / 只有空白与换行 / 没有附件）⇒ 灰；
   * · 没有可发往的会话或草稿、或建会话的首次发送还在路上 ⇒ 灰。
   * Stop 态永远可点（它是逃生门）。输入、附件、焦点、轮次状态变化都要重算。
   */
  function refreshSendState() {
    if (!sendBtn) { return; }
    sendBtn.disabled = state.draftPending
      || (!state.running && (!canCompose() || !hasSendableContent()));
  }

  // [CUSTOM- Send/Stop 图标化：文字换成内联 SVG，语义保留在 title/aria-label。
  function setSendIcon(running) {
    NS.dom.clear(sendBtn);
    sendBtn.appendChild(NS.icons.icon(running ? 'stop' : 'send', 'send-icon'));
    sendBtn.title = running ? 'Stop' : 'Send';
    sendBtn.setAttribute('aria-label', running ? 'Stop' : 'Send');
  }

  function commandList() {
    var commands = state.commands.slice();
    if (!state.sessionId || state.draft || state.sideChat) { return commands; }
    commands = commands.filter(function (cmd) { return cmd.name !== 'side'; });
    commands.unshift({
      name: 'side',
      description: 'Open a temporary Side Chat with the current context',
    });
    return commands;
  }

  function isSideCommand(text) {
    return text.trim() === '/side' && !!state.sessionId && !state.draft
      && !state.sideChat && state.attachments.length === 0;
  }

  function refreshControls() {
    // [CUSTOM- 最先算：下面两条早退分支（draftPending / draft）也会换 placeholder
    // 与禁用态，那条说明的显隐是独立的一件事，不该被它们跳过。
    refreshSteerHint();
    var enabled = canCompose();
    // [CUSTOM- 没有会话也没有草稿（真正的空态）时，整个底栏都不该显示：露一个
    // "看得见却打不了字"的框只会让人以为它坏了。body[data-phase] 管"没连上"（stateCard），
    // 这条管"连上了但没有会话"——写 body 上的 data-composer，CSS 据此 display:none。
    var hasSessionOrDraft = !!(state.sessionId || state.draft);
    if (document.body && document.body.setAttribute) {
      document.body.setAttribute('data-composer', hasSessionOrDraft ? 'on' : 'off');
    }
    input.disabled = !enabled;
    if (slashBtn) { slashBtn.disabled = !enabled; }
    refreshSendState();
    sendBtn.className = 'send-stop ' + (state.running ? 'stop' : 'send');
    if (state.draftPending) {
      // A create-then-send is in flight: the button must not accept a second one.
      sendBtn.disabled = true;
      setSendIcon(false);
      input.placeholder = 'Creating this session\\u2026';
      return;
    }
    setSendIcon(state.running);
    // [CUSTOM- Pickers are inert while the create-then-send is in flight: the
    // message already carries the choices, so a change now would only desync the label.
    var pickerButtons = pickersEl.querySelectorAll('.picker-btn');
    for (var i = 0; i < pickerButtons.length; i++) { pickerButtons[i].disabled = state.draftPending; }
    if (state.draft) {
      // Say why the tab says "New session": the first message is what creates it. The slash
      // list is mentioned when the host could give us one (the agent's last session's commands).
      input.placeholder = commandList().length > 0
        ? 'Your first message creates this session, or / for commands\\u2026'
        : 'Your first message creates this session\\u2026';
      return;
    }
    if (commandList().length > 0) {
      input.placeholder = 'Type a message, or / for commands\\u2026';
    } else {
      input.placeholder = 'Type a message\\u2026';
    }
  }

  function send() {
    var text = input.value;
    if (isSideCommand(text)) {
      NS.bridge.post({ type: 'openSide', sessionId: state.sessionId });
      input.value = '';
      stashDraft();
      persistDraftsSoon();
      hideSlash();
      autoGrow();
      refreshSendState();
      refreshSteerHint();
      return;
    }
    // [CUSTOM- 轮次进行中：**能发就发**。
    //
    // 以前这里是 if (state.running) { return; }（"扩展会拒掉第二个 prompt，先清空输入框
    // 会把草稿弄丢"）。前半句现在不成立了：宿主对支持 steering 的 agent 会把这条消息**注入**
    // 正在跑的那一轮（_session/steering），不是第二个 prompt。用户的报障正是"任务进行中
    // 没法回车发送"。
    // 后半句仍然成立，所以**不支持的 agent 照旧不发** —— 但不再静默：refreshSteerHint 会在
    // 输入卡上方写明原因（"输入框里打了字却按回车没反应"是最容易让人以为程序坏了的那种）。
    if (state.running && !state.steering) { return; }
    // [CUSTOM- 有附件（图片/文件）时允许空文字发送；纯文字则要求非空。
    if ((!text || text.trim().length === 0) && state.attachments.length === 0) { return; }

    if (state.draft) {
      // [CUSTOM- A draft has no session yet, so the host creates it
      // and THEN sends ('createDraftAndSend').
      //
      // **The textarea is deliberately NOT cleared here.** Creating the session
      // can fail (the agent will not start, the directory is gone), and in that
      // case both the draft tab and the typed text must survive. Clearing
      // happens on 'draftResolved'; on 'draftFailed' the text stays put.
      if (state.draftPending) { return; }
      state.draftPending = true;
      // [CUSTOM- 面板上立刻要有反应。建会话是**秒级到十几秒**的等待（真机：agent 侧
      // session/create 的 sdk-initialize 一步 0.7s/11.1s/13.2s），而这段时间里输入框的字故意留着
      // （058：失败时要保命）、placeholder 被内容挡着 ⇒ 不加这一句，屏幕上没有任何一处能看出
      // "已经在建了"（用户报的就是这个）。相位由状态卡渲染，收尾在 boot 的 draftResolved/draftFailed。
      if (NS.stateCard) { NS.stateCard.beginCreating(); }
      // [CUSTOM- 草稿上攒的附件随这条消息一起交上去（草稿还没有会话，宿主没法
      // 用 attachPath/attachImage 那种会话作用域的通道收它）。发送**不在这里清空**：这条消息
      // 可能失败（draftFailed），那时图片和文字都得留着 —— 与 textarea 的处理同一条规矩。
      var pending = draftFiles[state.draft.draftId] || [];
      var draftImages = [];
      var draftPaths = [];
      var draftPathMeta = [];
      for (var i = 0; i < pending.length; i++) {
        if (pending[i].kind === 'image') {
          draftImages.push({
            id: pending[i].id, name: pending[i].name,
            mimeType: pending[i].mimeType, dataUrl: pending[i].dataUrl,
          });
        } else {
          draftPaths.push(pending[i].path);
          // [CUSTOM- 与 paths 平行：目录引用要一路带到宿主（chip 图标 / 不可点击）。
          // [CUSTOM- 2026-11-17] 普通文件的**显示名与行区间**也必须带过去：草稿首条消息
          // 以前只传 kind，宿主据 meta 重建附件时就把"引用文件的一段"退化成整个文件
          // （用户报的"新建 Session 首条消息丢行区间"）。后续消息走 attachPath，那条路本来
          // 就带 name/lineStart/lineEnd，所以第二个消息正常。
          var pathMeta = {};
          if (pending[i].kind === 'folder') {
            // 目录引用与 attachPath 的目录分支保持同一形状（宿主自己取 basename 作显示名）。
            pathMeta.kind = 'folder';
          } else {
            if (pending[i].name) { pathMeta.name = pending[i].name; }
            if (pending[i].lineStart) {
              pathMeta.lineStart = pending[i].lineStart;
              pathMeta.lineEnd = pending[i].lineEnd || pending[i].lineStart;
            }
          }
          draftPathMeta.push(pathMeta);
        }
      }
      var outbound = {
        type: 'createDraftAndSend',
        draftId: state.draft.draftId,
        cwd: state.draft.cwd || undefined,
        text: text,
        // [CUSTOM- The mode/model picked on this page travels with the message
        // that creates the session (there is nothing to configure until it exists).
        // Read at SEND time, not at press time: a failed attempt keeps the draft, and the
        // retry must carry the selection as it is then, not as it was.
        configSelections: draftSelections(),
        images: draftImages,
        paths: draftPaths,
        // [CUSTOM- 与 paths 平行：目录引用标记（'Files or folders' → Add folders…）。
        pathMeta: draftPathMeta,
        // [CUSTOM- 草稿页显式勾选的额外根目录（additionalDirectories）。
        additionalDirectories: state.additionalDirectories
      };
      if (state.subagentModel) { outbound.subagentModel = state.subagentModel; }
      // [CUSTOM- 2026-12-08] 草稿页显式选了模型时，目标 agent 由**模型分组**决定：
      // · Agent default 模型 → 基础 agent（providerId 缺省）；
      // · 提供商模型 → 基础 agent + providerId。
      // 没选模型时沿用草稿初始 agent（可能是派生连接，来自 New Session in This Folder）。
      var chosenProvider = draftProviderId();
      var selected = selectedModelValue();
      if (selected !== null && state.baseAgentName) {
        outbound.agentName = state.baseAgentName;
      } else if (state.agentName) {
        outbound.agentName = state.agentName;
      }
      // [CUSTOM- 选中了某个提供商的模型时才带 providerId（不改变原有消息形状）。
      if (chosenProvider) { outbound.providerId = chosenProvider; }
      NS.bridge.post(outbound);
      // [CUSTOM- 回车立刻要看得见反应：文字先存进草稿表（失败时 failDraft 原样还原），
      // 输入框马上清空。建会话本身仍可能要等几秒（agent 侧 sdk-initialize），那段时间
      // 由状态卡的"建会话中"相位说明；不再把已发出的文字留在输入框里。
      if (input.value) { stashDraft(); persistDraftsSoon(); }
      input.value = '';
      hideSlash();
      autoGrow();
      refreshSendState();
      refreshSteerHint();
      refreshControls();
      return;
    }

    if (!state.sessionId) { return; }
    NS.bridge.post({ type: 'sendPrompt', sessionId: state.sessionId, text: text });
    input.value = '';
    // [CUSTOM- The draft is consumed by sending it.
    stashDraft();
    persistDraftsSoon();
    hideSlash();
    autoGrow();
    refreshSendState();
  }

  /**
   * [CUSTOM- 停止确认的显隐。
   *
   * 用户 2026-10-04 报：「Escape 不管触发停止还是关弹窗，都是不可逆的，需要先弹二次确认框」。
   * 事实核过：真正不可逆的只有**停止**（工具的调用会被掐断）；关菜单/浮层都能重开，表单抽屉的
   * Escape 也只是收起、打过的字全在 —— 所以只给"停止"加这一步，其余保持一键（多一步只是添堵）。
   *
   * 形态是**面板内一条**（#stopConfirm，在输入卡上方、同宽同中线），不是宿主模态框：不抢焦点、
   * 不遮住你要停的那个会话，而且它的高度会经 composer 的观察器进 --vac-composer-h，
   * 消息区照常让位（176 的重算也在）。
   */
  function showStopAsk(force) {
    // force：宿主 stopAsk（标题栏 Stop / 命令面板）路径。客户端的 state.running
    // 可能比宿主晚一拍；宿主已经确认在飞，就以宿主的判断为准。
    if ((!state.running && !force) || !stopConfirmEl || !stopConfirmEl.hidden) { return; }
    stopConfirmEl.hidden = false;
  }

  function hideStopAsk() {
    if (!stopConfirmEl || stopConfirmEl.hidden) { return; }
    stopConfirmEl.hidden = true;
  }

  /**
   * [CUSTOM- "按了回车却什么都没发生"的说明条。
   *
   * 判据要求**三件事同时成立**：轮次在跑、这个 agent 不支持 steering、而输入框里确实有东西
   * 想发（有文字或有附件）。少了最后一条它就会在每一次长轮次里无缘无故地常驻 —— 而它要说的
   * 恰恰是"你手上这条消息发不出去"。
   */
  function refreshSteerHint() {
    if (!steerHintEl) { return; }
    var hasText = !!(input.value && input.value.trim().length > 0) || state.attachments.length > 0;
    steerHintEl.hidden = !(state.running && !state.steering && hasText && !isSideCommand(input.value));
  }

  function cancel() {
    if (!state.sessionId) { return; }
    NS.bridge.post({ type: 'cancelTurn', sessionId: state.sessionId });
  }

  function onKeyDown(event) {
    // [CUSTOM- 2026-10-29：输入法合成期间（isComposing）的按键交给 IME，
    // 尤其是中文输入法里 Esc 取消候选 / Enter 确认候选，不能被当成停止/发送。
    if (event.isComposing) { return; }
    if (slashPopup && !slashPopup.hidden) {
      if (event.key === 'ArrowDown') { event.preventDefault(); moveSlash(1); return; }
      if (event.key === 'ArrowUp') { event.preventDefault(); moveSlash(-1); return; }
      if (event.key === 'Tab' || event.key === 'Enter') {
        event.preventDefault();
        acceptSlash();
        return;
      }
      if (event.key === 'Escape') { event.preventDefault(); hideSlash(); return; }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      // [CUSTOM- 发送快捷键可配（设置面板）：Enter 或 Ctrl/Cmd+Enter。
      // 另一种组合不拦截，交给 textarea 插入换行；Shift+Enter 始终是换行。
      var chord = event.ctrlKey === true || event.metaKey === true;
      if (state.sendKey === 'ctrlEnter' ? !chord : chord) { return; }
      event.preventDefault();
      // [CUSTOM- 回车**只发送，绝不停止**。
      //
      // 用户 2026-10-04 报："输入框消息发出之后，再按一次 Enter 会触发停止"。根因是回车与
      // Send/Stop 按钮共用一条路由（state.running ? cancel() : send()）—— 而发完消息后
      // 光标还在输入框里、手也还在键盘上，第二次回车就把**整轮**停掉了。
      // 现在只调 send()：它自己守着两件事（跑着不发、空内容且无附件不发），于是"跑着按回车"
      // 变成一个安全的空操作。停止是**显式动作**：Send/Stop 按钮（title/aria 就是 "Stop"）
      // 或者 Escape —— 不该跟"发消息"共用同一个键。
      send();
      return;
    }
  }

  /**
   * [CUSTOM- 2026-10-29：Escape 的停止确认从"输入框 keydown"提升到 document。
   *
   * 之前只有 #promptInput 有焦点时才会出 #stopConfirm；而 VS Code 的 escape keybinding
   * 会直接执行 vac.cancelTurn（绕过确认）。keybinding 已删除，这里统一处理：
   * 先让浮层/菜单吃掉 Escape，剩下的才是"停止这一轮"。
   *
   * 必须是 **bubble** 阶段 + defaultPrevented 守卫：设置面板在同一个 document 节点上
   * 先注册并 preventDefault；capture 阶段则会抢在所有浮层前面，反而关不掉它们。
   * 调用点固定在 boot.init() 末尾（settingsPanel.init 之后）。
   */
  function installGlobalEscape() {
    if (globalEscapeInstalled || !document.addEventListener) { return; }
    globalEscapeInstalled = true;
    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) { return; }
      // 1) 斜杠命令弹层：与输入框里的 Escape 同一语义。
      if (slashPopup && !slashPopup.hidden) {
        event.preventDefault();
        hideSlash();
        return;
      }
      // 2) 任意 picker 菜单 / '+' 菜单：先关它们，绝不在关菜单时弹停止确认。
      var openMenus = pickersEl && pickersEl.querySelectorAll
        ? pickersEl.querySelectorAll('.picker-menu.open') : [];
      var addOpen = !!(addMenu && addMenu.className.indexOf('open') !== -1);
      if ((openMenus && openMenus.length > 0) || addOpen) {
        event.preventDefault();
        closeMenus();
        closeAddMenu();
        return;
      }
      // 3) 只有轮次在跑时才问"要不要停"；再按一次收起（不停止）。
      if (!state.running) { return; }
      event.preventDefault();
      if (stopConfirmEl && !stopConfirmEl.hidden) { hideStopAsk(); } else { showStopAsk(); }
    });
  }

  /** Grow the textarea with its content, between sane bounds. */
  function autoGrow() {
    input.style.height = 'auto';
    // [CUSTOM- 下限从 60px 放开：默认就占**两行**，随内容长高。
    // 空内容 / JS 未跑时的保底高度交给 CSS 的 min-height（.prompt-input）；
    // 上限仍是 320，而"面板再高也不许超过屏幕 38%"那条由 CSS 的 max-height 夹 ——
    // 两者同时存在时浏览器取小的那个，所以这里不需要知道视口有多高。
    var next = Math.min(320, input.scrollHeight);
    input.style.height = next + 'px';
  }

  /**
   * [CUSTOM- 把底栏**此刻的高度**写给 CSS（--vac-composer-h）。
   *
   * 底栏是绝对定位、浮在消息之上的（styles.ts 的 .composer），占位得靠留白补回来：
   * #messages 的 padding-bottom 与 #jumpToLatest 的 bottom 都用这个变量。高度随输入框在
   * 1 行与多行之间变化，所以只能量 —— 用 ResizeObserver 观察底栏本身，而不是去列"哪些事件
   * 会改变它的高度"（pitfall #27：那种清单必然落后）。
   */
  function watchHeight() {
    var composerEl = NS.dom.qs('composer');
    // 桩 DOM（src/test/chat-client.test.ts）没有 #composer，它的 body.style 也没有
    // setProperty ⇒ 判空跳过，别让这条新代码把客户端逻辑测试打红。
    if (!composerEl || !document.body || !document.body.style || !document.body.style.setProperty) { return; }
    function apply() {
      var height = composerEl.offsetHeight;
      document.body.style.setProperty('--vac-composer-h', height + 'px');
      // [CUSTOM- 高度变了就进滚动诊断（这条链是这个 bug 的第一嫌疑）。
      if (NS.scroll && NS.scroll.noteGeometry) { NS.scroll.noteGeometry('composer', height); }
      // [CUSTOM- 留白变了 ⇒ 视口判定要跟着重算（scroll 事件不会来，见 scroll.ts 的 reflow）。
      if (NS.scroll && NS.scroll.reflowNow) { NS.scroll.reflowNow(); }
    }
    applyHeight = apply;
    apply();
    if (typeof window.ResizeObserver === 'function') {
      var observer = new window.ResizeObserver(apply);
      observer.observe(composerEl);
    } else {
      // 与 rail.ts 的 onResize 同一个态度：没有 ResizeObserver 时说一声，而不是静默错位。
      // （resize 兜底由下面那条统一的监听负责，这里只出声。）
      console.warn('[vac] ResizeObserver unavailable: the composer will not make room when it grows');
    }
    // [CUSTOM- 观测器在「文档没在渲染」的时段不可靠：2026-10-09 的真机实验里，
    // display:none 循环（hide → show）只收到过初始那一次回调 —— hide 和恢复都不报（pitfalls #62）。
    // 而这段留白是**承重**的（变量停在 0 时，贴底 = 内容末尾被输入卡压住、还滚不动），
    // 不能押在回调上：文档重新可见 / 窗口尺寸变化时自己再量一次。apply 幂等（值没变时
    // noteGeometry 去重、setProperty 同值、reflowNow 只在贴底时写一次 scrollTop）。
    if (document.addEventListener) {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState && document.visibilityState !== 'visible') { return; }
        apply();
      });
    }
    if (window.addEventListener) { window.addEventListener('resize', apply); }
  }
  // [CUSTOM- 给 scroll.ts 的「尾巴被输入卡压住」自愈用的重测出口（见那里的
  // healIfTailCovered）—— 判据在滚动侧（用户看得见的结果），重新落地的动作在这里（唯一写者）。
  var applyHeight = null;

  // --- Add menu () ----------------------------------------
  // 输入栏 '+' 菜单：一级「工作区目录 / 文件或文件夹」，二级「返回 + 目录列表 + Browse」。
  // 额外根目录（additionalDirectories）草稿页可编辑、已有会话只读；真相在 boot 的 draft 对象上。

  function closeAddMenu() {
    if (addMenu) { addMenu.className = 'picker-menu'; }
    addMenuLevel = 0;
  }

  function setDirectoryChoices(message) {
    state.workspaceFolders = (message && message.workspaceFolders) || [];
  }

  function toggleAdditionalDirectory(path) {
    var list = state.additionalDirectories.slice();
    var idx = list.indexOf(path);
    if (idx >= 0) { list.splice(idx, 1); } else { list.push(path); }
    if (state.draft) { NS.draft.setAdditionalDirectories(state.draft.draftId, list); }
  }

  function setPickedDirectory(path) {
    if (!path) { return; }
    var list = state.additionalDirectories.slice();
    if (list.indexOf(path) < 0) { list.push(path); }
    if (state.draft) { NS.draft.setAdditionalDirectories(state.draft.draftId, list); }
  }

  // [CUSTOM- 'Files or folders' 的选择器结果：草稿页本地攒、会话页走 attachPath。
  // kind === 'folders' 时这些路径是目录，chip 换成文件夹图标且不可点击打开。
  function setPickedFiles(paths, kind) {
    if (!paths || paths.length === 0) { return; }
    var folder = kind === 'folders';
    if (state.draft) {
      addDraftPaths(paths, undefined, undefined, folder ? 'folder' : 'file');
    } else if (state.sessionId) {
      var message = { type: 'attachPath', sessionId: state.sessionId, paths: paths };
      if (folder) {
        var meta = [];
        for (var i = 0; i < paths.length; i++) { meta.push({ kind: 'folder' }); }
        message.meta = meta;
      }
      NS.bridge.post(message);
    }
  }

  function setAdditionalDirectories(list) {
    state.additionalDirectories = list || [];
    renderAdditionalDirectories();
    if (addMenu && addMenu.className.indexOf('open') !== -1 && addMenuLevel === 1) { renderAddMenu(); }
  }

  function renderAdditionalDirectories() {
    if (!additionalDirectoriesEl) { return; }
    NS.dom.clear(additionalDirectoriesEl);
    var list = state.additionalDirectories || [];
    for (var i = 0; i < list.length; i++) {
      (function (path) {
        var chip = NS.dom.el('span', 'attachment');
        var icon = NS.icons.icon('folder', 'chip-icon');
        if (icon) { chip.appendChild(icon); }
        chip.appendChild(NS.dom.el('span', 'attachment-name', basenameOf(path)));
        chip.title = path;
        if (!state.addDirectoriesReadonly) {
          var remove = NS.dom.el('button', 'attachment-x', '\\u00d7');
          remove.title = 'Remove directory';
          remove.addEventListener('click', function () { toggleAdditionalDirectory(path); });
          chip.appendChild(remove);
        }
        additionalDirectoriesEl.appendChild(chip);
      })(list[i]);
    }
    additionalDirectoriesEl.hidden = list.length === 0;
    // [CUSTOM- '+' 现在是复合入口（还有 Files or folders），所以**不再**按会话隐藏；
    // 「Workspace directories」在已有会话里灰置（见 renderAddMenu），Files or folders 照常可用。
  }

  /** 一级菜单项：图标 + 文字。 */
  function addMenuItem(action, iconKind, label) {
    var item = NS.dom.el('button', 'picker-item');
    item.type = 'button';
    item.setAttribute('data-add-action', action);
    var icon = NS.icons.icon(iconKind, 'chip-icon');
    if (icon) { item.appendChild(icon); }
    item.appendChild(NS.dom.el('span', 'add-menu-label', label));
    return item;
  }

  /** 'Files or folders' 二级菜单项：选择器类型（files / folders）。 */
  function addMenuPick(kind, iconKind, label) {
    var item = NS.dom.el('button', 'picker-item');
    item.type = 'button';
    item.setAttribute('data-add-pick', kind);
    var icon = NS.icons.icon(iconKind, 'chip-icon');
    if (icon) { item.appendChild(icon); }
    item.appendChild(NS.dom.el('span', 'add-menu-label', label));
    return item;
  }

  function renderAddMenu() {
    if (!addMenu) { return; }
    NS.dom.clear(addMenu);
    if (addMenuLevel === 0) {
      // [CUSTOM- 已有会话里 additionalDirectories 已锁死不可改 ⇒ 灰置该项；
      // Files or folders（文件引用）任何阶段都能用，照常。
      var dirsItem = addMenuItem('directories', 'folder', 'Workspace directories');
      if (state.addDirectoriesReadonly) { dirsItem.disabled = true; }
      addMenu.appendChild(dirsItem);
      addMenu.appendChild(addMenuItem('files', 'document', 'Files or folders'));
      return;
    }
    if (addMenuLevel === 2) {
      // [CUSTOM- 文件与目录分两次选择：Windows 上同时置 canSelectFiles / canSelectFolders
      // 会让系统对话框只按目录处理（文件选不了）。
      var pickBack = NS.dom.el('button', 'picker-item');
      pickBack.type = 'button';
      pickBack.setAttribute('data-add-dir', '__back__');
      pickBack.appendChild(NS.dom.el('span', 'add-menu-label', '← Back'));
      addMenu.appendChild(pickBack);
      addMenu.appendChild(addMenuPick('files', 'document', 'Add files…'));
      addMenu.appendChild(addMenuPick('folders', 'folder', 'Add folders…'));
      return;
    }
    // 二级：返回 + 目录列表 + Browse。
    var back = NS.dom.el('button', 'picker-item');
    back.type = 'button';
    back.setAttribute('data-add-dir', '__back__');
    back.appendChild(NS.dom.el('span', 'add-menu-label', '← Back'));
    addMenu.appendChild(back);
    var folders = state.workspaceFolders || [];
    var cwd = state.draft ? state.draft.cwd : null;
    var shown = 0;
    for (var i = 0; i < folders.length; i++) {
      if (cwd && folders[i] === cwd) { continue; }
      var item = NS.dom.el('button', 'picker-item' + (state.additionalDirectories.indexOf(folders[i]) >= 0 ? ' active' : ''));
      item.type = 'button';
      item.setAttribute('data-add-dir', folders[i]);
      var dirIcon = NS.icons.icon('folder', 'chip-icon');
      if (dirIcon) { item.appendChild(dirIcon); }
      item.appendChild(NS.dom.el('span', 'add-menu-label', basenameOf(folders[i])));
      item.title = folders[i];
      addMenu.appendChild(item);
      shown++;
    }
    if (shown === 0) {
      addMenu.appendChild(NS.dom.el('div', 'picker-group', 'No workspace folders'));
    }
    var browse = NS.dom.el('button', 'picker-item');
    browse.type = 'button';
    browse.setAttribute('data-add-dir', '__browse__');
    var browseIcon = NS.icons.icon('folder', 'chip-icon');
    if (browseIcon) { browse.appendChild(browseIcon); }
    browse.appendChild(NS.dom.el('span', 'add-menu-label', 'Browse…'));
    addMenu.appendChild(browse);
  }

  // --- Slash commands ------------------------------------------------------

  /**
   * [CUSTOM- 命令 token 的结束位置：第一行里第一个空白（空格 / Tab）处。
   * 命令只由 '/' 到第一个空白之间那段决定；**空白之后是正文/参数，不参与过滤**
   * （2026-11-16 用户要求：光标右侧已有文字时不该把命令列表搅乱）。
   */
  function commandTokenEnd(line) {
    for (var i = 1; i < line.length; i++) {
      var code = line.charCodeAt(i);
      if (code === 32 || code === 9) { return i; }
    }
    return line.length;
  }

  function currentQuery() {
    var value = input.value;
    if (value.length === 0 || value.charAt(0) !== '/') { return null; }
    // [CUSTOM- 只看第一行：输入框可以是多行草稿，命令永远写在第一行的行首。
    // 以前拿整段 value 判"有没有空格"，只要下面几行里有一个空格，面板就永远弹不出来
    // （用户 2026-11-12 报的就是这个）。
    var lineEnd = value.indexOf('\\n');
    var firstLine = lineEnd === -1 ? value : value.slice(0, lineEnd);
    // 光标不在第一行（用户接着写正文）时不弹。
    var caret = input.selectionStart;
    if (typeof caret === 'number' && caret > 0 && value.slice(0, caret).indexOf('\\n') !== -1) {
      return null;
    }
    // [CUSTOM- 2026-11-16] 命令 token 以空白为界。空白之后的文字（参数 / 旧正文）
    // 不再参与过滤；光标已经越过 token 进入参数区时才收起列表。
    var tokenEnd = commandTokenEnd(firstLine);
    if (typeof caret === 'number' && caret > tokenEnd) { return null; }
    // 刚在第一行行首敲下 '/'：先给全部命令，别拿后面的旧文字当过滤词。
    if (typeof caret === 'number' && caret === 1) { return ''; }
    // 只取光标左侧的 token 部分：右侧同一 token 里的字符是"待保留的旧文字"。
    var end = typeof caret === 'number' ? Math.min(caret, tokenEnd) : tokenEnd;
    return firstLine.slice(1, end).toLowerCase();
  }

  function updateSlashPopup() {
    autoGrow();
    var query = state.slashFromButton ? state.slashSearch : currentQuery();
    var commands = commandList();
    if (query === null || commands.length === 0) { hideSlash(); return; }

    var needle = String(query || '').trim().toLowerCase();
    var matches = [];
    for (var i = 0; i < commands.length; i++) {
      var cmd = commands[i];
      var hit = state.slashFromButton
        ? NS.dom.textMatches(needle, [cmd.name, cmd.description, cmd.inputHint])
        : (needle.length === 0 || String(cmd.name).toLowerCase().indexOf(needle) === 0);
      if (hit) { matches.push(cmd); }
    }
    if (matches.length === 0 && !state.slashFromButton) { hideSlash(); return; }

    matches = orderedSlashMatches(matches, needle);
    state.slashMatches = matches;
    // [CUSTOM- 2026-12-06] 过滤条件一变就选第一条匹配项：否则上一次的选中索引会
    // 停在列表中间（用户报"搜索后没有自动选中"）。
    state.slashIndex = 0;
    renderSlash();
  }

  function onSlashSearchInput() {
    state.slashSearch = slashSearch ? slashSearch.value : '';
    updateSlashPopup();
  }

  function onSlashSearchKeyDown(event) {
    if (event.isComposing) { return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); moveSlash(1); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); moveSlash(-1); return; }
    if (event.key === 'Tab' || event.key === 'Enter') {
      event.preventDefault();
      acceptSlash();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      hideSlash();
      input.focus();
      return;
    }
  }

  /** [CUSTOM- 2026-12-03] Skill commands render after plain commands (the Claude list
   *  groups them under "Skills"); the order must match the keyboard selection index.
   *  [CUSTOM- 2026-12-06] 搜索时名称命中优先于描述命中：输入 verify 时 /verify
   *  排在只靠 description 命中的 /deep-research 前面。 */
  function orderedSlashMatches(matches, needle) {
    var query = String(needle || '').toLowerCase();
    var plain = [];
    var skills = [];
    for (var i = 0; i < matches.length; i++) {
      var cmd = matches[i];
      var name = String(cmd && cmd.name || '').toLowerCase();
      var rank = !query ? 0 : (name.indexOf(query) === 0 ? 0 : (name.indexOf(query) !== -1 ? 1 : 2));
      var entry = { cmd: cmd, rank: rank, order: i };
      if (cmd && cmd.kind === 'skill') { skills.push(entry); }
      else { plain.push(entry); }
    }
    function byRank(a, b) { return a.rank - b.rank || a.order - b.order; }
    plain.sort(byRank);
    skills.sort(byRank);
    var ordered = [];
    for (var p = 0; p < plain.length; p++) { ordered.push(plain[p].cmd); }
    for (var s = 0; s < skills.length; s++) { ordered.push(skills[s].cmd); }
    return ordered;
  }

  function renderSlash() {
    if (!slashPopup || !slashList) { return; }
    if (slashSearch) { slashSearch.hidden = !state.slashFromButton; }
    NS.dom.clear(slashList);
    if (state.slashMatches.length === 0) {
      slashList.appendChild(NS.dom.el('div', 'slash-empty', 'No matching commands'));
      slashPopup.hidden = false;
      return;
    }
    var lastGroup = null;
    for (var i = 0; i < state.slashMatches.length; i++) {
      var cmd = state.slashMatches[i];
      var isSkill = cmd.kind === 'skill';
      var groupLabel = isSkill ? 'Skills' : 'Commands';
      if (groupLabel !== lastGroup) {
        var groupEl = NS.dom.el('div', 'slash-group', groupLabel);
        groupEl.setAttribute('role', 'presentation');
        slashList.appendChild(groupEl);
        lastGroup = groupLabel;
      }
      // [CUSTOM- A real <button>: the popup was mouse-only before.
      var item = NS.dom.el('button', 'slash-item' + (i === state.slashIndex ? ' active' : ''));
      item.type = 'button';
      item.setAttribute('role', 'option');
      var iconWrap = NS.dom.el('span', 'slash-icon');
      var glyph = NS.icons && NS.icons.icon
        ? NS.icons.icon(isSkill ? 'sparkle' : 'command', 'slash-icon-glyph') : null;
      if (glyph) { iconWrap.appendChild(glyph); }
      item.appendChild(iconWrap);
      item.appendChild(NS.dom.el('span', 'slash-name', '/' + cmd.name));
      var desc = cmd.description || cmd.inputHint || '';
      if (desc) { item.appendChild(NS.dom.el('span', 'slash-desc', desc)); }
      bindSlashItem(item, i);
      slashList.appendChild(item);
    }
    slashPopup.hidden = false;
  }

  function bindSlashItem(item, index) {
    // [CUSTOM- 2026-12-02 悬停只改 active 类，**不重建列表**。此前 mouseenter 调
    // renderSlash() 会把刚悬停的按钮摘掉再换一个新的：鼠标在同一个位置按下时，点击的
    // mousedown / mouseup 落在两个不同节点上，click 不会派发到条目上 ——
    // 用户看到的就是"点了没反应"。
    item.addEventListener('mouseenter', function () { setSlashIndex(index); });
    item.addEventListener('click', function (event) {
      event.preventDefault();
      state.slashIndex = index;
      acceptSlash();
    });
  }

  /** Mark one row active in place (no DOM rebuild: the row must survive a click). */
  function setSlashIndex(index) {
    state.slashIndex = index;
    var items = slashPopup && slashPopup.querySelectorAll
      ? slashPopup.querySelectorAll('.slash-item') : [];
    for (var i = 0; i < items.length; i++) {
      items[i].className = 'slash-item' + (i === index ? ' active' : '');
    }
  }

  function moveSlash(delta) {
    var count = state.slashMatches.length;
    if (count === 0) { return; }
    setSlashIndex((state.slashIndex + delta + count) % count);
  }

  /** [CUSTOM- 2026-12-06] Insert at a caret/selection without touching the rest. */
  function insertSlashAt(insertion, start, end) {
    var value = input.value;
    if (typeof start !== 'number' || start < 0) { start = value.length; }
    if (typeof end !== 'number' || end < start) { end = start; }
    start = Math.min(start, value.length);
    end = Math.min(end, value.length);
    var before = value.slice(0, start);
    var after = value.slice(end);
    var leading = '';
    if (before.length > 0) {
      var last = before.charCodeAt(before.length - 1);
      if (last !== 32 && last !== 9 && last !== 10 && last !== 13) { leading = ' '; }
    }
    var inserted = leading + insertion;
    input.value = before + inserted + after;
    var caret = before.length + inserted.length;
    if (input.setSelectionRange) { input.setSelectionRange(caret, caret); }
  }

  function acceptSlash() {
    var cmd = state.slashMatches[state.slashIndex];
    if (!cmd) {
      if (!state.slashFromButton) { hideSlash(); }
      return;
    }
    // [CUSTOM- 只替换第一行的**命令 token**：面板允许在"第一行是 /query、后面还有文字/
    // 多行草稿"时弹出（见 currentQuery），整行覆盖会把同一行右侧与下面几行一起丢掉。
    // [CUSTOM- 2026-11-16] token 以第一个空白为界：空白后的参数/正文原样保留
    // （insertion 自带一个空格，所以从 tail 里去掉一个分隔空白，避免出现双空格）。
    // [CUSTOM- 2026-12-06] 由 '/' 按钮打开时没有 /query 可替换：恢复到打开前记下的
    // 光标/选区，在中间插入，绝不清空已有正文。
    var value = input.value;
    var insertion = '/' + cmd.name + ' ';
    if (state.slashFromButton) {
      var anchor = state.slashAnchor;
      var start = anchor && typeof anchor.start === 'number' ? anchor.start : input.selectionStart;
      var end = anchor && typeof anchor.end === 'number' ? anchor.end : input.selectionEnd;
      insertSlashAt(insertion, start, end);
    } else if (value.charAt(0) === '/') {
      var lineEnd = value.indexOf('\\n');
      var firstLine = lineEnd === -1 ? value : value.slice(0, lineEnd);
      var restLines = lineEnd === -1 ? '' : value.slice(lineEnd);
      var tokenEnd = commandTokenEnd(firstLine);
      var tail = firstLine.slice(tokenEnd);
      var first = tail.charCodeAt(0);
      if (first === 32 || first === 9) { tail = tail.slice(1); }
      input.value = insertion + tail + restLines;
      if (input.setSelectionRange) { input.setSelectionRange(insertion.length, insertion.length); }
    } else {
      insertSlashAt(insertion, input.selectionStart, input.selectionEnd);
    }
    stashDraft();
    persistDraftsSoon();
    hideSlash();
    input.focus();
    autoGrow();
    refreshSendState();
  }

  function hideSlash() {
    if (slashPopup) { slashPopup.hidden = true; }
    if (slashSearch) { slashSearch.value = ''; slashSearch.hidden = true; }
    state.slashMatches = [];
    state.slashIndex = 0;
    state.slashFromButton = false;
    state.slashAnchor = null;
    state.slashSearch = '';
  }

  /**
   * [CUSTOM- '/' 按钮：打开命令列表，但**不往输入框里写 '/'**（用户要求）——
   * 记下当前光标/选区并聚焦搜索框；选中的命令才由 acceptSlash 插回原位。
   */
  function openSlash() {
    if (!input || input.disabled) { return; }
    var commands = commandList();
    if (commands.length === 0) { return; }
    state.slashFromButton = true;
    state.slashAnchor = {
      start: typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length,
      end: typeof input.selectionEnd === 'number' ? input.selectionEnd : input.value.length,
    };
    state.slashSearch = '';
    if (slashSearch) { slashSearch.value = ''; slashSearch.hidden = false; }
    state.slashMatches = orderedSlashMatches(commands);
    state.slashIndex = 0;
    renderSlash();
    if (slashSearch && slashSearch.focus) { slashSearch.focus(); }
  }

  // --- Config pickers ------------------------------------------------------

  function closeMenus() {
    var menus = pickersEl.querySelectorAll('.picker-menu');
    for (var i = 0; i < menus.length; i++) { menus[i].className = 'picker-menu'; }
  }

  function optionLabel(option) {
    var value = option.currentValue;
    if (option.type === 'boolean') { return value ? 'On' : 'Off'; }
    // [CUSTOM- 自定义模型：agent 经 '_meta.extraModels' 注入后把模型列为**裸 id**，
    // currentValue 命中自定义 modelId 时显示配置的 name，否则落到 agent 候选（找不到再回退裸值）。
    if (option.category === 'model') {
      // [CUSTOM- 提供商模型显示成 "(Provider) 模型名"（草稿页的值带提供商前缀；
      // 提供商会话里是裸 id + meta 里的提供商）。
      var providerHit = providerModelName(value);
      if (providerHit !== null) { return providerHit; }
      // 提供商会话：无论别名表里有没有这条，都带上提供商前缀（名字缺失时退回 id）——
      // 否则会显示成 Agent default 那组里的别名，看起来像"选错了供应商"。
      // [CUSTOM- 2026-12-08] 草稿页：选了模型时以**选择**为准（Agent default 模型不带前缀，
      // 提供商模型带前缀）；还没选时沿用草稿初始 agent 的提供商。
      var selected = state.draft ? selectedModelValue() : null;
      var providerId = state.draft
        ? (selected !== null ? draftProviderId() : state.draftProviderId)
        : state.providerId;
      if (providerId) {
        var providerName = state.draft
          ? (selected !== null ? providerNameOf(providerId) : (state.draftProviderName || providerId))
          : (state.providerName || providerId);
        var ownName = customModelName(value);
        return '(' + providerName + ') '
          + (ownName !== null ? ownName : String(value));
      }
      var customName = customModelName(value);
      if (customName !== null) { return customName; }
    }
    var options = option.options || [];
    for (var i = 0; i < options.length; i++) {
      var entry = options[i];
      if (entry && entry.options) {
        for (var j = 0; j < entry.options.length; j++) {
          if (entry.options[j].value === value) { return entry.options[j].name; }
        }
      } else if (entry && entry.value === value) {
        return entry.name;
      }
    }
    return String(value);
  }

  // [CUSTOM- 自定义模型的显示名（按 modelId 查）；没命中返回 null。
  function customModelOf(modelId) {
    var custom = state.customModels || [];
    for (var i = 0; i < custom.length; i++) {
      if (String(custom[i].modelId) === String(modelId)) { return custom[i]; }
    }
    // [CUSTOM- 2026-12-08] 提供商会话 / 草稿的「Agent default」分组用 defaultCustomModels。
    var defaults = state.defaultCustomModels || [];
    for (var j = 0; j < defaults.length; j++) {
      if (String(defaults[j].modelId) === String(modelId)) { return defaults[j]; }
    }
    return null;
  }

  function customModelName(modelId) {
    var custom = customModelOf(modelId);
    return custom ? (custom.name || custom.modelId) : null;
  }

  // [CUSTOM- 提供商模型（值 'vac-provider:<providerId>:<modelId>'）的显示名；没命中返回 null。
  function providerModelName(value) {
    if (!NS.modelOrder || !NS.modelOrder.providerModelOf) { return null; }
    var hit = NS.modelOrder.providerModelOf(state.modelProviders, value);
    if (!hit) { return null; }
    var label = hit.model.name || hit.model.modelId;
    var providerName = hit.provider.name || hit.provider.id;
    return providerName ? '(' + providerName + ') ' + label : label;
  }

  function providerModelInfo(value) {
    if (!NS.modelOrder || !NS.modelOrder.providerModelOf) { return null; }
    return NS.modelOrder.providerModelOf(state.modelProviders, value);
  }

  // [CUSTOM- 四个选择器的按钮图标（2026-10-27）：返回 icons.ts 里的形状名。
  // 含义不清的字符字形已退役（闪电 / 菱形 / 省略号 / 齿轮）。
  function iconFor(category) {
    if (category === 'mode') { return 'mode'; }
    if (category === 'model') { return 'model'; }
    if (category === 'thought_level') { return 'effort'; }
    return 'settings';
  }

  function renderPickers() {
    // [CUSTOM- 2026-11-10] #configPickers 里除了选择器还挂着底栏的 Agent map 徽标
    // （必须在模型选择器右侧）。重建时保留这些非 .picker 子节点，稍后原样插回去。
    var extras = [];
    for (var j = 0; j < pickersEl.childNodes.length; j++) {
      var child = pickersEl.childNodes[j];
      if (child.nodeType === 1 && !child.classList.contains('picker')) { extras.push(child); }
    }
    NS.dom.clear(pickersEl);
    var options = state.configOptions || [];
    var mode = null;
    var modelPicker = null;
    var lastLeft = null;
    for (var i = 0; i < options.length; i++) {
      var option = options[i];
      if (option.type !== 'select' && option.type !== 'boolean') { continue; }
      // [CUSTOM- 2026-10-29：mode 放到最后 append —— 视觉上靠右（紧挨上下文进度），
      // DOM 顺序与视觉/Tab 顺序一致。模型/Effort 保持 agent 给的顺序留在左侧。
      if (option.category === 'mode') { mode = option; continue; }
      var picker = buildPicker(option);
      pickersEl.appendChild(picker);
      lastLeft = picker;
      if (option.category === 'model') { modelPicker = lastLeft; }
    }
    // [CUSTOM- 子代理模型选择器紧跟主模型选择器；随后是 Agent map 徽标。
    var subagentPicker = state.subagentModelsSupported ? buildSubagentPicker() : null;
    var insertAt = pickersEl.childNodes.length;
    if (modelPicker) {
      for (var m = 0; m < insertAt; m++) {
        if (pickersEl.childNodes[m] === modelPicker) { insertAt = m + 1; break; }
      }
    }
    if (subagentPicker) {
      pickersEl.insertBefore(subagentPicker, pickersEl.childNodes[insertAt] || null);
      insertAt++;
    }
    for (var k = 0; k < extras.length; k++) {
      pickersEl.insertBefore(extras[k], pickersEl.childNodes[insertAt] || null);
      insertAt++;
    }
    if (mode) { pickersEl.appendChild(buildPicker(mode)); }
  }

  /** [CUSTOM- 当前主模型所在连接（提供商 id 或 null=Agent default）。 */
  function subagentProviderId() {
    if (!state.draft) { return state.providerId || null; }
    var selected = selectedModelValue();
    if (selected !== null) {
      var hit = providerModelInfo(selected);
      return hit ? String(hit.provider.id) : null;
    }
    return state.draftProviderId || null;
  }

  /** [CUSTOM- 子代理模型候选：与主代理模型选择器「当前连接」那一段的规则一致。 */
  function subagentConnectionItems(providerId) {
    var out = [];
    if (providerId) {
      var providers = state.modelProviders || [];
      var provider = null;
      for (var i = 0; i < providers.length; i++) {
        if (providers[i] && String(providers[i].id) === String(providerId)) { provider = providers[i]; break; }
      }
      var models = provider && provider.models && provider.models.length ? provider.models
        : (state.providerId && String(state.providerId) === String(providerId) ? (state.customModels || []) : []);
      for (var j = 0; j < models.length; j++) {
        var model = models[j];
        if (!model || !model.modelId) { continue; }
        out.push({ value: String(model.modelId), name: model.name || model.modelId, description: model.description || '' });
      }
      return { providerId: providerId, providerName: (provider && (provider.name || provider.id)) || state.providerName || providerId, items: out };
    }
    var option = null;
    var options = state.configOptions || [];
    for (var k = 0; k < options.length; k++) {
      if (options[k] && options[k].category === 'model') { option = options[k]; break; }
    }
    if (option) {
      var items = agentDefaultItems(option);
      for (var a = 0; a < items.length; a++) {
        if (!items[a] || items[a].value === undefined) { continue; }
        out.push({ value: String(items[a].value), name: items[a].name || String(items[a].value), description: items[a].description || '' });
      }
    } else {
      var custom = state.customModels || [];
      for (var b = 0; b < custom.length; b++) {
        if (!custom[b] || !custom[b].modelId) { continue; }
        out.push({ value: String(custom[b].modelId), name: custom[b].name || custom[b].modelId, description: custom[b].description || '' });
      }
    }
    return { providerId: null, providerName: 'Agent default', items: out };
  }

  function subagentModelLabel(value, items) {
    if (!value) { return 'Same as main'; }
    for (var i = 0; i < items.length; i++) {
      if (items[i].value === String(value)) { return items[i].name; }
    }
    var custom = customModelName(value);
    if (custom !== null) { return custom; }
    return String(value);
  }

  function buildSubagentPicker() {
    var wrap = NS.dom.el('div', 'picker');
    wrap.setAttribute('data-category', 'subagent');
    var btn = NS.dom.el('button', 'picker-btn');
    btn.type = 'button';
    var conn = subagentConnectionItems(subagentProviderId());
    // [CUSTOM- 默认态压缩成 Main（title 仍说明 Same as main agent），给底栏让出宽度。
    var label = state.subagentModel ? subagentModelLabel(state.subagentModel, conn.items) : 'Main';
    btn.title = 'Sub Agent: ' + (state.subagentModel ? label : 'Same as main agent');
    var glyph = NS.icons && NS.icons.icon ? NS.icons.icon('subagent', 'picker-icon') : null;
    if (glyph) { btn.appendChild(glyph); }
    btn.appendChild(NS.dom.el('span', 'picker-label', label));
    wrap.appendChild(btn);
    var menu = NS.dom.el('div', 'picker-menu');
    wrap.appendChild(menu);
    btn.addEventListener('click', function (event) {
      event.stopPropagation();
      var wasOpen = menu.className.indexOf('open') !== -1;
      closeMenus();
      if (!wasOpen) {
        menu.className = 'picker-menu open';
        renderSubagentMenu(menu);
      }
    });
    return wrap;
  }

  function subagentChoiceItem(menu, value, label, description, active) {
    var item = NS.dom.el('button', 'picker-item' + (active ? ' active' : ''), '');
    item.type = 'button';
    var body = NS.dom.el('span', 'picker-item-body');
    body.appendChild(NS.dom.el('span', 'picker-item-label', label));
    if (description) {
      body.appendChild(NS.dom.el('span', 'picker-item-desc', description));
      item.title = description;
    }
    item.appendChild(body);
    if (active) {
      var check = NS.icons && NS.icons.icon ? NS.icons.icon('check', 'picker-check') : null;
      if (check) { item.appendChild(check); }
    }
    item.setAttribute('aria-pressed', active ? 'true' : 'false');
    item.addEventListener('click', function (event) {
      event.stopPropagation();
      closeMenus();
      var next = value || null;
      state.subagentModel = next;
      if (state.draft) {
        state.draft.subagentModel = next;
        renderPickers();
        return;
      }
      renderPickers();
      NS.bridge.post({
        type: 'setSubagentModel',
        sessionId: state.sessionId,
        modelId: next
      });
    });
    return item;
  }

  function renderSubagentMenu(menu) {
    NS.dom.clear(menu);
    menu.appendChild(NS.dom.el('div', 'picker-title', 'Sub Agent'));
    menu.appendChild(markGroupItem(subagentChoiceItem(menu, '', 'Same as main',
      'Sub-agents use the main model', !state.subagentModel)));
    var conn = subagentConnectionItems(subagentProviderId());
    providerGroupHeader(menu, conn.providerName, conn.providerId ? null : 'agent');
    if (conn.items.length === 0) {
      menu.appendChild(menuNote('No models are configured for this connection. Add them under Settings > Model providers.'));
      return;
    }
    for (var i = 0; i < conn.items.length; i++) {
      var entry = conn.items[i];
      var custom = customModelOf(entry.value);
      var name = custom && custom.name ? custom.name : entry.name;
      var desc = (custom && custom.description) || entry.description || '';
      menu.appendChild(markGroupItem(subagentChoiceItem(
        menu, entry.value, name, desc, String(state.subagentModel || '') === entry.value)));
    }
  }

  function buildPicker(option) {
    var wrap = NS.dom.el('div', 'picker');
    // 标记位给 styles.ts 用：mode picker 靠右对齐、菜单向左展开。
    wrap.setAttribute('data-category', String(option.category || ''));
    var btn = NS.dom.el('button', 'picker-btn');
    btn.type = 'button';
    // [CUSTOM- 草稿页的选择器不是"现有会话的设置"，而是"这条消息将要创建的那个
    // 会话的选择"——不说清楚，按钮上显示的值（来自该 agent 上一次会话）会被当成新会话已有的值。
    var label = optionLabel(option);
    var hint = option.description || option.name || option.id;
    // [CUSTOM- 模型名可能被省略号截断，tip 里始终给出完整名称（附上选项说明）。
    var tip = label && hint && hint !== label ? label + ' — ' + hint : (label || hint);
    btn.title = state.draft ? 'For the session this message creates: ' + tip : tip;
    var glyph = NS.icons && NS.icons.icon
      ? NS.icons.icon(iconFor(option.category), 'picker-icon')
      : null;
    if (glyph) { btn.appendChild(glyph); }
    btn.appendChild(NS.dom.el('span', 'picker-label', label));
    wrap.appendChild(btn);

    var menu = NS.dom.el('div', 'picker-menu');
    wrap.appendChild(menu);

    btn.addEventListener('click', function (event) {
      event.stopPropagation();
      var wasOpen = menu.className.indexOf('open') !== -1;
      closeMenus();
      if (!wasOpen) {
        menu.className = 'picker-menu open';
        renderMenu(menu, option);
      }
    });
    return wrap;
  }

  function renderMenu(menu, option) {
    NS.dom.clear(menu);
    // [CUSTOM- 菜单标题（选项名）：截图里那种「Modes / Select a model」的抬头，
    // 让读者知道这一列在选什么（按钮上只有一个值，没有名称）。
    if (option.name) { menu.appendChild(NS.dom.el('div', 'picker-title', String(option.name))); }
    if (option.type === 'boolean') {
      menu.appendChild(menuItem(menu, option, option.currentValue ? false : true,
        option.currentValue ? 'Off' : 'On', option.description || ''));
      return;
    }
    // [CUSTOM- 模型菜单只有一条装配路径（草稿页与已有会话同一种排版）：
    // · 草稿页有可路由的提供商时按提供商分组，Agent default 在第一段；
    // · 已有会话只列它自己那条连接的东西：提供商连接 → 只有该提供商的模型，
    //   否则 → Agent default（agent 的候选 + 设置里的自定义模型）。
    if (option.category === 'model') {
      if (state.draft && (state.modelProviders || []).length > 0) { renderProviderModels(menu, option); }
      else { renderModelMenu(menu, option); }
      return;
    }
    var options = option.options || [];
    for (var i = 0; i < options.length; i++) {
      var entry = options[i];
      if (entry && entry.options) {
        menu.appendChild(NS.dom.el('div', 'picker-group', entry.name || ''));
        for (var j = 0; j < entry.options.length; j++) {
          menu.appendChild(menuItem(menu, option, entry.options[j].value, entry.options[j].name,
            entry.options[j].description || ''));
        }
      } else if (entry) {
        menu.appendChild(menuItem(menu, option, entry.value, entry.name, entry.description || ''));
      }
    }
  }

  /**
   * [CUSTOM- 会话（或没有提供商可选的草稿）的模型菜单：
   * · 当前连接段：提供商连接 → 只有该提供商的模型；Agent 默认 → agent 候选 + 自定义模型。
   * · 其它提供商段（2026-12-07）：选中 = 弹二次确认后在目标连接上新开会话。
   * 列表为空时给一句说明，而不是一个空白框。
   */
  function renderModelMenu(menu, option) {
    if (state.providerId) {
      providerGroupHeader(menu, state.providerName || state.providerId, null);
      var models = state.customModels || [];
      if (models.length === 0) {
        menu.appendChild(menuNote('No models are configured for this provider. Add them under Settings > Model providers.'));
      } else {
        for (var m = 0; m < models.length; m++) {
          var model = models[m];
          if (!model || !model.modelId) { continue; }
          menu.appendChild(markGroupItem(menuItem(menu, option, model.modelId,
            model.name || model.modelId, model.description || '')));
        }
      }
    } else {
      var shown = option;
      if (NS.modelOrder) {
        // 会话里也补上设置过的自定义模型：它们在 session/new 时经 '_meta.extraModels' 注入过，
        // 只是 agent 的 model 选项不一定把它们列出来（用户看到的正是"菜单里没有当前模型"）。
        if (NS.modelOrder.withCustomModels && state.customModelsSupported) {
          shown = NS.modelOrder.withCustomModels(option, state.customModels);
        }
        if (NS.modelOrder.orderOption) { shown = NS.modelOrder.orderOption(shown, state.customModels); }
      }
      var entries = shown.options || [];
      var items = [];
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (entry && entry.options) {
          for (var j = 0; j < entry.options.length; j++) { items.push(entry.options[j]); }
        } else if (entry) {
          items.push(entry);
        }
      }
      providerGroupHeader(menu, 'Agent default', 'agent');
      if (items.length === 0) {
        menu.appendChild(menuNote('The agent reported no models for this session.'));
      } else {
        for (var k = 0; k < items.length; k++) {
          if (!items[k] || items[k].value === undefined) { continue; }
          menu.appendChild(markGroupItem(menuItem(menu, option, items[k].value, items[k].name, items[k].description || '')));
        }
      }
    }
    renderOtherProviderModels(menu, option);
  }

  /**
   * [CUSTOM- 已开始的会话：列出**其它**提供商的模型（2026-12-07）。
   * 点击任何一条 → 先弹二次确认（要新开会话），再发 continueSessionWithProvider。
   */
  function renderOtherProviderModels(menu, option) {
    if (!NS.modelOrder || !NS.modelOrder.encodeProviderModel) { return; }
    var providers = state.modelProviders || [];
    var current = state.providerId || null;
    for (var p = 0; p < providers.length; p++) {
      var provider = providers[p];
      if (!provider || provider.id === current) { continue; }
      var models = Object.prototype.toString.call(provider.models) === '[object Array]' ? provider.models : [];
      var compatible = provider.compatible !== false;
      var protocols = Object.prototype.toString.call(provider.protocols) === '[object Array]'
        ? provider.protocols : null;
      providerGroupHeader(menu, provider.name || provider.id,
        protocols && protocols.length > 0 ? protocols.join(' + ') : provider.apiType);
      if (!compatible) {
        menu.appendChild(menuNote(provider.apiType === 'openai'
          ? 'OpenAI (Responses) provider — only available to Codex agents.'
          : 'Anthropic provider — only available to Claude agents.'));
        continue;
      }
      if (models.length === 0) {
        menu.appendChild(menuNote('No models yet — add them under Settings > Model providers.'));
        continue;
      }
      for (var m = 0; m < models.length; m++) {
        var model = models[m];
        if (!model || !model.modelId) { continue; }
        var value = NS.modelOrder.encodeProviderModel(provider.id, model.modelId);
        menu.appendChild(markGroupItem(
          switchProviderItem(menu, option, value, model.name || model.modelId, model.description || '')));
      }
    }
    // Agent 默认路由（当前在提供商连接上时才列）：点击 = 回到默认连接新开会话。
    // [CUSTOM- 2026-12-08] 这里必须显示**完整模型列表**（基础 agent 的候选 + 全局自定义模型），
    // 而不是只剩一条 Continue —— 用户切到提供商后仍然要能从这里选回默认路由的任意模型。
    if (!current) { return; }
    var baseOption = Object.assign({}, option, {
      options: Object.prototype.toString.call(state.agentDefaultModels) === '[object Array]'
        ? state.agentDefaultModels : [],
    });
    var baseItems = agentDefaultItems(baseOption);
    providerGroupHeader(menu, 'Agent default', 'agent');
    if (baseItems.length === 0) {
      menu.appendChild(markGroupItem(
        switchProviderItem(menu, option, 'vac-agent-default', 'Continue on Agent default', '')));
      return;
    }
    for (var b = 0; b < baseItems.length; b++) {
      var baseItem = baseItems[b];
      if (!baseItem || baseItem.value === undefined) { continue; }
      menu.appendChild(markGroupItem(
        switchProviderItem(menu, option, baseItem.value, baseItem.name, baseItem.description || '', {
          providerId: null,
          modelId: baseItem.value,
          providerName: 'Agent default',
        })));
    }
  }

  /**
   * [CUSTOM- 草稿页的模型菜单：Agent default 一段 + 每个提供商一段。
   *
   * 不可用的提供商**也列出来**（带一句说明），否则"配好了却看不见"和"没保存成功"
   * 在界面上无法区分（用户报告过）。能选的只有协议匹配、且至少配了一个模型的提供商。
   */
  function renderProviderModels(menu, option) {
    // [CUSTOM- 「Agent default」排在最上面（agent 自己的模型是默认路径，提供商是额外选项）。
    renderAgentDefaultModels(menu, option);
    var providers = state.modelProviders || [];
    for (var p = 0; p < providers.length; p++) {
      var provider = providers[p];
      if (!provider) { continue; }
      var models = Object.prototype.toString.call(provider.models) === '[object Array]' ? provider.models : [];
      var compatible = provider.compatible !== false;
      // [CUSTOM- 每个提供商是一段**带分隔线的区块**：名称 + 协议标签，
      // 模型行再缩进一格。此前所有模型排成一个平铺列表，看不出属于哪一家。
      var protocols = Object.prototype.toString.call(provider.protocols) === '[object Array]'
        ? provider.protocols : null;
      providerGroupHeader(menu, provider.name || provider.id,
        protocols && protocols.length > 0 ? protocols.join(' + ') : provider.apiType);
      if (!compatible) {
        menu.appendChild(menuNote(provider.apiType === 'openai'
          ? 'OpenAI (Responses) provider — only available to Codex agents.'
          : 'Anthropic provider — only available to Claude agents.'));
        continue;
      }
      if (models.length === 0) {
        menu.appendChild(menuNote('No models yet — add them under Settings > Model providers.'));
        continue;
      }
      for (var m = 0; m < models.length; m++) {
        var model = models[m];
        if (!model || !model.modelId) { continue; }
        var value = NS.modelOrder.encodeProviderModel(provider.id, model.modelId);
        menu.appendChild(markGroupItem(
          menuItem(menu, option, value, model.name || model.modelId, model.description || '')));
      }
    }
  }

  /**
   * 「Agent default」这一段的候选（agent 自己的模型 + 全局自定义模型）。
   * [CUSTOM- 2026-12-08] 提供商会话里 state.customModels 是当前提供商的模型，
   * 这里必须用 state.defaultCustomModels，否则会把提供商模型重复列进默认分组。
   */
  function agentDefaultItems(option) {
    var shown = option;
    var custom = state.defaultCustomModels || [];
    if (NS.modelOrder) {
      if (NS.modelOrder.withCustomModels) { shown = NS.modelOrder.withCustomModels(option, custom); }
      if (NS.modelOrder.orderOption) { shown = NS.modelOrder.orderOption(shown, custom); }
    }
    var entries = shown.options || [];
    var items = [];
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      if (entry && entry.options) {
        for (var j = 0; j < entry.options.length; j++) { items.push(entry.options[j]); }
      } else if (entry) {
        items.push(entry);
      }
    }
    return items;
  }

  /** 「Agent default」一段：agent 自己的候选（按设置顺序重排）+ 自定义模型。 */
  function renderAgentDefaultModels(menu, option) {
    var items = agentDefaultItems(option);
    if (items.length === 0) {
      // 提供商都在下面：这一段至少留个抬头，否则用户看不出这是"默认路由"。
      if ((state.modelProviders || []).length > 0) { providerGroupHeader(menu, 'Agent default', 'agent'); }
      return;
    }
    providerGroupHeader(menu, 'Agent default', 'agent');
    for (var k = 0; k < items.length; k++) {
      if (!items[k] || items[k].value === undefined) { continue; }
      menu.appendChild(markGroupItem(
        menuItem(menu, option, items[k].value, items[k].name, items[k].description || '')));
    }
  }

  /** 一段分组抬头：名称 + 协议标签（分隔线由样式给）。 */
  function providerGroupHeader(menu, name, tag) {
    var head = NS.dom.el('div', 'picker-group provider-group');
    head.appendChild(NS.dom.el('span', 'picker-group-name', name));
    if (tag) { head.appendChild(NS.dom.el('span', 'picker-group-tag', String(tag))); }
    menu.appendChild(head);
    return head;
  }

  /** 分组内的模型行：缩进一格，表示它属于上面那一段。 */
  function markGroupItem(item) {
    item.className = (item.className ? item.className + ' ' : '') + 'provider-item';
    return item;
  }

  /** 菜单里的一行说明（不可点，用于解释"为什么这组不能选"）。 */
  function menuNote(text) {
    var note = NS.dom.el('div', 'picker-note', text);
    note.setAttribute('role', 'note');
    return note;
  }

  function menuItem(menu, option, value, label, description) {
    // [CUSTOM- 自定义模型的 description 用在这里（2026-10-21）：此前只存不用。
    // 现在它是菜单项的副标题 + 悬停 tooltip；name 覆盖 agent 给的裸 id 标签。
    // [CUSTOM- 2026-10-27：**所有**选项都走「名称 + 说明」两行（模式/模型/Effort），
    // 说明优先用 agent/自定义模型给的 description，没有就只显示一行。
    var custom = option.category === 'model' ? customModelOf(value) : null;
    var text = custom && custom.name ? custom.name : label;
    var desc = (custom && custom.description) || description || '';
    var active = String(option.currentValue) === String(value);
    // [CUSTOM- A real <button> — the config menus were mouse-only.
    var item = NS.dom.el('button', 'picker-item' + (active ? ' active' : ''), '');
    item.type = 'button';
    var body = NS.dom.el('span', 'picker-item-body');
    body.appendChild(NS.dom.el('span', 'picker-item-label', text));
    if (desc) {
      body.appendChild(NS.dom.el('span', 'picker-item-desc', desc));
      item.title = desc;
    }
    item.appendChild(body);
    if (active) {
      var check = NS.icons && NS.icons.icon ? NS.icons.icon('check', 'picker-check') : null;
      if (check) { item.appendChild(check); }
    }
    item.setAttribute('aria-pressed', active ? 'true' : 'false');
    item.addEventListener('click', function (event) {
      event.stopPropagation();
      closeMenus();
      // [CUSTOM- A draft has no session to configure yet — see chooseDraftValue.
      if (state.draft) { chooseDraftValue(option, value); return; }
      NS.bridge.post({
        type: 'setConfigOption',
        sessionId: state.sessionId,
        configId: option.id,
        value: String(value)
      });
    });
    return item;
  }

  /**
   * [CUSTOM- 换提供商的菜单项（2026-12-07）：与 menuItem 同形，但点击后**先弹二次确认**
   * （新开会话是重操作），确认后才发 continueSessionWithProvider。
   */
  function switchProviderItem(menu, option, value, label, description, target) {
    var item = NS.dom.el('button', 'picker-item', '');
    item.type = 'button';
    var body = NS.dom.el('span', 'picker-item-body');
    body.appendChild(NS.dom.el('span', 'picker-item-label', label));
    if (description) {
      body.appendChild(NS.dom.el('span', 'picker-item-desc', description));
      item.title = description;
    }
    item.appendChild(body);
    item.setAttribute('aria-pressed', 'false');
    item.addEventListener('click', function (event) {
      event.stopPropagation();
      closeMenus();
      // [CUSTOM- 2026-12-08] target 用于「Agent default」分组的模型：它的值不是
      // vac-provider: 编码，必须显式给出 providerId=null + modelId。
      var hit = target ? null : NS.modelOrder.providerModelOf(state.modelProviders, value);
      var providerName = target
        ? (target.providerName || 'Agent default')
        : (hit ? (hit.provider.name || hit.provider.id) : 'Agent default');
      var modelId = target ? target.modelId : (hit ? hit.model.modelId : null);
      var providerId = target ? target.providerId : (hit ? hit.provider.id : null);
      var switchLabel = (target || hit) && label ? providerName + ' · ' + label : providerName;
      if (NS.popover && NS.popover.confirm) {
        NS.popover.confirm({
          title: 'Switch model provider',
          message: 'Switching to ' + switchLabel + ' starts a new session in this directory. '
            + 'The current session stays open. Continue?',
          confirmLabel: 'New session',
          cancelLabel: 'Cancel',
          // [CUSTOM- 2026-12-08 交接上下文是可选项：默认带上最近几条对话，
          // 取消勾选则只新建一个空会话（不替用户多花 token）。
          checkboxLabel: 'Copy the recent conversation into the new session',
          checkboxChecked: true,
          anchor: item,
          event: event,
          onConfirm: function (checked) {
            NS.bridge.post({
              type: 'continueSessionWithProvider',
              sessionId: state.sessionId,
              providerId: providerId || undefined,
              modelId: modelId || undefined,
              copyContext: checked === true,
            });
          },
        });
        return;
      }
      NS.bridge.post({
        type: 'continueSessionWithProvider',
        sessionId: state.sessionId,
        providerId: providerId || undefined,
        modelId: modelId || undefined,
        copyContext: false,
      });
    });
    return item;
  }

  // --- Context meter (, 129 改圆环) ---------------------
  // Claude Code 风格的上下文用量。数据来自 meta.usage（宿主已从 usage_update /
  // PromptResponse.usage 填充），无需新增协议消息。
  //
  // [CUSTOM- 从"细条 + 百分比"改成**圆环 + 圆心数字**：底部按钮栏里横向空间
  // 是稀缺的，而圆环在同样的高度下多给了一个"正在跑"的外圈动效（见 setRunning）。
  var GAUGE_NS = 'http://www.w3.org/2000/svg';
  var GAUGE_HALF = 13;          // viewBox is 26x26; every circle is centred here
  var GAUGE_R = 9;              // the progress ring
  var GAUGE_SPIN_R = 11.5;      // the "a turn is running" ring, well outside it
  var GAUGE_C = 2 * Math.PI * GAUGE_R;

  function gaugeCircle(className, radius) {
    var circle = document.createElementNS(GAUGE_NS, 'circle');
    circle.setAttribute('class', className);
    circle.setAttribute('cx', String(GAUGE_HALF));
    circle.setAttribute('cy', String(GAUGE_HALF));
    circle.setAttribute('r', String(radius));
    return circle;
  }

  /** A 26x26 pair of rings: the inner one is the progress, the outer one only shows up
   * while a turn is running (CSS spins it). The gap between them is deliberate — with a
   * smaller one the two rings touch and the outer arc stops reading as a separate ring.
   *
   * [CUSTOM- 内环是两段：**提示**（input + cache read/write）与**输出**（output）。
   * 拆分来自 meta.usage.parts（适配器 _meta["_claude/usage"]）；没有它时退回单色。
   * 两段弧的 dasharray/dashoffset 见 applyGauge。 */
  function buildGauge(pct, outputRatio, hasParts) {
    var root = document.createElementNS(GAUGE_NS, 'svg');
    root.setAttribute('viewBox', '0 0 26 26');
    root.setAttribute('width', '24');
    root.setAttribute('height', '24');
    root.setAttribute('aria-hidden', 'true');
    root.appendChild(gaugeCircle('gauge-track', GAUGE_R));
    var fill = gaugeCircle('gauge-fill', GAUGE_R);
    var output = hasParts ? gaugeCircle('gauge-output', GAUGE_R) : null;
    root.appendChild(fill);
    if (output) { root.appendChild(output); }
    root.appendChild(gaugeCircle('gauge-spin', GAUGE_SPIN_R));
    applyGauge(fill, output, pct, outputRatio);
    return { root: root, fill: fill, output: output };
  }

  /** 弧长按 pct 缩放；输出段从提示段终点接着画（负 dashoffset 把起点挪过去）。 */
  function applyGauge(fill, output, pct, outputRatio) {
    if (!fill) { return; }
    var total = GAUGE_C * pct;
    var outputLen = total * outputRatio;
    var promptLen = total - outputLen;
    fill.setAttribute('stroke-dasharray', String(GAUGE_C));
    fill.setAttribute('stroke-dashoffset', String(GAUGE_C - promptLen));
    if (!output) { return; }
    output.setAttribute('stroke-dasharray', String(outputLen) + ' ' + String(GAUGE_C));
    output.setAttribute('stroke-dashoffset', String(-promptLen));
    output.setAttribute('display', outputLen > 0.5 ? 'inline' : 'none');
  }

  /** output / (input + output + cache read + cache write)；没有拆分就是 0。 */
  function gaugeOutputRatio(usage) {
    var parts = usage && usage.parts;
    if (!parts) { return 0; }
    var input = Number(parts.inputTokens) || 0;
    var output = Number(parts.outputTokens) || 0;
    var cacheRead = Number(parts.cachedReadTokens) || 0;
    var cacheWrite = Number(parts.cachedWriteTokens) || 0;
    var total = input + output + cacheRead + cacheWrite;
    if (!(total > 0)) { return 0; }
    return Math.max(0, Math.min(1, output / total));
  }

  /** 小数字的 k/M 格式化（圆环 tooltip 的拆分用）。 */
  function fmtTokens(value) {
    if (typeof value !== 'number' || !isFinite(value)) { return ''; }
    if (value < 1000) { return String(Math.round(value)); }
    if (value < 1000000) {
      return value < 100000
        ? (value / 1000).toFixed(1).replace(/\\.0$/, '') + 'k'
        : Math.round(value / 1000) + 'k';
    }
    return (value / 1000000).toFixed(1).replace(/\\.0$/, '') + 'M';
  }

  // [CUSTOM- 现在画在 DOM 里的那组结构（见 renderContext 的"结构没变就不重建"）。
  var drawnGauge = null;

  function renderContext(usage) {
    lastUsage = usage || null;
    // [CUSTOM- 圆环点开的 Tip 面板与圆环共用这一份数据（宿主 meta.usage）。
    // 没有读数时它要跟着收起 —— 一个"没有上下文窗口"的会话不该留着旧面板。
    if (NS.contextTip) {
      NS.contextTip.setUsage(state.sessionId, lastUsage && lastUsage.size ? lastUsage : null);
    }
    if (!lastUsage || !lastUsage.size) {
      contextMeter.hidden = true;
      drawnGauge = null;
      return;
    }
    var pct = Math.max(0, Math.min(1, lastUsage.used / lastUsage.size));
    var percent = Math.round(pct * 100);
    var outputRatio = gaugeOutputRatio(lastUsage);
    var label = Math.round(lastUsage.used / 1000) + 'k / ' + Math.round(lastUsage.size / 1000) + 'k tokens';
    // The cost line used to live in the header bar; that bar is gone, so it rides in the
    // tooltip rather than being dropped.
    //
    // [CUSTOM- 两位小数：agent 给的是一枚裸浮点（实测 2.6394680000000004
    // —— 累计值反复相加的浮点噪声），原样拼进去就是"4.676045 USD"这种一长串。
    // 金额只做展示、不参与计算，四舍五入到分即可；非数字（undefined/null/NaN）不显示。
    // ⚠️ 本文件是嵌在模板字符串里的客户端代码，注释里也**不能出现反引号**（pitfalls #11）。
    var cost = Number(lastUsage.costAmount);
    if (lastUsage.costAmount !== undefined && lastUsage.costAmount !== null && isFinite(cost)) {
      label += '  ' + cost.toFixed(2) + ' ' + (lastUsage.costCurrency || '');
    }
    // [CUSTOM- 思考 token：有就显示（官方插件的 thinking 卡片会动态显示它），
    // 没有就不显示 —— 不猜、不编一个数。
    if (typeof lastUsage.thoughtTokens === 'number' && lastUsage.thoughtTokens > 0) {
      label += '  ·  ' + Math.round(lastUsage.thoughtTokens / 1000) + 'k thinking';
    }
    // [CUSTOM- 双色拆分同样进 tooltip：这是"used 由什么构成"的唯一文字出口。
    // 注意它描述的是**最近一次调用**，不是本轮所有调用之和（那在 Tip 面板里）。
    if (lastUsage.parts) {
      var outTokens = Number(lastUsage.parts.outputTokens) || 0;
      var promptTokens = (Number(lastUsage.parts.inputTokens) || 0)
        + (Number(lastUsage.parts.cachedReadTokens) || 0)
        + (Number(lastUsage.parts.cachedWriteTokens) || 0);
      label += '  ·  prompt ' + fmtTokens(promptTokens) + ' / output ' + fmtTokens(outTokens);
    }
    contextMeter.hidden = false;
    contextMeter.title = percent + '%  ·  ' + label;
    contextMeter.className = 'context-meter'
      + (pct > 0.9 ? ' hot' : (pct > 0.7 ? ' warn' : ''))
      + (state.running ? ' running' : '');
    // [CUSTOM- 结构没变就**不要重建 DOM**，只改数值（便宜、不碰节点身份）。
    //
    // 为什么必须这样：setRunning 会走到这里，而它由 sessionsChanged 驱动 —— 宿主**每收到一个
    // agent_message_chunk 就 refreshSessions()**（见 ChatPanelHost 的 chunk 分支）；更不用说
    // usage_update 在流式期间每个 delta 都会推一次 meta。重建 <svg> 会让外圈那条 CSS 动画
    // **从 0 重新开始**，它永远到不了转起来的那一步 —— 用户看到的就是"任务进行中时外圈的闪烁
    // 失效，只剩下面多了一段圆环"。实测（preview-records.mjs 的 #gauge-rebuild 档，判据是节点
    // 身份而非动画时钟）：sameSvgNode: false（修前）→ 修后为 true。
    // 现在只有**窗口大小或"有没有拆分"变化**才重建；used / 两段长度都走属性更新。
    // ⚠️ 本文件禁反引号，注释里也别写（pitfalls #11）。
    var hasParts = !!lastUsage.parts;
    var sameStructure = drawnGauge && drawnGauge.size === lastUsage.size && drawnGauge.hasParts === hasParts;
    if (!sameStructure) {
      NS.dom.clear(contextMeter);
      var gauge = buildGauge(pct, outputRatio, hasParts);
      contextMeter.appendChild(gauge.root);
      var textEl = NS.dom.el('span', 'gauge-text', String(percent));
      contextMeter.appendChild(textEl);
      drawnGauge = {
        size: lastUsage.size, hasParts: hasParts,
        fill: gauge.fill, output: gauge.output, text: textEl,
      };
    } else {
      applyGauge(drawnGauge.fill, drawnGauge.output, pct, outputRatio);
      drawnGauge.text.textContent = String(percent);
    }
  }

  // --- Attachments ---------------------------------------------------------

  function renderAttachments() {
    NS.dom.clear(attachmentsEl);
    // [CUSTOM- 引用栏里除了已加的附件，还有**编辑器当前文件**那一格 —— 即使一条附件
    // 都没有也要显示（那就是「给它一个 + 就能加进来」的入口）。
    // [CUSTOM- 但它只在**还没引用**时出现：已引用的那一条在附件行里本来就有自己的
    // chip，两个都摆出来就是重复 tag（用户 2026-10-09 报"编辑区重复选择时出现重复的 tag"，见图）。
    // 去引用改走附件 chip 自己的 ×（那个 × 按"路径 + 区间"的同一性摘，只摘这一段）。
    if (state.attachments.length === 0 && !activeFile) {
      attachmentsEl.hidden = true;
      refreshSendState();
      return;
    }
    attachmentsEl.hidden = false;
    if (activeFile && !isReferenced(activeFile)) { attachmentsEl.appendChild(activeFileChip(activeFile)); }
    for (var i = 0; i < state.attachments.length; i++) {
      (function (attachment) {
        var chip = NS.dom.el('span', 'attachment');
        // [CUSTOM- 2026-10-29：文件引用 chip 可点击跳转 —— links.ts 的全局委托按
        // data-path 打开；带行区间时一并带上，宿主会框选。图片不加（不用 openTextDocument
        // 打开二进制）。'×' 会 stopPropagation，避免删除时顺带打开。
        // [CUSTOM- 2026-11-13：目录引用也不加 data-path（对目录 openTextDocument 会失败），
        // 只留 tooltip。
        if (attachment.kind === 'folder' && attachment.path) {
          chip.title = attachment.path;
        } else if (attachment.kind !== 'image' && attachment.path) {
          chip.setAttribute('data-path', attachment.path);
          if (attachment.lineStart) {
            chip.setAttribute('data-line', String(attachment.lineStart));
            chip.setAttribute('data-end-line', String(attachment.lineEnd || attachment.lineStart));
          }
          chip.title = 'Open ' + attachment.path;
        }
        // [CUSTOM- 图片附件：缩略图优先（本地缓存，无则回退成相框图标）。
        if (attachment.kind === 'image') {
          var thumb = imageThumbs[attachment.path];
          if (thumb) {
            var img = NS.dom.el('img', 'attachment-thumb');
            img.setAttribute('src', thumb);
            img.setAttribute('alt', attachment.name);
            chip.appendChild(img);
          } else {
            chip.appendChild(NS.icons.icon('image', 'attachment-thumb-icon'));
          }
        } else {
          // [CUSTOM- 文件附件也带图标（与引用栏那一格同一枚 </> 图形）——
          // 用户 2026-10-09 报"已添加引用的文件 tag 左侧没有图标，需要加上"。
          // 目录用文件夹图标，与文件一眼可分。
          var fileIcon = NS.icons.icon(attachment.kind === 'folder' ? 'folder' : 'file', 'chip-icon');
          if (fileIcon) { chip.appendChild(fileIcon); }
        }
        chip.appendChild(NS.dom.el('span', 'attachment-name', attachment.name));
        var remove = NS.dom.el('button', 'attachment-x', '\\u00d7');
        remove.title = 'Remove attachment';
        remove.addEventListener('click', function (event) {
          // [CUSTOM- 2026-10-29：删除按钮不能冒泡到 chip 的 data-path 委托，
          // 否则会一边删除一边打开文件。
          if (event && event.stopPropagation) { event.stopPropagation(); }
          // [CUSTOM- 草稿上没有会话可 detach（那条消息是会话作用域的，发出去
          // 也只会被宿主丢掉）⇒ 就地删掉本地那一份。
          if (state.draft) {
            var list = draftFiles[state.draft.draftId] || [];
            for (var k = 0; k < list.length; k++) {
              // [CUSTOM- 按**同一性**（路径 + 区间）摘：同一文件的多段各有自己的 ×。
              // 引用栏那格的 × 退役后这里是唯一的摘除口 —— 按路径全摘会把别的段一起带走。
              if (sameRef(list[k], attachment)) { list.splice(k, 1); break; }
            }
            syncDraftAttachments();
            refreshControls();
            return;
          }
          // [CUSTOM- 同样带上区间：宿主的 detachFile **不带区间 = 该路径全摘**（207），
          // 那会把同一个文件别的段一起摘掉。
          NS.bridge.post({
            type: 'detachFile', sessionId: state.sessionId, path: attachment.path,
            lineStart: attachment.lineStart, lineEnd: attachment.lineEnd,
          });
        });
        chip.appendChild(remove);
        attachmentsEl.appendChild(chip);
      })(state.attachments[i]);
    }
    refreshSendState();
  }

  // [CUSTOM- 「编辑器当前文件」那一格。
  //
  // 与官方插件同一件事：不用先去别处找文件、Attach File —— 正在看的那个文件就在引用栏里，
  // 点 '+' 加进来。已引用与否**从附件列表现算**（不另存一份状态，否则两条真相迟早对不上 ——
  // pitfalls #19）；宿主的 'attachments' 回复一到，这一格自己就**消失**（214：已引用的那条
  // 在附件行里有自己的 chip，两处都显示就是重复 tag）。
  function refLabel(file) {
    var range = '';
    if (file.lineStart) {
      range = ':' + file.lineStart
        + (file.lineEnd && file.lineEnd > file.lineStart ? '-' + file.lineEnd : '');
    }
    return (file.name || file.path) + range;
  }

  // [CUSTOM- 引用的**同一性 = 路径 + 行区间**：同一个文件的不同段是两条引用
  // （用户要求"当前框选的行与已添加引用的不同，则显示 +"）。没有区间的（拖拽/粘贴进来的文件）
  // 按路径比 —— 与它们本来的行为一致。
  function sameRef(a, b) {
    if (a.path !== b.path) { return false; }
    return (a.lineStart || 0) === (b.lineStart || 0) && (a.lineEnd || 0) === (b.lineEnd || 0);
  }

  function isReferenced(file) {
    var list = state.attachments || [];
    for (var i = 0; i < list.length; i++) { if (sameRef(list[i], file)) { return true; } }
    return false;
  }

  function activeFileChip(file) {
    // [CUSTOM- 一整格**一个 chip**：外壳负责描边/底色（预选态：强调色底 + 虚线），
    // 里面是 tag（图标 + 文件名，点了 openFile）+ 开关（'+'）。两个都是真按钮、**平级**
    // 而不是嵌套（button 里不能放 button），键盘各自可达；开关不再露在 chip 外面（用户嫌突兀）。
    // [CUSTOM- "已引用"那一态连同外壳的 × 一起退役：已引用时这一格**根本不出现**
    // （见 renderAttachments 里那道 !isReferenced 门槛；去引用走附件 chip 的 ×，它按
    // "路径 + 区间"的同一性摘）——两个都摆出来正是用户报的"重复 tag"。
    var wrap = NS.dom.el('span', 'ref-chip');

    var tag = NS.dom.el('button', 'ref-tag');
    tag.type = 'button';
    tag.setAttribute('data-path', file.path);
    // [CUSTOM- 2026-10-29：行区间随标签一起带上 —— 点击时 links.ts 发给宿主，
    // 宿主打开文件并框选对应行（此前只到第 1 行）。
    if (file.lineStart) {
      tag.setAttribute('data-line', String(file.lineStart));
      tag.setAttribute('data-end-line', String(file.lineEnd || file.lineStart));
    }
    tag.title = file.path + (file.lineStart
      ? ' (lines ' + file.lineStart + '-' + (file.lineEnd || file.lineStart) + ')' : '');
    var icon = NS.icons.icon('file', 'chip-icon');
    if (icon) { tag.appendChild(icon); }
    tag.appendChild(NS.dom.el('span', 'ref-label', refLabel(file)));
    wrap.appendChild(tag);

    var toggle = NS.dom.el('button', 'ref-toggle', '+');
    toggle.type = 'button';
    toggle.title = 'Add this file to the message';
    toggle.setAttribute('aria-label', toggle.title);
    toggle.addEventListener('click', function (event) {
      event.preventDefault();
      attachReference(file);
    });
    wrap.appendChild(toggle);
    return wrap;
  }

  /** 把当前文件加进这条消息的引用：会话页发 attachPath，草稿页先本地攒着（193）。 */
  function attachReference(file) {
    var meta = { name: refLabel(file) };
    if (file.lineStart) { meta.lineStart = file.lineStart; meta.lineEnd = file.lineEnd || file.lineStart; }
    if (state.draft) { addDraftPaths([file.path], [meta]); return; }
    if (!state.sessionId) { return; }
    NS.bridge.post({ type: 'attachPath', sessionId: state.sessionId, paths: [file.path], meta: [meta] });
  }

  /** 宿主推来的「编辑器当前文件」变了（含选区行区间；null = 没有打开的文件）。 */
  function setActiveFile(file) {
    activeFile = file && file.path ? file : null;
    renderAttachments();
  }

  // --- Draft mode () ------------------------------------

  // [CUSTOM- 草稿页攒下的附件：draftId -> [{ id, kind, name, path, mimeType, dataUrl }]。
  //
  // 为什么客户端要自己存一份：附件本来是**会话作用域**的（宿主按 sessionId 存），而草稿还没有
  // 会话 —— 于是"新建会话页粘一张图"在 boot.attachImage 里就被那句 "no session is focused" 拒了，
  // 图根本发不出去（用户报的正是它）。现在草稿先把它攒在这里（展示 chip 用其中一小部分字段），
  // 首条消息（createDraftAndSend）时随消息交给宿主，宿主建完会话再走**同一条**附件通道落账。
  // 按 draftId 记（同文本草稿按 draftId 存的理由一样：切走再切回不该串）。
  // 只在内存里：base64 很大，不跟着 webview 状态持久化。
  var draftFiles = {};

  /** 这份草稿的附件（给 renderAttachments 用的轻量视图，不带 base64）。 */
  function draftFilesOf(draftId) {
    var list = draftId ? draftFiles[draftId] : null;
    var out = [];
    if (!list) { return out; }
    for (var i = 0; i < list.length; i++) {
      out.push({
        id: list[i].id, kind: list[i].kind, name: list[i].name, path: list[i].path,
        // [CUSTOM- 区间也要带过来：引用的同一性（路径 + 区间）靠它判断（见 sameRef）——
        // 漏了它，"同一段加过没有"永远答"没有"，同一段会被攒下两次。
        lineStart: list[i].lineStart, lineEnd: list[i].lineEnd,
      });
    }
    return out;
  }

  /** 把草稿页当前该显示的附件刷成这份草稿自己的（切草稿/进草稿都走它）。 */
  function syncDraftAttachments() {
    state.attachments = state.draft ? draftFilesOf(state.draft.draftId) : [];
    renderAttachments();
  }

  /** 草稿页收到一张粘贴的位图（boot.attachImage 在没有会话时转到这里）。 */
  function addDraftImage(info, draftId) {
    // [CUSTOM- 可选 draftId：粘贴是异步读文件，读回时可能已经换了草稿。默认仍是当前草稿。
    var target = draftId === undefined ? (state.draft ? state.draft.draftId : null) : draftId;
    if (!target || !info || !info.id) { return false; }
    var list = draftFiles[target] || (draftFiles[target] = []);
    list.push({
      id: info.id, kind: 'image', name: info.name || 'image',
      path: info.id, mimeType: info.mimeType || 'image/png', dataUrl: info.dataUrl,
    });
    rememberImage(info.id, info.dataUrl);
    if (state.draft && state.draft.draftId === target) {
      syncDraftAttachments();
      refreshControls();
    }
    return true;
  }

  /** 草稿页收到拖入/粘贴的文件路径（同上）。 */
  function addDraftPaths(paths, meta, draftId, kind) {
    var target = draftId === undefined ? (state.draft ? state.draft.draftId : null) : draftId;
    if (!target || !paths || paths.length === 0) { return false; }
    var list = draftFiles[target] || (draftFiles[target] = []);
    var labels = meta && meta.length ? meta : [];
    for (var i = 0; i < paths.length; i++) {
      var p = String(paths[i] || '');
      if (!p) { continue; }
      // [CUSTOM- 显示名优先用调用方给的（编辑器那条带行区间），否则 basename。
      var m = labels[i] || {};
      var label = typeof m.name === 'string' && m.name ? m.name : basenameOf(p);
      // [CUSTOM- 行区间也存下来：同一性（路径 + 区间）要用它判断"这一段加过没有"。
      // 'folder' 来自目录选择器，影响 chip 图标与点击行为。
      list.push({
        id: 'file-' + Date.now() + '-' + i, kind: kind === 'folder' ? 'folder' : 'file',
        name: label, path: p, lineStart: m.lineStart, lineEnd: m.lineEnd,
      });
    }
    if (state.draft && state.draft.draftId === target) {
      syncDraftAttachments();
      refreshControls();
    }
    return true;
  }

  function basenameOf(p) {
    var parts = String(p).split(/[\\\\/]/);
    return parts[parts.length - 1] || p;
  }

  /** Switch the composer into draft mode: enabled, but bound to no session yet. */
  function setDraft(draft) {
    // [CUSTOM- Stash BEFORE the state changes — the outgoing owner may be
    // another DRAFT, and losing its text is what this fix is about.
    stashDraft();
    state.sessionId = null;
    state.agentName = draft ? (draft.agentName || null) : null;
    // [CUSTOM- 2026-12-08] 草稿不是提供商会话：不清掉上一个会话的 providerId 会让
    // 模型按钮显示成 "(GS) 模型名"，看起来像建到了错误的连接上（实际路由没变）。
    state.providerId = null;
    state.providerName = null;
    state.draftProviderId = null;
    state.draftProviderName = null;
    state.baseAgentName = null;
    state.defaultCustomModels = [];
    state.agentDefaultModels = [];
    state.subagentModelsSupported = false;
    state.subagentModel = draft && draft.subagentModel ? String(draft.subagentModel) : null;
    state.running = false;
    state.loading = false;
    state.draft = draft ? { draftId: draft.draftId, cwd: draft.cwd || null } : null;
    state.sideChat = false;
    // [CUSTOM- 用户在这个草稿页上选过的配置项（configId → value），随草稿存活。
    // 存回 boot 持有的那个 draft 对象上：切换草稿/切走再切回时它还在，而且**只有一份**
    // （composer 只读它，pitfall #19 的"两份副本"在这里要避开）。
    selections = draft ? (draft.selections || {}) : {};
    if (draft) { draft.selections = selections; }
    state.draftPending = false;
    // [CUSTOM- 附件也按草稿记（切走再切回不该串，同文本草稿的道理）。
    state.attachments = draftFilesOf(state.draft ? state.draft.draftId : null);
    // [CUSTOM- 草稿页可编辑额外根目录（additionalDirectories）；真相在 draft 对象上。
    state.additionalDirectories = draft ? (draft.additionalDirectories || []) : [];
    state.addDirectoriesReadonly = false;
    renderAdditionalDirectories();
    // No session ⇒ no 'meta' yet: mode/model/commands only arrive once the agent
    // has created the session. That is inherent to a draft, not an oversight.
    // [CUSTOM- …but the panel no longer leaves it at that: the HOST keeps a
    // snapshot of this agent's last session (config options + available commands) and
    // 'setDraftOptions' fills these two in from it. They are the *candidates* for the
    // session this message will create — not that session's state, which does not exist yet.
    state.commands = [];
    state.configOptions = [];
    hideSlash();
    renderPickers();
    renderAttachments();
    // [CUSTOM- 草稿没有会话，也就没有用量：不清的话输入框右侧的上下文表盘会**留着
    // 上一个会话的数字**（用户截图：新建会话还显示着上一条的百分比）。
    renderContext(null);
    refreshControls();
    // …and hand back what THIS draft had. Without it, switching drafts carried the
    // previous draft's text across (and a discarded-then-reopened draft came back empty).
    restoreDraft(state.draft ? state.draft.draftId : null);
    autoGrow();
    // [CUSTOM- Ask the host for the composer's options. A draft has no session,
    // and mode/model/commands are session-scoped in ACP, so the host answers from a snapshot of
    // this agent's LAST session ('setDraftOptions'). The request lives here rather than in boot
    // because the component that has to render the answer is the one that knows it is missing;
    // draftId rides along so a late answer cannot land on a different draft.
    if (state.draft) {
      var draftOptionsRequest = { type: 'listDraftOptions', draftId: state.draft.draftId };
      if (state.agentName) { draftOptionsRequest.agentName = state.agentName; }
      NS.bridge.post(draftOptionsRequest);
    }
  }

  /**
   * [CUSTOM- The host answered 'listDraftOptions'.
   *
   * Guarded by 'draftId': the answer is asynchronous, so by the time it lands the user may have
   * switched to another draft (or dropped this one). Applying it anyway is how a value chosen
   * for draft A silently shows up in draft B — see pitfall #23's family.
   */
  function setDraftOptions(payload) {
    if (!state.draft || state.draft.draftId !== payload.draftId) { return; }
    state.configOptions = payload.configOptions || [];
    state.commands = payload.availableCommands || [];
    // [CUSTOM- 自定义模型随草稿选项一起到；该 agent 不接受 '_meta.extraModels' 时清空。
    state.customModelsSupported = payload.customModelsSupported === true;
    state.customModels = state.customModelsSupported ? (payload.customModels || []) : [];
    state.defaultCustomModels = state.customModelsSupported
      ? (Object.prototype.toString.call(payload.defaultCustomModels) === '[object Array]'
        ? payload.defaultCustomModels : (payload.customModels || []))
      : [];
    state.agentDefaultModels = [];
    state.draftProviderId = typeof payload.providerId === 'string' && payload.providerId
      ? payload.providerId : null;
    state.draftProviderName = typeof payload.providerName === 'string' && payload.providerName
      ? payload.providerName : null;
    state.baseAgentName = typeof payload.baseAgentName === 'string' && payload.baseAgentName
      ? payload.baseAgentName : null;
    // [CUSTOM- 可选提供商（草稿页模型菜单按它分组）。
    state.modelProviders = Object.prototype.toString.call(payload.modelProviders) === '[object Array]'
      ? payload.modelProviders : [];
    state.subagentModelsSupported = payload.subagentModelsSupported === true;
    if (!state.subagentModelsSupported) { state.subagentModel = null; }
    else if (state.draft && state.draft.subagentModel) { state.subagentModel = String(state.draft.subagentModel); }
    // The user's own picks outrank the snapshot's values: this draft may have been focused
    // before, and the answer always arrives with the snapshot's (agent-side) current values.
    applyDraftSelections();
    renderPickers();
    refreshControls();
  }

  /**
   * [CUSTOM- Put the values the user already picked back onto a fresh snapshot copy.
   *
   * Only ids and values that the snapshot actually offers are replayed: a stale snapshot (the
   * agent's model list changed) must not make the button label claim a value this agent no
   * longer has — the host would then skip it silently at creation time.
   */
  function applyDraftSelections() {
    for (var i = 0; i < state.configOptions.length; i++) {
      var option = state.configOptions[i];
      if (!Object.prototype.hasOwnProperty.call(selections, option.id)) { continue; }
      var value = selections[option.id];
      if (option.type === 'boolean') {
        option.currentValue = value === 'true';
      } else if (offersValue(option, value)) {
        option.currentValue = value;
      }
    }
  }

  /** Does this select option still offer 'value'? (Both the flat and the grouped shape.) */
  function offersValue(option, value) {
    var options = option.options || [];
    for (var i = 0; i < options.length; i++) {
      var entry = options[i];
      if (!entry) { continue; }
      if (entry.options) {
        for (var j = 0; j < entry.options.length; j++) {
          if (String(entry.options[j].value) === value) { return true; }
        }
      } else if (String(entry.value) === value) {
        return true;
      }
    }
    // [CUSTOM- 自定义模型与提供商模型也在候选里 —— 否则 setDraftOptions 回包时
    // applyDraftSelections 会把用户选的它们回滚掉（都不在 agent 的 options 里）。
    if (option.category === 'model' && customModelName(value) !== null) { return true; }
    if (option.category === 'model' && providerModelInfo(value) !== null) { return true; }
    return false;
  }

  /**
   * [CUSTOM- The user picked a value on the DRAFT page: record it on the draft.
   *
   * Deliberately **no** 'setConfigOption' message: a draft has no sessionId, so that message
   * would carry 'sessionId: null' and be dropped by the host's 'verifySession' guard (§5.4
   * rule 1) — the user would have chosen something and nothing at all would happen. The choice
   * travels with 'createDraftAndSend' instead, and the local copy's 'currentValue' is updated
   * so the button says what it will do.
   */
  function chooseDraftValue(option, value) {
    var next = option.type === 'boolean' ? (value === true || value === 'true') : String(value);
    option.currentValue = next;
    selections[option.id] = String(next);
    renderPickers();
  }

  /** The draft's picked values, in protocol shape (only what the user actually touched). */
  function draftSelections() {
    var out = [];
    for (var id in selections) {
      if (Object.prototype.hasOwnProperty.call(selections, id)) {
        var hit = providerModelInfo(selections[id]);
        // [CUSTOM- 提供商模型的值带着提供商前缀（菜单据此把模型分组）；发给宿主的仍然
        // 是模型本身的 id —— 提供商走 providerId 那条字段。
        out.push({ configId: id, value: hit ? String(hit.model.modelId) : selections[id] });
      }
    }
    return out;
  }

  /** [CUSTOM- 草稿页选中的模型所属提供商（会话建在它的派生连接上）；没有就返回 null。 */
  function draftProviderId() {
    var options = state.configOptions || [];
    for (var i = 0; i < options.length; i++) {
      var option = options[i];
      if (!option || option.category !== 'model') { continue; }
      if (!Object.prototype.hasOwnProperty.call(selections, option.id)) { continue; }
      var hit = providerModelInfo(selections[option.id]);
      if (hit) { return String(hit.provider.id); }
    }
    return null;
  }

  /**
   * [CUSTOM- 2026-12-08] 草稿页上用户显式选过的模型值（裸 id 或 provider 编码），
   * 没选过返回 null。用来区分"没选模型（沿用草稿初始 agent）"与
   * "选了 Agent default 模型（回到基础 agent 连接）"。
   */
  function selectedModelValue() {
    var options = state.configOptions || [];
    for (var i = 0; i < options.length; i++) {
      var option = options[i];
      if (!option || option.category !== 'model') { continue; }
      if (!Object.prototype.hasOwnProperty.call(selections, option.id)) { continue; }
      return String(selections[option.id]);
    }
    return null;
  }

  /** 提供商 id → 显示名（模型按钮的 "(Provider)" 前缀）。 */
  function providerNameOf(id) {
    var providers = state.modelProviders || [];
    for (var i = 0; i < providers.length; i++) {
      if (providers[i] && String(providers[i].id) === String(id)) {
        return providers[i].name || providers[i].id;
      }
    }
    return String(id);
  }

  /** The user picked a directory for the focused draft. */
  function updateDraftCwd(draftId, cwd) {
    if (!state.draft || state.draft.draftId !== draftId) { return; }
    state.draft.cwd = cwd || null;
    refreshControls();
  }

  /** The first message was accepted: leave draft mode and clear the box. */
  function resolveDraft() {
    var draftId = state.draft ? state.draft.draftId : null;
    // [CUSTOM- 附件已随首条消息交给宿主（draftResolved 才走到这里），本地这份清掉；
    // 与 textarea 同一条规矩 —— 失败时（failDraft）文字和图片都留着。
    if (draftId) { delete draftFiles[draftId]; }
    state.draft = null;
    state.draftPending = false;
    state.attachments = [];
    input.value = '';
    // 按 draftId 存的文字草稿也必须忘掉，否则重载/id 复用后它会作为"未发送的草稿"回来。
    if (draftId) { forgetDraft(draftId); }
    autoGrow();
    renderAttachments();
    refreshControls();
  }

  /** Creating the session failed: stay in draft mode AND keep the typed text. */
  function failDraft(draftId) {
    state.draftPending = false;
    // [CUSTOM- 发送时输入框已经清空（见 send 的草稿分支），文字留在草稿表里。
    // 失败要把还回来 —— 但只在用户没有重新输入、且看的仍是这张草稿时，
    // 否则会覆盖他刚打的新字 / 别的草稿。
    if (state.draft && (!draftId || state.draft.draftId === draftId) && !input.value) {
      restoreDraft(state.draft.draftId);
    }
    refreshControls();
    input.focus();
  }

  // --- Public API ----------------------------------------------------------

  function setFocus(summary, meta) {
    // [CUSTOM- Draft mode and session mode are mutually exclusive —
    // 'send()' branches on 'state.draft', so a stale one would misroute a send.
    var wasDraft = !!state.draft;
    var changed = wasDraft || !state.sessionId || !summary || summary.sessionId !== state.sessionId;
    // [CUSTOM- Stash BEFORE the id changes, so the outgoing
    // session's draft is filed under its own id rather than the incoming one.
    // [CUSTOM- …and before 'state.draft' is cleared: a draft's text is
    // filed under the draft's id, so clearing it first would make ownerKey() null and
    // drop the text (which is exactly the reported data loss).
    if (changed) { stashDraft(); }
    // [CUSTOM- 换会话：上一轮的那一问不该跟过来。
    if (changed) { hideStopAsk(); }
    // [CUSTOM- 同理：能力是**每个 agent 一份**的，不能从上一个会话跟过来。
    // 先按"不支持"处理（保守：宁可提示也不把消息发到不认它的 agent 上），meta 一到就更新。
    if (changed) { state.steering = false; }
    state.draft = null;
    state.draftPending = false;
    state.sessionId = summary ? summary.sessionId : null;
    state.sideChat = !!(summary && summary.sideChat);
    state.agentName = summary ? summary.agentName : null;
    state.running = summary ? !!summary.running : false;
    state.loading = summary ? !!summary.loading : false;
    if (changed) {
      state.attachments = [];
      hideSlash();
      // [CUSTOM- Only on an actual switch: re-assigning the value
      // for the SAME session would move the caret to the end while the user is
      // typing (a 'focus' for the already-focused session does arrive — e.g.
      // clicking it again in the tree).
      restoreDraft(state.sessionId);
    }
    if (meta) {
      state.commands = meta.availableCommands || [];
      state.configOptions = meta.configOptions || [];
      // [CUSTOM- 只有"宿主明确说了"才改这个能力位：meta 缺失时保持原值，
      // 免得一次 meta 丢失就把支持 steering 的会话降级成发不出去。
      if (typeof meta.steering === 'boolean') { state.steering = meta.steering; }
      // [CUSTOM- 会话的额外根目录（只读展示，来自宿主 meta）。
      state.additionalDirectories = meta.additionalDirectories || [];
      // [CUSTOM- 自定义模型别名（来自宿主 meta）；只对接受 '_meta.extraModels' 的 agent 生效。
      state.customModelsSupported = meta.customModelsSupported === true;
      state.customModels = state.customModelsSupported ? (meta.customModels || []) : [];
      state.defaultCustomModels = state.customModelsSupported
        ? (Object.prototype.toString.call(meta.defaultCustomModels) === '[object Array]'
          ? meta.defaultCustomModels
          : (meta.providerId ? [] : (meta.customModels || [])))
        : [];
      state.agentDefaultModels = Object.prototype.toString.call(meta.agentDefaultModels) === '[object Array]'
        ? meta.agentDefaultModels : [];
      // [CUSTOM- 会话里的提供商候选（2026-12-07）：与草稿页同一份，选中其它提供商的模型
      // 会先弹二次确认、再在目标连接上新开会话（continueSessionWithProvider）。
      state.modelProviders = Object.prototype.toString.call(meta.modelProviders) === '[object Array]'
        ? meta.modelProviders : [];
      state.providerId = typeof meta.providerId === 'string' && meta.providerId ? meta.providerId : null;
      state.providerName = typeof meta.providerName === 'string' && meta.providerName ? meta.providerName : null;
      // [CUSTOM- 消息级 fork：Fork/Rewind 菜单据此提示当前 agent 支不支持。
      state.messageFork = meta.messageFork === true;
      state.subagentModelsSupported = meta.subagentModelsSupported === true;
      state.subagentModel = typeof meta.subagentModel === 'string' && meta.subagentModel
        ? meta.subagentModel : null;
    } else {
      state.commands = [];
      state.configOptions = [];
      state.additionalDirectories = [];
      state.customModels = [];
      state.customModelsSupported = false;
      state.defaultCustomModels = [];
      state.agentDefaultModels = [];
      state.modelProviders = [];
      state.providerId = null;
      state.providerName = null;
      state.messageFork = false;
      state.subagentModelsSupported = false;
      state.subagentModel = null;
    }
    // [CUSTOM- 已有会话：额外根目录只读（创建后锁死不可改）。
    state.addDirectoriesReadonly = true;
    // [CUSTOM- 换会话时 Tip 的 /compact 可用性要跟上新会话的轮次状态。
    if (NS.contextTip) { NS.contextTip.setRunning(state.running); }
    renderPickers();
    renderAttachments();
    renderAdditionalDirectories();
    renderContext(meta && meta.usage);
    refreshControls();
    autoGrow();
  }

  function setRunning(running) {
    state.running = running;
    // [CUSTOM- 轮次自己结束了（或切走了）：那一问就没有意义了。
    if (!running) { hideStopAsk(); }
    // [CUSTOM- Tip 面板里的 /compact 在轮次进行中必须禁用（宿主会拒绝第二个 prompt）。
    if (NS.contextTip) { NS.contextTip.setRunning(running); }
    refreshControls();
    // [CUSTOM- The ring's outer arc says "a turn is running", and this path
    // has no meta of its own — redraw from the numbers we kept.
    renderContext(lastUsage);
  }

  function setMeta(meta) {
    state.commands = meta.availableCommands || [];
    state.configOptions = meta.configOptions || [];
    state.providerId = typeof meta.providerId === 'string' && meta.providerId ? meta.providerId : null;
    state.providerName = typeof meta.providerName === 'string' && meta.providerName ? meta.providerName : null;
    // [CUSTOM- 自定义模型别名（来自宿主 meta）。
    state.customModelsSupported = meta.customModelsSupported === true;
    state.customModels = state.customModelsSupported ? (meta.customModels || []) : [];
    state.defaultCustomModels = state.customModelsSupported
      ? (Object.prototype.toString.call(meta.defaultCustomModels) === '[object Array]'
        ? meta.defaultCustomModels
        : (meta.providerId ? [] : (meta.customModels || [])))
      : [];
    state.agentDefaultModels = Object.prototype.toString.call(meta.agentDefaultModels) === '[object Array]'
      ? meta.agentDefaultModels : [];
    // [CUSTOM- 会话里的提供商候选（2026-12-07，与 setFocus 同一份）。
    state.modelProviders = Object.prototype.toString.call(meta.modelProviders) === '[object Array]'
      ? meta.modelProviders : [];
    // [CUSTOM- 能力位（见 setFocus 的同名处理）。
    if (typeof meta.steering === 'boolean') { state.steering = meta.steering; }
    state.messageFork = meta.messageFork === true;
    state.subagentModelsSupported = meta.subagentModelsSupported === true;
    state.subagentModel = typeof meta.subagentModel === 'string' && meta.subagentModel
      ? meta.subagentModel : null;
    renderPickers();
    renderContext(meta.usage);
    refreshControls();
  }

  function setAttachments(list) {
    state.attachments = list || [];
    renderAttachments();
  }

  /** [CUSTOM- 设置面板保存后宿主主动推来：别名/描述立即生效。 */
  function setCustomModels(list) {
    // 该 agent 不接受 '_meta.extraModels' 时直接忽略，不放进模型候选；
    // 提供商连接上模型来自它自己那一组，全局列表（Agent 默认组）不适用。
    if (state.providerId) { return; }
    state.customModels = state.customModelsSupported ? (list || []) : [];
    renderPickers();
  }

  /**
   * [CUSTOM- The host's snapshot for this agent changed (its first session was just created,
   * or the agent updated its options). An open draft does not re-ask on its own — without
   * this it would stay on the bare "+ / send" composer until it is left and re-focused.
   */
  function noteDraftOptionsChanged(agentName) {
    if (!state.draft) { return; }
    if (agentName && state.agentName && agentName !== state.agentName) { return; }
    var request = { type: 'listDraftOptions', draftId: state.draft.draftId };
    if (state.agentName) { request.agentName = state.agentName; }
    NS.bridge.post(request);
  }

  /**
   * [CUSTOM- The configured default agent changed while this draft is open:
   * keep the typed text, switch the draft's agent and re-ask for its options.
   */
  function setDraftAgent(agentName) {
    if (!state.draft) { return; }
    var next = agentName || null;
    // [CUSTOM- 换了 agent，之前在这张草稿上选过的模式/模型属于**另一个 agent 的选项集**
    // （模型还可能是某家提供商的模型）：留着会在建会话时被当成坏值静默跳过。
    if (next !== state.agentName) {
      selections = {};
      state.subagentModel = null;
      if (state.draft) { state.draft.subagentModel = null; }
    }
    state.agentName = next;
    // [CUSTOM- 2026-12-08] 草稿换 agent 后，旧的 providerId 同样不再适用。
    state.providerId = null;
    state.providerName = null;
    state.draftProviderId = null;
    state.draftProviderName = null;
    state.baseAgentName = null;
    var request = { type: 'listDraftOptions', draftId: state.draft.draftId };
    if (state.agentName) { request.agentName = state.agentName; }
    NS.bridge.post(request);
  }

  /** [CUSTOM- 当前 agent 是否支持从某条消息处 fork（Fork/Rewind 菜单据此提示）。 */
  function canForkAtMessage() {
    return state.messageFork === true;
  }

  /** [CUSTOM- 当前会话是否提供了某个斜杠命令（Tip 的 /compact 据此显隐）。 */
  function hasCommand(name) {
    for (var i = 0; i < state.commands.length; i++) {
      if (state.commands[i] && state.commands[i].name === name) { return true; }
    }
    return false;
  }

  // [CUSTOM- 客户端记录图片缩略图（boot.ts 读取剪贴板位图后调用）。
  function rememberImage(id, dataUrl) {
    imageThumbs[id] = dataUrl;
    renderAttachments();
  }

  function setLoading(loading) {
    state.loading = loading;
    refreshControls();
  }

  function appendQuote(text) {
    var normalized = String(text || '').replace(/\\r\\n?/g, '\\n');
    if (!normalized.trim()) { return; }
    var quote = normalized.split('\\n').map(function (line) { return '> ' + line; }).join('\\n');
    var current = input.value;
    var separator = '';
    if (current) {
      separator = /\\n\\n$/.test(current) ? '' : (/\\n$/.test(current) ? '\\n' : '\\n\\n');
    }
    input.value = current + separator + quote + '\\n\\n';
    stashDraft();
    persistDraftsSoon();
    hideSlash();
    autoGrow();
    refreshSendState();
    refreshSteerHint();
    if (input.setSelectionRange) { input.setSelectionRange(input.value.length, input.value.length); }
    input.focus();
  }

  function focusInput() { input.focus(); }

  /**
   * [CUSTOM- 用一段正文**替换**输入框内容（Rewind 把被回退的提问放回来）。
   * 与 appendQuote 同一组收尾：记为当前会话的草稿、重算高度与发送可用性、聚焦并把光标放到末尾。
   */
  function setInputText(text) {
    var value = String(text == null ? '' : text).replace(/\\r\\n?/g, '\\n');
    input.value = value;
    stashDraft();
    persistDraftsSoon();
    hideSlash();
    autoGrow();
    refreshSendState();
    refreshSteerHint();
    if (input.setSelectionRange) { input.setSelectionRange(value.length, value.length); }
    input.focus();
  }
  // [CUSTOM- Lets boot.ts decide whether it is appropriate to move
  // the caret into the composer (no session / still loading = it is not).
  function isComposable() { return canCompose(); }

  /**
   * [CUSTOM- 设置面板的界面项（2026-10-21）：发送快捷键 + 输入卡尺寸。
   * 尺寸写 body 的 CSS 变量（--vac-composer-max / --vac-input-max-h），与 styles.ts 的默认值同一套。
   */
  function applyUiPrefs(prefs) {
    if (!prefs) { return; }
    if (prefs.sendKey === 'enter' || prefs.sendKey === 'ctrlEnter') { state.sendKey = prefs.sendKey; }
    if (!document.body || !document.body.style || !document.body.style.setProperty) { return; }
    var width = Number(prefs.composerMaxWidth);
    var height = Number(prefs.inputMaxHeight);
    var userHeight = Number(prefs.userMessageMaxHeight);
    if (isFinite(width) && width > 0) {
      document.body.style.setProperty('--vac-composer-max', width + 'px');
    }
    if (isFinite(height) && height > 0) {
      document.body.style.setProperty('--vac-input-max-h', 'min(' + height + 'px, 38vh)');
    }
    // [CUSTOM- 2026-12-08] 用户消息卡片最大高度：0 = 不限制（用 none 清掉默认值）。
    if (isFinite(userHeight)) {
      document.body.style.setProperty('--vac-user-msg-max-h',
        userHeight > 0 ? 'min(' + userHeight + 'px, 50vh)' : 'none');
    }
  }

  NS.composer = {
    // [CUSTOM- 设置面板的界面项：发送快捷键 + 输入卡的最大宽度/输入框最大高度。
    applyUiPrefs: applyUiPrefs,
    // [CUSTOM- 编辑器当前文件（宿主推来）→ 引用栏那一格。
    setActiveFile: setActiveFile,
    init: init,
    setFocus: setFocus,
    setRunning: setRunning,
    setMeta: setMeta,
    setCustomModels: setCustomModels,
    canForkAtMessage: canForkAtMessage,
    hasCommand: hasCommand,
    setAttachments: setAttachments,
    rememberImage: rememberImage,
    setLoading: setLoading,
    appendQuote: appendQuote,
    setInputText: setInputText,
    focusInput: focusInput,
    isComposable: isComposable,
    forgetDraft: forgetDraft,
    setDraft: setDraft,
    setDraftAgent: setDraftAgent,
    noteDraftOptionsChanged: noteDraftOptionsChanged,
    setDraftOptions: setDraftOptions,
    updateDraftCwd: updateDraftCwd,
    resolveDraft: resolveDraft,
    failDraft: failDraft,
    // [CUSTOM- 额外根目录（additionalDirectories）：boot 的 setter 回写、目录候选、
    // Browse 结果都走这三个。
    setAdditionalDirectories: setAdditionalDirectories,
    setDirectoryChoices: setDirectoryChoices,
    setPickedDirectory: setPickedDirectory,
    // [CUSTOM- 'Files or folders' 文件选择器结果。
    setPickedFiles: setPickedFiles,
    // [CUSTOM- 草稿页的附件（boot 在没有会话时转到这里，见 attachImage/attachPaths）。
    addDraftImage: addDraftImage,
    addDraftPaths: addDraftPaths,
    // [CUSTOM- 重测底栏高度并重写 --vac-composer-h（观测器可能哑火，见
    // watchHeight 里的说明）。滚动侧的「尾巴被压住」自愈会调它 —— 判据在那边（用户看得见的
    // 结果），唯一的写者仍然是这里。
    refreshHeight: function () { if (applyHeight) { applyHeight(); } },
    // [CUSTOM- 宿主 stopAsk（标题栏 Stop / 命令面板）落到同一根确认条。
    showStopAsk: showStopAsk,
    // [CUSTOM- document 级 Escape：必须在 boot.init 末尾（settingsPanel.init 之后）安装。
    installGlobalEscape: installGlobalEscape
  };
})(window.__vac = window.__vac || {});
`;
