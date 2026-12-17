// [CUSTOM- 客户端**逻辑**测试（桩 DOM）。
//
// **它为什么存在**：2026-09-25 用户报"多行用户消息也没折叠"，而我读代码怎么看都对——
// 最后是用一个桩 DOM 把客户端那段逻辑**真跑了一遍**才定性：判据只认**逻辑换行**，
// 而用户看到的"多行"是**长句子自动折行**（没有 \n）⇒ 不给折叠。那个 bug 是纯逻辑，
// 桩 DOM 完全够用，本来可以在用户发现之前就抓到。
//
// **它能测什么 / 不能测什么**（这条界线比测试本身重要）：
// · 能测：产出什么 DOM 结构、顺序、类名、内容切分 —— 即**逻辑**。
// · **不能测**：布局、尺寸、换行位置、颜色、焦点 —— 那些需要真 Chromium。
// `dev-workflow.md` 的"自动化能覆盖到哪"那张表就是照这条线分的；
// 用 jsdom 之类的近似实现去测布局只会给出**假信心**。
//
// 桩 DOM 是**外部 API 的测试替身**（像本文件里那个假 Memento），不是我们自己的知识的第二份
// 拷贝——后者才是 pitfalls #19 说的漂移来源。
import * as assert from 'assert';

import { domClient } from '../ui/chat/html/client/dom';
import { iconsClient } from '../ui/chat/html/client/icons';
import { mermaidClient } from '../ui/chat/html/client/mermaid';
import { linksClient } from '../ui/chat/html/client/links';
import { sessionMenuClient } from '../ui/chat/html/client/sessionMenu';
// [CUSTOM- 权限卡（记录行）+ 权限抽屉（悬浮浮层）。
import { permissionViewClient } from '../ui/chat/html/client/permissionView';
import { permissionDrawerClient } from '../ui/chat/html/client/permissionDrawer';
// [CUSTOM- Form cards (ACP elicitation / AskUserQuestion).
import { elicitationViewClient } from '../ui/chat/html/client/elicitationView';
import { modelOrderClient } from '../ui/chat/html/client/modelOrder';
import { composerClient } from '../ui/chat/html/client/composer';
import { tabsClient } from '../ui/chat/html/client/tabs';
// [CUSTOM- Times 开关的状态机（按会话记 + 默认值）。
import { timesClient } from '../ui/chat/html/client/times';
// [CUSTOM- 地址栏「Tail」（消息面板自动追尾，2026-10-28）。
import { tailClient } from '../ui/chat/html/client/tail';
// [CUSTOM- 新输出自动展开（与 Times 同形态）+ 设置面板。
import { autoExpandClient } from '../ui/chat/html/client/autoExpand';
import { settingsPanelClient } from '../ui/chat/html/client/settingsPanel';
import { shortcutsClient } from '../ui/chat/html/client/shortcuts';
// [CUSTOM- 目录抽屉（草稿页/会话页的 Working directory 浮层）。
import { directoryMenuClient } from '../ui/chat/html/client/directoryMenu';
// [CUSTOM- 长任务看门狗。
import { perfClient } from '../ui/chat/html/client/perf';
import { toolCallViewClient } from '../ui/chat/html/client/toolCallView';
import { transcriptViewClient } from '../ui/chat/html/client/transcriptView';
import { outlineClient } from '../ui/chat/html/client/outline';
// [CUSTOM- Details 栏（右栏第二模式）。
import { detailPaneClient } from '../ui/chat/html/client/detailPane';
import { stickyUserClient } from '../ui/chat/html/client/stickyUser';
// [CUSTOM- The start card (connect phases + the auto-connect switch).
import { stateCardClient } from '../ui/chat/html/client/stateCard';
// [CUSTOM- 面板静态标记：版心的承重结构断言（下面那个 suite）。
import { body as chatPanelMarkup } from '../ui/chat/html/body';
import { styles as chatPanelStyles } from '../ui/chat/html/styles';
// [CUSTOM- 客户端 boot 的日志桥（构建指纹 + 转发配额）。
import { bootClient } from '../ui/chat/html/client/boot';
// [CUSTOM- 视口判定的再计算（scroll.reflowNow）。
import { scrollClient } from '../ui/chat/html/client/scroll';
// [CUSTOM- 右键菜单按上下文给项（含置顶悬浮卡那条路）。
import { contextMenuClient } from '../ui/chat/html/client/contextMenu';
// [CUSTOM- 记录区搜索（Ctrl/Cmd+F）：范围过滤 + 命中计数。
import { findBarClient } from '../ui/chat/html/client/findBar';
// [CUSTOM- 面板内通用浮层（确认 / 输入）：替代宿主 modal / InputBox。
import { popoverClient } from '../ui/chat/html/client/popover';
// [CUSTOM- 圆点量测的读写分离。
import { railClient } from '../ui/chat/html/client/rail';
// [CUSTOM- Agent map 的徽标 + 树面板（按需渲染）。
import { agentMapClient } from '../ui/chat/html/client/agentMap';
// [CUSTOM- 上下文用量 Tip（点圆环弹出；按需渲染）。
import { contextTipClient } from '../ui/chat/html/client/contextTip';
// [CUSTOM- 宿主侧构建指纹。
import { buildStamp } from '../utils/BuildInfo';

// --- 最小桩 DOM -------------------------------------------------------------
// Only what the exercised paths touch. Deliberately NOT a general DOM: a fuller
// stub invites tests that assert on things the real browser would do differently.

class StubNode {
  nodeType = 1;
  className = '';
  hidden = false;
  /** [CUSTOM- The <details> open state the client writes (and reads back on re-decide). */
  open = false;
  disabled = false;
  /** [CUSTOM- The start card's auto-connect switch is a checkbox. */
  checked = false;
  title = '';
  /** [CUSTOM- The composer's textarea and buttons are plain fields. */
  value = '';
  /** [CUSTOM- 斜杠命令面板用它区分"刚在行首敲下 /"和"正在编辑第一行"。 */
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  placeholder = '';
  /** [CUSTOM- …and so are the form card's inputs (radio / checkbox / text / number). */
  type = '';
  /** Roving-tabindex assertions read this (the client writes 0 / -1). */
  tabIndex = -1;
  style: Record<string, string> = {};
  childNodes: StubNode[] = [];
  attributes: Record<string, string> = {};
  parentNode: StubNode | null = null;
  readonly tagName: string;
  /** [CUSTOM- What getBoundingClientRect answers. 0 = "no layout". */
  rectHeight = 0;
  /** [CUSTOM- Viewport-relative edges, for the outline's
   * "is the highlighted row inside its own scroll box" check. */
  rectTop = 0;
  rectBottom = 0;
  /** [CUSTOM- Height in the flow, for the pinned-message check. */
  offsetHeight = 0;
  /** [CUSTOM- Scroll geometry + position, for the outline's
   * "is the viewport at the bottom" check. All 0 = un-measurable (a hidden panel). */
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  scrollLeft = 0;
  scrollWidth = 0;
  offsetTop = 0;
  offsetLeft = 0;
  /** [CUSTOM- Their difference is the scrollbar the pinned bar has to clear. */
  offsetWidth = 0;
  clientWidth = 0;
  /** [CUSTOM- 横向几何：标签栏的落点是按**指针横坐标与各 tab 中点**算的，
   * 没有 left/width 就量不出落点（默认 0 = "没布局"，与上面那批字段同一约定）。 */
  rectLeft = 0;
  rectWidth = 0;

  constructor(tag: string) { this.tagName = tag.toUpperCase(); }

  getBoundingClientRect(): { height: number; top: number; bottom: number; left: number; width: number } {
    return {
      height: this.rectHeight, top: this.rectTop, bottom: this.rectBottom,
      left: this.rectLeft, width: this.rectWidth,
    };
  }

  private readonly listeners: Record<string, Array<(event: any) => void>> = {};

  appendChild<T extends StubNode>(child: T): T {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  insertBefore<T extends StubNode>(child: T, before: StubNode | null): T {
    // [CUSTOM- 真 DOM 的 insertBefore 会**先把已在树里的节点摘下来**（它是"移动"，
    // 不只是"插入"）：不建模这一条，任何"重排已有子节点"的客户端代码在这里都会拿到一份重复
    // 引用，随后按 indexOf 删掉的又是另一个 —— 症状是子节点顺序静默错乱（stickyUser 的卡堆
    // 重排就是这么被坑的，见 pitfalls #41）。
    if (child.parentNode) { child.parentNode.removeChild(child); }
    child.parentNode = this;
    const at = before ? this.childNodes.indexOf(before) : -1;
    if (at < 0) { this.childNodes.push(child); } else { this.childNodes.splice(at, 0, child); }
    return child;
  }

  replaceChild<T extends StubNode>(child: StubNode, previous: T): T {
    if (!this.childNodes.includes(previous)) { throw new Error('NotFoundError'); }
    if (child === previous) { return previous; }
    this.insertBefore(child, previous);
    this.removeChild(previous);
    return previous;
  }

  removeChild(child: StubNode): void {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) { this.childNodes.splice(at, 1); child.parentNode = null; }
  }

  get firstChild(): StubNode | null { return this.childNodes[0] ?? null; }
  get firstElementChild(): StubNode | null {
    return this.childNodes.find(c => c.nodeType === 1) ?? null;
  }

  /** [CUSTOM- Deep copy, the way the pinned-user-message clone needs it. */
  cloneNode(deep: boolean): StubNode {
    const copy = new StubNode(this.tagName);
    copy.className = this.className;
    copy.hidden = this.hidden;
    copy.attributes = { ...this.attributes };
    if (deep) {
      for (const child of this.childNodes) {
        const cloned = child.nodeType === 3
          ? (makeText((child as unknown as StubText).data) as unknown as StubNode)
          : child.cloneNode(true);
        copy.appendChild(cloned);
      }
    }
    return copy;
  }
  get lastChild(): StubNode | null { return this.childNodes[this.childNodes.length - 1] ?? null; }

  setAttribute(name: string, value: string): void {
    this.attributes[name] = value;
    // [CUSTOM- Real elements reflect 'class' onto .className, and CSS
    // selectors match the ATTRIBUTE. The SVG builders have to use setAttribute (an SVG
    // element's .className is a read-only SVGAnimatedString), so without this reflection
    // the stub could not find anything they built.
    if (name === 'class') { this.className = value; }
  }
  getAttribute(name: string): string | null { return this.attributes[name] ?? null; }
  removeAttribute(name: string): void { delete this.attributes[name]; }

  // No `const self = this` alias: arrow functions already capture `this`, and the
  // alias is exactly where a `this` bug would hide.
  get classList() {
    const has = (c: string) => this.className.split(/\s+/).includes(c);
    const add = (c: string) => { if (!has(c)) { this.className = (this.className + ' ' + c).trim(); } };
    const remove = (c: string) => { this.className = this.className.split(/\s+/).filter(x => x !== c).join(' '); };
    return {
      contains: has,
      add,
      remove,
      // [CUSTOM- outline 用 classList.toggle(cls, force) 切按钮的 .on 态。
      toggle: (c: string, force?: boolean) => {
        const on = force === undefined ? !has(c) : force;
        if (on) { add(c); } else { remove(c); }
      },
    };
  }

  addEventListener(type: string, fn: (event: any) => void): void {
    (this.listeners[type] = this.listeners[type] ?? []).push(fn);
  }

  /** Deliver an event to this node's own listeners (see `dispatchClick`). */
  dispatch(type: string, event: any): void {
    for (const fn of this.listeners[type] ?? []) { fn(event); }
  }

  /**
   * [CUSTOM- DOM `contains`. **A detached node counts as NOT contained**
   * — that is not a detail of the stub, it is the browser's behaviour and the cause of
   * the bug this file now pins: a handler that re-renders (and so removes) the node
   * being clicked turns the following click-away check into a false positive.
   */
  contains(node: StubNode | null): boolean {
    for (let n: StubNode | null = node; n; n = n.parentNode) {
      if (n === this) { return true; }
    }
    return false;
  }

  focus(): void { /* the stub has no focus ring; the call just must not throw */ }

  querySelector(sel: string): StubNode | null { return this.findAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): StubNode[] { return this.findAll(sel); }
  // Recursive rather than "assign `this` to a local and walk up": the lint rule
  // that flagged the alias is pointing at a real smell, not just style.
  closest(sel: string): StubNode | null {
    if (this.matches(sel)) { return this; }
    return this.parentNode ? this.parentNode.closest(sel) : null;
  }

  matches(sel: string): boolean {
    return sel.split(',').some(part => this.matchesOne(part.trim()));
  }

  private matchesOne(sel: string): boolean {
    // 只支持本套件用到的形态：标签、.class、[attr]、以及它们的简单组合。
    return sel.split(/(?=[.\[])/).every(bit => {
      if (bit.startsWith('.')) { return this.className.split(/\s+/).includes(bit.slice(1)); }
      if (bit.startsWith('[')) { return this.getAttribute(bit.slice(1, -1)) !== null; }
      return this.tagName === bit.toUpperCase();
    });
  }

  private findAll(sel: string, out: StubNode[] = []): StubNode[] {
    for (const child of this.childNodes) {
      if (child.nodeType !== 1) { continue; }
      if (child.matches(sel)) { out.push(child); }
      child.findAll(sel, out);
    }
    return out;
  }

  get textContent(): string {
    return this.childNodes.map(c => (c.nodeType === 3 ? (c as unknown as { data: string }).data : c.textContent)).join('');
  }
  set textContent(value: string) {
    this.childNodes = [];
    if (value !== '') { this.appendChild(makeText(value) as unknown as StubNode); }
  }
}

class StubText {
  nodeType = 3;
  /** Settable: appendChild assigns it (the client moves text nodes around). */
  parentNode: StubNode | null = null;
  constructor(public data: string) {}
  get textContent(): string { return this.data; }
  /**
   * [CUSTOM- Real CharacterData API. `setStreamingText` extends the tail
   * in place with it (the O(delta) path) — without it the stub throws on the SECOND
   * chunk of a streaming record, i.e. on the very thing that path exists for
   * (pitfall #41: a stub that does not model the API it stands in for).
   */
  appendData(more: string): void { this.data += more; }
}

function makeText(data: string): StubText { return new StubText(data); }

// --- 桩 Range：把「这个前缀占几行」变成一个确定的模型 -------------------------
//
// [CUSTOM- 折叠判据改成了**实测行数**，于是测试要能回答「占几行」。
// 真实的换行位置是浏览器的活 —— 用 jsdom 之类的近似实现去测布局只会给出**假信心**
// （见文件头与 pitfalls #25），所以这里**不假装测量**，只钉住模型：
// 「每 N 个字符一行」。被测的是我们的逻辑（二分找第一行末尾、空格回退、\n 优先、
// 量不出来时的回退档），而不是浏览器的换行算法。
//
// charsPerLine 可改：把一行放得下 200 字的情况做出来，「超过旧阈值但一行放得下 ⇒ 不折叠」
// 才有意义（旧判据是长度 > 160，与真实占几行无关）。
function makeRange(metrics: { charsPerLine: number }): Record<string, unknown> {
  let start = 0;
  let end = 0;
  return {
    setStart: (_node: unknown, offset: number) => { start = offset; },
    setEnd: (_node: unknown, offset: number) => { end = offset; },
    getClientRects: () => {
      const count = end <= start ? 0 : Math.ceil((end - start) / metrics.charsPerLine);
      const rects: Array<{ height: number; width: number }> = [];
      for (let i = 0; i < count; i++) { rects.push({ height: 16, width: 100 }); }
      return rects;
    },
  };
}

// --- 装配：像 webview 一样按顺序执行 15 个客户端模块 ------------------------
function loadClient(
  elements: Record<string, StubNode> = {},
  opts: { syncFrames?: boolean } = {},
): Record<string, any> {
  // The layout model the stub Range answers with; tests may change it (e.g. to make
  // a 200-character message fit on one line).
  const metrics = { charsPerLine: 20 };
  const docListeners: Record<string, Array<(event: any) => void>> = {};
  // [CUSTOM- Timers are RECORDED, not run: the start card's auto-connect is
  // "wait 500ms, then re-check", and a test has to be able to look at what was asked for
  // (delay + callback) and decide when it fires. Running them on the spot would erase the
  // very property under test. clearTimeout really removes, so the card's own
  // cancel-the-watchdog paths are exercised too.
  const timers: Array<{ id: number; fn: () => void; delay: number }> = [];
  let timerSeq = 0;
  const win: Record<string, any> = {
    __vac: {},
    // [CUSTOM- `syncFrames` runs scheduled callbacks immediately, so a
    // test can drive a path that defers its layout reads to the next frame (the
    // outline's scroll pass) without a real animation frame.
    requestAnimationFrame: opts.syncFrames ? (fn: () => void) => { fn(); return 0; } : () => 0,
    setTimeout: (fn: () => void, delay?: number) => {
      const id = ++timerSeq;
      timers.push({ id, fn, delay: delay ?? 0 });
      return id;
    },
    clearTimeout: (id: number) => {
      const at = timers.findIndex(t => t.id === id);
      if (at >= 0) { timers.splice(at, 1); }
    },
    getSelection: () => null,
    innerHeight: 800,
    innerWidth: 600,
    // boot installs the console/error log bridge at load time.
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const doc: Record<string, unknown> = {
    // 'loading' keeps boot's init() from running: this suite exercises the record
    // layer, and boot's init wires a dozen elements that body.ts supplies (and that a
    // stub would only pretend to have - a fake DOM is not the thing under test here).
    readyState: 'loading',
    createElement: (tag: string) => new StubNode(tag),
    createElementNS: (_ns: string, tag: string) => new StubNode(tag),
    createTextNode: (text: string) => makeText(text),
    createRange: () => makeRange(metrics),
    getElementById: (id: string) => elements[id] ?? null,
    addEventListener: (type: string, fn: (event: any) => void) => {
      (docListeners[type] = docListeners[type] ?? []).push(fn);
    },
    removeEventListener: (type: string, fn: (event: any) => void) => {
      const list = docListeners[type];
      if (!list) { return; }
      const at = list.indexOf(fn);
      if (at >= 0) { list.splice(at, 1); }
    },
    body: new StubNode('body'),
  };
  // [CUSTOM- Document-level lookups resolve against the body: the permission
  // view disables a prompt's buttons wherever they are (the drawer lives on the body), so
  // a stub without these two would silently disable nothing.
  const body = doc.body as StubNode;
  doc.querySelector = (sel: string) => body.querySelector(sel);
  doc.querySelectorAll = (sel: string) => body.querySelectorAll(sel);
  // 只加载**被测链路**：dom（工具）→ icons（图标，用于断言挂载顺序）→ links（装饰）
  // → toolCallView → transcriptView。
  //
  // 为什么不按 webview 的顺序把 15 个模块全加载：boot 的 init() 会去接十几个 body.ts
  // 提供的元素，而那层 DOM 不在本套件的被测范围内——为了让它跑起来而把桩扩张成一个假 DOM，
  // 只会得到一堆与产品无关的桩代码。**边界画在被测链路上**，其余协作者给最小替身：
  // transcriptView 在渲染路径上只会通知它们一声（scroll.follow / outline.invalidate /
  // rail.invalidate / boot.requestMarkdown），所以替身只需不报错。
  const jumps: Array<{ node: StubNode | null; clearance?: number }> = [];
  const NS: Record<string, any> = {
    dom: {},
    // [CUSTOM- `jumpTo` records instead of scrolling: the pinned bar's click
    // must land the message clear of the handoff window, and "did it ask for a clearance"
    // is the only part of that a stub can honestly answer.
    scroll: {
      follow: () => {}, remember: () => {}, restore: () => {}, reassert: () => {},
      jumpTo: (node: StubNode | null, clearance?: number) => { jumps.push({ node, clearance }); },
    },
    outline: { invalidate: () => {}, close: () => {} },
    // Mirrors the real contract: transcriptView tells the rail about every node it
    // mounts () and asks it to drop them on reset.
    rail: { invalidate: () => {}, reflow: () => {}, watch: () => {}, resetNodes: () => {} },
    boot: { requestMarkdown: () => {}, persistUi: () => {}, recallUi: () => ({}) },
    bridge: { post: () => {}, postForSession: () => {} },
  };
  win.__vac = NS;
  // [CUSTOM- `sessionMenu` joined the list for its own suite: unlike
  // boot, its IIFE runs nothing at load time (init() is called by boot, and here by
  // the test), so loading it costs the record-layer tests nothing.
  for (const source of [domClient, iconsClient, mermaidClient, linksClient, toolCallViewClient, transcriptViewClient, permissionViewClient, permissionDrawerClient, outlineClient, detailPaneClient, sessionMenuClient, directoryMenuClient, modelOrderClient, composerClient, tabsClient, timesClient, tailClient, autoExpandClient, shortcutsClient, settingsPanelClient, perfClient, stickyUserClient, elicitationViewClient, stateCardClient, contextMenuClient, popoverClient, agentMapClient, contextTipClient, findBarClient]) {
    new Function('window', 'document', source)(win, doc);
  }
  return { NS, metrics, doc, docListeners, jumps, timers, win };
}

/** Mirrors the #popover subtree in body.ts — if that markup changes, follow it here. */
function popoverElements(): {
  root: StubNode; title: StubNode; message: StubNode; input: StubNode; actions: StubNode;
  checkWrap: StubNode; checkInput: StubNode; checkLabel: StubNode;
} {
  const root = new StubNode('div');
  root.className = 'popover';
  root.hidden = true;
  const title = new StubNode('div');
  title.className = 'popover-title';
  title.hidden = true;
  const message = new StubNode('div');
  message.className = 'popover-message';
  // [CUSTOM- 2026-12-03 可选勾选项（删除分组时关闭会话）。
  const checkWrap = new StubNode('div');
  checkWrap.className = 'popover-check';
  checkWrap.hidden = true;
  const checkInput = new StubNode('input');
  checkInput.className = 'popover-check-input';
  const checkLabel = new StubNode('label');
  checkLabel.className = 'popover-check-label';
  checkWrap.appendChild(checkInput);
  checkWrap.appendChild(checkLabel);
  const inputWrap = new StubNode('div');
  inputWrap.className = 'popover-input-wrap';
  inputWrap.hidden = true;
  const input = new StubNode('input');
  input.className = 'popover-input';
  inputWrap.appendChild(input);
  const actions = new StubNode('div');
  actions.className = 'popover-actions';
  root.appendChild(title);
  root.appendChild(message);
  root.appendChild(checkWrap);
  root.appendChild(inputWrap);
  root.appendChild(actions);
  return { root, title, message, input, actions, checkWrap, checkInput, checkLabel };
}

/** The popover button for one action ('confirm' / 'cancel'), if rendered. */
function popoverButton(root: StubNode, action: string): StubNode | undefined {
  return root.querySelectorAll('[data-popover-action]')
    .find(b => b.getAttribute('data-popover-action') === action);
}

/**
 * Dispatch a click the way a browser does.
 *
 * Two properties matter, and both are load-bearing here: the propagation path is
 * fixed **at dispatch**, and the target's own listeners run before its ancestors'
 * (and before the document's). A handler that re-renders the list it was clicked in
 * therefore still gets its event delivered everywhere — while `event.target` is by
 * then DETACHED, which is exactly what makes a `contains(target)` click-away check
 * answer "outside". `stopPropagation` is honoured, so the chip's handler really does
 * keep the document-level listener from seeing its clicks.
 */
function dispatchClick(target: StubNode, docListeners: Record<string, Array<(event: any) => void>>): void {
  const path: StubNode[] = [];
  for (let node: StubNode | null = target; node; node = node.parentNode) { path.push(node); }
  let stopped = false;
  const event = {
    target,
    composedPath: () => path.slice(),
    preventDefault: () => { /* the stub has no default behaviour to cancel */ },
    stopPropagation: () => { stopped = true; },
  };
  for (const node of path) {
    if (stopped) { break; }
    node.dispatch('click', event);
  }
  if (stopped) { return; }
  for (const fn of docListeners.click ?? []) { fn(event); }
}

/** 把一条记录渲染进容器。（返回容器，**不是**它的第一个子节点——place() 会把
 * .rec-time 时刻戳插到最前面，所以"第一个子节点"已经不是记录本身了。） */
function renderEntry(NS: Record<string, any>, container: StubNode, entry: Record<string, unknown>): StubNode {
  NS.transcriptView.init(container);
  NS.transcriptView.append(entry, undefined);
  return container;
}

function shapeOf(NS: Record<string, any>, entry: Record<string, unknown>): {
  root: StubNode; isFold: boolean; node: StubNode | null; summary: StubNode | null; body: StubNode | null;
} {
  const container = new StubNode('div');
  const root = renderEntry(NS, container, entry);
  // `[data-kind]` is stamped on the RECORD node by place(); reading the container's
  // first element child instead gave a FALSE PASS on the single-line case (the
  // .rec-time stamp is prepended, so it looked like "no fold"). Hence: find the
  // marker, never assume a position.
  const record = root.querySelector('[data-kind]') as StubNode;
  // A user record is a wrapper div that CONTAINS the <details>; a thought record IS
  // the <details>. Both shapes are legitimate, so accept either — assuming one of
  // them made the very first version of this helper report "no fold" for both.
  const details = (record.tagName === 'DETAILS'
    ? record
    : record.querySelector('details.user-fold')) as StubNode | null;
  const isFold = !!details;
  return {
    root: record,
    isFold,
    node: details,
    summary: details ? details.querySelector('summary') : null,
    body: details ? details.querySelector('.fold-body') : null,
  };
}

/**
 * The record's OWN text, with the always-present timestamp span left out.
 *
 * [CUSTOM- The stamp now lives inside the summary, so a plain `textContent`
 * concatenates the message with its clock ("第一行12:20") — and textContent does not care
 * that the span is display:none (pitfall #16).
 */
function ownText(node: StubNode): string {
  return Array.from(node.childNodes)
    .filter(child => child.nodeType !== 1 || !child.className.split(/\s+/).includes('rec-time'))
    .map(child => child.textContent)
    .join('');
}

/**
 * A summary's children in DOM order, as class names ('text' for text nodes) — with the
 * floating timestamp filtered out.
 *
 * [CUSTOM- The stamp is absolutely positioned, i.e. out of flow, so it must
 * not take part in "what comes after what" assertions: the reader sees the caret right
 * after the icon even though the stamp sits between them in the DOM.
 */
function summaryOrder(summary: StubNode): string {
  return summary.childNodes
    .filter(child => child.nodeType !== 1 || !child.className.split(/\s+/).includes('rec-time'))
    .map(child => (child.nodeType === 1 ? child.className : 'text'))
    .join(',');
}

suite('chat client logic: record DOM shape (stub DOM)', () => {
  // [CUSTOM- The caret is on EVERY user record now. It used to be withheld
  // from one-liners ("nothing to fold"), but the reader reported the missing button
  // itself — and for a message that wraps at a narrower width collapsing is a real
  // action. What is still withheld is a body that hides nothing: `.fold-body` is the
  // marker the pinned bar's shrink button keys off.
  test('a one-line user message carries the caret, but no body that hides nothing', () => {
    const { NS } = loadClient();
    const { isFold, summary, root } = shapeOf(NS, { id: 'u1', kind: 'user', at: Date.now(), text: '跑全部闸门。' });
    assert.strictEqual(isFold, true, 'the fold affordance is on every message');
    assert.strictEqual(ownText(summary!), '跑全部闸门。', 'the whole text stays in the summary');
    assert.strictEqual(root.querySelector('.fold-body'), null, 'and nothing claims to be hidden');
    assert.strictEqual(root.getAttribute('data-fold'), 'done', 'the answer came from layout');
  });

  test('a folded user message keeps its text on the first line', () => {
    const { NS } = loadClient();
    const { isFold, summary, body: _body } = shapeOf(NS, {
      id: 'u5', kind: 'user', at: Date.now(), text: '第一行\n第二行\n第三行',
    });
    assert.strictEqual(isFold, true);
    // [CUSTOM- The body is a wrapper around the text node, so the summary's
    // textContent is "icon + caret + body". The body must be there, and it must be the
    // LAST child of the summary (the text starts on the first line when collapsed).
    const bodyEl = summary!.querySelector('.bubble-body') as StubNode;
    assert.ok(bodyEl, 'the body wrapper exists');
    assert.strictEqual(summary!.childNodes[summary!.childNodes.length - 1], bodyEl,
      'the body is the last child of the summary');
  });

  test('an image attachment sits inside the bubble, before the text', () => {
    const { NS } = loadClient();
    const { root } = shapeOf(NS, {
      id: 'u6', kind: 'user', at: Date.now(), text: '看看这张图',
      attachments: [{ type: 'image', mimeType: 'image/png', dataUri: 'data:image/png;base64,AAAA', name: 'shot.png' }],
    });
    const bubble = root.querySelector('.bubble') as StubNode;
    const chip = bubble.querySelector('.content-image-chip') as StubNode;
    assert.ok(chip, 'the chip is inside the bubble');
    const bodyEl = bubble.querySelector('.bubble-body') as StubNode;
    assert.ok(bodyEl, 'the body wrapper exists');
    // The chip comes before the body in the summary's child list.
    const chipIdx = Array.prototype.indexOf.call(bubble.childNodes, chip);
    const bodyIdx = Array.prototype.indexOf.call(bubble.childNodes, bodyEl);
    assert.ok(chipIdx >= 0 && bodyIdx >= 0 && chipIdx < bodyIdx,
      'the chip sits before the text');
  });

  test('a multi-line user message folds, first line in the summary, rest in the body', () => {
    const { NS } = loadClient();
    const { isFold, summary, body } = shapeOf(NS, {
      id: 'u2', kind: 'user', at: Date.now(), text: '第一行\n第二行\n第三行',
    });
    assert.strictEqual(isFold, true);
    // No duplication and no loss: summary is a prefix, body a suffix, and they meet
    // at the line break — which is DROPPED rather than kept, because the boundary
    // between <summary> and the body already renders as a line break (keeping the
    // '\n' as well showed one blank line too many once expanded).
    const original = '第一行\n第二行\n第三行';
    assert.ok(original.startsWith(ownText(summary!)), `summary must be a prefix: ${ownText(summary!)}`);
    assert.ok(original.endsWith(body!.textContent), `body must be a suffix: ${body!.textContent}`);
    assert.ok(
      ownText(summary!).length + body!.textContent.length >= original.length - 1,
      'only the boundary newline may be dropped',
    );
  });

  test('a message that merely WRAPS (no newline anywhere) folds — judged by measured lines', () => {
    const { NS } = loadClient();
    // 24 characters, no '\n', and well under the old 160-char threshold: the old
    // judgement gave this no fold at all, which is the report this fixes. In the
    // stub's 20-chars-per-line model it occupies two lines.
    const text = '这一句里没有任何换行符，但它在窄面板里会折成三行';
    assert.ok(text.indexOf('\n') < 0);
    assert.ok(text.length < 160, 'the fixture must be under the old threshold to mean anything');
    const { isFold, summary, body } = shapeOf(NS, { id: 'u3', kind: 'user', at: Date.now(), text });
    assert.strictEqual(isFold, true, 'a wrapped line IS multi-line — that is what the reader sees');
    assert.strictEqual(ownText(summary!) + body!.textContent, text, 'nothing lost, nothing repeated');
  });

  test('a message that fits on ONE line keeps its caret, and folds to that one line', () => {
    const { NS, metrics } = loadClient();
    // The mirror image of the case above: the measurement wins over the character
    // count in BOTH directions. 200 characters that fit on a single line (a very
    // wide editor panel) still get a caret, but there is nothing behind it.
    metrics.charsPerLine = 400;
    const text = 'x'.repeat(200);
    const { isFold, summary, body } = shapeOf(NS, { id: 'u4', kind: 'user', at: Date.now(), text });
    assert.strictEqual(isFold, true, 'a single-line message folds to its one line (113)');
    assert.strictEqual(ownText(summary!), text, 'the summary carries the whole text');
    assert.strictEqual(body, null, 'and there is no body, so nothing is hidden');
  });

  test('unmeasurable layout falls back to the proxy, and re-decides once it can be measured', () => {
    const { NS, doc } = loadClient();
    // No createRange at all == the "layout is not available" case (a hidden panel
    // reports zero-height rects instead; both paths land in the same fallback).
    delete (doc as Record<string, unknown>).createRange;
    const text = 'y'.repeat(200);
    const container = new StubNode('div');
    const root = renderEntry(NS, container, { id: 'u5', kind: 'user', at: Date.now(), text });
    const record = root.querySelector('[data-kind]') as StubNode;
    assert.strictEqual(record.getAttribute('data-fold'), 'heuristic', 'the fallback must say so');
    assert.strictEqual(!!record.querySelector('details.user-fold'), true, 'the old proxy still folds this');

    // Layout arrives (the rail's ResizeObserver reports a real size), and with it a
    // measurement: the message now fits on one line, so the fold SHRINKS to that one
    // line — the details is still there (every message keeps its caret, 113), only the
    // body goes away.
    (doc as Record<string, unknown>).createRange = () => makeRange({ charsPerLine: 400 });
    record.rectHeight = 40;
    NS.transcriptView.resolvePendingFolds();
    const details = record.querySelector('details.user-fold') as StubNode;
    assert.ok(details, 're-decided: one line, folded to it');
    assert.strictEqual(record.getAttribute('data-fold'), 'done', 'and the answer is final now');
    assert.strictEqual(details.querySelector('.fold-body'), null, 'nothing is left hidden behind the caret');
  });

  // [CUSTOM- 正文不触发折叠（用户 2026-10-09 报："点击任意位置都折叠，
  // 没法框选文字内容"）。理由与助手气泡（114，"正文不在 summary 里"）同源，但用户气泡的
  // 折叠态要求"首行预览"留在 summary 里，所以只能在这一层把**正文那一片**从切换区摘出去。
  function foldFixture(NS: Record<string, any>, text: string): {
    details: StubNode; summary: StubNode; bodyEl: StubNode; caret: StubNode;
  } {
    const { node: details, summary } = shapeOf(NS, { id: 'u9', kind: 'user', at: Date.now(), text });
    assert.ok(details && summary, 'the fixture must fold');
    const bodyEl = summary!.querySelector('.bubble-body') as StubNode;
    const caret = summary!.querySelector('.fold-caret') as StubNode;
    assert.ok(bodyEl && caret, 'fixture: both zones exist');
    return { details: details!, summary: summary!, bodyEl, caret };
  }

  function clickOn(host: StubNode, target: StubNode): boolean {
    let prevented = false;
    host.dispatch('click', { target, preventDefault: () => { prevented = true; } });
    return prevented;
  }

  test('展开态：点在正文上不折叠（可框选）；点 caret 照常切换（213）', () => {
    const { NS } = loadClient();
    const { details, summary, bodyEl, caret } = foldFixture(NS, '第一行\n第二行\n第三行');
    details.open = true;
    assert.strictEqual(clickOn(summary, bodyEl), true,
      '正文里的点击必须被拦下 —— 原生 <details> 里点 summary 就切换，划选==点它');
    assert.strictEqual(clickOn(summary, caret), false, 'caret（标题行）仍是切换区');
  });

  test('折叠态：整行（含一行预览）仍然可点开（213）', () => {
    const { NS } = loadClient();
    const { details, summary, bodyEl } = foldFixture(NS, '第一行\n第二行\n第三行');
    details.open = false;
    assert.strictEqual(clickOn(summary, bodyEl), false,
      '折叠态"第一行就是全部"，整行都该能点（用户要求"点击第一行就触发折叠"）');
  });

  test('手里已有选区时不折叠 —— 从正文拖到行尾空白松手也不算点（213）', () => {
    const { NS, win } = loadClient();
    win.getSelection = () => ({ toString: () => '选中的一段' });
    const { details, summary, caret } = foldFixture(NS, '第一行\n第二行\n第三行');
    details.open = true;
    assert.strictEqual(clickOn(summary, caret), true, '选到一半的内容不许被折起来');
  });

  test('INV-J: the fold caret comes AFTER the type icon, and both survive finalize', () => {
    const { NS } = loadClient();
    const container = new StubNode('div');
    const root = renderEntry(NS, container, { id: 't1', kind: 'thought', at: Date.now(), text: '想一下', streaming: true });
    const details = root.querySelector('[data-kind]') as StubNode;
    const summary = details.querySelector('summary')!;
    const order = summaryOrder(summary);
    assert.ok(order.startsWith('rec-icon,fold-caret'), `caret must follow the icon, got: ${order}`);

    // The finalize rewrite replaces the label; it must not take the decorations with it.
    NS.transcriptView.patch('t1', { streaming: false, elapsedMs: 1200 });
    const after = summaryOrder(summary);
    assert.ok(after.includes('rec-icon'), `icon lost on finalize: ${after}`);
    assert.ok(after.includes('fold-caret'), `caret lost on finalize: ${after}`);
    assert.ok(after.includes('text'), 'the new label must be there');
  });
});

// [CUSTOM- 助手消息（agent_message_chunk）的折叠。与用户消息同一套控件，
// 但**正文不在 summary 里**：在 <summary> 里划选文本 == 点它，读者选中一段回答就会把它
// 折起来；而 markdown 正文里还有链接 / 代码 Copy / 图片 chip。所以标题行只放图标+三角，
// 正文是它的兄弟节点，折叠由 CSS 行钳制（不是按测量切文本——"切在第几个字符"对渲染后的
// markdown 没有意义，而首行预览副本会把同一行文字在 DOM 里放两份）。
suite('chat client logic: assistant message fold (stub DOM)', () => {
  function assistantFoldOf(NS: Record<string, any>, entry: Record<string, unknown>): {
    record: StubNode; details: StubNode; summary: StubNode; body: StubNode | null;
  } {
    const container = new StubNode('div');
    const root = renderEntry(NS, container, entry);
    const record = root.querySelector('[data-kind]') as StubNode;
    const details = record.querySelector('details.msg-fold') as StubNode;
    const summary = details ? details.querySelector('summary') as StubNode : (null as unknown as StubNode);
    return {
      record,
      details,
      summary,
      body: details ? details.querySelector('.bubble-body') as StubNode : null,
    };
  }

  test('an assistant message folds: caret in the header row, content in the body', () => {
    const { NS } = loadClient();
    const { details, summary, body } = assistantFoldOf(NS, {
      id: 'a1', kind: 'assistant', at: Date.now(), text: '啊唯，三条都收到。',
    });
    assert.ok(details, 'the record is a foldable <details>');
    assert.strictEqual(details.open, true, 'open by default — an answer that just arrived must not be hidden');
    // INV-J ①: the caret is a real element and it comes AFTER the type icon.
    const order = summaryOrder(summary);
    assert.ok(order.startsWith('rec-icon,fold-caret'), `caret must follow the icon, got: ${order}`);
    // The content must NOT be inside the summary: selecting text in a summary toggles it.
    assert.strictEqual(summary.querySelector('.bubble-body'), null, 'the body is not inside the summary');
    assert.strictEqual(body!.textContent, '啊唯，三条都收到。', 'the text lives in the body');
  });

  // [CUSTOM- 先渲染过一版的流式记录，文本继续增长时**不能停在那一版上**。
  //
  // 宿主 store 里有一条对应的规则（`appendAssistantChunk` 合并时把 `last.html` 置 undefined），
  // 但 **undefined 过不了 JSON**（`JSON.stringify` 丢掉 undefined 键），客户端那份副本因此
  // 永远不知道"这版 html 已经作废" —— 正文就冻在**第一段的渲染结果**上，后面收到的内容一个字
  // 都不显示。用户看到的正是这个形状：一条长回复只显示开头几个字，且 `**` 是字面量
  // （= 渲染的是不完整原文，markdown 里不成对的行内标记保持字面量）。
  test('unchanged assistant HTML is sanitized once and survives metadata patches', () => {
    const { NS } = loadClient();
    let renders = 0;
    NS.dom.setSanitizedHtml = (node: any, html: string) => { renders++; node.textContent = html; };
    const root = renderEntry(NS, new StubNode('div'), { id: 'html-perf', kind: 'assistant', at: 1, streaming: true, text: 'reply' });
    NS.transcriptView.patch('html-perf', { html: '<p>reply</p>' });
    const body = root.querySelector('.bubble-body')!;
    const content = body.firstChild;
    NS.transcriptView.patch('html-perf', { streaming: false, elapsedMs: 100 });
    NS.transcriptView.patch('html-perf', { elapsedMs: 200 });
    assert.strictEqual(renders, 1);
    assert.strictEqual(body.firstChild, content);
    NS.transcriptView.patch('html-perf', { html: '<p>updated</p>' });
    assert.strictEqual(renders, 2);
  });

  test('a long streaming reply previews its prefix without reading the full DOM text', () => {
    const { NS } = loadClient();
    const text = 'prefix '.repeat(9000);
    const root = renderEntry(NS, new StubNode('div'), { id: 'preview-perf', kind: 'assistant', at: 1, streaming: true, text });
    const body = root.querySelector('.bubble-body')!;
    Object.defineProperty(body, 'textContent', { get() { throw new Error('full body read during streaming'); } });
    NS.transcriptView.patch('preview-perf', { text: text + 'suffix' });
    assert.strictEqual(root.querySelector('.msg-preview')!.textContent, text.slice(0, 240).trim());
  });

  test('a record that rendered early does not freeze when its text grows (186)', () => {
    const { NS } = loadClient();
    NS.dom.setSanitizedHtml = (node: any, html: string) => { node.textContent = html; };
    const { body } = assistantFoldOf(NS, { id: 'a4', kind: 'assistant', at: 1, text: '后端', streaming: true });

    // 第一段刚到就回了 html（128 起，记录落地就会自己发起渲染请求）。
    NS.transcriptView.patch('a4', { html: '<p>后端</p>' });
    assert.strictEqual(body!.textContent, '<p>后端</p>');

    // 消息还在流：后续分片到达。
    NS.transcriptView.append({
      id: 'a4', kind: 'assistant', at: 1, streaming: true,
      text: '后端**没事**——被终止的只是那层包装 shell，uvicorn 进程本身还在跑',
    });
    assert.strictEqual(body!.textContent, '后端**没事**——被终止的只是那层包装 shell，uvicorn 进程本身还在跑',
      'the body must follow the record text, not the chunk it once rendered');

    // 收尾：它必须把**完整**文本再要一次渲染（这才是自愈路径）。
    NS.transcriptView.patch('a4', { streaming: false });
    const items = NS.transcriptView.pendingMarkdown();
    assert.strictEqual(items.length, 1, `the settled record must ask for its markdown, got ${items.length}`);
    assert.strictEqual(items[0].text, '后端**没事**——被终止的只是那层包装 shell，uvicorn 进程本身还在跑',
      'and it must ask for the CURRENT text, not the prefix it already rendered');
  });

  // [CUSTOM- 回填是**异步**的：它可能落在文本已经往前走之后。
  // 这种"迟到的旧渲染"既不能盖回正文，也不能把记录重新按旧文本渲染一遍。
  test('a reply that arrives after the text moved on is not applied (186)', () => {
    const { NS } = loadClient();
    NS.dom.setSanitizedHtml = (node: any, html: string) => { node.textContent = html; };
    const { body } = assistantFoldOf(NS, { id: 'a5', kind: 'assistant', at: 1, text: '后端', streaming: true });
    // 记录落地时就问过渲染（asked = '后端'），随后文本继续增长。
    NS.transcriptView.append({ id: 'a5', kind: 'assistant', at: 1, streaming: true, text: '后端**没事**——uvicorn 还在跑' });
    // 现在"那一份"回填才到。
    NS.transcriptView.patch('a5', { html: '<p>后端</p>' });
    assert.strictEqual(body!.textContent, '后端**没事**——uvicorn 还在跑',
      'a late reply for an older text must not overwrite the body');
  });

  // [CUSTOM- 宿主自己补齐 markdown 的那条通道（2026-10-27「进场时消息不渲染 markdown」）。
  //
  // 正常的"请求 → 回填"往返会拿 `asked`（这次问的是哪段文本）判新旧；但宿主在回放结束 /
  // 快照时**自己**渲染并下发的补丁里带着它渲染的那段 text，客户端没有"问过哪一段"这回事，
  // 一律照收。回放实测过"37 条记录只有最后一条被要过"——请求那条路会静默断掉，这条不会。
  test('a patch that carries its own text takes its html along (host prefill)', () => {
    const { NS } = loadClient();
    NS.dom.setSanitizedHtml = (node: any, html: string) => { node.textContent = html; };
    const first = assistantFoldOf(NS, { id: 'a6', kind: 'assistant', at: 1, text: '开', streaming: true });
    // 客户端问过的是最初那一小段；宿主补齐时给的是完整文本 + 它的渲染结果。
    const full = '开头**重点**结尾';
    NS.transcriptView.patch('a6', { text: full, html: '<p>rendered</p>', streaming: false });
    assert.ok(first.body!.className.includes('md'), `host-rendered html must land, got: ${first.body!.className}`);
    assert.strictEqual(first.body!.textContent, '<p>rendered</p>');

    // 反过来仍然成立：一份**只带 html**、而正文已经往前走了的回填，仍旧按 asked 丢弃。
    const second = assistantFoldOf(NS, { id: 'a7', kind: 'assistant', at: 1, text: '旧', streaming: true });
    NS.transcriptView.append({ id: 'a7', kind: 'assistant', at: 1, text: '旧加长', streaming: true });
    NS.transcriptView.patch('a7', { html: '<p>stale</p>' });
    assert.strictEqual(second.body!.textContent, '旧加长',
      'an html-only reply rendered from an older text must still be dropped');
  });

  test('the markdown rewrite lands in the body and leaves the header row intact', () => {
    const { NS } = loadClient();
    const calls: Array<{ node: any; html: string }> = [];
    NS.dom.setSanitizedHtml = (node: any, html: string) => { calls.push({ node, html }); node.textContent = html; };
    const { details, summary, body } = assistantFoldOf(NS, {
      id: 'a2', kind: 'assistant', at: 1, text: '原文', streaming: true,
    });
    assert.strictEqual(calls.length, 0, 'streaming text stays plain until the record settles');

    NS.transcriptView.patch('a2', { html: '<p>rendered</p>' });
    assert.ok(body!.className.includes('md'), `the body switches to markdown styling, got: ${body!.className}`);
    assert.strictEqual(calls.length, 1);
    assert.ok(details.querySelector('.bubble-body') === body, 'the body is the same node, still inside the fold');
    // The icon/caret used to be preserved by takeIcon/putIcon because the rewrite wiped the
    // host they lived in. They live in the summary now, so nothing can wipe them.
    const after = summaryOrder(summary);
    assert.ok(after.includes('rec-icon') && after.includes('fold-caret'), `header row lost a widget: ${after}`);
  });

  // [CUSTOM- 折叠态显示的首行**不在**正文里剪，而是 summary 里的一份预览文本：
  // 折叠时浏览器把正文整块藏起来，而那个"藏"作者样式抢不过（115 用 display 试过，失败）。
  // 预览必须跟着正文走（首次渲染 + 每次 patch 都从 applyAssistant 里刷），否则折叠态会显示上一版内容。
  test('the collapsed preview carries the first line, and follows the body', () => {
    const { NS } = loadClient();
    const { summary, body } = assistantFoldOf(NS, {
      id: 'a3', kind: 'assistant', at: 1, text: '第一行\n第二行', streaming: true,
    });
    const preview = summary.querySelector('.msg-preview') as StubNode;
    assert.ok(preview, 'the header row carries the preview');
    assert.strictEqual(preview.textContent, '第一行',
      'plain streaming text: one line, and only the first one');
    assert.strictEqual(body!.textContent, '第一行\n第二行', 'the whole text stays in the body');
    // Reading order in the header row: icon, caret, preview (INV-J ①).
    const order = summaryOrder(summary);
    assert.ok(order.startsWith('rec-icon,fold-caret,msg-preview'), `unexpected header order: ${order}`);

    // The markdown rewrite replaces the body wholesale; the preview has to come along.
    NS.dom.setSanitizedHtml = (node: any, html: string) => {
      node.childNodes = [];
      const block = new StubNode('p');
      block.textContent = html;
      node.appendChild(block);
    };
    NS.transcriptView.patch('a3', { html: '渲染后的第一段' });
    assert.strictEqual(preview.textContent, '渲染后的第一段',
      'the preview is refreshed from the RENDERED body, not from entry.text');
  });
});

suite('chat client logic: thought markdown round-trip (stub DOM)', () => {
  /** Record what the sanitizer was handed, without a real parser. */
  function recordSanitized(NS: Record<string, any>): Array<{ node: any; html: string }> {
    const calls: Array<{ node: any; html: string }> = [];
    NS.dom.setSanitizedHtml = (node: any, html: string) => {
      calls.push({ node, html });
      // Pretend to have applied it, so a test can assert on what the reader would
      // actually see (the raw text coming back is the failure mode here).
      node.textContent = html;
    };
    return calls;
  }

  test('a settled thought asks for markdown, and shows what comes back', () => {
    const { NS } = loadClient();
    const calls = recordSanitized(NS);
    const container = new StubNode('div');
    const root = renderEntry(NS, container, {
      id: 't2', kind: 'thought', at: Date.now(), text: '推理里有 `反引号` 与 - 列表', streaming: true,
    });
    const body = root.querySelector('.thought-body') as StubNode;
    assert.strictEqual(calls.length, 0, 'a STREAMING thought must stay plain text (a prefix would freeze)');
    assert.ok(!body.className.includes('md'));

    // Settled: the client keeps the collapsed thought light; opening it asks the
    // extension to render the settled markdown...
    NS.transcriptView.patch('t2', { streaming: false, elapsedMs: 900 });
    const openThought = body.parentNode as StubNode;
    openThought.open = true;
    openThought.dispatch('toggle', {});
    const asked = NS.transcriptView.pendingMarkdown() as Array<{ entryId: string; text: string }>;
    assert.deepStrictEqual(asked.map(a => a.entryId), ['t2'], 'the thought must be in the markdown batch');

    // ...and applies the answer.
    NS.transcriptView.patch('t2', { html: '<p>rendered</p>' });
    assert.strictEqual(calls.length, 1, 'the html must reach the body');
    assert.strictEqual(calls[0].node, body);
    assert.strictEqual(calls[0].html, '<p>rendered</p>');
    assert.ok(body.className.includes('md'), `body must switch to markdown styling, got: ${body.className}`);
  });

  test('a later revise does not wipe the rendered markdown back to raw text', () => {
    const { NS } = loadClient();
    recordSanitized(NS);
    const container = new StubNode('div');
    const root = renderEntry(NS, container, { id: 't3', kind: 'thought', at: Date.now(), text: '原文', streaming: true });
    NS.transcriptView.patch('t3', { streaming: false, elapsedMs: 900 });
    const body = root.querySelector('.thought-body') as StubNode;
    const openThought = body.parentNode as StubNode;
    openThought.open = true;
    openThought.dispatch('toggle', {});
    NS.transcriptView.patch('t3', { html: '<p>markdown</p>' });

    // The finalize patch carries no html; without the shared bookkeeping it would
    // re-render entry.text over the markdown the reader is looking at.
    NS.transcriptView.patch('t3', { elapsedMs: 1200 });
    assert.strictEqual(body.textContent, '<p>markdown</p>', 'the raw text must not come back');
    assert.ok(body.className.includes('md'), 'markdown styling must survive');
  });
});

// [CUSTOM- 大纲锚点与列表项（逻辑层）。只测「收哪些、每项长什么样、
// 摘要怎么截」——不测布局/拖拽，那是真浏览器的活（见文件头「桩 DOM 只测逻辑」的边界）。
suite('chat client logic: conversation outline (stub DOM)', () => {
  /** 装配一条最小可渲染链路：transcriptView 喂进 entries → outline.init → open。 */
  function renderOutline(NS: Record<string, any>, entries: Array<Record<string, unknown>>): StubNode {
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    for (const entry of entries) { NS.transcriptView.append(entry, undefined); }
    const drawer = new StubNode('div');
    // [CUSTOM- 下拉的计数区现在在 .outline-head-info 里（钉住按钮并进了
    // .outline-head 同一行），init 查的是 .outline-head-info，桩要照这个结构搭。
    const head = new StubNode('div'); head.className = 'outline-head';
    const headInfo = new StubNode('span'); headInfo.className = 'outline-head-info';
    head.appendChild(headInfo);
    const tabs = new StubNode('div');
    tabs.className = 'outline-tabs';
    tabs.setAttribute('data-outline-tabs', '');
    const list = new StubNode('div'); list.className = 'outline-list';
    drawer.appendChild(head); drawer.appendChild(tabs); drawer.appendChild(list);
    NS.outline.init(new StubNode('div'), drawer, new StubNode('button'));
    NS.outline.open();
    return drawer;
  }

  test('anchors are user+assistant only; each row carries icon / time / text / jump id / title', () => {
    const { NS } = loadClient();
    const drawer = renderOutline(NS, [
      { id: 'u1', kind: 'user', at: 1000, text: '用户消息' },
      { id: 'a1', kind: 'assistant', at: 2000, text: '助手回复' },
      { id: 'th1', kind: 'thought', at: 3000, text: '思考', streaming: true },
    ]);
    const rows = drawer.querySelectorAll('.outline-item');
    assert.strictEqual(rows.length, 2, 'only user + assistant are outline anchors');
    assert.strictEqual(rows[0].getAttribute('data-jump-id'), 'u1');
    assert.strictEqual(rows[1].getAttribute('data-jump-id'), 'a1');
    assert.ok(rows[0].querySelector('.outline-kind-user'), 'user row icon is typed (colour)');
    assert.ok(rows[1].querySelector('.outline-kind-assistant'), 'assistant row icon is typed (colour)');
    // [CUSTOM- 而且**行本身**也带 kind 类：整行的字重/颜色/缩进都靠它
    // （用户报"用户消息区分度不明显"—— 之前只有图标那一小格带 kind，整排读起来一模一样）。
    // 这条是 JS 与 CSS 之间的契约，去掉类不会有任何报错，只会静默退化成"全都一样"。
    assert.ok(rows[0].className.includes('kind-user'), 'the row carries its kind for whole-line styling');
    assert.ok(rows[1].className.includes('kind-assistant'), 'both kinds, or the list goes flat again');
    assert.ok(rows[0].querySelector('.outline-time'), 'row has a time');
    // [CUSTOM- HH:MM:SS — two colons.
    assert.strictEqual((rows[0].querySelector('.outline-time')!.textContent.match(/:/g) || []).length, 2, 'time shows seconds');
    assert.strictEqual(rows[0].querySelector('.outline-text')!.textContent, '用户消息');
    assert.ok(rows[0].title.length > 0, 'row title carries the full text for hover');
  });

  test('a pinned outline is hidden while there is nothing to navigate', () => {
    // [CUSTOM- Reported: the FIRST open of the panel showed a docked
    // "OUTLINE / No messages yet" column beside the empty state, squeezing the empty
    // state out of the middle of the panel. 045's rule ("no anchors ⇒ no outline") had
    // only ever been applied to the ☰ button; the pinned column ignored it.
    const messages = new StubNode('div');
    const drawer = new StubNode('div');
    const head = new StubNode('div'); head.className = 'outline-head';
    const headInfo = new StubNode('span'); headInfo.className = 'outline-head-info';
    const list = new StubNode('div'); list.className = 'outline-list';
    head.appendChild(headInfo);
    drawer.appendChild(head); drawer.appendChild(list);
    const sidebar = new StubNode('div'); sidebar.className = 'outline-sidebar'; sidebar.hidden = true;
    const sideHead = new StubNode('div'); sideHead.className = 'outline-head';
    const sideList = new StubNode('div'); sideList.className = 'outline-list';
    sidebar.appendChild(sideHead); sidebar.appendChild(sideList);
    const button = new StubNode('button');

    const { NS } = loadClient({
      outlineSidebar: sidebar,
      outlinePin: new StubNode('button'),
      outlineUnpin: new StubNode('button'),
      outlineResize: new StubNode('div'),
    });
    NS.transcriptView.init(messages);
    NS.outline.init(messages, drawer, button);
    // The persisted preference from an earlier run: the outline was PINNED. This is
    // the boot path that produced the screenshot.
    NS.outline.applyPrefs({ outlineMode: 'sidebar', outlineWidth: 240 });
    // The preference alone must not paint a column: pinning says WHERE the outline
    // lives, never that there is something to put in it.
    assert.strictEqual(sidebar.hidden, true, 'pinned, but nothing to navigate ⇒ no docked column');

    // boot then invalidates the outline after hydrating (here: an empty transcript).
    NS.outline.invalidate();
    assert.strictEqual(button.hidden, true, 'and no ☰ button either');

    NS.transcriptView.append({ id: 'u1', kind: 'user', at: 1, text: 'hi' }, undefined);
    // boot calls this on every append/revise; it is what re-runs the check.
    NS.outline.invalidate();
    assert.strictEqual(sidebar.hidden, false, 'the pinned column comes back with the first message');
  });

  test('invalidate re-renders on the next frame, and only when a row changed', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    const drawer = renderOutline(NS, [
      { id: 'u1', kind: 'user', at: 1000, text: 'question' },
      { id: 'a1', kind: 'assistant', at: 2000, text: 'x'.repeat(600), streaming: true },
    ]);
    const row = drawer.querySelector('.outline-item');
    NS.transcriptView.patch('a1', { text: 'x'.repeat(700) });
    NS.outline.invalidate();
    assert.strictEqual(drawer.querySelector('.outline-item'), row, 'a chunk past the label/title cut keeps the rows (hover/focus survive)');
    NS.transcriptView.patch('u1', { text: 'edited question' });
    NS.outline.invalidate();
    assert.notStrictEqual(drawer.querySelector('.outline-item'), row, 'a visible change rebuilds');
  });

  test('label truncates to 80 chars with an ellipsis', () => {
    const { NS } = loadClient();
    const drawer = renderOutline(NS, [{ id: 'u1', kind: 'user', at: 1000, text: 'x'.repeat(200) }]);
    const row = drawer.querySelector('.outline-item')!;
    const label = row.querySelector('.outline-text')!.textContent;
    assert.ok(label.length <= 81, `truncated label (got ${label.length} chars)`);
    assert.ok(label.endsWith('…'), 'ends with an ellipsis');
  });

  test('Cards tab lists every record with its type and tool name', () => {
    const { NS } = loadClient();
    const drawer = renderOutline(NS, [
      { id: 'u1', kind: 'user', at: 1000, text: '用户消息' },
      { id: 'a1', kind: 'assistant', at: 2000, text: '助手回复', streaming: false },
      {
        id: 't1', kind: 'tool', at: 3000, toolCallId: 'tc1',
        toolView: { toolCallId: 'tc1', title: 'npm test', kind: 'execute', status: 'completed', toolName: 'Bash' },
      },
    ]);
    const tabs = drawer.querySelectorAll('[data-outline-tab]');
    assert.strictEqual(tabs.length, 2, 'both tabs are rendered');
    const cardsTab = tabs.find(t => t.getAttribute('data-outline-tab') === 'cards')!;
    cardsTab.dispatch('click', { preventDefault: () => {}, stopPropagation: () => {} });

    const rows = drawer.querySelectorAll('.outline-item');
    assert.strictEqual(rows.length, 3, 'Cards shows every record, messages included');
    const tool = rows.find(r => r.getAttribute('data-card-kind') === 'tool')!;
    assert.ok(tool, 'the tool record has a card row');
    assert.strictEqual(tool.querySelector('.outline-type')!.textContent, 'Bash');
    assert.strictEqual(tool.querySelector('.outline-text')!.textContent, 'npm test');
    assert.ok(drawer.querySelector('.outline-head-info')!.textContent.includes('3 cards'));
  });

  test('a tool-only transcript still exposes the outline', () => {
    const { NS } = loadClient({
      outlinePin: new StubNode('button'),
      outlineUnpin: new StubNode('button'),
      outlineResize: new StubNode('div'),
    });
    const messages = new StubNode('div');
    const drawer = new StubNode('div');
    const head = new StubNode('div'); head.className = 'outline-head';
    const info = new StubNode('span'); info.className = 'outline-head-info';
    head.appendChild(info);
    const list = new StubNode('div'); list.className = 'outline-list';
    drawer.appendChild(head); drawer.appendChild(list);
    const button = new StubNode('button');
    NS.transcriptView.init(messages);
    NS.outline.init(messages, drawer, button);
    NS.transcriptView.append({
      id: 't1', kind: 'tool', at: 1, toolCallId: 'tc1',
      toolView: { toolCallId: 'tc1', title: 'Bash', kind: 'execute', status: 'completed', toolName: 'Bash' },
    }, undefined);
    NS.outline.invalidate();
    assert.strictEqual(button.hidden, false, 'cards are navigable without any message');

    NS.outline.open();
    NS.outline.setTab('cards', false);
    assert.strictEqual(drawer.querySelectorAll('.outline-item').length, 1);
  });

  test('switching the tab persists outlineTab and applyPrefs restores it', () => {
    const { NS } = loadClient();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    const drawer = renderOutline(NS, [{ id: 'u1', kind: 'user', at: 1000, text: 'hi' }]);
    NS.outline.setTab('cards', true);
    assert.strictEqual(posted[posted.length - 1].outlineTab, 'cards');

    NS.outline.setTab('messages', false);
    NS.outline.applyPrefs({ outlineTab: 'cards' });
    const active = drawer.querySelectorAll('.outline-tab')
      .find(t => t.classList.contains('active'))!;
    assert.strictEqual(active.getAttribute('data-outline-tab'), 'cards');
  });
});

suite('chat client logic: tab strip (stub DOM)', () => {
  // [CUSTOM- Two interaction defects the audit found in the strip:
  // the per-tab × was its own tab stop (defeating the roving tabindex), and the header's
  // directory button stayed visible — and clickable — with nothing focused.

  function tabStrip(): { NS: Record<string, any>; els: Record<string, StubNode>; doc: Record<string, any>; pop: ReturnType<typeof popoverElements> } {
    const pop = popoverElements();
    const els: Record<string, StubNode> = {
      tabStrip: new StubNode('div'),
      tabs: new StubNode('div'),
      cwdBtn: new StubNode('button'),
      newTab: new StubNode('button'),
      popover: pop.root,
    };
    // [CUSTOM- 落点监听挂在条带上，所以桩里 #tabs 必须是它的子节点 ——
    // 否则 stripEl.querySelectorAll('.tab') 一个都找不到（桩的 dispatch 也不冒泡）。
    els.tabStrip.appendChild(els.tabs);
    const { NS, doc } = loadClient(els);
    NS.tabs.init();
    // Groups start suspended until boot knows whether the restore card is up; most of
    // these tests exercise the normal (no-restore) state.
    NS.tabs.setGroupsSuspended(false);
    NS.popover.install();
    return { NS, els, doc, pop };
  }

  const summary = (id: string) => ({
    sessionId: id, agentName: 'Claude Code', title: 'a session', cwd: '/tmp',
    createdAt: '', loading: false, running: false, unread: false,
  });

  test('relative shortcuts follow displayed live tab order and wrap', () => {
    const { NS } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.applyPrefs({ tabOrder: ['s3', 's1', 's2'] });
    NS.tabs.setFocus(summary('s1'));
    NS.tabs.activateRelative(1);
    assert.deepStrictEqual(posted.pop(), { type: 'focusSession', sessionId: 's2' });
    NS.tabs.activateRelative(1);
    assert.deepStrictEqual(posted.pop(), { type: 'focusSession', sessionId: 's3' });
    NS.tabs.activateRelative(-1);
    assert.deepStrictEqual(posted.pop(), { type: 'focusSession', sessionId: 's2' });
  });

  // [CUSTOM- F2 的落点：与右键 Rename 同一个面板内输入浮层，锚在当前活动 tab。
  test('renameActive opens the rename popover for the focused session', () => {
    const { NS, pop } = tabStrip();
    NS.tabs.setSessions([summary('s1')]);
    NS.tabs.setFocus(summary('s1'));
    const ok = NS.tabs.renameActive({ preventDefault: () => {}, stopPropagation: () => {} });
    assert.strictEqual(ok, true);
    assert.strictEqual(pop.root.hidden, false, 'the rename popover shows');
    assert.strictEqual(pop.input.value, 'a session');
  });

  // [CUSTOM- The dot carries two independent signals, which is the whole
  // point of the change: the COLOUR says what the session is doing, the RING says it is
  // working. They cannot be collapsed into one — a turn parked on a permission prompt is
  // both "running" and "waiting", and the reader has to see that nothing moves until they
  // answer while the turn itself is still alive.
  test('the tab dot keeps "what state" and "is it working" apart', () => {
    const { NS, els } = tabStrip();
    const dotFor = (over: Record<string, unknown>) => {
      NS.tabs.setSessions([{ ...summary('s1'), ...over }]);
      return els.tabs.querySelector('.tab-dot') as StubNode;
    };
    // A plain session: neutral colour, no ring.
    assert.strictEqual(dotFor({}).className, 'tab-dot');
    // Running: coloured, and ringed.
    assert.strictEqual(dotFor({ running: true }).className, 'tab-dot running busy');
    // Waiting wins the COLOUR (nothing advances without the reader), while the ring stays
    // (the turn it is parked on is still alive).
    assert.strictEqual(dotFor({ running: true, waiting: true }).className, 'tab-dot waiting busy');
    // Waiting with nothing running: colour only — and that absence is the message.
    assert.strictEqual(dotFor({ waiting: true }).className, 'tab-dot waiting');
    // Loading a replay is "working" too.
    assert.strictEqual(dotFor({ loading: true }).className, 'tab-dot loading busy');
    // Unread is a hint about the past, not activity happening now.
    assert.strictEqual(dotFor({ unread: true }).className, 'tab-dot attention');
  });

  // [CUSTOM-228 The number of letters is the ONLY input to the badge's type size and to
  // how the letters are arranged (styles.ts keys off [data-len]), so the count has to ride
  // on the dot. 229: the dot carries the STATE colour as well, and a colour has no name —
  // so the tooltip is two lines, the path and the state in words.
  // What a stub DOM CANNOT check is the layout itself (9.1px vs 7px, one row vs a 2-column
  // grid): that is `scripts/preview-records.mjs` #tabsprobe's job — see `letterRows`.
  test('the directory badge declares its letter count and shows the path on hover', () => {
    const { NS, els, doc } = tabStrip();
    const tipFor = (dot: StubNode) => {
      dot.parentNode!.dispatch('mouseover', { target: dot });
      const tip = (doc.body as StubNode).querySelector('.tab-tip')!;
      assert.ok(tip, 'hover creates the tooltip');
      return {
        lines: tip.childNodes.map(n => n.textContent),
        dims: tip.childNodes.map(n => n.className.includes('dim')),
      };
    };
    const dotFor = (cwd: string) => {
      NS.tabs.setSessions([{ ...summary('s1'), cwd }]);
      return els.tabs.querySelector('.tab-dot') as StubNode;
    };
    // The four tiers the CSS defines, one fixture each.
    const one = dotFor('/work/pavilion');
    assert.strictEqual(one.textContent, 'P');
    assert.strictEqual(one.getAttribute('data-len'), '1');
    // [CUSTOM- 2026-10-27：路径不再带 'Dir:' 前缀；State 一行用灰色（dim）。
    assert.deepStrictEqual(tipFor(one), {
      lines: ['/work/pavilion', 'State: Idle'], dims: [false, true],
    });

    const two = dotFor('/work/alpha-beta');
    assert.strictEqual(two.textContent, 'AB');
    assert.strictEqual(two.getAttribute('data-len'), '2');

    const three = dotFor('/work/alpha-beta-gamma');
    assert.strictEqual(three.textContent, 'ABG');
    assert.strictEqual(three.getAttribute('data-len'), '3');

    const four = dotFor('/work/alpha-beta-gamma-delta');
    assert.strictEqual(four.textContent, 'ABGD');
    assert.strictEqual(four.getAttribute('data-len'), '4');

    // No directory to abbreviate => no tier at all, so the dot keeps the default size
    // instead of claiming a tier it has no letters for. (Draft and restore dots take the
    // same branch — they carry no letters either.) The state still gets its own line: a
    // dot with no tooltip at all would be a badge that explains nothing.
    const none = dotFor('');
    assert.strictEqual(none.textContent, '');
    assert.strictEqual(none.getAttribute('data-len'), null);
    assert.deepStrictEqual(tipFor(none), { lines: ['State: Idle'], dims: [true] });
  });

  // [CUSTOM-229 The colour says the state, but a colour has no name and the strip has no
  // legend — so the same state is repeated in words on the tooltip. The mapping has to
  // agree with dotClass line for line: if the two ever drift, the colour and the text
  // contradict each other about the same session.
  test('the badge tooltip names the state, ranked like the colour', () => {
    const { NS, els, doc } = tabStrip();
    const stateFor = (over: Record<string, unknown>) => {
      NS.tabs.setSessions([{ ...summary('s1'), cwd: '/work/pavilion', ...over }]);
      const dot = els.tabs.querySelector('.tab-dot') as StubNode;
      dot.parentNode!.dispatch('mouseover', { target: dot });
      const tip = (doc.body as StubNode).querySelector('.tab-tip')!;
      return tip.childNodes.map(n => n.textContent).join(' / ');
    };
    assert.strictEqual(stateFor({}), '/work/pavilion / State: Idle');
    assert.strictEqual(stateFor({ running: true }), '/work/pavilion / State: Turn in progress');
    assert.strictEqual(stateFor({ running: true, subagentsRunning: 1 }),
      '/work/pavilion / State: 1 sub-agent running', '主轮次结束后子 agent 仍在跑：不能显示 Idle');
    assert.strictEqual(stateFor({ running: true, subagentsRunning: 2 }),
      '/work/pavilion / State: 2 sub-agents running');
    // Waiting outranks running: the turn is alive either way, and only this one is stuck on
    // the reader — the colour ranks them the same way.
    assert.strictEqual(
      stateFor({ running: true, waiting: true }),
      '/work/pavilion / State: Waiting for your answer');
    assert.strictEqual(stateFor({ loading: true }), '/work/pavilion / State: Loading history');
    assert.strictEqual(stateFor({ unread: true }), '/work/pavilion / State: New output in the background');
  });

  test('session tab tooltip: the label is normal, the session id is grey', () => {
    const { NS, els, doc } = tabStrip();
    NS.tabs.setSessions([{ ...summary('s1'), title: 'alpha' }]);
    const tab = els.tabs.querySelector('.tab') as StubNode;
    const label = tab.querySelector('.tab-label')!.textContent;
    tab.dispatch('mouseover', { target: tab });
    const tip = (doc.body as StubNode).querySelector('.tab-tip')!;
    assert.deepStrictEqual(tip.childNodes.map(n => n.textContent), [label, 's1']);
    assert.deepStrictEqual(tip.childNodes.map(n => n.className.includes('dim')), [false, true]);
  });

  test('the close button is out of the tab order; exactly one tab is tabbable', () => {
    const { NS, els } = tabStrip();
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);

    const closes = els.tabs.querySelectorAll('.tab-close');
    assert.strictEqual(closes.length, 3, 'one close button per tab');
    for (const close of closes) {
      assert.strictEqual(close.tabIndex, -1, 'the × must not be a tab stop of its own');
    }
    const tabbable = els.tabs.querySelectorAll('.tab').filter(t => t.tabIndex === 0);
    assert.strictEqual(tabbable.length, 1, 'roving tabindex: exactly one tab reachable by Tab');
  });

  test('the address bar shows the default directory — not clickable — with nothing focused (199)', () => {
    const { NS, els } = tabStrip();
    NS.tabs.setDefaultCwd('/work/default');
    // [CUSTOM- 090 当初整格隐藏，代价是这一行失去了唯一的弹性项
    // （.session-title 是 flex: 1）⇒ Times 那一组右侧控件整组滑到左边、地址栏位置空着。
    // 现在它显示"下次会话会建在哪"，但**禁用** —— 090 反对的其实是"点开抽屉、抽屉却在讲
    // 一个没有会话的面板"，禁用后抽屉根本打不开，那条顾虑按构造成立。
    NS.tabs.setFocus(null);
    assert.strictEqual(els.cwdBtn.hidden, false, 'no longer hidden');
    assert.strictEqual(els.cwdBtn.disabled, true, 'nothing to pick a directory for yet');
    assert.strictEqual(els.cwdBtn.textContent, '/work/default');

    // A session has a directory — and the button is live again…
    NS.tabs.setFocus(summary('s1'));
    assert.strictEqual(els.cwdBtn.hidden, false);
    assert.strictEqual(els.cwdBtn.disabled, false);
    // …and so does a draft (that is what the drawer is for).
    NS.tabs.setDraftFocus({ draftId: 'd1', cwd: '/tmp/x' });
    assert.strictEqual(els.cwdBtn.disabled, false);
    assert.strictEqual(els.cwdBtn.textContent, '/tmp/x');
    // A draft that has not picked one yet falls back to the same wording as the empty state.
    NS.tabs.setDraftFocus({ draftId: 'd1' });
    assert.strictEqual(els.cwdBtn.textContent, '/work/default');
  });

  test('the empty address bar has a wording of its own before the host value arrives (199)', () => {
    const { NS, els } = tabStrip();
    NS.tabs.setFocus(null);
    assert.strictEqual(els.cwdBtn.textContent, 'Default directory');
    // 宿主值后到也要重绘（boot 里 setDefaultCwd 排在 applyFocus 之前，但两个面/迟到都算）。
    NS.tabs.setDefaultCwd('/late/arrival');
    assert.strictEqual(els.cwdBtn.textContent, '/late/arrival');
  });

  // [CUSTOM- 2026-10-30：地址栏目录按钮的 tooltip 只留目录路径，不再附带 SessionId。
  test('the address-bar tooltip carries the directory only (no session id)', () => {
    const { NS, els } = tabStrip();
    NS.tabs.setFocus(summary('s-secret'));
    assert.strictEqual(els.cwdBtn.title, '/tmp');
    assert.ok(!String(els.cwdBtn.title).includes('s-secret'));
  });

  // [CUSTOM- 手工排序：按住左键把 tab 拖到目标位置，顺序就变成那样，并且
  // **立刻落盘**（setUiPref → globalState）—— 顺序是工作区级的，另一个面/下次重开面板看到同一条。
  // [CUSTOM- 落点是**指针在条带上的横坐标**（不再要求"命中某个 tab 元素"）：
  // 下面三条用例分别落在左半边、tab 之间的缝隙、最后一个 tab 右边的空白 —— 后两种正是 198
  // 没有落点、松手即复位的现场。
  function orderOf(els: Record<string, StubNode>): Array<string | null> {
    return els.tabs.querySelectorAll('.tab').map(t => t.getAttribute('data-session-id'));
  }

  /**
   * 给条带上的 tab 排一个确定的横向几何：各 `width` 宽、从 `left` 起每隔 `step` 一个。
   * 返回各 tab 的中点与"落在第一、二个之间的缝隙里"的 x。
   */
  function layOut(tabs: StubNode[], left = 100, width = 40, step = 60) {
    const mids: number[] = [];
    for (let i = 0; i < tabs.length; i++) {
      tabs[i].rectLeft = left + i * step;
      tabs[i].rectWidth = width;
      mids.push(left + i * step + width / 2);
    }
    return { mids, gap: left + width + (step - width) / 2, past: left + tabs.length * step + width };
  }

  /** 条带上派发的拖拽事件（落点监听在条带上，不在 tab 上）。 */
  function dragOver(strip: StubNode, clientX: number) {
    strip.dispatch('dragover', { preventDefault: () => {}, clientX, dataTransfer: { dropEffect: '' } });
  }

  function dropAt(strip: StubNode, clientX: number | null) {
    const event: Record<string, unknown> = { preventDefault: () => {} };
    if (clientX !== null) { event.clientX = clientX; }
    strip.dispatch('drop', event);
  }

  /** The floating insertion line (one element per document). */
  function insertLine(doc: any): StubNode {
    const nodes = doc.body.querySelectorAll('.tab-insert');
    return nodes[nodes.length - 1];
  }

  test('dragging a tab to the left half of another inserts it in front, and saves the order (198)', () => {
    const { NS, els, doc } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    assert.deepStrictEqual(orderOf(els), ['s1', 's2', 's3'], 'the host order until you drag');

    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);

    tabs[1].dispatch('dragstart', {
      target: tabs[1], preventDefault: () => {}, dataTransfer: { setData: () => {}, effectAllowed: '' },
    });
    assert.ok(String(tabs[1].className).includes('dragging'), 'the tab being moved says so');

    // 指针落在第一个 tab 的左半边 ⇒ 插到它前面。
    dragOver(els.tabStrip, box.mids[0] - 10);
    assert.strictEqual(insertLine(doc).hidden, false, 'the landing side is drawn');
    dropAt(els.tabStrip, box.mids[0] - 10);

    assert.deepStrictEqual(orderOf(els), ['s2', 's1', 's3'], 'moved in front of the target');
    const saved = posted.filter(m => m.type === 'setUiPref');
    assert.strictEqual(saved.length, 1, 'exactly one write per drop');
    assert.deepStrictEqual(saved[0].tabOrder, ['s2', 's1', 's3'], 'and it carries the whole order');
    assert.strictEqual(insertLine(doc).hidden, true, 'no leftover landing line');
    assert.ok(!String(tabs[1].className).includes('dragging'), 'no leftover drag state');
  });

  test('dropping past the last tab — its right-hand空白 — moves the tab to the end (201)', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);

    tabs[0].dispatch('dragstart', { target: tabs[0], preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    // 那片空白属于 .tab-strip（'.tabs' 是 flex: 0 0 auto）——198 时它没有任何 drop 目标。
    dropAt(els.tabStrip, box.past);
    assert.deepStrictEqual(orderOf(els), ['s2', 's3', 's1'], 'moved to the end');
    assert.deepStrictEqual(
      (posted.find(m => m.type === 'setUiPref') as { tabOrder: string[] }).tabOrder,
      ['s2', 's3', 's1']);
  });

  // [CUSTOM- 2026-11-10 用户报：重启编辑器后，待恢复（未 load，斜体）的 tab 拖不动，
  // 别的正常 tab 也插不进它们之间。根因是它们既没有 draggable、也不在落点边界里。
  // 它们本来就和真会话共用同一张 tabOrder，现在一并参与拖拽与排序。
  test('restored tabs are draggable, and loaded tabs can be inserted among them', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1')]);
    NS.tabs.setRestoring([
      { agentName: 'Claude Code', sessionId: 'r2', cwd: '/tmp', title: 'restored two' },
      { agentName: 'Claude Code', sessionId: 'r3', cwd: '/tmp', title: 'restored three' },
    ]);
    const order = () => els.tabs.querySelectorAll('.tab').map(t =>
      t.getAttribute('data-session-id') || t.getAttribute('data-restore-id'));
    assert.deepStrictEqual(order(), ['s1', 'r2', 'r3']);
    const tabs = els.tabs.querySelectorAll('.tab');
    assert.strictEqual(tabs[1].getAttribute('draggable'), 'true', '待恢复的 tab 也可拖拽');
    const box = layOut(tabs);

    tabs[2].dispatch('dragstart', {
      target: tabs[2], preventDefault: () => {}, dataTransfer: { setData: () => {} },
    });
    dragOver(els.tabStrip, box.mids[0] - 10);
    dropAt(els.tabStrip, box.mids[0] - 10);

    assert.deepStrictEqual(order(), ['r3', 's1', 'r2'], '恢复的页签插到了真会话前面');
    assert.deepStrictEqual(
      (posted.find(m => m.type === 'setUiPref') as { tabOrder: string[] }).tabOrder,
      ['r3', 's1', 'r2'], '真会话与待恢复共用同一张顺序');
  });

  test('dropping into the gap between two tabs still lands (201)', () => {
    const { NS, els, doc } = tabStrip();
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);

    tabs[2].dispatch('dragstart', { target: tabs[2], preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, box.gap);
    // 缝隙落在第一个与第二个之间 ⇒ 插入线可用（位置见 §2.1 的分组用例）。
    assert.strictEqual(insertLine(doc).hidden, false, 'the gap belongs to the next tab');
    dropAt(els.tabStrip, box.gap);
    assert.deepStrictEqual(orderOf(els), ['s1', 's3', 's2']);
  });

  // [CUSTOM- 2026-11-12：草稿现在也是落点（它可拖、也可被别的 tab 插到前后）。
  // 拖到条带最右侧仍然等于"会话排到最后一个会话之后"，草稿自身不被带动。
  test('a draft tab is a landing mark now, and dropping past it keeps it last (201)', () => {
    const { NS, els, doc } = tabStrip();
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    NS.tabs.setDrafts([{ draftId: 'd1' }], 'd1');
    const tabs = els.tabs.querySelectorAll('.tab');
    layOut(tabs);
    const draftTab = tabs[tabs.length - 1];
    assert.strictEqual(draftTab.getAttribute('data-draft-id'), 'd1', 'the draft sits last');

    tabs[0].dispatch('dragstart', { target: tabs[0], preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, 10000);
    assert.strictEqual(insertLine(doc).hidden, false, 'the insertion line follows the pointer past the draft');
    dropAt(els.tabStrip, 10000);
    assert.deepStrictEqual(orderOf(els).slice(0, 2), ['s2', 's1'], 'and the drop means "after the last session"');
  });

  // [CUSTOM- 2026-11-12 用户要求：草稿（New Session）也能拖拽排序，右键"在右侧新建"
  // 要把草稿插到指定 tab 右边。草稿顺序只在客户端内存（draftOrder / draftAfter），
  // 不写宿主的 tabOrder —— 刷新后草稿本来就没了。
  test('draft tabs can be anchored to the right of a session and dragged', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.setDrafts([{ draftId: 'd1', cwd: null }], null);
    const order = () => els.tabs.querySelectorAll('.tab').map(t =>
      t.getAttribute('data-session-id') || t.getAttribute('data-draft-id'));
    assert.deepStrictEqual(order(), ['s1', 's2', 's3', 'd1'], 'without an anchor a draft stays last');

    NS.tabs.placeDraftAfter('d1', 's1');
    assert.deepStrictEqual(order(), ['s1', 'd1', 's2', 's3'], 'anchored to the right of s1');

    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);
    // 拖草稿（tabs[1]）到 s2 的右半边 ⇒ 锚点变成 s2。
    tabs[1].dispatch('dragstart', {
      target: tabs[1], preventDefault: () => {}, dataTransfer: { setData: () => {} },
    });
    dropAt(els.tabStrip, box.mids[2] + 10);
    assert.deepStrictEqual(order(), ['s1', 's2', 'd1', 's3'], 'the draft follows s2');
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 0,
      'draft order is client-local (not the host tabOrder)');
  });

  // [CUSTOM- 2026-11-12 用户要求：tab 多时压缩宽度而不是直接横向滚动。
  // 两级：先隐藏标签文字，仍放不下再隐藏关闭按钮；桩 DOM 没有布局就不加类。
  test('the strip compacts tab labels, then the close buttons, before scrolling', () => {
    const { NS, els } = tabStrip();
    NS.tabs.setSessions([summary('s1')]);
    assert.strictEqual(els.tabs.className, 'tabs', 'no layout in the stub ⇒ no density class');
    els.tabs.scrollWidth = 600;
    els.tabs.clientWidth = 400;
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    assert.ok(String(els.tabs.className).includes('compact'), 'overflowing tabs hide their labels');
    assert.ok(String(els.tabs.className).includes('tight'), 'still overflowing ⇒ close buttons go too');
  });

  test('leaving the strip clears the line but keeps the drag alive (201)', () => {
    const { NS, els, doc } = tabStrip();
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);

    tabs[1].dispatch('dragstart', { target: tabs[1], preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, box.mids[0] - 10);
    assert.strictEqual(insertLine(doc).hidden, false);

    els.tabStrip.dispatch('dragleave', { relatedTarget: null });
    assert.strictEqual(insertLine(doc).hidden, true, 'the line goes away with the pointer');
    // 指示线是"此刻落在哪"的提示，不是拖动本身：回来还能落。
    dropAt(els.tabStrip, box.mids[0] - 10);
    assert.deepStrictEqual(orderOf(els), ['s2', 's1']);
  });

  test('a drop with no coordinates, and a drop back onto your own place, change nothing (201)', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);

    tabs[1].dispatch('dragstart', { target: tabs[1], preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dropAt(els.tabStrip, null);
    assert.deepStrictEqual(orderOf(els), ['s1', 's2', 's3'], 'no coordinates = no landing point');
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 0, 'and nothing is written');

    // 指针过了自己的中点 = 落在自己的位置上 ⇒ 顺序没变，就不该白写一次 globalState。
    tabs[1].dispatch('dragstart', { target: tabs[1], preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dropAt(els.tabStrip, box.mids[1] + 5);
    assert.deepStrictEqual(orderOf(els), ['s1', 's2', 's3']);
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 0, 'an unchanged order is not a write');
  });

  // [CUSTOM- 2026-12-03 页签分组（群组模式）：分组段、组图标收起、归属与持久化。
  test('groups render as segments; the pill collapses its members and persists', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [
          { id: 'g1', name: 'Core work', color: 'blue' },
          { id: 'g2', name: 'Ops', color: 'red' },
        ],
        assignments: { s1: 'g1', s2: 'g1', s3: 'g2' },
        collapsed: [],
      },
    });

    let segments = els.tabs.querySelectorAll('.tab-group');
    assert.strictEqual(segments.length, 2, 'one segment per group');
    const first = segments.find(s => s.getAttribute('data-group-id') === 'g1')!;
    const pill = first.querySelector('[data-group-pill]')!;
    assert.strictEqual(first.querySelectorAll('.tab').length, 2, 'both members sit inside the segment');
    assert.strictEqual(pill.getAttribute('aria-expanded'), 'true');
    assert.strictEqual(pill.querySelector('.tab-group-badge')!.textContent, 'CW',
      'the group badge is derived from the name');

    dispatchClick(pill, {});
    segments = els.tabs.querySelectorAll('.tab-group');
    const collapsed = segments.find(s => s.getAttribute('data-group-id') === 'g1')!;
    assert.strictEqual(collapsed.querySelectorAll('.tab').length, 0, 'collapsing hides the members');
    assert.strictEqual(
      collapsed.querySelector('[data-group-pill]')!.getAttribute('aria-expanded'), 'false');
    const saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabGroups: { collapsed: string[]; groups: unknown[] };
    };
    assert.deepStrictEqual(saved.tabGroups.collapsed, ['g1']);
    assert.strictEqual(saved.tabGroups.groups.length, 2, 'the groups travel with the collapse state');
  });

  test('creating a group from a session moves it into that segment and persists', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2')]);

    const groupId = NS.tabs.createGroupForSession('s1', 'Alpha') as string;
    assert.ok(groupId, 'a group id comes back');
    const segments = els.tabs.querySelectorAll('.tab-group');
    const groupSegment = segments.find(s => s.getAttribute('data-group-id') === groupId)!;
    assert.strictEqual(groupSegment.querySelectorAll('.tab').length, 1);
    assert.strictEqual(groupSegment.querySelector('.tab')!.getAttribute('data-session-id'), 's1');
    const saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabGroups: { groups: Array<{ name: string }>; assignments: Record<string, string> };
    };
    assert.strictEqual(saved.tabGroups.groups[0].name, 'Alpha');
    assert.strictEqual(saved.tabGroups.assignments.s1, groupId);

    NS.tabs.removeSessionFromGroup('s1');
    const after = els.tabs.querySelectorAll('.tab-group')
      .find(s => s.getAttribute('data-group-id') === groupId)!;
    assert.strictEqual(after.querySelectorAll('.tab').length, 0,
      'the empty group keeps its pill so it stays manageable');
    assert.strictEqual(els.tabs.querySelectorAll('.tab').length, 2,
      'both sessions are back in the ungrouped run');
  });

  test('groups stay hidden while the restore card is up', () => {
    const { NS, els } = tabStrip();
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [{ id: 'g1', name: 'Core', color: 'blue' }],
        assignments: { s1: 'g1' },
        collapsed: [],
      },
    });
    NS.tabs.setGroupsSuspended(true);
    assert.strictEqual(els.tabs.querySelectorAll('.tab-group[data-group-id]').length, 0,
      'no group icons before the user answers the restore prompt');
    NS.tabs.setGroupsSuspended(false);
    assert.strictEqual(els.tabs.querySelectorAll('.tab-group[data-group-id]').length, 1,
      'Restore brings the group segments back with the tabs');
  });

  test('a tab can be dragged into another group and back out to ungrouped', () => {
    const { NS, els, doc } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [{ id: 'g1', name: 'Core', color: 'blue' }],
        assignments: { s1: 'g1' },
        collapsed: [],
      },
    });
    const layout = () => {
      const segments = els.tabs.querySelectorAll('.tab-group');
      const group = segments.find(s => s.getAttribute('data-group-id') === 'g1')!;
      group.rectLeft = 240; group.rectWidth = 120;
      const tabs = els.tabs.querySelectorAll('.tab');
      for (let i = 0; i < tabs.length; i++) {
        tabs[i].rectLeft = 100 + i * 60; tabs[i].rectWidth = 40;
      }
      return { tabs };
    };

    let view = layout();
    const s2 = view.tabs.find(t => t.getAttribute('data-session-id') === 's2')!;
    s2.dispatch('dragstart', { target: s2, preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, 260);
    const targetSegment = els.tabs.querySelectorAll('.tab-group')
      .find(s => s.getAttribute('data-group-id') === 'g1')!;
    assert.ok(String(targetSegment.className).includes('drop-target'),
      'the target group is highlighted as a whole');
    assert.strictEqual(insertLine(doc).hidden, false,
      'and the insertion line is shown inside the target group');
    dropAt(els.tabStrip, 260);
    let saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabOrder: string[]; tabGroups: { assignments: Record<string, string> };
    };
    assert.strictEqual(saved.tabGroups.assignments.s2, 'g1', 'dropped into the target group');
    assert.ok(saved.tabOrder.indexOf('s2') >= 0);

    view = layout();
    const s1 = view.tabs.find(t => t.getAttribute('data-session-id') === 's1')!;
    s1.dispatch('dragstart', { target: s1, preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, 500);
    assert.strictEqual(insertLine(doc).hidden, false,
      'dragging out of a group shows an insertion line in the ungrouped run');
    dropAt(els.tabStrip, 500);
    saved = posted.filter(m => m.type === 'setUiPref').pop() as typeof saved;
    assert.strictEqual(saved.tabGroups.assignments.s1, undefined, 'dropped outside → back to ungrouped');
  });

  test('a group pill can be dragged to reorder the group segments', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [
          { id: 'g1', name: 'Core', color: 'blue' },
          { id: 'g2', name: 'Ops', color: 'red' },
        ],
        assignments: { s1: 'g1', s2: 'g2' },
        collapsed: [],
      },
    });
    let segments = els.tabs.querySelectorAll('.tab-group')
      .filter(s => s.getAttribute('data-group-id'));
    segments[0].rectLeft = 100; segments[0].rectWidth = 80;
    segments[1].rectLeft = 240; segments[1].rectWidth = 80;
    const pill = segments[1].querySelector('[data-group-pill]')!;
    pill.dispatch('dragstart', {
      target: pill, preventDefault: () => {}, stopPropagation: () => {},
      dataTransfer: { setData: () => {} },
    });
    dragOver(els.tabStrip, 110);
    dropAt(els.tabStrip, 110);
    const saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabGroups: { groups: Array<{ id: string }> };
    };
    assert.deepStrictEqual(saved.tabGroups.groups.map(g => g.id), ['g2', 'g1'],
      'the dragged group moves to the pointer slot');
    segments = els.tabs.querySelectorAll('.tab-group').filter(s => s.getAttribute('data-group-id'));
    assert.strictEqual(segments[0].getAttribute('data-group-id'), 'g2');
  });

  // [CUSTOM- 2026-12-03 用户报：未分组页签拖不进两个分组之间；分组图标也拖不到
  // 两个未分组页签中间。混合 layout 顺序让这两种落点都成立。
  test('an ungrouped tab can land between two group segments', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [
          { id: 'g1', name: 'One', color: 'blue' },
          { id: 'g2', name: 'Two', color: 'red' },
        ],
        assignments: { s1: 'g1', s3: 'g2' },
        collapsed: [],
      },
    });
    const tabs = els.tabs.querySelectorAll('.tab');
    const s2 = tabs.find(t => t.getAttribute('data-session-id') === 's2')!;
    s2.rectLeft = 100; s2.rectWidth = 40;
    const segments = els.tabs.querySelectorAll('.tab-group');
    const g1 = segments.find(s => s.getAttribute('data-group-id') === 'g1')!;
    const g2 = segments.find(s => s.getAttribute('data-group-id') === 'g2')!;
    g1.rectLeft = 200; g1.rectWidth = 80;
    g2.rectLeft = 320; g2.rectWidth = 80;
    for (const tab of tabs) {
      if (tab === s2) { continue; }
      tab.rectLeft = 230; tab.rectWidth = 30;
    }

    s2.dispatch('dragstart', { target: s2, preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, 300); // the gap between g1 and g2
    dropAt(els.tabStrip, 300);

    const saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabOrder: string[]; tabGroups: { layout: string[]; assignments: Record<string, string> };
    };
    assert.strictEqual(saved.tabGroups.assignments.s2, undefined, 'still ungrouped');
    assert.deepStrictEqual(saved.tabGroups.layout,
      ['group:g1', 'tab:s2', 'group:g2'], 'the bare tab sits between the two segments');
    assert.deepStrictEqual(saved.tabOrder, ['s1', 's2', 's3']);
  });

  test('a group segment can be dragged between two ungrouped tabs', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [{ id: 'g1', name: 'Core', color: 'blue' }],
        assignments: { s3: 'g1' },
        collapsed: [],
      },
    });
    const tabs = els.tabs.querySelectorAll('.tab');
    const s1 = tabs.find(t => t.getAttribute('data-session-id') === 's1')!;
    const s2 = tabs.find(t => t.getAttribute('data-session-id') === 's2')!;
    s1.rectLeft = 100; s1.rectWidth = 40;
    s2.rectLeft = 200; s2.rectWidth = 40;
    const segment = els.tabs.querySelectorAll('.tab-group')
      .find(s => s.getAttribute('data-group-id') === 'g1')!;
    segment.rectLeft = 300; segment.rectWidth = 80;
    const pill = segment.querySelector('[data-group-pill]')!;
    pill.rectLeft = 300; pill.rectWidth = 30;

    pill.dispatch('dragstart', {
      target: pill, preventDefault: () => {}, stopPropagation: () => {},
      dataTransfer: { setData: () => {} },
    });
    dragOver(els.tabStrip, 160); // between s1 and s2
    dropAt(els.tabStrip, 160);

    const saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabGroups: { layout: string[] };
    };
    assert.deepStrictEqual(saved.tabGroups.layout,
      ['tab:s1', 'group:g1', 'tab:s2'], 'the group segment moved between the bare tabs');
    const segments = els.tabs.querySelectorAll('.tab-group');
    assert.strictEqual(segments[0].getAttribute('data-group-id'), 'g1');
    const order = els.tabs.childNodes.map(n =>
      n.getAttribute('data-session-id') || n.getAttribute('data-group-id') || '').filter(Boolean);
    assert.deepStrictEqual(order.slice(0, 3), ['s1', 'g1', 's2']);
  });

  test('dragging over a group icon puts the insertion line on its left', () => {
    const { NS, els, doc } = tabStrip();
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [{ id: 'g1', name: 'Core', color: 'blue' }],
        assignments: { s2: 'g1' },
        collapsed: [],
      },
    });
    const tabs = els.tabs.querySelectorAll('.tab');
    const s1 = tabs.find(t => t.getAttribute('data-session-id') === 's1')!;
    s1.rectLeft = 100; s1.rectWidth = 40;
    const segment = els.tabs.querySelectorAll('.tab-group')
      .find(s => s.getAttribute('data-group-id') === 'g1')!;
    segment.rectLeft = 200; segment.rectWidth = 80;
    const pill = segment.querySelector('[data-group-pill]')!;
    pill.rectLeft = 200; pill.rectWidth = 30;
    const s2 = segment.querySelector('.tab')!;
    s2.rectLeft = 235; s2.rectWidth = 40;

    s1.dispatch('dragstart', { target: s1, preventDefault: () => {}, dataTransfer: { setData: () => {} } });
    dragOver(els.tabStrip, 210);
    assert.strictEqual(insertLine(doc).style.left, '200px',
      'the line sits at the segment edge, left of the group icon');
  });

  test('collapsing the active group falls focus back to the nearest visible tab', () => {
    const { NS } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    NS.tabs.applyPrefs({
      tabGroups: {
        groups: [{ id: 'g1', name: 'A', color: 'blue' }],
        assignments: { s1: 'g1', s2: 'g1' },
        collapsed: [],
      },
    });
    NS.tabs.setFocus(summary('s1'));
    posted.length = 0;

    NS.tabs.toggleGroupCollapse('g1');
    assert.ok(posted.some(m => m.type === 'focusSession' && m.sessionId === 's3'),
      'the focused tab was hidden, so the nearest visible one takes over');
    assert.ok(!posted.some(m => m.type === 'focusSession' && m.sessionId === 's2'),
      'a hidden member is not a candidate');
  });

  test('a saved order wins; ids it does not mention keep the host order after them (198)', () => {
    const { NS, els } = tabStrip();
    NS.tabs.applyPrefs({ tabOrder: ['s3', 's1'] });
    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3')]);
    assert.deepStrictEqual(orderOf(els), ['s3', 's1', 's2'],
      'known ids in the saved order, ids it does not mention keep the host order after them');

    NS.tabs.setSessions([summary('s1'), summary('s2'), summary('s3'), summary('s4')]);
    assert.deepStrictEqual(orderOf(els), ['s3', 's1', 's2', 's4'],
      'an id the host has not placed yet joins at the end; New Session in This Folder writes its own place');
  });

  test('a drag that starts on the close button does not move anything (198)', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), summary('s2')]);
    const tabs = els.tabs.querySelectorAll('.tab');
    const box = layOut(tabs);

    const close = tabs[0].querySelector('.tab-close') as StubNode;
    tabs[0].dispatch('dragstart', {
      target: close, preventDefault: () => {}, dataTransfer: { setData: () => {} },
    });
    // 这一次**真的**落在条带上（201 之后落点在条带；落在一个 tab 上就不到处理器了）——
    // 不动的原因只能是 dragStart 那个 × 守卫，而不是"事件没到"。
    dropAt(els.tabStrip, box.past);
    assert.deepStrictEqual(orderOf(els), ['s1', 's2'], 'the × is not a handle');
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 0, 'and nothing was saved');
  });

  // [CUSTOM- 用户报"切换 tab 有个短暂延时才会切过去"。高亮/地址栏先本地切（宿主回包前
  // 的那次绘制就生效），记录区随后重建；请求照发。宿主回包再走一次 setFocus（同值幂等）。
  test('clicking a tab switches the highlight before the host answers', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1'), { ...summary('s2'), cwd: '/work/two' }]);
    NS.tabs.setFocus(summary('s1'));

    dispatchClick(els.tabs.querySelectorAll('.tab')[1], {});
    assert.deepStrictEqual(posted, [{ type: 'focusSession', sessionId: 's2' }],
      'the host is still asked to focus');

    const tabs = els.tabs.querySelectorAll('.tab');
    assert.ok(tabs[1].className.includes('active'), 'but the strip already reads as switched');
    assert.strictEqual(els.cwdBtn.textContent, '/work/two', 'and the address bar follows at once');
  });

  test('Side tabs keep creation order, identify their source and use Side-only messages', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    const side = (id: string, parentTitle?: string) => ({
      ...summary(id), title: '', sideChat: {
        parentSessionId: 'main-1', parentTitle, forkedAt: '2026-11-03T00:01:00.000Z',
      },
    });
    NS.tabs.applyPrefs({ tabOrder: ['side-2', 'side-1'] });
    NS.tabs.setSessions([side('side-1', 'Main question'), side('side-2')]);

    const tabs = els.tabs.querySelectorAll('.tab');
    assert.deepStrictEqual(orderOf(els), ['side-1', 'side-2'], 'main drag preferences do not reorder Side tabs');
    assert.strictEqual(tabs[0].querySelector('.tab-label')!.textContent, 'Main question · side-1');
    assert.strictEqual(tabs[1].querySelector('.tab-label')!.textContent, 'main-1 · side-2');
    assert.strictEqual(tabs[0].getAttribute('draggable'), null);

    dispatchClick(tabs[0], {});
    tabs[1].querySelector('.tab-close')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [
      { type: 'sideFocus', sessionId: 'side-1' },
      { type: 'sideClose', sessionId: 'side-2' },
    ]);
  });

  test('a running Side keeps the close confirmation and confirms through sideClose', () => {
    const { NS, els, pop } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([{
      ...summary('side-1'), running: true,
      sideChat: { parentSessionId: 'main-1', parentTitle: 'Main', forkedAt: '2026-11-03T00:01:00.000Z' },
    }]);
    const tab = els.tabs.querySelector('.tab')!;
    tab.dispatch('auxclick', {
      button: 1, target: tab, preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, []);
    assert.strictEqual(pop.root.hidden, false);
    popoverButton(pop.root, 'confirm')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [{ type: 'sideClose', sessionId: 'side-1' }]);
  });

  // [CUSTOM- 中键关闭（2026-10-21）：四种关闭入口共用 closeModel；中键的默认行为
  // （WebView 的自动滚动）必须在 mousedown 里就先按住。
  test('middle-click closes a session tab through the same closeModel path', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([summary('s1')]);

    const tab = els.tabs.querySelectorAll('.tab')[0];
    const down = { button: 1, defaultPrevented: false, preventDefault: () => { down.defaultPrevented = true; } };
    tab.dispatch('mousedown', down);
    assert.strictEqual(down.defaultPrevented, true, 'the middle-button autoscroll is suppressed');

    tab.dispatch('auxclick', {
      button: 1, target: tab, preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [{ type: 'closeSession', sessionId: 's1' }]);
  });

  // [CUSTOM- 2026-10-29：运行中的会话关闭前要问一句。问在面板内（非模态浮层），
  // 不是宿主 modal —— 后者会挡住整个 IDE、打断其它会话。
  test('a RUNNING tab asks in a panel popover before closing', () => {
    const { NS, els, pop } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.tabs.setSessions([{ ...summary('s1'), running: true, title: 'alpha' }]);

    const tab = els.tabs.querySelectorAll('.tab')[0];
    tab.dispatch('auxclick', {
      button: 1, target: tab, preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [], '先问，不直接关');
    assert.strictEqual(pop.root.hidden, false, '面板内浮层出现');
    assert.ok(pop.message.textContent.includes('alpha'), '说清关的是哪一条');
    assert.ok(pop.message.textContent.includes('still working'), '说清会取消当前轮次');

    popoverButton(pop.root, 'cancel')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [], '取消就什么都不做');

    tab.dispatch('auxclick', {
      button: 1, target: tab, preventDefault: () => {}, stopPropagation: () => {},
    });
    popoverButton(pop.root, 'confirm')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [{ type: 'closeSession', sessionId: 's1' }],
      '确认后才真的关');
  });

  test('middle-click on a draft drops it locally; on a restore tab it forgets it', () => {
    const { NS, els } = tabStrip();
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    const dropped: string[] = [];
    NS.draft = { drop: (id: string) => { dropped.push(id); } };

    NS.tabs.setDrafts([{ draftId: 'd1' }], 'd1');
    const draft = els.tabs.querySelectorAll('.tab')[0];
    draft.dispatch('auxclick', { button: 1, target: draft, preventDefault: () => {}, stopPropagation: () => {} });
    assert.deepStrictEqual(dropped, ['d1'], 'a draft has no session to close');
    assert.deepStrictEqual(posted, []);

    NS.tabs.setDrafts([], null);
    NS.tabs.setRestoring([{ agentName: 'Claude Code', sessionId: 'r1', title: 'old' }]);
    const restore = els.tabs.querySelectorAll('.tab')[0];
    restore.dispatch('auxclick', { button: 1, target: restore, preventDefault: () => {}, stopPropagation: () => {} });
    assert.deepStrictEqual(posted, [{ type: 'forgetRestorable', sessionId: 'r1' }]);
  });
});

suite('chat client logic: Times 开关按会话记忆 (stub DOM, )', () => {
  // 「Times」以前只是 webview 本地的一个全局布尔（showTimes）：不按会话记，关掉编辑器面板
  // 或重载窗口就回落到关。现在它按会话记 + 一个"最后一次拨的值"当默认（新会话与草稿页用它），
  // 存在宿主 globalState 里（与大纲、tab 顺序同一条记录）。

  function timesWith(): {
    NS: Record<string, any>; els: Record<string, StubNode>; posted: Array<Record<string, unknown>>;
    persistUi: Array<Record<string, unknown>>;
  } {
    const els: Record<string, StubNode> = {
      messages: new StubNode('div'),
      timeToggle: new StubNode('button'),
      stickyUser: new StubNode('div'),
    };
    const { NS } = loadClient(els);
    const posted: Array<Record<string, unknown>> = [];
    const persistUi: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.boot.persistUi = (patch: Record<string, unknown>) => { persistUi.push(patch); };
    return { NS, els, posted, persistUi };
  }

  const setUiPrefPosts = (posted: Array<Record<string, unknown>>) =>
    posted.filter(m => m.type === 'setUiPref');

  const isOn = (els: Record<string, StubNode>) => els.messages.className.includes('show-times');

  test('拨开一次：记到当前会话名下，并成为默认值', () => {
    const { NS, els, posted } = timesWith();
    NS.times.init();
    assert.strictEqual(isOn(els), false, 'off until asked for');

    NS.times.setFocus('A');
    els.timeToggle.dispatch('click', {});
    assert.strictEqual(isOn(els), true, 'the class IS the mechanism');
    assert.strictEqual(els.timeToggle.className, 'nest-toggle on', 'and the button reads as on');
    assert.deepStrictEqual(setUiPrefPosts(posted), [{
      type: 'setUiPref', timesBySession: { A: true }, timesDefault: true,
    }], 'one write, both halves of the state');
  });

  test('地址栏用时钟图标（不是文字 Times），tooltip 说明它做什么', () => {
    const { NS, els } = timesWith();
    NS.times.init();
    assert.ok(els.timeToggle.querySelector('.time-icon'), 'the clock icon is mounted at init');
    assert.strictEqual(els.timeToggle.textContent, '', 'the word Times is gone');
    assert.ok(String(els.timeToggle.title).includes('wall-clock time'),
      'hover explains the meaning (it is the only label left)');
    assert.strictEqual(els.timeToggle.getAttribute('aria-pressed'), 'false', 'and the state is announced');
  });

  test('换会话看的是那个会话自己的记录；没有记录就跟随默认值', () => {
    const { NS, els } = timesWith();
    NS.times.init();
    NS.times.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);

    NS.times.setFocus('A');
    els.timeToggle.dispatch('click', {});        // A: 开（默认也变成开）
    assert.strictEqual(isOn(els), true);

    NS.times.setFocus('B');                      // B 没有记录 ⇒ 用默认（刚被拨成开）
    assert.strictEqual(isOn(els), true, 'a session with no record follows the default');
    els.timeToggle.dispatch('click', {});        // B: 关（默认随之变成关）
    assert.strictEqual(isOn(els), false);

    NS.times.setFocus('A');                      // 回到 A：它自己的记录仍然是开
    assert.strictEqual(isOn(els), true, 'its own record outranks the default');
    NS.times.setFocus(null);                     // 空态 / 草稿页 ⇒ 默认（关）
    assert.strictEqual(isOn(els), false);
  });

  test('已开启的会话被落定：在 A 拨开关不会改到 B（2026-10-28）', () => {
    // 用户要求：改开关只影响当前会话，"只影响下一个新开会话的初始状态"。
    // 没有落定这一步时，A 一拨就把默认值改掉，**所有没有记录的会话**（B）也跟着变。
    const { NS, els } = timesWith();
    NS.times.init();
    NS.times.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);
    NS.times.applyPrefs({ timesBySession: {}, timesDefault: false });

    NS.times.setFocus('A');
    els.timeToggle.dispatch('click', {});        // A: 开（默认也变开）
    NS.times.setFocus('B');
    assert.strictEqual(isOn(els), false, 'B 保持自己被落定的"关"，不受 A 的动作影响');
  });

  test('宿主那份 prefs 一到，就按当前焦点应用（另一个面改的也算）', () => {
    const { NS, els } = timesWith();
    NS.times.init();
    NS.times.setFocus('A');
    assert.strictEqual(isOn(els), false);

    NS.times.applyPrefs({ timesBySession: { A: true }, timesDefault: false });
    assert.strictEqual(isOn(els), true, 'this session was recorded as on');
    NS.times.setFocus('B');
    assert.strictEqual(isOn(els), false, 'B is not in the table, so the default holds');
  });

  test('缺字段的消息（只带大纲偏好 / 只带 tab 顺序）不会把用户开着的 Times 关掉', () => {
    const { NS, els } = timesWith();
    NS.times.init();
    NS.times.setFocus('A');
    els.timeToggle.dispatch('click', {});
    assert.strictEqual(isOn(els), true);

    NS.times.applyPrefs({ outlineMode: 'sidebar', outlineWidth: 320 });
    assert.strictEqual(isOn(els), true, 'a message that says nothing about times says nothing');
    NS.times.applyPrefs({ tabOrder: ['A'] });
    assert.strictEqual(isOn(els), true);
    // 而它**明确**给出的那一半才算数：默认值被改成关 —— 但这个会话自己记着"开"，
    // 记录优先于默认（这正是"按会话记"的意思）。
    NS.times.applyPrefs({ timesDefault: false });
    assert.strictEqual(isOn(els), true, 'this session has a record of its own');
    NS.times.setFocus(null);
    assert.strictEqual(isOn(els), false, 'the default is what a draft/empty panel follows');
  });

  test('写回前裁到"本面知道的会话"，关掉的会话不再拖着这张表长', () => {
    const { NS, posted } = timesWith();
    NS.times.init();
    NS.times.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);
    NS.times.setFocus('A');
    (NS.dom.qs('timeToggle') as StubNode).dispatch('click', {});   // A: 开
    NS.times.setFocus('B');
    (NS.dom.qs('timeToggle') as StubNode).dispatch('click', {});   // B: 关
    NS.times.noteSessions([{ sessionId: 'A' }, { sessionId: 'C' }]);  // B 关掉了
    NS.times.setFocus('C');
    (NS.dom.qs('timeToggle') as StubNode).dispatch('click', {});   // C: 开

    const last = setUiPrefPosts(posted).pop() as { timesBySession: Record<string, boolean> };
    assert.deepStrictEqual(last.timesBySession, { A: true, C: true },
      'the closed session is not carried along forever');
  });

  test('一次性迁移：本地那个旧的 showTimes=true 被播上去一次', () => {
    const els: Record<string, StubNode> = {
      messages: new StubNode('div'), timeToggle: new StubNode('button'), stickyUser: new StubNode('div'),
    };
    const { NS } = loadClient(els);
    const posted: Array<Record<string, unknown>> = [];
    const persistUi: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.boot.persistUi = (patch: Record<string, unknown>) => { persistUi.push(patch); };
    // 旧版本把它存在 webview 本地（vscode.setState）。
    let local: Record<string, unknown> = { showTimes: true };
    NS.boot.recallUi = () => local;

    NS.times.init();
    assert.deepStrictEqual(persistUi, [{ timesMigrated: true }], 'the marker lands in the same store');
    assert.deepStrictEqual(setUiPrefPosts(posted),
      [{ type: 'setUiPref', timesBySession: {}, timesDefault: true }], 'the user setting is carried over');

    // 只跑一次：第二次 init（同一份本地 state）不再播。
    local = { showTimes: true, timesMigrated: true };
    NS.times.init();
    assert.strictEqual(setUiPrefPosts(posted).length, 1, 'once per document');
  });

  test('重复投影与重复焦点通知只落定一次，不持续回写', () => {
    const { NS, posted } = timesWith();
    NS.times.init();
    const sessions = [{ sessionId: 'A' }, { sessionId: 'B' }];
    const prefs = { timesBySession: {}, timesDefault: false };
    NS.times.noteSessions(sessions);
    NS.times.applyPrefs(prefs);
    assert.strictEqual(setUiPrefPosts(posted).length, 1);

    NS.times.applyPrefs(prefs);
    NS.times.noteSessions(sessions);
    NS.times.setFocus('A');
    NS.times.setFocus('A');
    NS.times.applyPrefs(prefs);
    assert.strictEqual(setUiPrefPosts(posted).length, 1);
  });
});

// [CUSTOM- 地址栏「Tail」（消息面板自动追尾，2026-10-28）。与 Times 同一套状态机
// （按会话记 + 一个默认值，默认 true），外加两条"用户自己滚了"的退出路径 ——
// 都由 scroll.ts 喊（cancelFromScroll / cancelFromRestore），且**都不改默认值**。
suite('chat client logic: Tail 开关（按会话记忆 + 滚动即取消）', () => {
  function tailWith(): {
    NS: Record<string, any>; els: Record<string, StubNode>; doc: Record<string, any>;
    posted: Array<Record<string, unknown>>;
    calls: Array<{ on: boolean; immediate: boolean }>;
  } {
    const els: Record<string, StubNode> = { tailBtn: new StubNode('button') };
    const { NS, doc } = loadClient(els);
    const posted: Array<Record<string, unknown>> = [];
    const calls: Array<{ on: boolean; immediate: boolean }> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    // scroller 的真实行为在 scroll.ts（另有专门用例）；这里只记录它被喂了什么。
    NS.scroll.setTail = (on: boolean, immediate: boolean) => { calls.push({ on, immediate }); };
    return { NS, els, doc, posted, calls };
  }

  const posts = (posted: Array<Record<string, unknown>>) => posted.filter(m => m.type === 'setUiPref');
  const lastCall = (calls: Array<{ on: boolean; immediate: boolean }>) => calls[calls.length - 1];

  test('默认开着：按钮 on，并让 scroll 进入追尾（换会话时不立刻跳）', () => {
    const { NS, els, calls, doc } = tailWith();
    NS.tail.init();
    assert.strictEqual(els.tailBtn.className, 'nest-toggle on');
    assert.deepStrictEqual(lastCall(calls), { on: true, immediate: false },
      '换会话由 restore 决定落点，这里只切旗标');
    assert.ok(els.tailBtn.querySelector('.tail-icon'), '图标在 init 时挂上（地址栏不留空按钮）');
    assert.strictEqual((doc.body as StubNode).getAttribute('data-tail'), 'on',
      'the message column reads the Tail state from the body attribute');
  });

  test('关闭 Tail 会把 body 属性同步为 off', () => {
    const { NS, els, doc } = tailWith();
    NS.tail.init();
    els.tailBtn.dispatch('click', {});
    assert.strictEqual((doc.body as StubNode).getAttribute('data-tail'), 'off');
  });

  test('点一下：关掉并落盘（记到当前会话 + 成为默认值），且立刻生效', () => {
    const { NS, els, posted, calls } = tailWith();
    NS.tail.init();
    NS.tail.setFocus('A');
    els.tailBtn.dispatch('click', {});
    assert.strictEqual(els.tailBtn.className, 'nest-toggle off');
    assert.deepStrictEqual(lastCall(calls), { on: false, immediate: true });
    assert.deepStrictEqual(posts(posted),
      [{ type: 'setUiPref', tailBySession: { A: false }, tailDefault: false }]);
  });

  test('用户滚动改了阅读进度 ⇒ 只关这个会话（**不动默认值**）', () => {
    const { NS, els, posted } = tailWith();
    NS.tail.init();
    NS.tail.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);
    NS.tail.applyPrefs({ tailBySession: {}, tailDefault: true });
    posted.length = 0;

    NS.tail.setFocus('A');
    NS.tail.cancelFromScroll();
    assert.strictEqual(els.tailBtn.className, 'nest-toggle off', '按钮跟着关');
    assert.deepStrictEqual(posts(posted),
      [{ type: 'setUiPref', tailBySession: { A: false, B: true }, tailDefault: true }],
      '只改这个会话那一条；滚动不是"拨偏好"，默认值不动');
  });

  test('已开启的会话被落定：在 A 拨开关不会改到 B（只影响下一个新会话）', () => {
    const { NS, els } = tailWith();
    NS.tail.init();
    NS.tail.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);
    NS.tail.applyPrefs({ tailBySession: {}, tailDefault: true });

    NS.tail.setFocus('A');
    els.tailBtn.dispatch('click', {});         // A: 关（默认也变关）
    NS.tail.setFocus('B');
    assert.strictEqual(els.tailBtn.className, 'nest-toggle on',
      'B 保持自己被落定的"开"，不受 A 的动作影响');
  });

  test('Jump 恢复只开当前会话，不改默认值，也不重复立即置底', () => {
    const { NS, posted, calls } = tailWith();
    NS.tail.init();
    NS.tail.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);
    NS.tail.applyPrefs({ tailBySession: { A: false, B: false }, tailDefault: false });
    NS.tail.setFocus('A');
    posted.length = 0;

    NS.tail.resumeFromJump();
    assert.deepStrictEqual(lastCall(calls), { on: true, immediate: false });
    assert.deepStrictEqual(posts(posted),
      [{ type: 'setUiPref', tailBySession: { A: true, B: false }, tailDefault: false }]);

    NS.tail.resumeFromJump();
    assert.strictEqual(posts(posted).length, 1, '已经开启时不重复写偏好');
  });

  test('无会话焦点使用默认值，拨开关不会改写旧会话', () => {
    const { NS, els, posted } = tailWith();
    NS.tail.init();
    NS.tail.noteSessions([{ sessionId: 'A' }]);
    NS.tail.applyPrefs({ tailBySession: { A: false }, tailDefault: true });
    NS.tail.setFocus('A');
    assert.strictEqual(els.tailBtn.className, 'nest-toggle off');

    NS.tail.setFocus(null);
    assert.strictEqual(els.tailBtn.className, 'nest-toggle on');
    posted.length = 0;
    els.tailBtn.dispatch('click', {});
    assert.deepStrictEqual(posts(posted),
      [{ type: 'setUiPref', tailBySession: { A: false }, tailDefault: false }]);
  });

  test('重复投影与重复焦点通知只落定一次，不持续回写', () => {
    const { NS, posted } = tailWith();
    NS.tail.init();
    const sessions = [{ sessionId: 'A' }, { sessionId: 'B' }];
    const prefs = { tailBySession: {}, tailDefault: true };
    NS.tail.noteSessions(sessions);
    NS.tail.applyPrefs(prefs);
    assert.strictEqual(posts(posted).length, 1);

    NS.tail.applyPrefs(prefs);
    NS.tail.noteSessions(sessions);
    NS.tail.setFocus('A');
    NS.tail.setFocus('A');
    NS.tail.applyPrefs(prefs);
    assert.strictEqual(posts(posted).length, 1);
  });
});

suite('chat client logic: Tail 的无会话焦点同步', () => {
  function bootWithTail() {
    const focused: Array<string | null> = [];
    const quotes: string[] = [];
    const noop = () => { /* stub */ };
    const elements: Record<string, StubNode> = {
      emptyState: new StubNode('div'), loadOverlay: new StubNode('div'), messages: new StubNode('div'),
      sideOrigin: new StubNode('div'), sideOriginSource: new StubNode('div'), sideOriginTime: new StubNode('div'),
    };
    const NS: Record<string, any> = {
      dom: { qs: (id: string) => elements[id] ?? null },
      scroll: { init: noop, remember: noop, restore: noop, forget: noop },
      transcriptView: { init: noop, reset: noop, pendingMarkdown: () => [] },
      outline: { init: noop, close: noop, invalidate: noop, noteSessions: noop, setSession: noop },
      rail: { init: noop, invalidate: noop },
      sessionMenu: { init: noop, reset: noop },
      directoryMenu: { init: noop, refresh: noop, reset: noop },
      tabs: {
        init: noop, setSessions: noop, setDefaultCwd: noop, setFocus: noop,
        setDraftFocus: noop, setDrafts: noop,
      },
      composer: {
        init: noop, setDraft: noop, setFocus: noop, setAttachments: noop, setLoading: noop,
        setRunning: noop, installGlobalEscape: noop, isComposable: () => false,
        focusInput: noop, forgetDraft: noop, appendQuote: (text: string) => { quotes.push(text); },
      },
      links: { installDelegatedHandlers: noop },
      contextMenu: { install: noop },
      tail: { init: noop, noteSessions: noop, setFocus: (id: string | null) => { focused.push(id); } },
    };
    const docListeners: Record<string, Array<(event: any) => void>> = {};
    const winListeners: Record<string, Array<(event: any) => void>> = {};
    const doc = {
      readyState: 'loading', body: new StubNode('body'),
      addEventListener: (type: string, fn: (event: any) => void) => {
        (docListeners[type] = docListeners[type] ?? []).push(fn);
      },
    };
    const win = {
      __vac: NS,
      addEventListener: (type: string, fn: (event: any) => void) => {
        (winListeners[type] = winListeners[type] ?? []).push(fn);
      },
      removeEventListener: noop, setTimeout: () => 0,
    };
    const g = globalThis as Record<string, any>;
    const hadAcquire = Object.prototype.hasOwnProperty.call(g, 'acquireVsCodeApi');
    const previousAcquire = g.acquireVsCodeApi;
    const previousWarn = console.warn;
    const previousError = console.error;
    g.acquireVsCodeApi = () => ({ postMessage: noop, getState: () => ({}), setState: noop });
    new Function('window', 'document', bootClient)(win, doc);
    for (const fn of docListeners.DOMContentLoaded ?? []) { fn({}); }

    function send(message: Record<string, unknown>) {
      for (const fn of winListeners.message ?? []) { fn({ data: message }); }
    }
    return {
      NS, focused, quotes, elements, send,
      focusA: () => {
        const summary = { sessionId: 'A', loading: false, running: false };
        send({ type: 'boot', focused: summary, sessions: [summary], snapshot: null, meta: null, agentConnected: true });
      },
      restore: () => {
        console.warn = previousWarn;
        console.error = previousError;
        if (hadAcquire) { g.acquireVsCodeApi = previousAcquire; } else { delete g.acquireVsCodeApi; }
      },
    };
  }

  test('进入草稿页会把 Tail 焦点从旧会话切到 null', () => {
    const h = bootWithTail();
    try {
      h.focusA();
      h.NS.draft.start();
      assert.deepStrictEqual(h.focused, ['A', null]);
    } finally {
      h.restore();
    }
  });

  test('关闭聚焦会话会把 Tail 焦点切到 null', () => {
    const h = bootWithTail();
    try {
      h.focusA();
      h.send({ type: 'sessionClosed', sessionId: 'A' });
      assert.deepStrictEqual(h.focused, ['A', null]);
    } finally {
      h.restore();
    }
  });

  test('Side quotes and source updates stay scoped to the active tab', () => {
    const h = bootWithTail();
    try {
      const side = (id: string, parentTitle: string) => ({
        sessionId: id, loading: false, running: false,
        sideChat: { parentSessionId: 'main-1', parentTitle, forkedAt: '2026-11-03T00:01:00.000Z' },
      });
      const a = side('side-a', 'Before rename');
      const b = side('side-b', 'Before rename');
      h.send({ type: 'boot', focused: a, sessions: [a, b], snapshot: null, meta: null, agentConnected: true });
      h.send({ type: 'sideQuote', sessionId: 'side-b', text: 'wrong tab' });
      h.send({ type: 'sideQuote', sessionId: 'side-a', text: 'for A' });
      assert.deepStrictEqual(h.quotes, ['for A']);
      assert.strictEqual(h.elements.sideOriginSource.textContent, 'From main-1 · Before rename');

      const renamed = side('side-a', 'After rename');
      h.send({ type: 'sessionsChanged', sessions: [renamed, b] });
      assert.strictEqual(h.elements.sideOriginSource.textContent, 'From main-1 · After rename');
      assert.deepStrictEqual(h.focused, ['side-a'], 'a summary refresh does not hydrate again');

      h.send({ type: 'focus', summary: b, snapshot: null, meta: null, agentConnected: true });
      h.send({ type: 'sideQuote', sessionId: 'side-a', text: 'late for A' });
      h.send({ type: 'sideQuote', sessionId: 'side-b', text: 'for B' });
      assert.deepStrictEqual(h.quotes, ['for A', 'for B']);
      assert.deepStrictEqual(h.focused, ['side-a', 'side-b']);
    } finally {
      h.restore();
    }
  });

  test('Side source keeps the UUID for missing titles and appends a late title without rehydrating', () => {
    const h = bootWithTail();
    try {
      const side = (parentTitle: string | null) => ({
        sessionId: 'side-a', loading: false, running: false,
        sideChat: { parentSessionId: 'main-1', parentTitle, forkedAt: '2026-11-03T00:01:00.000Z' },
      });
      h.send({ type: 'boot', focused: side(null), sessions: [side(null)], snapshot: null, meta: null, agentConnected: true });
      assert.strictEqual(h.elements.sideOriginSource.textContent, 'From main-1');

      h.send({ type: 'sessionsChanged', sessions: [side('   ')] });
      assert.strictEqual(h.elements.sideOriginSource.textContent, 'From main-1');

      h.send({ type: 'sessionsChanged', sessions: [side('Late title')] });
      assert.strictEqual(h.elements.sideOriginSource.textContent, 'From main-1 · Late title');
      assert.ok(h.elements.sideOrigin.title.includes('main-1 · Late title'));
      assert.deepStrictEqual(h.focused, ['side-a']);
    } finally {
      h.restore();
    }
  });
});

suite('chat client logic: composer text ownership (stub DOM)', () => {
  // [CUSTOM- Found by the audit, in two halves that share one cause: the
  // textarea's store was keyed by SESSION id only, and a draft has none — so
  // `stashDraft` did nothing while a draft was focused. Leaving a draft discarded what
  // you had typed; entering another draft showed the previous one's text.

  function composerWithInput(): {
    NS: Record<string, any>; input: StubNode; stopConfirm: StubNode; sendBtn: StubNode;
    slashPopup: StubNode; pickers: StubNode;
    docListeners: Record<string, Array<(event: any) => void>>;
  } {
    const input = new StubNode('textarea');
    const sendBtn = new StubNode('button');
    const slashPopup = new StubNode('div');
    const pickers = new StubNode('div');
    // [CUSTOM- 停止确认条（真面板里由 body.ts 提供，初始 hidden）。
    // 桩要连**两个按钮**一起建：客户端是靠 data-stop-confirm 认它们的。
    const stopConfirm = new StubNode('div');
    stopConfirm.hidden = true;
    const stopYes = new StubNode('button');
    stopYes.setAttribute('data-stop-confirm', 'stop');
    const stopNo = new StubNode('button');
    stopNo.setAttribute('data-stop-confirm', 'keep');
    stopConfirm.appendChild(stopYes);
    stopConfirm.appendChild(stopNo);
    const { NS, docListeners } = loadClient({
      promptInput: input,
      sendStopBtn: sendBtn,
      stopConfirm: stopConfirm,
      slashPopup: slashPopup,
      attachments: new StubNode('div'),
      configPickers: pickers,
      // [CUSTOM- body.ts now always supplies it; the stub mirrors that.
      contextMeter: new StubNode('div'),
    });
    NS.composer.init();
    // [CUSTOM- 2026-10-29：停止的 Escape 已提升到 document（见 installGlobalEscape）；
    // boot 在 init 末尾调用，测试里显式装。
    NS.composer.installGlobalEscape();
    return { NS, input, stopConfirm, sendBtn, slashPopup, pickers, docListeners };
  }

  /** Dispatch Escape through the document listeners (the real 2026-10-29 path). */
  function pressEscapeDoc(
    docListeners: Record<string, Array<(event: any) => void>>,
    extra: Record<string, unknown> = {},
  ): void {
    const event = {
      key: 'Escape', defaultPrevented: false,
      preventDefault: () => { event.defaultPrevented = true; },
      stopPropagation: () => {},
      ...extra,
    };
    for (const fn of docListeners.keydown ?? []) { fn(event); }
  }

  const session = (id: string) => ({
    sessionId: id, agentName: 'Claude Code', title: null, cwd: '/tmp',
    createdAt: '', loading: false, running: false, unread: false,
  });

  // [CUSTOM- 停止是**不可逆**的（工具调用会被掐断）⇒ 多一步确认。
  // 用户 2026-10-04 报：「Escape 不管触发停止还是关弹窗，都是不可逆的，需要先弹二次确认框」。
  // 核过事实：只有"停止"不可逆（关菜单/浮层都能重开，表单抽屉的 Escape 只收起且保留已打的字），
  // 所以只给停止加这一步。形态是面板内一条（不抢焦点、不遮住会话），不是宿主模态框。
  test('Escape asks before stopping, and only "Stop" actually cancels (183)', () => {
    const { NS, stopConfirm, docListeners } = composerWithInput();
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    const pressEscape = (): void => { pressEscapeDoc(docListeners); };
    const buttons = (): StubNode[] => stopConfirm.querySelectorAll('[data-stop-confirm]');

    NS.composer.setFocus({ ...session('s1'), running: true }, null);
    pressEscape();
    assert.deepStrictEqual(posted, [], 'Escape 不再直接停止（这正是要修的那条）');
    assert.strictEqual(stopConfirm.hidden, false, '而是把那一问摆出来');

    pressEscape();   // 再按一次 Escape = 收起这一问
    assert.strictEqual(stopConfirm.hidden, true, '再按一次 Escape 只是收起它');
    assert.deepStrictEqual(posted, [], '收起也不停止');

    pressEscape();
    assert.strictEqual(buttons().length, 2, '条上就两个按钮：Stop / Keep going');
    dispatchClick(buttons()[0], {});
    assert.strictEqual(posted.length, 1, '点了 Stop 才真的停');

    assert.strictEqual((posted[0] as Record<string, any>).type, 'cancelTurn');
    assert.strictEqual(stopConfirm.hidden, true, '停止之后这一问自己收起来');
  });

  test('"Keep going" dismisses the question without stopping (183)', () => {
    const { NS, stopConfirm, docListeners } = composerWithInput();
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    NS.composer.setFocus({ ...session('s1'), running: true }, null);
    pressEscapeDoc(docListeners);
    assert.strictEqual(stopConfirm.hidden, false);

    dispatchClick(stopConfirm.querySelectorAll('[data-stop-confirm]')[1], {});
    assert.deepStrictEqual(posted, [], 'Keep going 什么都不停');
    assert.strictEqual(stopConfirm.hidden, true);
  });

  test('Escape closes the slash list / picker menus before it can ask to stop', () => {
    const { NS, stopConfirm, docListeners, slashPopup, pickers } = composerWithInput();
    NS.composer.setFocus({ ...session('s1'), running: true }, null);

    slashPopup.hidden = false;
    pressEscapeDoc(docListeners);
    assert.strictEqual(slashPopup.hidden, true, 'slash 列表先收');
    assert.strictEqual(stopConfirm.hidden, true, '关列表时不弹停止确认');

    const menu = new StubNode('div');
    menu.className = 'picker-menu open';
    pickers.appendChild(menu);
    pressEscapeDoc(docListeners);
    assert.ok(!menu.className.split(/\s+/).includes('open'), 'picker 菜单先收');
    assert.strictEqual(stopConfirm.hidden, true, '关菜单时不弹停止确认');
  });

  test('Escape during IME composition never asks to stop', () => {
    const { NS, stopConfirm, docListeners } = composerWithInput();
    NS.composer.setFocus({ ...session('s1'), running: true }, null);
    pressEscapeDoc(docListeners, { isComposing: true });
    assert.strictEqual(stopConfirm.hidden, true, '输入法合成中的 Esc 交给 IME');
  });

  test('the host stopAsk path can force the bar when the client state is stale', () => {
    const { NS, stopConfirm } = composerWithInput();
    NS.composer.setFocus({ ...session('s1'), running: false }, null);
    NS.composer.showStopAsk(true);
    assert.strictEqual(stopConfirm.hidden, false, '宿主已确认在飞 ⇒ 以宿主为准');
  });

  test('the Stop button asks too, and the turn ending on its own clears the question (183)', () => {
    const { NS, sendBtn, stopConfirm } = composerWithInput();
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    NS.composer.setFocus({ ...session('s1'), running: true }, null);

    dispatchClick(sendBtn, {});
    assert.strictEqual(stopConfirm.hidden, false, '点 Stop 按钮同样先问一句');
    assert.deepStrictEqual(posted, [], '问的时候还没有停');

    NS.composer.setRunning(false);   // 轮次自己结束了
    assert.strictEqual(stopConfirm.hidden, true, '这一问不该留着');
  });

  test('the send shortcut follows the setting (Enter vs Ctrl/Cmd+Enter)', () => {
    const { NS, input } = composerWithInput();
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    NS.composer.setFocus(session('s1'), null);
    const press = (ctrlKey: boolean): void => {
      (input as unknown as { dispatch: (t: string, e: any) => void })
        .dispatch('keydown', { key: 'Enter', ctrlKey, shiftKey: false, preventDefault: () => {} });
    };

    (input as unknown as { value: string }).value = 'hi';
    press(true);
    assert.deepStrictEqual(posted, [], 'Ctrl+Enter is a newline under the default');
    press(false);
    assert.deepStrictEqual(posted, [{ type: 'sendPrompt', sessionId: 's1', text: 'hi' }]);

    posted.length = 0;
    NS.composer.applyUiPrefs({ sendKey: 'ctrlEnter' });
    (input as unknown as { value: string }).value = 'yo';
    press(false);
    assert.deepStrictEqual(posted, [], 'plain Enter no longer sends');
    press(true);
    assert.deepStrictEqual(posted, [{ type: 'sendPrompt', sessionId: 's1', text: 'yo' }]);
  });

  // [CUSTOM- 回车**只发送、绝不停止**。
  // 用户报："输入框消息发出之后，再按一次 Enter 会触发停止" —— 旧版回车与 Send/Stop 按钮共用
  // 一条路由（running 时 cancel()），而发完消息后光标还在输入框里、手也还在键盘上。
  test('Enter never stops a running turn (182)', () => {
    const { NS, input } = composerWithInput();
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    const pressEnter = (): void => {
      (input as unknown as { dispatch: (t: string, e: any) => void })
        .dispatch('keydown', { key: 'Enter', shiftKey: false, preventDefault: () => {} });
    };

    NS.composer.setFocus({ ...session('s1'), running: true }, null);
    (input as unknown as { value: string }).value = '';
    pressEnter();
    assert.deepStrictEqual(posted, [], '跑着的时候按回车什么都不做 —— 绝不能是 cancelTurn');

    // 跑着 + 有文字：同样不发（send() 自己守着"跑着不发"），停下来的方式只有按钮/Escape。
    (input as unknown as { value: string }).value = '第二条';
    pressEnter();
    assert.deepStrictEqual(posted, [], '跑着时不发送，也不停止');

    // 不在跑 + 有文字：正常发送。
    NS.composer.setFocus(session('s1'), null);
    pressEnter();
    assert.strictEqual(posted.length, 1, '不跑的时候回车照常发送');
    assert.strictEqual((posted[0] as Record<string, any>).type, 'sendPrompt');
  });

  test('a draft keeps its own text, and gives it back when you return', () => {
    const { NS, input } = composerWithInput();
    NS.composer.setDraft({ draftId: 'd1', cwd: null });
    input.value = 'draft one';

    // Leave for a real session: the text must not follow us…
    NS.composer.setFocus(session('s1'), null);
    assert.strictEqual(input.value, '', 'the session starts with an empty box');

    // …and coming back to the draft must restore it (the data-loss half).
    NS.composer.setDraft({ draftId: 'd1', cwd: null });
    assert.strictEqual(input.value, 'draft one', 'the draft text is restored, not lost');
  });

  test('two drafts do not share text', () => {
    const { NS, input } = composerWithInput();
    NS.composer.setDraft({ draftId: 'd1', cwd: null });
    input.value = 'first draft';

    NS.composer.setDraft({ draftId: 'd2', cwd: null });
    assert.strictEqual(input.value, '', 'the second draft starts empty');

    input.value = 'second draft';
    NS.composer.setDraft({ draftId: 'd1', cwd: null });
    assert.strictEqual(input.value, 'first draft');
  });
});

suite('chat client logic: tool-card markdown round trip (stub DOM)', () => {
  // [CUSTOM- The audit found this: the round-trip key was POSITIONAL
  // (`entryId#itemIndex`), while a tool's output text GROWS across `tool_call_update`s
  // (one toolCallId in the captured replay goes 35 -> 268 characters). The cached HTML
  // of the first fragment was served for every later one, so the reader saw the
  // beginning of each tool output forever — and nothing at all before the first reply.

  /** A tool card whose single content item carries `text`. */
  function toolWithText(text: string): Record<string, unknown> {
    return {
      toolCallId: 't1',
      title: 'Run',
      kind: 'execute',
      status: 'completed',
      command: 'ls',
      locations: [],
      items: [{ type: 'content', block: { type: 'text', text } }],
    };
  }

  // [CUSTOM- 标题与 IN / OUT（对齐官方插件）：标题优先用 agent 写的描述
  // （"Bash 查看博客目录…"就是它），没有就回退到 ACP 的 title —— Bash 的 title 是命令行、
  // Read 的本来就是人话。描述**比首帧晚到**（真夹具里是第 3 条 update），所以 update 路径
  // 必须也能改标题，否则卡片会一直顶着命令行。
  function toolWith(over: Record<string, unknown>): Record<string, unknown> {
    return { ...toolWithText('out'), ...over };
  }

  // [CUSTOM- 2026-10-30：ACP 的 location 只有单行 ⇒ 框选整行，与输入框单行引用一致。
  test('a location chip carries a single-line selection range', () => {
    const { NS } = loadClient();
    const card = NS.toolCallView.render(toolWith({
      locations: [{ path: '/x/a.ts', name: 'a.ts', line: 5 }],
    }), 'e-loc');
    const chip = card.querySelector('.chip') as StubNode;
    assert.strictEqual(chip.getAttribute('data-path'), '/x/a.ts');
    assert.strictEqual(chip.getAttribute('data-line'), '5');
    assert.strictEqual(chip.getAttribute('data-end-line'), '5');
  });

  test('the head shows the agent description, and falls back to the title', () => {
    const { NS } = loadClient();
    const described = NS.toolCallView.render(toolWith({ description: '查看博客目录' }), 'e1');
    assert.strictEqual(described.querySelector('.tool-title').textContent, '查看博客目录');
    assert.strictEqual(described.querySelector('.tool-title').title, 'Run',
      'the raw title stays reachable on hover');
    const plain = NS.toolCallView.render(toolWith({}), 'e2');
    assert.strictEqual(plain.querySelector('.tool-title').textContent, 'Run',
      'no description: the ACP title is the label, exactly as before');
  });

  test('a description arriving on a later update replaces the fallback label', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({}), 'e3');
    assert.strictEqual(node.querySelector('.tool-title').textContent, 'Run');
    NS.toolCallView.update(node, toolWith({ description: '查看博客目录' }), 'e3');
    assert.strictEqual(node.querySelector('.tool-title').textContent, '查看博客目录',
      'the update path must be able to patch the label');
  });

  // [CUSTOM- renderDiff 里用了 tool.kind 判默认展开，却没人把 tool 传进来 ⇒
  // 每渲染一张 Edit/Write/Delete/Move 卡的 diff 都抛 ReferenceError（tool is not defined），
  // hydrate 循环当场断掉、后面的条目全渲染不出来（用户报的"有一部分内容看不到 + 拉不到底"）。
  // 这条用真 render 钉住：能渲染出 diff、且 edit 的 diff 默认展开。
  test('an Edit card renders its diff without throwing, default-open (229 regression)', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({
      kind: 'edit',
      command: null,
      items: [{ type: 'diff', path: 'a.ts', oldText: 'a\n', newText: 'b\n' }],
    }), 'e-diff');
    assert.ok(node.querySelector('.diff'), 'the diff renders (was: tool is not defined)');
    assert.strictEqual(node.querySelector('.diff-body').hidden, false, 'edit diff default-open (223)');
  });

  // [CUSTOM- Bash 卡片的 OUT 里明明是 markdown 表格却按字面显示：不是"没渲染
  // markdown"，而是 Claude Code 把 stdout 包在一条围栏里发过来、而 066 的规则把围栏渲染成代码块。
  // 判据（与用户商定）窄到只有"整段就是一个围栏 **且** 内容里有 GFM 表格分隔行"才拆。
  test('a fenced output that IS a markdown table is handed to markdown without its fence (218)', () => {
    const { NS } = loadClient();
    NS.toolCallView.render(toolWithText(
      '```console\n=== 14.1 表 ===\n| 锚点 | 量级 |\n|---|---|\n| 一元（大劫） | 约十二万九千六百年 |\n```'), 'u1');
    const asked = NS.toolCallView.pendingMarkdownItems() as Array<{ text: string }>;
    assert.strictEqual(asked.length, 1);
    assert.ok(!asked[0].text.includes('```'), 'the fence is gone, so marked sees a real table');
    assert.ok(asked[0].text.includes('| 锚点 | 量级 |'), 'the table itself is what gets rendered');
  });

  test('a fenced output that is NOT a table keeps its fence (218)', () => {
    const { NS } = loadClient();
    // `ls -la` 与代码片段是这条规则**故意**不碰的：拆了它们会被 md 语法吃掉
    // （缩进变代码块、'#' 开头的注释变标题、'-' 开头的行变列表）。
    NS.toolCallView.render(toolWithText('```console\ntotal 18\ndrwxr-xr-x 1 user 0 Oct 9 .\n```'), 'u2');
    const asked = NS.toolCallView.pendingMarkdownItems() as Array<{ text: string }>;
    assert.ok(asked[0].text.includes('```console'), 'a plain console output stays a code block');
  });

  // [CUSTOM- 用户问"主 agent 输出与子 agent 输出能区分吗"。数据上的答案是：
  // 子 agent 的报告以**委派调用结果**的形态回来，身份就在那条结果里 —— 面板要把它画出来，
  // 否则报告正文与主 agent 自己写的话一模一样。
  test('a delegating card is marked as a sub-agent and labels its report (219)', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({
      command: null, kind: 'think', toolName: 'Agent',
      items: [{ type: 'content', block: { type: 'text', text: '报告正文' } }],
      subagent: { type: 'story_editor', model: 'claude-opus-5.5', tokens: 152136, durationMs: 924103, agentId: 'a3bd09f1' },
    }), 's1');
    const chip = node.querySelector('.tool-subagent');
    assert.ok(chip, 'the head carries the sub-agent marker');
    assert.strictEqual(chip.textContent, 'subagent · story_editor');
    assert.ok(chip.title.includes('152136 tokens'), 'the tooltip carries what the same payload reported');
    assert.strictEqual(node.querySelector('.tool-seg-label').textContent, 'Sub-agent report',
      'the report is not left looking like the main agent\'s own words');
  });

  test('the sub-agent marker appears when the result carrying it arrives (219)', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({ command: null }), 's2');
    assert.strictEqual(node.querySelector('.tool-subagent'), null, 'nothing reported yet');
    NS.toolCallView.update(node, toolWith({ command: null, subagent: { type: 'story_editor' } }), 's2');
    assert.strictEqual(node.querySelector('.tool-subagent').textContent, 'subagent · story_editor',
      'the update path must be able to add the chip');
  });

  test('a card that delegated to nobody carries no marker (219)', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({ command: null, kind: 'read' }), 's3');
    assert.strictEqual(node.querySelector('.tool-subagent'), null);
  });

  test('a command-line call is sectioned IN / OUT, and stays collapsed', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({ command: 'ls -la', description: '列目录' }), 'e4');
    const body = node.querySelector('.tool-body') as StubNode;
    // [CUSTOM- The user rejected 117's auto-open: a long session becomes a
    // wall of command output. Every card is one click away, and the head carries the
    // description so the reader knows what is behind the caret.
    assert.strictEqual(body.hidden, true, 'collapsed by default, like every other card');
    assert.strictEqual(node.querySelector('.tool-head')!.getAttribute('aria-expanded'), 'false');

    const inSeg = node.querySelector('.tool-seg-in') as StubNode;
    const outSeg = node.querySelector('.tool-seg-out') as StubNode;
    assert.ok(inSeg && outSeg, 'both sections exist');
    assert.strictEqual(inSeg.querySelector('.tool-seg-label')!.textContent, 'IN');
    assert.strictEqual(inSeg.querySelector('.tool-command')!.textContent, 'ls -la');
    assert.strictEqual(outSeg.querySelector('.tool-seg-label')!.textContent, 'OUT');
    assert.ok(outSeg.querySelector('.tool-text'), 'the output lives in OUT');
  });

  test('a card with no command keeps its unlabelled body', () => {
    const { NS } = loadClient();
    const node = NS.toolCallView.render(toolWith({ command: null, kind: 'read' }), 'e5');
    assert.strictEqual(node.querySelector('.tool-body')!.hidden, true, 'a Read card is collapsed too');
    assert.strictEqual(node.querySelector('.tool-seg'), null,
      'no IN/OUT labels without an input line — that would be a claim about direction we do not know');
    assert.ok(node.querySelector('.tool-text'), 'its content is still there');
  });

  function recordRendering(NS: Record<string, any>): Array<{ html: string }> {
    const applied: Array<{ html: string }> = [];
    NS.dom.setSanitizedHtml = (node: any, html: string) => {
      applied.push({ html });
      node.textContent = html;
    };
    return applied;
  }

  // [CUSTOM- OUT 空空如也的两种情况：①agent 的 content 里只有空白文本项
  // （真机表现为"OUT 是个空盒子"）；②工具文本的 markdown 请求**从没被发出去**（工具侧的
  // 队列是只写不读的：只有 assistant/thought 记录才会触发 flush）。两条都钉在这里。
  test('a blank item is skipped, and the raw output is shown instead', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    const node = NS.toolCallView.render(toolWith({
      items: [{ type: 'content', block: { type: 'text', text: '   ' } }],
      output: 'total 4\ndrwxr-xr-x 1 user',
    }), 'e6');
    assert.strictEqual(node.querySelector('.tool-text'), null, 'the blank item contributes nothing');
    const raw = node.querySelector('.tool-raw') as StubNode;
    assert.ok(raw, 'the raw output is rendered instead of an empty box');
    assert.strictEqual(raw.textContent, 'total 4\ndrwxr-xr-x 1 user');
  });

  test('a visible item wins over the raw output', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    const node = NS.toolCallView.render(toolWith({ output: 'RAW OUTPUT' }), 'e7');
    assert.ok(node.querySelector('.tool-text'), 'the agent-formatted item is used');
    assert.strictEqual(node.querySelector('.tool-raw'), null, 'and the fallback stays out of the way');
  });

  test('a tool body actually ASKS the host to render its markdown', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    let asked = 0;
    NS.boot = { requestMarkdown: () => { asked++; } };
    const node = NS.toolCallView.render(toolWithText('some output'), 'e8');
    assert.ok(node.querySelector('.tool-text'), 'the card queued its text');
    assert.strictEqual(asked, 1,
      'the queue is useless if nobody asks: nothing else flushes a TOOL item (transcriptView.flushPending '
      + 'only runs for assistant/thought records)');
  });

  // [CUSTOM- 请求里必须带 sessionId。宿主对每个 item 跑 verifySession，**没有
  // sessionId 的项会被静默丢弃**（protocol.ts 里它是必填字段，但客户端代码是模板字符串，
  // tsc 看不见它）——这一条就是"OUT 永远空白"的真凶：assistant 的 item 一直带着它，
  // 工具项漏了，于是工具正文的 markdown 请求到达宿主就被扔掉，卡上留一个空 .tool-text。
  test('the render request carries the session id the host validates', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    NS.boot = { requestMarkdown: () => { /* captured below */ } };
    NS.toolCallView.render(toolWithText('output text'), 'e9');
    const items = NS.toolCallView.pendingMarkdownItems('session-42') as Array<Record<string, unknown>>;
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].sessionId, 'session-42',
      'without this the host drops the item (verifySession) and the body stays empty');
    assert.ok(items[0].key, 'and the key still names the text');
  });

  test('changed text is re-requested, and the key names the text', () => {
    const { NS } = loadClient();
    recordRendering(NS);
    const node = NS.toolCallView.render(toolWithText('partial output'), 'e1');
    const first = NS.toolCallView.pendingMarkdownItems();
    assert.strictEqual(first.length, 1);
    assert.strictEqual(first[0].text, 'partial output');

    // The agent sends the FINAL text for the same slot. The first request is still
    // unanswered, so BOTH are queued — what matters is that the grown text is among
    // them (with a positional key it never was).
    NS.toolCallView.update(node, toolWithText('partial output plus the rest'), 'e1');
    const second = NS.toolCallView.pendingMarkdownItems();
    const texts = second.map((i: { text: string }) => i.text);
    assert.ok(texts.includes('partial output plus the rest'), `grown text must be requested, got ${JSON.stringify(texts)}`);
    const grown = second.find((i: { text: string }) => i.text === 'partial output plus the rest');
    assert.notStrictEqual(grown.key, first[0].key, 'the key must identify the text, not the position');
  });

  test('the visible card ends up with the HTML of the text it is showing', () => {
    const { NS } = loadClient();
    const applied = recordRendering(NS);
    const node = NS.toolCallView.render(toolWithText('partial'), 'e1');
    const stale = NS.toolCallView.pendingMarkdownItems()[0];
    NS.toolCallView.update(node, toolWithText('partial and the rest'), 'e1');
    const fresh = NS.toolCallView.pendingMarkdownItems()
      .find((i: { text: string }) => i.text === 'partial and the rest');

    // Both replies land (the stale one first, as a slow agent would).
    NS.toolCallView.applyMarkdown(stale.key, '<p>STALE</p>');
    NS.toolCallView.applyMarkdown(fresh.key, '<p>FULL</p>');
    // And then the body rebuilds again with the SAME (grown) text — the cache must
    // hand back FULL, never the fragment.
    const rebuilt = NS.toolCallView.render(toolWithText('partial and the rest'), 'e1');
    assert.strictEqual(rebuilt.querySelector('.tool-text').textContent, '<p>FULL</p>');
    assert.ok(!applied.some(a => a.html === '<p>STALE</p>' && false), 'sanity');
  });

  test('the cache still spares a rebuild of the same text', () => {
    const { NS } = loadClient();
    const applied = recordRendering(NS);
    NS.toolCallView.render(toolWithText('same'), 'e1');
    const item = NS.toolCallView.pendingMarkdownItems()[0];
    NS.toolCallView.applyMarkdown(item.key, '<p>same</p>');

    // A fresh render of the same content (snapshot / hydrate): served from the cache,
    // so no second round trip is queued.
    const rebuilt = NS.toolCallView.render(toolWithText('same'), 'e1');
    assert.strictEqual(NS.toolCallView.pendingMarkdownItems().length, 0, 'no new request');
    assert.strictEqual(rebuilt.querySelector('.tool-text').textContent, '<p>same</p>');
    assert.ok(applied.length >= 2, 'the cached HTML was applied to the rebuilt node');
  });

  // [CUSTOM- 回放时整份 pending 每帧重发的另一半：工具项此前也会跟着重复。
  // 同一段文本（同一个指纹 key）在回填到达之前只该问一次；回填到了才允许重新排队
  // （那时它已在 mdCache 里，正常路径根本不会再问）。
  test('the same tool text is only requested once while its reply is in flight', () => {
    const { NS } = loadClient();
    recordRendering(NS);
    NS.toolCallView.render(toolWithText('same output'), 'e1');
    const first = NS.toolCallView.pendingMarkdownItems('s1') as Array<{ key: string }>;
    assert.strictEqual(first.length, 1);
    assert.strictEqual(NS.toolCallView.pendingMarkdownItems('s1').length, 0,
      'the same text must not be re-sent every frame');
    // A different session identity re-arms it (an item asked with null is dropped by the host).
    assert.strictEqual(NS.toolCallView.pendingMarkdownItems('s2').length, 1);
    // The reply closes the in-flight entry.
    NS.toolCallView.applyMarkdown(first[0].key, '<p>x</p>');
    assert.strictEqual(NS.toolCallView.pendingMarkdownItems('s2').length, 0);
  });

  test('a Read location arriving later invalidates the cached markdown request', () => {
    const { NS } = loadClient();
    recordRendering(NS);
    const body = '1\tconst value = 1;';
    const text = '```\n' + body + '\n```';
    const readTool = (locations: Array<Record<string, unknown>>) => toolWith({
      kind: 'read', command: null, locations,
      items: [{ type: 'content', block: { type: 'text', text } }],
    });
    const node = NS.toolCallView.render(readTool([]), 'read-e1');
    const first = NS.toolCallView.pendingMarkdownItems('s1')
      .find((item: { text: string }) => item.text === text);
    assert.ok(first, 'the unlabelled Read text is requested');
    NS.toolCallView.applyMarkdown(first.key, '<p>PLAIN</p>');

    NS.toolCallView.update(node, readTool([{ path: '/repo/a.ts', name: 'a.ts', line: 1 }]), 'read-e1');
    const second = NS.toolCallView.pendingMarkdownItems('s1')
      .find((item: { text: string }) => item.text === text);
    assert.ok(second, 'the same text must be re-requested once the host has a path');
    assert.notStrictEqual(second.key, first.key,
      'the cache key must include the Read context, or the plain HTML stays forever');
  });

  test('a late Read kind change also invalidates the cached markdown request', () => {
    const { NS } = loadClient();
    recordRendering(NS);
    const text = '```\n1\tconst value = 1;\n```';
    const tool = (kind: string) => toolWith({
      kind, command: null, locations: [{ path: '/repo/a.ts', name: 'a.ts', line: 1 }],
      items: [{ type: 'content', block: { type: 'text', text } }],
    });
    const node = NS.toolCallView.render(tool('other'), 'read-e2');
    const first = NS.toolCallView.pendingMarkdownItems('s1')
      .find((item: { text: string }) => item.text === text);
    assert.ok(first);
    NS.toolCallView.applyMarkdown(first.key, '<p>PLAIN</p>');

    NS.toolCallView.update(node, tool('read'), 'read-e2');
    const second = NS.toolCallView.pendingMarkdownItems('s1')
      .find((item: { text: string }) => item.text === text);
    assert.ok(second, 'a kind change must rebuild the body and re-ask');
    assert.notStrictEqual(second.key, first.key);
  });
});

suite('chat client logic: details pane in the right rail (stub DOM)', () => {
  // [CUSTOM- Details 是右栏的第二种内容：再渲染一份同视图模型的卡片，
  // 不搬 DOM。这些测试只断言逻辑（模式、容器、同一段 markdown 的两个宿主）。
  function railElements() {
    const mk = (cls: string) => { const n = new StubNode('div'); n.className = cls; return n; };
    const messages = new StubNode('div');
    const sidebar = mk('outline-sidebar');
    sidebar.hidden = true;
    const head = mk('outline-sidebar-head');
    const modes = mk('outline-mode-tabs');
    const outlineMode = new StubNode('button');
    outlineMode.className = 'outline-mode-tab';
    outlineMode.setAttribute('data-rail-pane', 'outline');
    const detailsMode = new StubNode('button');
    detailsMode.className = 'outline-mode-tab';
    detailsMode.setAttribute('data-rail-pane', 'details');
    modes.appendChild(outlineMode);
    modes.appendChild(detailsMode);
    head.appendChild(modes);
    const tabs = mk('outline-tabs');
    tabs.setAttribute('data-outline-tabs', '');
    const sideHead = mk('outline-head');
    const sideList = mk('outline-list');
    const detail = mk('detail-pane');
    detail.hidden = true;
    const detailHead = mk('detail-pane-head');
    const title = new StubNode('span');
    title.className = 'detail-pane-title';
    title.textContent = 'Details';
    const kind = new StubNode('span');
    kind.className = 'detail-pane-kind';
    kind.hidden = true;
    detailHead.appendChild(title);
    detailHead.appendChild(kind);
    const detailBody = mk('detail-pane-body');
    detail.appendChild(detailHead);
    detail.appendChild(detailBody);
    sidebar.appendChild(head);
    sidebar.appendChild(tabs);
    sidebar.appendChild(sideHead);
    sidebar.appendChild(sideList);
    sidebar.appendChild(detail);
    const drawer = new StubNode('div');
    const drawerHead = mk('outline-head');
    const info = new StubNode('span');
    info.className = 'outline-head-info';
    drawerHead.appendChild(info);
    const drawerList = mk('outline-list');
    drawer.appendChild(drawerHead);
    drawer.appendChild(drawerList);
    const resize = mk('outline-resize');
    return { messages, sidebar, sideHead, sideList, drawer, detail, detailBody, kind, outlineMode, detailsMode, resize };
  }

  function setup(): Record<string, any> {
    const rail = railElements();
    const elements: Record<string, StubNode> = {
      messages: rail.messages,
      outlineSidebar: rail.sidebar,
      detailPane: rail.detail,
      outlineResize: rail.resize,
    };
    const h = loadClient(elements);
    h.NS.transcriptView.init(rail.messages);
    h.NS.outline.init(rail.messages, rail.drawer, new StubNode('button'));
    h.NS.detailPane.init();
    return { ...rail, ...h };
  }

  function toolView(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      toolCallId: 'tc1', title: 'npm test', kind: 'execute', status: 'completed',
      command: 'npm test', toolName: 'Bash',
      items: [{ type: 'content', block: { type: 'text', text: 'OUT' } }],
      ...over,
    };
  }

  function addTool(NS: Record<string, any>, view: Record<string, unknown> = toolView()): void {
    NS.transcriptView.append({
      id: 't1', kind: 'tool', at: 1, toolCallId: 'tc1', toolView: view,
    }, view);
  }

  function openDetails(h: ReturnType<typeof setup>): void {
    addTool(h.NS);
    h.NS.detailPane.setFocus('s1');
    h.NS.detailPane.open('t1');
  }

  test('the context menu offers "Open in details" for tool records only', () => {
    const h = setup();
    addTool(h.NS);
    h.NS.transcriptView.append({ id: 'u1', kind: 'user', at: 2, text: 'hi' }, undefined);
    // A tool record whose view model has not arrived is an empty shell: nothing to show.
    h.NS.transcriptView.append({ id: 't2', kind: 'tool', at: 3, toolCallId: 'tc2' }, undefined);

    const nodeOf = (id: string) => {
      const node = new StubNode('div');
      node.setAttribute('data-entry-id', id);
      return node;
    };
    const toolItems = h.NS.contextMenu.itemsFor(nodeOf('t1')) as Array<{ label: string }>;
    assert.ok(toolItems.some(i => i.label === 'Open in details'), 'the tool record offers it');
    const userItems = h.NS.contextMenu.itemsFor(nodeOf('u1')) as Array<{ label: string }>;
    assert.ok(!userItems.some(i => i.label === 'Open in details'), 'a user message does not');
    const shellItems = h.NS.contextMenu.itemsFor(nodeOf('t2')) as Array<{ label: string }>;
    assert.ok(!shellItems.some(i => i.label === 'Open in details'),
      'without a view model there is no card to copy');
  });

  test('opening from the menu switches the rail to Details and renders the card', () => {
    const h = setup();
    addTool(h.NS);
    h.NS.detailPane.setFocus('s1');

    const node = new StubNode('div');
    node.setAttribute('data-entry-id', 't1');
    const items = h.NS.contextMenu.itemsFor(node) as Array<{ label: string; run: () => void }>;
    items.find(i => i.label === 'Open in details')!.run();

    assert.strictEqual(h.NS.outline.pane(), 'details');
    assert.strictEqual(h.sidebar.hidden, false, 'the rail is open');
    assert.strictEqual(h.detail.hidden, false, 'the detail pane is the visible section');
    assert.strictEqual(h.sideList.hidden, true, 'the outline list is hidden in Details mode');
    const card = h.detailBody.querySelector('.tool') as StubNode;
    assert.ok(card, 'the full card (head included) is rendered into the rail');
    assert.ok(card.querySelector('.tool-head'), 'card head included');
    assert.strictEqual(card.querySelector('.tool-head')!.getAttribute('aria-expanded'), 'true',
      'the detail copy opens its body (its own expansion state)');
    // The inline card is untouched: the detail copy is a second render.
    const inline = h.NS.transcriptView.node('t1') as StubNode;
    assert.ok(inline && inline.parentNode === h.messages, 'the inline record stays in #messages');
  });

  test('the card-head button opens the same controller without toggling the card', () => {
    const h = setup();
    addTool(h.NS);
    h.NS.detailPane.setFocus('s1');
    const inline = h.NS.transcriptView.node('t1') as StubNode;
    const btn = inline.querySelector('.tool-open-detail') as StubNode;
    assert.ok(btn, 'every tool card head has the entry point');
    assert.strictEqual(btn.tagName, 'BUTTON', 'it is a real, keyboard-focusable button');
    assert.strictEqual(btn.getAttribute('aria-label'), 'Open details in the sidebar');

    const body = inline.querySelector('.tool-body') as StubNode;
    h.NS.links.installDelegatedHandlers(h.messages);
    dispatchClick(btn, h.docListeners);
    assert.strictEqual(h.NS.outline.pane(), 'details');
    assert.strictEqual(body.hidden, true, 'the inline copy stays collapsed');
  });

  test('the head-row wrapper keeps the card toggle working', () => {
    // [CUSTOM- The ⤢ button had to become a SIBLING of .tool-head (nested buttons
    // are invalid), so the body is no longer inside the head's parent. The delegated
    // toggle must still find it.
    const h = setup();
    addTool(h.NS);
    h.NS.links.installDelegatedHandlers(h.messages);
    const inline = h.NS.transcriptView.node('t1') as StubNode;
    const head = inline.querySelector('.tool-head') as StubNode;
    const body = inline.querySelector('.tool-body') as StubNode;
    assert.strictEqual(body.hidden, true);
    dispatchClick(head, h.docListeners);
    assert.strictEqual(body.hidden, false, 'clicking the head opens the body');
    dispatchClick(head, h.docListeners);
    assert.strictEqual(body.hidden, true, 'and closes it again');
  });

  test('a later toolUpdate updates the detail copy from the same view model', () => {
    const h = setup();
    openDetails(h);
    const updated = toolView({ description: 'ran the test suite', status: 'failed' });
    h.NS.transcriptView.updateTool('t1', updated);
    h.NS.detailPane.onEntryUpdated('t1');
    assert.strictEqual(h.detailBody.querySelector('.tool-title')!.textContent, 'ran the test suite');
    assert.ok(h.detailBody.querySelector('.tool-status')!.className.includes('tc-failed'),
      'the status patch reached the copy too');
  });

  test('Esc closes Details and returns to Outline (IME / inputs are not hijacked)', () => {
    const h = setup();
    openDetails(h);
    const fire = (event: Record<string, unknown>) => {
      let prevented = false;
      let stopped = false;
      const payload = { preventDefault: () => { prevented = true; }, stopPropagation: () => { stopped = true; }, ...event };
      for (const fn of h.docListeners.keydown ?? []) { fn(payload); }
      return { prevented, stopped };
    };

    // IME composition: the Escape belongs to the input method.
    fire({ key: 'Escape', isComposing: true });
    assert.strictEqual(h.NS.outline.pane(), 'details', 'composing Escape is ignored');
    (h.doc as unknown as Record<string, unknown>).activeElement = new StubNode('input');
    fire({ key: 'Escape' });
    assert.strictEqual(h.NS.outline.pane(), 'details', 'Escape inside an input is not hijacked');
    (h.doc as unknown as Record<string, unknown>).activeElement = new StubNode('body');

    const result = fire({ key: 'Escape' });
    assert.strictEqual(result.prevented, true);
    assert.strictEqual(result.stopped, true);
    assert.strictEqual(h.NS.outline.pane(), 'outline', 'back to Outline mode');
    assert.strictEqual(h.detail.hidden, true);
    assert.strictEqual(h.sideList.hidden, false, 'the outline list is visible again');
  });

  test('focus change restores the remembered entry, and clears when it is gone', () => {
    const h = setup();
    openDetails(h);
    assert.ok(h.detailBody.querySelector('.tool'));

    h.NS.transcriptView.hydrate({ sessionId: 's2', entries: [] });
    h.NS.detailPane.setFocus('s2');
    assert.strictEqual(h.detailBody.querySelector('.tool'), null, 'a session without that entry shows no card');
    assert.ok(h.detailBody.querySelector('.detail-empty'), 'and shows the calm empty state');

    const view = toolView();
    h.NS.transcriptView.hydrate({
      sessionId: 's1',
      entries: [{ id: 't1', kind: 'tool', at: 1, toolCallId: 'tc1', toolView: view }],
    });
    h.NS.detailPane.setFocus('s1');
    assert.ok(h.detailBody.querySelector('.tool'), 'returning to the session restores the detail');
    assert.strictEqual(h.NS.outline.pane(), 'details');
  });

  test('Details keeps its own width; the outline width is restored untouched', () => {
    const h = setup();
    h.NS.outline.applyPrefs({ outlineMode: 'sidebar', outlineWidth: 240 });
    assert.strictEqual(h.sidebar.style.width, '240px');

    h.NS.outline.setPane('details');
    assert.strictEqual(h.sidebar.style.width, '420px', 'default max(outline width, 420px)');

    // Drag the shared handle while Details owns the width.
    h.resize.dispatch('pointerdown', { clientX: 500, pointerId: 1, preventDefault: () => {} });
    h.resize.dispatch('pointermove', { clientX: 450 });
    h.resize.dispatch('pointerup', { clientX: 450, pointerId: 1 });
    assert.strictEqual(h.sidebar.style.width, '470px', 'the drag widened the Details pane');

    h.NS.outline.setPane('outline');
    assert.strictEqual(h.sidebar.style.width, '240px',
      'the outline keeps the width it had before Details; the drag did not overwrite it');

    h.NS.outline.setPane('details');
    assert.strictEqual(h.sidebar.style.width, '470px', 'Details remembers its own width');
  });

  test('the same tool text is one markdown request and renders into both hosts', () => {
    const h = setup();
    const applied: Array<{ node: StubNode; html: string }> = [];
    h.NS.dom.setSanitizedHtml = (node: StubNode, html: string) => {
      applied.push({ node, html });
      node.textContent = html;
    };
    openDetails(h);
    h.NS.toolCallView.materialize(h.messages.querySelector('.tool-body'));

    const requests = h.NS.toolCallView.pendingMarkdownItems('s1') as Array<{ key: string; text: string }>;
    assert.strictEqual(requests.length, 1, 'one request per text, even with two hosts');
    assert.strictEqual(requests[0].text, 'OUT');
    h.NS.toolCallView.applyMarkdown(requests[0].key, '<p>BOTH</p>');

    const inlineText = h.messages.querySelector('.tool-text') as StubNode;
    const detailText = h.detailBody.querySelector('.tool-text') as StubNode;
    assert.ok(inlineText && detailText, 'both copies have a text host');
    assert.strictEqual(inlineText.textContent, '<p>BOTH</p>', 'the inline host received it');
    assert.strictEqual(detailText.textContent, '<p>BOTH</p>', 'so did the detail host');
    assert.strictEqual(applied.filter(a => a.html === '<p>BOTH</p>').length, 2,
      'the rendered HTML was applied to both still-connected hosts');
  });
});

suite('chat client logic: history picker filter (stub DOM)', () => {
  // [CUSTOM- The report this pins: **picking a directory closed the whole
  // "Previous session" list.** Cause, and the reason only a real dispatch order can
  // show it: the click handler re-renders the menu, which DETACHES the very button
  // that is still bubbling, and the drawer's click-away listener then asked
  // `drawer.contains(event.target)` — false for a detached node — so the click looked
  // like a click outside. (Reading the two handlers side by side says nothing; run
  // them in order and it is obvious. pitfalls #25.)

  /** Mirrors the #history drawer in body.ts — if that markup changes, follow it here. */
  function historyDrawer(): { elements: Record<string, StubNode>; drawer: StubNode; chip: StubNode; restore: StubNode; menu: StubNode; list: StubNode; search: StubNode; clear: StubNode } {
    const button = new StubNode('button');
    const drawer = new StubNode('div');
    const head = new StubNode('div');
    const info = new StubNode('span');
    const chip = new StubNode('button');
    const restore = new StubNode('button');
    const menu = new StubNode('div');
    const searchRow = new StubNode('div');
    const search = new StubNode('input');
    const clear = new StubNode('button');
    const list = new StubNode('div');
    // The classes are the contract sessionMenu looks up, so they are copied verbatim
    // from the markup ('.outline-head-info' is the count container the chip sits next
    // to; '.outline-list' is where the rows go).
    drawer.className = 'outline';
    drawer.hidden = true;
    head.className = 'outline-head';
    info.className = 'outline-head-info';
    chip.className = 'picker-btn filter-chip';
    chip.hidden = true;
    restore.className = 'picker-btn restore-btn';
    restore.hidden = true;
    menu.className = 'picker-menu down';
    searchRow.className = 'outline-search-row';
    search.className = 'outline-search';
    clear.className = 'outline-search-clear';
    clear.hidden = true;
    list.className = 'outline-list';
    head.appendChild(info);
    head.appendChild(chip);
    head.appendChild(restore);
    head.appendChild(menu);
    searchRow.appendChild(search);
    searchRow.appendChild(clear);
    drawer.appendChild(head);
    drawer.appendChild(searchRow);
    drawer.appendChild(list);
    return {
      elements: {
        historyBtn: button, history: drawer, historyFilter: chip, historyRestore: restore,
        historyFilterMenu: menu, historySearch: search, historySearchClear: clear,
      },
      drawer, chip, restore, menu, list, search, clear,
    };
  }

  const SESSIONS = [
    { sessionId: 'a1', title: 'alpha one', cwd: '/git/alpha', dirKey: '/git/alpha', updatedAt: '2026-09-20T00:00:00Z' },
    { sessionId: 'a2', title: 'alpha two', cwd: '/git/alpha', dirKey: '/git/alpha', updatedAt: '2026-09-19T00:00:00Z' },
    { sessionId: 'b1', title: 'beta one', cwd: '/git/beta', dirKey: '/git/beta', updatedAt: '2026-09-18T00:00:00Z' },
  ];
  const DIRECTORIES = [
    { key: '/git/alpha', cwd: '/git/alpha', name: 'alpha', count: 2, current: true },
    { key: '/git/beta', cwd: '/git/beta', name: 'beta', count: 1, current: false },
  ];

  /**
   * An open drawer with a filled list, exactly as boot would leave it.
   *
   * [CUSTOM- `opts` seeds the two inputs the default filter now reads:
   * `tabCwd` = the directory the ADDRESS BAR shows (`NS.tabs.currentCwd`, the only
   * collaborator sessionMenu reads it from) and `uiState` = the persisted UI
   * preferences (`NS.boot.recallUi`). Both default to "nothing", which is the
   * state the 079-era tests were written against.
   */
  function openedPicker(
    overrides: Record<string, unknown> = {},
    opts: { tabCwd?: string | null; tabAgent?: string | null; uiState?: Record<string, unknown> } = {},
  ): { NS: Record<string, any>; docListeners: Record<string, Array<(e: any) => void>>; tree: ReturnType<typeof historyDrawer>; posted: Array<Record<string, any>>; pop: ReturnType<typeof popoverElements> } {
    const tree = historyDrawer();
    const pop = popoverElements();
    const { NS, docListeners } = loadClient({ ...tree.elements, popover: pop.root });
    NS.popover.install();
    NS.tabs = {
      currentCwd: () => opts.tabCwd ?? null,
      // [CUSTOM- 地址栏显示的 agent（草稿页可能与宿主上次聚焦的会话不同）。
      currentAgent: () => opts.tabAgent ?? null,
    };
    if (opts.uiState) { NS.boot.recallUi = () => ({ ...opts.uiState }); }
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    NS.sessionMenu.init();
    dispatchClick(tree.elements.historyBtn, docListeners);   // the ↺ button opens it
    // ...and the host's reply fills the list (this is what `setHistory` sees).
    NS.sessionMenu.setHistory({
      type: 'history', agentName: 'Claude Code', source: 'agent',
      sessions: SESSIONS, directories: DIRECTORIES,
      ...overrides,
    });
    return { NS, docListeners, tree, posted, pop };
  }

  function filterRows(menu: StubNode): StubNode[] {
    return menu.querySelectorAll('[data-filter-key]');
  }

  // [CUSTOM- 2026-11-22] 历史抽屉标题行只显示 Agent 品牌图标，名称放 tooltip
  // （用户反馈：图标 + 名称叠在计数行太乱，但图标本身有用）。
  test('the history header shows the agent glyph without its name', () => {
    const { tree } = openedPicker({ agentName: 'Codex CLI', agentKind: 'codex' });
    const icon = tree.drawer.querySelector('.outline-agent');
    assert.ok(icon, 'the header carries an agent glyph');
    assert.ok(icon!.querySelector('svg'), 'the glyph comes from the shared icon set');
    assert.strictEqual(icon!.title, 'Agent: Codex CLI');
    assert.strictEqual(icon!.childNodes.length, 1, 'glyph only — the name stays in the tooltip');
  });

  // [CUSTOM- 历史抽屉必须按**地址栏显示的那个 agent** 去列：草稿页选了 Claude 却列出
  // Codex 历史（图标也对不上）就是漏了这个字段时宿主回退到"上次聚焦的会话"造成的。
  test('the picker asks for the agent the address bar shows', () => {
    const { posted } = openedPicker({}, { tabAgent: 'Codex CLI' });
    const ask = posted.find(message => message.type === 'listHistory');
    assert.ok(ask, 'the drawer asks for the history');
    assert.strictEqual(ask!.agentName, 'Codex CLI');
  });

  test('a picker with no known agent keeps the message as it was', () => {
    const { posted } = openedPicker();
    const ask = posted.find(message => message.type === 'listHistory');
    assert.ok(ask);
    assert.strictEqual('agentName' in ask!, false);
  });

  test('picking a directory keeps the list open and filters it', () => {
    const { docListeners, tree } = openedPicker();
    const { drawer, chip, menu, list } = tree;
    assert.strictEqual(drawer.hidden, false, 'the drawer must be open before the click');

    dispatchClick(chip, docListeners);            // open the filter menu
    assert.ok(menu.className.includes('open'), 'the chip opens the menu');

    const beta = filterRows(menu).find(r => r.getAttribute('data-filter-key') === '/git/beta');
    assert.ok(beta, 'the menu offers the directory');
    dispatchClick(beta!, docListeners);

    // THE BUG: the drawer closed, because the click-away check ran after the menu
    // (and the button that was clicked) had been rebuilt away.
    assert.strictEqual(drawer.hidden, false, 'picking a directory must NOT close the list');
    assert.strictEqual(list.querySelectorAll('.outline-item').length, 1, 'only the beta session remains');
    assert.ok(chip.querySelector('.picker-label')!.textContent.includes('beta'), 'the chip shows the picked directory');
  });

  test('the menu stays open after a pick, so folders can be compared', () => {
    const { docListeners, tree } = openedPicker();
    const { chip, menu } = tree;
    dispatchClick(chip, docListeners);
    dispatchClick(filterRows(menu)[1], docListeners);
    assert.ok(menu.className.includes('open'), 'the picker stays open for the next comparison');
  });

  test('"All folders" restores the whole list, still open', () => {
    const { docListeners, tree } = openedPicker();
    const { drawer, menu, list } = tree;
    dispatchClick(tree.chip, docListeners);
    dispatchClick(filterRows(menu)[1], docListeners);
    // "All folders" carries the empty key (see makeFilterRow).
    const all = filterRows(menu).find(r => r.getAttribute('data-filter-key') === '');
    assert.ok(all, 'the menu offers "All folders"');
    dispatchClick(all!, docListeners);
    assert.strictEqual(drawer.hidden, false, 'still open');
    assert.strictEqual(list.querySelectorAll('.outline-item').length, 3, 'every session is back');
  });

  // [CUSTOM- 2026-12-03 只有一个目录候选时，chip 也必须可见：旧判据把它整颗隐藏，
  // 于是「All folders」这个开关根本打不开（用户报的草稿页历史列表）。
  test('a single directory still offers the filter chip and All folders', () => {
    const { docListeners, tree } = openedPicker({
      sessions: [SESSIONS[0]],
      directories: [DIRECTORIES[0]],
    });
    assert.strictEqual(tree.chip.hidden, false, 'the chip stays reachable');
    dispatchClick(tree.chip, docListeners);
    const all = filterRows(tree.menu).find(r => r.getAttribute('data-filter-key') === '');
    assert.ok(all, 'the menu offers All folders');
  });

  test('a click genuinely outside the drawer still closes it', () => {
    // The guard against over-correcting: the click-away behaviour has to survive.
    const { docListeners, tree } = openedPicker();
    dispatchClick(new StubNode('div'), docListeners);
    assert.strictEqual(tree.drawer.hidden, true, 'a real click elsewhere closes the list');
  });

  test('rows without a directory get their own bucket, not silence (093)', () => {
    // A row whose directory the agent never reported is not "some other folder" —
    // nothing is known about it. Dropping it silently under a folder filter was a guess
    // dressed up as a rule.
    // One row the agent reported WITHOUT a directory (so the client cannot place it).
    const withNoDir = [
      ...SESSIONS,
      { sessionId: 'x1', title: 'nowhere', updatedAt: '2026-09-17T00:00:00Z' },
    ] as Array<Record<string, unknown>>;
    const { docListeners, tree } = openedPicker({ sessions: withNoDir, source: 'merged' });
    const { chip, menu, list } = tree;

    dispatchClick(chip, docListeners);
    const unknown = filterRows(menu).find(r => r.getAttribute('data-filter-key') === '~unknown');
    assert.ok(unknown, 'the menu offers the unknown bucket');
    assert.ok(unknown!.textContent.includes('Unknown folder') && unknown!.textContent.includes('1 session'),
      `the bucket carries its own count, got: ${unknown!.textContent}`);

    dispatchClick(unknown!, docListeners);
    assert.strictEqual(list.querySelectorAll('.outline-item').length, 1, 'and it filters to exactly those rows');
    assert.ok(chip.querySelector('.picker-label')!.textContent.includes('Unknown folder'), 'the chip names it');
  });

  test('the count line says how many rows the folder filter hid (093)', () => {
    const withNoDir = [
      ...SESSIONS,
      { sessionId: 'x1', title: 'nowhere', updatedAt: '2026-09-17T00:00:00Z' },
    ] as Array<Record<string, unknown>>;
    const { docListeners, tree } = openedPicker({ sessions: withNoDir, source: 'merged' });
    // Filter by a real folder: the unplaced row is hidden, and the line must say so
    // (otherwise it just vanished).
    dispatchClick(tree.chip, docListeners);
    const alpha = filterRows(tree.menu).find(r => r.getAttribute('data-filter-key') === '/git/alpha');
    dispatchClick(alpha!, docListeners);

    const count = tree.list.parentNode!.querySelector('.outline-count') ?? tree.drawer.querySelector('.outline-count');
    const text = count!.textContent;
    assert.ok(text.includes('2 of 4 sessions'), `the filtered count, got: ${text}`);
    assert.ok(text.includes('1 without a folder'), `the hidden explanation, got: ${text}`);
    assert.ok(text.includes('from the agent + local sources'), `the source label, got: ${text}`);
  });

  test('a supplement merges into the shown list without replacing it (095)', () => {
    const { NS, tree } = openedPicker();
    // The supplement returns a row the list already has (a1) plus a new one (c1);
    // a1 must keep its ORIGINAL title, and c1 must be appended — not replace the list.
    NS.sessionMenu.applySupplement({
      type: 'historySupplement', agentName: 'Claude Code', cwd: '/git/alpha',
      sessions: [
        { sessionId: 'a1', title: 'overridden title', cwd: '/git/alpha', dirKey: '/git/alpha', fromDisk: true },
        { sessionId: 'c1', title: 'gamma one', cwd: '/git/alpha', dirKey: '/git/alpha', fromDisk: true, updatedAt: '2026-09-21T00:00:00Z' },
      ],
    });
    const items = tree.list.querySelectorAll('.outline-item');
    assert.strictEqual(items.length, 4, 'one new row is merged, the rest stay');
    const a1 = items.find(i => i.getAttribute('data-open-session') === 'a1');
    assert.ok(a1, 'a1 is still present');
    assert.ok(a1!.textContent.includes('alpha one'), 'and it kept its title, not the supplement copy');
    assert.ok(items.find(i => i.getAttribute('data-open-session') === 'c1'), 'the new row is present');
    assert.strictEqual(items[0].getAttribute('data-open-session'), 'c1',
      'and the newest row is sorted to the top, not appended at the bottom');
  });

  // [CUSTOM- The drawer's folder filter now defaults to the directory the
  // ADDRESS BAR is showing, and the on/off preference flips to ON.

  test('the request carries the address bar directory, and the list opens filtered to it (155)', () => {
    const { posted, tree } = openedPicker({}, { tabCwd: '/git/alpha' });
    assert.strictEqual(posted.find(m => m.type === 'listHistory')!.cwd, '/git/alpha',
      'the address bar directory rides along with the request');
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 2,
      'only the sessions of that directory are listed');
    assert.ok(tree.chip.querySelector('.picker-label')!.textContent.includes('alpha'),
      'and the chip says which folder is filtering');
  });

  test('no directory in the address bar = the whole list (155)', () => {
    // The rule is conditional: nothing focused, so there is nothing to filter by —
    // NOT a folder picked on the user's behalf.
    const { posted, tree } = openedPicker({}, { tabCwd: null });
    assert.strictEqual(posted.find(m => m.type === 'listHistory')!.cwd, undefined,
      'nothing to send');
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 3, 'every session is listed');
  });

  test('the default is ON even when no preference was ever stored (155)', () => {
    // The behavior change: 079 only filtered after the user had turned it on once.
    const { tree } = openedPicker({}, { tabCwd: '/git/alpha', uiState: {} });
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 2);
  });

  test('a remembered "All folders" keeps the next open unfiltered (155)', () => {
    // The user's decision sticks, including across a webview reload (this is the
    // state recallUi hands back).
    const { tree } = openedPicker({}, { tabCwd: '/git/alpha', uiState: { historyFolderFilter: false } });
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 3, 'the remembered choice wins');
  });

  test('choosing "All folders" is persisted as the preference (155)', () => {
    const { NS, docListeners, tree } = openedPicker({}, { tabCwd: '/git/alpha' });
    const patches: Array<Record<string, unknown>> = [];
    NS.boot.persistUi = (p: Record<string, unknown>) => { patches.push(p); };
    dispatchClick(tree.chip, docListeners);
    const all = filterRows(tree.menu).find(r => r.getAttribute('data-filter-key') === '');
    dispatchClick(all!, docListeners);
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 3, 'all folders now');
    assert.deepStrictEqual(patches, [{ historyFolderFilter: false }], 'and the choice is recorded');
  });

  test('the default folder also gets its disk supplement requested (155/095)', () => {
    // A default folder that is not the first workspace folder would otherwise show a
    // list missing exactly the disk-only sessions 094 was built for. The reply mirrors
    // what the host sends when asked about beta: THAT candidate is the current one.
    const { posted } = openedPicker({
      directories: [
        { key: '/git/alpha', cwd: '/git/alpha', name: 'alpha', count: 2, current: false },
        { key: '/git/beta', cwd: '/git/beta', name: 'beta', count: 1, current: true },
      ],
    }, { tabCwd: '/git/beta' });
    assert.deepStrictEqual(posted.filter(m => m.type === 'supplementHistory'),
      [{ type: 'supplementHistory', cwd: '/git/beta' }]);
  });

  test('the empty-state "Show all folders" shows everything without turning the filter off', () => {
    // The escape hatch in the empty state is a TEMPORARY view, not a preference:
    // it must NOT write historyFolderFilter, so the next open still auto-filters.
    const { NS, docListeners, tree } = openedPicker(
      {
        sessions: [
          { sessionId: 'b1', title: 'beta one', cwd: '/git/beta', dirKey: '/git/beta', updatedAt: '2026-09-18T00:00:00Z' },
        ],
        directories: [
          { key: '/git/alpha', cwd: '/git/alpha', name: 'alpha', count: 0, current: true },
          { key: '/git/beta', cwd: '/git/beta', name: 'beta', count: 1, current: false },
        ],
      },
      { tabCwd: '/git/alpha' },
    );
    // Filtered to the (empty) address-bar directory -> the empty state with the escape.
    const emptyRow = tree.list.querySelector('.outline-item');
    assert.ok(emptyRow, 'the empty state offers the escape');
    assert.ok(emptyRow!.textContent.includes('Show all folders'), 'the escape is labelled');

    const patches: Array<Record<string, unknown>> = [];
    NS.boot.persistUi = (p: Record<string, unknown>) => { patches.push(p); };
    dispatchClick(emptyRow!, docListeners);

    const rows = tree.list.querySelectorAll('.outline-item');
    assert.strictEqual(rows.length, 1, 'the beta session is now listed');
    assert.strictEqual(rows[0].getAttribute('data-open-session'), 'b1', 'it is the beta session');
    assert.deepStrictEqual(patches, [], 'temporary: the filter preference is NOT written');
  });

  test('history limit applies after filtering without hiding older searchable sessions', () => {
    const { NS, tree } = openedPicker();
    NS.sessionMenu.applyPrefs({ historyDisplayLimit: 1 });
    assert.strictEqual(sessionRows(tree).length, 1);
    assert.strictEqual(sessionRows(tree)[0].getAttribute('data-open-session'), 'a1');
    assert.ok(tree.list.parentNode!.querySelector('.outline-head-info')!.textContent.includes('1'));
    tree.search.value = 'beta';
    tree.search.dispatch('input', {});
    assert.strictEqual(sessionRows(tree).length, 1);
    assert.strictEqual(sessionRows(tree)[0].getAttribute('data-open-session'), 'b1');
    tree.search.value = '';
    tree.search.dispatch('input', {});
    NS.sessionMenu.applyPrefs({ historyDisplayLimit: 0 });
    assert.strictEqual(sessionRows(tree).length, 3);
  });

  test('free-text search filters titles/ids, stays combined with the folder filter, and clears', () => {
    const { docListeners, tree } = openedPicker();
    const { drawer, list, search } = tree;

    search.value = 'beta';
    search.dispatch('input', {});
    assert.strictEqual(sessionRows(tree).length, 1);
    assert.strictEqual(sessionRows(tree)[0].getAttribute('data-open-session'), 'b1');
    assert.ok(list.parentNode!.querySelector('.outline-head-info')!.textContent.includes('1 of 3'),
      'the count says the search narrowed the list');
    assert.strictEqual(tree.clear.hidden, false, 'the clear affordance appears');

    // Folder + search are AND, not "replace each other".
    dispatchClick(tree.chip, docListeners);
    const betaFolder = filterRows(tree.menu).find(r => r.getAttribute('data-filter-key') === '/git/beta');
    dispatchClick(betaFolder!, docListeners);
    search.value = 'alpha';
    search.dispatch('input', {});
    assert.strictEqual(sessionRows(tree).length, 0, 'beta folder + alpha query matches nothing');
    const clearRow = list.querySelector('[data-clear-search]');
    assert.ok(clearRow, 'the empty state offers a clear action');
    dispatchClick(clearRow!, docListeners);
    assert.strictEqual(sessionRows(tree).length, 1, 'clearing the query restores the beta folder row');
    assert.strictEqual(sessionRows(tree)[0].getAttribute('data-open-session'), 'b1');
    assert.strictEqual(drawer.hidden, false, 'the drawer stays open throughout');
  });

  test('Escape clears the query before it closes the drawer', () => {
    const { docListeners, tree } = openedPicker();
    tree.search.value = 'beta';
    tree.search.dispatch('input', {});
    const key = { key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} };
    for (const fn of docListeners.keydown ?? []) { fn(key); }
    assert.strictEqual(tree.drawer.hidden, false, 'the drawer is still open');
    assert.strictEqual(tree.search.value, '', 'the first Escape clears the search');
    assert.strictEqual(sessionRows(tree).length, 3);
    for (const fn of docListeners.keydown ?? []) { fn(key); }
    assert.strictEqual(tree.drawer.hidden, true, 'the second Escape closes the drawer');
  });

  test('the search box is reset when the drawer is reopened', () => {
    const { docListeners, tree } = openedPicker();
    tree.search.value = 'beta';
    tree.search.dispatch('input', {});
    dispatchClick(tree.elements.historyBtn, docListeners);   // close
    dispatchClick(tree.elements.historyBtn, docListeners);   // reopen
    assert.strictEqual(tree.search.value, '');
    assert.strictEqual(tree.clear.hidden, true);
  });

  test('the history dropdown is capped to the remaining Chat panel height', () => {
    const { docListeners, tree } = openedPicker();
    tree.drawer.rectTop = 100;
    dispatchClick(tree.elements.historyBtn, docListeners);   // close
    dispatchClick(tree.elements.historyBtn, docListeners);   // reopen
    assert.strictEqual(tree.drawer.style.maxHeight, '692px',
      'viewport 800 - top 100 - 8px gap');
  });

  // [CUSTOM- 行右端的悬停动作（Archive / Rename，仅悬停显示）。
  // 两个要点：①图标按钮是行按钮的**兄弟**（button 不能嵌 button，见 buildRowActions）；
  // ②点击只发消息，等宿主的 `sessionAction` 回执再改列表 —— 不做乐观更新。
  // ⚠️ 桩 DOM 的选择器只支持 [attr]（存在性），不支持 [attr=value] —— 找按钮要取回来自己比。
  function actionBtnOf(wrap: StubNode, kind: string): StubNode {
    const hit = wrap.querySelectorAll('[data-session-action]')
      .find(b => b.getAttribute('data-session-action') === kind);
    assert.ok(hit, `expected a ${kind} action button`);
    return hit!;
  }

  /** 真会话行。空态行（「Show all folders」那条）也带 `.outline-item`，不能靠它计数。 */
  function sessionRows(tree: ReturnType<typeof historyDrawer>): StubNode[] {
    return tree.list.querySelectorAll('[data-open-session]');
  }

  test('每行都带一排动作，且动作按钮是行按钮的兄弟（不嵌套）', () => {
    const { tree } = openedPicker();
    const rows = tree.list.querySelectorAll('.outline-item');
    assert.strictEqual(rows.length, 3);
    for (const row of rows) {
      const wrap = row.parentNode!;
      assert.ok(wrap.className.includes('session-row'), '行外面是 .session-row');
      const actions = wrap.querySelectorAll('[data-session-action]');
      assert.strictEqual(actions.length, 3, 'Archive + Delete + Rename');
      assert.strictEqual(
        actions.map(a => a.getAttribute('data-session-action')).join(','),
        'archive,delete,rename');
      // 动作层是行的**兄弟**：按钮的父级不是行按钮，而动作层自身挂在 .session-row 下。
      assert.notStrictEqual(actions[0].parentNode, row, '动作不在行按钮里');
      assert.strictEqual((actions[0].parentNode as StubNode).parentNode, wrap, '动作层挂在行容器下');
    }
  });

  test('点 Archive 只发消息，列表等回执才动', () => {
    const { docListeners, tree, posted } = openedPicker();
    const row = tree.list.querySelectorAll('.outline-item')[0];
    dispatchClick(actionBtnOf(row.parentNode as StubNode, 'archive'), docListeners);
    assert.deepStrictEqual(posted.filter(m => m.type === 'archiveSession'),
      [{ type: 'archiveSession', sessionId: 'a1' }]);
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 3,
      '回执之前列表不动（不做乐观更新）');
    assert.strictEqual(tree.drawer.hidden, false, '列表就地更新，抽屉不关');
  });

  test('点 Delete 先在面板内确认，确认后才真删除（并带上这一行的 agent）', () => {
    const { docListeners, tree, posted, pop } = openedPicker();
    const row = tree.list.querySelectorAll('.outline-item')[1];
    dispatchClick(actionBtnOf(row.parentNode as StubNode, 'delete'), docListeners);
    assert.deepStrictEqual(posted.filter(m => m.type === 'deleteSession'), [],
      '确认之前不发消息');
    assert.strictEqual(pop.root.hidden, false, '面板内浮层出现，而不是宿主 modal');
    assert.ok(pop.message.textContent.includes('alpha two'), '浮层说清删的是哪一条');
    assert.ok(pop.message.textContent.includes('cannot be undone'), '不可逆要说出来');

    dispatchClick(popoverButton(pop.root, 'confirm')!, docListeners);
    assert.deepStrictEqual(posted.filter(m => m.type === 'deleteSession'),
      [{ type: 'deleteSession', sessionId: 'a2', agentName: 'Claude Code' }]);
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 3,
      '回执之前列表不动（不做乐观更新）');
    assert.strictEqual(pop.root.hidden, true, '确认后浮层收起');
  });

  test('点 Delete 后取消：什么都不发，列表也不动', () => {
    const { docListeners, tree, posted, pop } = openedPicker();
    const row = tree.list.querySelectorAll('.outline-item')[1];
    dispatchClick(actionBtnOf(row.parentNode as StubNode, 'delete'), docListeners);
    dispatchClick(popoverButton(pop.root, 'cancel')!, docListeners);
    assert.deepStrictEqual(posted.filter(m => m.type === 'deleteSession'), []);
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 3);
    assert.strictEqual(pop.root.hidden, true);
  });

  test('点 Rename 出面板内输入框，提交时才发新标题', () => {
    const { docListeners, tree, posted, pop } = openedPicker();
    const row = tree.list.querySelectorAll('.outline-item')[1];
    dispatchClick(actionBtnOf(row.parentNode as StubNode, 'rename'), docListeners);
    assert.deepStrictEqual(posted.filter(m => m.type === 'renameSession'), [],
      '输入/提交之前不发消息');
    assert.strictEqual(pop.root.hidden, false, '面板内输入浮层出现');
    assert.strictEqual(pop.input.value, 'alpha two', '预填行上的当前标题');

    pop.input.value = 'alpha two renamed';
    pop.input.dispatch('keydown', {
      key: 'Enter', preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted.filter(m => m.type === 'renameSession'),
      [{ type: 'renameSession', sessionId: 'a2', title: 'alpha two renamed' }]);
    assert.strictEqual(pop.root.hidden, true, '提交后浮层收起');
  });

  test('Rename 输入框里按 Esc / 点外面：不发消息', () => {
    const { docListeners, tree, posted, pop } = openedPicker();
    const row = tree.list.querySelectorAll('.outline-item')[1];
    dispatchClick(actionBtnOf(row.parentNode as StubNode, 'rename'), docListeners);
    pop.input.value = 'should not apply';
    pop.input.dispatch('keydown', {
      key: 'Escape', preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted.filter(m => m.type === 'renameSession'), []);
    assert.strictEqual(pop.root.hidden, true);

    dispatchClick(actionBtnOf(row.parentNode as StubNode, 'rename'), docListeners);
    dispatchClick(new StubNode('div'), docListeners);   // click outside
    assert.deepStrictEqual(posted.filter(m => m.type === 'renameSession'), []);
    assert.strictEqual(pop.root.hidden, true, '点外面也收起');
  });

  test('applyAction：归档摘行、改名换标签，计数跟着重算，过滤不被重置', () => {
    const { NS, docListeners, tree } = openedPicker({}, { tabCwd: '/git/alpha' });
    // 先手动过滤到 alpha（2 条）——回执路径**不能**把这个选择冲掉（那正是"重发整份
    // history"会干的事：setHistory 会用 askedCwd 重派生 filterKey）。
    dispatchClick(tree.chip, docListeners);
    const alpha = filterRows(tree.menu).find(r => r.getAttribute('data-filter-key') === '/git/alpha');
    dispatchClick(alpha!, docListeners);
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 2, '过滤在 alpha');

    NS.sessionMenu.applyAction({ action: 'archive', sessionId: 'a1' });
    assert.strictEqual(sessionRows(tree).length, 1, '归档的行被摘掉');
    assert.ok(!tree.drawer.hidden, '列表就地更新，抽屉不关');

    NS.sessionMenu.applyAction({ action: 'delete', sessionId: 'a2' });
    assert.strictEqual(sessionRows(tree).length, 0,
      '删除的行也摘掉（与归档同一条对账路径）');
    assert.strictEqual(tree.list.querySelectorAll('.outline-item').length, 1,
      '清空后剩的是空态行 —— 所以断言只数真会话行');
  });

  test('applyAction：改名换标签，计数跟着重算，过滤不被重置', () => {
    const { NS, docListeners, tree } = openedPicker({}, { tabCwd: '/git/alpha' });
    dispatchClick(tree.chip, docListeners);
    const alpha = filterRows(tree.menu).find(r => r.getAttribute('data-filter-key') === '/git/alpha');
    dispatchClick(alpha!, docListeners);
    assert.strictEqual(sessionRows(tree).length, 2, '过滤在 alpha');

    NS.sessionMenu.applyAction({ action: 'rename', sessionId: 'a1', title: '新的名字' });
    const first = sessionRows(tree)[0];
    assert.ok(first.querySelector('.outline-text')!.textContent.includes('新的名字'),
      '改名的行换标签');
    assert.ok(tree.chip.querySelector('.picker-label')!.textContent.includes('alpha'),
      '手动选的目录过滤不被回执重置');
  });

  // [CUSTOM- 2026-11-16 用户要求：打开历史列表时就聚焦搜索框。
  test('opening the history list puts the caret in the search box', () => {
    let focused = 0;
    const original = StubNode.prototype.focus;
    StubNode.prototype.focus = function () { focused += 1; };
    try {
      openedPicker();
      assert.strictEqual(focused, 1, 'the search input is focused on open');
    } finally {
      StubNode.prototype.focus = original;
    }
  });

  // [CUSTOM- 2026-11-19] 目录候选按字母序；筛了别的目录时，右侧出现「还原」。
  test('the folder menu is alphabetical and Restore returns to the current folder', () => {
    const { docListeners, tree } = openedPicker({
      directories: [
        { key: '/git/zeta', cwd: '/git/zeta', name: 'zeta', count: 1, current: false },
        { key: '/git/alpha', cwd: '/git/alpha', name: 'alpha', count: 2, current: true },
        { key: '/git/beta', cwd: '/git/beta', name: 'beta', count: 1, current: false },
      ],
    }, { tabCwd: '/git/alpha' });
    dispatchClick(tree.chip, docListeners);
    assert.deepStrictEqual(
      filterRows(tree.menu).map(row => row.querySelector('.filter-item-label')!.textContent),
      ['All folders', 'alpha', 'beta', 'zeta'],
      'the folder rows are sorted; All folders stays first',
    );
    assert.strictEqual(tree.restore.hidden, true, 'already filtering the current folder');

    const beta = filterRows(tree.menu).find(row => row.getAttribute('data-filter-key') === '/git/beta');
    dispatchClick(beta!, docListeners);
    assert.strictEqual(tree.restore.hidden, false, 'another folder is selected');
    dispatchClick(tree.restore, docListeners);
    assert.strictEqual(tree.restore.hidden, true, 'the current folder is selected again');
    assert.ok(tree.chip.querySelector('.picker-label')!.textContent.includes('alpha'));
  });

  test('history width follows the panel setting (default 600, clamped)', () => {
    const { NS, tree } = openedPicker();
    assert.strictEqual(tree.drawer.style.width, '600px', 'the default width is applied');
    NS.sessionMenu.applyPrefs({ historyWidth: 720 });
    assert.strictEqual(tree.drawer.style.width, '720px');
    NS.sessionMenu.applyPrefs({ historyWidth: 10 });
    assert.strictEqual(tree.drawer.style.width, '320px', 'too small values are clamped');
  });
});

// [CUSTOM- 输入区四项优化里可落到桩 DOM 测的三条逻辑：上下文计量、
// 图片附件的发送守卫、图片 chip 的缩略图/回退图标。布局（按钮栏下移 / Send 图标居中 /
// Jump to latest 居中）属真浏览器的事，见文件头「桩 DOM 只测逻辑」的边界。
suite('chat client logic: composer input bar (stub DOM)', () => {
  function composerBar(): {
    NS: Record<string, any>; input: StubNode; sendBtn: StubNode; contextMeter: StubNode;
    contextTip: StubNode; docListeners: Record<string, Array<(event: any) => void>>;
    attachments: StubNode; steerHint: StubNode; slashPopup: StubNode; slashBtn: StubNode;
    sent: Array<Record<string, unknown>>;
  } {
    const input = new StubNode('textarea');
    const sendBtn = new StubNode('button');
    // [CUSTOM- 2026-11-12 起这颗圆环是 <button>（点开上下文 Tip）。
    const contextMeter = new StubNode('button');
    const contextTip = new StubNode('div');
    // body.ts 的 #contextTip 初始带 hidden；这里照抄，否则"未点击时是收起"的断言没有意义。
    contextTip.hidden = true;
    // 定位祖先是 .composer-inner；Tip 的位置按它和圆环的 rect 算（见 positionTip）。
    const tipHost = new StubNode('div');
    tipHost.appendChild(contextTip);
    const attachments = new StubNode('div');
    const slashPopup = new StubNode('div');
    const slashBtn = new StubNode('button');
    // [CUSTOM- 轮次中发不出去时那条说明（#steerHint），以及发出去的消息。
    const steerHint = new StubNode('div');
    const sent: Array<Record<string, unknown>> = [];
    const { NS, docListeners } = loadClient({
      promptInput: input,
      sendStopBtn: sendBtn,
      slashPopup,
      slashBtn,
      attachments,
      configPickers: new StubNode('div'),
      contextMeter,
      contextTip,
      steerHint,
    });
    NS.bridge.post = (msg: Record<string, unknown>) => { sent.push(msg); };
    NS.bridge.postForSession = (msg: Record<string, unknown>) => { sent.push(msg); };
    NS.composer.init();
    // boot 会调它；面板的关闭路径（Escape / 点外面）也在这里绑。
    NS.contextTip.init();
    return { NS, input, sendBtn, contextMeter, contextTip, docListeners, attachments, steerHint, slashPopup, slashBtn, sent };
  }

  const session = (id: string) => ({
    sessionId: id, agentName: 'Claude Code', title: null, cwd: '/tmp',
    createdAt: '', loading: false, running: false, unread: false,
  });

  // [CUSTOM- 轮次进行中的补充消息（steering）。
  //
  // 用户报：任务进行中输入框里打了字、按回车**没有任何反应**（182 把回车改成只调 send()，
  // 而 send() 守着"跑着不发"）。现在支持的 agent 会真的把消息注入正在跑的那一轮；不支持的
  // 保持不发，但必须在界面上说明白（"打了字按回车没反应"最像程序坏了）。
  function enter(input: StubNode): void {
    (input as unknown as { dispatch: (t: string, e: any) => void })
      .dispatch('keydown', { key: 'Enter', shiftKey: false, preventDefault: () => {} });
  }

  // [CUSTOM- Send 的灰置（2026-10-28 用户要求）：输入框为空、或只有空白与换行时不可点；
  // 有附件可以空文字发送；轮次进行中那颗按钮是 Stop，必须始终可点（逃生门）。
  test('Send is greyed out until there is something to send', () => {
    const { NS, input, sendBtn } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: null });

    assert.strictEqual(sendBtn.disabled, true, 'an empty box has nothing to send');

    input.value = '  \n\t  ';
    input.dispatch('input', {});
    assert.strictEqual(sendBtn.disabled, true, 'whitespace and newlines are still "empty"');

    input.value = 'hello';
    input.dispatch('input', {});
    assert.strictEqual(sendBtn.disabled, false, 'real text enables it');

    input.value = '';
    input.dispatch('input', {});
    assert.strictEqual(sendBtn.disabled, true, 'clearing the box greys it again');

    NS.composer.setAttachments([{ id: 'a', kind: 'file', name: 'x.ts', path: '/tmp/x.ts' }]);
    assert.strictEqual(sendBtn.disabled, false, 'an attachment is sendable without text');

    NS.composer.setAttachments([]);
    assert.strictEqual(sendBtn.disabled, true, 'removing the last attachment greys it again');

    NS.composer.setRunning(true);
    assert.strictEqual(sendBtn.disabled, false, 'while a turn runs the button is Stop, not Send');
  });

  test('Enter sends mid-turn when the agent takes mid-turn messages (187)', () => {
    const { NS, input, sent, steerHint } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: null, steering: true });
    NS.composer.setRunning(true);
    input.value = '补充一句';
    assert.strictEqual(steerHint.hidden, true, 'this agent takes mid-turn messages — nothing to warn about');

    enter(input);
    assert.deepStrictEqual(sent, [{ type: 'sendPrompt', sessionId: 's-1', text: '补充一句' }],
      'the host decides how to deliver it (steering vs a new turn) — the composer just sends');
    assert.strictEqual(input.value, '', 'and the box is cleared like any other send');
  });

  test('an agent without steering keeps Enter a no-op — and says why (187)', () => {
    const { NS, input, sent, steerHint } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: null, steering: false });
    NS.composer.setRunning(true);
    assert.strictEqual(steerHint.hidden, true, 'nothing typed yet — no hint');

    input.value = '补充一句';
    (input as unknown as { dispatch: (t: string, e: any) => void }).dispatch('input', {});
    assert.strictEqual(steerHint.hidden, false, 'there is something to send and nowhere to send it');

    enter(input);
    assert.deepStrictEqual(sent, [], 'nothing may be sent to an agent that cannot take it');
    assert.strictEqual(input.value, '补充一句', 'and the text stays put');
  });

  test('the capability does not leak into the next session (187)', () => {
    const { NS, input, sent } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: null, steering: true });
    // Switching sessions must not carry the previous agent's capability over.
    NS.composer.setFocus(session('s-2'), { availableCommands: [], configOptions: [], usage: null });
    NS.composer.setRunning(true);
    input.value = '补充一句';
    enter(input);
    assert.deepStrictEqual(sent, [], 'an unknown capability means unsupported, not "send and hope"');
  });

  test('local /side is discoverable without agent commands and overrides an agent namesake', () => {
    const { NS, input, slashPopup, slashBtn } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: null });
    assert.match(input.placeholder, /\/ for commands/);

    slashBtn.dispatch('click', { stopPropagation: () => {} });
    let items = slashPopup.querySelectorAll('.slash-item');
    assert.strictEqual(items.length, 1);
    assert.match(items[0].textContent, /\/side/);
    assert.match(items[0].textContent, /temporary Side Chat/);

    NS.composer.setMeta({
      availableCommands: [
        { name: 'side', description: 'agent command' },
        { name: 'compact', description: 'Compact' },
      ],
      configOptions: [], usage: null,
    });
    input.value = '/';
    input.dispatch('input', {});
    items = slashPopup.querySelectorAll('.slash-item');
    assert.strictEqual(items.filter(item => item.textContent.includes('/side')).length, 1);
    assert.match(items[0].textContent, /temporary Side Chat/);
    assert.ok(!items[0].textContent.includes('agent command'));
  });

  test('/side opens during a running turn with or without steering, never as a prompt', () => {
    const { NS, input, sent, steerHint } = composerBar();
    for (const steering of [false, true]) {
      sent.length = 0;
      NS.composer.setFocus(session(steering ? 's-steering' : 's-running'), {
        availableCommands: [], configOptions: [], usage: null, steering,
      });
      NS.composer.setRunning(true);
      input.value = '/side';
      input.dispatch('input', {});
      assert.strictEqual(steerHint.hidden, true, '/side is available even when ordinary prompts are not');
      input.dispatch('keydown', { key: 'Escape', preventDefault: () => {} });

      enter(input);
      assert.deepStrictEqual(sent, [{
        type: 'openSide', sessionId: steering ? 's-steering' : 's-running',
      }]);
      assert.strictEqual(input.value, '');
    }
  });

  test('Side Chat and drafts do not offer the local /side command', () => {
    const { NS, input, slashPopup } = composerBar();
    NS.composer.setFocus({
      ...session('side-1'),
      sideChat: { parentSessionId: 'main-1', parentTitle: 'Main', forkedAt: '2026-11-03T00:00:00.000Z' },
    }, { availableCommands: [], configOptions: [], usage: null });
    input.value = '/';
    input.dispatch('input', {});
    assert.strictEqual(slashPopup.hidden, true);

    NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp' });
    input.value = '/';
    input.dispatch('input', {});
    assert.strictEqual(slashPopup.hidden, true);
  });

  test('a Side selection is appended as a Markdown quote without replacing or sending the draft', () => {
    const { NS, input, sent } = composerBar();
    NS.composer.setFocus({
      ...session('side-1'),
      sideChat: { parentSessionId: 'main-1', parentTitle: 'Main', forkedAt: '2026-11-03T00:00:00.000Z' },
    }, { availableCommands: [], configOptions: [], usage: null });
    input.value = 'existing draft\n';

    NS.composer.appendQuote('first\r\nsecond\rthird');
    assert.strictEqual(input.value, 'existing draft\n\n> first\n> second\n> third\n\n');
    NS.composer.appendQuote('fourth');
    assert.strictEqual(input.value, 'existing draft\n\n> first\n> second\n> third\n\n> fourth\n\n');
    assert.deepStrictEqual(sent, [], 'prefilling a quote never sends a prompt');
  });

  test('blank Side selections leave the existing draft untouched', () => {
    const { NS, input, sent } = composerBar();
    NS.composer.setFocus(session('side-1'), null);
    input.value = 'keep me';
    NS.composer.appendQuote(' \r\n ');
    assert.strictEqual(input.value, 'keep me');
    assert.deepStrictEqual(sent, []);
  });

  // [CUSTOM- 新建会话（草稿页）不该显示上一个会话的上下文数字。
  test('a new session starts with the meter cleared, not with the last session\'s numbers (165)', () => {
    const { NS, contextMeter } = composerBar();
    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: 450000, size: 1000000 } });
    assert.strictEqual(contextMeter.hidden, false, 'the session has usage');

    // The user presses '+' — a draft has no session, so it has no usage either.
    NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp' });
    assert.strictEqual(contextMeter.hidden, true, 'a fresh session must not show the previous one\'s ring');

    // …and the same holds when switching to a session that never reported usage.
    NS.composer.setFocus(session('s-2'), null);
    assert.strictEqual(contextMeter.hidden, true, 'no usage ⇒ no meter (the old one is not carried over)');
  });

  test('the context meter is a ring with the percentage inside it', () => {
    const { NS, contextMeter } = composerBar();
    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: 450000, size: 1000000 } });
    assert.strictEqual(contextMeter.hidden, false, 'usage with a size must show the meter');
    // [CUSTOM- Ring + number in the middle, replacing the bar + label.
    assert.strictEqual(contextMeter.querySelector('.gauge-text')!.textContent, '45');
    const fill = contextMeter.querySelector('.gauge-fill')!;
    assert.ok(fill, 'the progress arc is rendered');
    // The arc is a plain circle whose dashoffset hides the part not yet reached.
    // 浮点结果取决于运算顺序（这里实现走 C - promptLen），按近似值断言。
    assert.ok(Math.abs(Number(fill.getAttribute('stroke-dashoffset'))
      - 2 * Math.PI * 9 * (1 - 0.45)) < 1e-9);
    assert.strictEqual(fill.getAttribute('stroke-dasharray'), String(2 * Math.PI * 9));
    assert.ok(contextMeter.querySelector('.gauge-spin'), 'the running arc is always in the DOM (CSS shows it)');
    assert.match(contextMeter.title, /45%/, 'the exact numbers live in the tooltip');

    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: 450000, size: 0 } });
    assert.strictEqual(contextMeter.hidden, true, 'no context size ⇒ hide the meter');
  });

  // [CUSTOM- 圆环双色（2026-11-12）：最近一次调用的 prompt 与 output 用两段弧表示。
  // 拆分来自 meta.usage.parts（适配器 `_meta["_claude/usage"]`）；没有就退回单色。
  test('the ring splits into prompt and output arcs when the adapter reports the parts', () => {
    const { NS, contextMeter } = composerBar();
    NS.composer.setMeta({
      availableCommands: [], configOptions: [],
      usage: {
        used: 100000, size: 200000,
        parts: { inputTokens: 60000, outputTokens: 20000, cachedReadTokens: 15000, cachedWriteTokens: 5000 },
      },
    });
    const circumference = 2 * Math.PI * 9;
    const total = circumference * 0.5;
    const promptLen = total * 0.8;
    const outputLen = total * 0.2;
    const fill = contextMeter.querySelector('.gauge-fill')!;
    const output = contextMeter.querySelector('.gauge-output')!;
    assert.ok(output, 'the output arc is drawn');
    assert.strictEqual(fill.getAttribute('stroke-dasharray'), String(circumference));
    assert.strictEqual(Number(fill.getAttribute('stroke-dashoffset')),
      circumference - promptLen, 'the prompt arc stops where output starts');
    assert.strictEqual(output.getAttribute('stroke-dasharray'),
      String(outputLen) + ' ' + String(circumference));
    assert.strictEqual(Number(output.getAttribute('stroke-dashoffset')), -promptLen);
    assert.match(contextMeter.title, /prompt 80k \/ output 20k/, `got: ${contextMeter.title}`);

    // 适配器不再给拆分（旧版 / 刚压缩完）：退回单色，输出段隐藏。
    NS.composer.setMeta({
      availableCommands: [], configOptions: [],
      usage: { used: 100000, size: 200000 },
    });
    assert.strictEqual(contextMeter.querySelector('.gauge-output'), null,
      'without parts there is no second arc');
  });

  test('the running arc lights up only while a turn is in flight', () => {
    const { NS, contextMeter } = composerBar();
    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: 450000, size: 1000000 } });
    assert.strictEqual(contextMeter.classList.contains('running'), false);
    // setRunning is the only signal for it, and that path has no meta of its own.
    NS.composer.setRunning(true);
    assert.strictEqual(contextMeter.classList.contains('running'), true);
    NS.composer.setRunning(false);
    assert.strictEqual(contextMeter.classList.contains('running'), false);
  });

  // [CUSTOM- 外圈那条 CSS 动画靠"节点不被重建"活着。
  //
  // 用户报"任务进行中时外圈的闪烁失效，只剩下面多了一段圆环"。根因：`setRunning` 会重画整个
  // 表盘，而它由 `sessionsChanged` 驱动、宿主**每个 agent_message_chunk 都 refreshSessions**
  // ⇒ 流式期间每秒重建几十次 ⇒ 动画每次都从 0 重新开始 ⇒ 永远停在起点角度。
  // 实测（真 Chromium，preview-records.mjs 的 `#gauge-rebuild` 档）：修前 `sameSvgNode:false`。
  // 桩 DOM 建不了动画，但能建**节点身份** —— 那正是会重启动画的那件事。
  test('a running flip must not rebuild the gauge (that restarts its animation) (190)', () => {
    const { NS, contextMeter } = composerBar();
    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: 450000, size: 1000000 } });
    const svg = contextMeter.querySelector('svg');
    assert.ok(svg, 'the meter drew a gauge');
    const spin = contextMeter.querySelector('.gauge-spin');
    assert.ok(spin, 'and the outer arc is part of it');

    // 流式期间每来一个 chunk 就会走一次这条路（值没变）。
    NS.composer.setRunning(true);
    NS.composer.setRunning(true);
    assert.strictEqual(contextMeter.querySelector('svg'), svg,
      'the gauge node must survive a running flip — rebuilding it restarts the spin from 0');
    assert.strictEqual(contextMeter.querySelector('.gauge-spin'), spin);
    assert.strictEqual(contextMeter.classList.contains('running'), true, 'but the class still flips');

    // [CUSTOM- 数值变化（含流式期间每个 usage_update 的 used 增长）也只更新属性。
    // 重建 <svg> 会重启动画，而 usage_update 在流式期间每个 delta 都会推一次。
    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: 900000, size: 1000000 } });
    assert.strictEqual(contextMeter.querySelector('svg'), svg,
      'new numbers are attribute updates — the gauge node must survive them too');
    assert.strictEqual(contextMeter.querySelector('.gauge-spin'), spin);
    assert.strictEqual(contextMeter.querySelector('.gauge-text')!.textContent, '90');
    assert.ok(Math.abs(Number(contextMeter.querySelector('.gauge-fill')!.getAttribute('stroke-dashoffset'))
      - 2 * Math.PI * 9 * (1 - 0.9)) < 1e-9, 'the arc still follows the new numbers');
  });

  // [CUSTOM- 金额保留两位小数。
  // agent 给的是一枚裸浮点（日志实测 `2.6394680000000004` —— 累计值反复相加的浮点噪声），
  // 直接拼进 tooltip 就是"4.676045 USD"那种一长串。
  test('the cost in the tooltip is rounded to two decimals (185)', () => {
    const { NS, contextMeter } = composerBar();

    NS.composer.setMeta({
      availableCommands: [], configOptions: [],
      usage: { used: 55642, size: 1000000, costAmount: 2.6394680000000004, costCurrency: 'USD' },
    });
    assert.match(contextMeter.title, /2\.64 USD/, `got: ${contextMeter.title}`);
    assert.ok(!contextMeter.title.includes('2.6394'), 'the float noise must not reach the tooltip');

    // 0.5 这类"看起来已经够短"的值也统一成两位（金额的惯例写法）。
    NS.composer.setMeta({
      availableCommands: [], configOptions: [],
      usage: { used: 1, size: 1000000, costAmount: 4.676045, costCurrency: 'USD' },
    });
    assert.match(contextMeter.title, /4\.68 USD/, `got: ${contextMeter.title}`);

    // 没有金额（或不是数字）就不显示这一段 —— 不能印出 "NaN USD"。
    NS.composer.setMeta({
      availableCommands: [], configOptions: [],
      usage: { used: 1, size: 1000000, costCurrency: 'USD' },
    });
    assert.ok(!contextMeter.title.includes('USD'), `got: ${contextMeter.title}`);
    assert.ok(!contextMeter.title.includes('NaN'), `got: ${contextMeter.title}`);
  });

  // [CUSTOM- 上下文 Tip（2026-11-12）：圆环从"只能悬停看一行 tooltip"变成"点开一张图表"。
  // 数据全部来自 meta.usage（宿主 ContextStats 产出），客户端只渲染、不推断。
  function tipUsage(): Record<string, unknown> {
    return {
      used: 450, size: 1000, turns: 2, model: 'claude-x', costAmount: 1.2,
      parts: { inputTokens: 300, outputTokens: 20, cachedReadTokens: 120, cachedWriteTokens: 10 },
      lastTurn: {
        inputTokens: 10, outputTokens: 5, cachedReadTokens: 100, cachedWriteTokens: 5,
        costAmount: 0.2,
      },
      history: [{ turn: 1, used: 300, size: 1000 }, { turn: 2, used: 450, size: 1000 }],
      compactions: [1],
      rateLimits: [{ type: 'five_hour', status: 'allowed', utilization: 0.5 }],
    };
  }

  test('hovering the ring opens the context tip with numbers, chart and actions', () => {
    const { NS, contextMeter, contextTip } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: tipUsage() });
    assert.strictEqual(contextTip.hidden, true, 'closed until hovered');
    contextMeter.dispatch('mouseenter', {});
    assert.strictEqual(contextTip.hidden, false);
    assert.strictEqual(contextMeter.getAttribute('aria-expanded'), 'true');
    assert.strictEqual(contextTip.querySelector('.context-tip-ring-text')!.textContent, '45');
    assert.match(contextTip.textContent, /450 \/ 1k tokens/);
    // [CUSTOM- 双色圆环的文字版 + 两个口径的标注：
    // "last call" = 最近一次调用的拆分；"all calls" = 下面 This turn 的本轮累加。
    assert.ok(contextTip.querySelector('.gauge-output'), 'the output arc is drawn in the big ring too');
    assert.match(contextTip.textContent, /last call: prompt 430 · output 20/);
    assert.match(contextTip.textContent, /all calls/);
    assert.ok(contextTip.querySelector('.context-tip-line-path'), 'the growth curve is drawn');
    assert.ok(contextTip.querySelector('.context-tip-compact-line'), 'the compaction mark is drawn');
    assert.match(contextTip.textContent, /Cache read 100/);
    assert.match(contextTip.textContent, /1 compaction/);
    assert.match(contextTip.textContent, /\$1\.20/, 'session cost');
    assert.match(contextTip.textContent, /\+\$0\.20/, 'last-turn cost is the cumulative delta');
    assert.match(contextTip.textContent, /5-hour/);
    assert.match(contextTip.textContent, /50%/);
  });

  // [CUSTOM- 2026-12-03 用户要求：点击重新加回来（钉住 / 再点关闭），并给圆环补点击反馈。
  test('hover previews, a click pins the tip, a second click closes, and clicks flash the ring', () => {
    const { NS, contextMeter, contextTip } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: tipUsage() });

    contextMeter.dispatch('mouseenter', {});
    assert.strictEqual(contextTip.hidden, false, 'hover opens a preview');

    contextMeter.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(contextTip.hidden, false, 'the click pins the preview instead of closing it');
    assert.strictEqual(contextMeter.getAttribute('data-tap'), '', 'the click leaves a visible pulse marker');
    contextMeter.dispatch('mouseleave', {});
    assert.strictEqual(contextTip.hidden, false, 'a pinned tip ignores mouseleave');

    contextMeter.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(contextTip.hidden, true, 'a second click closes');

    contextMeter.dispatch('mouseenter', {});
    assert.strictEqual(contextTip.hidden, false, 'hover still previews after closing');
  });

  // [CUSTOM- 2026-11-12 用户报：Tip 应该贴着圆环按钮上方，而不是对齐整个输入卡。
  // 位置是相对定位祖先（.composer-inner）算出来的两个像素值：右缘对齐圆环右缘，
  // 底边在圆环顶上方 6px。
  test('the tip is anchored above the ring, not to the whole composer', () => {
    const { NS, contextMeter, contextTip } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: tipUsage() });
    const host = contextTip.parentNode!;
    host.rectLeft = 0;
    host.rectWidth = 800;
    host.rectBottom = 600;
    contextMeter.rectLeft = 736;
    contextMeter.rectWidth = 24;
    contextMeter.rectTop = 560;
    contextMeter.rectHeight = 24;

    contextMeter.dispatch('mouseenter', {});
    assert.strictEqual(contextTip.style.right, '40px', 'the right edge lines up with the ring');
    assert.strictEqual(contextTip.style.bottom, '46px', 'the bottom sits 6px above the ring');
  });

  test('the context tip closes on Escape, an outside click and a session switch', () => {
    const { NS, contextMeter, contextTip, docListeners } = composerBar();
    NS.composer.setFocus(session('s-1'), { availableCommands: [], configOptions: [], usage: tipUsage() });
    const openTip = () => {
      contextMeter.dispatch('mouseenter', {});
      assert.strictEqual(contextTip.hidden, false);
    };

    openTip();
    for (const fn of docListeners.keydown ?? []) {
      fn({
        key: 'Escape', target: new StubNode('div'),
        preventDefault: () => {}, stopPropagation: () => {},
      });
    }
    assert.strictEqual(contextTip.hidden, true, 'Escape closes it');
    assert.strictEqual(contextMeter.getAttribute('aria-expanded'), 'false');

    openTip();
    for (const fn of docListeners.click ?? []) { fn({ target: new StubNode('div') }); }
    assert.strictEqual(contextTip.hidden, true, 'a click outside closes it');

    openTip();
    NS.composer.setFocus(session('s-2'), { availableCommands: [], configOptions: [], usage: null });
    assert.strictEqual(contextTip.hidden, true, 'a session without usage clears the tip');
    assert.strictEqual(contextTip.textContent, '', 'and drops the previous session\'s numbers');
  });

  test('compact waits for the running turn; both actions post the right messages', () => {
    const { NS, contextMeter, contextTip, sent } = composerBar();
    NS.composer.setFocus(session('s-1'), {
      availableCommands: [{ name: 'compact', description: 'Compact', inputHint: null }],
      configOptions: [],
      usage: tipUsage(),
    });
    NS.composer.setRunning(true);
    contextMeter.dispatch('mouseenter', {});
    assert.strictEqual(contextTip.querySelector('.context-tip-compact')!.disabled, true,
      'the host rejects a second prompt while a turn runs');

    NS.composer.setRunning(false);
    const compact = contextTip.querySelector('.context-tip-compact')!;
    assert.strictEqual(compact.disabled, false);
    contextTip.dispatch('click', { target: compact });
    assert.deepStrictEqual(sent.filter(m => m.type === 'sendPrompt'),
      [{ type: 'sendPrompt', sessionId: 's-1', text: '/compact' }]);
    assert.strictEqual(contextTip.hidden, true, 'the panel closes after asking');

    contextMeter.dispatch('mouseenter', {});
    const dashboard = contextTip.querySelector('.context-tip-dashboard')!;
    contextTip.dispatch('click', { target: dashboard });
    assert.ok(sent.some(m => m.type === 'openDashboard'), 'the dashboard link is a host message');
  });

  test('compact is hidden when the session does not advertise it', () => {
    const { NS, contextMeter, contextTip } = composerBar();
    NS.composer.setFocus(session('s-1'), {
      availableCommands: [], configOptions: [], usage: tipUsage(),
    });
    contextMeter.dispatch('mouseenter', {});
    assert.ok(!contextTip.querySelector('.context-tip-compact'),
      'a Codex-style session without /compact must not send it as plain text');
  });

  test('empty text sends only when an attachment is present', () => {
    const { NS, input, sendBtn } = composerBar();
    const posted: Array<Record<string, any>> = [];
    NS.bridge.post = (m: Record<string, any>) => { posted.push(m); };
    NS.composer.setFocus(session('s1'), null);
    input.value = '';

    sendBtn.dispatch('click', {});
    assert.strictEqual(posted.filter(m => m.type === 'sendPrompt').length, 0,
      'empty text with no attachment must not send');

    NS.composer.setAttachments([{ path: 'img-1', name: 'shot.png', kind: 'image', mimeType: 'image/png' }]);
    sendBtn.dispatch('click', {});
    assert.strictEqual(posted.filter(m => m.type === 'sendPrompt').length, 1,
      'an attachment lets an empty message send');
  });

  test('an image attachment shows a thumbnail once remembered, a fallback icon before', () => {
    const { NS, attachments } = composerBar();
    NS.composer.setFocus(session('s1'), null);
    NS.composer.setAttachments([{ path: 'img-1', name: 'shot.png', kind: 'image', mimeType: 'image/png' }]);

    assert.ok(attachments.querySelector('.attachment-thumb-icon'), 'no local thumb yet ⇒ fallback icon');
    assert.strictEqual(attachments.querySelector('.attachment-thumb'), null, 'no <img> before the bytes are known');

    NS.composer.rememberImage('img-1', 'data:image/png;base64,AAAA');
    const thumb = attachments.querySelector('.attachment-thumb');
    assert.ok(thumb, 'a remembered image renders a thumbnail <img>');
    assert.strictEqual(thumb!.getAttribute('src'), 'data:image/png;base64,AAAA');
    assert.strictEqual(attachments.querySelector('.attachment-thumb-icon'), null, 'the fallback is replaced');
  });
});

// [CUSTOM- 草稿页（点「+」的新会话页）的输入卡要"显示完整"：模式/模型/斜杠命令在
// ACP 里都是**会话级**的，而草稿按定义还没有会话 —— 宿主用"该 agent 上一次会话的快照"应答。
// 本套件钉住客户端这一侧：快照怎么渲染、选中的值记在哪（**绝不**发 setConfigOption），
// 以及它怎么随"创建会话并发送"那条消息一起走。
suite('chat client logic: draft composer options (stub DOM)', () => {
  const CONFIG_OPTIONS = [
    {
      id: 'mode', name: 'Mode', description: 'Session permission mode', category: 'mode',
      type: 'select', currentValue: 'default',
      options: [
        { value: 'default', name: 'Manual' },
        { value: 'plan', name: 'Plan' },
        // The grouped shape: `renderMenu` (and the host's validation) must handle both.
        { name: 'Advanced', options: [{ value: 'bypass', name: 'Bypass' }] },
      ],
    },
  ];
  // A fresh copy per call: the composer writes the picked value into the option objects it is
  // given (that is what makes the button say what it will do), so a shared literal would leak
  // one test's pick into the next.
  const snapshot = () => ({
    configOptions: JSON.parse(JSON.stringify(CONFIG_OPTIONS)),
    availableCommands: [{ name: 'compact', description: 'Compact the conversation', inputHint: null }],
  });

  function draftComposer(): {
    NS: Record<string, any>; input: StubNode; sendBtn: StubNode; pickers: StubNode;
    slashPopup: StubNode; slashBtn: StubNode; attachments: StubNode; posted: Array<Record<string, unknown>>;
    docListeners: Record<string, Array<(event: any) => void>>;
  } {
    const input = new StubNode('textarea');
    const sendBtn = new StubNode('button');
    const pickers = new StubNode('div');
    const slashPopup = new StubNode('div');
    const slashBtn = new StubNode('button');
    // [CUSTOM- 附件条也要拿到（草稿页粘图那条测试要断言 chip 真的出现了）。
    const attachments = new StubNode('div');
    const { NS, docListeners } = loadClient({
      promptInput: input,
      sendStopBtn: sendBtn,
      slashPopup: slashPopup,
      slashBtn: slashBtn,
      attachments,
      configPickers: pickers,
      contextMeter: new StubNode('div'),
    });
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    NS.composer.init();
    return { NS, input, sendBtn, pickers, slashPopup, slashBtn, attachments, posted, docListeners };
  }

  const draft = (id: string) => ({ draftId: id, cwd: '/tmp/x' });

  /** Open the config menu and click the row with this label. */
  function pick(
    pickers: StubNode,
    label: string,
    docListeners: Record<string, Array<(event: any) => void>>,
  ): void {
    dispatchClick(pickers.querySelector('.picker-btn')!, docListeners);
    const item = pickers.querySelectorAll('.picker-item').find(i =>
      (i.querySelector('.picker-item-label') ?? i).textContent === label);
    assert.ok(item, `the menu must offer "${label}"`);
    dispatchClick(item!, docListeners);
  }

  test('mode picker is appended last so it sits right-aligned next to the context meter', () => {
    const { NS, pickers } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({
      draftId: 'd1',
      configOptions: [
        {
          id: 'model', name: 'Model', description: 'Model', category: 'model', type: 'select',
          currentValue: 'm1', options: [{ value: 'm1', name: 'Model One' }],
        },
        {
          id: 'mode', name: 'Mode', description: 'Session permission mode', category: 'mode', type: 'select',
          currentValue: 'default', options: [{ value: 'default', name: 'Manual' }],
        },
        {
          id: 'effort', name: 'Effort', description: 'Reasoning effort', category: 'thought_level', type: 'select',
          currentValue: 'low', options: [{ value: 'low', name: 'Low' }],
        },
      ],
      availableCommands: [],
    });

    const order = pickers.querySelectorAll('.picker')
      .map(p => p.getAttribute('data-category'));
    assert.deepStrictEqual(order, ['model', 'thought_level', 'mode'],
      '非 mode 保持原相对顺序；mode 最后（CSS 用 margin-left:auto 把它推到最右）');
  });

  // [CUSTOM- 2026-11-10] 用户要求：底栏的 "N Agents" 徽标从最右侧移到模型选择器右边，
  // 仍留在靠左那一簇。徽标是 #configPickers 的非 .picker 子节点，重建选择器时必须保留它
  // 并插回 model picker 之后（否则它会被 clear 掉，或落到 mode/发送按钮旁边）。
  test('the Agent map badge is kept and placed right after the model picker', () => {
    const { NS, pickers } = draftComposer();
    const badge = new StubNode('button');
    badge.className = 'agent-map-btn';
    pickers.appendChild(badge);
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({
      draftId: 'd1',
      configOptions: [
        {
          id: 'model', name: 'Model', description: 'Model', category: 'model', type: 'select',
          currentValue: 'm1', options: [{ value: 'm1', name: 'Model One' }],
        },
        {
          id: 'mode', name: 'Mode', description: 'Session permission mode', category: 'mode', type: 'select',
          currentValue: 'default', options: [{ value: 'default', name: 'Manual' }],
        },
        {
          id: 'effort', name: 'Effort', description: 'Reasoning effort', category: 'thought_level', type: 'select',
          currentValue: 'low', options: [{ value: 'low', name: 'Low' }],
        },
      ],
      availableCommands: [],
    });

    assert.strictEqual(pickers.childNodes[0].getAttribute('data-category'), 'model');
    assert.strictEqual(pickers.childNodes[1], badge, '徽标紧贴模型选择器右侧');
    assert.strictEqual(pickers.childNodes[2].getAttribute('data-category'), 'thought_level');
    assert.strictEqual(pickers.childNodes[3].getAttribute('data-category'), 'mode');
  });

  test('entering a draft asks the host what the composer should show', () => {
    const { NS, posted } = draftComposer();
    posted.length = 0;
    NS.composer.setDraft(draft('d1'));
    assert.deepStrictEqual(posted, [{ type: 'listDraftOptions', draftId: 'd1' }]);
  });

  // [CUSTOM- 2026-11-21] 草稿先打开、该 agent 的第一条会话之后才建出来时，
  // 宿主广播 draftOptionsChanged —— 打开的草稿要重新问一次，否则一直停在空输入卡。
  test('a snapshot update re-asks for the open draft (only for its own agent)', () => {
    const { NS, posted } = draftComposer();
    NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp/x', agentName: 'Codex CLI' });
    posted.length = 0;

    NS.composer.noteDraftOptionsChanged('Claude Code');
    assert.deepStrictEqual(posted, [], 'another agent\'s snapshot is none of this draft\'s business');

    NS.composer.noteDraftOptionsChanged('Codex CLI');
    assert.deepStrictEqual(posted, [
      { type: 'listDraftOptions', draftId: 'd1', agentName: 'Codex CLI' },
    ]);

    NS.composer.setFocus({ sessionId: 's1', agentName: 'Codex CLI' });
    posted.length = 0;
    NS.composer.noteDraftOptionsChanged('Codex CLI');
    assert.deepStrictEqual(posted, [], 'no draft on screen — nothing to refresh');
  });

  test('an answer for a different draft is ignored (the reply is asynchronous)', () => {
    const { NS, pickers } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd2', ...snapshot() });
    assert.strictEqual(pickers.querySelectorAll('.picker').length, 0);
    assert.strictEqual(pickers.querySelectorAll('.picker-label').length, 0);

    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });
    assert.strictEqual(pickers.querySelectorAll('.picker').length, 1);
    assert.strictEqual(pickers.querySelector('.picker-label')!.textContent, 'Manual');
  });

  test('the slash list comes with the snapshot, and the placeholder says so', () => {
    const { NS, input, slashPopup } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });
    assert.match(input.placeholder, /\/ for commands/);

    input.value = '/';
    input.dispatch('input', { target: input });
    const items = slashPopup.querySelectorAll('.slash-item');
    assert.strictEqual(items.length, 1, 'the draft page completes commands too');
    assert.match(items[0].textContent, /compact/);
  });

  test('the "/" button opens the command list without typing "/" into the box', () => {
    const { NS, input, slashPopup, slashBtn, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    dispatchClick(slashBtn, docListeners);

    assert.strictEqual(input.value, '', 'the button does NOT type "/" into the box');
    const items = slashPopup.querySelectorAll('.slash-item');
    assert.strictEqual(items.length, 1, 'the command list opens');
    assert.match(items[0].textContent, /compact/);
  });

  // [CUSTOM- 2026-12-02 用户报：点 "/" 弹出的列表项点了没反应；再点 "/" 也关不掉。
  // 前者是 mouseenter 重建 DOM 把待点击的行摘掉了（click 不派发给它），现在悬停只改
  // active 类；后者是按钮只开不关，现在同一个开关。
  test('the "/" button toggles the list and a row click inserts the command', () => {
    const { NS, input, slashPopup, slashBtn, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    dispatchClick(slashBtn, docListeners);
    assert.strictEqual(slashPopup.hidden, false, 'first click opens');
    const item = slashPopup.querySelector('.slash-item')!;
    item.dispatch('mouseenter', {});
    assert.strictEqual(slashPopup.querySelector('.slash-item'), item,
      'hovering must keep the row node alive (otherwise the click target vanishes)');
    assert.match(item.className, /active/);

    dispatchClick(slashBtn, docListeners);
    assert.strictEqual(slashPopup.hidden, true, 'a second click on "/" closes');

    dispatchClick(slashBtn, docListeners);
    const reopened = slashPopup.querySelector('.slash-item')!;
    reopened.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(input.value, '/compact ', 'the picked command lands in the box');
    assert.strictEqual(slashPopup.hidden, true);
  });

  // [CUSTOM- 2026-12-06 用户要求：命令多时能在弹层里搜索；选中命令要插在光标处，
  // 不能清空已有正文（此前 '/' 按钮走的是 input.value = '/name '）。
  test('the "/" button search filters the list and selects the first name match', () => {
    const { NS, slashPopup, slashBtn, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({
      draftId: 'd1',
      configOptions: [],
      availableCommands: [
        { name: 'deep-research', description: 'Adversarially verify claims', inputHint: null },
        { name: 'verify', description: 'Verify a code change', inputHint: null },
        { name: 'clear', description: 'Clear the conversation', inputHint: null },
      ],
    });

    dispatchClick(slashBtn, docListeners);
    const search = slashPopup.querySelector('.slash-search')!;
    assert.ok(search, 'the command list has a search box');
    assert.strictEqual(search.hidden, false, 'the search box is visible when opened by the button');
    assert.strictEqual(slashPopup.querySelectorAll('.slash-item').length, 3);

    search.value = 'verify';
    search.dispatch('input', { target: search });
    const items = slashPopup.querySelectorAll('.slash-item');
    assert.strictEqual(items.length, 2, 'the search filters the list');
    assert.match(items[0].textContent, /\/verify/, 'a name match ranks before a description-only match');
    assert.match(items[0].className, /active/, 'the first match is selected automatically');
  });

  test('the "/" button inserts the command at the caret and keeps the text around it', () => {
    const { NS, input, slashPopup, slashBtn, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = 'hello';
    input.setSelectionRange(5, 5);
    dispatchClick(slashBtn, docListeners);

    const item = slashPopup.querySelector('.slash-item')!;
    item.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(input.value, 'hello /compact ', 'existing text is preserved');
    assert.strictEqual(input.selectionStart, 'hello /compact '.length, 'the caret lands after the command');
  });

  test('the "/" button replaces a selected range and keeps the rest', () => {
    const { NS, input, slashPopup, slashBtn, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = 'hello world';
    input.setSelectionRange(6, 11);
    dispatchClick(slashBtn, docListeners);

    const item = slashPopup.querySelector('.slash-item')!;
    item.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(input.value, 'hello /compact ', 'the selection is replaced, the prefix stays');
  });


  // 以前它拿整段 value 判"有没有空格"：多行草稿里下面随便哪一行有空格，第一行行首的 '/'
  // 就永远弹不出面板；而面板真弹出来时，acceptSlash 又会整段覆盖、把下面几行一起丢掉。
  test('a slash on the first line of a multi-line draft opens the panel and keeps the rest', () => {
    const { NS, input, slashPopup } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = '/\nsecond line with spaces';
    input.selectionStart = 1;
    input.dispatch('input', { target: input });
    assert.strictEqual(slashPopup.hidden, false, 'the second line must not hide the panel');
    const item = slashPopup.querySelector('.slash-item')!;
    assert.match(item.textContent, /compact/);

    item.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(input.value, '/compact \nsecond line with spaces',
      'only the first line is replaced');
  });

  test('the slash panel stays shut when the caret is on a later line', () => {
    const { NS, input, slashPopup } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = '/compact\nsecond';
    input.selectionStart = 10;
    input.dispatch('input', { target: input });
    assert.strictEqual(slashPopup.hidden, true);
  });

  test('typing / at the very start shows every command even if text follows it', () => {
    const { NS, input, slashPopup } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = '/old line with spaces';
    input.selectionStart = 1;
    input.dispatch('input', { target: input });
    assert.strictEqual(slashPopup.hidden, false, 'the caret right after / means "show the list"');
    assert.match(slashPopup.textContent, /compact/);
  });

  // [CUSTOM- 2026-11-16 用户报：第一行行首输入命令时，光标**右侧**的旧文字会搅乱列表。
  // 规则：命令 token 到第一个空白为止；空白之后的文字是参数/正文，不参与过滤。
  test('the command filter stops at the first space, even when text follows the caret', () => {
    const { NS, input, slashPopup } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = '/c old words with spaces';
    input.selectionStart = 2;
    input.dispatch('input', { target: input });
    assert.strictEqual(slashPopup.hidden, false, 'trailing argument text must not hide the list');
    assert.match(slashPopup.textContent, /compact/, 'the query is /c, not /c old words...');

    // 光标进入参数区（越过第一个空白）才收起。
    input.value = '/compact some argument';
    input.selectionStart = 12;
    input.dispatch('input', { target: input });
    assert.strictEqual(slashPopup.hidden, true, 'the caret is in the argument part now');
  });

  test('accepting a command replaces its token and keeps the rest of the line', () => {
    const { NS, input, slashPopup } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = '/c old words';
    input.selectionStart = 2;
    input.dispatch('input', { target: input });
    slashPopup.querySelector('.slash-item')!.dispatch('click', { preventDefault: () => {} });
    assert.strictEqual(input.value, '/compact old words',
      'the command token is replaced; the argument text after it survives');
    assert.strictEqual(input.selectionStart, '/compact '.length, 'the caret lands after the command');
  });

  // [CUSTOM- 2026-10-28 用户要求：命令面板打开后，点空白区域要收起（此前只有输入框里按 Esc 能关）。
  test('clicking outside dismisses the command list', () => {
    const { NS, input, slashPopup, slashBtn, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    dispatchClick(slashBtn, docListeners);
    assert.strictEqual(slashPopup.hidden, false);

    dispatchClick(input, docListeners);
    assert.strictEqual(slashPopup.hidden, false, 'clicking the box keeps the list (the query is still being edited)');

    dispatchClick(new StubNode('div'), docListeners);
    assert.strictEqual(slashPopup.hidden, true, 'a click on blank space closes it');

    dispatchClick(slashBtn, docListeners);
    dispatchClick(slashPopup.querySelector('.slash-item')!, docListeners);
    assert.strictEqual(slashPopup.hidden, true, 'picking a command still closes it');
    assert.strictEqual(input.value, '/compact ', 'and lands the command in the box');
  });

  test('picking a value records it instead of messaging the agent', () => {
    const { NS, pickers, posted, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });
    posted.length = 0;

    pick(pickers, 'Plan', docListeners);

    // A draft has no sessionId, so a `setConfigOption` here would be dropped by the host's
    // verifySession guard (§5.4 rule 1) — the user would have chosen something and nothing at
    // all would have happened.
    assert.deepStrictEqual(posted, [], 'nothing may be sent while the session does not exist');
    assert.strictEqual(pickers.querySelector('.picker-label')!.textContent, 'Plan',
      'the button must say what the session will get');
  });

  // [CUSTOM- 2026-12-08] 草稿的初始 agent 可能是派生连接（New Session in This Folder）；
  // 选「Agent default」里的模型时必须回到基础 agent，而不是继续建在派生连接上。
  test('picking an Agent default model on a provider draft switches back to the base agent', () => {
    const h = draftComposer();
    h.NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp/x', agentName: 'Claude Code@GS' });
    h.NS.composer.setDraftOptions({
      draftId: 'd1',
      agentName: 'Claude Code@GS',
      baseAgentName: 'Claude Code',
      providerId: 'GS',
      providerName: 'GS',
      configOptions: [{
        id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'sonnet',
        options: [{ value: 'sonnet', name: '[sonnet] deepseek-v4.1-flash' }],
      }],
      availableCommands: [],
      customModels: [],
      customModelsSupported: true,
      defaultCustomModels: [{ modelId: 'sonnet', name: '[sonnet] deepseek-v4.1-flash' }],
      modelProviders: [{ id: 'GS', name: 'GS', apiType: 'anthropic', models: [], compatible: true }],
    });

    const btn = h.pickers.querySelector('.picker-btn')!;
    assert.strictEqual(btn.textContent, '(GS) [sonnet] deepseek-v4.1-flash',
      'a derived draft shows its provider prefix');
    // [CUSTOM- 2026-12-08] 按钮上的名称会被 max-width 截断，Tip 必须给出完整名称。
    assert.ok(String(btn.title).includes('[sonnet] deepseek-v4.1-flash'),
      'the tooltip carries the full model name');
    dispatchClick(btn, h.docListeners);
    const item = h.pickers.querySelectorAll('.picker-item')
      .find(node => node.textContent.includes('[sonnet] deepseek-v4.1-flash'))!;
    dispatchClick(item, h.docListeners);
    assert.strictEqual(h.pickers.querySelector('.picker-btn')!.textContent,
      '[sonnet] deepseek-v4.1-flash', 'an Agent default pick drops the provider prefix');

    h.posted.length = 0;
    h.input.value = 'continue';
    dispatchClick(h.sendBtn, h.docListeners);
    const sent = h.posted.find(m => m.type === 'createDraftAndSend') as Record<string, any>;
    assert.ok(sent);
    assert.strictEqual(sent.agentName, 'Claude Code', 'the session is created on the base agent');
    assert.strictEqual(sent.providerId, undefined, 'no provider is carried');
  });

  test('sub-agent model picker mirrors the current connection models and rides the draft send', () => {
    const { NS, input, sendBtn, pickers, posted, docListeners } = draftComposer();
    NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp/x', agentName: 'Claude Code' });
    NS.composer.setDraftOptions({
      draftId: 'd1',
      agentName: 'Claude Code',
      configOptions: [{
        id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'm1',
        options: [{ value: 'm1', name: 'Model One' }],
      }],
      availableCommands: [],
      customModels: [
        { modelId: 'm1', name: 'Model One' },
        { modelId: 'm2', name: 'Model Two' },
      ],
      customModelsSupported: true,
      defaultCustomModels: [
        { modelId: 'm1', name: 'Model One' },
        { modelId: 'm2', name: 'Model Two' },
      ],
      subagentModelsSupported: true,
    });
    posted.length = 0;

    const subagent = pickers.querySelectorAll('.picker')
      .find(node => node.getAttribute('data-category') === 'subagent')!;
    assert.ok(subagent, 'the sub-agent picker is rendered next to the main model picker');
    const btn = subagent.querySelector('.picker-btn')!;
    assert.strictEqual(btn.title, 'Sub Agent: Same as main agent');
    assert.strictEqual(btn.textContent, 'Main', '默认态压缩显示 Main，完整说明在 title');
    dispatchClick(btn, docListeners);
    const labels = subagent.querySelectorAll('.picker-item')
      .map(item => (item.querySelector('.picker-item-label') ?? item).textContent);
    assert.deepStrictEqual(labels, ['Same as main', 'Model One', 'Model Two']);

    const picked = subagent.querySelectorAll('.picker-item')
      .find(item => item.textContent.includes('Model Two'))!;
    dispatchClick(picked, docListeners);
    assert.strictEqual(posted.length, 0, 'draft picks stay local until the session is created');
    const updated = pickers.querySelectorAll('.picker')
      .find(node => node.getAttribute('data-category') === 'subagent')!;
    assert.strictEqual(updated.querySelector('.picker-btn')!.textContent, 'Model Two');
    assert.strictEqual(updated.querySelector('.picker-btn')!.title, 'Sub Agent: Model Two');

    input.value = 'go';
    dispatchClick(sendBtn, docListeners);
    const sent = posted.find(message => message.type === 'createDraftAndSend') as Record<string, any>;
    assert.ok(sent);
    assert.strictEqual(sent.subagentModel, 'm2');
  });

  test('the picks ride along with the message that creates the session', () => {
    const { NS, input, sendBtn, pickers, posted, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });
    pick(pickers, 'Bypass', docListeners);   // the grouped value, to cover that shape too
    posted.length = 0;

    input.value = 'build me a thing';
    dispatchClick(sendBtn, docListeners);

    assert.deepStrictEqual(posted, [{
      type: 'createDraftAndSend', draftId: 'd1', cwd: '/tmp/x', text: 'build me a thing',
      configSelections: [{ configId: 'mode', value: 'bypass' }],
      // [CUSTOM- 附件也随这条消息走（草稿上没有会话，宿主收不了会话作用域的
      // attachPath/attachImage）。这里没有附件 ⇒ 两个空数组，字段本身必须在。
      images: [], paths: [],
      // [CUSTOM- 与 paths 平行：目录引用标记（这里没有）。
      pathMeta: [],
      // [CUSTOM- 额外根目录（additionalDirectories）默认空。
      additionalDirectories: [],
    }]);
  });

  // [CUSTOM- 新建会话页粘图：以前 boot.attachImage 见"没有会话"就直接报错，
  // 图片根本发不出去（用户报的"New Session 的输入框没法粘贴图片"）。
  test('a pasted image on the draft page rides along with the first message (193)', () => {
    const { NS, input, sendBtn, posted, docListeners, attachments } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    posted.length = 0;

    // 宿主侧那条会话作用域的通道不该被用到（草稿没有会话）。
    const draftOk = NS.composer.addDraftImage({
      id: 'img-1', name: 'pasted.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAA',
    });
    assert.strictEqual(draftOk, true, 'the composer takes it for the draft');
    assert.strictEqual(posted.length, 0,
      'nothing goes to the host yet — there is no session to attach to');
    assert.strictEqual(attachments.hidden, false, 'and the chip is shown on the draft page');

    input.value = '';
    dispatchClick(sendBtn, docListeners);   // 空文字 + 有附件 ⇒ 允许发送
    const sent = posted.find(m => String(m.type) === 'createDraftAndSend');
    assert.ok(sent, `expected a createDraftAndSend, got ${JSON.stringify(posted)}`);
    assert.deepStrictEqual((sent as Record<string, any>).images, [{
      id: 'img-1', name: 'pasted.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,AAA',
    }]);
    assert.strictEqual((sent as Record<string, any>).text, '');
  });

  test('a retry after a failed create carries the CURRENT pick, not the first one', () => {
    const { NS, input, sendBtn, pickers, posted, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    input.value = 'first try';
    dispatchClick(sendBtn, docListeners);              // sent with no picks
    const first = posted.find(m => m.type === 'createDraftAndSend')!;
    assert.deepStrictEqual(first.configSelections, []);

    NS.composer.failDraft();                            // the create failed; the draft survives
    pick(pickers, 'Plan', docListeners);
    dispatchClick(sendBtn, docListeners);
    const second = posted.filter(m => m.type === 'createDraftAndSend')[1];
    assert.deepStrictEqual(second.configSelections, [{ configId: 'mode', value: 'plan' }],
      'the retry must carry the selection as it is now');
  });

  // [CUSTOM- 用户报「发送第一个消息时先顿一下，输入框才刷新」：建会话的等待是
  // agent 侧 session/new（sdk-initialize），界面不该陪着一起等。回车即清空输入框，
  // 失败再由 failDraft 把文字原样还回来（058 的保命语义不变）。
  test('sending from a draft clears the box immediately and a failed create restores it', () => {
    const { NS, input, sendBtn, posted, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));

    input.value = 'build me a thing';
    dispatchClick(sendBtn, docListeners);
    assert.ok(posted.some(m => m.type === 'createDraftAndSend'), 'the message is handed to the host');
    assert.strictEqual(input.value, '', 'the box answers on Enter, not when session/new returns');

    NS.composer.failDraft('d1');
    assert.strictEqual(input.value, 'build me a thing',
      'a failed create must hand the text back (nothing is lost)');
  });

  test('a failure for another draft does not overwrite what the user is typing now', () => {
    const { NS, input, sendBtn, posted, docListeners } = draftComposer();
    NS.composer.setDraft(draft('d1'));

    input.value = 'first message';
    dispatchClick(sendBtn, docListeners);
    assert.strictEqual(input.value, '');

    // The user moved on: a new draft is on screen with fresh text when the old one fails.
    NS.composer.setDraft(draft('d2'));
    input.value = 'still typing here';
    NS.composer.failDraft('d1');
    assert.strictEqual(input.value, 'still typing here', 'no cross-draft text injection');
    assert.ok(posted.some(m => m.type === 'createDraftAndSend'));
  });

  test('re-entering a draft keeps the picks, and replays them onto a fresh snapshot', () => {
    const { NS, pickers, docListeners } = draftComposer();
    const d1 = draft('d1');
    NS.composer.setDraft(d1);
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });
    pick(pickers, 'Plan', docListeners);

    // Leave for a session and come back: `focusDraft` runs `setDraft` again, and the answer
    // arrives with the snapshot's own values — the user's pick must survive that.
    NS.composer.setFocus({
      sessionId: 's1', agentName: 'Claude Code', title: null, cwd: '/tmp',
      createdAt: '', loading: false, running: false, unread: false,
    }, null);
    NS.composer.setDraft(d1);
    NS.composer.setDraftOptions({ draftId: 'd1', ...snapshot() });

    assert.strictEqual(pickers.querySelector('.picker-label')!.textContent, 'Plan');
  });
});


// [CUSTOM- 大纲"当前项"的判定：拉到底时高亮的必须是最后一条。
// 报的现象是「我已经拉到底了，右侧选中的是倒数第二个」——视口顶部的规则在最后一条比
// 视口短时，命中的是倒数第二条（它的顶边离视口顶部最近）。
suite('chat client logic: outline active row at the bottom (stub DOM)', () => {
  function outlineWith(entries: Array<Record<string, unknown>>): {
    NS: Record<string, any>; messages: StubNode; list: StubNode; drawer: StubNode;
  } {
    const messages = new StubNode('div');
    const button = new StubNode('button');
    const drawer = new StubNode('div');
    const head = new StubNode('span');
    const list = new StubNode('div');
    head.className = 'outline-head-info';
    list.className = 'outline-list';
    drawer.appendChild(head);
    drawer.appendChild(list);

    const { NS } = loadClient({}, { syncFrames: true });
    NS.transcriptView.init(messages);
    for (const entry of entries) { NS.transcriptView.append(entry, undefined); }
    NS.outline.init(messages, drawer, button);
    NS.outline.open();

    // Positions are only known after the nodes exist: spread them out so the two
    // rules disagree (last row's top is above the fold, near the bottom).
    const nodes = messages.childNodes.filter((c: StubNode) => c.nodeType === 1);
    nodes[0].offsetTop = 0;
    nodes[1].offsetTop = 560;
    messages.clientHeight = 500;
    messages.scrollHeight = 620;
    return { NS, messages, list, drawer };
  }

  /**
   * Give the outline rows and their SCROLL BOX (the drawer in popup mode — that is
   * where '.outline' carries its overflow) viewport positions.
   *
   * `tops` are viewport-relative edges (what getBoundingClientRect answers, used by
   * the reveal check); `offsets` are the anchors inside the transcript (what
   * measure() reads, used to decide WHICH row is active). They are separate on
   * purpose — the two rules are being made to disagree here.
   */
  function placeRows(
    list: StubNode, box: StubNode, boxTop: number, boxBottom: number,
    tops: number[], offsets: number[],
  ): void {
    const rows = list.querySelectorAll('.outline-item');
    for (let i = 0; i < rows.length; i++) {
      rows[i].rectTop = tops[i];
      rows[i].rectBottom = tops[i] + 20;
      rows[i].offsetTop = offsets[i];
    }
    box.rectTop = boxTop;
    box.rectBottom = boxBottom;
  }

  function activeId(list: StubNode): string | null {
    const rows = list.querySelectorAll('.outline-item');
    const active = rows.find(r => r.className.split(/\s+/).includes('active'));
    return active ? active.getAttribute('data-jump-id') : null;
  }

  const ENTRIES = [
    { id: 'u1', kind: 'user', at: 1, text: 'first' },
    { id: 'a1', kind: 'assistant', at: 2, text: 'second' },
  ];
  /** Anchor offsets inside the transcript (rows far apart so the binary search is real). */
  const ANCHORS = [0, 560];

  test('scrolled to the very bottom highlights the LAST row', () => {
    const { NS, messages, list } = outlineWith(ENTRIES);
    messages.scrollTop = 120;   // 120 + 500 >= 620 - 4 ⇒ at the bottom
    NS.outline.invalidate();
    messages.dispatch('scroll', {});
    assert.strictEqual(activeId(list), 'a1', 'the last message is the one being read');
  });

  test('scrolled to the top highlights the FIRST row', () => {
    const { NS, messages, list } = outlineWith(ENTRIES);
    messages.scrollTop = 0;
    NS.outline.invalidate();
    messages.dispatch('scroll', {});
    assert.strictEqual(activeId(list), 'u1');
    });

  test('the highlighted row is scrolled into the outline’s own view', () => {
    // [CUSTOM- Reported: scrolling the conversation highlighted the
    // right row, but the list never followed it — the mark sat off-screen.
    const { NS, messages, list, drawer } = outlineWith(ENTRIES);
    // Order matters: invalidate() re-renders the rows AND drops the cached anchor
    // offsets, so the geometry below must be applied to the REBUILT rows, and the
    // scroll pass then re-measures before it decides which row is active.
    const pass = (boxTop: number, boxBottom: number, tops: number[]): void => {
      NS.outline.invalidate();
      placeRows(list, drawer, boxTop, boxBottom, tops, ANCHORS);
      messages.dispatch('scroll', {});
    };

    // The row sits BELOW the drawer's viewport: scroll down by exactly the overflow.
    messages.scrollTop = 0;   // highlight the FIRST row
    drawer.scrollTop = 0;
    pass(0, 100, [200, 300]);
    assert.strictEqual(drawer.scrollTop, 120, 'scrolled down to bring the row into view');
    assert.strictEqual(activeId(list), 'u1', 'and the row that moved is the highlighted one');

    // The row sits ABOVE the viewport: scroll up by the overflow (500 - 450).
    drawer.scrollTop = 100;
    pass(500, 600, [450, 560]);
    assert.strictEqual(drawer.scrollTop, 50, 'scrolled up by the amount it was hidden by');

    // Already visible: don't move (a clicked row must not re-centre the list).
    drawer.scrollTop = 40;
    pass(0, 100, [10, 300]);
    assert.strictEqual(drawer.scrollTop, 40, 'a visible row leaves the scroll position alone');
  });
});

// [CUSTOM- 图片的紧凑呈现 + 最近一条用户消息的悬浮置顶。
suite('chat client logic: image chip and pinned question (stub DOM)', () => {
  const IMAGE_BLOCK = {
    type: 'image', mimeType: 'image/png', name: 'shot.png', dataUri: 'data:image/png;base64,AAAA',
  };

  test('an image renders as a thumbnail chip, not a full-size picture', () => {
    // Reported: a 1344x695 screenshot at max-width:100% filled the whole panel.
    const { NS } = loadClient();
    const node = NS.toolCallView.renderContentItem({ type: 'content', block: IMAGE_BLOCK }, 'k0', 'e1');

    assert.strictEqual(node.tagName, 'BUTTON', 'the whole chip is the hit target');
    assert.ok(node.className.includes('content-image-chip'), `got: ${node.className}`);
    assert.strictEqual(node.getAttribute('data-zoom-src'), 'data:image/png;base64,AAAA',
      'and it carries the source for the lightbox');
    const thumb = node.querySelector('.content-thumb');
    assert.ok(thumb, 'a thumbnail is rendered');
    // '.src' is a property assignment, not setAttribute — read it back the same way.
    assert.strictEqual(thumb.src, 'data:image/png;base64,AAAA');
    assert.strictEqual(node.querySelector('.content-image-name').textContent, 'shot.png');
  });

  // [CUSTOM- 2026-10-30：消息卡片里的文件 chip 也要带行区间，点击才框选整段。
  test('a resource_link chip carries its line range to the click handler', () => {
    const { NS } = loadClient();
    const row = NS.toolCallView.renderContentItem({
      type: 'content',
      block: { type: 'resource_link', uri: 'file:///x/a.ts#L12-40', name: 'a.ts', path: '/x/a.ts', line: 12, endLine: 40 },
    }, 'k1', 'e1');
    const chip = row.querySelector('.chip') as StubNode;
    assert.strictEqual(chip.getAttribute('data-path'), '/x/a.ts');
    assert.strictEqual(chip.getAttribute('data-line'), '12');
    assert.strictEqual(chip.getAttribute('data-end-line'), '40');

    const plain = NS.toolCallView.renderContentItem({
      type: 'content',
      block: { type: 'resource_link', uri: 'file:///x/a.ts', name: 'a.ts', path: '/x/a.ts' },
    }, 'k2', 'e1');
    const plainChip = plain.querySelector('.chip') as StubNode;
    assert.strictEqual(plainChip.getAttribute('data-line'), null);
    assert.strictEqual(plainChip.getAttribute('data-end-line'), null, 'no line info ⇒ just open the file');
  });

  /**
   * [CUSTOM- host 就是那个定位层。卡片（.sticky-card > .sticky-body > 克隆体）由
   * 客户端**按条动态建** —— 卡堆里同时可能有两张，固定 id 的 #stickyCard / #stickyBody 会撞成
   * 重复 id，所以 body.ts 只留了空容器（169 删掉的那个 #stickyToggle 也已不在标记里）。
   */
  function pinnedNodes() {
    const messages = new StubNode('div');
    const host = new StubNode('div');
    host.hidden = true;
    return { messages, host };
  }

  /** stickyUser.ts 里唯一的常量：既是 host 的 padding-top，也是"本体让位"的交接窗口。 */
  const TOP_GAP = 3;
  /** 卡片的 2px 描边（border-box）：卡片比它复制的那条记录高这么多。 */
  const CARD_BORDER = 4;
  /** [CUSTOM- 跳转落点越过判定线的缝（见 stickyUser.ts 的同名常量）。 */
  const STACK_SEAM = 2;
  /** [CUSTOM- 卡堆的缝：卡底与它顶住的那条之间留这么多（172 是无缝相接）。 */
  const CARD_GAP = 8;

  function cardsOf(host: StubNode): StubNode[] {
    return host.childNodes.filter((c: StubNode) => c.nodeType === 1);
  }

  function cardOf(host: StubNode, id: string): StubNode | null {
    return cardsOf(host).find((c: StubNode) => c.getAttribute('data-sticky-id') === id) ?? null;
  }

  function copyOf(host: StubNode, id: string): StubNode {
    return (cardOf(host, id) as StubNode).querySelector('.entry-user') as StubNode;
  }

  /**
   * [CUSTOM- 桩里没有布局，所以按客户端**写下的** marginTop 自己把流推一遍 ——
   * 这正是那张契约：卡片留在文档流里（host 是 flex 列），第 0 张的 marginTop 相对 host 的
   * padding-top（TOP_GAP），之后每张相对前一张的实际底边。卡高用"记录高 + 边框"：桩里
   * element.offsetHeight 恒为 0，客户端量不到就走这条退路（stickyUser.ts 的 measure()）。
   * **能测的只有逻辑**，所以这里量的是"客户端认为它落在哪"，不是像素（文件头的那条边界）。
   */
  function flowOf(
    host: StubNode, nodes: Record<string, StubNode>,
  ): Array<{ id: string; top: number; bottom: number; h: number }> {
    let cursor = TOP_GAP;
    return cardsOf(host).map((card: StubNode) => {
      const id = String(card.getAttribute('data-sticky-id'));
      const h = nodes[id].offsetHeight + CARD_BORDER;
      const top = cursor + parseFloat(card.style.marginTop || '0');
      cursor = top + h;
      return { id, top: top, bottom: top + h, h: h };
    });
  }

  /**
   * 一屏消息：每条提问后面跟一条助手回答（撑开提问之间的距离，模拟真实轮次）。
   * `top` 是这条提问在滚动内容里的 offsetTop，`height` 是它的记录高。
   */
  function stickySetup(questions: Array<{ id: string; top: number; height: number; text?: string }>): {
    NS: Record<string, any>; messages: StubNode; host: StubNode; nodes: Record<string, StubNode>;
    jumps: Array<{ node: StubNode | null; clearance?: number }>;
    docListeners: Record<string, Array<(event: any) => void>>;
    win: Record<string, any>;
    scrollTo: (top: number) => void;
  } {
    const { messages, host } = pinnedNodes();
    const { NS, jumps, docListeners, win } = loadClient({ messages, stickyUser: host }, { syncFrames: true });
    NS.transcriptView.init(messages);
    for (const q of questions) {
      NS.transcriptView.append({ id: q.id, kind: 'user', at: 1, text: q.text || ('question ' + q.id) }, undefined);
      NS.transcriptView.append({ id: q.id + '-a', kind: 'assistant', at: 2, text: 'the answer' }, undefined);
    }
    NS.stickyUser.setSession('s-1');
    NS.stickyUser.init();
    // [CUSTOM- 视口高 > 0 才"量得出来"：0 表示还没排布，sync 整帧放弃（那是刻意的）。
    messages.clientHeight = 600;
    const kids = messages.childNodes.filter((c: StubNode) => c.nodeType === 1);
    const nodes: Record<string, StubNode> = {};
    questions.forEach((q, i) => {
      const node = kids[i * 2];
      node.offsetTop = q.top;
      node.offsetHeight = q.height;
      nodes[q.id] = node;
    });
    const scrollTo = (top: number): void => { messages.scrollTop = top; messages.dispatch('scroll', {}); };
    return { NS, messages, host, nodes, jumps, docListeners, win, scrollTo };
  }

  /** 两条提问，隔着一段助手回答（u1 在 8..48，u2 在 1000..1040）。 */
  function twoQuestions() {
    return stickySetup([
      { id: 'u1', top: 8, height: 40, text: 'first question' },
      { id: 'u2', top: 1000, height: 40, text: 'second question' },
    ]);
  }

  /** 两条都能折叠的提问（240 字无换行 = 桩里 12 行），用来验"收缩按卡各记各的"。 */
  function twoFoldedQuestions() {
    const long = 'q '.repeat(120);
    return stickySetup([
      { id: 'u1', top: 8, height: 40, text: long },
      { id: 'u2', top: 1000, height: 40, text: long },
    ]);
  }

  /** 桩 DOM 没有原生 details 行为：照浏览器那样改 open 再派发 toggle。 */
  function collapseCard(host: StubNode, id: string): void {
    const card = cardOf(host, id) as StubNode;
    const det = card.querySelector('details') as unknown as { open: boolean; dispatch: (t: string) => void };
    det.open = false;
    det.dispatch('toggle');
  }

  function detailsOpen(host: StubNode, id: string): boolean {
    const card = cardOf(host, id) as StubNode;
    return (card.querySelector('details') as unknown as { open: boolean }).open;
  }

  test('the question is taken over as soon as its top reaches the top edge', () => {
    const { host, scrollTo } = stickySetup([{ id: 'u1', top: 8, height: 40, text: 'the question' }]);
    scrollTo(100);   // 0 - 100 is inside the handoff window

    assert.strictEqual(host.hidden, false, 'the floating card appears');
    assert.ok(cardOf(host, 'u1'), 'as a card of its own');
    assert.ok(host.textContent.includes('the question'), 'it keeps the message rendering verbatim');
  });

  test('nothing is pinned while the question still sits below the top edge', () => {
    const { host, scrollTo } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(0);
    assert.strictEqual(host.hidden, true, 'the message itself is visible — no copy needed');
    assert.strictEqual(cardsOf(host).length, 0);

    // …and it takes over once the reader scrolls it up to the edge.
    scrollTo(100);
    assert.strictEqual(host.hidden, false);
  });

  // [CUSTOM- 判定线是严格的 `<`：一条正好停在顶（natural == TOP_GAP）的提问不接管
  // —— 接管了也什么都得不到，而"停在顶"是滚到最上面时的常态。
  test('a question resting exactly on the line is not taken over yet', () => {
    const { host, scrollTo, nodes } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(5);   // natural = 8 - 5 = 3 == TOP_GAP
    assert.strictEqual(host.hidden, true);
    scrollTo(6);   // 越线一像素
    assert.strictEqual(host.hidden, false);
    assert.ok(nodes.u1.classList.contains('sticky-source'), 'and the original steps aside');
  });

  // [CUSTOM- The card is a COPY, so the original has to stand back — otherwise
  // the handoff itself would show the same question twice, which is exactly what 102/103
  // avoided by waiting for it to leave the screen entirely. `visibility`, not `display`:
  // the geometry has to survive (rail markers, jumpTo's offsetTop).
  test('the original stands back while the card stands in for it', () => {
    const { host, scrollTo, nodes } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);
    assert.ok(nodes.u1.classList.contains('sticky-source'), 'hidden in place, right where it was');
    assert.strictEqual(host.hidden, false);

    scrollTo(0);
    assert.ok(!nodes.u1.classList.contains('sticky-source'), 'and it is handed back on the way up');
    assert.strictEqual(host.hidden, true);
  });

  // [CUSTOM- The class that hides the source is copied along by cloneNode, so a
  // RE-render clones an already-hidden node. That failure is silent — the bar just comes up
  // empty — so it gets its own case rather than riding along on the one above.
  test('a re-render never clones the hiding class into the card', () => {
    const { NS, host, scrollTo, nodes } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);
    assert.ok(nodes.u1.classList.contains('sticky-source'), 'the original carries the class by now');

    NS.stickyUser.refresh();
    const copy = copyOf(host, 'u1');
    assert.ok(copy, 'the card was rebuilt');
    assert.ok(!copy.classList.contains('sticky-source'),
      'the copy stays visible: it is not inside .messages, and buildCard strips the class anyway');
  });

  test('the card takes over the instant the question reaches the edge, not when it is gone', () => {
    const { host, scrollTo, nodes } = twoQuestions();
    // u2 spans 1000..1040: at 1001 it has moved up one pixel and is still 39px on screen.
    // 103 waited for all 40 of them to leave — that wait is what felt abrupt.
    scrollTo(1001);

    assert.ok(cardOf(host, 'u2'), 'u2 has a card of its own');
    assert.ok(nodes.u2.classList.contains('sticky-source'), 'and u2 itself stands back');
    assert.strictEqual(Math.round(flowOf(host, nodes).find(f => f.id === 'u2')!.top), TOP_GAP,
      'resting exactly on the line');
  });

  // [CUSTOM- 撤销 103 的「视口里有提问就不置顶」：视口中间摆着 u2 时，
  // 更早滚上去的 u1 仍要钉住 —— 读者要找的正是「我上一条问的是什么」。
  test('a question on screen still leaves the previous one pinned above it (166)', () => {
    const { host, scrollTo } = twoQuestions();
    scrollTo(500);   // viewport 500..1100: u1 (8..48) is gone, u2 (1000..1040) is visible
    assert.strictEqual(host.hidden, false, 'the older question is off-screen — it gets pinned');
    assert.ok(cardOf(host, 'u1'));
    assert.ok(host.textContent.includes('first question'));
  });

  test('the next question takes over once it reaches the top edge', () => {
    const { host, scrollTo, nodes } = twoQuestions();
    scrollTo(1100);  // both questions are above the fold

    const flow = flowOf(host, nodes);
    assert.strictEqual(host.hidden, false);
    assert.strictEqual(flow.length, 1, 'only the newest one is still on screen');
    assert.strictEqual(flow[0].id, 'u2', 'the pinned one is the LAST of them');
    assert.ok(host.textContent.includes('second question'));
  });

  test('scrolling back up hands the turn to the previous question, not to nothing (166)', () => {
    const { host, scrollTo, nodes } = twoQuestions();
    scrollTo(1100);
    assert.ok(cardOf(host, 'u2'));

    // u2 is on screen again (its top 100px below the edge): u2 is handed back to the list,
    // and u1 — the question above it, still out of sight — takes over (166).
    scrollTo(900);
    const flow = flowOf(host, nodes);
    assert.strictEqual(flow.length, 1);
    assert.strictEqual(flow[0].id, 'u1',
      'the reader came back up to u2; u1 is the one they can no longer see');
  });

  // [CUSTOM- 用户要的「推挤」：新卡顶边碰到旧卡底边时，旧卡就跟着**下一条提问的
  // 自然位置**往上走。它的底边压在 u2 的顶边上 —— 这就是用户说的那条"判定线"，而这一刻 u2
  // 还是列表里的**本体**（不需要副本：它还在自己的位置上）。
  test('the older card is pushed out of the top, its bottom edge riding the next question', () => {
    const { host, scrollTo, nodes } = twoQuestions();
    scrollTo(970);   // u2 的自然位置 30：旧卡已经被顶到只剩 0..30
    const pushed = flowOf(host, nodes);
    assert.strictEqual(pushed.length, 1, 'u2 needs no copy yet — it is still the record itself');
    assert.strictEqual(pushed[0].id, 'u1');
    assert.strictEqual(Math.round(pushed[0].bottom), 30 - CARD_GAP,
      'the bottom edge stops CARD_GAP above the next question top (181; 172 was flush)');
    assert.strictEqual(cardOf(host, 'u2'), null);

    // 继续滚到 u2 越线：两张卡同时在，u2 停在判定线上，u1 只剩一条边。
    scrollTo(998);   // u2 的自然位置 2
    const both = flowOf(host, nodes);
    assert.strictEqual(both.length, 2, 'both are floating at once');
    assert.strictEqual(both[0].id, 'u1', 'the older one is on top');
    assert.strictEqual(both[1].id, 'u2');
    assert.strictEqual(Math.round(both[1].top), TOP_GAP, 'the newest rests on the line');
    // [CUSTOM- 留缝之后旧卡比 172 更早整条出界（不再是"只留最后几个像素"）——
    // 这正是"留缝"的应有之义：两条永不相接。
    assert.strictEqual(Math.round(both[0].bottom), 2 - CARD_GAP,
      'the older card keeps CARD_GAP away from the newest question (181)');
    assert.ok(both[0].bottom <= both[1].top - CARD_GAP,
      'and it never comes closer to the newest card than that gap');

    // 再往下滚：u1 整条出界，就此**不再渲染**（它参与过的上夹已经用完）。
    scrollTo(1100);
    assert.strictEqual(cardOf(host, 'u1'), null, 'pushed out entirely: nothing left to draw');
    assert.ok(cardOf(host, 'u2'));
  });

  // [CUSTOM- 用户要的「抽回」：反向滚动时被顶出去的那张从上沿降回来，
  // 新卡往下让位 —— 与正向滚到同一画面**必须给出同一个结果**（判据只依赖当前画面）。
  test('scrolling back up pulls the older card out of the top edge again', () => {
    const { host, scrollTo, nodes } = twoQuestions();
    scrollTo(1100);
    assert.strictEqual(flowOf(host, nodes)[0].id, 'u2');

    scrollTo(970);   // u2 的自然位置 30
    const pulled = flowOf(host, nodes);
    assert.strictEqual(pulled.length, 1);
    assert.strictEqual(pulled[0].id, 'u1', 'u2 is handed back to the transcript');
    assert.strictEqual(Math.round(pulled[0].bottom), 30 - CARD_GAP,
      'same gap as scrolling down (181) — pulling back up lands on the same geometry');

    scrollTo(900);   // u2 的自然位置 100：旧卡完整回到位
    const settled = flowOf(host, nodes);
    assert.strictEqual(settled[0].id, 'u1');
    assert.strictEqual(Math.round(settled[0].top), TOP_GAP);
  });

  test('the same scroll position gives the same picture from either direction', () => {
    const down = twoQuestions();
    down.scrollTo(1100);
    down.scrollTo(970);
    const up = twoQuestions();
    up.scrollTo(300);   // u2 的自然位置 700：此刻只有 u1 在钉
    up.scrollTo(970);

    assert.deepStrictEqual(
      flowOf(down.host, down.nodes).map(f => [f.id, Math.round(f.top)]),
      flowOf(up.host, up.nodes).map(f => [f.id, Math.round(f.top)]),
    );
    assert.strictEqual(down.host.textContent, up.host.textContent);
  });

  // [CUSTOM- 同时钉两张时，**两张的**本体都要让位（104 起靠的是"本体让位"，
  // 集合式 diff 要保证既贴得全、也摘得干净）。
  test('every card in the stack keeps its own original out of the picture', () => {
    const { scrollTo, nodes } = twoQuestions();
    scrollTo(998);
    assert.ok(nodes.u1.classList.contains('sticky-source'));
    assert.ok(nodes.u2.classList.contains('sticky-source'));

    scrollTo(900);   // 只剩 u1 在钉：u2 交还列表
    assert.ok(nodes.u1.classList.contains('sticky-source'));
    assert.ok(!nodes.u2.classList.contains('sticky-source'), 'handed back');
  });

  // [CUSTOM- 公式的骨架（比逐帧像素断言耐改）：卡片**永不低于自己的自然位置**
  //（否则它会凭空往上跑），也**永不低于判定线**。
  test('no card ever floats above its own place in the transcript, or below the line', () => {
    const { host, scrollTo, nodes } = stickySetup([
      { id: 'u1', top: 8, height: 40 },
      { id: 'u2', top: 700, height: 60 },
      { id: 'u3', top: 1400, height: 40 },
    ]);
    for (const scrollTop of [0, 5, 40, 300, 660, 700, 740, 1000, 1400, 1500, 2000]) {
      scrollTo(scrollTop);
      for (const f of flowOf(host, nodes)) {
        const natural = nodes[f.id].offsetTop - scrollTop;
        assert.ok(f.top >= natural - 0.001,
          `card ${f.id} at ${f.top} must not float above its natural position ${natural} (scrollTop ${scrollTop})`);
        assert.ok(f.top <= TOP_GAP + 0.001,
          `card ${f.id} at ${f.top} must never rest below the line (scrollTop ${scrollTop})`);
      }
    }
  });

  test('clicking a card hands the question back to the transcript', () => {
    const { NS, host, scrollTo, jumps, docListeners } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);
    dispatchClick(cardOf(host, 'u1') as StubNode, docListeners);

    assert.strictEqual(jumps.length, 1, 'the click jumps back to the original');
    assert.strictEqual(jumps[0].node, NS.transcriptView.node('u1'));
    // [CUSTOM- 落点**越过**交接线一点点（TOP_GAP + STACK_SEAM）：被点的这条因此
    // 落在活动前缀**之外** ⇒ 本体不再让位、真实消息显示在最顶；上方的卡堆按 layout() 的
    // 上夹公式自己滑出上沿。171 那版落 0（正好压在线上）会让它仍在前缀里 ⇒ 用户看到的
    // 是克隆体（"定位过去了但显示的还是悬浮样式"，2026-10-04 报的）。
    assert.strictEqual(jumps[0].clearance, TOP_GAP + STACK_SEAM,
      'the jump lands just PAST the handoff line, so the real message keeps the floor');
    assert.ok(jumps[0].clearance! > TOP_GAP, 'that is the whole point: outside the handoff window');
  });

  // [CUSTOM- 用户报："鼠标点击后松开就会触发定位，导致没法在悬浮状态下框选复制里面的一段文本"。
  // 拖选文本松手时浏览器仍会派发 click —— 手里已有选区就必须放过，否则刚选好的内容
  // 立刻被跳转/滚动带走。
  test('a click that ends a text selection does not jump', () => {
    const { host, scrollTo, jumps, docListeners, win } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);

    win.getSelection = () => ({ toString: () => 'a selected phrase' });
    dispatchClick(cardOf(host, 'u1') as StubNode, docListeners);
    assert.strictEqual(jumps.length, 0, 'dragging to select must not navigate away');

    win.getSelection = () => null;
    dispatchClick(cardOf(host, 'u1') as StubNode, docListeners);
    assert.strictEqual(jumps.length, 1, 'a plain click still hands the question back');
  });

  test('the cards mirror the list rendering toggles without losing their entry animation', () => {
    const { NS, messages, host, scrollTo } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);
    assert.ok(!host.className.includes('show-times'), 'times off: no stamp in the copies either');

    messages.classList.add('show-times');
    NS.stickyUser.refresh();
    assert.ok(host.className.includes('show-times'), 'times on: the copies follow the list');
    // [CUSTOM- 状态类要**增量**写（classList.toggle）：整体重写 host.className 会把
    // 各卡身上的 .entering 一起抹掉，而那正是入场动画的标记。
    assert.ok((cardOf(host, 'u1') as StubNode).className.includes('entering'),
      'the entry animation marker survives the toggle');
  });

  // [CUSTOM- The bar sticks for as long as the turn lasts, so a long question
  // would eat the screen — hence the shrink control. It is offered only when there is a fold
  // to shrink: a one-line bubble is already one line.
  // [CUSTOM- Alignment the user can see: the messages sit inside a scroll
  // container, so their content box is narrower than the column by the scrollbar — the bar
  // is not a scroll container and would otherwise hang that far to the right.
  test('the stack ends where the messages end, scrollbar included', () => {
    const { messages, host, scrollTo } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);
    assert.strictEqual(host.style.right, '0px', 'no scrollbar: nothing to give way to');

    messages.offsetWidth = 610;
    messages.clientWidth = 600;
    scrollTo(100);
    assert.strictEqual(host.style.right, '10px', 'the thin scrollbar is part of the layout');

    messages.offsetWidth = 600;
    scrollTo(100);
    assert.strictEqual(host.style.right, '0px', 'and it goes back when the scrollbar does');
  });

  // [CUSTOM- 收缩控件只剩卡片里的折叠三角（左侧通道那个小方块按用户要求删除）。
  // 单行消息没有可收的东西：克隆体里不会出现 .fold-body（那个元素就是"后面还藏着字"的标记）。
  test('only a message with a hidden remainder carries something to collapse', () => {
    const folded = stickySetup([{ id: 'u1', top: 8, height: 40, text: 'q '.repeat(120) }]);
    folded.scrollTo(100);
    assert.ok(folded.host.querySelector('.fold-body'), 'a wrapped question has a remainder behind the caret');

    const plain = stickySetup([{ id: 'u1', top: 8, height: 40, text: 'one line' }]);
    plain.scrollTo(100);
    assert.strictEqual(plain.host.querySelector('.fold-body'), null,
      'a one-line message has nothing to shrink — and no dead control to offer');
  });

  // [ →  三次报的都是同一个数的三面：
  // 170 "两条气泡重叠" ⇒ 落点得让开卡堆；171 "定位偏下" ⇒ 别把**屏幕外**的卡也算进让位量；
  // 178 "定位过去了但还是悬浮样式" ⇒ 落点要越过交接线，那条才不会被克隆体接管。
  test('the jump lands just past the handoff line (170/171/178)', () => {
    // 高一点的提问（卡高 = 60 + 4）：卡高**不该**参与落点（170 的错），也不该让本条被接管。
    const { NS, host, scrollTo, jumps, docListeners } = stickySetup([{ id: 'u1', top: 8, height: 60 }]);
    scrollTo(100);
    dispatchClick(cardOf(host, 'u1') as StubNode, docListeners);
    assert.strictEqual(jumps.length, 1);
    assert.strictEqual(jumps[0].clearance, TOP_GAP + STACK_SEAM,
      'past the line ⇒ the original keeps the floor (178); a constant ⇒ no card height involved (171)');
    assert.strictEqual(jumps[0].node, NS.transcriptView.node('u1'));
  });

  // [CUSTOM- 卡堆里每张卡各代表一条消息：点击的目标必须取自**被点的那张**。
  test('clicking a card jumps to the message THAT card stands for', () => {
    const { NS, host, scrollTo, jumps, docListeners } = twoQuestions();
    scrollTo(998);   // u1 与 u2 同时钉着
    dispatchClick(cardOf(host, 'u1') as StubNode, docListeners);
    assert.strictEqual(jumps.length, 1);
    assert.strictEqual(jumps[0].node, NS.transcriptView.node('u1'), 'the older card, not the newest');
    assert.strictEqual(jumps[0].clearance, TOP_GAP + STACK_SEAM);

    // 空定位层本身不该吃掉点击（真面板靠 pointer-events: none，这里靠"找不到卡就不跳"）。
    dispatchClick(host, docListeners);
    assert.strictEqual(jumps.length, 1, 'a click on the transparent layer is not a jump');
  });

  test('the caret inside a card collapses it instead of jumping (166)', () => {
    const { host, scrollTo, jumps, docListeners } = stickySetup([{ id: 'u1', top: 8, height: 40, text: 'q '.repeat(120) }]);
    scrollTo(100);
    const card = cardOf(host, 'u1') as StubNode;
    const caret = card.querySelector('.fold-caret') as StubNode;
    assert.ok(caret, 'a folded message carries a caret in the copy');
    assert.ok(String(caret.title || '').length > 0, 'and it says what clicking it does');

    // [CUSTOM- 折叠 = 克隆体那个原生 details 的 open 状态（与界面同一套逻辑）。
    const copyDetails = card.querySelector('details') as unknown as { open: boolean };
    assert.strictEqual(copyDetails.open, true, 'starts expanded');
    dispatchClick(caret, docListeners);
    assert.deepStrictEqual(jumps, [], 'the caret must NOT jump back to the original');
  });

  // [CUSTOM- 2026-12-03 克隆体里的链接（正文链接 / 文件引用 chip / 终端）有自己的
  // 委托出口；点它们时面板不能替用户跳回原消息（否则既打不开文件，整张卡还会被拽动 ——
  // 用户报的"点击带链接的文本，卡片向上跳动"）。
  test('a link inside a card does not jump back to the original', () => {
    const { host, scrollTo, jumps, docListeners } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    scrollTo(100);
    const card = cardOf(host, 'u1') as StubNode;
    const link = new StubNode('a');
    link.setAttribute('data-path', 'src/a.ts');
    (card.querySelector('.sticky-body') as StubNode).appendChild(link);

    dispatchClick(link, docListeners);
    assert.deepStrictEqual(jumps, [], 'the link keeps its own action — no jump');
  });

  // [CUSTOM- 收缩状态**按会话**记（用户报：切一次 tab 就弹回展开）。
  // [CUSTOM- 卡堆之后还要**再按卡**分（用户拍板：点哪张收哪张）—— 于是它成了
  // sessionId -> { entryId: true }：先问"它属于谁"，再问"是哪一张"（pitfalls #38）。
  test('the collapse state belongs to the session AND to the card', () => {
    const { NS, host, scrollTo } = twoFoldedQuestions();
    scrollTo(998);   // 两张卡同时钉着
    collapseCard(host, 'u1');
    assert.strictEqual(detailsOpen(host, 'u1'), false, 'the older card is collapsed');
    assert.strictEqual(detailsOpen(host, 'u2'), true, 'and only that one — its neighbour stays open');

    // Switching away and back is what boot does: setSession() then reset().
    NS.stickyUser.setSession('s-2');
    NS.stickyUser.reset();
    scrollTo(998);
    assert.strictEqual(detailsOpen(host, 'u1'), true, 's-2 has its own state — it opens expanded');

    NS.stickyUser.setSession('s-1');
    NS.stickyUser.reset();
    scrollTo(998);
    assert.strictEqual(detailsOpen(host, 'u1'), false, 'coming back to s-1 restores the collapsed card');
    assert.strictEqual(detailsOpen(host, 'u2'), true, 'and its neighbour is still open');
  });

  // [CUSTOM- 折叠状态只有**一份**（transcriptView 的共用存储）：点卡片 = 记录跟着折，
  // 点记录 = 卡片跟着折。166/172 定的粒度不变（按会话 + 按条目），只是不再各存一份（pitfall #19）。
  test('collapsing the CARD folds the message record too (179)', () => {
    const { host, nodes, scrollTo } = twoFoldedQuestions();
    scrollTo(998);
    collapseCard(host, 'u1');
    const record = nodes['u1'].querySelector('details') as unknown as { open: boolean };
    assert.strictEqual(record.open, false, '消息面板里那一条跟着折起来（2026-10-04 报的就是这个不一致）');
    const neighbour = nodes['u2'].querySelector('details') as unknown as { open: boolean };
    assert.strictEqual(neighbour.open, true, '旁边那条不受牵连');
  });

  test('folding the RECORD folds its card too (179)', () => {
    const { host, nodes, scrollTo } = twoFoldedQuestions();
    scrollTo(998);
    const record = nodes['u1'].querySelector('details') as unknown as { open: boolean; dispatch: (t: string) => void };
    record.open = false;
    record.dispatch('toggle');
    assert.strictEqual(detailsOpen(host, 'u1'), false, '卡片跟着折（toggle 不冒泡，监听是逐节点挂的）');
  });

  test('a rebuilt record comes back collapsed — the state survives hydration (179)', () => {
    const { NS, host, scrollTo } = twoFoldedQuestions();
    scrollTo(998);
    collapseCard(host, 'u1');
    // 重建走的就是这条路径（切会话回来 / 重开面板都是 hydrate）。
    NS.transcriptView.hydrate({
      sessionId: 's-1',
      entries: [
        { id: 'u1', kind: 'user', at: 1, text: 'q '.repeat(120) },
        { id: 'u2', kind: 'user', at: 2, text: 'q '.repeat(120) },
      ],
    });
    const rebuilt = NS.transcriptView.node('u1').querySelector('details') as unknown as { open: boolean };
    assert.strictEqual(rebuilt.open, false, '重建后仍然折着（以前是写死的 open=true，会弹回展开）');
  });

  test('the fold state is per session: it does not leak across sessions (179)', () => {
    const { NS, host, scrollTo } = twoFoldedQuestions();
    scrollTo(998);
    collapseCard(host, 'u1');
    assert.strictEqual(detailsOpen(host, 'u1'), false);

    // 换会话（boot 的做法：setSession → 重建）。
    NS.stickyUser.setSession('s-2');
    NS.transcriptView.hydrate({ sessionId: 's-2', entries: [{ id: 'u1', kind: 'user', at: 1, text: 'q '.repeat(120) }] });
    const other = NS.transcriptView.node('u1').querySelector('details') as unknown as { open: boolean };
    assert.strictEqual(other.open, true, 's-2 里的 u1 是展开的 —— 状态没有串会话');

    NS.stickyUser.setSession('s-1');
    NS.transcriptView.hydrate({ sessionId: 's-1', entries: [{ id: 'u1', kind: 'user', at: 1, text: 'q '.repeat(120) }] });
    const back = NS.transcriptView.node('u1').querySelector('details') as unknown as { open: boolean };
    assert.strictEqual(back.open, false, '切回 s-1 仍然是折的');
  });

  // [CUSTOM- 置顶卡每帧重排：旧版 activePrefix 从第一条用户消息一路读 offsetTop 到视口顶部，
  // 长会话（上百条提问）里每个滚动帧 O(N) 次布局读，快速滚轮跟着掉帧。现在二分找边界。
  test('长会话滚动只读对数级的用户记录位置，不扫全表', () => {
    const questions: Array<{ id: string; top: number; height: number }> = [];
    for (let i = 0; i < 120; i++) {
      questions.push({ id: 'u' + i, top: i * 100 + 8, height: 40 });
    }
    const { host, scrollTo, nodes } = stickySetup(questions);
    let reads = 0;
    for (const q of questions) {
      const node = nodes[q.id];
      const top = node.offsetTop;
      Object.defineProperty(node, 'offsetTop', {
        configurable: true,
        get() { reads++; return top; },
      });
    }

    scrollTo(8050);   // u80 (8008) 已越过视口顶，u81 (8108) 还在下面
    assert.ok(reads > 0, '至少要读边界附近的位置');
    assert.ok(reads <= 40, `120 条提问的一帧滚动应只读 O(log N) 个 offsetTop，实际 ${reads} 次`);
    assert.strictEqual(cardsOf(host).length, 1);
    assert.strictEqual(cardOf(host, 'u80')?.getAttribute('data-sticky-id'), 'u80');
  });

  // 没排布的帧（面板隐藏）什么都不做：否则会把一屏 0 高的卡"量"进缓存，之后所有位置都是错的。
  test('nothing is placed while the panel has no layout', () => {
    const { host, messages, scrollTo } = stickySetup([{ id: 'u1', top: 8, height: 40 }]);
    messages.clientHeight = 0;
    scrollTo(100);
    assert.strictEqual(host.hidden, true);
    assert.strictEqual(cardsOf(host).length, 0);
  });
});

// [ /  表单（ACP elicitation / AskUserQuestion）的客户端逻辑。
// 载荷形状取自 adapter 的真实产物（`askUserQuestionsToCreateRequest`）：单选是 `oneOf` →
// 宿主扁平化成 kind:'select'，每题还有一个 `_meta._askUserQuestionCustomAnswer` 标记的自由文本框。
// 152 起记录里只留一行"待回答"条，表单本体在**悬浮抽屉**里：多题按 tab 分页、单选用下拉
// （选项 = 名称 + 介绍），每题都可以带一个"追加/自拟"输入框。
suite('chat client logic: form record + drawer (stub DOM, 60930-152)', () => {
  const SINGLE = {
    promptId: 's1:1',
    sessionId: 's1',
    message: '博客的基础框架方案倾向哪种？',
    status: 'pending',
    fields: [
      {
        name: 'question_0', kind: 'select', title: '基础方案',
        options: [
          { value: 'Astro 官方模板', title: 'Astro 官方模板', description: '以官方 blog 模板为底' },
          { value: '使用现成主题', title: '使用现成主题' },
        ],
      },
      { name: 'question_0_custom', kind: 'text', title: 'Other', customFor: 'question_0' },
    ],
  };
  const TWO = {
    promptId: 's1:2',
    sessionId: 's1',
    message: 'Please answer the following questions.',
    status: 'pending',
    fields: [
      {
        name: 'question_0', kind: 'select', title: '功能位置',
        options: [{ value: 'in-repo', title: '就在当前项目' }, { value: 'other-repo', title: '别的项目' }],
      },
      { name: 'question_0_custom', kind: 'text', title: 'Other', customFor: 'question_0' },
      {
        name: 'question_1', kind: 'multi', title: '命令范围',
        options: [
          { value: 'new', title: 'new', description: '新建文章' },
          { value: 'deploy', title: 'deploy', description: '调到阿里云部署' },
        ],
      },
      { name: 'question_1_custom', kind: 'text', title: 'Other', customFor: 'question_1' },
    ],
  };

  /** The client, a mounted drawer, a transcript holding `states`, and the wires boot installs. */
  function mount(states: Array<Record<string, unknown>> = [SINGLE]): {
    NS: Record<string, any>; drawer: StubNode; messages: StubNode; body: StubNode;
    posted: Array<Record<string, unknown>>;
    docListeners: Record<string, Array<(event: any) => void>>;
  } {
    const drawer = new StubNode('div');
    const messages = new StubNode('div');
    const { NS, doc, docListeners } = loadClient({ elicDrawer: drawer, messages });
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    // The real delegated click path (boot installs it on body): that is what carries
    // data-elic-action from a click to elicitationView.answer, including the drawer lookup.
    NS.links.installDelegatedHandlers(doc.body);
    // The drawer hangs off the body in production; the click path has to reach it.
    doc.body.appendChild(drawer);
    NS.transcriptView.init(messages);
    NS.transcriptView.hydrate({
      sessionId: 's1',
      entries: states.map((elicitation, index) => ({
        id: 'e' + index, kind: 'elicitation', at: index, elicitation,
      })),
    });
    NS.elicitationView.init();
    // The panel is on session 's1' (every state in this suite uses it): the drawer only shows the
    // forms that belong to the session on screen.
    NS.elicitationView.setSession('s1');
    NS.elicitationView.sync();
    return { NS, drawer, messages, body: doc.body, posted, docListeners };
  }

  /** Dispatch an event that bubbles — the stub only does that for clicks. */
  function dispatchBubbling(target: StubNode, type: string): void {
    const path: StubNode[] = [];
    for (let node: StubNode | null = target; node; node = node.parentNode) { path.push(node); }
    for (const node of path) { node.dispatch(type, {}); }
  }

  // The stub's selector support is deliberately minimal ('[attr]', never '[attr="value"]'),
  // so value-carrying lookups are done by filtering here as well as in the client.
  function inputsNamed(root: StubNode, name: string): StubNode[] {
    return root.querySelectorAll('input[data-field]').filter(i => i.getAttribute('data-field') === name);
  }

  function byAttr(root: StubNode, attr: string, value: string): StubNode | null {
    return root.querySelectorAll(`[${attr}]`).find(n => n.getAttribute(attr) === value) ?? null;
  }

  /** Pick a single-select row: set its radio and let the module hear about it. */
  function pickRow(row: StubNode): void {
    const radio = row.querySelector('input') as unknown as { checked: boolean; dispatch: (t: string, e: unknown) => void };
    radio.checked = true;
    radio.dispatch('change', {});
  }

  function byAction(root: StubNode, action: string): StubNode | null {
    return root.querySelectorAll('button[data-elic-action]')
      .find(b => b.getAttribute('data-elic-action') === action) ?? null;
  }

  function labelsOf(nodes: StubNode[], selector: string): string[] {
    return nodes.map(n => n.querySelector(selector)!.textContent);
  }

  test('a pending form leaves ONE row in the record — the form itself is in the drawer', () => {
    const { messages, drawer } = mount();
    const record = messages.querySelector('.entry-elicitation')!;
    assert.ok(record.querySelector('.elic-pending-row'), 'the record says a form is waiting');
    assert.ok(record.querySelector('.elic-open'), '...and offers a way into it');
    assert.strictEqual(record.querySelector('.elic-body'), null, 'the form is NOT drawn in the record');
    assert.strictEqual(drawer.hidden, false, 'the drawer holds it instead');
  });

  test('the drawer pages the questions with tabs, and each custom box stays with its question', () => {
    const { drawer, docListeners } = mount([TWO]);
    const tabs = drawer.querySelectorAll('.elic-tab');
    assert.deepStrictEqual(labelsOf(tabs, '.elic-tab-text'), ['功能位置', '命令范围']);

    const panes = drawer.querySelectorAll('.elic-field');
    // Q1 is a single select: its box waits (hidden) in its own pane until a row is picked, and is
    // then MOVED under that row.
    const q1Box = byAttr(panes[0], 'data-elic-custom', 'question_0_custom')!;
    assert.ok(q1Box, 'the box belongs to Q1');
    assert.strictEqual(q1Box.hidden, true, 'but stays hidden while nothing is picked');
    assert.strictEqual(byAttr(panes[1], 'data-elic-custom', 'question_0_custom'), null,
      'and it is not in Q2');
    // Q2 is a multi: its box stays under the list, always.
    assert.ok(byAttr(panes[1], 'data-elic-custom', 'question_1_custom'), 'Q2 shows its own box');

    assert.strictEqual(panes[0].hidden, false);
    assert.strictEqual(panes[1].hidden, true, 'only the active question is shown');
    dispatchClick(tabs[1], docListeners);
    assert.strictEqual(panes[1].hidden, false);
    assert.strictEqual(panes[0].hidden, true);
  });

  test('a single select is a flat list of title + description rows, plus an Other row', () => {
    const { drawer } = mount();
    const rows = drawer.querySelectorAll('.elic-option-row');
    assert.strictEqual(rows.length, 3, 'two options and a free-form "Other"');

    assert.strictEqual(rows[0].querySelector('.elic-option-label')!.textContent, 'Astro 官方模板',
      'the option title is the row heading');
    assert.strictEqual(rows[0].querySelector('.elic-option-desc')!.textContent, '以官方 blog 模板为底',
      'the description is the sub-heading');
    assert.strictEqual(rows[1].querySelector('.elic-option-desc'), null,
      'an option without a description has no sub-heading');

    assert.ok(rows[2].className.includes('elic-other-row'), 'the free-form answer is a row of its own');
    assert.match(rows[2].querySelector('.elic-option-label')!.textContent!, /Other/);
  });

  test('picking a row unchecks the others, moves the box under it, and Clear undoes all of it', () => {
    const { drawer, docListeners } = mount();
    const rows = drawer.querySelectorAll('.elic-option-row');
    const box = () => byAttr(drawer, 'data-elic-custom', 'question_0_custom')!;

    assert.strictEqual(box().hidden, true, 'the box is parked and hidden before anything is picked');
    pickRow(rows[0]);
    assert.deepStrictEqual(inputsNamed(drawer, 'question_0').map(r => r.checked), [true, false, false]);
    assert.ok(rows[0].contains(box()), 'the box appears UNDER the picked row');
    assert.strictEqual(box().hidden, false);

    // Typing then picking another row keeps the text: the element is MOVED, not rebuilt.
    (box().querySelector('input') as unknown as { value: string }).value = '自己写的答案';
    pickRow(rows[1]);
    assert.deepStrictEqual(inputsNamed(drawer, 'question_0').map(r => r.checked), [false, true, false]);
    assert.ok(rows[1].contains(box()), 'and it moves with the pick');
    assert.strictEqual((box().querySelector('input') as unknown as { value: string }).value, '自己写的答案');

    // Nothing is required, so the pick must be undoable (a dropdown used to offer "Clear").
    const clear = drawer.querySelector('.elic-clear')!;
    assert.strictEqual(clear.hidden, false, 'offered only once there is a pick');
    dispatchClick(clear, docListeners);
    assert.deepStrictEqual(inputsNamed(drawer, 'question_0').map(r => r.checked), [false, false, false]);
    assert.strictEqual(box().hidden, true, 'and the box hides with the answer');
  });

  // [CUSTOM- 那条"替换上面所选"的说明行删了（用户报"描述不对"，而且我们确实改成追加了）：
  // 说明只留在输入框的 tooltip 里，不单占一行。
  test('picking the Other row opens the box under it, explained by a tooltip only (168)', () => {
    const { drawer } = mount();
    const rows = drawer.querySelectorAll('.elic-option-row');
    pickRow(rows[2]);   // Other
    const box = byAttr(drawer, 'data-elic-custom', 'question_0_custom')!;
    assert.ok(rows[2].contains(box), 'the free-form box opens under the Other row');
    assert.strictEqual(box.querySelector('.elic-custom-hint'), null, 'no extra line under the box');
    const input = box.querySelector('input') as StubNode;
    assert.ok(String(input.title || '').length > 0, 'the explanation lives in the tooltip');
  });

  test('the progress line, the tab dots and the unanswered hint all follow the answers', () => {
    const { drawer, docListeners } = mount([TWO]);
    assert.match(drawer.querySelector('.elic-progress')!.textContent!, /Answered 0\/2/);
    assert.match(drawer.querySelector('.elic-submit')!.textContent!, /Submit 0\/2/);
    const panes = drawer.querySelectorAll('.elic-field');
    assert.strictEqual(panes[0].querySelector('.elic-unanswered')!.hidden, false);

    // Tick one box of the multi-select question and let the form re-count itself.
    const boxes = inputsNamed(drawer, 'question_1');
    (boxes[0] as unknown as { checked: boolean }).checked = true;
    dispatchBubbling(boxes[0], 'change');

    assert.match(drawer.querySelector('.elic-submit')!.textContent!, /Submit 1\/2/);
    assert.ok(drawer.querySelectorAll('.elic-tab')[1].className.includes('answered'));
    assert.strictEqual(panes[1].querySelector('.elic-unanswered')!.hidden, true);
    assert.strictEqual(panes[0].querySelector('.elic-unanswered')!.hidden, false, 'Q1 is still open');
    assert.ok(docListeners, 'sanity');
  });

  test('submitting from the drawer posts the collected answers as an accept', () => {
    const { drawer, posted, docListeners } = mount();
    pickRow(drawer.querySelectorAll('.elic-option-row')[0]);
    const custom = byAttr(drawer, 'data-elic-custom', 'question_0_custom')!.querySelector('input') as unknown as { value: string };
    custom.value = ' 我自己的方案 ';

    dispatchClick(drawer.querySelector('.elic-submit')!, docListeners);
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual(posted[0], {
      type: 'elicitationAnswer',
      promptId: 's1:1',
      action: 'accept',
      // [CUSTOM- 追加语义：合成**一个**答案。adapter 是 custom 优先并 return
      // （有它就丢掉所选项），所以那个 custom 字段**不能再单独发**——否则等于替换。
      content: { question_0: 'Astro 官方模板 — 我自己的方案' },
    }, 'the picked option and the note travel as one merged answer');
  });

  test('skip and cancel are decisions, and carry no content', () => {
    for (const [action, expected] of [['skip', 'decline'], ['cancel', 'cancel']] as const) {
      const { drawer, posted, docListeners } = mount();
      dispatchClick(byAction(drawer, action)!, docListeners);
      assert.deepStrictEqual(posted[0], {
        type: 'elicitationAnswer', promptId: 's1:1', action: expected,
      }, `${action} → ${expected}, with no content key`);
    }
  });

  test('collapsing shrinks the drawer to its header, and Escape only ever collapses', () => {
    const { drawer, posted, docListeners } = mount();
    dispatchClick(drawer.querySelector('.elic-toggle')!, docListeners);
    assert.ok(drawer.className.includes('collapsed'));

    for (const fn of docListeners.keydown ?? []) { fn({ key: 'Escape' }); }
    assert.deepStrictEqual(posted, [], 'Escape must never send cancel — that aborts the tool call');
  });

  // [CUSTOM- 收起态保留**完整 tab 条**（用户要求：收起后仍要看得到每一题的标题
  // 与圆点状态，而不是只显示当前那一题）。收起只藏正文与操作栏；点任一 tab 会展开到那一题。
  // （"tab 条真的可见"是 CSS 的事，桩 DOM 量不到 —— 那半由预览探针的 tabsDisplay/panesDisplay 钉住。）
  test('a collapsed drawer keeps every tab, and clicking one expands to it (177)', () => {
    const { NS, drawer, docListeners } = mount([TWO, SINGLE]);
    NS.elicitationView.setCollapsed(true);
    assert.ok(drawer.className.includes('collapsed'), '先确实收起了');

    const tabs = drawer.querySelectorAll('.elic-tab');
    assert.ok(tabs.length > 1, '这个夹具不止一题');
    for (const tab of tabs) {
      assert.ok(tab.querySelector('.elic-tab-dot'), '每一题都带圆点（已答/未答的状态）');
      assert.ok(String(tab.querySelector('.elic-tab-text')!.textContent || '').length > 0,
        '以及标题 —— 收起后要能看出还有哪几题');
    }

    dispatchClick(tabs[1], docListeners);
    assert.ok(!drawer.className.includes('collapsed'), '收起态点 tab 应当展开（否则点了像没反应）');
    const panes = drawer.querySelectorAll('.elic-field');
    assert.strictEqual(panes[1].hidden, false, '并且停在点的那一题');
  });

  test('a settled form is history: no controls, and a click cannot answer it again', () => {
    const { NS, drawer, messages, posted } = mount();
    // The host settles a form by revising the entry — the very path boot handles.
    NS.transcriptView.patch('e0', {
      elicitation: { ...SINGLE, status: 'accepted', summary: 'question_0: Astro 官方模板' },
    });
    NS.elicitationView.sync();

    const record = messages.querySelector('.elic')!;
    assert.strictEqual(record.querySelector('.elic-actions'), null, 'a settled record has no buttons');
    assert.match(record.querySelector('.elic-note')!.textContent!, /Answered/);
    assert.strictEqual(record.querySelector('.elic-pending-row'), null);

    NS.elicitationView.answer(record, 'submit');
    assert.deepStrictEqual(posted, [], 'only a pending form may be answered');
    assert.strictEqual(drawer.hidden, true, 'and the drawer lets go of it');
  });

  test('a deferred form says where to answer it', () => {
    const { NS } = mount();
    const card = NS.elicitationView.render({ ...SINGLE, status: 'deferred' });
    assert.strictEqual(card.querySelector('.elic-actions'), null);
    assert.match(card.querySelector('.elic-note')!.textContent!, /dialog/,
      'a disabled form with no explanation looks broken');
  });

  // [CUSTOM-231 回执卡要**标出所选**：修之前每个选项画出来一模一样，答案只活在底下那行
  // summary 里（得读完一整串 `key: value · …` 才知道选了什么）。
  test('a settled form marks WHICH option was picked (231)', () => {
    const { NS, messages } = mount();
    NS.transcriptView.patch('e0', {
      elicitation: {
        ...SINGLE, status: 'accepted', summary: 'question_0: 使用现成主题',
        answers: { question_0: '使用现成主题' },
      },
    });
    NS.elicitationView.sync();

    const record = messages.querySelector('.elic')!;
    const rows = record.querySelectorAll('.elic-option');
    assert.strictEqual(rows.length, 2, 'every option it offered is still listed');
    assert.ok(!rows[0].className.includes('picked'), 'the one NOT picked stays plain');
    assert.ok(rows[1].className.includes('picked'), 'the picked one is marked');
    assert.match(record.querySelector('.elic-count')!.textContent!, /Answered · 1 question/,
      'the header says how many questions were answered');
    assert.strictEqual(record.querySelector('.elic-fold')!.open, true, 'the receipt starts expanded');
  });

  // [CUSTOM-231 自拟答案（"Other" 里打的字）对不上任何选项 —— 它必须单独有一行，
  // 否则这次回答在卡上就凭空消失了。
  test('a free-form answer gets a marked row of its own (231)', () => {
    const { NS, messages } = mount();
    NS.transcriptView.patch('e0', {
      elicitation: { ...SINGLE, status: 'accepted', answers: { question_0: '我自己写的方案' } },
    });
    NS.elicitationView.sync();
    const rows = messages.querySelector('.elic')!.querySelectorAll('.elic-option');
    assert.strictEqual(rows.length, 3, 'two options + the free-form answer');
    assert.ok(rows[2].className.includes('picked'), 'and it is the marked one');
    assert.strictEqual(rows[2].querySelector('.elic-option-label')!.textContent, '我自己写的方案');
  });

  // [CUSTOM-231 每一种答案形状都要画得出来：多选是数组（逐个标）、文本/数字直接显示、
  // 布尔没勾 = 答案里根本没有这个键 ⇒ 读作 No。修之前非选项字段一律只画一个破折号。
  test('the card renders every answer shape: multi, text, number, boolean (231)', () => {
    const { NS } = mount();
    const card = NS.elicitationView.render({
      promptId: 's1:3', sessionId: 's1', message: 'All shapes', status: 'accepted',
      fields: [
        {
          name: 'q_multi', kind: 'multi', title: 'Multi',
          options: [{ value: 'a', title: 'A' }, { value: 'b', title: 'B' }, { value: 'c', title: 'C' }],
        },
        { name: 'q_text', kind: 'text', title: 'Text' },
        { name: 'q_num', kind: 'number', title: 'Num' },
        { name: 'q_bool', kind: 'boolean', title: 'Bool' },
      ],
      answers: { q_multi: ['a', 'c'], q_text: 'typed', q_num: 7, q_bool: true },
    });
    const picked = card.querySelectorAll('.elic-option').filter((r: StubNode) => r.className.includes('picked'));
    assert.deepStrictEqual(picked.map((r: StubNode) => r.querySelector('.elic-option-label')!.textContent), ['A', 'C']);
    const answers = card.querySelectorAll('.elic-answer').map((n: StubNode) => n.textContent);
    assert.deepStrictEqual(answers, ['typed', '7', 'Yes']);
  });

  // [CUSTOM-231 选项预览（对齐 Claude Code）：单选 + 至少一个选项带 preview 才有 pane；
  // 内容是「高亮行」的 preview（默认第一项，悬停 / 键盘焦点切换），没有 preview 的行给一句说明。
  const WITH_PREVIEW = {
    ...SINGLE,
    fields: [
      {
        name: 'question_0', kind: 'select', title: '基础方案',
        options: [
          { value: 'a', title: 'A', preview: 'n=1\n[ V ]' },
          { value: 'b', title: 'B', preview: 'n=2\n[ VA ]' },
        ],
      },
      { name: 'question_0_custom', kind: 'text', title: 'Other', customFor: 'question_0' },
    ],
  };

  test('a single-select question with previews gets one pane that follows the highlight (231)', () => {
    const { drawer } = mount([WITH_PREVIEW]);
    assert.strictEqual(drawer.querySelectorAll('.elic-preview').length, 0,
      'no inline preview blocks any more');
    const pane = drawer.querySelector('.elic-preview-pane');
    assert.ok(pane, 'single-select + preview ⇒ a pane');
    const caption = pane!.querySelector('.elic-preview-caption')!;
    const body = pane!.querySelector('.elic-preview-body')!;
    assert.strictEqual(caption.textContent, 'A', 'defaults to the first option');
    assert.strictEqual(body.textContent, 'n=1\n[ V ]', 'the text is kept verbatim');

    const rows = drawer.querySelectorAll('.elic-option-row');
    rows[1].dispatch('mouseenter', {});
    assert.strictEqual(caption.textContent, 'B', 'hovering a row switches the pane');
    assert.strictEqual(body.textContent, 'n=2\n[ VA ]');

    rows[0].dispatch('focusin', {});
    assert.strictEqual(caption.textContent, 'A', 'keyboard focus switches it too');

    const other = drawer.querySelector('.elic-other-row')!;
    other.dispatch('mouseenter', {});
    assert.strictEqual(caption.textContent, 'Other');
    assert.ok(String(body.textContent).includes('No preview'), 'the Other row has no preview');

    // Picking does not dim or remove the pane: it keeps following the highlight.
    pickRow(rows[1]);
    rows[0].dispatch('mouseenter', {});
    assert.strictEqual(caption.textContent, 'A');
  });

  test('no pane for multi-select or for a question without previews (231)', () => {
    const multi = {
      ...SINGLE,
      fields: [{
        name: 'q_multi', kind: 'multi', title: '多选',
        options: [
          { value: 'a', title: 'A', preview: 'n=1' },
          { value: 'b', title: 'B', preview: 'n=2' },
        ],
      }],
    };
    const plain = {
      ...SINGLE,
      fields: [{
        name: 'q_plain', kind: 'select', title: '无预览',
        options: [{ value: 'a', title: 'A' }, { value: 'b', title: 'B' }],
      }],
    };
    for (const state of [multi, plain]) {
      const { drawer } = mount([state]);
      assert.strictEqual(drawer.querySelectorAll('.elic-preview-pane').length, 0,
        'no pane without single-select previews');
      assert.strictEqual(drawer.querySelectorAll('.elic-preview').length, 0,
        'and no inline blocks either');
    }
  });

  test('a form belonging to another session is not shown here', () => {
    // The record remembers the form; the drawer only shows it for the session it belongs to
    // (user report 2026-10-01: the drawer stayed visible after switching sessions).
    const { NS, drawer } = mount([SINGLE]);
    NS.elicitationView.setSession('s1');
    NS.elicitationView.sync();
    assert.strictEqual(drawer.hidden, false, 'its own session shows it');

    NS.elicitationView.setSession('s2');
    NS.elicitationView.sync();
    assert.strictEqual(drawer.hidden, true, 'another session must not');

    NS.elicitationView.setSession('s1');
    NS.elicitationView.sync();
    assert.strictEqual(drawer.hidden, false, 'and switching back brings it back');
  });

  // [CUSTOM- 收起态属于**那张表单**（dismissed 按 promptId 记），不该跟着抽屉
  // 走到下一张表单上：用户从没对新表单按下过那个按钮，它却一冒出来就是收起的。
  test('a form replacing a collapsed one starts expanded (166)', () => {
    const { NS, drawer } = mount([TWO, SINGLE]);
    NS.elicitationView.setCollapsed(true);
    assert.ok(drawer.className.includes('collapsed'), 'the first form is pushed aside');

    // The first form settles (submitted) — the drawer moves on to the second one.
    NS.transcriptView.patch('e0', { elicitation: { ...TWO, status: 'accepted' } });
    NS.elicitationView.sync();
    assert.ok(!drawer.className.includes('collapsed'),
      'a form the user never collapsed must not inherit the collapsed state of the previous one');
  });

  // [CUSTOM- 用户四条：追加语义 / 提示改 tooltip / 可取消选择 / 多选逐项补充框。
  test('every option keeps its description, for select and multi (168)', () => {
    const single = mount([SINGLE]);
    const selectDescs = single.drawer.querySelectorAll('.elic-option-desc').map(n => n.textContent);
    assert.ok(selectDescs.some(t => t.indexOf('以官方 blog 模板为底') >= 0),
      'select options show their explanation, got: ' + selectDescs.join(' | '));
    const multi = mount([TWO]);
    const panes = multi.drawer.querySelectorAll('.elic-field');
    const multiDescs = panes[1].querySelectorAll('.elic-option-desc').map(n => n.textContent);
    assert.ok(multiDescs.some(t => t.indexOf('新建文章') >= 0),
      'multi options show theirs too, got: ' + multiDescs.join(' | '));
  });

  test('a note on one multi option is appended to THAT option (168)', () => {
    const { NS, drawer, posted, docListeners } = mount([TWO]);
    const boxes = inputsNamed(drawer, 'question_1');
    for (const box of [boxes[0], boxes[1]]) {
      (box as unknown as { checked: boolean }).checked = true;
      dispatchBubbling(box, 'change');
    }
    const row = boxes[0].closest('.elic-option-row')!;
    const noteInput = row.querySelector('.elic-note-box')!.querySelector('input') as unknown as { value: string };
    noteInput.value = '补充说明';
    // 161: Submit 只在最后一题那一页可点 —— 多选题正是第二题（tab 1）。
    NS.elicitationView.selectTab(1);

    dispatchClick(byAction(drawer, 'submit')!, docListeners);
    const content = (posted[0] as { content: { question_1: string[] } }).content;
    assert.strictEqual(content.question_1.length, 2, 'both picked options travel');
    assert.ok(content.question_1.indexOf('new — 补充说明') >= 0,
      'the noted option reads "option — note", got: ' + content.question_1.join(' | '));
    assert.strictEqual(content.question_1.filter(t => t.indexOf('—') >= 0).length, 1,
      'only the option that was annotated is merged');
  });

  // [CUSTOM- 单选回归**原生 radio 交互**：再点一次已选中的行**不取消**。
  // 168 曾加过"再点一次取消"（当时那是唯一的清除入口）；174 起清除只走底部的 `Clear answer` ——
  // 一个按钮做这件事比"再点同一行"可预期得多，也不再让"手抖点两下"静默丢掉选择。
  test('a second click on the picked row keeps it picked (native radio, 174)', () => {
    const { drawer, posted, docListeners } = mount();
    const radio = inputsNamed(drawer, 'question_0')[0];
    pickRow(drawer.querySelectorAll('.elic-option-row')[0]);
    assert.strictEqual((radio as unknown as { checked: boolean }).checked, true, 'picked');

    // A second click on the same row: the browser sets checked first, then dispatches click.
    // 这正是 168 那条判据依赖的时序 —— 现在它必须**什么都不做**。
    dispatchBubbling(radio, 'click');
    assert.strictEqual((radio as unknown as { checked: boolean }).checked, true,
      '再点一次必须保持选中（原生 radio 行为）');
    assert.match(drawer.querySelector('.elic-progress')!.textContent!, /Answered 1\/1/);

    dispatchClick(drawer.querySelector('.elic-submit')!, docListeners);
    assert.strictEqual(posted.length, 1);
    assert.deepStrictEqual((posted[0] as { content?: unknown }).content,
      { question_0: 'Astro 官方模板' }, '提交的是那个仍然选中的选项');
  });

  // 未答不阻塞提交（adapter 的 schema 什么都不 required，空 content 也接受 —— 已实测）：
  // 174 之后"未答"就是**根本不点**，不再需要"先点再取消"那条路。
  test('an unanswered question does not block Submit (174)', () => {
    const { drawer, posted, docListeners } = mount();
    dispatchClick(drawer.querySelector('.elic-submit')!, docListeners);
    assert.strictEqual(posted.length, 1, 'an unanswered question does not block Submit');
    assert.deepStrictEqual((posted[0] as { content?: unknown }).content, {});
  });

  test('with no drawer in the page the module still renders records (stub-DOM safety)', () => {
    // #elicDrawer is absent whenever a test loads the client without it — the record path
    // must not depend on the drawer existing.
    const { NS } = loadClient();
    const card = NS.elicitationView.render(SINGLE);
    assert.ok(card.querySelector('.elic-pending-row'));
    NS.elicitationView.init();
    NS.elicitationView.sync();
    assert.ok(true, 'init/sync tolerate a missing container');
  });

  // [CUSTOM- 多题时 Submit 只在**最后一题**那一页可点（用户要求防误提交：
  // 翻页看看后面还有没有时，第一页的提交按钮就在手边，很容易顺手点掉）。
  test('Submit waits for the last question (161)', () => {
    const { drawer, posted, docListeners } = mount([TWO]);
    const tabs = drawer.querySelectorAll('.elic-tab');
    assert.ok(tabs.length > 1, 'this fixture has more than one question');

    const submit = byAction(drawer, 'submit')!;
    assert.strictEqual(submit.disabled, true, 'on the first question the submit button is not live');
    assert.ok(String(submit.title || '').length > 0, 'and it says why (a disabled button with no reason is a riddle)');
    dispatchClick(submit, docListeners);
    assert.deepStrictEqual(posted, [], 'clicking it there must not answer');

    dispatchClick(tabs[tabs.length - 1], docListeners);
    assert.strictEqual(byAction(drawer, 'submit')!.disabled, false, 'on the LAST question it is live');

    dispatchClick(tabs[0], docListeners);
    assert.strictEqual(byAction(drawer, 'submit')!.disabled, true, 'and going back disarms it again');
  });

  test('a single-question form submits from its only page (161)', () => {
    const { drawer } = mount([SINGLE]);
    const submit = byAction(drawer, 'submit')!;
    assert.strictEqual(submit.disabled, false, 'there is no "last question" to wait for');

    // …and Skip/Cancel are escape hatches, live on every page.
    assert.strictEqual(byAction(drawer, 'skip')!.disabled, false);
    assert.strictEqual(byAction(drawer, 'cancel')!.disabled, false);
  });

  // [CUSTOM- 当前页是**每张表单自己的**，不是全局的一个数字。
  //
  // 用户报"弹出选项面板，有时候会默认聚焦到最后一个选项 tab"。根因：页号是模块级的一个数字，
  // 而 161 的"夹回最后一页"是相对**当前表单**的题数做的 —— 上一张停在第 4 题（3）、新的一张只有
  // 2 题，夹回就把它落成最后一页。166 已经为 `collapsed` 踩过同一个坑（见 pitfalls #38）。
  const FOUR = {
    promptId: 's1:9',
    sessionId: 's1',
    message: '四道题',
    status: 'pending',
    fields: [0, 1, 2, 3].map(i => ({
      name: 'q' + i, kind: 'select', title: 'Q' + i,
      options: [{ value: 'v' + i, title: 'V' + i }],
    })),
  };

  /** Which page the drawer is showing (the tab carrying `.active`). */
  function activeTabOf(drawer: StubNode): number {
    return drawer.querySelectorAll('.elic-tab')
      .findIndex(t => String(t.className).split(/\s+/).includes('active'));
  }

  test('a form opens on its FIRST page, whatever page the previous one was left on (188)', () => {
    const { NS, drawer } = mount([FOUR, TWO]);
    assert.strictEqual(activeTabOf(drawer), 0, 'the first form starts at its first question');

    NS.elicitationView.selectTab(3);
    assert.strictEqual(activeTabOf(drawer), 3, 'the user paged to the last question');

    NS.elicitationView.open(TWO.promptId);
    assert.strictEqual(activeTabOf(drawer), 0,
      'the next form must start at ITS first question, not inherit the previous one\'s page');
    assert.strictEqual(drawer.querySelectorAll('.elic-field')[0].hidden, false,
      'and the first pane is the one on screen');
  });

  test('each form keeps its own page when you go back to it (188)', () => {
    const { NS, drawer } = mount([FOUR, TWO]);
    NS.elicitationView.selectTab(3);
    NS.elicitationView.open(TWO.promptId);
    assert.strictEqual(activeTabOf(drawer), 0);

    NS.elicitationView.open(FOUR.promptId);
    assert.strictEqual(activeTabOf(drawer), 3, 'per form, not one number for the whole panel');
  });

  // [CUSTOM- 打字时**不许搬动**那个框。
  //
  // 用户报："在附加内容输入框（以及 Other 里的自定义输入框）输入内容时，每输入一个字符就会
  // 失去焦点"。根因：`placeCustomBoxes` 每次 refresh 都 `host.appendChild(box)` ——
  // appendChild 的语义是**先摘下来再插回去**，而"摘"会让里面的输入框失焦。实测（真 Chromium，
  // preview-records.mjs 的 #elicfocusprobe）：把已聚焦节点的祖先 appendChild 到**同一个**父级，
  // 焦点照样掉（`focusAfterSameParentMove: false`）。而 refresh 每个 'input' 事件都来一次。
  //
  // 桩 DOM 建不了"焦点"，但能建"搬动"（appendChild 在这里就是移动语义，pitfall #41）——
  // 所以钉住的判据是**搬没搬**，那正是浏览器里会失焦的那件事。
  test('typing in the custom box does not re-append it (the move is what blurs it) (189)', () => {
    const { drawer } = mount([SINGLE]);
    // 选中一行 ⇒ 题目级的 Other 框被移进那一行：这是**唯一一次**合法的搬动。
    const row = drawer.querySelectorAll('.elic-option-row')[0];
    pickRow(row);
    const box = byAttr(drawer, 'data-elic-custom', 'question_0_custom')!;
    assert.strictEqual(box.parentNode, row, 'the box lives in the picked row');

    // 之后每一次 refresh（每个字符都会触发一次）都不许再搬它。
    const moves: StubNode[] = [];
    const realAppend = row.appendChild.bind(row) as (child: StubNode) => StubNode;
    (row as unknown as { appendChild: (child: StubNode) => StubNode }).appendChild =
      (child: StubNode) => { moves.push(child); return realAppend(child); };

    const input = box.querySelector('input')!;
    input.value = '写点东西';
    dispatchBubbling(input, 'input');
    dispatchBubbling(input, 'input');
    assert.deepStrictEqual(moves, [],
      're-appending an already-placed box is exactly what drops the focus in a real browser');
    assert.strictEqual(box.parentNode, row, 'and it stays where the user is typing');
  });
});


// [CUSTOM- 权限请求的客户端逻辑：记录行 + 悬浮抽屉。
// 与表单（152）**逐条同构**：pending 时记录里只留一行（⏳ + 标题 + Review），作答按钮在输入框
// 上方的抽屉里；显示由记录驱动（sync），结算 / 切会话都靠对账。不同的一条：两个抽屉可以**同时**
// 存在（同一会话先来表单又来权限），所以各有自己的容器与高度变量。
suite('chat client logic: permission record + drawer (stub DOM, )', () => {
  function perm(promptId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      promptId,
      sessionId: 's1',
      toolCallId: 't-' + promptId,
      title: 'cd /repo && npm test',
      kind: 'execute',
      status: 'pending',
      options: [
        { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
        { optionId: 'reject', name: 'No', kind: 'reject_once' },
      ],
      ...overrides,
    };
  }

  /** The stub's selector support is deliberately minimal — value lookups filter here. */
  function byAttr(root: StubNode, attr: string, value: string): StubNode | null {
    return root.querySelectorAll(`[${attr}]`).find(n => n.getAttribute(attr) === value) ?? null;
  }

  function mount(states = [perm('p1')]) {
    const messages = new StubNode('div');
    const drawer = new StubNode('div');
    drawer.className = 'perm-drawer';
    drawer.hidden = true;
    const { NS, doc, docListeners } = loadClient({ permDrawer: drawer, messages });
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.postForSession = (m: Record<string, unknown>) => { posted.push(m); };
    // The real delegated click path (boot installs it on body): that is what carries
    // data-perm-option from a click to permissionView.answer, including the drawer lookup.
    NS.links.installDelegatedHandlers(doc.body);
    doc.body.appendChild(drawer);
    NS.transcriptView.init(messages);
    NS.transcriptView.hydrate({
      sessionId: 's1',
      entries: states.map((permission, index) => ({ id: 'e' + index, kind: 'permission', at: index, permission })),
    });
    NS.permissionDrawer.init();
    NS.permissionDrawer.setSession('s1');
    NS.permissionDrawer.sync();
    return { NS, drawer, messages, posted, docListeners, doc };
  }

  test('a pending prompt leaves ONE row in the record — the buttons are in the drawer', () => {
    const { messages, drawer } = mount();
    const record = messages.querySelector('.entry-permission')!;
    assert.ok(record.querySelector('.perm-pending-row'), 'the record says something is waiting');
    assert.ok(record.querySelector('.perm-open'), '...and offers a way into it');
    assert.strictEqual(record.querySelector('.perm-btn'), null,
      'the buttons are NOT drawn in the record — they would push the conversation around');
    assert.strictEqual(drawer.hidden, false, 'the drawer holds them instead');
    assert.strictEqual(drawer.querySelectorAll('.perm-btn').length, 2, 'one button per option');
  });

  test('clicking an option answers once and disables the buttons until the host replies', () => {
    const { drawer, posted, docListeners } = mount();
    const allow = byAttr(drawer, 'data-perm-option', 'allow-once');
    assert.ok(allow, 'the allow button is there');

    dispatchClick(allow!, docListeners);
    assert.deepStrictEqual(posted, [{ type: 'permissionAnswer', promptId: 'p1', optionId: 'allow-once' }],
      'the answer carries the prompt id and the option id — session stamping is postForSession\'s job');

    // A second click before the host answers must not send a duplicate (the bridge is
    // idempotent, but the UI should not look like nothing happened either).
    const reject = byAttr(drawer, 'data-perm-option', 'reject')!;
    assert.strictEqual(reject.disabled, true, 'every button for that prompt is disabled while sending');
    dispatchClick(reject, docListeners);
    assert.strictEqual(posted.length, 1, 'exactly one answer');
  });

  test('a settled prompt closes the drawer and leaves a read-only card behind', () => {
    const { NS, drawer, messages } = mount();
    NS.transcriptView.patch('e0', { permission: perm('p1', { status: 'selected', selectedOptionId: 'allow-once' }) });
    NS.permissionDrawer.sync();

    assert.strictEqual(drawer.hidden, true, 'nothing is waiting any more');
    const record = messages.querySelector('.entry-permission')!;
    assert.strictEqual(record.querySelector('.perm-btn'), null, 'no buttons on history');
    assert.ok(record.querySelector('.perm-note')!.textContent.includes('Allowed'), 'the outcome is recorded');
  });

  test('a deferred prompt closes the drawer too — the dialog owns it now', () => {
    const { NS, drawer, messages } = mount();
    NS.transcriptView.patch('e0', { permission: perm('p1', { status: 'deferred' }) });
    NS.permissionDrawer.sync();

    assert.strictEqual(drawer.hidden, true, 'a second answer path would race the QuickPick');
    assert.ok(messages.querySelector('.entry-permission')!.textContent.includes('dialog'),
      'and the record says where it went');
  });

  test('a prompt belonging to another session never opens the drawer', () => {
    const { NS, drawer } = mount([perm('p1', { sessionId: 's2' })]);
    assert.strictEqual(drawer.hidden, true, 'this panel is on s1 — that request is not ours to answer here');
    // ...and it comes back when the user switches to it (the record is what remembers).
    NS.permissionDrawer.setSession('s2');
    NS.permissionDrawer.sync();
    assert.strictEqual(drawer.hidden, false);
  });

  test('two pending prompts: the row\'s Review opens the one it points at', () => {
    const { drawer, messages, docListeners } = mount([perm('p1'), perm('p2', { title: 'rm -rf build' })]);
    assert.ok(byAttr(drawer, 'data-perm-id', 'p1'), 'the first one is shown by default');

    const rows = messages.querySelectorAll('.entry-permission');
    const openSecond = byAttr(rows[1], 'data-perm-open', 'p2');
    assert.ok(openSecond, 'the second row has its own Review button');
    dispatchClick(openSecond!, docListeners);
    assert.ok(byAttr(drawer, 'data-perm-id', 'p2'), 'and it brings THAT prompt into the drawer');
    assert.ok(drawer.textContent!.includes('rm -rf build'), 'with its own title');
  });
});

// [CUSTOM- 连接状态卡（client/stateCard.ts）。
//
// 这里钉的是**相位机与它发出的消息**：什么时候显示什么、什么时候发 connectAgent、
// 什么时候**不**发。布局（居中、窄侧边栏下会不会撑破容器）不在这里测 —— 那要真 Chromium，
// 见 scripts/preview-records.mjs 的 #empty / #connecting / #ready / #narrow。
suite('chat client logic: connect card (stub DOM, )', () => {
  function cardWith(options: { autoConnect?: boolean } = {}) {
    const els: Record<string, StubNode> = {
      stateCard: new StubNode('div'),
      stateBusy: new StubNode('span'),
      stateTitle: new StubNode('p'),
      stateHint: new StubNode('p'),
      stateError: new StubNode('p'),
      stateActions: new StubNode('div'),
      emptyConnect: new StubNode('button'),
      autoConnectRow: new StubNode('label'),
      autoConnectToggle: new StubNode('input'),
    };
    const harness = loadClient(els);
    const { NS, doc, docListeners, timers } = harness;
    NS.stateCard.init();
    if (options.autoConnect) { NS.stateCard.setAutoConnect(true); }
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    return { NS, els, posted, doc, docListeners, timers };
  }

  /** Fire a non-click event — the switch is a checkbox, so it reports 'change'. */
  function fire(target: StubNode, type: string): void {
    target.dispatch(type, {
      target,
      preventDefault: () => { /* nothing to cancel */ },
      stopPropagation: () => { /* the stub has no ancestors here */ },
    });
  }

  const withDelay = (timers: Array<{ fn: () => void; delay: number }>, delay: number) =>
    timers.filter(t => t.delay === delay);

  test('the offline card names the agent and offers the button', () => {
    const { NS, els } = cardWith();
    // 真实面板在收到 boot 之前显示的是 "Starting VAC…" 占位；这条测的是 boot 之后。
    NS.stateCard.noteBoot({ agentConnected: false, autoConnect: false, focused: false });
    assert.strictEqual(NS.stateCard.phase(), 'disconnected');
    assert.strictEqual(els.stateTitle.textContent, 'Claude Code');
    assert.strictEqual(els.emptyConnect.disabled, false);
    assert.strictEqual(els.stateBusy.hidden, true, 'no spinner while idle');
    assert.strictEqual(els.stateError.hidden, true);
    assert.strictEqual(els.stateActions.hidden, false, 'the button is on offer');
    assert.strictEqual(els.autoConnectRow.hidden, false, 'the switch is where you would look for it');
  });

  test('the card uses the host-provided agent name (Codex, not Claude)', () => {
    const { NS, els } = cardWith();
    NS.stateCard.noteBoot({
      agentConnected: false, agentLabel: 'Codex CLI', autoConnect: false, focused: false,
    });
    assert.strictEqual(els.stateTitle.textContent, 'Codex CLI');
    assert.strictEqual(els.emptyConnect.textContent, 'Connect Codex CLI');

    NS.stateCard.onConnection({ type: 'connection', state: 'connecting', agentLabel: 'Codex CLI' });
    assert.strictEqual(els.stateTitle.textContent, 'Connecting to Codex CLI…');

    NS.stateCard.onConnection({ type: 'connection', state: 'connected', agentLabel: 'Codex CLI' });
    assert.strictEqual(els.stateTitle.textContent, 'Codex CLI is ready');
  });

  test('before the first host message the card says it is loading', () => {
    const { NS, els } = cardWith();
    assert.strictEqual(NS.stateCard.phase(), 'booting');
    assert.strictEqual(els.stateTitle.textContent, 'Starting VAC…');
    assert.strictEqual(els.stateHint.textContent, 'Loading the chat panel…');
  });

  test('the button asks the host and opens no draft of its own', () => {
    const { NS, els, posted, docListeners } = cardWith();
    // The draft is boot's job now (it opens one when the connection lands). A card that
    // opened one here would put the panel on a draft page while still disconnected —
    // and the composer is disabled until a session or a draft exists, so the user would
    // be looking at a page they cannot type into.
    let started = 0;
    NS.draft = { start: () => { started++; } };
    dispatchClick(els.emptyConnect, docListeners);
    assert.deepStrictEqual(posted, [{ type: 'connectAgent' }]);
    assert.strictEqual(started, 0, 'the card must not open a draft itself');
  });

  test('a second click while connecting is not a second request', () => {
    const { NS, els, posted, docListeners } = cardWith();
    dispatchClick(els.emptyConnect, docListeners);
    assert.strictEqual(NS.stateCard.phase(), 'connecting');
    assert.strictEqual(els.emptyConnect.disabled, true, 'the button is the anti-double-click gate');
    dispatchClick(els.emptyConnect, docListeners);
    assert.strictEqual(posted.length, 1, 'still exactly one request');
  });

  test('a connect started on the other surface shows up here too', () => {
    const { NS, els } = cardWith();
    NS.stateCard.onConnection({ type: 'connection', state: 'connecting' });
    assert.strictEqual(NS.stateCard.phase(), 'connecting');
    assert.strictEqual(els.stateBusy.hidden, false);
    assert.strictEqual(els.emptyConnect.disabled, true);
    assert.strictEqual(els.stateTitle.textContent, 'Connecting to Claude Code…');
  });

  test('connected swaps to the guidance phase and retires the button', () => {
    const { NS, els } = cardWith();
    NS.stateCard.onConnection({ type: 'connection', state: 'connected' });
    assert.strictEqual(NS.stateCard.phase(), 'ready');
    assert.strictEqual(els.stateActions.hidden, true);
    assert.strictEqual(els.stateBusy.hidden, true);
    assert.strictEqual(els.stateTitle.textContent, 'Claude Code is ready');
    // [CUSTOM- Connected means the card is a "go type below" sign, not a
    // settings form: the switch belongs to the state where it can still do something.
    assert.strictEqual(els.autoConnectRow.hidden, true, 'no setting to fiddle with once connected');
  });

  // [CUSTOM- 2026-12-02 用户报：点 "Restore N sessions" 后、会话还没恢复完时卡片写着
  // "X is ready"，看起来像已经恢复好了。恢复中必须是一个独立的等待相位。
  test('restoring keeps the ready sign away until the host reports the end', () => {
    const { NS, els } = cardWith();
    NS.stateCard.noteBoot({ agentConnected: true, autoConnect: false, focused: false });
    NS.stateCard.setRestore({
      sessions: [{ sessionId: 's-1', agentName: 'Claude Code', title: 'Old chat' }],
      pref: 'ask',
      askable: false,
    });
    NS.stateCard.setRestoring(true);

    assert.strictEqual(NS.stateCard.phase(), 'restoring');
    assert.strictEqual(els.stateTitle.textContent, 'Restoring 1 session…');
    assert.strictEqual(els.stateHint.textContent, 'Bringing back the sessions from your last window.');
    assert.strictEqual(els.stateBusy.hidden, false, 'spinner while restoring');
    assert.strictEqual(els.stateActions.hidden, true);
    assert.strictEqual(els.autoConnectRow.hidden, true);

    NS.stateCard.setRestoring(false);
    assert.strictEqual(NS.stateCard.phase(), 'ready', 'the host said it is done');
  });

  test('the switch stays put while connecting', () => {
    // The one state where the user may well want to turn auto-connect OFF is the one
    // where the agent is being slow — hiding the switch there would be the wrong half.
    const { NS, els } = cardWith();
    NS.stateCard.beginConnect(false);
    assert.strictEqual(els.autoConnectRow.hidden, false);
  });

  test('a failed connect reports it and re-arms the button', () => {
    const { NS, els } = cardWith();
    NS.stateCard.beginConnect(false);
    NS.stateCard.onConnection({ type: 'connection', state: 'failed', message: 'boom' });
    assert.strictEqual(NS.stateCard.phase(), 'disconnected');
    assert.strictEqual(NS.stateCard.isConnecting(), false);
    assert.strictEqual(els.emptyConnect.disabled, false, 'the user can try again');
    assert.strictEqual(els.stateError.hidden, false);
    assert.strictEqual(els.stateError.textContent, 'boom');
  });

  test('a slow start loosens the button instead of claiming failure', () => {
    const { NS, els, timers } = cardWith();
    NS.stateCard.beginConnect(false);
    const watch = withDelay(timers, 45000);
    assert.strictEqual(watch.length, 1);
    watch[0].fn();
    // npx downloading for minutes is not an error: saying "failed" would be a lie the
    // user acts on. The button comes back so they CAN retry, and the text says why.
    assert.strictEqual(NS.stateCard.isConnecting(), false);
    assert.strictEqual(els.emptyConnect.disabled, false);
    assert.ok(els.stateError.textContent.startsWith('Still starting'), els.stateError.textContent);
  });

  test('the switch persists through the host and follows it back', () => {
    const { NS, els, posted } = cardWith();
    els.autoConnectToggle.checked = true;
    fire(els.autoConnectToggle, 'change');
    assert.deepStrictEqual(posted, [{ type: 'setAutoConnect', value: true }]);
    // The host echoes the value the SETTING holds — including when the write failed, which
    // is why the checkbox listens instead of assuming its own optimism was right.
    NS.stateCard.setAutoConnect(false);
    assert.strictEqual(els.autoConnectToggle.checked, false);
  });

  test('auto-connect connects as soon as the panel opens (no delay)', () => {
    const { NS, posted } = cardWith();
    NS.stateCard.noteBoot({ agentConnected: false, autoConnect: true, focused: false });
    assert.deepStrictEqual(posted, [{ type: 'connectAgent' }]);
  });

  test('boot is delivered twice per document, and only connects once', () => {
    const { NS, posted } = cardWith();
    NS.stateCard.noteBoot({ agentConnected: false, autoConnect: true, focused: false });
    NS.stateCard.noteBoot({ agentConnected: false, autoConnect: true, focused: false });
    assert.strictEqual(posted.length, 1, 'the second boot must not start a second connection');
  });

  test('auto-connect stays out of the way when it should', () => {
    for (const boot of [
      { agentConnected: false, autoConnect: false, focused: false },
      { agentConnected: true, autoConnect: true, focused: false },
      { agentConnected: false, autoConnect: true, focused: true },
    ]) {
      const { NS, posted } = cardWith();
      NS.stateCard.noteBoot(boot);
      assert.strictEqual(posted.length, 0, JSON.stringify(boot));
    }
  });

  test('a user who can already type is not interrupted', () => {
    const { NS, posted } = cardWith();
    // Another surface opened a draft: the composer is composable, so connecting now
    // would be answering a question nobody asked. isComposable is the DIRECT signal
    // for that (pitfall #25: never a proxy).
    NS.composer.isComposable = () => true;
    NS.stateCard.noteBoot({ agentConnected: false, autoConnect: true, focused: false });
    assert.strictEqual(posted.length, 0);
  });

  test('the host saying "connected" ends the connecting phase', () => {
    const { NS } = cardWith();
    NS.stateCard.beginConnect(false);
    NS.stateCard.setConnected(true);
    assert.strictEqual(NS.stateCard.isConnecting(), false);
    assert.strictEqual(NS.stateCard.phase(), 'ready');
  });

  test('the phase is published on the body, so CSS can key off it', () => {
    // [CUSTOM- The header's Times button is hidden while there is nothing to
    // put a time on; that rule lives in CSS, and this attribute is what it reads. Putting
    // it on the body (rather than letting each button watch the phase) also covers the
    // `connecting` phase a local click starts, which never reaches the host.
    const { NS, doc } = cardWith();
    NS.stateCard.noteBoot({ agentConnected: false, autoConnect: false, focused: false });
    assert.strictEqual(doc.body.getAttribute('data-phase'), 'disconnected');
    NS.stateCard.beginConnect(false);
    assert.strictEqual(doc.body.getAttribute('data-phase'), 'connecting');
    NS.stateCard.onConnection({ type: 'connection', state: 'connected' });
    assert.strictEqual(doc.body.getAttribute('data-phase'), 'ready');
  });

  test("a '+' pressed offline is remembered exactly once", () => {
    const { NS } = cardWith();
    NS.stateCard.beginConnect(true);
    assert.strictEqual(NS.stateCard.takeDraftIntent(), true);
    assert.strictEqual(NS.stateCard.takeDraftIntent(), false, 'consumed, not sticky');
  });

  // [CUSTOM- 卡在连接界面时，卡片要说得出"为什么在等"。
  //
  // 用户报"一直卡在连接界面"。日志里原因是 npx 在下载新版本适配器（`will be installed: …`），
  // 而那几行只进了日志 —— 卡片上永远只有一句 "Connecting…"，用户无从判断是在下载还是死了。
  // 现在 agent 的 stderr 会逐行下来，连接中就用它代替那句套话。
  test('the connecting card shows the agent stderr line instead of the canned sentence (194)', () => {
    const { NS, els } = cardWith();
    NS.stateCard.onConnection({ type: 'connection', state: 'connecting' });
    const canned = String(els.stateHint.textContent);
    assert.ok(canned.length > 0, 'a canned hint while connecting');

    NS.stateCard.onConnection({
      state: 'connecting',
      detail: 'npm warn exec The following package was not found and will be installed: @agentclientprotocol/claude-agent-acp@0.86.0',
    });
    assert.match(String(els.stateHint.textContent), /will be installed/,
      'the real reason replaces the canned sentence');

    // 相位本身那条（没有 detail）表示"新一轮连接"⇒ 上一轮的残留要清掉。
    NS.stateCard.onConnection({ type: 'connection', state: 'connecting' });
    assert.strictEqual(String(els.stateHint.textContent), canned, 'a phase-only update clears it');

    // 连上之后不再显示它（那时 stderr 是噪声，宿主也停止转发了）。
    NS.stateCard.onConnection({
      state: 'connecting', detail: 'some later warning',
    });
    NS.stateCard.onConnection({ type: 'connection', state: 'connected' });
    assert.ok(!String(els.stateHint.textContent).includes('later warning'), 'cleared once connected');
  });

  // [CUSTOM- 草稿页的首条消息：建会话要等**十几秒**（真机：agent 侧 sdk-initialize
  // 那一步 0.7s/11.1s/13.2s），这段时间卡片必须说出来 —— 否则屏幕上没有任何一处显示"已经在建了"
  // （用户报"发出第一条消息后要等很久，消息区才有反应"）。
  test('the creating card says so, and its stopwatch really counts (195)', () => {
    const { NS, els } = cardWith();
    NS.stateCard.setConnected(true);
    assert.strictEqual(NS.stateCard.phase(), 'ready');

    const realNow = Date.now;
    try {
      let now = 1_000_000;
      Date.now = () => now;
      NS.stateCard.beginCreating();
      assert.strictEqual(NS.stateCard.phase(), 'creating');
      assert.match(String(els.stateTitle.textContent), /Creating this session/);
      assert.match(String(els.stateHint.textContent), /waits for it/);
      assert.strictEqual(els.stateBusy.hidden, false, 'a spinner while the session is made');
      assert.strictEqual(els.stateCard.getAttribute('aria-busy'), 'true');
      assert.strictEqual(els.stateActions.hidden, true, 'no Connect button on offer here');
      assert.strictEqual(els.autoConnectRow.hidden, true);

      // 秒表：这条同时钉住 startTick 的写入顺序（原来 connectStartedAt 当场被 stopTick 抹掉，
      // 于是 194 那个秒表一次都没显示过数字）。
      now += 13_000;
      NS.stateCard.beginCreating();   // 幂等：重试之外不该重启秒表
      assert.match(String(els.stateHint.textContent), /13s/, 'the elapsed seconds are on screen');
    } finally {
      Date.now = realNow;
    }

    // 收尾在 boot：resolveDraft（成功）/ failDraft（失败）。两条路都必须把相位复位 ——
    // 否则下一个草稿页会带着上一轮的"建会话中"进来。
    NS.stateCard.endCreating();
    assert.strictEqual(NS.stateCard.phase(), 'ready');
    assert.strictEqual(els.stateBusy.hidden, true, 'the spinner goes away');
    assert.strictEqual(els.stateCard.getAttribute('aria-busy'), 'false');
    assert.strictEqual(String(els.stateTitle.textContent), 'Claude Code is ready');
  });

  // [CUSTOM- socket 在半路掉了（或从没连上）时不装"建会话中"：那一刻用户能做的
  // 只有重连，卡在一张转圈的卡片上是最糟的一种。
  test('a lost connection wins over "creating" (195)', () => {
    const { NS, els } = cardWith();
    NS.stateCard.setConnected(true);
    NS.stateCard.beginCreating();
    assert.strictEqual(NS.stateCard.phase(), 'creating');

    NS.stateCard.setConnected(false);
    assert.strictEqual(NS.stateCard.phase(), 'disconnected');
    assert.strictEqual(els.stateBusy.hidden, true);
    assert.strictEqual(els.stateActions.hidden, false, 'the Connect button is back');
  });

  // [CUSTOM- 失败这条路：先收相位、再写错误（顺序反了报错会被压在下面）。
  test('the failure lands on the card after the wait is over (195)', () => {
    const { NS, els } = cardWith();
    NS.stateCard.setConnected(true);
    NS.stateCard.beginCreating();
    NS.stateCard.endCreating();
    NS.stateCard.setError('spawn npx ENOENT');
    assert.strictEqual(NS.stateCard.phase(), 'ready');
    assert.strictEqual(els.stateError.hidden, false);
    assert.strictEqual(String(els.stateError.textContent), 'spawn npx ENOENT');
    assert.match(String(els.stateHint.textContent), /Type your first message/, 'back to the guide');
  });
});

// [CUSTOM- 助手/思考记录的 markdown 请求必须**自己**发得出去。
//
// 118 给工具卡的正文修过同一个病（toolCallView 的 scheduleMarkdown），助手这一侧当时漏了：
// markPending 只入队，而全项目唯一的 flushPending 挂在 patch 路径上 ⇒ "最后一次 DOM 更新
// 就是它自己的 append"的记录**永远等不到渲染请求**，界面上只剩原文，两侧还都不报错。
// 一轮里的最后一条记录正好是这个形状（收尾的 revise 若晚到，或这一轮根本不是本面板发起的）。
suite('chat client logic: markdown asks for itself (stub DOM, )', () => {
  function withRequestLog() {
    const harness = loadClient({}, { syncFrames: true });
    const NS = harness.NS;
    let asked = 0;
    NS.boot.requestMarkdown = () => { asked++; };
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    // hydrate is how the client learns its session id (and it is how a real panel always
    // arrives: boot / focus carry a snapshot).
    NS.transcriptView.hydrate({ sessionId: 's1', entries: [] });
    return { NS, asked: () => asked };
  }

  test('an assistant record asks for its own markdown the moment it lands', () => {
    const h = withRequestLog();
    // No `revise` will ever follow this one in the test — which is the whole point.
    h.NS.transcriptView.append({ id: 'a1', kind: 'assistant', at: Date.now(), text: '**bold**' }, undefined);
    assert.ok(h.asked() > 0, 'nothing else would ever ask for it');
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 1);
  });

  test('a settled thought asks too once opened', () => {
    const h = withRequestLog();
    h.NS.transcriptView.append(
      { id: 't1', kind: 'thought', at: Date.now(), text: '_hmm_', streaming: false }, undefined);
    assert.strictEqual(h.asked(), 0, 'a collapsed settled thought does not render markdown yet');
    const node = h.NS.transcriptView.node('t1') as StubNode;
    (node.querySelector('.thought-body')!.parentNode as StubNode).open = true;
    node.dispatch('toggle', {});
    assert.ok(h.asked() > 0);
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 1);
  });

  test('a streaming thought requests a transient tail view, not settled HTML', () => {
    const h = withRequestLog();
    h.NS.transcriptView.append(
      { id: 't2', kind: 'thought', at: Date.now(), text: 'thinking...', streaming: true }, undefined);
    assert.ok(h.asked() > 0);
    const batch = h.NS.transcriptView.pendingMarkdown();
    assert.strictEqual(batch.length, 1);
    assert.strictEqual(batch[0].streaming, true);
  });

  test('and asks when the settled thought is opened', () => {
    const h = withRequestLog();
    h.NS.transcriptView.append(
      { id: 't3', kind: 'thought', at: Date.now(), text: '_hmm_', streaming: true }, undefined);
    assert.ok(h.asked() > 0);
    h.NS.transcriptView.pendingMarkdown();
    h.NS.transcriptView.patch('t3', { streaming: false });
    assert.strictEqual(h.asked() > 0, true, 'the streaming request was already sent');
    const node = h.NS.transcriptView.node('t3') as StubNode;
    (node.querySelector('.thought-body')!.parentNode as StubNode).open = true;
    node.dispatch('toggle', {});
    assert.ok(h.asked() > 0, 'opening the settled thought lets it ask');
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 1);
  });

  // [CUSTOM- 完整链路：**正文后到**的那种流式记录。真实路径是
  // append（此刻还没有正文）→ revise 送 text（仍在流式）→ finalize（streaming: false）。
  // 用户报的"最后一条不渲染、重开会话就正常"就是这个形状 —— 重开走的是 hydrate（html 直接
  // 在快照里），而实时这条路要靠最后那一次 finalize 把请求补出来。
  test('an assistant whose text arrives later still asks once it settles', () => {
    const h = withRequestLog();
    h.NS.transcriptView.append(
      { id: 'a9', kind: 'assistant', at: Date.now(), text: '', streaming: true }, undefined);
    assert.strictEqual(h.asked(), 0, '还没有正文，没什么可渲染的');
    h.NS.transcriptView.patch('a9', { text: '**bold**' });
    assert.strictEqual(h.asked(), 0, '正文随 revise 到了，但这一块还在流式 —— 渲染会冻结前缀');
    h.NS.transcriptView.patch('a9', { streaming: false });
    assert.ok(h.asked() > 0, 'finalize 必须把请求补出来，否则它永远停在原文');
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 1);
  });

  // [CUSTOM- 回放时"最后一条不渲染"的直接推手：pending 没清空之前，每一帧都会
  // 把整份列表再发一次（真机日志 3 秒 200 次、31→391 条）。同一段文本只该在飞一次；
  // 文本变了或回填到了才允许再问。
  test('the same text is only requested once while its reply is in flight', () => {
    const h = withRequestLog();
    // 回填落地会走 sanitize（真 webview 里是 DOMParser）；测试只关心记账。
    h.NS.dom.setSanitizedHtml = (node: any, html: string) => { node.textContent = html; };
    h.NS.transcriptView.append(
      { id: 'a1', kind: 'assistant', at: Date.now(), text: '**x**' }, undefined);
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 1, '第一次要问');
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 0,
      '同一段文本在飞时不得重发（否则会把批尾那条一直往后挤）');

    // 回填到了 ⇒ 那次在飞结束；即便文本（假设）没变，未来的定稿也不会重复问。
    h.NS.transcriptView.patch('a1', { html: '<p>x</p>' });
    h.NS.transcriptView.patch('a1', { streaming: false });
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 0,
      '已经有 html 的记录不该在定稿时再问一遍');
  });

  test('a text change re-arms the request', () => {
    const h = withRequestLog();
    h.NS.transcriptView.append(
      { id: 'a2', kind: 'assistant', at: Date.now(), text: '第一段', streaming: true }, undefined);
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown().length, 1);

    h.NS.transcriptView.append(
      { id: 'a2', kind: 'assistant', at: Date.now(), text: '第一段，后面还有', streaming: true }, undefined);
    h.NS.transcriptView.patch('a2', { streaming: false });
    const items = h.NS.transcriptView.pendingMarkdown();
    assert.strictEqual(items.length, 1, '文本变了就必须按**当前**文本再问一次');
    assert.strictEqual(items[0].text, '第一段，后面还有');
  });

  // [CUSTOM- 回放里最后一条消息的真实形状：append 时还在流式，正文随后长到最终版，
  // 最后一次 revise 只是 {streaming:false}（不带 html），然后回填才到。去重不能把
  // 最后一次请求吞掉，也不能让最终 html 落不进正文。
  test('the replay shape (append → text grows → finalize → reply) still renders', () => {
    const h = withRequestLog();
    h.NS.dom.setSanitizedHtml = (node: any, html: string) => { node.textContent = html; };
    h.NS.transcriptView.append(
      { id: 'm1', kind: 'assistant', at: 1, text: 'v1', streaming: true }, undefined);
    h.NS.transcriptView.patch('m1', { text: 'v2' });
    h.NS.transcriptView.patch('m1', { streaming: false });

    const items = h.NS.transcriptView.pendingMarkdown();
    assert.strictEqual(items.length, 1);
    assert.strictEqual(items[0].text, 'v2', '定稿必须按最终文本再问一次');

    h.NS.transcriptView.patch('m1', { html: '<p>v2</p>' });
    const node = h.NS.transcriptView.node('m1') as any;
    const body = node && node.querySelector ? node.querySelector('.bubble-body') : null;
    assert.ok(body, 'the record body exists');
    assert.ok(body.className.includes('md'), `the html must land, got className: ${body.className}`);
    assert.strictEqual(body.textContent, '<p>v2</p>');
  });

  // [CUSTOM- 真机那条路径的**根因**：reset() 会清掉会话身份，而只有快照（hydrate）
  // 会把它设回来。于是"重开面板 / 切会话之后新到的记录"整段时间里 sessionId 是 null，
  // markdown 请求带着 null 发出去 ⇒ 宿主 verifySession 不认、**静默丢弃**（Output 里的原话是
  // `dropped markdown item <id> (unknown session null)`）⇒ 界面永远停在原文，而重开会话正常
  // （重开走 hydrate，有值）。boot 现在用每条带记录的消息自带的 sessionId 校正它。
  test('reset 之后要靠 setSessionId 把会话身份找回来', () => {
    const h = withRequestLog();
    h.NS.transcriptView.append({ id: 'a1', kind: 'assistant', at: Date.now(), text: '**x**' }, undefined);
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown()[0].sessionId, 's1');

    h.NS.transcriptView.reset();
    h.NS.transcriptView.append({ id: 'a2', kind: 'assistant', at: Date.now(), text: '**y**' }, undefined);
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown()[0].sessionId, null,
      'reset 之后是 null —— 宿主就是因为这个把回填全丢了');

    h.NS.transcriptView.setSessionId('s2');
    assert.strictEqual(h.NS.transcriptView.pendingMarkdown()[0].sessionId, 's2');
  });

  // The "already has html" guard in markPending is not pinned here: letting an assistant
  // record actually render html goes through the sanitiser, which needs a real DOMParser
  // (the stub has none). That path is exercised by the replay suite in chat-panel.test.ts.
});

// [CUSTOM- markdown 回填的**应用**分帧。
//
// 现场：在草稿页打开一条 581 条记录、两千多个工具卡的历史会话，客户端连续 **50 秒**没有写下一行
// 日志（输入事件被浏览器压后/丢掉），恢复后攒下的 4 条回填一次性涌出 —— 而用户那时正在点标签栏
// （"loading 的过程中没法切换到其他会话 tab"）。同一个批次的 139 条回填是一条**长任务**：
// 每条都要解析 HTML、消毒、插 DOM，并读一次几何（patch 收尾的 follow()、refreshPreview），
// 交错的读写就是几百次强制整页重排。
suite('chat client logic: markdown 回填分帧（stub DOM, ）', () => {
  function withBatch() {
    const harness = loadClient({}, { syncFrames: true });
    const NS = harness.NS;
    NS.transcriptView.init(new StubNode('div'));
    NS.transcriptView.hydrate({ sessionId: 's1', entries: [] });
    const applied: string[] = [];
    let slices = 0;
    NS.toolCallView.applyMarkdown = (key: string) => { applied.push(key); };
    // 收尾是"每片之后一次"（reassert/rail.reflow/stickyUser.schedule 都排到下一帧）——
    // 用它当**片的边界**来数：这就是"分帧"这一个动作本身。
    NS.scroll.reassert = () => { slices++; };
    NS.rail.reflow = () => { /* stub */ };
    NS.stickyUser.schedule = () => { /* stub */ };
    return { NS, applied, sliceCount: () => slices };
  }

  const items = (keys: string[]) => keys.map(k => ({ key: k, html: '<b>' + k + '</b>' }));

  test('一批回填按顺序、逐片落地 —— 不是一次跑完', () => {
    const realNow = Date.now;
    let clock = 0;
    try {
      // 每一片都刚好用完预算 ⇒ 一条一片。真实时钟下"几百条挤在一帧"正是要避免的那种长任务。
      Date.now = () => (clock += 100);
      const h = withBatch();
      h.NS.transcriptView.queueMarkdown(items(['k1', 'k2', 'k3']));
      assert.deepStrictEqual(h.applied, ['k1', 'k2', 'k3'], '顺序就是队列顺序，一条不丢');
      assert.strictEqual(h.sliceCount(), 3, '每条一片（预算用完就交回下一帧）');
    } finally { Date.now = realNow; }
  });

  test('跨多条回填也不丢：队列接着上一批的队尾', () => {
    const h = withBatch();
    h.NS.transcriptView.queueMarkdown(items(['k1', 'k2']));
    h.NS.transcriptView.queueMarkdown(items(['k3']));
    assert.deepStrictEqual(h.applied, ['k1', 'k2', 'k3']);
    assert.ok(h.sliceCount() >= 2, '每片之后都要收尾（几何是随片一起长的）');
  });

  test('一条坏回填不会拖住整批，也不会被每帧重试', () => {
    const h = withBatch();
    (h.NS.toolCallView as { applyMarkdown: (k: string) => void }).applyMarkdown = (key: string) => {
      if (key === 'boom') { throw new Error('bad html'); }
      h.applied.push(key);
    };
    h.NS.transcriptView.queueMarkdown(items(['boom', 'k2']));
    assert.deepStrictEqual(h.applied, ['k2'], '后面的照常落地');
    assert.ok(h.sliceCount() >= 1, '整批仍然收尾（不会因为一条坏的就停摆）');
    // 那一条抛错时客户端会打一行 console.warn（同 patch dropped / applyMarkdown failed 的家法）。
    // 这里**不断言**那一行：扩展宿主的 console 与裸 node 未必是同一个对象，往全局 console 打补丁
    // 抓不到（chat-client.test.ts 里那条既有说明）—— 行为对了就够。
  });
});

// [CUSTOM- 目录抽屉的候选**每次打开都要回头问**。
//
// 用户报：「刚通过 Browse 选择的目录（并且发起了对话），但最近使用里没有这个记录」。
// 真机日志确认那次会话确实建在那个目录里（`session/new` 的 `cwd` 是 `<another workspace>`，
// 不是本工作区）⇒ 宿主那份"最近用过"里**有**它，问题出在客户端：`choices` 是一次拉取、终身缓存
// （连 `reset()` 都不清），于是当天新用过的目录永远进不了「Recently used」。
suite('chat client logic: 目录抽屉的候选每次打开都刷新（stub DOM, ）', () => {
  function drawer() {
    const head = new StubNode('div');
    head.className = 'outline-head';
    const searchRow = new StubNode('div');
    searchRow.className = 'outline-search-row';
    const search = new StubNode('input');
    search.className = 'outline-search';
    const clear = new StubNode('button');
    clear.className = 'outline-search-clear';
    clear.hidden = true;
    searchRow.appendChild(search);
    searchRow.appendChild(clear);
    const list = new StubNode('div');
    list.className = 'outline-list';
    const menu = new StubNode('div');
    menu.appendChild(head);
    menu.appendChild(searchRow);
    menu.appendChild(list);
    const els: Record<string, StubNode> = {
      cwdBtn: new StubNode('button'), cwdMenu: menu,
      cwdSearch: search, cwdSearchClear: clear,
    };
    const harness = loadClient(els, { syncFrames: true });
    const NS = harness.NS;
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (m: Record<string, unknown>) => { posted.push(m); };
    // 这两个抽屉的邻居：show() 会去关它们（真模块，未初始化，替掉最省事）。
    NS.outline = { close: () => { /* stub */ } };
    NS.sessionMenu = { reset: () => { /* stub */ } };
    const picked: Array<{ id: string | null; path: string }> = [];
    // [CUSTOM- 2026-11-13] Persistent draft object: auto-seeding records a
    // one-shot flag on it, so a fresh object per `get()` would re-add forever.
    const draftState: Record<string, any> = {
      draftId: 'd1', cwd: '', additionalDirectories: [], autoDirsSeeded: false,
    };
    const addedDirs: Array<{ id: string; dirs: string[] }> = [];
    NS.draft = {
      get: (id: string) => (id === draftState.draftId
        ? draftState
        : { draftId: id, cwd: '', additionalDirectories: [], autoDirsSeeded: false }),
      focusedId: () => 'd1',
      setCwd: (id: string, path: string) => {
        picked.push({ id, path });
        if (id === draftState.draftId) { draftState.cwd = path; }
      },
      setAdditionalDirectories: (id: string, dirs: string[]) => {
        addedDirs.push({ id, dirs });
        if (id === draftState.draftId) { draftState.additionalDirectories = dirs; }
      },
      start: (path: string) => { picked.push({ id: null, path }); },
    };
    NS.directoryMenu.init();
    NS.directoryMenu.refresh({ draftId: 'd1' });   // boot 在 focusDraft 时就是这么喂的
    return {
      NS, els, list, posted, search, clear, picked, addedDirs, draftState, docListeners: harness.docListeners,
      // 打开抽屉走**真路径**（点标题栏那一格）—— show/toggle 都是私有的。
      open: () => dispatchClick(els.cwdBtn, harness.docListeners),
      choices: (recent: string[], extra: Record<string, unknown> = {}) => NS.directoryMenu.setChoices({
        workspaceFolders: ['/ws'], recent, defaultCwd: '/ws', ...extra,
      }),
    };
  }

  const rows = (list: StubNode) =>
    list.querySelectorAll('.outline-item').map(item => item.getAttribute('data-cwd-choice'));

  test('先渲染手上那份，再回头问一次；回复到了就重渲染', () => {
    const d = drawer();
    d.choices(['/old']);                    // 宿主回了 boot 那一次请求
    d.posted.length = 0;
    d.open();
    assert.deepStrictEqual(d.posted.map(m => m.type), ['listDirectoryChoices'],
      '**打开就回头问一次** —— 这就是那个 bug（旧版一次拉取、终身缓存）');
    // 渲染顺序：工作区文件夹 → 最近用过 → 「Browse…」（那一行没有 data-cwd-choice）。
    assert.deepStrictEqual(rows(d.list), ['/ws', '/old', null],
      '而且手上那份立刻画出来，不闪 Loading…（pending 只在一条候选都没有时）');

    d.NS.directoryMenu.close();
    d.posted.length = 0;
    d.open();
    assert.deepStrictEqual(d.posted.map(m => m.type), ['listDirectoryChoices'], '每次打开都问');

    d.choices(['/new', '/old']);             // 这次回复里带上了刚用过的那个目录
    assert.deepStrictEqual(rows(d.list), ['/ws', '/new', '/old', null],
      '新用过的目录（Browse 选的）出现在「Recently used」里');
  });

  // [CUSTOM- 2026-11-16 用户要求：打开目录抽屉时就聚焦搜索框。
  test('opening the directory drawer puts the caret in the search box', () => {
    const d = drawer();
    let focused = 0;
    const original = d.search.focus;
    d.search.focus = () => { focused += 1; };
    try {
      d.open();
      assert.strictEqual(focused, 1, 'the search input is focused on open');
    } finally {
      d.search.focus = original;
    }
  });

  test('「Recently used」行右侧的删除：本地立刻拿掉，并请宿主持久化', () => {
    const d = drawer();
    d.open();
    d.choices(['/a', '/b']);
    // 只有最近用过的那几行带删除按钮；工作区分组与「Browse…」没有。
    assert.strictEqual(d.list.querySelectorAll('.outline-remove').length, 2);
    assert.strictEqual(d.list.querySelectorAll('.outline-item').length, 4,
      '工作区 1 条 + 最近 2 条 + Browse 1 条');

    d.posted.length = 0;
    const event = { preventDefault: () => { /* stub */ }, stopPropagation: () => { /* stub */ } };
    d.list.querySelectorAll('.outline-remove')[0].dispatch('click', event);
    assert.deepStrictEqual(rows(d.list), ['/ws', '/b', null], '删掉的那一行立刻消失');
    assert.deepStrictEqual(d.posted, [{ type: 'removeRecentDirectory', path: '/a' }],
      '请宿主记下"不想再看到"（列表是派生的，删不掉源数据）');
  });

  // [CUSTOM- 2026-12-07 收藏：新增一个分组，历史行的星标可切换，收藏行的右侧可移除。
  test('「Favorites」排在「Recently used」上面；历史行的星标切换收藏并持久化', () => {
    const d = drawer();
    d.open();
    d.choices(['/a', '/b'], { favorites: ['/fav'] });
    const groups = d.list.querySelectorAll('.outline-group').map(node => node.textContent);
    assert.deepStrictEqual(groups,
      ['This session will be created in: /ws', 'Workspace folders', 'Favorites', 'Recently used'],
      '收藏分组在最近使用分组上面');
    assert.deepStrictEqual(rows(d.list), ['/ws', '/fav', '/a', '/b', null],
      '收藏项与最近项各出现一次，Browse 仍在最后');

    const event = { preventDefault: () => { /* stub */ }, stopPropagation: () => { /* stub */ } };
    const stars = () => d.list.querySelectorAll('.outline-favorite');
    assert.strictEqual(stars().length, 2, '只有「Recently used」行带收藏星标');
    assert.ok(!stars()[0].classList.contains('on'), '未收藏是空心星');

    d.posted.length = 0;
    stars()[0].dispatch('click', event);
    assert.deepStrictEqual(d.posted, [{ type: 'setDirectoryFavorite', path: '/a', favorite: true }],
      '点击收藏请宿主持久化');
    assert.ok(stars()[0].classList.contains('on'), '收藏后星标变成实心');
    assert.deepStrictEqual(rows(d.list), ['/ws', '/fav', '/a', '/a', '/b', null],
      '收藏项同时出现在 Favorites 里（历史行保留）');

    // 收藏分组右侧的移除按钮：/fav 与 /a 各一个。
    d.posted.length = 0;
    d.list.querySelectorAll('.outline-remove-favorite')[1].dispatch('click', event);
    assert.deepStrictEqual(d.posted, [{ type: 'setDirectoryFavorite', path: '/a', favorite: false }],
      '从收藏里移除走同一条开关消息');
    assert.deepStrictEqual(rows(d.list), ['/ws', '/fav', '/a', '/b', null],
      '移除后只剩历史行；星标回到空心');
    assert.ok(!stars()[0].classList.contains('on'));
  });

  // [CUSTOM- 2026-12-07 搜索同样过滤收藏分组，且收藏项本身可作为「Use this directory」判重。
  test('free-text search filters favorites too', () => {
    const d = drawer();
    d.open();
    d.choices(['/old/project'], { favorites: ['/fav/project'] });
    d.search.value = 'project';
    d.search.dispatch('input', {});
    assert.deepStrictEqual(rows(d.list), ['/fav/project', '/old/project', null],
      '收藏与最近命中都保留，工作区目录被滤掉');
  });

  // [CUSTOM- 2026-10-30：已开始会话的抽屉不再显示「目录已固定」说明；
  // 草稿页的「将在此创建」说明是另一条分支，必须保留。
  test('已开始会话的抽屉不再有「already started」说明，分组与行不变', () => {
    const d = drawer();
    d.NS.directoryMenu.refresh(null);       // null = 已开始的会话（非草稿）
    d.open();
    d.choices(['/recent']);
    const groups = d.list.querySelectorAll('.outline-group').map(node => node.textContent);
    assert.deepStrictEqual(groups, ['Workspace folders', 'Recently used']);
    assert.ok(!d.list.textContent.includes('already started'), '那段说明必须删掉');
    assert.deepStrictEqual(rows(d.list), ['/ws', '/recent', null],
      '分组与「Another directory…」保持原样');
  });

  test('草稿抽屉仍保留「将在此创建」说明（防删错分支）', () => {
    const d = drawer();
    d.open();
    d.choices(['/recent']);
    assert.ok(d.list.textContent.includes('This session will be created in:'));
  });

  // [CUSTOM- 2026-11-13] 多根工作区：开关打开时，新建草稿把其它 workspace folders
  // 自动种进 additionalDirectories（用户可删；只种一次，之后不再回来）。
  test('autoAddWorkspaceFolders seeds the other roots once, never after the user removed them', () => {
    const d = drawer();
    d.choices([], {
      workspaceFolders: ['/ws', '/other', '/third'],
      autoAddWorkspaceFolders: true,
    });
    assert.deepStrictEqual(d.addedDirs, [{ id: 'd1', dirs: ['/other', '/third'] }],
      'cwd is adopted first, and the other two roots become additional directories');
    assert.strictEqual(d.draftState.cwd, '/ws');
    assert.deepStrictEqual(d.draftState.additionalDirectories, ['/other', '/third']);

    // The user removes them; the next choices refresh must not put them back.
    d.draftState.additionalDirectories = [];
    d.choices([], { workspaceFolders: ['/ws', '/other', '/third'], autoAddWorkspaceFolders: true });
    assert.strictEqual(d.addedDirs.length, 1, 'seeding is one-shot per draft');
    assert.deepStrictEqual(d.draftState.additionalDirectories, []);
  });

  test('autoAddWorkspaceFolders off leaves additional directories to the user', () => {
    const d = drawer();
    d.choices([], { workspaceFolders: ['/ws', '/other'] });
    assert.deepStrictEqual(d.addedDirs, []);
  });

  test('boot 那条"切草稿/切会话"的路径只在**首次**问一次，之后不再打扰宿主', () => {
    const d = drawer();
    // 首次必须问：草稿要据此采用默认目录，头部不能停在 "Default directory"（058 的第一条坑）。
    assert.deepStrictEqual(d.posted.map(m => m.type), ['listDirectoryChoices'], '首次 refresh 必须问一次');
    d.choices(['/a']);

    d.posted.length = 0;
    d.NS.directoryMenu.refresh({ draftId: 'd1' });   // 抽屉关着
    assert.deepStrictEqual(d.posted.map(m => m.type), [],
      '已有数据 + 抽屉关着 ⇒ 只渲染手上那份（宿主的回复可能带一次 session/list，不该每次切会话都付）');
  });

  test('free-text search filters both groups, keeps Browse, and never asks the host', () => {
    const d = drawer();
    d.open();
    d.choices(['/old/project']);
    d.posted.length = 0;

    d.search.value = 'project';
    d.search.dispatch('input', {});
    assert.deepStrictEqual(rows(d.list), ['/old/project', null],
      'workspace group is hidden; the recent match and Browse remain');
    assert.ok(d.list.textContent.includes('No directories match') === false);

    d.search.value = 'zzz';
    d.search.dispatch('input', {});
    assert.ok(d.list.querySelector('[data-cwd-browse]'), 'no matches: Browse is still reachable');
    assert.ok(d.list.textContent.includes('No directories match "zzz"'));
    assert.ok(d.list.querySelector('[data-clear-cwd-search]'), 'empty state offers Clear search');
    assert.strictEqual(d.list.querySelector('[data-cwd-use-query]'), null,
      'a bare word is a search term, not a directory to adopt');
    assert.deepStrictEqual(d.posted, [], 'search is local (no listDirectoryChoices)');
  });

  // [CUSTOM- 搜索没命中时，用户往往已经有一个想用的目录（从资源管理器复制来的）：
  // 除了 Clear search，再给一条「Use this directory」，直接采用搜索框里的路径。
  test('no matches offers "Use this directory" for a typed path', () => {
    const d = drawer();
    d.open();
    d.choices(['/old/project']);
    d.picked.length = 0;                     // setChoices adopts the default cwd once

    d.search.value = '/srv/brand-new';
    d.search.dispatch('input', {});
    const use = d.list.querySelector('[data-cwd-use-query]');
    assert.ok(use, 'the typed path is directly usable');
    assert.strictEqual(use!.getAttribute('title'), '/srv/brand-new');

    const event = { preventDefault: () => { /* stub */ }, stopPropagation: () => { /* stub */ } };
    use!.dispatch('click', event);
    assert.deepStrictEqual(d.picked, [{ id: 'd1', path: '/srv/brand-new' }],
      'the draft adopts the searched directory');
    assert.strictEqual(d.els.cwdMenu.hidden, true, 'choosing closes the drawer');
  });

  test('Explorer-style quoted paths are unwrapped before use', () => {
    const d = drawer();
    d.open();
    d.choices(['/old/project']);
    d.picked.length = 0;
    d.search.value = '"/srv/quoted path"';
    d.search.dispatch('input', {});
    const use = d.list.querySelector('[data-cwd-use-query]');
    assert.ok(use);
    use!.dispatch('click', { preventDefault: () => { /* stub */ }, stopPropagation: () => { /* stub */ } });
    assert.deepStrictEqual(d.picked, [{ id: 'd1', path: '/srv/quoted path' }]);
  });

  // [CUSTOM- 2026-11-19] 有搜索结果、但没有用户输入的那个目录时，也直接给出
  // 「Use this directory」——不必先清空搜索才能采用复制来的路径。
  test('a typed path is offered alongside matches that are only its children', () => {
    const d = drawer();
    d.open();
    d.choices(['/old/project', '/new/project']);
    d.picked.length = 0;

    d.search.value = '/old';
    d.search.dispatch('input', {});
    const use = d.list.querySelector('[data-cwd-use-query]');
    assert.ok(use, 'the typed directory is offered although the search has results');
    assert.strictEqual(use!.getAttribute('title'), '/old');

    d.search.value = '/old/project';
    d.search.dispatch('input', {});
    assert.strictEqual(d.list.querySelector('[data-cwd-use-query]'), null,
      'no extra row when the typed directory is already listed');
  });

  test('Escape clears the directory search before closing, and removal keeps the query', () => {
    const d = drawer();
    d.open();
    d.choices(['/old/project', '/new/project']);    d.search.value = 'old';
    d.search.dispatch('input', {});
    assert.deepStrictEqual(rows(d.list), ['/old/project', null]);

    const before = d.list.querySelectorAll('.outline-remove')[0];
    before.dispatch('click', { preventDefault: () => {}, stopPropagation: () => {} });
    assert.strictEqual(d.search.value, 'old', 'removing a recent row keeps the query');

    const key = { key: 'Escape', preventDefault: () => {}, stopPropagation: () => {} };
    for (const fn of d.docListeners.keydown ?? []) { fn(key); }
    assert.strictEqual(d.search.value, '', 'the first Escape clears the query');
    assert.strictEqual(d.els.cwdMenu.hidden, false, 'the first Escape keeps the drawer open');
    for (const fn of d.docListeners.keydown ?? []) { fn(key); }
    assert.strictEqual(d.els.cwdMenu.hidden, true, 'the second Escape closes it');
  });

  test('the directory dropdown is capped to the remaining Chat panel height', () => {
    const d = drawer();
    d.els.cwdMenu.rectTop = 120;
    d.open();
    assert.strictEqual(d.els.cwdMenu.style.maxHeight, '672px',
      'viewport 800 - top 120 - 8px gap');
  });

  // [CUSTOM- 2026-11-23] 地址栏是一块有底色的圆角色块，抽屉是它的下拉：
  // 左右边缘与宽度必须跟色块完全对齐，否则读成两个不相干的浮层。
  test('the directory dropdown matches the address-bar block width', () => {
    const d = drawer();
    d.els.cwdBtn.rectWidth = 300;
    d.els.cwdBtn.offsetLeft = 40;
    d.open();
    assert.strictEqual(d.els.cwdMenu.style.width, '300px', 'width comes from the cwd block');
    assert.strictEqual(d.els.cwdMenu.style.left, '40px', 'left edge aligns with the block');
    assert.strictEqual(d.els.cwdMenu.style.right, 'auto', 'right must not stretch the drawer');
  });
});

// [CUSTOM- 长任务看门狗（"点了没反应"的常驻证据）。
suite('chat client logic: 长任务看门狗（stub DOM, ）', () => {
  test('一条长任务会带着"当时在做哪一段"落到日志里', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    const globals = globalThis as Record<string, unknown>;
    const realObserver = globals.PerformanceObserver;
    let handler: ((list: unknown) => void) | null = null;
    const observed: string[] = [];
    globals.PerformanceObserver = class {
      constructor(fn: (list: unknown) => void) { handler = fn; }
      observe(opts: { entryTypes: string[] }) { observed.push(opts.entryTypes.join(',')); }
    };
    try {
      NS.perf.init();
      NS.perf.init();                       // 幂等：第二次不该再装一遍（否则每条长任务报两次）
      NS.perf.phase('markdown-apply');
      // 驱动一次观察回调：阈值以下不该被报，以上该被报。**判据只问纯函数**，不去抓 console.warn ——
      // 扩展宿主的 console 与裸 node 未必是同一个对象（chat-client.test.ts 里那条既有说明，
      // 别再用"往全局 console 打补丁"来断言客户端日志）。
      handler!({ getEntries: () => [{ duration: 5200 }, { duration: 40 }] });
      assert.strictEqual(NS.perf.shouldReport(40), false, '40ms 不值得占日志桥的配额');
      assert.strictEqual(NS.perf.shouldReport(299), false);
      assert.strictEqual(NS.perf.shouldReport(300), true, '300ms 是人能感觉到的下限');
      assert.strictEqual(NS.perf.shouldReport(5200), true);
    } finally {
      globals.PerformanceObserver = realObserver;
    }
    assert.deepStrictEqual(observed, ['longtask'], '只装一次');
  });
});

// [ / 137 / 138] 面板静态标记的**结构断言**（不是布局断言 —— 布局仍然只能量）。
//
// 它守的是底部栏与消息列那几处"谁在谁里面"：
// · `#rail` 与 `#jumpToLatest` 在 `.messages-column` 内（132 搬的）。它们的横坐标来自 CSS 的
// `left:0` / `left:50%`，锚在哪一层就贴哪条边 —— 132 给消息列加过版心，那时锚错一层会与内容
// 错开几百像素；**137 按用户要求撤销了消息区限宽**（消息要平铺开），列恢复满宽，于是它们与
// 改动前逐像素一致。搬迁仍然保留：列是消息内容的定位容器，这两者本就属于它，将来若再限宽
// 也不必重做。**别挪回 `.message-area`** —— 那会让"结构说明"与代码再次分家。
// · 底部栏的两列：`.composer-main`（输入卡）与 `.composer-aside`（预留功能区）。圆环 138 起
// 在预留区里，把它挪回卡内就等于把发送按钮又推远。
// "谁在谁里面"桩 DOM 测不了尺寸，但**测得了序关系**，而它正是最容易被"顺手挪回去"的地方。
// 真正的布局回归由真 Chromium 兜底：scripts/preview-records.mjs 的 #composer* 档
// 与几何探针（dxCardVsCol / dxRailVsCol / dxJumpVsCol / dxAsideVsOutline）。
suite('chat panel markup: 底部栏与消息列的承重结构 (stub markup, ..138)', () => {
  const markup = chatPanelMarkup('view');

  /** 取一层容器"内部"的近似切片：从它的开标签到下一个无关兄弟的开标签。 */
  const inside = (open: string, next: string): string => {
    const from = markup.indexOf(open);
    assert.ok(from >= 0, `标记里找不到 ${open}`);
    const to = markup.indexOf(next, from + open.length);
    assert.ok(to > from, `标记里 ${open} 之后找不到 ${next}`);
    return markup.slice(from, to);
  };

  test('#rail 与 #jumpToLatest 锚在 .messages-column 里，不在 .message-area 上', () => {
    const area = inside('<div id="messageArea"', '<div id="outlineSidebar"');
    const column = inside('<div class="messages-column">', '<div id="outlineSidebar"');
    // 从列里切掉，剩下的就是列的兄弟 —— 也就是 .message-area 的直接子层。
    const siblings = area.replace(column, '');

    assert.ok(column.includes('id="rail"'),
      '#rail 必须在 .messages-column 内：它的 left:0 以定位祖先为基准，锚在 .message-area 上会贴面板左缘');
    assert.ok(!siblings.includes('id="rail"'), '#rail 被挪回 .message-area 了');
    assert.ok(column.includes('id="jumpToLatest"'),
      '#jumpToLatest 必须在列内：它的 left:50% 同理（钉住大纲栏时列中心是 (W−S)/2）');
    assert.ok(!siblings.includes('id="jumpToLatest"'), '#jumpToLatest 被挪回 .message-area 了');
    // 顺序：引导条在 #messages 之前（它是那条 19px 通道的起点，不是正文的一部分）。
    assert.ok(column.indexOf('id="rail"') < column.indexOf('id="messages"'));
    // 回归护栏：置顶卡片本来就锚在列上，别在搬来搬去的时候把它带出去。
    assert.ok(column.includes('id="stickyUser"'));
  });

  test('覆盖层仍留在 .message-area 上（099 与 123 的构造）', () => {
    const area = inside('<div id="messageArea"', '<div id="composer"');
    for (const id of ['id="outlineSidebar"', 'id="emptyState"', 'id="loadOverlay"']) {
      assert.ok(area.includes(id), `${id} 应当仍是 .message-area 的直接子节点`);
    }
  });

  test('底部栏是两列：主列（输入卡）与预留功能区', () => {
    const main = inside('<div class="composer-main">', '<div class="composer-aside">');
    assert.ok(main.includes('class="composer-inner"'), '.composer-main 要包住 .composer-inner');
    assert.ok(main.includes('id="slashPopup"'),
      '#slashPopup 必须在输入卡那一路里：锚在 .composer 上时它的 left/right 会按面板算，宽屏下横跨整屏');

    const card = inside('<div class="composer-card">', '<div class="composer-aside">');
    assert.ok(card.includes('id="promptInput"'));
    assert.ok(card.includes('id="sendStopBtn"'), 'Send 是卡片的一部分（一体式），不能留在卡外');
    // [CUSTOM- 上下文圆环在**按钮栏里**：138 曾把它搬到预留区（为了腾横向空间），
    // 143 搬了回来 —— 用户要的是"预留区先空着，方案定了再谈怎么用"。
    assert.ok(card.includes('id="contextMeter"'), '上下文圆环属于按钮栏，不该在别处');

    // [CUSTOM- 预留功能区：与输入区并列为第二列，宽度与大纲栏同源
    // （--vac-aside-w，由 outline.ts 的 applyReserve 写；143 起只在钉住且可见时才非 0），
    // 可见时它的左边界（那根竖线）与钉住的大纲栏左边界在同一条线上。
    const aside = inside('<div class="composer-aside">', 'id="ctxMenu"');
    assert.ok(!aside.includes('id="contextMeter"'), '预留区 143 起是空的，别再往里塞东西');

    assert.ok(!markup.includes('class="input-row"'),
      '.input-row 这层已删：它唯一的子节点就是 textarea，留下的 flex:1 在新父级里含义完全不同');
  });
});

// [CUSTOM- 构建指纹：**让日志自己说清"这个窗口跑的是哪份代码"**。
//
// 为什么需要这三条断言：2026-10-02 排查「表单的选项说明丢了」时，两边都证明过代码是对的
// （报文里带 description、当前客户端确实画灰字第二行），可用户窗口里就是没有；而日志里
// **没有任何**能区分"这份代码有没有这段渲染"的信息 —— 宿主只报了一个版本号字符串，
// 客户端一个字节都没报。结论只能是"要么窗口跑的是旧的，要么我漏了什么"，无法收敛。
// 现在宿主 activate 报一次指纹、文档带一次、客户端 boot 再报一次，三者对照即可判定。
suite('build fingerprint: 宿主 / 标记 / 客户端三处自报身份 ()', () => {
  /** 一屏日志里应当一眼看出这是构建指纹：v 版本 · … · 哈希(字节数)。 */
  const looksLikeStamp = (text: string): boolean =>
    /^v\S+·.*[0-9a-f]{12}\(\d+B\)$/.test(text);

  test('Side markup carries its surface and a source banner before the transcript', () => {
    const side = chatPanelMarkup('side');
    assert.ok(side.includes('<body class="surface-side"'));
    const header = side.indexOf('<div id="sessionHeader"');
    const origin = side.indexOf('<div id="sideOrigin"');
    const messages = side.indexOf('<div id="messageArea"');
    assert.ok(header >= 0 && origin > header && messages > origin,
      'the Side source banner sits between the reusable header and message area');
    assert.ok(side.includes('id="sideOriginSource"'));
    assert.ok(side.includes('id="sideOriginTime"'));
    assert.ok(chatPanelStyles().includes('.surface-side #settingsBtn'),
      'the Side gear is hidden because settings messages are Main-only');
    assert.ok(chatPanelMarkup('view').includes('id="settingsBtn"'), 'Main keeps its settings entry');
  });

  test('buildStamp() 稳定、非空、只含属性安全字符', () => {
    const first = buildStamp();
    assert.strictEqual(first, buildStamp(), '同一次运行里必须稳定（算一次缓存）');
    assert.ok(looksLikeStamp(first), `指纹形状应为 "v版本·…·哈希(字节)"，实际 ${first}`);
    assert.ok(/^[A-Za-z0-9._+:()·-]+$/.test(first),
      `指纹要能直接进 HTML 属性与日志，不该含引号/空格，实际 ${first}`);
  });

  test('<body> 带 data-vac-build，值与 buildStamp() 一致', () => {
    const markup = chatPanelMarkup('view');
    const found = /<body[^>]*data-vac-build="([^"]*)"/.exec(markup);
    assert.ok(found, 'body 标记里必须有 data-vac-build —— 客户端那条自报身份的日志全靠它');
    // 「哪个面」那个 class 还在（别在加属性时把 surface 挤掉）。
    assert.ok(/<body class="surface-view"[^>]*data-vac-build=/.test(markup));
    assert.strictEqual(found[1], buildStamp());
  });

  test('客户端 boot 第一条日志报出该指纹；转发配额是滚动窗口而非终身上限', () => {
    const posted: Array<Record<string, any>> = [];
    const g = globalThis as Record<string, any>;
    const hadAcquire = Object.prototype.hasOwnProperty.call(g, 'acquireVsCodeApi');
    const realNow = Date.now;
    let clock = 1_000_000;
    g.acquireVsCodeApi = () => ({ postMessage: (m: Record<string, any>) => { posted.push(m); } });
    (Date as any).now = () => clock;
    try {
      // 驱动 `forward` 走**客户端自己注册的 error 监听**，而不是去调全局 console.warn：
      // 后者要求"客户端打的那个补丁正好安在测试用的这个 console 对象上"，而扩展宿主的
      // console 与裸 node 未必是同一个对象 —— 实测在宿主里就一条都抓不到（白掉一次）。
      const listeners: Record<string, (e: any) => void> = {};
      const bodyEl = new StubNode('body');
      bodyEl.setAttribute('data-vac-build', 'v9.9.9·abc1234·2020-01-01T00:00:00.000Z·deadbeefcafe(1B)');
      const doc: Record<string, unknown> = {
        // 'loading' ⇒ boot 的 init() 不跑：本套件只测日志桥这一条链路。
        readyState: 'loading',
        body: bodyEl,
        addEventListener: () => {}, removeEventListener: () => {},
        getElementById: () => null,
      };
      const win: Record<string, any> = {
        __vac: {},
        addEventListener: (type: string, fn: (e: any) => void) => { listeners[type] = fn; },
        setTimeout: () => 0,
      };
      new Function('window', 'document', bootClient)(win, doc);

      assert.strictEqual(posted.length, 1, 'boot 只该先报这一条');
      assert.strictEqual(posted[0].type, 'clientLog');
      assert.strictEqual(posted[0].level, 'info');
      assert.ok(String(posted[0].message).includes('abc1234'),
        `客户端必须把自己拿到的构建指纹报出来，实际 ${posted[0].message}`);

      const boom = (text: string) => listeners.error({ message: text, lineno: 1 });

      // 突发噪声：一个窗口内超出配额的部分被丢掉（挡洪水）。
      for (let i = 0; i < 100; i++) { boom('flood ' + i); }
      const floods = posted.filter(m => String(m.message).includes('flood')).length;
      assert.ok(floods > 0 && floods <= 30, `一个窗口内最多 30 条，实际 ${floods}`);

      // 窗口滑过之后必须能继续上报 —— 这条正是"终身 50 条"与"滚动窗口"的分水岭：
      // 旧实现里那个长命 webview（用户的窗口开了一整天）会被永久静音，诊断再也不落盘。
      clock += 11_000;
      boom('after window');
      assert.ok(posted.some(m => String(m.message).includes('after window')),
        '窗口滑过之后必须恢复上报，否则诊断会被"用满一次就永久哑掉"的老毛病挡住');

      // 读不到数据属性时只报 unknown，绝不抛（日志桥不能把 UI 拖下水）。
      const posted2: Array<Record<string, any>> = [];
      g.acquireVsCodeApi = () => ({ postMessage: (m: Record<string, any>) => { posted2.push(m); } });
      const win2: Record<string, any> = { __vac: {}, addEventListener: () => {}, setTimeout: () => 0 };
      new Function('window', 'document', bootClient)(win2, { ...doc, body: new StubNode('body') });
      assert.ok(String(posted2[0].message).includes('unknown'), '没有属性时报 unknown 而不是宕掉');
    } finally {
      (Date as any).now = realNow;
      if (hadAcquire) { g.acquireVsCodeApi = () => ({ postMessage: () => {} }); }
      else { delete g.acquireVsCodeApi; }
    }
  });
});

// [CUSTOM- 视口判定只在 scroll 事件里更新 —— 而**内容高度或底部留白**
// （输入卡 / 表单抽屉 / 权限抽屉都进 #messages 的 padding-bottom）变化时浏览器**不会**派发
// scroll 事件。用户 2026-10-03 报的"消息面板没到底（Jump 还在）、滚动条却已触底、鼠标滚不动"
// 就是这一族：贴底的人被长高的浮层挤到后面，视口判定却停在旧值。修法是写入方喊一声 reflowNow()。
suite('scroll: 几何（内容 / 留白）变化后视口判定要重算 ()', () => {
  function mountScroll(paddingBottom = '0px', composerVar?: string): {
    NS: any; el: any; jump: StubNode; doc: any; win: any;
    docListeners: Record<string, Array<(event: any) => void>>;
  } {
    const NS: Record<string, any> = {};
    const listeners: Record<string, Array<(event?: any) => void>> = {};
    const docListeners: Record<string, Array<(event: any) => void>> = {};
    const el: Record<string, any> = {
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 400,
      addEventListener: (type: string, fn: (event?: any) => void) => {
        (listeners[type] = listeners[type] ?? []).push(fn);
      },
      fire: (type: string, event?: any) => { for (const fn of listeners[type] ?? []) { fn(event); } },
      // [CUSTOM- 2026-10-29] wheel 门控 / 中键判据要问"落点是否在 #messages 内"。
      contains: (node: any) => node === el,
      // pressLabel 会调 closest；桩里没有真实祖先链，返回 null 即可。
      closest: () => null,
    };
    const jump = new StubNode('button');
    jump.hidden = true;
    const win: Record<string, any> = {
      __vac: NS,
      getComputedStyle: () => ({ paddingBottom }),
      setTimeout: () => 0,
      addEventListener: () => {},
    };
    // [CUSTOM- 给 scroll.ts 的 bodyVar('--vac-composer-h') 喂一个可配置的值 ——
    // 自愈的「变量是否失真」门槛要拿它当参照；不给时 bodyVar 返回 '-'（parseFloat→0），保持旧行为。
    // [CUSTOM- 2026-10-29] document 现在也要收 scroll.ts 的用户滚动意图监听
    // （wheel 门控 / pointerdown 中键 / keydown），所以桩必须实现 addEventListener 并暴露出来。
    const doc: Record<string, any> = {
      addEventListener: (type: string, fn: (event: any) => void) => {
        (docListeners[type] = docListeners[type] ?? []).push(fn);
      },
      ...(composerVar === undefined
        ? {}
        : { body: { style: { getPropertyValue: () => composerVar } } }),
    };
    new Function('window', 'document', scrollClient)(win, doc);
    NS.scroll.init(el, jump);
    return { NS, el, jump, doc, win, docListeners };
  }

  function mountJumpTail(prefs: { tailBySession: Record<string, boolean>; tailDefault: boolean }) {
    const mounted = mountScroll();
    const { NS, win, doc } = mounted;
    const tailBtn = new StubNode('button');
    const posted: Array<Record<string, unknown>> = [];
    NS.dom = {
      schedule: (fn: () => void) => { fn(); },
      qs: (id: string) => id === 'tailBtn' ? tailBtn : null,
      clear: (node: StubNode) => { node.childNodes.length = 0; },
    };
    NS.icons = { icon: () => new StubNode('span') };
    NS.bridge = { post: (message: Record<string, unknown>) => { posted.push(message); } };
    new Function('window', 'document', tailClient)(win, doc);
    NS.tail.init();
    NS.tail.noteSessions([{ sessionId: 'A' }, { sessionId: 'B' }]);
    NS.tail.applyPrefs(prefs);
    NS.tail.setFocus('A');
    posted.length = 0;
    return { ...mounted, tailBtn, posted };
  }

  /** Fire a document-level listener (the real gate lives on document, not on #messages). */
  function fireDoc(
    listeners: Record<string, Array<(event: any) => void>>, type: string, event: any,
  ): void {
    for (const fn of listeners[type] ?? []) { fn(event); }
  }

  function anchorScroll() {
    const mounted = mountScroll();
    const { NS, el, doc } = mounted;
    const frames: Array<() => void> = [];
    let contentTop = 180;
    let present = true;
    const anchor: Record<string, any> = {
      closest: () => anchor,
      getAttribute: () => 'visible-entry',
      getBoundingClientRect: () => ({ top: 20 + contentTop - el.scrollTop }),
      offsetTop: 80,
    };
    el.offsetTop = 0;
    el.getBoundingClientRect = () => ({ top: 20, left: 0, width: 380 });
    el.contains = (node: any) => node === el || (present && node === anchor);
    doc.elementsFromPoint = () => [anchor];
    NS.transcriptView = { node: () => present ? anchor : null };
    NS.dom = { schedule: (fn: () => void) => frames.push(fn) };
    el.scrollTop = 100;
    el.fire('scroll');
    NS.scroll.remember('anchored');
    return {
      ...mounted, anchor,
      setContentTop: (top: number) => { contentTop = top; },
      removeAnchor: () => { present = false; },
      flush: () => { while (frames.length) { frames.shift()!(); } },
    };
  }

  test('visible entry anchors survive hydrate intrinsic-size changes and native materialization', () => {
    const m = anchorScroll();
    m.setContentTop(400);
    m.el.scrollTop = 0;
    m.NS.scroll.restore('anchored');
    m.flush();
    assert.strictEqual(m.el.scrollTop, 320, 'same record stays at its original viewport offset');
    m.setContentTop(450);
    m.el.fire('contentvisibilityautostatechange');
    m.flush();
    assert.strictEqual(m.el.scrollTop, 370, 'native body materialization reasserts the record anchor');
  });

  test('layout scroll preserves restoration, but real user scrolling cancels it', () => {
    const m = anchorScroll();
    m.NS.scroll.restore('anchored');
    m.flush();
    m.el.scrollTop = 140;
    m.el.fire('scroll');
    m.NS.scroll.reassert();
    assert.strictEqual(m.el.scrollTop, 100, 'browser anchoring is not user intent');
    fireDoc(m.docListeners, 'wheel', {
      target: m.el, deltaY: -100, deltaX: 0, deltaMode: 0, cancelable: true,
      ctrlKey: false, metaKey: false, preventDefault: () => {},
    });
    m.el.scrollTop = 40;
    m.el.fire('scroll');
    m.setContentTop(450);
    m.NS.scroll.reassert();
    assert.strictEqual(m.el.scrollTop, 40, 'restoration never fights the user');
  });

  test('an evicted or missing visible anchor falls back to the saved absolute offset', () => {
    const m = anchorScroll();
    m.removeAnchor();
    m.el.scrollTop = 0;
    m.NS.scroll.restore('anchored');
    m.flush();
    assert.strictEqual(m.el.scrollTop, 100);
  });

  test('outline jumps and new session restores cancel queued anchor work', () => {
    const m = anchorScroll();
    m.setContentTop(400);
    m.NS.scroll.restore('anchored');
    m.NS.scroll.jumpTo(m.anchor);
    m.flush();
    m.NS.scroll.reassert();
    assert.strictEqual(m.el.scrollTop, 80, 'the outline jump supersedes pending restoration');
    m.NS.scroll.restore('anchored');
    m.NS.scroll.restore('new-session');
    m.flush();
    assert.strictEqual(m.el.scrollTop, 1000, 'old frame callbacks do not restore the outgoing session');
  });

  test('message-area overflow state drives the Tail corner visibility', () => {
    const { NS, el, doc } = mountScroll();
    const vars: Record<string, string> = {};
    doc.body = {
      attrs: {} as Record<string, string>,
      setAttribute(name: string, value: string) { this.attrs[name] = value; },
      getAttribute(name: string) { return this.attrs[name] ?? null; },
      style: {
        setProperty(name: string, value: string) { vars[name] = value; },
        getPropertyValue(name: string) { return vars[name] ?? ''; },
      },
    };
    el.offsetWidth = 400;
    el.clientWidth = 388;
    el.scrollHeight = 1000;
    el.fire('scroll');
    assert.strictEqual(doc.body.getAttribute('data-messages-scroll'), 'on');
    assert.strictEqual(vars['--vac-scrollbar-w'], '12px', 'right corner clears the scrollbar');
    el.scrollHeight = 400;                   // fits the viewport: no scrollbar
    el.fire('scroll');
    assert.strictEqual(doc.body.getAttribute('data-messages-scroll'), 'off');
    assert.strictEqual(NS.scroll.isPinned(), true);
  });

  test('padding 算进"内容末尾"：贴着留白区仍然算贴底，但翻出去就不算', () => {
    const { NS, el, jump } = mountScroll('300px');
    el.scrollTop = 600;                       // max = 1000 - 400
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), true, '到底 = 内容末尾进入视口');
    el.scrollTop = 500;                       // distance = 1000-300-500-400 = -200，仍在留白区内
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), true, '留白不是内容，它不该把"到底"判成"没到底"');
    el.scrollTop = 100;                       // distance = 100 ≥ 阈值 ⇒ 真的在看历史
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), false);
    assert.strictEqual(jump.hidden, false, '这时才该出现 Jump');
  });

  test('贴底时 reflowNow() 跟着长高的（留白/内容）走 —— 这正是"内容被浮层盖住"的消失条件', () => {
    const { NS, el, jump } = mountScroll();
    el.scrollTop = 600;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), true, '先贴底');

    el.scrollHeight = 1400;                   // 抽屉/输入卡长高 400px：浏览器**不会**派发 scroll
    NS.scroll.reflowNow();
    assert.strictEqual(el.scrollTop, 1400, '贴底的人应当被带到底部，而不是停在半空');
    assert.strictEqual(NS.scroll.isPinned(), true);
    assert.strictEqual(jump.hidden, true);
  });

  test('没贴底时 reflowNow() 绝不抢视口，只把 Jump 状态刷新', () => {
    const { NS, el, jump } = mountScroll();
    el.scrollTop = 0;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), false, '在顶端看历史');
    assert.strictEqual(jump.hidden, false);

    el.scrollHeight = 1400;
    NS.scroll.reflowNow();
    assert.strictEqual(el.scrollTop, 0, '上翻看历史的人不该被拽走');
    assert.strictEqual(jump.hidden, false, '而且 Jump 仍然在');

    el.scrollHeight = 350;                    // 内容缩到装得下：连滚动都不需要了
    NS.scroll.reflowNow();
    assert.strictEqual(NS.scroll.isPinned(), true, '不再需要滚动 ⇒ 判定为贴底');
    assert.strictEqual(jump.hidden, true, '这时 Jump 必须自己消失（旧实现会一直挂着）');
  });

  // [CUSTOM- `follow()` 在"用户没贴底"那一格里只为了**诊断**读一次 scrollHeight，
  // 而它每条记录都被调一次（记录 patch 的收尾）—— 大会话里那是一个批次几百次强制重排。
  // 真机日志（2026-10-08 打开一条 581 条记录的历史会话）里 `skip-unpinned` / `grew-unpinned`
  // 就是这条链打出来的，而客户端同一时间连续 50 秒写不出日志（输入被压后/丢掉）。
  test('不贴底时也不再为每条记录读几何（诊断只在它真会记下来时才读）', () => {
    const { NS, el } = mountScroll('0px');
    // 排帧的回调**不在这里跑**：这一条量的是"50 次调用里同步读了几次几何"，
    // 而排帧那一份本来就是一帧一次（followPending 去重），不是每条记录一次。
    NS.dom = { schedule: () => { /* 收下不跑 */ } };
    let reads = 0;
    Object.defineProperty(el, 'scrollHeight', { get() { reads++; return 1000; }, configurable: true });

    NS.scroll.toBottom();                     // 贴底 ⇒ pinned（这一格走排帧的写路径，不读）
    reads = 0;
    for (let i = 0; i < 50; i++) { NS.scroll.follow(); }
    assert.strictEqual(reads, 0, '贴底时不读');

    el.scrollTop = 100;                       // 用户往上翻：pinned 变 false（onScroll 里读那一次）
    el.fire('scroll');
    reads = 0;
    for (let i = 0; i < 50; i++) { NS.scroll.follow(); }
    assert.ok(reads <= 2,
      `50 次 follow() 最多读一两次（诊断节流窗口），实际读了 ${reads} 次 ——`
      + ' 旧实现这里每次都读，那正是几百次强制重排的来源');
  });

  // [CUSTOM- Tail 的运行时（2026-10-28）：**关掉 = follow 绝不自动滚**；开着就持续跟；
  // 用户自己滚动（非程序写入的 scroll 事件）就地取消。pinned 仍然如实反映"是否贴底"
  // （大纲跳转 / 探针都读它），Tail 不许伪造它。
  test('Tail 关掉 ⇒ follow 绝不自动跟；打开即跟到底；用户一滚就取消', () => {
    const { NS, el, docListeners } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    el.scrollTop = 600;                      // max = 1000 − 400：贴底
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), true);

    el.scrollHeight = 1200;                  // 内容长高（没有 scroll 事件）
    NS.scroll.follow();                      // 还没开 Tail
    assert.strictEqual(el.scrollTop, 600, 'Tail 关着时绝不替用户移动视口');
    // [CUSTOM- 2026-10-29] Tail 关闭时也会重算 pinned：内容长高后这里已不是贴底态。
    // 模拟用户回到当前底部（max = 1200 − 400 = 800），再打开 Tail。
    el.scrollTop = 800;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), true);

    NS.scroll.setTail(true, false);
    NS.scroll.follow();
    assert.strictEqual(el.scrollTop, 1200, '打开后跟到内容末尾');
    assert.strictEqual(NS.scroll.isTail(), true);

    // [CUSTOM- 2026-10-29] 只有**真实用户滚动**才取消 Tail：先过一遍 document wheel 门控
    // 记下用户意图，再模拟位置变化与 scroll 事件。
    fireDoc(docListeners, 'wheel', {
      target: el, deltaY: -100, deltaX: 0, deltaMode: 0, cancelable: true,
      ctrlKey: false, metaKey: false, preventDefault: () => {},
    });
    el.scrollTop = 300;                      // 用户改了阅读进度
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), false, 'Tail 就地取消');
    assert.strictEqual(NS.scroll.isPinned(), false, 'pinned 仍是如实的（不是被 Tail 伪造的）');
  });

  // [CUSTOM- 2026-10-29] 程序写入 / 浏览器自身的滚动不能取消 Tail。
  test('程序写入（follow / restore / Jump）不会取消 Tail', () => {
    const { NS, el } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    NS.scroll.setTail(true, false);
    el.scrollHeight = 1200;
    NS.scroll.follow();          // writeTop(1200)，会派发一次 scroll
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), true, '程序写入不是用户滚动');
  });

  test('Tail 关闭时点击 Jump：置底并恢复当前会话追尾，不改默认值', () => {
    const { NS, el, jump, tailBtn, posted } = mountJumpTail({
      tailBySession: { A: false, B: false }, tailDefault: false,
    });
    el.scrollTop = 300;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), false);
    assert.strictEqual(jump.hidden, false);

    jump.dispatch('click', {});
    el.fire('scroll');
    assert.strictEqual(el.scrollTop, 1000);
    assert.strictEqual(jump.hidden, true);
    assert.strictEqual(NS.scroll.isTail(), true, '程序 scroll 不会取消刚恢复的 Tail');
    assert.strictEqual(tailBtn.className, 'nest-toggle on');
    assert.deepStrictEqual(posted.filter(m => m.type === 'setUiPref'),
      [{ type: 'setUiPref', tailBySession: { A: true, B: false }, tailDefault: false }]);

    el.scrollHeight = 1400;
    NS.scroll.follow();
    assert.strictEqual(el.scrollTop, 1400, 'Jump 后的新输出继续跟随');
  });

  test('Tail 已开时点击 Jump：恢复置底且不重复写偏好', () => {
    const { NS, el, jump, posted } = mountJumpTail({
      tailBySession: { A: true, B: false }, tailDefault: false,
    });
    el.scrollTop = 300;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), true);
    assert.strictEqual(NS.scroll.isPinned(), false);

    jump.dispatch('click', {});
    el.fire('scroll');
    assert.strictEqual(el.scrollTop, 1000);
    assert.strictEqual(NS.scroll.isTail(), true);
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 0);

    el.scrollHeight = 1400;
    NS.scroll.follow();
    assert.strictEqual(el.scrollTop, 1400);
  });

  test('无用户意图的 scroll（滚动锚定 / 内容夹紧）不取消 Tail，后续 follow 仍置底', () => {
    const { NS, el, jump } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    NS.scroll.setTail(true, false);
    el.scrollTop = 300;          // 浏览器自己改的位置
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), true, '没有 wheel / pointer / keyboard 意图');
    assert.strictEqual(NS.scroll.isPinned(), false);
    assert.strictEqual(jump.hidden, false, 'pinned / Jump 仍如实更新');

    el.scrollHeight = 1400;
    NS.scroll.follow();
    assert.strictEqual(el.scrollTop, 1400, 'Tail 开着时不能被布局滚动留下的 pinned=false 锁死');
    assert.strictEqual(NS.scroll.isTail(), true);
  });

  test('布局滚动留下 pinned=false 后，Tail 开启的 reflowNow 仍跟着浮层留白走', () => {
    const { NS, el } = mountScroll();
    NS.scroll.setTail(true, false);
    el.scrollTop = 300;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), false);
    assert.strictEqual(NS.scroll.isTail(), true);

    el.scrollHeight = 1400;
    NS.scroll.reflowNow();
    assert.strictEqual(el.scrollTop, 1400);
    assert.strictEqual(NS.scroll.isPinned(), true);
  });

  test('中键自动滚动取消 Tail', () => {
    const { NS, el, docListeners } = mountScroll();
    NS.scroll.setTail(true, false);
    fireDoc(docListeners, 'pointerdown', { button: 1, target: el });
    el.scrollTop = 300;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), false, '中键滚动是用户滚动');
  });

  test('滚动条拖拽期间 follow 不抢视口；慢速拖动也按真实位移取消 Tail', () => {
    const { NS, el, docListeners } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    el.clientWidth = 380;
    el.scrollTop = 600;                       // max = 1000 - 400
    el.fire('scroll');
    NS.scroll.setTail(true, false);

    fireDoc(docListeners, 'pointerdown', { button: 0, target: el, offsetX: 390 });
    el.scrollTop = 598;                       // 慢速拖动：2px
    NS.scroll.follow();
    assert.strictEqual(el.scrollTop, 598, '手势期间 follow 不得写回底部');
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), false, '有实际位移即取消 Tail');
    fireDoc(docListeners, 'pointerup', { button: 0, target: el });
  });

  test('仅按下滚动条、没有滚动不取消 Tail', () => {
    const { NS, el, docListeners } = mountScroll();
    el.clientWidth = 380;
    NS.scroll.setTail(true, false);
    fireDoc(docListeners, 'pointerdown', { button: 0, target: el, offsetX: 390 });
    fireDoc(docListeners, 'pointerup', { button: 0, target: el });
    assert.strictEqual(NS.scroll.isTail(), true);
  });

  test('中键 / 滚轮在底部没有实际位移时不取消 Tail', () => {
    const { NS, el, docListeners } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    el.scrollTop = 600;
    el.fire('scroll');
    NS.scroll.setTail(true, false);

    fireDoc(docListeners, 'pointerdown', { button: 1, target: el });
    el.fire('scroll');                        // 底部被夹紧：scrollTop 没变
    assert.strictEqual(NS.scroll.isTail(), true, '中键无位移不关 Tail');
    fireDoc(docListeners, 'pointerup', { button: 1, target: el });
    assert.strictEqual(NS.scroll.isTail(), true);

    fireDoc(docListeners, 'wheel', {
      target: el, deltaY: 100, deltaX: 0, deltaMode: 0, cancelable: true,
      ctrlKey: false, metaKey: false, preventDefault: () => {},
    });
    assert.strictEqual(NS.scroll.isTail(), true, '底部向下滚轮被夹紧也不关 Tail');
  });

  test('手势结束后旧起点不污染后续程序写入', () => {
    const { NS, el, docListeners } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    el.clientWidth = 380;
    fireDoc(docListeners, 'pointerdown', { button: 0, target: el, offsetX: 390 });
    el.scrollTop = 300;
    el.fire('scroll');
    fireDoc(docListeners, 'pointerup', { button: 0, target: el });

    NS.scroll.setTail(true, false);
    el.scrollTop = 600;
    NS.scroll.follow();
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isTail(), true, '程序写入仍被识别为 fromProgram');
  });

  test('Tail 关闭 + 内容长高 ⇒ Jump 自动出现（不必等用户滚一下）', () => {
    const { NS, el, jump } = mountScroll();
    NS.dom = { schedule: (fn: () => void) => { fn(); } };
    el.scrollTop = 600;
    el.fire('scroll');
    assert.strictEqual(NS.scroll.isPinned(), true);
    NS.scroll.setTail(false, false);
    el.scrollHeight = 1600;      // 内容长高，但没有 scroll 事件
    NS.scroll.follow();          // Tail 关着
    assert.strictEqual(NS.scroll.isPinned(), false);
    assert.strictEqual(jump.hidden, false, 'Jump 必须自己出现');
  });

  // [CUSTOM- 「到底了、尾巴却还压在输入卡后面」的**按结果自愈**。
  // 判据是"末条记录的底边 vs 输入卡的顶边"（用户看得见的量，pitfalls #25/#26），
  // 修复动作是让 composer 重测高度（唯一写者）。前置有两条：**真在滚动范围末尾**（st ≥ max−1）
  // ＋ 贴底态（distance < 阈值）——少了 at-max 那条，从底部上滚一格就会被误判成"被压住"、
  // 视口被拉回底部（2026-10-09 用户报的"滚轮滚不上去"，这里有回归用例钉住）。
  // 这里只验**逻辑接线**（什么时候调 refreshHeight / 什么时候不调）——被压住之后的真实布局
  // 照旧归真 Chromium 的预览档。
  function mountHeal(opts: {
    pad: string; scrollTop: number; lastBottom: number; composerTop: number; composerH: number;
    composerVar?: string;
  }): { healed: () => number } {
    const { NS, el } = mountScroll(opts.pad, opts.composerVar);
    let healed = 0;
    NS.composer = { refreshHeight: () => { healed++; } };
    NS.dom = { qs: () => ({ getBoundingClientRect: () => ({ top: opts.composerTop, height: opts.composerH }) }) };
    Object.defineProperty(el, 'lastElementChild', {
      configurable: true,
      get: () => ({
        getBoundingClientRect: () => ({ bottom: opts.lastBottom }),
        // logScrollState 的 kind= 那一格要读 data-kind（诊断字段），桩里给个空值即可。
        getAttribute: () => null,
      }),
    });
    el.scrollTop = opts.scrollTop;
    el.fire('scroll');
    return { healed: () => healed };
  }

  test('触底且尾巴压进输入卡 ⇒ 调 refreshHeight 自愈（）', () => {
    // max = 1000 − 400 = 600；st=600（真在末尾）；distance = 1000 − 24 − 600 − 400 = −24 ⇒ 贴底；
    // 末条底边 990 > 卡片顶边 900 ⇒ 被压住。
    const m = mountHeal({ pad: '24px', scrollTop: 600, lastBottom: 990, composerTop: 900, composerH: 100 });
    assert.strictEqual(m.healed(), 1, '被压住必须重测一次');
  });

  test('滚轮落在 max 附近（差一格）⇒ 仍自愈 —— 2026-10-10 底部对齐回归', () => {
    // max=600；st=580（差 20px，在 32px 容差内）⇒ 自愈该出手：滚轮到底常落在 max−N 而非精确 max。
    const m = mountHeal({ pad: '24px', scrollTop: 580, lastBottom: 990, composerTop: 900, composerH: 100 });
    assert.strictEqual(m.healed(), 1, '滚轮差一格（max−20）也要触发自愈');
  });

  test('从底部上滚一格（还在阈值内）⇒ 绝不自愈 —— 滚轮被吃光的回归（2026-10-09）', () => {
    // 上滚一格后 st=500（< max=600）：distance = 1000 − 104 − 500 − 400 = −4，仍在阈值内；
    // 而尾巴此刻"离开卡片上方"（990 > 900）**是上滚的正常中间态**，不是被压住。
    // 少了 at-max 门槛的版本会在这里自愈 → reflow 把视口拉回底部 → 滚轮一格都推不上去。
    const m = mountHeal({ pad: '104px', scrollTop: 500, lastBottom: 990, composerTop: 900, composerH: 100 });
    assert.strictEqual(m.healed(), 0, '不在滚动范围末尾就不许动视口');
  });

  test('尾巴在卡片上方（健康的触底）⇒ 一次都不重测', () => {
    // st=600=max；distance = 1000 − 128 − 600 − 400 = −128 ⇒ 贴底且留白完整：末条底边 890 ≤ 卡片顶边 900。
    const m = mountHeal({ pad: '128px', scrollTop: 600, lastBottom: 890, composerTop: 900, composerH: 100 });
    assert.strictEqual(m.healed(), 0);
  });

  test('上翻看历史时内容从卡片下面穿过是常态 ⇒ 绝不重测', () => {
    const m = mountHeal({ pad: '24px', scrollTop: 100, lastBottom: 990, composerTop: 900, composerH: 100 });
    assert.strictEqual(m.healed(), 0, 'distance=476 ⇒ 提前返回（判据只在贴底态生效）');
  });

  test('卡片没显示（相位断开，rect 全 0）⇒ 此刻没有可压的内容，不关它的事', () => {
    const m = mountHeal({ pad: '24px', scrollTop: 600, lastBottom: 990, composerTop: 0, composerH: 0 });
    assert.strictEqual(m.healed(), 0);
  });

  test('变量已是正确值（矮视口、非变量失真）⇒ 绝不重测 —— 2026-10-10 死循环回归', () => {
    // composer 实高 100 == --vac-composer-h 100：尾巴被盖是因为视口矮（composer 占满），不是
    // 变量失真。旧实现在这里照样调 refreshHeight → 重测 → 写回 → 派发 scroll → 再自愈，循环不停
    // （真机日志 104 次 tail-covered-heal）。门槛要求「实高比变量高出 ≥2px」才出手。
    const m = mountHeal({ pad: '24px', scrollTop: 600, lastBottom: 990, composerTop: 900, composerH: 100, composerVar: '100px' });
    assert.strictEqual(m.healed(), 0, '变量没失真，被盖是视口矮，不是该自愈的病灶');
  });
});

// [CUSTOM- 内层滚动卡片（2026-10-28）：「滚轮默认滚面板，点进卡片才滚卡片内层」的焦点门控，
// 以及流式卡片内层滚动区的自动追尾（内容长高时跟到最后一行）。两条都注册在 scroll.ts 的 init 里。
//
// 桩只建模**判据真会读到的那几样**：overflowY（按节点的 style 给）、滚动几何、以及 scrollTop 的
// 夹紧 —— 真浏览器会夹，桩不夹就量不出"滚到卡片末尾把余量交给面板"那一步。
// document 上的监听器由测试直接派发（capture 在桩里没有意义）。
suite('scroll: 内层滚动卡片的焦点门控与自动追尾 ()', () => {
  function box(tag: string, cls: string, scrollHeight = 0, clientHeight = 0): StubNode {
    const node = new StubNode(tag);
    node.className = cls;
    node.scrollHeight = scrollHeight;
    node.clientHeight = clientHeight;
    return node;
  }

  /** scrollTop 像浏览器一样夹在 [0, scrollHeight - clientHeight] 里。 */
  function clamped(node: StubNode): StubNode {
    let top = 0;
    Object.defineProperty(node, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => { top = Math.max(0, Math.min(value, node.scrollHeight - node.clientHeight)); },
    });
    return node;
  }

  function clampedX(node: StubNode): StubNode {
    let left = 0;
    Object.defineProperty(node, 'scrollLeft', {
      configurable: true,
      get: () => left,
      set: (value: number) => { left = Math.max(0, Math.min(value, node.scrollWidth - node.clientWidth)); },
    });
    return node;
  }

  interface Panel {
    NS: Record<string, any>;
    messages: StubNode;
    card: StubNode;
    inner: StubNode;
    docListeners: Record<string, Array<(event: any) => void>>;
    observers: Array<(records: any[]) => void>;
    win: Record<string, any>;
    flushFrames(): void;
  }

  function mountPanel(opts: { live?: boolean; ui?: Record<string, unknown>; defer?: boolean } = {}): Panel {
    const NS: Record<string, any> = {};
    const docListeners: Record<string, Array<(event: any) => void>> = {};
    const observers: Array<(records: any[]) => void> = [];
    const body = box('body', '');
    const messages = box('div', 'messages', 2000, 400);
    const card = box('div', 'tool');
    const inner = clamped(box('div', 'tool-seg-out', 600, 200));
    inner.style.overflowY = 'auto';
    card.appendChild(inner);
    // 工具卡在跑（tc-in_progress）= 这张卡片还在长内容，是「自动追尾」的唯一入口。
    if (opts.live) { card.appendChild(box('span', 'tool-status tc-in_progress')); }
    messages.appendChild(card);
    body.appendChild(messages);

    class FakeMutationObserver {
      constructor(cb: (records: any[]) => void) { observers.push(cb); }
      observe(): void { /* 记录由测试自己派发 */ }
      disconnect(): void { /* no-op */ }
    }

    const win: Record<string, any> = {
      __vac: NS,
      // scroll.ts 从计算样式里读滚动方向与底部留白。
      getComputedStyle: (node: any) => ({
        paddingBottom: '0px',
        overflowX: (node && node.style && node.style.overflowX) || 'visible',
        overflowY: (node && node.style && node.style.overflowY) || 'visible',
      }),
      setTimeout: () => 0,
      addEventListener: () => {},
      // 默认没有选区；"框选文本不取消聚焦"的用例会覆盖它。
      getSelection: () => null,
      MutationObserver: FakeMutationObserver,
    };
    const doc: Record<string, any> = {
      body,
      addEventListener: (type: string, fn: (event: any) => void) => {
        (docListeners[type] = docListeners[type] ?? []).push(fn);
      },
      contains: (node: any) => body.contains(node),
    };
    new Function('window', 'document', scrollClient)(win, doc);
    const frames: Array<() => void> = [];
    NS.dom = {
      schedule: opts.defer
        ? (fn: () => void) => { frames.push(fn); }
        : (fn: () => void) => { fn(); },
    };
    NS.boot = { recallUi: () => opts.ui || {}, persistUi: () => {} };
    NS.scroll.init(messages, { hidden: true, addEventListener: () => {} });
    return {
      NS, messages, card, inner, docListeners, observers, win,
      flushFrames() { for (const fn of frames.splice(0)) { fn(); } },
    };
  }

  function fireDoc(
    listeners: Record<string, Array<(event: any) => void>>, type: string, event: any,
  ): void {
    for (const fn of listeners[type] ?? []) { fn(event); }
  }

  function wheel(
    listeners: Record<string, Array<(event: any) => void>>, target: StubNode, deltaY: number,
    opts: { deltaX?: number; deltaMode?: number; cancelable?: boolean; shiftKey?: boolean } = {},
  ): any {
    const event = {
      target, deltaY, deltaX: opts.deltaX ?? 0, deltaMode: opts.deltaMode ?? 0,
      cancelable: opts.cancelable ?? true, shiftKey: opts.shiftKey ?? false, defaultPrevented: false,
      preventDefault(): void { this.defaultPrevented = true; },
    };
    fireDoc(listeners, 'wheel', event);
    return event;
  }

  test('滚轮落在**未聚焦**的卡片上 ⇒ 滚的是整个面板，卡片自己的滚动区不动', () => {
    const { NS, messages, inner, docListeners } = mountPanel();
    NS.scroll.setTail(true, false);
    const event = wheel(docListeners, inner, 100);
    assert.strictEqual(event.defaultPrevented, true, '卡片吃滚轮这条默认行为必须被拦下');
    assert.strictEqual(messages.scrollTop, 100, '滚动量交给面板');
    assert.strictEqual(inner.scrollTop, 0, '未聚焦的卡片不许抢滚轮');
    // [CUSTOM- 2026-10-29] 门控滚面板走的是 writeTop（程序写入口），但用户确实在滚，
    // 必须显式取消 Tail —— 否则按钮还亮着，与"一滚就关"不一致。
    assert.strictEqual(NS.scroll.isTail(), false, '用户滚轮滚了面板 ⇒ Tail 关闭');
  });

  test('贴底恢复后用户滚轮上滚，markdown 回填的 reassert 不得把视口拽回底部', () => {
    const { NS, messages, inner, docListeners } = mountPanel();
    clamped(messages);
    messages.scrollHeight = 2000;
    messages.clientHeight = 400;
    NS.scroll.restore('s1');
    assert.strictEqual(NS.scroll.isSettling(), true);
    assert.strictEqual(messages.scrollTop, 1600);
    wheel(docListeners, inner, -100);
    assert.strictEqual(messages.scrollTop, 1500, '滚轮把面板向上滚了一格');
    assert.strictEqual(NS.scroll.isSettling(), false, '用户滚动后不再有待落定的贴底意图');
    NS.scroll.reassert();
    assert.strictEqual(messages.scrollTop, 1500, 'markdown 回填不许把人拽回底部');
  });

  test('恢复中间阅读位置后用户滚轮滚动，reassert 不得拉回恢复点', () => {
    const { NS, messages, inner, docListeners } = mountPanel({
      ui: { scroll: { s1: { top: 300, pinned: false } } },
    });
    clamped(messages);
    messages.scrollHeight = 2000;
    messages.clientHeight = 400;
    NS.scroll.restore('s1');
    assert.strictEqual(messages.scrollTop, 300);
    wheel(docListeners, inner, -100);
    assert.strictEqual(messages.scrollTop, 200);
    messages.scrollHeight = 2500;
    NS.scroll.reassert();
    assert.strictEqual(messages.scrollTop, 200, '用户接管后 markdown 回填不再拉回恢复点');
  });

  // [CUSTOM- 2026-12-08 用户消息卡片的最大高度让气泡自己成为滚动容器；它和工具卡走同一套
  // 焦点门控：未聚焦时滚轮滚面板，点进气泡后才滚它，再点一次交还。
  test('用户消息卡片的滚轮也走焦点门控：先滚面板，点进气泡后才滚卡片', () => {
    const { NS, messages, docListeners } = mountPanel();
    NS.scroll.setTail(true, false);
    const card = box('div', 'entry entry-user');
    card.setAttribute('data-kind', 'user');
    const bubble = clamped(box('details', 'user-fold', 600, 120));
    bubble.style.overflowY = 'auto';
    // [CUSTOM- 正文是 inline 元素（clientWidth/clientHeight = 0）：点它不能被
    // pressLabel 误判成"点了内层滚动条"，否则永远拿不到焦点。
    const body = box('span', 'fold-body');
    body.rectLeft = 0;
    body.rectWidth = 200;
    bubble.appendChild(body);
    card.appendChild(bubble);
    messages.appendChild(card);

    const unfocused = wheel(docListeners, bubble, 100);
    assert.strictEqual(unfocused.defaultPrevented, true, '门控照常拦下，滚动量交给面板');
    assert.strictEqual(messages.scrollTop, 100, '未聚焦时滚面板');
    assert.strictEqual(bubble.scrollTop, 0, '未聚焦的卡片不许抢滚轮');

    fireDoc(docListeners, 'pointerdown', { button: 0, target: body, clientX: 50, clientY: 10 });
    assert.ok(String(bubble.className).split(' ').includes('scroll-active'), '点进气泡拿到聚焦环');
    const focused = wheel(docListeners, bubble, 100);
    assert.strictEqual(focused.defaultPrevented, true);
    assert.strictEqual(bubble.scrollTop, 100, '聚焦后滚卡片内部');
    assert.strictEqual(messages.scrollTop, 100, '面板原地不动');
    assert.strictEqual(NS.scroll.isTail(), false, '先前滚面板已经关掉 Tail，卡片内滚动不再改它');

    fireDoc(docListeners, 'pointerdown', { button: 0, target: body, clientX: 50, clientY: 10 });
    fireDoc(docListeners, 'pointerup', { button: 0, target: body, clientX: 50, clientY: 10 });
    assert.ok(!String(bubble.className).split(' ').includes('scroll-active'), '再次点击交还焦点');
  });

  // [CUSTOM- 2026-10-29 用户报：卡片内没有滚动条时，滚轮被卡片截获，面板滚不动。
  test('未聚焦卡片没有纵向滚动区 ⇒ 纵向滚轮仍显式滚面板', () => {
    const { messages, docListeners } = mountPanel();
    const plain = box('div', 'tool');
    const pre = box('pre', 'bubble-pre', 200, 200);
    pre.style.overflowX = 'auto';
    pre.style.overflowY = 'auto';
    pre.scrollWidth = 800;
    pre.clientWidth = 200;
    plain.appendChild(pre);
    messages.appendChild(plain);

    fireDoc(docListeners, 'pointerdown', { target: pre });
    assert.ok(!String(pre.className).split(' ').includes('scroll-active'),
      '没有可滚内容的卡片不该拿到焦点环');

    const event = wheel(docListeners, pre, 100);
    assert.strictEqual(event.defaultPrevented, true, '不能依赖横向容器的原生滚动链');
    assert.strictEqual(messages.scrollTop, 100);
  });

  test('未聚焦卡片的滚轮不读内层几何；同一帧的多个 wheel 合并成一次写入', () => {
    const p = mountPanel({ defer: true });
    const styled: StubNode[] = [];
    const original = p.win.getComputedStyle;
    p.win.getComputedStyle = (node: StubNode) => {
      if (node === p.inner) { styled.push(node); }
      return original(node);
    };

    const first = wheel(p.docListeners, p.inner, 40);
    const second = wheel(p.docListeners, p.inner, 60);
    assert.strictEqual(first.defaultPrevented, true);
    assert.strictEqual(second.defaultPrevented, true);
    assert.strictEqual(styled.length, 0, '未聚焦不滚内层 ⇒ 不查 nearestVertScroller / isVertScrollable 的布局');
    assert.strictEqual(p.messages.scrollTop, 0, '帧内只累加，不在每个 wheel 事件里写 scrollTop');

    p.flushFrames();
    assert.strictEqual(p.messages.scrollTop, 100, '一帧内所有滚轮量一次落地');
  });

  test('INNER_SCROLL_SELECTOR 里的元素只有横向滚动条 ⇒ 纵向滚轮仍滚面板', () => {
    const { messages, docListeners } = mountPanel();
    const card = box('div', 'tool');
    const hbar = box('div', 'tool-seg-out', 200, 200);
    hbar.offsetHeight = 215;    // 横向滚动条 15px（offsetHeight - clientHeight）
    hbar.style.overflowX = 'auto';
    hbar.style.overflowY = 'auto';
    hbar.scrollWidth = 800;
    hbar.clientWidth = 200;
    card.appendChild(hbar);
    messages.appendChild(card);

    const event = wheel(docListeners, hbar, 100);
    assert.strictEqual(event.defaultPrevented, true);
    assert.strictEqual(messages.scrollTop, 100);
  });

  test('横向滚动条与小幅真实纵向溢出并存 ⇒ 仍能聚焦并滚动这 5px', () => {
    const { messages, docListeners } = mountPanel();
    const card = box('div', 'tool');
    const inner = clamped(box('div', 'tool-seg-out', 205, 200));
    inner.offsetHeight = 215;
    inner.style.overflowX = 'auto';
    inner.style.overflowY = 'auto';
    inner.scrollWidth = 800;
    inner.clientWidth = 200;
    card.appendChild(inner);
    messages.appendChild(card);

    fireDoc(docListeners, 'pointerdown', { button: 0, target: inner });
    assert.ok(String(inner.className).split(' ').includes('scroll-active'));
    wheel(docListeners, inner, 100);
    assert.strictEqual(inner.scrollTop, 5);
    assert.strictEqual(messages.scrollTop, 0);
  });

  test('点进卡片之后滚轮才滚这张卡片；滚到它自己的末尾就停，面板原地不动', () => {
    const { messages, inner, card, docListeners } = mountPanel();
    // 落在标题栏上（不在滚动区里）也要能聚焦这张卡片。
    fireDoc(docListeners, 'pointerdown', { target: card });
    assert.ok(String(inner.className).split(' ').includes('scroll-active'),
      '聚焦的滚动区要能看出来（样式差异）');

    // 指针停在卡片**标题栏**上：仍在"卡片区域内"，滚的应该是卡片自己的滚动区。
    wheel(docListeners, card, 100);
    assert.strictEqual(inner.scrollTop, 100, '已聚焦 ⇒ 滚卡片');
    assert.strictEqual(messages.scrollTop, 0);

    inner.scrollTop = 400;                     // max = 600 − 200：卡片已经到底
    wheel(docListeners, card, 100);
    assert.strictEqual(inner.scrollTop, 400, '卡片到底了不再动');
    assert.strictEqual(messages.scrollTop, 0, '聚焦时面板必须原地不动（余量不再交给面板）');
  });

  // [CUSTOM- 2026-11-09] 用户报：点一条长助手消息（正文里嵌了 mermaid 图）的任何位置，
  // 焦点环都会跑到那张图上 —— 之后滚轮只滚图表。规则是「点中哪个滚动区才聚焦哪个」：
  // 图表本身被点中才算数，点正文 / 标题一律不替用户选一个内层滚动区（兜底只负责卡片视口）。
  test('点正文不接管卡片里嵌的图表；点中图表本身才聚焦', () => {
    const { messages, docListeners } = mountPanel();
    const prose = box('div', 'entry');
    const chart = clamped(box('div', 'mermaid-chart', 900, 300));
    chart.style.overflowY = 'auto';
    prose.appendChild(chart);
    messages.appendChild(prose);
    const active = () => String(chart.className).split(' ').includes('scroll-active');

    fireDoc(docListeners, 'pointerdown', { button: 0, target: prose });
    assert.strictEqual(active(), false, '点正文不该把焦点交给正文里的图表');

    fireDoc(docListeners, 'pointerdown', { button: 0, target: chart });
    assert.strictEqual(active(), true, '点中滚动区本身才聚焦');

    wheel(docListeners, chart, 100);
    assert.strictEqual(chart.scrollTop, 100, '聚焦后滚轮滚的是图表自己');
    assert.strictEqual(messages.scrollTop, 0, '面板原地不动');
  });

  test('聚焦内层重建后没有有效接替者 ⇒ 清掉半失效焦点并回落面板', () => {
    const { messages, inner, card, docListeners, observers } = mountPanel();
    fireDoc(docListeners, 'pointerdown', { button: 0, target: inner });
    card.removeChild(inner);
    observers[0]([]);
    assert.ok(!String(inner.className).split(' ').includes('scroll-active'));

    const event = wheel(docListeners, card, 100);
    assert.strictEqual(event.defaultPrevented, true);
    assert.strictEqual(messages.scrollTop, 100);
  });

  test('聚焦卡片时指针移出卡片区域 ⇒ 不再拦截，交回浏览器滚面板', () => {
    const { inner, card, messages, docListeners } = mountPanel();
    fireDoc(docListeners, 'pointerdown', { target: card });
    const event = wheel(docListeners, messages, 100);   // 落点在面板空白
    assert.strictEqual(event.defaultPrevented, false, '卡片之外交给浏览器默认（面板）');
    assert.strictEqual(inner.scrollTop, 0, '卡片不动');
  });

  test('点面板空白处 ⇒ 交还焦点，滚轮回到面板', () => {
    const { messages, inner, docListeners } = mountPanel();
    fireDoc(docListeners, 'pointerdown', { target: inner });
    fireDoc(docListeners, 'pointerdown', { target: messages });
    wheel(docListeners, inner, 100);
    assert.strictEqual(inner.scrollTop, 0);
    assert.strictEqual(messages.scrollTop, 100);
  });

  // [CUSTOM- 2026-10-29] 聚焦只认左键；再次左键点击同一张卡片取消聚焦，
  // 但框选文本 / 拖动 / 点交互控件不算。
  test('右键 / 中键不触发卡片聚焦，只有左键会', () => {
    const { inner, card, docListeners } = mountPanel();
    const active = () => String(inner.className).split(' ').includes('scroll-active');

    fireDoc(docListeners, 'pointerdown', { button: 2, target: card });
    assert.strictEqual(active(), false, '右键（上下文菜单）不聚焦');
    fireDoc(docListeners, 'pointerdown', { button: 1, target: card });
    assert.strictEqual(active(), false, '中键（自动滚动）不聚焦');
    fireDoc(docListeners, 'pointerdown', { button: 0, target: card });
    assert.strictEqual(active(), true, '左键聚焦');
  });

  test('中键落在未聚焦内层 ⇒ 原生滚动期间排除内层，下一次按下恢复原样式', () => {
    const { messages, inner, docListeners } = mountPanel();
    inner.style.overflow = 'auto';
    inner.style.overflowX = 'scroll';
    inner.style.overflowY = 'auto';
    const event = {
      button: 1, target: inner, defaultPrevented: false,
      preventDefault(): void { this.defaultPrevented = true; },
    };

    fireDoc(docListeners, 'pointerdown', event);
    assert.strictEqual(event.defaultPrevented, false, '必须保留浏览器原生中键自动滚动');
    assert.strictEqual(inner.style.overflow, 'clip');
    assert.ok(!String(inner.className).split(' ').includes('scroll-active'), '中键不改变焦点');

    fireDoc(docListeners, 'pointerdown', { button: 0, target: messages });
    assert.strictEqual(inner.style.overflow, 'auto');
    assert.strictEqual(inner.style.overflowX, 'scroll');
    assert.strictEqual(inner.style.overflowY, 'auto');
  });

  test('中键落在横向-only / 纵向嵌横向容器 ⇒ 保护完整候选链并逐一恢复', () => {
    const nested = mountPanel();
    nested.inner.style.overflow = 'auto';
    const pre = clampedX(box('pre', '', 0, 0));
    pre.style.overflow = 'auto';
    pre.style.overflowX = 'auto';
    pre.scrollWidth = 900;
    pre.clientWidth = 200;
    nested.inner.appendChild(pre);

    fireDoc(nested.docListeners, 'pointerdown', { button: 1, target: pre });
    assert.strictEqual(pre.style.overflow, 'clip');
    assert.strictEqual(nested.inner.style.overflow, 'clip', '横向子容器外的纵向祖先也要退出候选');
    fireDoc(nested.docListeners, 'pointerdown', { button: 0, target: nested.messages });
    assert.strictEqual(pre.style.overflow, 'auto');
    assert.strictEqual(pre.style.overflowX, 'auto');
    assert.strictEqual(nested.inner.style.overflow, 'auto');

    const horizontal = mountPanel();
    const wide = box('pre', '');
    wide.style.overflow = 'auto';
    wide.style.overflowX = 'scroll';
    wide.style.overflowY = 'visible';
    wide.scrollWidth = 900;
    wide.clientWidth = 200;
    horizontal.card.appendChild(wide);
    fireDoc(horizontal.docListeners, 'pointerdown', { button: 1, target: wide });
    assert.strictEqual(wide.style.overflow, 'clip');
    assert.strictEqual(horizontal.inner.style.overflow, undefined, '非祖先滚动区不受保护');
    fireDoc(horizontal.docListeners, 'pointerdown', { button: 0, target: horizontal.messages });
    assert.strictEqual(wide.style.overflow, 'auto');
    assert.strictEqual(wide.style.overflowX, 'scroll');
    assert.strictEqual(wide.style.overflowY, 'visible');
  });

  test('中键落在已聚焦内层 / 无内层滚动区 ⇒ 不做临时保护', () => {
    const { messages, inner, card, docListeners } = mountPanel();
    fireDoc(docListeners, 'pointerdown', { button: 0, target: inner });
    fireDoc(docListeners, 'pointerdown', { button: 1, target: inner });
    assert.strictEqual(inner.style.overflow, undefined);

    fireDoc(docListeners, 'pointerdown', { button: 0, target: messages });
    fireDoc(docListeners, 'pointerdown', { button: 1, target: card });
    fireDoc(docListeners, 'pointerdown', { button: 1, target: messages });
    assert.strictEqual(inner.style.overflow, undefined);
  });

  test('连续中键后再左键 ⇒ 先恢复可滚判据再聚焦，保护不残留', () => {
    const { messages, inner, docListeners } = mountPanel();
    inner.style.overflow = 'auto';
    inner.style.overflowY = 'auto';

    fireDoc(docListeners, 'pointerdown', { button: 1, target: inner });
    fireDoc(docListeners, 'pointerdown', { button: 1, target: inner });
    assert.strictEqual(inner.style.overflow, 'clip');
    fireDoc(docListeners, 'pointerdown', { button: 0, target: inner });
    assert.strictEqual(inner.style.overflow, 'auto');
    assert.strictEqual(inner.style.overflowY, 'auto');
    assert.ok(String(inner.className).split(' ').includes('scroll-active'),
      '恢复必须早于本次左键的最近滚动区判断');

    fireDoc(docListeners, 'pointerdown', { button: 0, target: messages });
    fireDoc(docListeners, 'pointerdown', { button: 1, target: inner });
    fireDoc(docListeners, 'pointerdown', { button: 0, target: messages });
    assert.strictEqual(inner.style.overflow, 'auto');
  });

  test('pointercancel / Escape ⇒ 取消中键手势时也恢复内层样式', () => {
    const { messages, inner, docListeners } = mountPanel();
    fireDoc(docListeners, 'pointerdown', { button: 1, target: inner });
    assert.strictEqual(inner.style.overflow, 'clip');
    fireDoc(docListeners, 'pointercancel', {});
    assert.strictEqual(inner.style.overflow, '');

    fireDoc(docListeners, 'pointerdown', { button: 1, target: inner });
    fireDoc(docListeners, 'keydown', { key: 'Escape', target: messages });
    assert.strictEqual(inner.style.overflow, '');
  });

  test('再次左键点击同一张卡片取消聚焦；拖动 / 框选文本 / 点控件时不取消', () => {
    const activeOf = (inner: StubNode) => String(inner.className).split(' ').includes('scroll-active');
    const click = (
      panel: ReturnType<typeof mountPanel>, target: StubNode,
      downX: number, downY: number, upX = downX, upY = downY,
    ) => {
      fireDoc(panel.docListeners, 'pointerdown', {
        button: 0, target, clientX: downX, clientY: downY, pointerId: 1,
      });
      fireDoc(panel.docListeners, 'pointerup', {
        button: 0, target, clientX: upX, clientY: upY, pointerId: 1,
      });
    };

    const p1 = mountPanel();
    click(p1, p1.card, 10, 10);
    assert.strictEqual(activeOf(p1.inner), true, '第一次点击聚焦');
    click(p1, p1.card, 10, 10);
    assert.strictEqual(activeOf(p1.inner), false, '第二次原地点击取消聚焦');

    const p2 = mountPanel();
    click(p2, p2.card, 10, 10);
    click(p2, p2.card, 10, 10, 30, 10);        // 移动 20px = 拖动 / 框选
    assert.strictEqual(activeOf(p2.inner), true, '拖动（框选文本）不取消聚焦');

    const p3 = mountPanel();
    click(p3, p3.card, 10, 10);
    p3.win.getSelection = () => ({ isCollapsed: false });
    click(p3, p3.card, 10, 10);
    assert.strictEqual(activeOf(p3.inner), true, '确实选中了文本 ⇒ 不取消聚焦');

    const p4 = mountPanel();
    click(p4, p4.card, 10, 10);
    const btn = new StubNode('button');
    p4.card.appendChild(btn);
    click(p4, btn, 10, 10);
    assert.strictEqual(activeOf(p4.inner), true, '点在卡片里的交互控件上 ⇒ 不取消聚焦（控件自己处理）');
  });

  test('原生横向 / 纵向滚动条点击不参与卡片聚焦或取消聚焦', () => {
    const p = mountPanel();
    const click = (target: StubNode, x: number, y: number) => {
      fireDoc(p.docListeners, 'pointerdown', { button: 0, target, clientX: x, clientY: y, pointerId: 1 });
      fireDoc(p.docListeners, 'pointerup', { button: 0, target, clientX: x, clientY: y, pointerId: 1 });
    };
    const active = () => String(p.inner.className).split(' ').includes('scroll-active');
    click(p.card, 10, 10);
    assert.strictEqual(active(), true);
    p.NS.scroll.setTail(true, false);

    p.inner.rectWidth = 200;
    p.inner.rectHeight = 200;
    p.inner.clientWidth = 180;
    p.inner.clientHeight = 180;
    click(p.inner, 50, 190);
    assert.strictEqual(active(), true, '底部横条不是二次点击卡片');
    click(p.inner, 190, 50);
    assert.strictEqual(active(), true, '右侧纵条不是二次点击卡片');

    p.messages.rectWidth = 400;
    p.messages.rectHeight = 400;
    p.messages.clientWidth = 380;
    p.messages.clientHeight = 380;
    click(p.messages, 390, 100);
    assert.strictEqual(active(), true, '面板滚动条也不清空卡片焦点');
    assert.strictEqual(p.NS.scroll.isTail(), true, '仅按下滚动条、尚未滚动时不误关 Tail');

    const unfocused = mountPanel();
    unfocused.inner.rectWidth = 200;
    unfocused.inner.rectHeight = 200;
    unfocused.inner.clientWidth = 180;
    unfocused.inner.clientHeight = 180;
    fireDoc(unfocused.docListeners, 'pointerdown', {
      button: 0, target: unfocused.inner, clientX: 50, clientY: 190,
    });
    assert.ok(!String(unfocused.inner.className).split(' ').includes('scroll-active'));
  });

  test('纯横向 / Shift+滚轮保持原生；不可取消事件不做补偿性程序滚动', () => {
    const { NS, messages, inner, docListeners } = mountPanel();
    NS.scroll.setTail(true, false);
    clampedX(inner);
    inner.style.overflowX = 'auto';
    inner.scrollWidth = 800;
    inner.clientWidth = 200;

    const horizontal = wheel(docListeners, inner, 0, { deltaX: 100 });
    const shift = wheel(docListeners, inner, 100, { shiftKey: true });
    const passive = wheel(docListeners, inner, 100, { deltaX: 50, cancelable: false });
    assert.strictEqual(horizontal.defaultPrevented, false);
    assert.strictEqual(shift.defaultPrevented, false);
    assert.strictEqual(passive.defaultPrevented, false);
    assert.strictEqual(messages.scrollTop, 0);
    assert.strictEqual(inner.scrollTop, 0);
    assert.strictEqual(inner.scrollLeft, 0, '原生输入不由 handler 改写，真实位移由 Chromium 探针验收');
    assert.strictEqual(NS.scroll.isTail(), true);
  });

  test('未聚焦卡片的斜向滚动 ⇒ 纵向滚面板、横向滚最近容器，等轴也不丢分量', () => {
    const { NS, messages, inner, docListeners } = mountPanel();
    NS.scroll.setTail(true, false);
    clampedX(inner);
    inner.style.overflowX = 'auto';
    inner.scrollWidth = 800;
    inner.clientWidth = 200;

    const dominantX = wheel(docListeners, inner, 60, { deltaX: 100 });
    assert.strictEqual(dominantX.defaultPrevented, true);
    assert.strictEqual(messages.scrollTop, 60);
    assert.strictEqual(inner.scrollTop, 0);
    assert.strictEqual(inner.scrollLeft, 100);
    assert.strictEqual(NS.scroll.isTail(), false);

    wheel(docListeners, inner, 50, { deltaX: 50 });
    assert.strictEqual(messages.scrollTop, 110);
    assert.strictEqual(inner.scrollLeft, 150);
  });

  test('已聚焦卡片的斜向滚动 ⇒ 纵向只滚内层、横向只滚落点容器，Tail 保持', () => {
    const { NS, messages, inner, docListeners } = mountPanel();
    clampedX(inner);
    inner.style.overflowX = 'auto';
    inner.scrollWidth = 800;
    inner.clientWidth = 200;
    fireDoc(docListeners, 'pointerdown', { button: 0, target: inner });
    NS.scroll.setTail(true, false);

    const event = wheel(docListeners, inner, 60, { deltaX: 100 });
    assert.strictEqual(event.defaultPrevented, true);
    assert.strictEqual(messages.scrollTop, 0);
    assert.strictEqual(inner.scrollTop, 60);
    assert.strictEqual(inner.scrollLeft, 100);
    assert.strictEqual(NS.scroll.isTail(), true);
  });

  test('流式卡片的内层滚动区自动跟到最后一行；已完成的卡片不追', () => {
    const live = mountPanel({ live: true });
    live.observers[0]([{ target: live.inner, addedNodes: [] }]);
    assert.strictEqual(live.inner.scrollTop, 400, '贴着自身底部的滚动区跟到内容末尾');

    const done = mountPanel();
    done.observers[0]([{ target: done.inner, addedNodes: [] }]);
    assert.strictEqual(done.inner.scrollTop, 0, '历史回放 / 已完成的卡片停在开头，不追尾');
  });

  test('用户在内层容器里自己滚上去了 ⇒ 不再自动追尾', () => {
    const live = mountPanel({ live: true });
    live.inner.scrollTop = 0;
    fireDoc(live.docListeners, 'scroll', { target: live.inner });   // 距底 400 ⇒ 不贴底
    live.inner.scrollHeight = 1200;                                  // 内容又长高
    live.observers[0]([{ target: live.inner, addedNodes: [] }]);
    assert.strictEqual(live.inner.scrollTop, 0, '用户自己的阅读位置不许被抢走');
  });
});

// [CUSTOM- rail.measure() 的**读写分离**。
//
// 旧版在同一个循环里读一次 getBoundingClientRect、紧接着写一次 dot.style.top —— 每一次样式写都
// 会让下一次布局读**强制重排**，于是 n 个标记 = n 次强制布局（长会话里点一次折叠就卡好几秒，
// 用户 2026-10-04 报的）。修法是分两遍：① 只读 ② 只写。
//
// 桩里量不了"重排"本身，但**量得了读写的时间线**：把每个节点的几何读取与每次样式写入都记进一条
// ops 时间线，然后数 "读→写→读" 的来回次数。旧版那是 O(标记数)，新版必须是常数级。
suite('rail: 量测读写分离 ()', () => {
  function mountRail(markCount: number): { NS: Record<string, any>; ops: string[] } {
    const ops: string[] = [];
    const read = (what: string): void => { ops.push('r:' + what); };
    const write = (what: string): void => { ops.push('w:' + what); };

    function styleStub(): Record<string, unknown> {
      const st: Record<string, unknown> = {};
      for (const prop of ['top', 'left', 'height', 'transform']) {
        Object.defineProperty(st, prop, {
          configurable: true,
          get: () => '',
          set: () => { write('style'); },
        });
      }
      return st;
    }

    function geoNode(className: string): Record<string, any> {
      const attrs: Record<string, string> = {};
      const node: Record<string, any> = {
        nodeType: 1, className, style: styleStub(), childNodes: [] as unknown[],
        textContent: '', tabIndex: -1, title: '',
        addEventListener: () => {}, removeEventListener: () => {},
        appendChild: (c: unknown) => { node.childNodes.push(c); return c; },
        // rebuild 在圆点上写 data-rail-index / title —— 少了 setAttribute 就会在**第一个**圆点上
        // 抛错（被 dom.schedule 的 try/catch 吞掉），表现成"探针里一个读都没有"。
        setAttribute: (k: string, v: string) => { attrs[k] = String(v); },
        getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
        removeAttribute: (k: string) => { delete attrs[k]; },
        querySelector: () => null, querySelectorAll: () => [] as unknown[],
        getBoundingClientRect: () => { read('rect'); return { top: 0, bottom: 0, height: 20 }; },
      };
      Object.defineProperty(node, 'offsetTop', { configurable: true, get: () => { read('top'); return 100; } });
      Object.defineProperty(node, 'offsetHeight', { configurable: true, get: () => { read('height'); return 30; } });
      Object.defineProperty(node, 'hidden', { configurable: true, get: () => false, set: () => { write('hidden'); } });
      Object.defineProperty(node, 'classList', {
        configurable: true,
        get: () => ({ add: () => { write('class'); }, remove: () => { write('class'); }, toggle: () => { write('class'); }, contains: () => false }),
      });
      return node;
    }

    const ids: string[] = [];
    const entries: Record<string, any> = {};
    const nodes: Record<string, any> = {};
    for (let i = 0; i < markCount; i++) {
      const id = 'e' + i;
      ids.push(id);
      entries[id] = { id, kind: i % 2 === 0 ? 'user' : 'assistant', text: 'line ' + i, at: i };
      nodes[id] = geoNode('entry');
    }
    const messages = geoNode('messages');
    messages.scrollTop = 0;
    const rail = geoNode('rail');
    const track = geoNode('rail-track');

    const NS: Record<string, any> = { dom: {}, transcriptView: {} };
    const win: Record<string, any> = {
      __vac: NS,
      requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
      setTimeout: () => 0, addEventListener: () => {}, getComputedStyle: () => ({ paddingBottom: '0px' }),
    };
    const doc: Record<string, any> = { createElement: () => geoNode('x'), addEventListener: () => {} };
    new Function('window', 'document', domClient)(win, doc);
    new Function('window', 'document', railClient)(win, doc);
    NS.transcriptView = {
      ordered: () => ids,
      entry: (id: string) => entries[id],
      node: (id: string) => nodes[id],
      resolvePendingFolds: () => {},
    };
    NS.rail.init(messages, rail, track);
    return { NS, ops };
  }

  test('一次全量量测里，"写之后再读"只出现常数次（旧版是 O(标记数)）', () => {
    const { NS, ops } = mountRail(24);
    ops.length = 0;
    NS.rail.invalidate();      // rebuild + measure（桩的 rAF 是同步的）
    // 数 "写→读" 的来回：旧版每个标记都要付一次。
    let flips = 0;
    let sawWrite = false;
    for (const op of ops) {
      if (op.startsWith('w:')) { sawWrite = true; continue; }
      if (sawWrite && op.startsWith('r:')) { flips += 1; sawWrite = false; }
    }
    assert.ok(ops.filter(o => o.startsWith('r:')).length > 0, '这一轮确实读了几何');
    assert.ok(ops.filter(o => o.startsWith('w:')).length > 0, '也确实写了圆点位置');
    assert.ok(flips <= 4,
      `一次量测里"写后再读"应当只剩常数次（收尾的 applyScroll/syncActive 那几下），实际 ${flips} 次 —— ` +
      '退回边读边写时它会随标记数增长（24 个标记 ≈ 24 次强制重排）');
  });
});

// [CUSTOM- 正文里的本地文件链接：点击要落到 `openFile`，不是 `openLink`。
//
// **这一条补的是半边链**。宿主侧（`markdown.ts` 写出 data-path）在同一天的 `chat-panel.test.ts`
// 里已经钉住了，但"点了之后客户端发什么"此前**从来没有测过**——`data-path` 这条委托从 039
// 起只服务工具卡 chip，而 chip 与正文链接是**两条渲染路径**（pitfalls #47）。两端各证一遍
// 不等于整条链通了（pitfalls #43），所以这里把点击真跑一次，断言发出去的消息形状。
suite('chat client logic: file links in prose (stub DOM)', () => {
  function clickOnAttr(attr: string, value: string, extra?: [string, string]) {
    const harness = loadClient();
    const root = new StubNode('div');
    const target = new StubNode('a');
    target.setAttribute(attr, value);
    if (extra) { target.setAttribute(extra[0], extra[1]); }
    root.appendChild(target);
    harness.NS.links.installDelegatedHandlers(root);

    const sent: Array<Record<string, unknown>> = [];
    harness.NS.bridge.post = (msg: Record<string, unknown>) => { sent.push(msg); };
    harness.NS.bridge.postForSession = (msg: Record<string, unknown>) => { sent.push(msg); };
    dispatchClick(target, harness.docListeners);
    return sent;
  }

  test('a data-path link asks to open the file at its line', () => {
    assert.deepStrictEqual(clickOnAttr('data-path', 'GOAL.md', ['data-line', '74']), [
      { type: 'openFile', path: 'GOAL.md', line: 74 },
    ]);
  });

  test('without a line the request carries no line at all', () => {
    assert.deepStrictEqual(clickOnAttr('data-path', 'docs/notes.md'), [
      { type: 'openFile', path: 'docs/notes.md', line: undefined },
    ]);
  });

  // [CUSTOM- 2026-10-29：引用标签带行区间时，openFile 要把 endLine 一起带上；
  // 没有 endLine 的消息形状必须保持原样（不能多一个 undefined 键）。
  test('a data-end-line link asks for the whole range', () => {
    const harness = loadClient();
    const root = new StubNode('div');
    const target = new StubNode('button');
    target.setAttribute('data-path', 'GOAL.md');
    target.setAttribute('data-line', '12');
    target.setAttribute('data-end-line', '40');
    root.appendChild(target);
    harness.NS.links.installDelegatedHandlers(root);

    const sent: Array<Record<string, unknown>> = [];
    harness.NS.bridge.post = (msg: Record<string, unknown>) => { sent.push(msg); };
    harness.NS.bridge.postForSession = (msg: Record<string, unknown>) => { sent.push(msg); };
    dispatchClick(target, harness.docListeners);
    assert.deepStrictEqual(sent, [
      { type: 'openFile', path: 'GOAL.md', line: 12, endLine: 40 },
    ]);
  });

  test('a data-href link still takes the external channel', () => {
    assert.deepStrictEqual(clickOnAttr('data-href', 'https://example.com'), [
      { type: 'openLink', href: 'https://example.com' },
    ]);
  });

  /** 沿祖先链派发 mousedown，返回 preventDefault 是否被调用。 */
  function dispatchMouseDown(target: StubNode, button: number): boolean {
    const path: StubNode[] = [];
    for (let node: StubNode | null = target; node; node = node.parentNode) { path.push(node); }
    let prevented = false;
    const event = {
      target,
      button,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { /* nothing to stop in the stub */ },
    };
    for (const node of path) { node.dispatch('mousedown', event); }
    return prevented;
  }

  // [CUSTOM- 2026-12-03 鼠标点链接时取消 mousedown 的默认动作（= 不聚焦）：
  // 锚点聚焦会让浏览器把它 scrollIntoView，并把正文的 content-visibility 从 auto 翻成
  // visible —— 高度一变，整张消息卡片就"向上跳动"（用户报的）。
  test('pressing a link never focuses it, so the card cannot jump', () => {
    const harness = loadClient();
    const root = new StubNode('div');
    const link = new StubNode('a');
    link.setAttribute('data-path', 'GOAL.md');
    const text = new StubNode('span');
    root.appendChild(link);
    root.appendChild(text);
    harness.NS.links.installDelegatedHandlers(root);

    assert.strictEqual(dispatchMouseDown(link, 0), true, 'left press on a link is cancelled');
    assert.strictEqual(dispatchMouseDown(text, 0), false, 'plain text keeps native behaviour');
    assert.strictEqual(dispatchMouseDown(link, 2), false, 'right press is not ours');
  });
});

// [CUSTOM- 右键菜单「按上下文给项」。
//
// 用户报：「用户消息的悬浮卡片，鼠标右键弹出的 Copy 现在是灰置的，需要支持拷贝消息」。
// `Copy`（复制**选区**）在没选区时禁用是 067 故意的（装作能用比禁用更糟），问题在**菜单里除了
// 它 + Select all 什么都没有**：置顶悬浮卡是另一棵树（.sticky-user > .sticky-card > .sticky-body >
// 克隆体），而卡片外壳不带 `data-entry-id` —— 用户右键点的往往正是那圈留白/边框，于是「复制
// 这条消息」这件事在这一处**完全不可达**。卡片的 `data-sticky-id` 就是这条记录的 id（stickyUser
// 写上的），菜单把它一起认下来即可。
suite('chat client logic: context menu items (stub DOM, )', () => {
  const text = '把这条消息拷走';

  function withEntry() {
    const messages = new StubNode('div');
    messages.className = 'messages';
    const pop = popoverElements();
    // [CUSTOM- 2026-12-03 右键菜单需要真实渲染二级菜单的测试（分组 / 颜色）。
    const ctxMenu = new StubNode('div');
    ctxMenu.className = 'ctx-menu';
    ctxMenu.hidden = true;
    const ctxItems = new StubNode('div');
    ctxItems.className = 'ctx-items';
    ctxMenu.appendChild(ctxItems);
    const harness = loadClient({ messages, popover: pop.root, ctxMenu });
    const { NS } = harness;
    NS.popover.install();
    NS.contextMenu.install();
    // Claude 支持消息级 fork；测试菜单动作时先把这个能力位打开（这个 harness 没接输入卡）。
    NS.composer.canForkAtMessage = () => true;
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    // 记录的正文要**真的进过转录**（entry(id) 才解析得到）—— 这是 067 那条老路
    // 「entryTextOf → transcriptView.entry」的前提，桩里同样要走一遍。
    NS.transcriptView.init(messages);
    NS.transcriptView.append({ id: 'u1', kind: 'user', at: 1, text }, undefined);
    return {
      NS, posted, pop, messages, win: harness.win, doc: harness.doc,
      docListeners: harness.docListeners, ctxMenu, ctxItems,
    };
  }

  function labels(items: Array<{ label?: string; separator?: boolean }>): string {
    return items.filter(i => !i.separator).map(i => i.label).join(' / ');
  }

  // [CUSTOM- 2026-11-16] 放大层右键：复制图片 / 关闭。
  test('the image lightbox offers Copy image and Close', () => {
    const { NS } = withEntry();
    const overlay = new StubNode('div');
    overlay.className = 'image-lightbox';
    const image = new StubNode('img');
    image.className = 'image-lightbox-img';
    overlay.appendChild(image);

    let copied = 0;
    let closed = 0;
    NS.lightbox = {
      copy: () => { copied += 1; },
      close: () => { closed += 1; },
    };
    const items = NS.contextMenu.itemsFor(image) as Array<{ label: string; run: () => void }>;
    assert.strictEqual(labels(items), 'Copy image / Close');
    items[0].run();
    items[1].run();
    assert.strictEqual(copied, 1);
    assert.strictEqual(closed, 1);
  });

  test('a record node offers Copy message', () => {
    const { NS, posted } = withEntry();
    const record = new StubNode('div');
    record.setAttribute('data-entry-id', 'u1');

    const items = NS.contextMenu.itemsFor(record) as Array<{ label: string; run: () => void }>;
    const copyMessage = items.find(i => i.label === 'Copy message');
    assert.ok(copyMessage, `expected Copy message, got: ${labels(items)}`);
    copyMessage.run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text }], 'the record正文 goes to the clipboard channel');
  });

  // [CUSTOM- 2026-12-03 链接的两种通道各有一条可复制的地址：data-href 是外部链接，
  // data-path 是本地文件（正文链接 / 引用 chip / 工具卡 locations）。后者此前没有菜单项。
  test('a data-href link offers Copy link address', () => {
    const { NS, posted } = withEntry();
    const link = new StubNode('a');
    link.setAttribute('data-href', 'https://example.com/x');
    const items = NS.contextMenu.itemsFor(link) as Array<{ label: string; run: () => void }>;
    const item = items.find(i => i.label === 'Copy link address');
    assert.ok(item, `expected Copy link address, got: ${labels(items)}`);
    item.run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text: 'https://example.com/x' }]);
  });

  test('a data-path link offers Copy path, with the line range when it has one', () => {
    const { NS, posted } = withEntry();
    const link = new StubNode('a');
    link.setAttribute('data-path', 'src/a.ts');
    link.setAttribute('data-line', '12');
    link.setAttribute('data-end-line', '20');
    const items = NS.contextMenu.itemsFor(link) as Array<{ label: string; run: () => void }>;
    const item = items.find(i => i.label === 'Copy path');
    assert.ok(item, `expected Copy path, got: ${labels(items)}`);
    item.run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text: 'src/a.ts:12-20' }]);
  });

  test('a data-path link without line info copies the bare path', () => {
    const { NS, posted } = withEntry();
    const link = new StubNode('a');
    link.setAttribute('data-path', 'src/a.ts');
    const items = NS.contextMenu.itemsFor(link) as Array<{ label: string; run: () => void }>;
    const item = items.find(i => i.label === 'Copy path');
    assert.ok(item, `expected Copy path, got: ${labels(items)}`);
    item.run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text: 'src/a.ts' }]);
  });

  test('an assistant record offers Fork from here; a user record does not', () => {
    const { NS, posted } = withEntry();
    // 会话作用域消息走 postForSession（宿主按 sessionId 校验后处理）；桩里两条都要接住。
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    NS.transcriptView.append(
      { id: 'a1', kind: 'assistant', at: 2, text: 'answer', streaming: false }, undefined);

    const assistant = new StubNode('div');
    assistant.setAttribute('data-entry-id', 'a1');
    const items = NS.contextMenu.itemsFor(assistant) as Array<{ label: string; run: () => void }>;
    const fork = items.find(i => i.label === 'Fork from here');
    assert.ok(fork, `expected Fork from here, got: ${labels(items)}`);
    fork.run();
    // The panel only names the record; the host looks up that entry's ACP messageId.
    assert.deepStrictEqual(posted, [{ type: 'forkFromMessage', entryId: 'a1' }]);

    const user = new StubNode('div');
    user.setAttribute('data-entry-id', 'u1');
    const userItems = NS.contextMenu.itemsFor(user) as Array<{ label: string }>;
    assert.ok(!userItems.some(i => i.label === 'Fork from here'), 'a user record is not a fork point');
  });

  test('a user record offers Rewind to here, and only posts after confirming', () => {
    const { NS, posted, pop } = withEntry();
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    const user = new StubNode('div');
    user.setAttribute('data-entry-id', 'u1');
    const items = NS.contextMenu.itemsFor(user) as Array<{ label: string; run: (event?: unknown) => void }>;
    assert.ok(!items.some(i => i.label === 'Fork from here'), 'a user record is not a fork point');
    const rewind = items.find(i => i.label === 'Rewind to here');
    assert.ok(rewind, `expected Rewind to here, got: ${labels(items)}`);

    rewind.run();
    assert.deepStrictEqual(posted, [], 'the rewind waits for the confirmation');
    popoverButton(pop.root, 'cancel')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [], 'Cancel sends nothing');

    rewind.run();
    popoverButton(pop.root, 'confirm')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [{ type: 'rewindTo', entryId: 'u1' }],
      'the host looks up the text and the fork point from the record');
  });

  test('an agent without message-level fork explains instead of posting', () => {
    const { NS, posted, pop } = withEntry();
    NS.composer.canForkAtMessage = () => false;
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    NS.transcriptView.append(
      { id: 'a1', kind: 'assistant', at: 2, text: 'answer', streaming: false }, undefined);

    const assistant = new StubNode('div');
    assistant.setAttribute('data-entry-id', 'a1');
    const items = NS.contextMenu.itemsFor(assistant) as Array<{ label: string; run: (e?: unknown) => void }>;
    const fork = items.find(i => i.label === 'Fork from here');
    assert.ok(fork, `expected Fork from here, got: ${labels(items)}`);
    fork.run({});
    assert.deepStrictEqual(posted, [], 'no fork request is sent for an unsupported agent');
    assert.ok(String(pop.root.textContent || '').includes('Not supported'),
      'the panel explains why instead of silently doing nothing');
  });

  test('Side Chat with Selection captures the source session and selection when the menu opens', () => {
    const { NS, posted, messages, win } = withEntry();
    let current = 'main-1';
    let selected = 'chosen text';
    NS.bridge.currentSessionId = () => current;
    win.getSelection = () => ({ toString: () => selected });
    const record = new StubNode('div');
    record.setAttribute('data-entry-id', 'u1');
    messages.appendChild(record);

    const items = NS.contextMenu.itemsFor(record) as Array<{ label: string; run: () => void }>;
    const open = items.find(item => item.label === 'Side Chat with Selection');
    assert.ok(open, `expected the Side selection action, got: ${labels(items)}`);
    current = 'main-2';
    selected = 'changed after opening';
    open.run();
    assert.deepStrictEqual(posted, [{
      type: 'openSide', sessionId: 'main-1', selectedText: 'chosen text',
    }]);
    assert.ok(!('entryId' in posted[0]), 'Side always forks from the session tail, not the selected record');

    selected = '';
    assert.ok(!NS.contextMenu.itemsFor(record).some((item: { label: string }) =>
      item.label === 'Side Chat with Selection'), 'an empty selection has no Side action');
    selected = 'outside messages';
    const outside = new StubNode('div');
    assert.ok(!NS.contextMenu.itemsFor(outside).some((item: { label: string }) =>
      item.label === 'Side Chat with Selection'), 'selections outside the transcript have no Side action');
  });

  test('Side Chat hides both recursive Side and ordinary message fork actions', () => {
    const { NS, messages, win, doc } = withEntry();
    doc.body.className = 'surface-side';
    NS.bridge.currentSessionId = () => 'side-1';
    win.getSelection = () => ({ toString: () => 'selected in Side' });
    NS.transcriptView.append(
      { id: 'a1', kind: 'assistant', at: 2, text: 'answer', streaming: false }, undefined);
    const record = new StubNode('div');
    record.setAttribute('data-entry-id', 'a1');
    messages.appendChild(record);

    const items = NS.contextMenu.itemsFor(record) as Array<{ label: string }>;
    assert.ok(!items.some(item => item.label === 'Side Chat with Selection'));
    assert.ok(!items.some(item => item.label === 'Fork from here'));
  });

  test('the sticky card offers it from its own whitespace (197)', () => {
    const { NS, posted } = withEntry();
    // 卡片的留白：既不在克隆体里，也不带 data-entry-id —— 正是用户右键点中的那一处。
    const card = new StubNode('div');
    card.className = 'sticky-card';
    card.setAttribute('data-sticky-id', 'u1');
    const body = new StubNode('div');
    body.className = 'sticky-body';
    card.appendChild(body);
    const blank = new StubNode('div');
    body.appendChild(blank);

    const items = NS.contextMenu.itemsFor(blank) as Array<{ label: string; run: () => void }>;
    const copyMessage = items.find(i => i.label === 'Copy message');
    assert.ok(copyMessage, `expected Copy message, got: ${labels(items)}`);
    copyMessage.run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text }]);
  });

  test('a card whose record is gone degrades to the old menu', () => {
    const { NS } = withEntry();
    const card = new StubNode('div');
    card.className = 'sticky-card';
    card.setAttribute('data-sticky-id', 'gone');
    const blank = new StubNode('div');
    card.appendChild(blank);

    const items = NS.contextMenu.itemsFor(blank) as Array<{ label: string }>;
    assert.ok(!items.some(i => i.label === 'Copy message'),
      `an unknown id must not offer a copy that would copy nothing: ${labels(items)}`);
  });

  // [CUSTOM- 四个上下文专属格（用户报的"有个 Copy 但点不动"就出在前两处：
  // 右键时通常没有选区，通用的 Copy 只会灰着）。
  test('大纲行：Copy 拷这一条的正文（不是选区，也不需要选区）', () => {
    const { NS, posted } = withEntry();
    const row = new StubNode('button');
    row.className = 'outline-item kind-user';
    row.setAttribute('data-jump-id', 'u1');
    const label = new StubNode('span');
    label.className = 'outline-text';
    label.textContent = '截断的标题…';
    row.appendChild(label);

    const items = NS.contextMenu.itemsFor(label) as Array<{ label: string; disabled?: boolean; run: () => void }>;
    assert.strictEqual(labels(items), 'Copy', '这一格只有 Copy');
    assert.ok(!items[0].disabled, '没有选区也必须可点');
    items[0].run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text }], '拷的是整条正文');
  });

  test('地址栏：Copy 拷它正显示的目录路径', () => {
    const { NS, posted } = withEntry();
    const addr = new StubNode('button');
    addr.className = 'session-title';                 // body.ts 的 #cwdBtn
    addr.textContent = 'D:\\\\work\\\\demo';

    const items = NS.contextMenu.itemsFor(addr) as Array<{ label: string; run: () => void }>;
    assert.strictEqual(labels(items), 'Copy');
    items[0].run();
    assert.deepStrictEqual(posted, [{ type: 'copy', text: 'D:\\\\work\\\\demo' }]);
  });

  test('会话 tab：Rename 置顶 / Mark as unread / 新建 / Duplicate / Copy cwd / Copy ID / Close 置底', () => {
    const { NS, posted, pop } = withEntry();
    // 这两条是会话作用域消息（宿主按 sessionId 校验后处理），桩里也要接住。
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    const tab = new StubNode('button');
    tab.className = 'tab';
    tab.setAttribute('data-session-id', 's1');
    tab.setAttribute('data-cwd', '/work/alpha');
    const tabLabel = new StubNode('span');
    tabLabel.className = 'tab-label';
    tabLabel.textContent = 'alpha one';
    tab.appendChild(tabLabel);

    const items = (NS.contextMenu.itemsFor(tabLabel) as Array<{
      label: string; disabled?: boolean; separator?: boolean; run: (event?: unknown) => void;
    }>).filter(item => !item.separator);
    assert.strictEqual(labels(items),
      'Rename / Mark as unread / New Session to the Right / New Session in This Folder / Duplicate / '
      + 'Group / Open working directory / Copy working directory / Copy Session ID / Close');

    // 0 Rename：先出面板内输入浮层，提交时才发消息。
    items[0].run();
    assert.deepStrictEqual(posted.filter(m => m.type === 'renameSession'), [],
      '改名先出面板内输入浮层，提交前不发消息');
    assert.strictEqual(pop.input.value, 'alpha one');
    pop.input.value = 'renamed';
    pop.input.dispatch('keydown', {
      key: 'Enter', preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted[0], { type: 'renameSession', sessionId: 's1', title: 'renamed' });

    items[1].run();
    assert.deepStrictEqual(posted[1], { type: 'markUnread', sessionId: 's1' },
      'Mark as unread 只报给宿主，不自己改本地状态');

    // [CUSTOM- 2026-11-12：两个 "New Session" 都变成**本地草稿**，插在被右键的 tab 右边，
    // 不再直接让宿主建会话（发出首条消息才创建）。
    const started: Array<string | undefined> = [];
    const placed: Array<[string, string]> = [];
    NS.draft = {
      start: (cwd?: string) => {
        started.push(cwd);
        return { draftId: 'd9', cwd: cwd || null };
      },
    };
    NS.tabs.placeDraftAfter = (draftId: string, anchorId: string) => { placed.push([draftId, anchorId]); };
    const before = posted.length;
    items[2].run();
    assert.deepStrictEqual(started, [undefined], 'New Session to the Right 使用默认目录');
    assert.deepStrictEqual(placed, [['d9', 's1']], '草稿插在这个 tab 右边');
    assert.strictEqual(posted.length, before, '不经过宿主、不建会话');
    items[3].run();
    assert.deepStrictEqual(started, [undefined, '/work/alpha'], 'New Session in This Folder 只预填目录');
    assert.strictEqual(posted.length, before, '同样只开草稿，不建会话');

    items[4].run();
    assert.deepStrictEqual(posted[before], { type: 'duplicateSession', sessionId: 's1' },
      '复制会话走 session/fork（保留上下文与消息记录）');
    items[6].run();
    assert.deepStrictEqual(posted[before + 1], { type: 'openDirectory', path: '/work/alpha' },
      'Open working directory 把 data-cwd 交给宿主，由宿主用文件管理器打开');
    items[7].run();
    assert.deepStrictEqual(posted[before + 2], { type: 'copy', text: '/work/alpha' },
      'Copy working directory 拷的是 data-cwd');
    items[8].run();
    assert.deepStrictEqual(posted[before + 3], { type: 'copy', text: 's1' },
      '复制的是数据上的 sessionId，不是标签文字');

    // 已经是未读 ⇒ Mark as unread 置灰；没有 cwd ⇒ 打开/复制工作目录置灰。
    const unreadTab = new StubNode('button');
    unreadTab.className = 'tab';
    unreadTab.setAttribute('data-session-id', 's2');
    const unreadDot = new StubNode('span');
    unreadDot.className = 'tab-dot attention';
    unreadTab.appendChild(unreadDot);
    const unreadItems = NS.contextMenu.itemsFor(unreadDot) as Array<{ label: string; disabled?: boolean }>;
    assert.strictEqual(unreadItems.find(i => i.label === 'Mark as unread')!.disabled, true);
    assert.strictEqual(unreadItems.find(i => i.label === 'Open working directory')!.disabled, true);
    assert.strictEqual(unreadItems.find(i => i.label === 'Copy working directory')!.disabled, true);

    const draft = new StubNode('button');
    draft.className = 'tab tab-draft';
    draft.setAttribute('data-draft-id', 'd1');
    const draftItems = NS.contextMenu.itemsFor(draft) as Array<{ label: string }>;
    assert.strictEqual(labels(draftItems), 'Close', '草稿没有会话可新建/复制/改名');
  });

  // [CUSTOM- 2026-12-03 分组：页签右键的「Group」一级菜单 + 组图标的颜色二级菜单。
  test('tab menu creates/moves groups; the pill menu renames and recolors them', () => {
    const { NS, posted, pop } = withEntry();
    const tab = new StubNode('button');
    tab.className = 'tab';
    tab.setAttribute('data-session-id', 's1');

    let items = NS.contextMenu.itemsFor(tab) as Array<{
      label: string; disabled?: boolean; children?: Array<{
        label: string; disabled?: boolean; swatch?: string; run: (event?: unknown) => void;
      }>;
      run: (event?: unknown) => void;
    }>;
    const groupMenu = items.find(i => i.label === 'Group');
    assert.ok(groupMenu && groupMenu.children, `the tab menu has a Group submenu: ${labels(items)}`);
    const create = groupMenu!.children!.find(i => i.label === 'New Group…');
    assert.ok(create, 'new group lives in the submenu');
    create!.run({});
    pop.input.value = 'Core';
    pop.input.dispatch('keydown', {
      key: 'Enter', preventDefault: () => {}, stopPropagation: () => {},
    });
    const saved = posted.filter(m => m.type === 'setUiPref').pop() as {
      tabGroups: { groups: Array<{ id: string; name: string; color: string }>; assignments: Record<string, string> };
    };
    assert.strictEqual(saved.tabGroups.groups[0].name, 'Core');
    const groupId = saved.tabGroups.groups[0].id;
    assert.strictEqual(saved.tabGroups.assignments.s1, groupId);

    items = NS.contextMenu.itemsFor(tab) as typeof items;
    const groupMenu2 = items.find(i => i.label === 'Group')!;
    assert.ok(groupMenu2.children!.some(i => i.label === 'In Group: Core' && i.disabled),
      `the current group is shown disabled: ${labels(groupMenu2.children!)}`);
    assert.ok(groupMenu2.children!.some(i => i.label === 'Remove from Group'));

    const pill = new StubNode('button');
    pill.className = 'tab-group-pill';
    pill.setAttribute('data-group-pill', '');
    pill.setAttribute('data-group-id', groupId);
    const pillItems = NS.contextMenu.itemsFor(pill) as typeof items;
    assert.strictEqual(pillItems[0].label, 'Rename Group…');
    const colorMenu = pillItems.find(i => i.label === 'Color');
    assert.ok(colorMenu && colorMenu.children, 'colors live in a submenu');
    assert.ok(colorMenu!.children!.some(i => i.label === 'Blue' && i.disabled && i.swatch));
    colorMenu!.children!.find(i => i.label === 'Purple')!.run();
    const recolored = posted.filter(m => m.type === 'setUiPref').pop() as typeof saved;
    assert.strictEqual(recolored.tabGroups.groups[0].color, 'purple');
    assert.ok(pillItems.some(i => i.label === 'Delete Group'));
  });

  // [CUSTOM- 2026-12-03 用户报：鼠标从一级菜单移向二级菜单、还没点菜单就消失了。
  // 根因是二级菜单的子项也挂了 mouseenter → closeSub；这里钉住"子项悬停不关自己的菜单"。
  test('hovering a submenu item keeps its submenu open', () => {
    const { ctxItems, ctxMenu, docListeners } = withEntry();
    const tab = new StubNode('button');
    tab.className = 'tab';
    tab.setAttribute('data-session-id', 's1');
    for (const fn of docListeners.contextmenu ?? []) {
      fn({ target: tab, preventDefault: () => {}, clientX: 20, clientY: 20 });
    }
    assert.strictEqual(ctxMenu.hidden, false, 'the context menu opens');
    const groupParent = ctxItems.childNodes.find(b => b.textContent.includes('Group'))!;
    assert.ok(groupParent, 'the Group parent item is rendered');
    groupParent.dispatch('mouseenter', {});
    const sub = ctxMenu.childNodes.find(c => c.className === 'ctx-submenu')!;
    assert.strictEqual(sub.hidden, false, 'hovering the parent opens the submenu');
    const child = sub.childNodes.find(c => c.textContent.includes('New Group'))!;
    assert.ok(child, 'the submenu has its first child');
    child.dispatch('mouseenter', {});
    assert.strictEqual(sub.hidden, false, 'hovering a child must not close its own submenu');
  });

  test('Side tab menus retain only copy and close actions', () => {
    const { NS, doc } = withEntry();
    doc.body.className = 'surface-side';
    const tab = new StubNode('button');
    tab.className = 'tab';
    tab.setAttribute('data-session-id', 'side-1');
    tab.setAttribute('data-cwd', '/work/main');
    const items = NS.contextMenu.itemsFor(tab) as Array<{ label: string }>;
    assert.strictEqual(labels(items), 'Open working directory / Copy working directory / Copy Session ID / Close');
  });

  test('历史列表行：右键也给 Archive / Delete / Rename（键盘用户的入口）', () => {
    const { NS, posted, pop } = withEntry();
    const row = new StubNode('button');
    row.className = 'outline-item';
    row.setAttribute('data-open-session', 'a1');
    row.setAttribute('data-open-agent', 'Claude Code');
    row.setAttribute('data-open-title', 'alpha one');

    const items = NS.contextMenu.itemsFor(row) as Array<{ label: string; run: () => void }>;
    assert.strictEqual(labels(items), 'Archive / Delete / Rename');
    items[0].run();
    items[1].run();
    assert.deepStrictEqual(posted.filter(m => m.type === 'deleteSession'), [],
      '右键 Delete 也先出面板内确认');
    popoverButton(pop.root, 'confirm')!.dispatch('click', {
      preventDefault: () => {}, stopPropagation: () => {},
    });
    items[2].run();
    assert.deepStrictEqual(posted.filter(m => m.type === 'renameSession'), [],
      '右键 Rename 同样先出输入浮层');
    assert.strictEqual(pop.input.value, 'alpha one');
    pop.input.value = 'renamed';
    pop.input.dispatch('keydown', {
      key: 'Enter', preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.deepStrictEqual(posted, [
      { type: 'archiveSession', sessionId: 'a1' },
      // 删除要连 agent 一起动，所以带上这一行属于哪个 agent（行上的 data-open-agent）。
      { type: 'deleteSession', sessionId: 'a1', agentName: 'Claude Code' },
      { type: 'renameSession', sessionId: 'a1', title: 'renamed' },
    ]);
  });

  // [CUSTOM- 用户报：「会话里有消息更新时，右键页签的菜单会被关掉」。
  // 根因是 document 的 capture scroll 监听：流式输出每来一片，记录区（或卡片内层）就自动
  // 追尾滚动一次。菜单/浮层是 position:fixed，不会跟着记录滚动漂移，这类 scroll 不该算数。
  test('streaming scroll inside the transcript does not dismiss the context menu', () => {
    const messages = new StubNode('div');
    messages.className = 'messages';
    const menu = new StubNode('div');
    menu.className = 'ctx-menu';
    const items = new StubNode('div');
    items.className = 'ctx-items';
    menu.appendChild(items);
    const h = loadClient({ ctxMenu: menu, messages });
    h.NS.contextMenu.install();

    for (const listener of h.docListeners.contextmenu ?? []) {
      listener({ target: messages, clientX: 4, clientY: 4, preventDefault: () => {} });
    }
    assert.strictEqual(menu.hidden, false, 'the menu opens');

    const card = new StubNode('div');
    card.className = 'tool-body';
    messages.appendChild(card);
    for (const listener of h.docListeners.scroll ?? []) { listener({ target: card }); }
    assert.strictEqual(menu.hidden, false, 'auto-follow scroll leaves it open');

    for (const listener of h.docListeners.scroll ?? []) { listener({ target: new StubNode('div') }); }
    assert.strictEqual(menu.hidden, true, 'scroll elsewhere still dismisses');
  });

  test('streaming scroll inside the transcript does not dismiss an open popover', () => {
    const messages = new StubNode('div');
    messages.className = 'messages';
    const pop = popoverElements();
    const h = loadClient({ popover: pop.root, messages });
    h.NS.popover.install();
    h.NS.popover.prompt({
      title: 'Rename Session', value: 'alpha', anchor: new StubNode('button'),
      onSubmit: () => {},
    });
    assert.strictEqual(pop.root.hidden, false, 'the popover opens');

    for (const listener of h.docListeners.scroll ?? []) { listener({ target: messages }); }
    assert.strictEqual(pop.root.hidden, false, 'streaming scroll leaves the rename input open');

    for (const listener of h.docListeners.scroll ?? []) { listener({ target: new StubNode('div') }); }
    assert.strictEqual(pop.root.hidden, true, 'scroll elsewhere still dismisses');
  });
});

// [CUSTOM- 右侧大纲栏的**开/关**按会话记（+ 一个默认值），而且"关"必须落盘。
//
// 用户报的两条是同一个根因：关侧栏只改 isOpen（`mode` 仍是 sidebar），于是
// ① 重启后 applyPrefs 把它重新算成 `mode === 'sidebar'` ⇒ 自己回来；
// ② 宿主的 `uiPrefs` 是**广播**的（任何 `setUiPref` 之后都回一次），客户端收到就走 applyPrefs
// ⇒ 点一下 Times（200 起它会发 setUiPref）/ 拖一下 tab（198）就能让刚关掉的侧栏弹回来。
suite('chat client logic: 大纲侧栏的开/关按会话记（stub DOM, ）', () => {
  function sideOutline() {
    const mk = (cls: string) => { const n = new StubNode('div'); n.className = cls; return n; };
    const drawer = mk('div');
    const drawerHead = mk('outline-head'); drawerHead.appendChild(mk('outline-head-info'));
    drawer.appendChild(drawerHead);
    drawer.appendChild(mk('outline-list'));
    const sidebar = mk('div');
    const sideHead = mk('outline-head'); sideHead.appendChild(mk('outline-head-info'));
    sidebar.appendChild(sideHead);
    sidebar.appendChild(mk('outline-list'));
    const els: Record<string, StubNode> = {
      outline: drawer,
      outlineSidebar: sidebar,
      outlineBtn: new StubNode('button'),
      outlinePin: new StubNode('button'),
      outlineUnpin: new StubNode('button'),
      outlineResize: new StubNode('div'),
      messageArea: new StubNode('div'),
    };
    const harness = loadClient(els, { syncFrames: true });
    const NS = harness.NS;
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (m: Record<string, unknown>) => { posted.push(m); };
    NS.transcriptView.init(new StubNode('div'));
    // 有锚点侧栏才可能可见（081：没有可导航的东西就不显示）。
    NS.transcriptView.append({ id: 'u1', kind: 'user', at: 1, text: 'hi' }, undefined);
    NS.transcriptView.append({ id: 'a1', kind: 'assistant', at: 2, text: 'yo' }, undefined);
    NS.outline.init(new StubNode('div'), drawer, els.outlineBtn);
    NS.outline.invalidate();
    return { NS, sidebar, posted };
  }

  const visible = (sidebar: StubNode) => sidebar.hidden === false;

  test('①回话只是收敛：不许把刚关掉的侧栏打开（点 Times / 拖 tab 都会引发一次这样的回话）', () => {
    const h = sideOutline();
    h.NS.outline.applyPrefs({
      outlineMode: 'sidebar', outlineOpenBySession: { s1: false }, outlineOpenDefault: false,
    });
    h.NS.outline.setSession('s1');
    assert.strictEqual(h.NS.outline.isOpen(), false, '这个会话记的是"关"');
    assert.strictEqual(visible(h.sidebar), false);

    // 宿主广播回来的那一次（内容一模一样）
    h.NS.outline.applyPrefs({
      outlineMode: 'sidebar', outlineWidth: 240,
      outlineOpenBySession: { s1: false }, outlineOpenDefault: false,
    });
    assert.strictEqual(h.NS.outline.isOpen(), false, '回话不是"打开"的命令 —— 这正是用户报的第 1 条');
    assert.strictEqual(visible(h.sidebar), false);
  });

  test('②每个会话各自记着；没有记录的会话跟默认值', () => {
    const h = sideOutline();
    h.NS.outline.applyPrefs({
      outlineMode: 'sidebar', outlineOpenBySession: { A: true }, outlineOpenDefault: false,
    });
    h.NS.outline.setSession('A');
    assert.strictEqual(visible(h.sidebar), true, 'A 记着开');
    h.NS.outline.setSession('B');
    assert.strictEqual(visible(h.sidebar), false, 'B 没有记录 ⇒ 默认值（关）');
    h.NS.outline.setSession('A');
    assert.strictEqual(visible(h.sidebar), true, '回到 A 又开着');
  });

  test('③关掉侧栏要落盘 —— 这一句就是"重启后它自己回来"的解药', () => {
    const h = sideOutline();
    h.NS.outline.applyPrefs({ outlineMode: 'sidebar', outlineOpenBySession: {}, outlineOpenDefault: true });
    h.NS.outline.setSession('s9');
    assert.strictEqual(visible(h.sidebar), true, '默认开着');

    h.posted.length = 0;
    h.NS.outline.toggle();                    // ☰ 收起（Escape 走的是同一个 hide()）
    assert.strictEqual(visible(h.sidebar), false);
    const pref = h.posted.find(m => m.type === 'setUiPref') as Record<string, unknown>;
    assert.ok(pref, '必须落盘（旧版只改 isOpen，重启就翻回来）');
    assert.strictEqual(pref.outlineOpenDefault, false);
    assert.deepStrictEqual(pref.outlineOpenBySession, { s9: false });

    // 重启：宿主把这条记录带回来 ⇒ 仍然是关的
    const again = sideOutline();
    again.NS.outline.applyPrefs({
      outlineMode: 'sidebar', outlineWidth: 240,
      outlineOpenBySession: { s9: false }, outlineOpenDefault: false,
    });
    again.NS.outline.setSession('s9');
    assert.strictEqual(visible(again.sidebar), false, '重启后不该自己回来');
  });

  test('④旧记录（还没有这两项）按老行为补一次：钉住过的人升级后侧栏不该无声消失', () => {
    const h = sideOutline();
    h.NS.outline.applyPrefs({ outlineMode: 'sidebar', outlineWidth: 240 });
    h.NS.outline.setSession('s1');
    assert.strictEqual(visible(h.sidebar), true, '以前"钉住"就等于每个会话都开着');
  });

  test('⑤重复投影与重复焦点通知只落定一次，不持续回写', () => {
    const h = sideOutline();
    const sessions = [{ sessionId: 'A' }, { sessionId: 'B' }];
    const prefs = {
      outlineMode: 'sidebar', outlineWidth: 240,
      outlineOpenBySession: {}, outlineOpenDefault: false,
    };
    h.NS.outline.noteSessions(sessions);
    h.NS.outline.applyPrefs(prefs);
    assert.strictEqual(h.posted.filter(m => m.type === 'setUiPref').length, 1);

    h.NS.outline.applyPrefs(prefs);
    h.NS.outline.noteSessions(sessions);
    h.NS.outline.setSession('A');
    h.NS.outline.setSession('A');
    h.NS.outline.applyPrefs(prefs);
    assert.strictEqual(h.posted.filter(m => m.type === 'setUiPref').length, 1);
  });
});

// [CUSTOM- 输入框引用栏里的「编辑器当前文件」格。
//
// 与官方插件同一件事：不用先去别处找文件、Attach File —— 正在看的那个文件就在引用栏里，
// 未引用时前面是 `+`（点一下加进来、变 `×`），已引用时是 `×`（点一下移出去）；
// 编辑器里框选了多行就在 tag 末尾写上行区间。
suite('chat client logic: 引用栏的当前文件格（stub DOM, ）', () => {
  function refBar() {
    const attachments = new StubNode('div');
    const input = new StubNode('textarea');
    const sendBtn = new StubNode('button');
    const sent: Array<Record<string, unknown>> = [];
    const { NS } = loadClient({
      promptInput: input,
      sendStopBtn: sendBtn,
      slashPopup: new StubNode('div'),
      attachments,
      configPickers: new StubNode('div'),
      contextMeter: new StubNode('div'),
      steerHint: new StubNode('div'),
    });
    NS.bridge.post = (m: Record<string, unknown>) => { sent.push(m); };
    NS.bridge.postForSession = (m: Record<string, unknown>) => { sent.push(m); };
    NS.composer.init();
    NS.composer.setFocus({
      sessionId: 's1', agentName: 'Claude Code', title: null, cwd: '/tmp',
      createdAt: '', running: false, loading: false, unread: false,
    }, null);
    return { NS, attachments, sent, input, sendBtn };
  }

  const FILE = { path: 'd:/work/src/DemoFile.cs', name: 'DemoFile.cs' };
  const chipOf = (att: StubNode) => att.querySelector('.ref-chip');
  const toggleOf = (att: StubNode) => att.querySelector('.ref-toggle')!;
  const labelOf = (att: StubNode) => {
    const el = att.querySelector('.ref-label');
    return el ? String(el.textContent) : null;
  };

  test('编辑器里打开一个文件 ⇒ 引用栏出现一格，`+` 表示还没引用', () => {
    const h = refBar();
    assert.strictEqual(h.attachments.hidden, true, '既没附件也没文件 ⇒ 整条收起来');
    h.NS.composer.setActiveFile(FILE);
    assert.strictEqual(h.attachments.hidden, false, '有文件就要显示这一格（那就是"点 + 加进来"的入口）');
    assert.ok(chipOf(h.attachments), '出现了候选格');
    assert.strictEqual(String(toggleOf(h.attachments).textContent), '+', '没引用 ⇒ +');
    assert.strictEqual(labelOf(h.attachments), 'DemoFile.cs');
  });

  test('多行选区 ⇒ tag 末尾带行区间，点 `+` 连区间一起交上去', () => {
    const h = refBar();
    h.NS.composer.setActiveFile({ ...FILE, lineStart: 12, lineEnd: 40 });
    assert.strictEqual(labelOf(h.attachments), 'DemoFile.cs:12-40');
    const tag = h.attachments.querySelector('.ref-tag')!;
    assert.strictEqual(tag.getAttribute('data-line'), '12', '点击跳转要带上起始行');
    assert.strictEqual(tag.getAttribute('data-end-line'), '40', '以及结束行（宿主据此框选）');
    dispatchClick(toggleOf(h.attachments), {});
    const post = h.sent.find(m => m.type === 'attachPath') as Record<string, any>;
    assert.ok(post, '会话页走 attachPath');
    assert.deepStrictEqual(post.paths, [FILE.path]);
    assert.deepStrictEqual(post.meta,
      [{ name: 'DemoFile.cs:12-40', lineStart: 12, lineEnd: 40 }]);
  });

  test('宿主回了附件列表 ⇒ 引用栏那格消失（不在两处显示同一条），移除走附件 chip 的 ×', () => {
    const h = refBar();
    h.NS.composer.setActiveFile({ ...FILE, lineStart: 12, lineEnd: 40 });
    assert.ok(chipOf(h.attachments), '先有预选格');
    h.NS.composer.setAttachments([
      { path: FILE.path, name: FILE.name, kind: 'file', lineStart: 12, lineEnd: 40 },
    ]);
    assert.strictEqual(chipOf(h.attachments), null,
      '已引用 ⇒ 引用栏那格整个消失（214：两处都摆就是用户报的"重复 tag"）');
    const chip = h.attachments.querySelector('.attachment')!;
    assert.ok(chip.querySelector('.chip-icon'), '附件 chip 左侧也带 `</>` 图标（214）');
    assert.strictEqual(chip.getAttribute('data-path'), FILE.path, '已添加的引用也可点击跳转');
    assert.strictEqual(chip.getAttribute('data-line'), '12');
    assert.strictEqual(chip.getAttribute('data-end-line'), '40');
    h.sent.length = 0;
    dispatchClick(chip.querySelector('.attachment-x')!, {});
    const post = h.sent.find(m => m.type === 'detachFile') as Record<string, any>;
    assert.strictEqual(post.path, FILE.path);
  });

  // [CUSTOM- 2026-10-29：已添加的引用 chip 点击要跳转并框选；'×' 只能删除，不能顺带打开。
  test('点击已添加的文件引用 chip ⇒ openFile 带行区间；点 × 只删除', () => {
    const h = refBar();
    h.NS.links.installDelegatedHandlers(h.attachments);
    h.NS.composer.setAttachments([
      { path: FILE.path, name: FILE.name, kind: 'file', lineStart: 12, lineEnd: 40 },
    ]);
    const chip = h.attachments.querySelector('.attachment')!;

    h.sent.length = 0;
    dispatchClick(chip.querySelector('.attachment-name')!, {});
    assert.deepStrictEqual(h.sent, [
      { type: 'openFile', path: FILE.path, line: 12, endLine: 40 },
    ]);

    h.sent.length = 0;
    dispatchClick(chip.querySelector('.attachment-x')!, {});
    assert.deepStrictEqual(h.sent.filter(m => m.type === 'openFile'), [],
      '× 只删除，不能顺带打开文件');
    assert.strictEqual(h.sent.filter(m => m.type === 'detachFile').length, 1);
  });

  test('草稿页：`+` 先攒在本地（草稿没有会话，attachPath 会被宿主丢掉）', () => {
    const h = refBar();
    h.NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp' });
    h.NS.composer.setActiveFile(FILE);
    assert.ok(chipOf(h.attachments), '预选格在');
    dispatchClick(toggleOf(h.attachments), {});
    assert.strictEqual(h.sent.filter(m => m.type === 'attachPath').length, 0, '草稿不发会话作用域的消息');
    assert.ok(h.attachments.querySelectorAll('.attachment').length >= 1, '本地附件列里有了它');
    assert.strictEqual(chipOf(h.attachments), null, '本地也算已引用 ⇒ 预选格消失（214）');
  });

  // [CUSTOM- 2026-11-13: 'Files or folders' 的目录分支。
  test('会话页选目录 ⇒ attachPath 带 kind: folder；目录 chip 不挂 data-path', () => {
    const h = refBar();
    h.sent.length = 0;
    h.NS.composer.setPickedFiles(['d:/work/src'], 'folders');
    assert.deepStrictEqual(h.sent, [{
      type: 'attachPath', sessionId: 's1', paths: ['d:/work/src'], meta: [{ kind: 'folder' }],
    }]);

    h.NS.composer.setAttachments([{ path: 'd:/work/src', name: 'src', kind: 'folder' }]);
    const chip = h.attachments.querySelectorAll('.attachment')[0];
    assert.strictEqual(chip.getAttribute('data-path'), null, '目录不参与 openFile（会失败）');
    assert.strictEqual(chip.title, 'd:/work/src', 'tooltip 仍给出完整路径');
  });

  test('草稿页选目录 ⇒ 首条消息的 pathMeta 带 kind: folder', () => {
    const h = refBar();
    h.NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp' });
    h.NS.composer.setPickedFiles(['/tmp/assets'], 'folders');
    h.input.value = 'use this folder';
    dispatchClick(h.sendBtn, {});
    const sent = h.sent.find(m => m.type === 'createDraftAndSend') as Record<string, any>;
    assert.ok(sent, 'draft send reached the host');
    assert.deepStrictEqual(sent.paths, ['/tmp/assets']);
    assert.deepStrictEqual(sent.pathMeta, [{ kind: 'folder' }]);
  });

  // [CUSTOM- 2026-11-17 用户报：新建 Session 的首条消息只留下文件引用，行区间丢了；
  // 第二条消息正常。原因是草稿的 pathMeta 以前只带 kind，宿主据它重建附件时拿不到
  // name/lineStart/lineEnd。首条消息必须和后续 attachPath 携带同一组字段。
  test('草稿页引用编辑器选区 ⇒ 首条消息的 pathMeta 带显示名与行区间', () => {
    const h = refBar();
    h.NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp' });
    h.NS.composer.setActiveFile({ ...FILE, lineStart: 12, lineEnd: 40 });
    dispatchClick(toggleOf(h.attachments), {});
    h.input.value = 'read these lines';
    dispatchClick(h.sendBtn, {});
    const sent = h.sent.find(m => m.type === 'createDraftAndSend') as Record<string, any>;
    assert.ok(sent, 'draft send reached the host');
    assert.deepStrictEqual(sent.paths, [FILE.path]);
    assert.deepStrictEqual(sent.pathMeta,
      [{ name: 'DemoFile.cs:12-40', lineStart: 12, lineEnd: 40 }]);
  });
});

// [CUSTOM- 文件引用的三条修正：图标在前、开关在后、**同一个文件可引用多段**。
//
// 引用同一性 = 路径 + 行区间：编辑器里框选的行与已引用的不同 ⇒ 仍是 `+`（可以再引用一段），
// 相同 ⇒ `×`（那一段已经在引用里了）。宿主的附件列表也按这个同一性去重/摘除。
suite('chat client logic: 同一文件可引用多段（stub DOM, ）', () => {
  function refBar() {
    const attachments = new StubNode('div');
    const sent: Array<Record<string, unknown>> = [];
    const { NS } = loadClient({
      promptInput: new StubNode('textarea'),
      sendStopBtn: new StubNode('button'),
      slashPopup: new StubNode('div'),
      attachments,
      configPickers: new StubNode('div'),
      contextMeter: new StubNode('div'),
      steerHint: new StubNode('div'),
    });
    NS.bridge.post = (m: Record<string, unknown>) => { sent.push(m); };
    NS.bridge.postForSession = (m: Record<string, unknown>) => { sent.push(m); };
    NS.composer.init();
    NS.composer.setFocus({
      sessionId: 's1', agentName: 'Claude Code', title: null, cwd: '/tmp',
      createdAt: '', running: false, loading: false, unread: false,
    }, null);
    return { NS, attachments, sent };
  }

  const PATH = 'd:/work/src/DemoFile.cs';
  const NAME = 'DemoFile.cs';
  const ref = (lineStart?: number, lineEnd?: number) =>
    ({ path: PATH, name: NAME, ...(lineStart ? { lineStart, lineEnd } : {}) });
  const toggleOf = (att: StubNode) => att.querySelector('.ref-toggle')!;
  const childrenOf = (att: StubNode) => ((att.querySelector('.ref-chip') as any).childNodes as StubNode[]);
  const attachmentXOf = (att: StubNode, name: string): StubNode => {
    const chips = att.querySelectorAll('.attachment');
    const hit = chips.find(c => {
      const n = c.querySelector('.attachment-name');
      return !!n && String(n.textContent) === name;
    });
    assert.ok(hit, `expected an attachment chip named ${name}`);
    return hit!.querySelector('.attachment-x')!;
  };

  test('开关排在文件 tag **之后**（与附件 chip 的 × 一致），tag 里的图标在最前面', () => {
    const h = refBar();
    h.NS.composer.setActiveFile(ref());
    const kids = childrenOf(h.attachments);
    assert.ok(String(kids[0].className).includes('ref-tag'), '先 tag');
    assert.ok(String(kids[1].className).includes('ref-toggle'), '开关在后（用户要求）');
    const tag = h.attachments.querySelector('.ref-tag')!;
    assert.ok(String(tag.childNodes[0].className).includes('chip-icon'), '图标在文件名前（不在后）');
  });

  test('框选的行与已引用的不同 ⇒ 仍显示 `+`（可以再引用一段）', () => {
    const h = refBar();
    h.NS.composer.setAttachments([{ path: PATH, name: NAME + ':12-40', kind: 'file', lineStart: 12, lineEnd: 40 }]);
    h.NS.composer.setActiveFile(ref(5, 9));
    assert.strictEqual(String(toggleOf(h.attachments).textContent), '+', '5-9 那一段还没引用过');
    dispatchClick(toggleOf(h.attachments), {});
    const post = h.sent.find(m => m.type === 'attachPath') as Record<string, any>;
    assert.deepStrictEqual(post.meta, [{ name: NAME + ':5-9', lineStart: 5, lineEnd: 9 }], '加的是这一段的区间');
  });

  test('框选的行与已引用的**相同** ⇒ 预选格不出现；附件 chip 的 × 按同一性只摘这一段（214）', () => {
    const h = refBar();
    h.NS.composer.setAttachments([
      { path: PATH, name: NAME + ':12-40', kind: 'file', lineStart: 12, lineEnd: 40 },
      { path: PATH, name: NAME + ':5-9', kind: 'file', lineStart: 5, lineEnd: 9 },
    ]);
    h.NS.composer.setActiveFile(ref(12, 40));
    assert.strictEqual(h.attachments.querySelector('.ref-chip'), null,
      '这一段已经在引用里 ⇒ 不重复显示预选格（214）');
    h.sent.length = 0;
    dispatchClick(attachmentXOf(h.attachments, NAME + ':12-40'), {});
    const post = h.sent.find(m => m.type === 'detachFile') as Record<string, any>;
    assert.strictEqual(post.path, PATH);
    assert.strictEqual(post.lineStart, 12, '带区间 ⇒ 宿主只摘这一段（5-9 那条留着）');
    assert.strictEqual(post.lineEnd, 40);
  });

  test('整文件（没有选区）与"某一段"是两条不同的引用', () => {
    const h = refBar();
    h.NS.composer.setAttachments([{ path: PATH, name: NAME + ':12-40', kind: 'file', lineStart: 12, lineEnd: 40 }]);
    h.NS.composer.setActiveFile(ref());
    assert.strictEqual(String(toggleOf(h.attachments).textContent), '+', '整文件还没引用过');
  });

  test('草稿页也按"路径 + 区间"记：换一段再点 + 会攒下第二条', () => {
    const h = refBar();
    h.NS.composer.setDraft({ draftId: 'd1', cwd: '/tmp' });
    h.NS.composer.setActiveFile(ref(12, 40));
    dispatchClick(toggleOf(h.attachments), {});
    assert.strictEqual(h.attachments.querySelector('.ref-chip'), null, '这一段已攒下 ⇒ 预选格消失');
    h.NS.composer.setActiveFile(ref(5, 9));            // 换了选区
    assert.ok(h.attachments.querySelector('.ref-chip'), '新的一段还没攒 ⇒ 预选格又出现');
    assert.strictEqual(String(toggleOf(h.attachments).textContent), '+', '新的一段还没攒');
    dispatchClick(toggleOf(h.attachments), {});
    assert.strictEqual(h.attachments.querySelectorAll('.attachment').length, 2, '本地攒下两条');
  });
});

// [CUSTOM- 会话恢复：卡片上的提问态 + 「待恢复的会话」本地 tab。
//
// 卡片只负责**画**与**把回答交出去**（`NS.boot.restoreChoice`，因为它才知道怎么建本地 tab）；
// 点开一条待恢复的 tab 才真去 load（懒恢复），关掉它则让宿主把它从快照里忘掉。
suite('chat client logic: 会话恢复（stub DOM, ）', () => {
  function restoreCard() {
    const els: Record<string, StubNode> = {
      stateCard: new StubNode('div'),
      stateBusy: new StubNode('span'),
      stateTitle: new StubNode('p'),
      stateHint: new StubNode('p'),
      stateError: new StubNode('p'),
      stateActions: new StubNode('div'),
      emptyConnect: new StubNode('button'),
      autoConnectRow: new StubNode('label'),
      autoConnectToggle: new StubNode('input'),
      restoreActions: new StubNode('div'),
      restoreAccept: new StubNode('button'),
      restoreFresh: new StubNode('button'),
      restoreRememberRow: new StubNode('label'),
      restoreRemember: new StubNode('input'),
    };
    const { NS } = loadClient(els);
    const answered: Array<{ kind: string; remember: boolean }> = [];
    NS.boot.restoreChoice = (kind: string, remember: boolean) => { answered.push({ kind, remember }); };
    NS.stateCard.init();
    NS.stateCard.setConnected(true);
    return { NS, els, answered };
  }

  const SESSIONS = [
    { agentName: 'Claude Code', sessionId: 'aaaaaaaa-1', cwd: '/tmp', title: 'Piano gameplay' },
    { agentName: 'Claude Code', sessionId: 'bbbbbbbb-2', cwd: '/tmp', title: 'Commit both repos' },
  ];

  test('面板空着 + 上次有会话 ⇒ 卡片问一句，连接按钮退场', () => {
    const { NS, els } = restoreCard();
    NS.stateCard.setRestore({ sessions: SESSIONS, pref: 'ask', askable: true });
    assert.strictEqual(NS.stateCard.phase(), 'restore', '提问压过 ready');
    assert.strictEqual(els.stateTitle.textContent, 'Restore 2 sessions from your last window?');
    assert.strictEqual(els.restoreAccept.textContent, 'Restore 2 sessions');
    assert.strictEqual(String(els.stateHint.textContent),
      'Piano gameplay · Commit both repos', 'hint 里列出那几条的标题');
    assert.strictEqual(els.restoreActions.hidden, false);
    assert.strictEqual(els.restoreRememberRow.hidden, false);
    assert.strictEqual(els.stateActions.hidden, true, '这一刻不该摆着 Connect');
    assert.strictEqual(els.autoConnectRow.hidden, true);
  });

  test('设置 never / 面板不空 / 未连接 ⇒ 都不问', () => {
    const a = restoreCard();
    a.NS.stateCard.setRestore({ sessions: SESSIONS, pref: 'never', askable: true });
    assert.strictEqual(a.NS.stateCard.phase(), 'ready', 'never ⇒ 不问，保持现在的逻辑');
    assert.strictEqual(a.els.restoreActions.hidden, true);

    const b = restoreCard();
    b.NS.stateCard.setRestore({ sessions: SESSIONS, pref: 'ask', askable: false });
    assert.strictEqual(b.NS.stateCard.phase(), 'ready', '面板里有会话/草稿时不问');

    const c = restoreCard();
    c.NS.stateCard.setConnected(false);
    c.NS.stateCard.setRestore({ sessions: SESSIONS, pref: 'ask', askable: true });
    assert.strictEqual(c.NS.stateCard.phase(), 'disconnected', '没连上就是"没连上"');
  });

  test('两个按钮 + 勾选：回答交给 boot（勾了才记）', () => {
    const { NS, els, answered } = restoreCard();
    NS.stateCard.setRestore({ sessions: SESSIONS, pref: 'ask', askable: true });

    dispatchClick(els.restoreRemember, {});      // 勾上"记住我的选择"
    els.restoreRemember.checked = true;
    dispatchClick(els.restoreAccept, {});
    assert.deepStrictEqual(answered, [{ kind: 'restore', remember: true }]);

    els.restoreRemember.checked = false;
    dispatchClick(els.restoreFresh, {});
    assert.deepStrictEqual(answered[1], { kind: 'fresh', remember: false });
    assert.strictEqual(NS.stateCard.isRestorePending(), true, '回答由 boot 收尾（它随后会更新状态）');
  });

  // [CUSTOM- 2026-10-30：New session 走本地草稿页，不再连接后立刻建真实会话。
  function bootRestore() {
    const posted: Array<Record<string, unknown>> = [];
    const asked: Array<Record<string, unknown>> = [];
    let focused = 0;
    const g = globalThis as Record<string, any>;
    const hadAcquire = Object.prototype.hasOwnProperty.call(g, 'acquireVsCodeApi');
    g.acquireVsCodeApi = () => ({
      postMessage: (m: Record<string, unknown>) => posted.push(m),
      getState: () => ({}),
      setState: () => { /* stub */ },
    });
    const NS: Record<string, any> = {
      stateCard: {
        setRestore: (payload: Record<string, unknown>) => asked.push(payload),
        setRestorePref: () => { /* stub */ },
      },
      composer: { focusInput: () => { focused++; } },
    };
    const doc: Record<string, unknown> = {
      readyState: 'loading',
      body: new StubNode('body'),
      addEventListener: () => { /* stub */ },
      removeEventListener: () => { /* stub */ },
      getElementById: () => null,
    };
    const win: Record<string, any> = {
      __vac: NS,
      addEventListener: () => { /* stub */ },
      removeEventListener: () => { /* stub */ },
      setTimeout: () => 0,
    };
    new Function('window', 'document', bootClient)(win, doc);
    return {
      NS, posted, asked,
      focused: () => focused,
      restoreAcquire: () => {
        if (hadAcquire) { g.acquireVsCodeApi = () => ({ postMessage: () => { /* stub */ } }); }
        else { delete g.acquireVsCodeApi; }
      },
    };
  }

  test('New session opens a local draft — it never connects or creates a real session', () => {
    const h = bootRestore();
    try {
      h.posted.length = 0;   // boot's load-time build-fingerprint log
      let started = 0;
      // Replace the draft entry point (the real one wires the whole DOM); what matters
      // here is that New session goes THERE instead of connectAgent.
      h.NS.draft.start = () => { started++; };
      h.NS.boot.restoreChoice('fresh', false);
      assert.deepStrictEqual(h.posted, [{ type: 'dismissSessions' }], 'no connectAgent');
      assert.strictEqual(started, 1, 'the draft page opens');
      assert.strictEqual(h.focused(), 1, 'and the composer gets focus');
      assert.strictEqual(h.asked.length, 1);
      assert.strictEqual(h.asked[0].askable, false, 'the restore card leaves the screen');
    } finally {
      h.restoreAcquire();
    }
  });

  test('Remember + New session still means "don\'t ask again"', () => {
    const h = bootRestore();
    try {
      h.posted.length = 0;   // boot's load-time build-fingerprint log
      h.NS.draft.start = () => { /* stub */ };
      h.NS.boot.restoreChoice('fresh', true);
      assert.deepStrictEqual(h.posted, [
        { type: 'setRestorePref', value: 'never' },
        { type: 'dismissSessions' },
      ]);
    } finally {
      h.restoreAcquire();
    }
  });

  test('the restore card offers New session, not Start fresh', () => {
    const markup = chatPanelMarkup('view');
    assert.ok(markup.includes('>New session</button>'), 'button label');
    assert.ok(!markup.includes('Start fresh'), 'old label is gone');
  });

  test('待恢复的 tab：按 tabOrder 排原位、点开才发 openHistorySession、关掉就忘掉它', () => {
    const els: Record<string, StubNode> = {
      tabs: new StubNode('div'), tabStrip: new StubNode('div'), newTab: new StubNode('button'),
      cwdBtn: new StubNode('button'),
    };
    els.tabStrip.appendChild(els.tabs);
    const { NS, doc } = loadClient(els);
    const sent: Array<Record<string, unknown>> = [];
    NS.bridge.post = (m: Record<string, unknown>) => { sent.push(m); };
    NS.tabs.init();
    NS.tabs.applyPrefs({ tabOrder: ['bbbbbbbb-2', 'aaaaaaaa-1'] });
    NS.tabs.setRestoring([
      { agentName: 'Claude Code', sessionId: 'aaaaaaaa-1', cwd: '/tmp', title: 'Piano gameplay' },
      { agentName: 'Claude Code', sessionId: 'bbbbbbbb-2', cwd: '/tmp', title: 'Commit both repos' },
    ]);

    const tabs = els.tabs.querySelectorAll('.tab');
    assert.deepStrictEqual(tabs.map(t => t.getAttribute('data-restore-id')), ['bbbbbbbb-2', 'aaaaaaaa-1'],
      '与真会话同一张 tabOrder ⇒ 恢复出原来的位置');
    assert.strictEqual(tabs[0].querySelector('.tab-label')!.textContent, 'Commit both repos');
    tabs[0].dispatch('mouseover', { target: tabs[0] });
    const tip = (doc.body as StubNode).querySelector('.tab-tip')!;
    assert.ok(tip.childNodes.map(n => n.textContent).some(t => t.includes('not loaded yet')),
      'tooltip 说明它还没加载');
    assert.strictEqual(tabs[0].getAttribute('draggable'), 'true',
      '待恢复的也可拖拽（与真会话共用同一张 tabOrder）');

    dispatchClick(tabs[1], {});
    const open = sent.find(m => m.type === 'openHistorySession') as Record<string, unknown>;
    assert.ok(open, '点它才真去加载');
    assert.strictEqual(open.sessionId, 'aaaaaaaa-1');
    assert.strictEqual(open.keepOthers, true, '恢复是"多开"，不许像历史选择器那样关掉别的');

    sent.length = 0;
    dispatchClick(tabs[0].querySelector('.tab-close') as StubNode, {});
    assert.deepStrictEqual(sent, [{ type: 'forgetRestorable', sessionId: 'bbbbbbbb-2' }], '关掉 = 让宿主忘掉它');
    assert.deepStrictEqual(els.tabs.querySelectorAll('.tab').map(t => t.getAttribute('data-restore-id')),
      ['aaaaaaaa-1'], '本地那条也没了');
  });

  test('会话活了 ⇒ 真 tab 顶替那条本地 tab', () => {
    const els: Record<string, StubNode> = {
      tabs: new StubNode('div'), tabStrip: new StubNode('div'), newTab: new StubNode('button'),
      cwdBtn: new StubNode('button'),
    };
    els.tabStrip.appendChild(els.tabs);
    const { NS } = loadClient(els);
    NS.tabs.init();
    NS.tabs.setRestoring([{ agentName: 'Claude Code', sessionId: 'aaaaaaaa-1', cwd: '/tmp' }]);
    assert.strictEqual(els.tabs.querySelectorAll('.tab').length, 1);

    NS.tabs.setSessions([{
      sessionId: 'aaaaaaaa-1', agentName: 'Claude Code', title: 'Piano gameplay', cwd: '/tmp',
      createdAt: '', loading: false, running: false, unread: false,
    }]);
    const tabs = els.tabs.querySelectorAll('.tab');
    assert.strictEqual(tabs.length, 1, '不该两处并存');
    assert.strictEqual(tabs[0].getAttribute('data-session-id'), 'aaaaaaaa-1');
    assert.strictEqual(tabs[0].getAttribute('data-restore-id'), null);
  });
});

// [CUSTOM- sub-agent 子会话卡：身份 + 工作状态 + 取消。子会话自己的输出内联在父会话里，
// 所以这张卡**不**重复那份输出 —— 它只回答「这是谁 / 在忙什么 / 能不能停它」。
suite('chat client logic: sub-agent card (stub DOM, )', () => {
  function card(extra: Record<string, unknown> = {}) {
    const messages = new StubNode('div');
    const harness = loadClient({ messages });
    const NS = harness.NS;
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    // Cancel 是会话作用域消息，走 postForSession。
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    NS.transcriptView.init(messages);
    NS.transcriptView.append({
      id: 's1', kind: 'subagent', at: 1, subagentSessionId: 'child-1',
      title: 'story_editor', description: 'edits the story', state: 'running', canCancel: true,
      ...extra,
    }, undefined);
    return { NS, posted, node: NS.transcriptView.node('s1') as StubNode };
  }

  test('the card names the child, shows its state and offers Cancel', () => {
    const { node } = card();
    assert.ok(node.querySelector('.subagent'), 'the card is rendered');
    assert.strictEqual(node.querySelector('.subagent-title')!.textContent, 'Sub-agent · story_editor');
    assert.strictEqual(node.querySelector('.subagent-state')!.textContent, 'Running');
    assert.strictEqual(node.querySelector('.subagent-desc')!.textContent, 'edits the story');
    assert.strictEqual(node.querySelector('.subagent-cancel')!.hidden, false);
  });

  test('Cancel asks the host to cancel exactly that child session', () => {
    const { posted, node } = card();
    node.querySelector('.subagent-cancel')!.dispatch('click', { preventDefault() {}, stopPropagation() {} });
    assert.deepStrictEqual(posted, [{ type: 'cancelSubagent', subagentSessionId: 'child-1' }]);
  });

  test('an idle or non-cancellable child offers no Cancel', () => {
    assert.strictEqual(card({ state: 'idle' }).node.querySelector('.subagent-cancel')!.hidden, true,
      'idle 不是终态，但没有在跑的活可停');
    assert.strictEqual(card({ canCancel: false }).node.querySelector('.subagent-cancel')!.hidden, true,
      '适配器没声明 cancel 就不给按钮');
  });

  test('a state patch updates the badge in place', () => {
    const { NS, node } = card();
    NS.transcriptView.patch('s1', { state: 'requires_action' });
    assert.strictEqual(node.querySelector('.subagent-state')!.textContent, 'Needs input');
    assert.strictEqual(node.querySelector('.subagent-state')!.getAttribute('data-state'), 'requires_action');
    assert.strictEqual(node.querySelector('.subagent-cancel')!.hidden, false, '需要用户介入时仍可取消');
  });
});

// [CUSTOM- Agent map（2026-11-09）：底栏徽标 "N Agents" + 树面板 + 详情/Stop。
// 只驱动客户端逻辑：快照由宿主给，点击由桩 DOM 的 dispatch 模拟。
suite('chat client logic: agent map (stub DOM)', () => {
  function harness() {
    const btn = new StubNode('button');
    const panel = new StubNode('div');
    panel.hidden = true;
    const close = new StubNode('button');
    const subtitle = new StubNode('div');
    const list = new StubNode('div');
    const detail = new StubNode('div');
    detail.hidden = true;
    const splitter = new StubNode('div');
    splitter.hidden = true;
    const resizeX = new StubNode('div');
    const resizeY = new StubNode('div');
    panel.appendChild(close);
    panel.appendChild(subtitle);
    panel.appendChild(list);
    panel.appendChild(splitter);
    panel.appendChild(detail);
    panel.appendChild(resizeX);
    panel.appendChild(resizeY);
    const loaded = loadClient({
      agentMapBtn: btn, agentMapPanel: panel, agentMapClose: close,
      agentMapSubtitle: subtitle, agentMapList: list, agentMapDetail: detail,
      agentMapSplitter: splitter, agentMapResizeX: resizeX, agentMapResizeY: resizeY,
    });
    const posted: Array<Record<string, unknown>> = [];
    loaded.NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    const persisted: Array<Record<string, any>> = [];
    loaded.NS.boot.persistUi = (patch: Record<string, any>) => { persisted.push(patch); };
    loaded.NS.agentMap.init();
    return {
      NS: loaded.NS, doc: loaded.doc, docListeners: loaded.docListeners,
      btn, panel, subtitle, list, detail, splitter, resizeX, resizeY, posted, persisted,
    };
  }

  function snapshot(agents: Array<Record<string, unknown>>, running = 1) {
    return { type: 'agentMap', sessionId: 's1', running, agents };
  }

  test('the badge shows the running count and opens the tree', () => {
    const h = harness();
    h.NS.agentMap.setFocus('s1');
    assert.deepStrictEqual(h.posted, [{ type: 'requestAgentMap', sessionId: 's1' }],
      '切到会话时按需拉取');
    assert.strictEqual(h.btn.hidden, true, '还没快照 ⇒ 徽标不出现');

    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', title: 'Explorer', state: 'running',
      canCancel: true, startedAt: Date.now() - 5000, totalTokens: 1234,
      toolUses: 2, model: 'claude-x', description: 'reads the code',
      children: [{ agentId: 'grand-1', parentId: 'child-1', title: 'Inner', state: 'idle' }],
    }]));
    assert.strictEqual(h.btn.hidden, false);
    assert.strictEqual(h.btn.textContent, '2 Agents', '总数含孙 agent；运行中数量进 tooltip / class');
    assert.strictEqual(h.btn.title, '2 agents · 1 running');
    assert.ok((h.btn.className || '').split(/\s+/).includes('running'), '有运行中的 agent 时高亮');
    assert.ok(h.btn.querySelector('.picker-icon'), '徽标使用与 picker 相同的图标槽');

    dispatchClick(h.btn, h.docListeners);
    assert.strictEqual(h.panel.hidden, false, '点徽标打开面板');
    assert.strictEqual(h.subtitle.textContent, '2 agents · click an agent for details');
    const rows = h.list.querySelectorAll('.agent-map-row');
    assert.strictEqual(rows.length, 2, '孙 agent 缩进成第二行');
    assert.strictEqual(rows[0].querySelector('.agent-map-name')!.textContent, 'Explorer');
    assert.strictEqual(rows[1].querySelector('.agent-map-name')!.textContent, 'Inner');
    assert.strictEqual(rows[1].style.paddingLeft, '14px');
    assert.strictEqual(rows[0].querySelector('.agent-map-tokens')!.textContent, '1.2k tok');
    assert.notStrictEqual(rows[0].querySelector('.agent-map-time')!.textContent, '—',
      'running = 从 startedAt 起的 elapsed');
  });

  test('clicking the label inside the badge opens the panel (rebuilt child must not close it)', () => {
    const h = harness();
    h.NS.agentMap.setFocus('s1');
    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', title: 'Explorer', state: 'idle',
    }], 0));
    const label = h.btn.querySelector('.picker-label')!;
    assert.ok(label, '徽标由图标 + 标签子节点组成');
    dispatchClick(label, h.docListeners);
    assert.strictEqual(h.panel.hidden, false,
      '点击子节点后面板保持打开（renderBadge 重建子节点会让 target 脱离按钮）');
  });

  test('an agent without times shows an em dash; the badge is hidden with no agents', () => {
    const h = harness();
    h.NS.agentMap.setFocus('s1');
    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', state: 'idle', canCancel: false,
    }], 0));
    assert.strictEqual(h.btn.textContent, '1 Agent', '历史 agent 仍在：显示总数而不是 0');
    assert.strictEqual(h.btn.title, '1 agent · 0 running');
    assert.ok(!(h.btn.className || '').split(/\s+/).includes('running'), '没有运行中时不加 running 类');
    dispatchClick(h.btn, h.docListeners);
    assert.strictEqual(h.list.querySelector('.agent-map-time')!.textContent, '—');
    assert.strictEqual(h.list.querySelector('.agent-map-tokens')!.textContent, '—');

    h.NS.agentMap.setSnapshot(snapshot([], 0));
    assert.strictEqual(h.btn.hidden, true, '没有 agent 就收起徽标');
  });

  test('clicking a row shows details and Stop posts stopAgent', () => {
    const h = harness();
    h.NS.agentMap.setFocus('s1');
    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', title: 'Explorer', state: 'running',
      canCancel: true, startedAt: 1, description: 'reads', summary: 'busy',
      model: 'claude-x', totalTokens: 42, toolUses: 2, costUsd: 0.12,
    }]));
    dispatchClick(h.btn, h.docListeners);
    const row = h.list.querySelector('.agent-map-row')!;
    dispatchClick(row, h.docListeners);

    assert.strictEqual(h.detail.hidden, false);
    assert.ok(h.detail.textContent.includes('Running'), 'state shown');
    assert.ok(h.detail.textContent.includes('claude-x'), 'model shown');
    assert.ok(h.detail.textContent.includes('reads'), 'description shown');
    const stop = h.detail.querySelector('.agent-map-stop')!;
    assert.ok(stop, 'running + canCancel ⇒ Stop');

    dispatchClick(stop, h.docListeners);
    assert.deepStrictEqual(h.posted.filter(m => m.type === 'stopAgent'),
      [{ type: 'stopAgent', sessionId: 's1', agentId: 'child-1' }]);
    assert.strictEqual(stop.disabled, true, '点过就禁用，避免重复');
  });

  test('Escape / clicking outside / clicking the badge again closes the panel', () => {
    const h = harness();
    h.NS.agentMap.setFocus('s1');
    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', title: 'Explorer', state: 'idle',
    }], 0));
    dispatchClick(h.btn, h.docListeners);
    assert.strictEqual(h.panel.hidden, false);
    dispatchClick(h.btn, h.docListeners);
    assert.strictEqual(h.panel.hidden, true, '再点一次徽标收起');

    dispatchClick(h.btn, h.docListeners);
    const outside = new StubNode('div');
    dispatchClick(outside, h.docListeners);
    assert.strictEqual(h.panel.hidden, true, '点外面收起');

    dispatchClick(h.btn, h.docListeners);
    const event = {
      key: 'Escape',
      preventDefault() { /* no default in the stub */ },
      stopPropagation() { /* capture listener consumes it */ },
    };
    for (const fn of h.docListeners.keydown ?? []) { fn(event); }
    assert.strictEqual(h.panel.hidden, true, 'Escape 收起');
  });

  test('a snapshot for another session is ignored, and focus resets it', () => {
    const h = harness();
    h.NS.agentMap.setFocus('s1');
    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', title: 'Explorer', state: 'running',
    }]));
    assert.strictEqual(h.btn.hidden, false);

    h.NS.agentMap.setSnapshot({ ...snapshot([]), sessionId: 'other' });
    assert.strictEqual(h.btn.hidden, false, '别的会话的快照不动当前面');

    h.NS.agentMap.setFocus('s2');
    assert.strictEqual(h.btn.hidden, true, '换会话先清掉旧徽标');
    assert.strictEqual(h.posted[1].type, 'requestAgentMap');
    assert.strictEqual(h.posted[1].sessionId, 's2');
  });

  test('panel width / height / detail height can be dragged and are kept per session', () => {
    const h = harness();
    h.panel.parentNode = new StubNode('div');
    (h.panel.parentNode as StubNode).clientWidth = 600;
    h.NS.agentMap.setFocus('s1');
    h.NS.agentMap.setSnapshot(snapshot([{
      agentId: 'child-1', parentId: 's1', title: 'Explorer', state: 'idle',
    }], 0));
    dispatchClick(h.btn, h.docListeners);
    dispatchClick(h.list.querySelector('.agent-map-row')!, h.docListeners);
    assert.strictEqual(h.detail.hidden, false);
    assert.strictEqual(h.splitter.hidden, false);

    const pointerDown = (node: StubNode, x: number, y: number) => {
      node.dispatch('pointerdown', {
        button: 0, clientX: x, clientY: y, pointerId: 1,
        preventDefault: () => {}, stopPropagation: () => {},
      });
    };
    const pointerMove = (x: number, y: number) => {
      for (const fn of h.docListeners.pointermove ?? []) { fn({ clientX: x, clientY: y, preventDefault: () => {} }); }
    };
    const pointerUp = () => {
      for (const fn of h.docListeners.pointerup ?? []) { fn({}); }
    };

    h.panel.offsetWidth = 500;
    h.panel.offsetHeight = 440;
    h.detail.offsetHeight = 170;
    pointerDown(h.resizeX, 100, 50);
    pointerMove(160, 50);
    pointerUp();
    assert.strictEqual(h.panel.style.width, '560px');

    pointerDown(h.splitter, 100, 200);
    pointerMove(100, 160);
    pointerUp();
    assert.strictEqual(h.detail.style.height, '210px');

    pointerDown(h.resizeY, 100, 100);
    pointerMove(100, 40);
    pointerUp();
    assert.strictEqual(h.panel.style.height, '500px');

    const saved = h.persisted[h.persisted.length - 1].agentMapLayoutBySession.s1;
    assert.deepStrictEqual(saved, { width: 560, height: 500, detailHeight: 210 });

    h.NS.agentMap.setFocus('s2');
    assert.strictEqual(h.panel.style.width, '', 'another session starts at the default size');
    h.NS.agentMap.setFocus('s1');
    assert.strictEqual(h.panel.style.width, '560px', 'coming back restores this session size');
    assert.strictEqual(h.panel.style.height, '500px');
    assert.strictEqual(h.detail.style.height, '210px');
  });
});

// [CUSTOM- 新输出自动展开（2026-10-21）：只作用于 live 路径（append/patch/updateTool），
// hydrate 不碰。状态本身在 client/autoExpand.ts，展开动作在 transcriptView。
suite('chat client logic: auto-expand new output (stub DOM)', () => {
  function toolView(): Record<string, unknown> {
    return {
      toolCallId: 't1', title: 'Run', kind: 'execute', status: 'completed',
      command: 'ls', locations: [], items: [{ type: 'content', block: { type: 'text', text: 'out' } }],
    };
  }

  test('a finalized thought and a tool card arrive expanded when enabled', () => {
    const { NS } = loadClient();
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    NS.transcriptView.setAutoExpand(true, ['tool', 'thought', 'diff']);

    NS.transcriptView.append({ id: 'th1', kind: 'thought', text: 'thinking', streaming: false, at: 1 }, undefined);
    const thought = NS.transcriptView.node('th1') as StubNode;
    assert.strictEqual(thought.open, true, 'a finished reasoning block stays open');

    NS.transcriptView.append({ id: 'e1', kind: 'tool', toolCallId: 't1', at: 2 } as any, toolView());
    const tool = NS.transcriptView.node('e1') as StubNode;
    assert.strictEqual((tool.querySelector('.tool-body') as StubNode).hidden, false);
    assert.strictEqual(tool.querySelector('.tool-head')!.getAttribute('aria-expanded'), 'true');
  });

  test('disabled keeps the historical defaults', () => {
    const { NS } = loadClient();
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    NS.transcriptView.setAutoExpand(false, ['tool', 'thought']);

    NS.transcriptView.append({ id: 'th2', kind: 'thought', text: 't', streaming: false, at: 1 }, undefined);
    assert.strictEqual((NS.transcriptView.node('th2') as StubNode).open, false);
    NS.transcriptView.append({ id: 'e2', kind: 'tool', toolCallId: 't2', at: 2 } as any, toolView());
    assert.strictEqual((NS.transcriptView.node('e2')!.querySelector('.tool-body') as StubNode).hidden, true);
  });

  test('hydrate (history replay) is never auto-expanded', () => {
    const { NS } = loadClient();
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    NS.transcriptView.setAutoExpand(true, ['thought']);
    NS.transcriptView.hydrate({
      sessionId: 's1',
      entries: [{ id: 'th3', kind: 'thought', text: 'old', streaming: false, at: 1 }],
    });
    assert.strictEqual((NS.transcriptView.node('th3') as StubNode).open, false);
  });

  test('the kinds whitelist is honored: thought on, tool off', () => {
    const { NS } = loadClient();
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    NS.transcriptView.setAutoExpand(true, ['thought']);
    NS.transcriptView.append({ id: 'e3', kind: 'tool', toolCallId: 't3', at: 1 } as any, toolView());
    assert.strictEqual((NS.transcriptView.node('e3')!.querySelector('.tool-body') as StubNode).hidden, true);
  });

  test('重复投影携带相同 kinds 时只落定一次，不持续回写', () => {
    const els = { autoExpandBtn: new StubNode('button') };
    const { NS } = loadClient(els);
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.autoExpand.init();
    const sessions = [{ sessionId: 'A' }, { sessionId: 'B' }];
    const prefs = {
      autoExpandBySession: {}, autoExpandDefault: false, autoExpandKinds: ['thought', 'tool'],
    };
    NS.autoExpand.noteSessions(sessions);
    NS.autoExpand.applyPrefs(prefs);
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 1);

    NS.autoExpand.applyPrefs(prefs);
    NS.autoExpand.noteSessions(sessions);
    NS.autoExpand.setFocus('A');
    NS.autoExpand.setFocus('A');
    NS.autoExpand.applyPrefs(prefs);
    assert.strictEqual(posted.filter(m => m.type === 'setUiPref').length, 1);
  });
});

suite('chat client logic: find in messages (stub DOM, 2026-11-16)', () => {
  function harness(): any {
    const bar = new StubNode('div');
    bar.className = 'find-bar';
    bar.hidden = true;
    const input = new StubNode('input');
    input.className = 'find-input';
    const count = new StubNode('span');
    count.className = 'find-count';
    const all = new StubNode('input');
    all.type = 'checkbox';
    const prev = new StubNode('button');
    const next = new StubNode('button');
    const close = new StubNode('button');
    bar.appendChild(input);
    bar.appendChild(count);
    bar.appendChild(all);
    bar.appendChild(prev);
    bar.appendChild(next);
    bar.appendChild(close);

    const messages = new StubNode('div');
    messages.className = 'messages';
    const user = new StubNode('div');
    user.className = 'entry entry-user';
    user.appendChild(makeText('Hello world, hello again') as unknown as StubNode);
    const assistant = new StubNode('div');
    assistant.className = 'entry entry-assistant';
    assistant.appendChild(makeText('assistant reply') as unknown as StubNode);
    const tool = new StubNode('div');
    tool.className = 'entry entry-tool';
    tool.appendChild(makeText('secret tool hello') as unknown as StubNode);
    messages.appendChild(user);
    messages.appendChild(assistant);
    messages.appendChild(tool);

    const h = loadClient({
      findBar: bar, findInput: input, findCount: count, findAllCards: all,
      findPrev: prev, findNext: next, findClose: close, messages,
    });
    h.NS.find.init();
    return { ...h, bar, input, count, all, messages };
  }

  function runDeferred(h: ReturnType<typeof harness>) {
    h.timers.filter((timer: any) => timer.delay === 120).forEach((timer: any) => timer.fn());
  }

  test('Ctrl+F opens the bar, focuses the input and searches dialogue prose only', () => {
    const h = harness();
    let focused = 0;
    h.input.focus = () => { focused += 1; };
    const event = {
      key: 'f', code: 'KeyF', ctrlKey: true,
      preventDefault: () => {}, stopPropagation: () => {},
    };
    h.docListeners['keydown'].forEach((listener: (event: any) => void) => listener(event));

    assert.strictEqual(h.bar.hidden, false, 'the bar opens');
    assert.strictEqual(focused, 1, 'the caret goes to the search input');

    h.input.value = 'hello';
    h.input.dispatch('input', { target: h.input });
    runDeferred(h);
    assert.strictEqual(h.count.textContent, '1/2',
      'user + assistant prose match; the tool card is out of scope by default');

    h.all.checked = true;
    h.all.dispatch('change', { target: h.all });
    assert.strictEqual(h.count.textContent, '1/3', 'All cards includes the tool output');
  });

  test('Enter / Shift+Enter move through matches and Escape closes the bar', () => {
    const h = harness();
    h.NS.find.open();
    h.input.value = 'hello';
    h.input.dispatch('input', { target: h.input });
    runDeferred(h);
    assert.strictEqual(h.count.textContent, '1/2');

    h.input.dispatch('keydown', {
      key: 'Enter', preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.strictEqual(h.count.textContent, '2/2', 'Enter goes to the next match');

    h.input.dispatch('keydown', {
      key: 'Enter', shiftKey: true, preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.strictEqual(h.count.textContent, '1/2', 'Shift+Enter goes back');

    h.input.dispatch('keydown', {
      key: 'Escape', preventDefault: () => {}, stopPropagation: () => {},
    });
    assert.strictEqual(h.bar.hidden, true, 'Escape closes it');
    assert.strictEqual(h.count.textContent, '');
  });

  // [CUSTOM- F3 现在归会话历史开关：搜索条关着时不能再被它拿去打开搜索条
  // （打开搜索是 Ctrl/Cmd+F；搜索条开着时 F3 仍是"下一个命中"）。
  test('F3 with the bar closed is left for the panel history toggle', () => {
    const h = harness();
    let prevented = false;
    const event = {
      key: 'F3',
      preventDefault: () => { prevented = true; },
      stopPropagation: () => {},
    };
    h.docListeners.keydown.forEach((listener: (e: any) => void) => listener(event));
    assert.strictEqual(h.bar.hidden, true, 'F3 does not open the find bar');
    assert.strictEqual(prevented, false, 'the key stays available to the panel shortcut');
  });
});

suite('chat client logic: shortcuts', () => {
  function setup() {
    const { NS, docListeners } = loadClient();
    const calls: string[] = [];
    NS.scroll.jumpToTop = () => calls.push('top');
    NS.scroll.jumpToLatest = () => calls.push('bottom');
    NS.tabs.activateRelative = (direction: number) => calls.push(String(direction));
    NS.composer.isComposable = () => true;
    NS.composer.focusInput = () => calls.push('input');
    NS.shortcuts.init();
    const dispatch = (code: string, extra: Record<string, unknown> = {}) => {
      const event: Record<string, any> = {
        code, altKey: true, target: null, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
        ...extra,
      };
      for (const listener of docListeners.keydown) { listener(event); }
      return event;
    };
    return { NS, calls, dispatch };
  }

  test('dispatches five defaults and consumes only recognized shortcuts', () => {
    const { calls, dispatch } = setup();
    for (const code of ['KeyA', 'KeyE', 'KeyI', 'KeyP', 'KeyN']) {
      const event = dispatch(code);
      assert.strictEqual(event.defaultPrevented, true);
      assert.strictEqual(event.stopped, true);
    }
    assert.deepStrictEqual(calls, ['top', 'bottom', 'input', '-1', '1']);
    assert.strictEqual(dispatch('KeyZ').defaultPrevented, false);
  });

  test('applies custom bindings and respects disabled shortcuts', () => {
    const { NS, calls, dispatch } = setup();
    NS.shortcuts.applyPrefs({ shortcuts: { scrollTop: 'Ctrl+Shift+KeyQ', scrollBottom: null } });
    assert.strictEqual(dispatch('KeyA').defaultPrevented, false);
    assert.strictEqual(dispatch('KeyE').defaultPrevented, false);
    assert.strictEqual(dispatch('KeyQ', { altKey: false, ctrlKey: true, shiftKey: true }).defaultPrevented, true);
    assert.deepStrictEqual(calls, ['top']);
  });

  test('leaves IME, AltGr, repeat, extra modifiers and consumed events alone', () => {
    const { calls, dispatch } = setup();
    const extras = [
      { isComposing: true }, { keyCode: 229 }, { repeat: true },
      { getModifierState: () => true }, { ctrlKey: true }, { defaultPrevented: true },
    ];
    for (const extra of extras) { dispatch('KeyA', extra); }
    assert.deepStrictEqual(calls, []);
  });

  test('settings and popovers take priority and input focus requires a composable chat', () => {
    const { NS, calls, dispatch } = setup();
    NS.settingsPanel.isOpen = () => true;
    assert.strictEqual(dispatch('KeyA').defaultPrevented, false);
    NS.settingsPanel.isOpen = () => false;
    NS.popover.isOpen = () => true;
    assert.strictEqual(dispatch('KeyA').defaultPrevented, false);
    NS.popover.isOpen = () => false;
    NS.composer.isComposable = () => false;
    assert.strictEqual(dispatch('KeyI').defaultPrevented, true);
    assert.deepStrictEqual(calls, []);
  });

  // [CUSTOM- 固定功能键：F2 重命名当前会话 / F3 开关历史抽屉 / F4 开关目录地址栏。
  // 与可配置快捷键不同，F3/F4 在对应抽屉**正开着**时才是"再按一次收起"，所以门控里
  // 不能把 history/cwdMenu 当成"有浮层、不响应"。
  test('fixed keys dispatch F2/F3/F4 and close the sibling drawer', () => {
    const { NS, calls, dispatch } = setup();
    NS.tabs.renameActive = () => { calls.push('rename'); return true; };
    NS.sessionMenu.toggle = () => { calls.push('history'); };
    NS.sessionMenu.reset = () => { calls.push('history-reset'); };
    NS.directoryMenu.toggle = () => { calls.push('cwd'); };
    NS.directoryMenu.close = () => { calls.push('cwd-close'); };

    const f2 = dispatch('F2', { key: 'F2', altKey: false });
    const f3 = dispatch('F3', { key: 'F3', altKey: false });
    const f4 = dispatch('F4', { key: 'F4', altKey: false });
    for (const event of [f2, f3, f4]) {
      assert.strictEqual(event.defaultPrevented, true, 'the panel owns the key');
      assert.strictEqual(event.stopped, true, 'the workbench must not also act on it');
    }
    assert.deepStrictEqual(calls, ['rename', 'cwd-close', 'history', 'history-reset', 'cwd']);

    // 带修饰键 / IME 合成中不认；设置面板开着时让位。
    assert.strictEqual(dispatch('F2', { key: 'F2', altKey: true }).defaultPrevented, false);
    assert.strictEqual(dispatch('F3', { key: 'F3', altKey: false, isComposing: true }).defaultPrevented, false);
    NS.settingsPanel.isOpen = () => true;
    assert.strictEqual(dispatch('F4', { key: 'F4', altKey: false }).defaultPrevented, false);
  });
});

// [CUSTOM- 设置面板（2026-10-21）：左侧分组导航 + 右侧行；改动回传宿主，宿主重发整张表。
suite('chat client logic: settings panel (stub DOM)', () => {
  function panel() {
    const pop = popoverElements();
    const els: Record<string, StubNode> = {
      settingsBtn: new StubNode('button'),
      settingsOverlay: new StubNode('div'),
      settingsNav: new StubNode('div'),
      settingsBody: new StubNode('div'),
      settingsClose: new StubNode('button'),
      // 子面板（模型列表 / JSON 编辑器）
      settingsSubOverlay: new StubNode('div'),
      settingsSubTitle: new StubNode('span'),
      settingsSubBody: new StubNode('div'),
      settingsSubClose: new StubNode('button'),
      popover: pop.root,
    };
    (els.settingsOverlay as any).hidden = true;
    (els.settingsSubOverlay as any).hidden = true;
    const { NS, docListeners } = loadClient(els);
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.settingsPanel.init();
    NS.popover.install();
    return { NS, els, posted, docListeners, pop };
  }

  const items = [
    { key: 'vac.autoConnectOnOpen', group: 'general', label: 'Connect automatically', type: 'boolean', value: true },
    { key: 'panel.autoExpandDefault', group: 'chat', label: 'Auto-expand', type: 'boolean', value: false },
    { key: 'panel.autoExpandKinds.tool', group: 'chat', label: 'Tool calls', type: 'boolean', value: false, indent: true },
    { key: 'vac.logTraffic', group: 'advanced', label: 'Log ACP traffic', type: 'boolean', value: true },
    { key: 'action.openLog', group: 'advanced', label: 'Open log file', type: 'action' },
  ];

  test('the gear opens the panel and asks the host for the current values', () => {
    const { els, posted } = panel();
    els.settingsBtn.dispatch('click', {});
    assert.strictEqual((els.settingsOverlay as any).hidden, false);
    assert.deepStrictEqual(posted, [{ type: 'getSettings' }]);
  });

  test('the left nav shows only groups that have items, and switches the body', () => {
    const { NS, els } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems(items);
    const tabs = els.settingsNav.querySelectorAll('.settings-tab');
    assert.deepStrictEqual(tabs.map(t => t.textContent), ['General', 'Chat', 'Advanced'],
      'Appearance has no items here, so it is not offered');
    assert.ok(els.settingsBody.textContent.includes('Connect automatically'), 'general is the first panel');

    tabs[1].dispatch('click', {});
    assert.ok(els.settingsBody.textContent.includes('Auto-expand'));
    assert.ok(!els.settingsBody.textContent.includes('Connect automatically'));
  });

  // [CUSTOM- 2026-10-30：目录条数范围 0–30。步进必须仍是 1（旧的 max<=20 规则
  // 在 max=30 时会退化成 0/10/20/30），且 0 要渲染成 "0" 而不是空串。
  test('small-range number controls keep their 1-step spinner', () => {
    const { NS, els } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([{
      key: 'panel.recentDirectoryLimit', group: 'chat', type: 'number',
      label: 'Recently used directories', value: 0, min: 0, max: 30,
    }]);
    const num = els.settingsBody.querySelector('.settings-number') as StubNode;
    assert.strictEqual(num.getAttribute('min'), '0');
    assert.strictEqual(num.getAttribute('max'), '30');
    assert.strictEqual(num.getAttribute('step'), '1');
    assert.strictEqual(num.value, '0', '0 is a real value, not an empty box');
  });

  test('a checkbox and an action go back to the host as messages', () => {
    const { NS, els, posted } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems(items);
    posted.length = 0;

    const box = els.settingsBody.querySelector('.settings-check') as StubNode;
    (box as any).checked = false;
    box.dispatch('change', {});
    assert.deepStrictEqual(posted, [{ type: 'setSetting', key: 'vac.autoConnectOnOpen', value: false }]);

    const tabs = els.settingsNav.querySelectorAll('.settings-tab');
    tabs[2].dispatch('click', {});
    const action = els.settingsBody.querySelector('.settings-action') as StubNode;
    action.dispatch('click', {});
    assert.deepStrictEqual(posted[1], { type: 'settingAction', action: 'openLog' });
  });

  test('a destructive action asks in the panel popover before posting', () => {
    const { NS, els, posted, pop } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([
      {
        key: 'action.clearAgentCache', group: 'advanced', label: 'Clear agent runtime cache',
        type: 'action', actionLabel: 'Clear',
        confirm: 'Delete the local agent runtime cache?',
      },
    ]);
    posted.length = 0;

    (els.settingsBody.querySelector('.settings-action') as StubNode).dispatch('click', {});
    assert.deepStrictEqual(posted, [], '确认之前不发 settingAction');
    assert.strictEqual(pop.root.hidden, false, '面板内浮层出现');
    assert.ok(pop.message.textContent.includes('Delete the local agent runtime cache?'));

    popoverButton(pop.root, 'cancel')!.dispatch('click', {});
    assert.deepStrictEqual(posted, [], '取消就什么都不做');
    assert.strictEqual(pop.root.hidden, true);

    (els.settingsBody.querySelector('.settings-action') as StubNode).dispatch('click', {});
    popoverButton(pop.root, 'confirm')!.dispatch('click', {});
    assert.deepStrictEqual(posted, [{ type: 'settingAction', action: 'clearAgentCache' }],
      '确认后才把动作发给宿主');
  });

  test('the custom-model editor opens in a sub-panel and round-trips a list', () => {
    const { NS, els, posted } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([
      {
        key: 'vac.customModels', group: 'advanced', label: 'Custom models', type: 'models',
        value: [{ modelId: 'custom-model-a', name: 'Model A' }],
      },
    ]);
    // 主面板只放一行摘要 + Edit…，不内联长列表。
    assert.strictEqual(els.settingsBody.querySelectorAll('.settings-model-row').length, 0);
    (els.settingsBody.querySelector('.settings-action') as StubNode).dispatch('click', {});
    assert.strictEqual((els.settingsSubOverlay as any).hidden, false);

    const rows = els.settingsSubBody.querySelectorAll('.settings-model-row');
    assert.strictEqual(rows.length, 1);
    const inputs = rows[0].querySelectorAll('input');
    inputs[1].value = 'Model A 2';
    inputs[1].dispatch('change', {});
    const request = posted[posted.length - 1];
    assert.strictEqual(request.type, 'setModelList');
    assert.ok(typeof request.requestId === 'string' && request.requestId.length > 0);
    assert.strictEqual(request.force, false);
    assert.deepStrictEqual(request.value, [{ modelId: 'custom-model-a', name: 'Model A 2' }]);
  });

  test('closing the model editor with Escape still commits the last edit', () => {
    const { NS, els, posted, docListeners } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([
      {
        key: 'vac.customModels', group: 'advanced', label: 'Custom models', type: 'models',
        value: [{ modelId: 'custom-model-a', name: 'Model A' }],
      },
    ]);
    (els.settingsBody.querySelector('.settings-action') as StubNode).dispatch('click', {});
    posted.length = 0;

    const rows = els.settingsSubBody.querySelectorAll('.settings-model-row');
    const inputs = rows[0].querySelectorAll('input');
    // 不派发 change：模拟用户输入后直接 Esc（真实浏览器里遮罩关闭不一定补 change）。
    inputs[2].value = 'new description';
    const esc = { key: 'Escape', preventDefault() {}, stopPropagation() {} };
    for (const fn of docListeners.keydown ?? []) { fn(esc); }

    const request = posted[posted.length - 1];
    assert.strictEqual(request.type, 'setModelList');
    assert.strictEqual(request.force, false);
    assert.deepStrictEqual(request.value, [{ modelId: 'custom-model-a', name: 'Model A', description: 'new description' }]);
  });

  test('rows show their scope, and Inspect lists every config layer', () => {
    const { NS, els } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([
      {
        key: 'vac.customModels', group: 'advanced', label: 'Custom models', type: 'models', value: [],
        scope: 'global',
        source: {
          effective: 'workspace', writeTarget: 'workspace',
          layers: [
            { layer: 'workspace', value: [{ modelId: 'm1' }] },
            { layer: 'user', value: undefined },
            { layer: 'global', value: [] },
            { layer: 'default', value: [] },
          ],
        },
      },
      { key: 'panel.sendKey', group: 'chat', label: 'Send with', type: 'select', value: 'enter', scope: 'panel' },
    ]);
    // Chat 是第一个有项的分组，Advanced 第二。
    const tabs = els.settingsNav.querySelectorAll('.settings-tab');
    tabs[1].dispatch('click', {});
    assert.ok(els.settingsBody.textContent.includes('Overridden by workspace settings'));
    const chip = els.settingsBody.querySelector('.settings-scope') as StubNode;
    assert.strictEqual(chip.textContent, 'Workspace');
    chip.dispatch('click', {});
    assert.strictEqual((els.settingsSubOverlay as any).hidden, false);
    assert.ok(els.settingsSubBody.textContent.includes('All IDEs (global)'));
    assert.ok(els.settingsSubBody.textContent.includes('Built-in default'));
    assert.ok(els.settingsSubBody.textContent.includes('Edits are written to: workspace settings'));
  });

  test('Inspect can promote a value to the global default or remove a layer', () => {
    const { NS, els, posted } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([
      {
        key: 'vac.customModels', group: 'advanced', label: 'Custom models', type: 'models', value: [],
        scope: 'global',
        source: {
          effective: 'workspace', writeTarget: 'workspace',
          layers: [
            { layer: 'workspace', value: [{ modelId: 'm1' }] },
            { layer: 'user', value: undefined },
            { layer: 'global', value: [] },
            { layer: 'default', value: [] },
          ],
        },
      },
    ]);
    els.settingsBody.querySelector('.settings-scope')!.dispatch('click', {});
    posted.length = 0;

    const make = els.settingsSubBody.querySelectorAll('.settings-action')
      .find(button => button.textContent === 'Make this the default for all IDEs')!;
    make.dispatch('click', {});
    assert.deepStrictEqual(posted[posted.length - 1], {
      type: 'settingAction', action: 'makeSettingGlobal', key: 'vac.customModels',
    });
    assert.strictEqual((els.settingsSubOverlay as any).hidden, true, 'the action closes the popover');

    els.settingsBody.querySelector('.settings-scope')!.dispatch('click', {});
    const remove = els.settingsSubBody.querySelectorAll('.settings-link')
      .find(link => link.textContent === 'Remove')!;
    remove.dispatch('click', {});
    assert.deepStrictEqual(posted[posted.length - 1], {
      type: 'settingAction', action: 'removeSettingLayer', key: 'vac.customModels', layer: 'workspace',
    });
  });

  test('invalid JSON is reported inline and never sent (sub-panel Save)', () => {
    const { NS, els, posted } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems([
      { key: 'vac.agents', group: 'advanced', label: 'Agents', type: 'json', value: { a: { command: 'npx' } } },
    ]);
    (els.settingsBody.querySelector('.settings-action') as StubNode).dispatch('click', {});
    posted.length = 0;
    const area = els.settingsSubBody.querySelector('.settings-json') as StubNode;
    const buttons = els.settingsSubBody.querySelectorAll('.settings-action');
    // Cancel 在左、Save 在右（用户指定），所以 Save 是第二个。
    const save = buttons[1];
    area.value = '{ nope';
    save.dispatch('click', {});
    assert.strictEqual(posted.length, 0, 'a broken edit must not reach the host');
    assert.strictEqual(els.settingsSubBody.querySelector('.settings-json-error')!.hidden, false);

    area.value = '{"a":{"command":"node"}}';
    save.dispatch('click', {});
    assert.deepStrictEqual(posted, [
      { type: 'setSetting', key: 'vac.agents', value: { a: { command: 'node' } } },
    ]);
    assert.strictEqual((els.settingsSubOverlay as any).hidden, true, 'Save closes the editor');
  });

  test('Escape closes it, and the overlay click closes it', () => {
    const { NS, els, docListeners } = panel();
    NS.settingsPanel.open();
    NS.settingsPanel.setItems(items);
    const esc = { key: 'Escape', preventDefault() {}, stopPropagation() {} };
    for (const fn of docListeners.keydown ?? []) { fn(esc); }
    assert.strictEqual((els.settingsOverlay as any).hidden, true, 'Escape closes the panel');

    NS.settingsPanel.open();
    els.settingsOverlay.dispatch('click', { target: els.settingsOverlay });
    assert.strictEqual((els.settingsOverlay as any).hidden, true, 'clicking the backdrop closes it');
  });
});


suite('chat client logic: streaming markdown tails and native render windows', () => {
  function fixture() {
    const { NS } = loadClient({}, { syncFrames: true });
    const container = new StubNode('div');
    NS.transcriptView.init(container);
    NS.transcriptView.hydrate({ sessionId: 'stream-session', entries: [] });
    const sanitized: Array<{ node: StubNode; html: string }> = [];
    NS.dom.setSanitizedHtml = (node: StubNode, html: string) => { sanitized.push({ node, html }); node.textContent = html; };
    return { NS, container, sanitized };
  }
  function reply(NS: Record<string, any>, source: string, blocks: string[], tailHtml: string, sessionId = 'stream-session') {
    NS.transcriptView.queueMarkdown([{ entryId: 'stream', sessionId, html: '', stream: { source, blocks, tailHtml } }]);
  }

  test('stream and tool markdown slices both request panel follow', () => {
    const { NS } = fixture();
    let follows = 0;
    NS.scroll.follow = () => { follows++; };
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'raw tail', streaming: true });
    follows = 0;
    reply(NS, 'raw tail', [], '<p>rendered tail</p>');
    assert.strictEqual(follows, 1, 'stream DOM growth must notify Tail after the markdown slice');

    let toolApplications = 0;
    NS.toolCallView.applyMarkdown = () => { toolApplications++; };
    follows = 0;
    NS.transcriptView.queueMarkdown([{ key: 'tool-key', html: '<p>tool output</p>' }]);
    assert.strictEqual(toolApplications, 1);
    assert.strictEqual(follows, 1, 'tool DOM growth must notify Tail after the markdown slice');
    NS.transcriptView.reset();
  });

  test('stable block nodes survive streamed chunks and only the tail is sanitized again', () => {
    const { NS, sanitized } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'first\n\ntail', streaming: true });
    NS.transcriptView.pendingMarkdown();
    reply(NS, 'first\n\ntail', ['<p>first</p>'], '<p>tail</p>');
    const body = NS.transcriptView.node('stream').querySelector('.bubble-body');
    const stable = body.childNodes[0];
    NS.transcriptView.patch('stream', { text: 'first\n\ntail grows' });
    reply(NS, 'first\n\ntail grows', ['<p>first</p>'], '<p>tail grows</p>');
    assert.strictEqual(body.childNodes[0], stable);
    assert.strictEqual(sanitized.filter(c => c.html === '<p>first</p>').length, 1);
    assert.strictEqual(NS.transcriptView.entry('stream').html, undefined, 'transient HTML must not enter snapshots');
    NS.transcriptView.reset();
  });

  test('settlement preserves canonical streamed blocks instead of flashing raw text', () => {
    const { NS, sanitized } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'first\n\ntail', streaming: true });
    reply(NS, 'first\n\ntail', ['<p>first</p>'], '<p>tail</p>');
    const body = NS.transcriptView.node('stream').querySelector('.bubble-body');
    const stable = body.childNodes[0];
    NS.transcriptView.patch('stream', { streaming: false });
    assert.strictEqual(body.childNodes[0], stable, 'no raw-text flash while final render is in flight');
    const count = sanitized.length;
    NS.transcriptView.patch('stream', { html: '<p>first</p><p>tail</p>' });
    assert.strictEqual(body.childNodes[0], stable);
    assert.strictEqual(sanitized.length, count, 'canonical streamed HTML is already sanitized');
    NS.transcriptView.reset();
  });

  test('an older source prefix shows the raw suffix without truncation', () => {
    const { NS } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'prefix', streaming: true });
    NS.transcriptView.pendingMarkdown();
    NS.transcriptView.patch('stream', { text: 'prefix plus suffix' });
    reply(NS, 'prefix', [], '<p>prefix</p>');
    const extra = NS.transcriptView.node('stream').querySelector('.stream-extra');
    assert.strictEqual(extra.textContent, ' plus suffix');
    NS.transcriptView.reset();
  });

  test('wrong sessions and replaced text cannot apply a stale frame', () => {
    const { NS, sanitized } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'current', streaming: true });
    reply(NS, 'current', [], '<p>wrong-session</p>', 'elsewhere');
    reply(NS, 'obsolete', [], '<p>obsolete</p>');
    assert.strictEqual(sanitized.length, 0);
    NS.transcriptView.reset();
  });

  test('late streaming replies do not overwrite finalized markdown or unlock its request', () => {
    const { NS } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'answer', streaming: true });
    NS.transcriptView.pendingMarkdown();
    NS.transcriptView.patch('stream', { streaming: false });
    const final = NS.transcriptView.pendingMarkdown();
    assert.strictEqual(final[0].streaming, false);
    reply(NS, 'answer', [], '<p>old</p>');
    assert.strictEqual(NS.transcriptView.pendingMarkdown().length, 0, 'settled request stays in flight');
    NS.transcriptView.patch('stream', { html: '<p>final</p>' });
    assert.strictEqual(NS.transcriptView.node('stream').querySelector('.bubble-body').textContent, '<p>final</p>');
    NS.transcriptView.reset();
  });

  test('rebuilt plan and content records retain their anchors and live state', () => {
    const { NS } = fixture();
    for (const kind of ['plan', 'content']) {
      NS.transcriptView.append({ id: kind, kind, entries: [], blocks: [], streaming: true });
      const previous = NS.transcriptView.node(kind);
      NS.transcriptView.patch(kind, { entries: [], blocks: [], streaming: false });
      const rebuilt = NS.transcriptView.node(kind);
      assert.notStrictEqual(rebuilt, previous);
      assert.strictEqual(rebuilt.getAttribute('data-entry-id'), kind);
      assert.strictEqual(rebuilt.getAttribute('data-kind'), kind);
      assert.strictEqual(rebuilt.getAttribute('data-streaming'), 'false');
      assert.strictEqual(rebuilt.getAttribute('data-render-window'), null);
    }
    NS.transcriptView.reset();
  });

  test('both tool shell rebuild paths retain anchors, icons and render windows', () => {
    const { NS } = fixture();
    const tool = { toolCallId: 't', title: 'Tool', kind: 'execute', status: 'completed', command: null, locations: [], items: [] };
    const attach = NS.icons.attach;
    const attached: StubNode[] = [];
    NS.icons.attach = (node: StubNode, entry: unknown) => { attached.push(node); attach(node, entry); };
    for (const path of ['append', 'updateTool']) {
      const entry = { id: path, kind: 'tool', toolCallId: 't', streaming: false };
      NS.transcriptView.append(entry, tool);
      const previous = NS.transcriptView.node(path);
      const head = previous.querySelector('.tool-head');
      head.parentNode.removeChild(head);
      if (path === 'append') { NS.transcriptView.append(entry, tool); }
      else { NS.transcriptView.updateTool(path, tool); }
      const rebuilt = NS.transcriptView.node(path);
      assert.notStrictEqual(rebuilt, previous);
      assert.strictEqual(rebuilt.getAttribute('data-entry-id'), path);
      assert.strictEqual(rebuilt.getAttribute('data-kind'), 'tool');
      assert.strictEqual(rebuilt.getAttribute('data-streaming'), 'false');
      assert.strictEqual(rebuilt.getAttribute('data-render-window'), 'true');
      assert.strictEqual(NS.transcriptView.entry(path).toolView, tool);
      assert.ok(attached.includes(rebuilt));
    }
    NS.transcriptView.reset();
  });

  test('render-window metadata keeps streaming bodies live and excludes permission/form cards', () => {
    const { NS } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'x', streaming: true });
    assert.strictEqual(NS.transcriptView.node('stream').getAttribute('data-render-window'), 'true');
    assert.strictEqual(NS.transcriptView.node('stream').getAttribute('data-streaming'), 'true');
    NS.transcriptView.patch('stream', { streaming: false });
    assert.strictEqual(NS.transcriptView.node('stream').getAttribute('data-streaming'), 'false');
    NS.transcriptView.append({ id: 'permission', kind: 'permission', permission: {} });
    NS.transcriptView.append({ id: 'form', kind: 'elicitation', elicitation: {} });
    assert.strictEqual(NS.transcriptView.node('permission').getAttribute('data-render-window'), null);
    assert.strictEqual(NS.transcriptView.node('form').getAttribute('data-render-window'), null);
    NS.transcriptView.reset();
  });

  // [CUSTOM- 2026-11-08: host text deltas (appendText) and delta markdown frames.
  test('appendText grows the text, tolerates overlap and refuses gaps or divergence', () => {
    const { NS } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'hello', streaming: true });
    assert.strictEqual(NS.transcriptView.appendText('stream', 5, ' world'), true);
    assert.strictEqual(NS.transcriptView.entry('stream').text, 'hello world');
    assert.strictEqual(NS.transcriptView.appendText('stream', 6, 'world'), true, 'fully contained overlap');
    assert.strictEqual(NS.transcriptView.appendText('stream', 9, 'ld!'), true, 'partial overlap');
    assert.strictEqual(NS.transcriptView.entry('stream').text, 'hello world!');
    assert.strictEqual(NS.transcriptView.appendText('stream', 20, 'x'), false, 'gap');
    assert.strictEqual(NS.transcriptView.appendText('stream', 6, 'WORLD'), false, 'divergent overlap');
    assert.strictEqual(NS.transcriptView.appendText('missing', 0, 'x'), false, 'unknown entry');
    assert.strictEqual(NS.transcriptView.entry('stream').text, 'hello world!');
    NS.transcriptView.patch('stream', { streaming: false });
    NS.transcriptView.appendText('stream', 12, '?');
    assert.strictEqual(NS.transcriptView.entry('stream').streaming, true, 'a delta implies a streaming record, as the whole append did');
    NS.transcriptView.reset();
  });

  test('streaming requests name a length and compose delta frames per generation', () => {
    const { NS, sanitized } = fixture();
    NS.transcriptView.append({ id: 'stream', kind: 'assistant', text: 'one\n\ntwo', streaming: true });
    const first = NS.transcriptView.pendingMarkdown();
    assert.strictEqual(first.length, 1);
    assert.strictEqual(first[0].text, '', 'the growing body is not uploaded');
    assert.strictEqual(first[0].textLength, 'one\n\ntwo'.length);
    assert.strictEqual(first[0].check, 'one\n\ntwo');
    assert.strictEqual(first[0].streamGeneration, undefined);
    NS.transcriptView.queueMarkdown([{ entryId: 'stream', sessionId: 'stream-session', html: '',
      stream: { sourceLength: 8, generation: 7, start: 0, blocks: ['<p>one</p>'], tailHtml: '<p>two</p>' } }]);
    NS.transcriptView.appendText('stream', 8, '\n\nthree');
    const next = NS.transcriptView.pendingMarkdown();
    assert.strictEqual(next[0].streamGeneration, 7);
    assert.strictEqual(next[0].streamBlocks, 1);
    NS.transcriptView.queueMarkdown([{ entryId: 'stream', sessionId: 'stream-session', html: '',
      stream: { sourceLength: 15, generation: 7, start: 1, blocks: ['<p>two</p>'], tailHtml: '<p>three</p>' } }]);
    const body = NS.transcriptView.node('stream').querySelector('.bubble-body');
    assert.strictEqual(sanitized.filter(c => c.html === '<p>one</p>').length, 1, 'held block is not re-sanitized');
    assert.ok(body.textContent.includes('<p>two</p>') && body.textContent.includes('<p>three</p>'));
    // A delta built on blocks this client does not hold is dropped, and the next ask wants everything.
    NS.transcriptView.appendText('stream', 15, ' more');
    NS.transcriptView.pendingMarkdown();
    NS.transcriptView.queueMarkdown([{ entryId: 'stream', sessionId: 'stream-session', html: '',
      stream: { sourceLength: 20, generation: 99, start: 2, blocks: [], tailHtml: '<p>three more</p>' } }]);
    const retry = NS.transcriptView.pendingMarkdown();
    assert.strictEqual(retry.length, 1);
    assert.strictEqual(retry[0].streamGeneration, undefined);
    NS.transcriptView.reset();
  });

  test('a growing raw tool output is appended in place instead of rebuilding the body', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    const tool = (output: string) => ({ toolCallId: 't', title: 'Run', kind: 'execute', status: 'in_progress',
      command: 'ls', locations: [], items: [], output });
    const node = NS.toolCallView.render(tool('line 1\n'), 'e1');
    const pre = node.querySelector('.tool-raw');
    NS.toolCallView.update(node, tool('line 1\nline 2\n'), 'e1');
    assert.strictEqual(node.querySelector('.tool-raw'), pre, 'same node: selection and inner scroll survive');
    assert.strictEqual(pre.textContent, 'line 1\nline 2\n');
    NS.toolCallView.update(node, tool('rewritten\n'), 'e1');
    assert.strictEqual(node.querySelector('.tool-raw').textContent, 'rewritten\n', 'a non-prefix rewrite still shows the new text');
    NS.toolCallView.update(node, { ...tool('rewritten\n'), command: 'pwd' }, 'e1');
    assert.notStrictEqual(node.querySelector('.tool-raw'), pre, 'a layout change rebuilds');
  });

  test('a changed markdown text item is re-rendered in its existing host', () => {
    const { NS } = loadClient({}, { syncFrames: true });
    const tool = (text: string) => ({ toolCallId: 't', title: 'Run', kind: 'execute', status: 'in_progress',
      command: 'ls', locations: [], items: [{ type: 'content', block: { type: 'text', text } }] });
    const node = NS.toolCallView.render(tool('first'), 'e2');
    const host = node.querySelector('.tool-text');
    NS.toolCallView.update(node, tool('first and more'), 'e2');
    assert.strictEqual(node.querySelector('.tool-text'), host, 'the host is kept');
    const asks = NS.toolCallView.pendingMarkdownItems('s');
    assert.ok(asks.some((item: { text: string }) => item.text === 'first and more'), 'the new text is requested');
  });
});

// [CUSTOM- 上下文压缩摘要：官方 Claude 插件同款的折叠行。
// 它不是用户消息、不是工具卡；不进大纲 / 置顶 / 轮次计数。
suite('chat client logic: compacted chat row (stub DOM)', () => {
  function compactRow(NS: Record<string, any>, entry: Record<string, unknown>): {
    record: StubNode; details: StubNode;
  } {
    const container = new StubNode('div');
    renderEntry(NS, container, entry);
    const record = container.querySelector('[data-kind]') as StubNode;
    const details = (record.tagName === 'DETAILS' ? record : record.querySelector('details.compact')) as StubNode;
    assert.ok(details, 'the compact row must render as a details element');
    return { record, details };
  }

  test('renders a collapsed row with the official label and raw summary', () => {
    const { NS } = loadClient();
    const { details } = compactRow(NS, {
      id: 'c1', kind: 'compact', at: Date.now(), compactionId: 'c1',
      text: 'earlier context', trigger: 'auto', preTokens: 176200, status: 'completed',
    });

    assert.strictEqual(details.open, false, 'collapsed by default');
    assert.strictEqual(details.querySelector('.compact-label')!.textContent,
      'Compacted chat · auto · 176k tokens freed');
    assert.strictEqual(details.querySelector('.compact-body')!.textContent, 'earlier context');
  });

  test('patch applies rendered html to the same details node', () => {
    const { NS } = loadClient();
    NS.dom.setSanitizedHtml = (node: StubNode, html: string) => { node.textContent = html; };
    const { record, details } = compactRow(NS, {
      id: 'c2', kind: 'compact', at: 1, compactionId: 'c2', text: 'summary',
    });
    const before = details;

    NS.transcriptView.patch('c2', { html: '<p>rendered</p>' });
    assert.strictEqual(record.querySelector('details.compact'), before,
      'the details node must not be rebuilt (the user may have it open)');
    assert.strictEqual(details.querySelector('.compact-body')!.textContent, '<p>rendered</p>');
  });

  test('patch updates the metadata label and error', () => {
    const { NS } = loadClient();
    const { details } = compactRow(NS, {
      id: 'c3', kind: 'compact', at: 1, compactionId: 'c3', text: 'summary',
    });

    NS.transcriptView.patch('c3', { trigger: 'manual', preTokens: 2000, error: 'Compaction failed.' });
    assert.strictEqual(details.querySelector('.compact-label')!.textContent,
      'Compacted chat · manual · 2k tokens freed');
    assert.strictEqual(details.querySelector('.compact-error')!.textContent, 'Compaction failed.');

    NS.transcriptView.patch('c3', { error: null });
    assert.strictEqual(details.querySelector('.compact-error'), null, 'null clears the error');
  });

  test('compact does not count as a message anchor', () => {
    const { NS } = loadClient();
    const before = NS.transcriptView.messageAnchorCount();
    NS.transcriptView.append({ id: 'c4', kind: 'compact', at: 1, compactionId: 'c4', text: 'summary' });
    assert.strictEqual(NS.transcriptView.messageAnchorCount(), before);
  });
});

suite('chat client logic: mermaid blocks (stub DOM)', () => {
  function blockHost(): { host: StubNode; pre: StubNode } {
    const host = new StubNode('div');
    const pre = new StubNode('pre');
    pre.setAttribute('data-mermaid', '1');
    pre.setAttribute('data-lang', 'mermaid');
    const code = new StubNode('code');
    code.textContent = 'graph TD; A-->B';
    pre.appendChild(code);
    host.appendChild(pre);
    return { host, pre };
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 12; i++) { await Promise.resolve(); }
  }

  test('wraps a settled block and switches diagram/source', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: (id: string) => Promise.resolve({ svg: '<svg data-id="' + id + '"></svg>' }),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();

    const block = host.querySelector('.mermaid-block') as StubNode;
    assert.ok(block, 'the fence is wrapped');
    assert.strictEqual(block.getAttribute('data-mermaid-state'), 'ready');
    assert.strictEqual((block.querySelector('.mermaid-chart') as unknown as { innerHTML: string }).innerHTML,
      '<svg data-id="vac-mermaid-1"></svg>');
    assert.strictEqual((block.querySelector('.mermaid-source') as StubNode).hidden, true);

    const sourceBtn = (block.querySelectorAll('[data-mermaid-view]') as StubNode[])
      .find(b => b.getAttribute('data-mermaid-view') === 'source') as StubNode;
    NS.mermaid.showView(sourceBtn);
    assert.strictEqual((block.querySelector('.mermaid-source') as StubNode).hidden, false);
    assert.strictEqual((block.querySelector('.mermaid-chart') as StubNode).hidden, true);
    assert.strictEqual(block.getAttribute('data-view'), 'source');
  });

  // [CUSTOM- 2026-11-09] mermaid 默认把临时容器挂到 document.body；面板 body 是 100vh 的
  // flex 列，渲染慢 / 卡住时它会把整块面板挤走（用户报的「全灰屏」）。现在渲染进一个
  // fixed + 不可见的舞台，由 render 的第三个参数传入，结束后摘掉。
  test('renders into a throwaway hidden stage, never into document.body', async () => {
    const { NS, win, doc } = loadClient();
    const calls: Array<{ id: string; stage: StubNode | null }> = [];
    win.mermaid = {
      initialize: () => {},
      render: (id: string, _text: string, stage: StubNode) => {
        calls.push({ id, stage });
        return Promise.resolve({ svg: '<svg data-id="' + id + '"></svg>' });
      },
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();

    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].stage, 'render 必须拿到第三个参数（渲染容器）');
    assert.strictEqual(calls[0].stage!.className, 'mermaid-stage');
    assert.strictEqual((doc.body as StubNode).contains(calls[0].stage), false,
      '渲染结束后舞台必须摘掉：body 上不许留 mermaid 的临时容器');
  });

  // [CUSTOM- 2026-11-10] mermaid 的 <style> 原本留在 SVG 里（SVGStyleElement）。把它挪成
  // 块上的 HTML <style>：规则本来就带 #vac-mermaid-N 前缀，作用域不变；同时避开 SVG 样式表
  // 那条原生崩溃路径（用户报的「图表/原文来回切换就灰屏」）。
  test('moves the SVG <style> into an HTML style element on the block', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: () => Promise.resolve({
        svg: '<svg><style>#vac-mermaid-1{fill:red}</style><g></g></svg>',
      }),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();

    const block = host.querySelector('.mermaid-block') as StubNode;
    const chart = block.querySelector('.mermaid-chart') as unknown as { innerHTML: string };
    assert.ok(!chart.innerHTML.includes('<style'), 'SVG 里不再有 SVGStyleElement');
    const styleEl = block.querySelector('style') as StubNode;
    assert.ok(styleEl, 'CSS 挪到了块上的 HTML style');
    assert.ok(String(styleEl.textContent).includes('#vac-mermaid-1{fill:red}'));
  });

  // [CUSTOM- 2026-11-10] 隐藏一个还带着选区的子树，下一次鼠标按下会让 Blink 的选区控制器
  // 直接崩掉渲染进程。切走前先把落在将被隐藏节点里的选区折叠掉。
  test('collapses a selection inside the view it is about to hide', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: () => Promise.resolve({ svg: '<svg></svg>' }),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();

    const block = host.querySelector('.mermaid-block') as StubNode;
    const source = block.querySelector('.mermaid-source') as StubNode;
    let removed = 0;
    win.getSelection = () => ({
      rangeCount: 1, anchorNode: source, focusNode: source,
      removeAllRanges: () => { removed++; },
    });
    const buttons = block.querySelectorAll('[data-mermaid-view]') as StubNode[];
    const srcBtn = buttons.find(b => b.getAttribute('data-mermaid-view') === 'source')!;
    const chartBtn = buttons.find(b => b.getAttribute('data-mermaid-view') === 'chart')!;

    NS.mermaid.showView(srcBtn);
    assert.strictEqual(removed, 0, '选区在即将显示的 source 里不动它');
    NS.mermaid.showView(chartBtn);
    assert.strictEqual(removed, 1, '隐藏 source 前把选区折叠掉');
  });

  // [CUSTOM- 2026-11-10] 用户复现：双击工具栏空白处会触发灰屏（崩溃转储里正是 Blink 的
  // 双击选词路径）。第二次按下阻止默认动作，别让它进入选区控制器。
  test('a double-click on the toolbar does not start word selection', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: () => Promise.resolve({ svg: '<svg></svg>' }),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();

    const toolbar = host.querySelector('.mermaid-toolbar') as StubNode;
    let prevented = 0;
    toolbar.dispatch('mousedown', { detail: 1, preventDefault: () => { prevented++; } });
    assert.strictEqual(prevented, 0, '单击照常');
    toolbar.dispatch('mousedown', { detail: 2, preventDefault: () => { prevented++; } });
    assert.strictEqual(prevented, 1, '双击的第二次按下被拦下');
  });

  test('does not touch a streaming block', () => {
    const { NS } = loadClient();
    const { host } = blockHost();
    NS.mermaid.decorate(host, true);
    assert.strictEqual(host.querySelector('.mermaid-block'), null);
  });

  test('falls back to source when rendering fails', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: () => Promise.reject(new Error('bad syntax')),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();

    const block = host.querySelector('.mermaid-block') as StubNode;
    assert.strictEqual(block.getAttribute('data-mermaid-state'), 'error');
    assert.strictEqual((block.querySelector('.mermaid-source') as StubNode).hidden, false);
    assert.strictEqual((block.querySelector('.mermaid-error') as StubNode).hidden, false);
    const chartBtn = (block.querySelectorAll('[data-mermaid-view]') as StubNode[])
      .find(b => b.getAttribute('data-mermaid-view') === 'chart') as StubNode;
    assert.strictEqual(chartBtn.disabled, true);
  });

  test('decorating twice leaves one wrapper', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: () => Promise.resolve({ svg: '<svg></svg>' }),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    NS.mermaid.decorate(host, false);
    await settle();
    assert.strictEqual(host.querySelectorAll('.mermaid-block').length, 1);
  });

  test('transcript records defer Mermaid until they settle', () => {
    const { NS } = loadClient();
    const calls: boolean[] = [];
    NS.mermaid.decorate = (_node: StubNode, streaming: boolean) => { calls.push(streaming); };
    NS.dom.setSanitizedHtml = (node: StubNode, html: string) => { node.textContent = html; };
    NS.transcriptView.init(new StubNode('div'));

    NS.transcriptView.append({
      id: 'a1', kind: 'assistant', at: 1, text: 'graph TD; A-->B', streaming: true,
    }, undefined);
    assert.deepStrictEqual(calls, [true], 'a streaming reply is not rendered');

    NS.transcriptView.patch('a1', {
      streaming: false,
      html: '<pre data-mermaid="1"><code>graph TD; A--&gt;B</code></pre>',
    });
    assert.strictEqual(calls[calls.length - 1], false, 'settling triggers the render');

    const tool = {
      toolCallId: 'tc1', title: 'Run', kind: 'execute', status: 'in_progress',
      command: 'ls', locations: [], items: [],
    };
    NS.transcriptView.append({
      id: 't1', kind: 'tool', at: 2, toolCallId: 'tc1', toolView: tool,
    }, tool);
    assert.strictEqual(calls[calls.length - 1], true, 'a running tool still defers');
    NS.transcriptView.updateTool('t1', { ...tool, status: 'completed' });
    assert.strictEqual(calls[calls.length - 1], false, 'tool completion triggers the render');
  });

  test('zoom controls are per block, clamp to 50-200 and reset to 100', async () => {
    const { NS, win } = loadClient();
    win.mermaid = {
      initialize: () => {},
      render: () => Promise.resolve({ svg: '<svg></svg>' }),
    };
    const { host } = blockHost();
    NS.mermaid.decorate(host, false);
    await settle();
    const block = host.querySelector('.mermaid-block') as StubNode;
    const zoomButton = (action: string) => block.querySelectorAll('[data-mermaid-zoom-action]')
      .find(button => button.getAttribute('data-mermaid-zoom-action') === action) as StubNode;

    NS.mermaid.zoom(zoomButton('in'));
    assert.strictEqual(block.getAttribute('data-mermaid-zoom'), '110');
    assert.strictEqual(block.querySelector('[data-mermaid-zoom-label]')!.textContent, '110%');

    (block as unknown as { mermaidZoom: number }).mermaidZoom = 200;
    NS.mermaid.zoom(zoomButton('in'));
    assert.strictEqual(block.getAttribute('data-mermaid-zoom'), '200', 'upper clamp');

    (block as unknown as { mermaidZoom: number }).mermaidZoom = 50;
    NS.mermaid.zoom(zoomButton('out'));
    assert.strictEqual(block.getAttribute('data-mermaid-zoom'), '50', 'lower clamp');

    NS.mermaid.zoom(zoomButton('reset'));
    assert.strictEqual(block.getAttribute('data-mermaid-zoom'), '100');
    assert.strictEqual(block.querySelector('[data-mermaid-zoom-label]')!.textContent, '100%');

    const second = blockHost();
    NS.mermaid.decorate(second.host, false);
    await settle();
    const other = second.host.querySelector('.mermaid-block') as StubNode;
    assert.strictEqual(other.getAttribute('data-mermaid-zoom'), '100', 'each block owns its zoom');

    const chart = block.querySelector('.mermaid-chart') as StubNode;
    assert.ok(String(chart.getAttribute('style') || '').includes('--vac-mermaid-zoom'),
      'the stub fallback still records the zoom variable');
  });
});

// [CUSTOM- 提供商（Model providers）在**输入卡的模型选择**里的表现：
// · 提供商会话 → 菜单只有该提供商一段，值是裸 modelId，按钮显示 "(Provider) 模型名"；
// · Agent 默认会话 → 一段「Agent default」，并把设置过的自定义模型补进去
//   （agent 的 model 选项不一定列出它们，用户看到的就是"菜单是空的"）。
suite('chat client logic: provider sessions in the model picker (stub DOM)', () => {
  function pickerHarness(): {
    NS: Record<string, any>; pickers: StubNode; posted: Array<Record<string, unknown>>;
    docListeners: Record<string, Array<(event: any) => void>>;
    pop: ReturnType<typeof popoverElements>;
  } {
    const pop = popoverElements();
    const pickers = new StubNode('div');
    const { NS, docListeners } = loadClient({
      promptInput: new StubNode('textarea'),
      sendStopBtn: new StubNode('button'),
      slashPopup: new StubNode('div'),
      slashBtn: new StubNode('button'),
      attachments: new StubNode('div'),
      configPickers: pickers,
      contextMeter: new StubNode('div'),
      popover: pop.root,
    });
    const posted: Array<Record<string, unknown>> = [];
    NS.bridge.post = (message: Record<string, unknown>) => { posted.push(message); };
    NS.bridge.postForSession = (message: Record<string, unknown>) => { posted.push(message); };
    NS.composer.init();
    NS.popover.install();
    return { NS, pickers, posted, docListeners, pop };
  }

  const modelOption = (current: string, options: unknown[] = []) => ({
    id: 'model', name: 'Model', description: 'Which model', category: 'model', type: 'select',
    currentValue: current, options,
  });

  const session = (id: string) => ({
    sessionId: id, agentName: 'Claude Code', title: null, cwd: '/tmp',
    createdAt: '', loading: false, running: false, unread: false,
  });

  test('a provider session lists that provider only, and labels the button with it', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      configOptions: [modelOption('deepseek-v4.1-flash')],
      customModels: [
        { modelId: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
        { modelId: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro' },
      ],
      customModelsSupported: true,
      providerId: 'deepseek',
      providerName: 'Deepseek',
    });

    const btn = h.pickers.querySelector('.picker-btn')!;
    assert.ok(btn.textContent.includes('(Deepseek) DeepSeek V4.1 Flash'), btn.textContent);

    dispatchClick(btn, h.docListeners);
    const groups = h.pickers.querySelectorAll('.picker-group');
    // [CUSTOM- 2026-12-07 换提供商：当前提供商一段 + 「Agent default」段（回到默认连接）。
    assert.strictEqual(groups.length, 2, 'current provider section plus the Agent default section');
    assert.ok(groups[0].textContent.includes('Deepseek'));
    assert.ok(groups[1].textContent.includes('Agent default'));
    const items = h.pickers.querySelectorAll('.picker-item');
    assert.deepStrictEqual(items.map(item => item.textContent), [
      'DeepSeek V4.1 Flash', 'DeepSeek V4 Pro', 'Continue on Agent default',
    ]);

    dispatchClick(items[1], h.docListeners);
    const set = h.posted.filter(message => message.type === 'setConfigOption');
    assert.deepStrictEqual(set, [{ type: 'setConfigOption', sessionId: 's1', configId: 'model', value: 'deepseek-v4-pro' }]);
  });

  test('a session sub-agent picker offers the same connection models and posts setSubagentModel', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      configOptions: [modelOption('m1')],
      customModels: [
        { modelId: 'm1', name: 'M1' },
        { modelId: 'm2', name: 'M2' },
      ],
      customModelsSupported: true,
      providerId: 'deepseek',
      providerName: 'Deepseek',
      modelProviders: [{
        id: 'deepseek', name: 'Deepseek', apiType: 'anthropic',
        models: [{ modelId: 'm1', name: 'M1' }, { modelId: 'm2', name: 'M2' }],
        compatible: true,
      }],
      subagentModelsSupported: true,
      subagentModel: null,
    });
    const subagent = h.pickers.querySelectorAll('.picker')
      .find(node => node.getAttribute('data-category') === 'subagent')!;
    assert.ok(subagent);
    assert.strictEqual(subagent.querySelector('.picker-btn')!.textContent, 'Main',
      '默认态压缩显示 Main，给底栏让宽');
    dispatchClick(subagent.querySelector('.picker-btn')!, h.docListeners);
    const items = subagent.querySelectorAll('.picker-item');
    assert.deepStrictEqual(items.map(item => (item.querySelector('.picker-item-label') ?? item).textContent),
      ['Same as main', 'M1', 'M2']);
    h.posted.length = 0;
    dispatchClick(items[2], h.docListeners);
    assert.deepStrictEqual(h.posted, [{ type: 'setSubagentModel', sessionId: 's1', modelId: 'm2' }]);

    h.NS.composer.setMeta({
      configOptions: [modelOption('m1')],
      customModels: [{ modelId: 'm1', name: 'M1' }, { modelId: 'm2', name: 'M2' }],
      customModelsSupported: true,
      providerId: 'deepseek',
      providerName: 'Deepseek',
      subagentModelsSupported: true,
      subagentModel: 'm2',
    });
    const updated = h.pickers.querySelectorAll('.picker')
      .find(node => node.getAttribute('data-category') === 'subagent')!;
    assert.strictEqual(updated.querySelector('.picker-btn')!.textContent, 'M2');
    assert.strictEqual(updated.querySelector('.picker-btn')!.title, 'Sub Agent: M2');
  });

  test('switching to another provider asks for confirmation and copies context by default', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      configOptions: [modelOption('m1')],
      customModels: [{ modelId: 'm1', name: 'M1' }],
      customModelsSupported: true,
      providerId: 'deepseek',
      providerName: 'Deepseek',
      modelProviders: [
        { id: 'deepseek', name: 'Deepseek', apiType: 'anthropic', models: [{ modelId: 'm1', name: 'M1' }], compatible: true },
        { id: 'other', name: 'Other', apiType: 'anthropic', models: [{ modelId: 'o1', name: 'O1' }], compatible: true },
      ],
    });

    dispatchClick(h.pickers.querySelector('.picker-btn')!, h.docListeners);
    const target = h.pickers.querySelectorAll('.picker-item')
      .find(item => item.textContent.includes('O1'))!;
    dispatchClick(target, h.docListeners);

    assert.strictEqual(h.pop.checkWrap.hidden, false, 'the context handoff is offered');
    assert.strictEqual(h.pop.checkLabel.textContent, 'Copy the recent conversation into the new session');
    assert.strictEqual(h.pop.checkInput.checked, true, 'context handoff defaults on');

    h.posted.length = 0;
    dispatchClick(popoverButton(h.pop.root, 'confirm')!, h.docListeners);
    assert.deepStrictEqual(h.posted, [{
      type: 'continueSessionWithProvider',
      sessionId: 's1',
      providerId: 'other',
      modelId: 'o1',
      copyContext: true,
    }]);
  });

  test('the picker button tooltip carries the full model name and the option hint', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      configOptions: [modelOption('deepseek-v4.1-flash-economy')],
      customModels: [{ modelId: 'deepseek-v4.1-flash-economy', name: 'DeepSeek V4.1 Flash Economy' }],
      customModelsSupported: true,
      providerId: 'deepseek',
      providerName: 'Deepseek',
    });

    const btn = h.pickers.querySelector('.picker-btn')!;
    assert.ok(btn.title.includes('(Deepseek) DeepSeek V4.1 Flash Economy'), btn.title);
    assert.ok(btn.title.includes('Which model'), 'the option description stays in the tooltip');
  });

  test('a provider session prefixes the label even without a display name', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      configOptions: [modelOption('deepseek-v4-pro')],
      customModels: [{ modelId: 'deepseek-v4-pro', name: 'deepseek-v4-pro' }],
      customModelsSupported: true,
      providerId: 'deepseek',
    });
    assert.ok(h.pickers.querySelector('.picker-btn')!.textContent.includes('(deepseek) deepseek-v4-pro'));
  });

  test('an Agent-default session still offers the configured custom models', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      // The agent reported no model candidates at all: the menu must not come up empty.
      configOptions: [modelOption('my-gateway-model')],
      customModels: [{ modelId: 'my-gateway-model', name: 'Gateway Model' }],
      customModelsSupported: true,
    });

    assert.ok(h.pickers.querySelector('.picker-btn')!.textContent.includes('Gateway Model'));
    dispatchClick(h.pickers.querySelector('.picker-btn')!, h.docListeners);
    const groups = h.pickers.querySelectorAll('.picker-group');
    assert.strictEqual(groups.length, 1);
    assert.ok(groups[0].textContent.includes('Agent default'));
    const items = h.pickers.querySelectorAll('.picker-item');
    assert.deepStrictEqual(items.map(item => item.textContent), ['Gateway Model']);
  });

  test('a menu with nothing to offer says so instead of showing a blank box', () => {
    const h = pickerHarness();
    h.NS.composer.setFocus(session('s1'), {
      configOptions: [modelOption('m1')],
      customModels: [],
      customModelsSupported: true,
    });
    dispatchClick(h.pickers.querySelector('.picker-btn')!, h.docListeners);
    const note = h.pickers.querySelector('.picker-note');
    assert.ok(note, 'an empty menu carries a note');
    assert.ok(note!.textContent.includes('reported no models'));
  });
});
