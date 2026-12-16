#!/usr/bin/env node
// =============================================================================
// preview-records.mjs — 在**真 Chromium** 里渲染记录区并截图（布局验收用）
//
// 为什么需要它（真实的两次翻车）：
//   记录区的布局问题一直是"推理 + 让用户 F5 看"两条腿走——而本项目的测试边界写得很清楚：
//   桩 DOM 能测**逻辑**（结构/顺序/类名/切分），**测不了布局**（尺寸/换行/对齐）。
//   2026-09-29 一天之内在同一个点上翻了两次：
//     · 以为"作者样式能覆盖 details 折叠时隐藏子节点" ⇒ 折叠态其实什么都看不到；
//     · 以为 flex-wrap + flex-basis:100% 会让正文换行 ⇒ 展开态正文跑到了图标行。
//   两次都是**纯布局**的假设，两次都靠用户 F5 才发现。这个脚本把这一环自动化：
//   它**不重写**任何标记与样式，直接把 webview 真正用的 CSS + 客户端脚本搬进一个
//   独立 HTML，让真浏览器渲染，再截图（可以让人看，也可以让 AI 读图）。
//
// 它复用生产代码，不复制知识（pitfall #19）：
//   · CSS  = src/ui/chat/html/styles.ts 的模板体
//   · 标记 = src/ui/chat/html/body.ts 的模板体（surface 固定为 view）
//   · 脚本 = src/ui/chat/html/client/index.ts 里 MODULES 的全部客户端模块（按同一顺序）
//   所有这些都通过"抽取模板字符串"得到——与 check-webview-client.mjs 同一套机制。
//
// 用法：
//   node scripts/preview-records.mjs [--out <dir>] [--keep]
//     生成 <dir>/records.html，并对下面 SHOTS 里的每一档各截一张图。
//     默认 <dir> = 系统临时目录/vac-preview，默认截图后删除 HTML（--keep 保留）。
//     需要本机有 Chrome 或 Edge（Windows 上 Edge 一定有）。没有浏览器时**跳过**并 exit 0。
//   node scripts/preview-records.mjs --print  # 只打印 HTML 路径，不截图
//
// 改前 / 改后对比配方（布局改动的标准验收姿势，pitfall #31）：
//   1) 改动前：git stash → npm run compile-tests → 本脚本 --out <tmp>/vac-before
//   2) 改动后：git stash pop → npm run compile-tests → 本脚本 --out <tmp>/vac-after
//   3) 并排看两张同名图（如 composer-wide.png），差异就是改动本身。
//   要读数字而不只是看图：
//     <浏览器> --headless=new --disable-gpu --hide-scrollbars --user-data-dir=<tmp>/p \
//       --virtual-time-budget=2500 --window-size=1440,1000 \
//       --dump-dom "file:///<dir>/records.html#composerwideprobe" | grep -o '{"kind":"composer".*}'
//   ⚠️ 宽度类问题必须显式给 --window-size（且记住 innerWidth ≈ 窗口宽 − 16），因为默认的
//   500 是**故意的窄档** —— 输入卡的限宽（720px）与右侧的预留功能区（240px）在它下面根本
//   不显形，截出来的"改前/改后"会一模一样。
// =============================================================================
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(SCRIPT_DIR, '..');
const HTML_DIR = join(ROOT, 'src', 'ui', 'chat', 'html');
const CLIENT_DIR = join(HTML_DIR, 'client');

// 启动自检：driver() 的返回值是**模板字符串**，里面出现反引号会把它提前
// 结束 —— 而本脚本不在 check-webview-client.mjs 的扫描范围内（它只看 src/ui/chat/html/**），
// 于是这类错误要到运行时才炸，而且报错位置指向别处。这个文件已经踩过十次，直接自检。
(function assertNoBackticksInDriver() {
  const src = readFileSync(fileURLToPath(import.meta.url), "utf8");
  // ⚠️ 这里曾经是 src.indexOf("function driver()") —— 而它命中的是**本自检
  // 自己那行代码里的字面量**（就在上面几行），于是 bt/end 落在几十字符的空当里，自检一直在
  // 校验一段几乎空的区域：我在驱动里写进两个反引号（模板提前终止、整个脚本语法错误、浏览器里
  // 所有探针一起哑掉），它照样报 OK。定位真身的判据必须是**行首**那个定义，且取**最后一个**
  // 匹配（本文件里只有一处真定义）。守卫自己坏掉的方式就是静默放行 —— 见 pitfalls #19/#27。
  const start = src.lastIndexOf(String.fromCharCode(10) + "function driver()");
  const bt = src.indexOf("`", start);
  const end = src.indexOf("`;", bt + 1);
  const body = src.slice(bt + 1, end);
  if (bt < 0 || end < bt || body.length < 1000) {
    console.error("  [FATAL] 找不到真正的 driver 模板体（自检自身可能又跑偏了）—— 别信这次 OK");
    process.exit(1);
  }
  if (body.indexOf("`") >= 0) {
    console.error("  [FATAL] driver() 的模板体里有反引号（pitfalls #11）—— 它会被当成字符串结束符");
    process.exit(1);
  }
})();
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const OUT_DIR = value('--out', join(tmpdir(), 'vac-preview'));
const PRINT_ONLY = flag('--print');
const MIDDLE_SCROLL_PROBE = flag('--middle-scroll-probe');
const WHEEL_SCROLL_PROBE = flag('--wheel-scroll-probe');
const KEEP = flag('--keep') || PRINT_ONLY;

/**
 * The REAL runtime strings, taken from the compiled modules.
 *
 * This script used to re-parse the `.ts` template literals
 * itself — and that copy was WRONG in a way that mattered: TypeScript unescapes
 * `\\u25b8` to `▸`, while a raw text extraction hands the literal 6-character
 * string to the browser, so every escaped glyph came out as text (`▸` visible
 * on the card). Rather than re-implement the TS lexer, take what the compiler
 * produced: `npm run compile-tests` writes `out/**`, and importing it means this
 * harness renders the same bytes the webview gets — no second source of truth
 * (pitfall #19).
 */
function loadCompiled() {
  const url = pathToFileURL(join(ROOT, 'out', 'ui', 'chat', 'html', 'index.js')).href;
  if (!existsSync(fileURLToPath(url))) {
    console.log('  [SKIP] 还没有 out/ 编译产物：先跑 `npm run compile-tests`（或 npm test）');
    process.exit(0);
  }
  const require = createRequire(import.meta.url);
  const dir = join(ROOT, 'out', 'ui', 'chat', 'html');
  const SafeMarkdown = require(join(dir, '..', 'markdown')).SafeMarkdown;
  const markdown = new SafeMarkdown();
  return {
    styles: require(join(dir, 'styles')).styles,
    body: require(join(dir, 'body')).body,
    clientSource: require(join(dir, 'client', 'index')).clientSource,
    // 宿主侧 SafeMarkdown 的**真实输出**，不做手写近似 ——
    // #linkclick 档要验的正是"宿主写出来的 HTML 经过真 sanitize / 真点击之后还剩什么"，
    // 于是它的**输入**必须是真产物（同 #bootround 用真 clientSource 的道理）。
    fileLinkHtml: markdown.render('[GOAL.md:74](GOAL.md:74)'),
    // 工具正文也必须走真的 SafeMarkdown：预览原先自己拼 `<pre><code>`，
    // 既不是宿主产物，也绕过了 webview 默认样式（阅读卡片色块曾因此漏检）。
    renderMarkdown: (text) => markdown.render(text),
  };
}

/**
 * The records to render. Shapes come from the real entry model
 * (src/ui/chat/transcript/types.ts); `html` is what SafeMarkdown would have returned
 * (the extension-side round trip is not part of what this script measures, and
 * pretending it returned something is honest here — it is the input, not the subject).
 */
const AT = Date.parse('2026-09-29T10:24:00Z');
// 脱敏的 Read 载荷：与 claude-agent-acp 0.91.0 的真实形状一致（无语言围栏 +
// 「行号<Tab>原文」），但路径/内容全部换成虚构示例。用于验证真实 SafeMarkdown
// 渲染 + 净化 + 工具卡装饰后的代码块观感（见 #readblock 档）。
const READ_TEXT = [
  '```',
  '1\t# Sample module notes',
  '2\t',
  '3\t> Type: Editor · Source: Source/Editor/Sample',
  '4\t',
  '5\t## Overview',
  '6\t',
  '7\tSampleEditor is **the editor-side layer** for the sample feature.',
  '8\t',
  '9\tint main() {',
  '10\t    return 0;',
  '11\t    const veryLongName = "' + '0123456789'.repeat(24) + '";',
  '12\t}',
  '```',
].join('\n');
const FIXTURES = [
  { id: 'u1', kind: 'user', at: AT, text: '请继续' },
  {
    id: 'a1', kind: 'assistant', at: AT + 1000,
    text: '啊唯，三条都收到。先读现有代码确认 #2 和 #3 的现状。',
    html: '<p>啊唯，三条都收到。先读现有代码确认 #2 和 #3 的现状。</p>',
  },
  { id: 'u2', kind: 'user', at: AT + 2000, text: '第一行\n第二行\n第三行' },
  {
    id: 'a2', kind: 'assistant', at: AT + 3000, streaming: false,
    text: '这是助手消息的折叠验收。',
    html: '<p>这是助手消息的折叠验收。</p>'
      + '<ul><li>折叠后应当只占一行：图标 + 三角 + 正文首行</li>'
      + '<li>展开后正文应当在标题行的下面</li></ul>'
      + '<pre><code>npm test\nnpm run lint</code></pre>'
      + '<p>最后一段，用来撑出高度。</p>',
  },
  {
    id: 't1', kind: 'thought', at: AT + 4000, streaming: false, elapsedMs: 3200,
    text: '推理内容', html: '<p>思考块本来就能折叠，这里只是对照。</p>',
  },
  // 工具卡的 IN / OUT 段（对齐官方插件）。第一张带 description
  // （官方那个"Bash 查看博客目录…"就是它），第二张刻意没有 —— 用来对照回退到命令行。
  {
    id: 'tool1', kind: 'tool', at: AT + 5000,
    toolView: {
      toolCallId: 'call_bash_1', title: 'ls -la "D:/work/demo-site"', kind: 'execute',
      status: 'completed', toolName: 'Bash', description: '查看博客目录及父目录现有内容',
      command: 'ls -la "D:/work/demo-site" 2>/dev/null && echo "---" && ls "D:/work" 2>/dev/null',
      locations: [], elapsedMs: 420,
      items: [{ type: 'content', block: { type: 'text', text: 'total 4\ndrwxr-xr-x 1 user 1049089 0 Sep 29 16:06 .\ndrwxr-xr-x 1 user 1049089 0 Sep 29 16:06 ..\n---\ndemo-site\ndemo-site-astro' } }],
    },
  },
  {
    id: 'tool2', kind: 'tool', at: AT + 6000,
    toolView: {
      toolCallId: 'call_bash_2', title: 'npm test', kind: 'execute',
      status: 'completed', toolName: 'Bash',
      command: 'npm test',
      locations: [], elapsedMs: 91000,
      items: [{ type: 'content', block: { type: 'text', text: '136 passing (1s)\n[main] Extension host exited with code: 0' } }],
    },
  },
  // 兜底：content 里没有可渲染的项（这里给一个空白文本块，真机上
  // 表现为"OUT 是个空盒子"），但 agent 报了 rawOutput ⇒ OUT 显示原始输出。
  // 表单卡（AskUserQuestion）。字段表取自**真 adapter v0.84.0** 在
  // 本机实跑时送来的 requestedSchema（见 scripts/probe-elicitation.mjs）：
  // 每题一个 oneOf（选项标签即 const）+ 一个 "Other" 自由文本框。
  {
    id: 'ask1', kind: 'elicitation', at: AT + 8000,
    elicitation: {
      promptId: 's1:1', sessionId: 's1', message: '选哪个方案？', status: 'pending',
      fields: [
        {
          name: 'question_0', kind: 'select', title: '选哪个方案',
          options: [{ value: 'A 方案', title: 'A 方案' }, { value: 'B 方案', title: 'B 方案' }],
        },
        { name: 'question_0_custom', kind: 'text', title: 'Other' },
      ],
    },
  },
  {
    id: 'tool3', kind: 'tool', at: AT + 7000,
    toolView: {
      toolCallId: 'call_bash_3', title: 'git status --short', kind: 'execute',
      status: 'completed', toolName: 'Bash', description: '查看工作区状态',
      command: 'git status --short',
      locations: [], elapsedMs: 120,
      output: ' M src/ui/chat/html/client/toolCallView.ts\n?? scripts/preview-records.mjs',
      items: [{ type: 'content', block: { type: 'text', text: '   ' } }],
    },
  },
  {
    id: 'toolread', kind: 'tool', at: AT + 9000,
    toolView: {
      toolCallId: 'call_read_1', title: 'Read sample.txt', kind: 'read',
      status: 'completed', toolName: 'Read', description: 'Read sample.txt',
      locations: [{ path: '/project/src/sample.txt', name: 'sample.txt', line: 1 }],
      elapsedMs: 12,
      items: [{ type: 'content', block: { type: 'text', text: READ_TEXT } }],
    },
  },
];

const THEME = `:root {
  --vscode-editor-background: #1f1f1f;
  /* [CUSTOM-20261013-228] 这条不是"缺个配色"，是**结构性的**缺：
     app CSS 的 body 写着 font-size: var(--vscode-font-size)，变量没定义 ⇒ 该声明在
     "计算值阶段"失效，而 Blink 在 body 之下解析 em 时用的是**错误的基准**
     （实测：0.42em 算成 12px，父级 getComputedStyle 却报 16px；把 body 的 font-size
     显式钉住，同一个 0.42em 立刻回到正确的 6.72px）。后果是预览里所有 em 字号都被放大，
     tab-dot 的字母因此在截图里看着挺大 —— 而真机（VS Code 默认 13px）只有 5.5px，
     用户报的"字母太小"在预览里根本复现不出来。补上它，预览才与真机同基准。 */
  --vscode-font-size: 13px;
  --vscode-sideBar-background: #181818;
  --vscode-panel-border: #2b2b2b;
  --vscode-foreground: #cccccc;
  --vscode-descriptionForeground: #9d9d9d;
  --vscode-button-background: #0e639c;
  --vscode-button-foreground: #ffffff;
  --vscode-button-hoverBackground: #1177bb;
  --vscode-button-secondaryForeground: #ffffff;
  --vscode-textCodeBlock-background: #2b2b2b;
  /* VS Code 的 webview 默认样式表（@layer vscode-default）给每个 <code> 上
     --vscode-textPreformat-background。预览原先没带这份默认样式，于是真实 webview 里
     「<pre> 内 <code> 逐行上背景」的观感在截图里根本复现不出来（Read 卡片缩进黑块）。 */
  --vscode-textPreformat-background: #262626;
  --vscode-textPreformat-foreground: #d19a66;
  --monaco-monospace-font: Consolas, monospace;
  /* 真主题里这两个 token 一定有（Dark+ 就是下面这组），而这份预览主题
     原先没写 —— 子 agent 的 chip（.tool-subagent）用的正是它们，缺了就会与 .tool-name 撞成同色，
     于是"看截图"这条验收根本验不出东西。补上，让预览与真机一致。 */
  --vscode-badge-background: #4d4d4d;
  --vscode-badge-foreground: #ffffff;
  /* 状态色 token：226 的探针发现 waiting/loading/attention 三态的
     background-color 算出来是透明 —— 预览主题里根本没有这些 token，真机里有。
     补齐后预览才验得出"背景与文字是否对比色"。 */
  --vscode-charts-orange: #e78a4e;
  --vscode-charts-yellow: #e5c07b;
  --vscode-charts-blue: #4daafc;
  --vscode-textLink-foreground: #4daafc;
  --vscode-progressBar-background: #0e70c0;
  --vscode-list-hoverBackground: #2a2d2e;
  --vscode-toolbar-hoverBackground: #2a2d2e;
  --vscode-focusBorder: #0078d4;
  --vscode-widget-shadow: rgba(0, 0, 0, 0.36);
  --vscode-input-background: #313131;
  /* 浮层（下拉 / 抽屉 / 历史浮层）那一套 token。真主题里一定有，这份预览主题原先没写 ——
     .outline / .picker-menu / .picker-btn 的 background 全是 var(--vscode-dropdown-background)，
     缺了就等于**没有背景**（透明）：于是"菜单压没压住列表"这类问题在截图里根本看不出来
     （两边都透着底），而 .picker-item.active 的选中态同样量不到。补齐，让预览与真机一致。 */
  --vscode-dropdown-background: #3c3c3c;
  --vscode-dropdown-foreground: #f0f0f0;
  --vscode-dropdown-border: #3c3c3c;
  --vscode-editorWidget-background: #252526;
  --vscode-list-activeSelectionBackground: #094771;
  --vscode-list-activeSelectionForeground: #ffffff;
  --vscode-editor-font-family: Consolas, monospace;
}`;

// VS Code webview 自带的默认元素样式（@layer vscode-default），从
// resources/app/out/vs/workbench/contrib/webview/browser/pre/index.html 抄来。
// **必须带上**：我们自己的样式叠在它上面，但没显式覆盖的属性（例如 <code> 的背景）
// 会由它生效。预览漏掉这份样式时，「<pre> 内 <code> 逐行上背景」在截图里不可见。
const VSCODE_WEBVIEW_DEFAULT = `@layer vscode-default {
  code {
    font-family: var(--monaco-monospace-font);
    color: var(--vscode-textPreformat-foreground);
    background-color: var(--vscode-textPreformat-background);
    padding: 1px 3px;
    border-radius: 4px;
  }
  pre code { padding: 0; }
}`;

/** The driver: render the fixtures, then honour '#collapsed' by closing every fold. */
function driver() {
  return `
(function () {
  var NS = window.__vac;
  var messages = document.getElementById('messages');
  NS.transcriptView.init(messages);
  var fixtures = ${JSON.stringify(FIXTURES)};
  var failed = 0;
  var hash = location.hash;
  // 状态卡模式：不喂记录，让卡片独占消息区。
  // 原因是几何：.empty-state 是 inset:0 的覆盖层，但**只有 .state-card 有背景色**，
  // 底下有记录时正文会从卡片四周透出来 —— 那样截出来的图不是用户看到的样子。
  var CARD_MODE = hash.indexOf('empty') >= 0 || hash.indexOf('connecting') >= 0 || hash.indexOf('ready') >= 0
    // 草稿页（点「+」的新会话页）的用户现场就是"卡片 + 底栏"，
    // 底下有记录时正文会从卡片四周透出来，截出来不是用户看到的样子。
    || hash.indexOf('draft') >= 0;
  // #narrow：把消息区钉死在 260px。**不要**改用 --window-size 来
  // 测窄侧边栏——实测它只影响截图的裁剪，布局视口是另一回事（dump-dom 与 screenshot
  // 两种模式下的视口宽度甚至互不相同），于是"卡片溢出了吗"这个问题的答案会随模式变化。
  // 卡片溢出的判据是**容器**宽度，把容器钉死才是同一件事。
  if (hash.indexOf('narrow') >= 0) {
    var area = document.getElementById('messageArea');
    if (area) { area.style.width = '260px'; }
  }
  if (CARD_MODE) {
    NS.stateCard.init();
    NS.stateCard.setAutoConnect(true);
    if (hash.indexOf('connecting') >= 0) {
      NS.stateCard.onConnection({ type: 'connection', state: 'connecting' });
    } else if (hash.indexOf('ready') >= 0 || hash.indexOf('draft') >= 0) {
      NS.stateCard.setConnected(true);
    }
  }
  // HYDRATE, not append: a real panel always arrives as a snapshot (boot/focus), and
  // hydrating is what gives the client its session id — the very thing the host
  // validates on every renderMarkdown item (see the reply below).
  var SESSION = 'preview-session';
  if (!CARD_MODE && hash.indexOf('middleautoscroll') < 0) {
    try { NS.transcriptView.hydrate({ sessionId: SESSION, entries: fixtures }); }
    catch (err) { failed++; console.warn('hydrate failed:', err); }
  }
  // Tool text goes through the same markdown round-trip as an assistant bubble, so
  // without an extension on the other end the item would stay EMPTY. Answer with what
  // SafeMarkdown would answer for a block of plain output — the harness supplies the
  // INPUT here, exactly like the assistant fixtures already supply their html.
  function escapeHtml(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  try {
    var toolItems = NS.toolCallView.pendingMarkdownItems(SESSION) || [];
    var dropped = 0;
    for (var p = 0; p < toolItems.length; p++) {
      // Mirror the host: EVERY item is validated by verifySession, and one without a
      // session id is dropped silently. The harness used to skip this check and answer
      // everything itself — which is exactly how the "tool bodies stay empty" bug
      // stayed invisible here while the real panel showed empty boxes.
      if (!toolItems[p].sessionId) { dropped++; continue; }
      var toolText = String(toolItems[p].text || '');
      var reply = window.__vacToolMarkdownHtml && window.__vacToolMarkdownHtml[toolText];
      NS.toolCallView.applyMarkdown(
        toolItems[p].key, reply || '<pre><code>' + escapeHtml(toolText) + '</code></pre>');
    }
    if (dropped > 0) { console.warn(dropped + ' tool markdown item(s) DROPPED: the request carried no sessionId'); }
  } catch (err) { console.warn('markdown reply failed', err); }
  // #readblock / #readblockprobe：展开工具卡，让 Read 正文可见。预览原先从不展开
  // 工具卡，所以"Read 卡片逐行黑块"这类**只在正文里**出现的问题截图看不到。
  if (hash.indexOf('readblock') >= 0) {
    var emptyState = document.querySelector('.empty-state');
    if (emptyState) { emptyState.style.display = 'none'; }
    var toolBodies = messages.querySelectorAll('.tool-body');
    for (var tb = 0; tb < toolBodies.length; tb++) { toolBodies[tb].hidden = false; }
  }
  // #readblockprobe：读**真实 DOM + 计算样式**，不靠看图。
  // 判据：<pre> 保留代码块底色；<code> 的背景必须透明（VS Code webview 默认样式会
  // 给每个 <code> 上 --vscode-textPreformat-background，多行时逐 line box 上色）。
  if (hash.indexOf('readblockprobe') >= 0) {
    var readCode = document.querySelector('.tool-body pre > code');
    var readPre = readCode ? readCode.parentNode : null;
    var preStyle = readPre ? getComputedStyle(readPre) : null;
    var codeStyle = readCode ? getComputedStyle(readCode) : null;
    var rects = [];
    if (readCode) {
      var readRange = document.createRange();
      readRange.selectNodeContents(readCode);
      var rangeRects = readRange.getClientRects();
      for (var rr = 0; rr < rangeRects.length && rr < 40; rr++) {
        rects.push(Math.round(rangeRects[rr].width));
      }
    }
    var transparent = !codeStyle || codeStyle.backgroundColor === 'rgba(0, 0, 0, 0)'
      || codeStyle.backgroundColor === 'transparent';
    var readHost = readPre && readPre.closest('.tool-text.md');
    var hostWhiteSpace = readHost ? getComputedStyle(readHost).whiteSpace : null;
    var selectionText = null;
    if (readCode) {
      var selectRange = document.createRange();
      selectRange.selectNodeContents(readCode);
      var selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(selectRange);
      selectionText = selection.toString().slice(0, 40);
      selection.removeAllRanges();
    }
    var probeEl = document.createElement('pre');
    probeEl.id = 'probe';
    probeEl.style.cssText = 'display:none';
    probeEl.textContent = JSON.stringify({
      kind: 'read-block',
      preFound: !!readPre,
      codeFound: !!readCode,
      preBg: preStyle && preStyle.backgroundColor,
      codeBg: codeStyle && codeStyle.backgroundColor,
      codeColor: codeStyle && codeStyle.color,
      codePadding: codeStyle && codeStyle.padding,
      codeDisplay: codeStyle && codeStyle.display,
      tabSize: codeStyle && codeStyle.tabSize,
      lineBoxes: rects.length,
      firstLineWidths: rects.slice(0, 6),
      copyButton: !!document.querySelector('.code-copy[data-code-copy="1"]'),
      textPrefix: readCode ? readCode.textContent.slice(0, 24) : null,
      preScrolls: !!readPre && readPre.scrollWidth > readPre.clientWidth,
      preClientWidth: readPre ? readPre.clientWidth : null,
      preScrollWidth: readPre ? readPre.scrollWidth : null,
      preWhiteSpace: preStyle && preStyle.whiteSpace,
      preOverflowX: preStyle && preStyle.overflowX,
      codeMaxRight: rects.length ? Math.max.apply(null, rects) : null,
      codeBoxWidth: readCode ? Math.round(readCode.getBoundingClientRect().width) : null,
      codeScrollWidth: readCode ? readCode.scrollWidth : null,
      hostWhiteSpace: hostWhiteSpace,
      selectionText: selectionText,
      passed: !!readPre && !!readCode && transparent && hostWhiteSpace === 'normal'
        && typeof selectionText === 'string' && selectionText.length > 0
        && preStyle.backgroundColor !== 'rgba(0, 0, 0, 0)',
    });
    document.body.appendChild(probeEl);
  }
  if (location.hash.indexOf('collapsed') >= 0) {
    var folds = messages.querySelectorAll('details');
    for (var f = 0; f < folds.length; f++) { folds[f].open = false; }
  }
  // #tabs：标签栏上的状态点。颜色说"处在什么状态"，外圈说"正在做事"，
  // 五个标签把全部组合各摆一个（空闲 / 轮次在跑 / 等权限 / 载入历史 / 后台有新输出）。
  // 目录标识：dot 里写目录缩写，背景色保留状态色。
  if (location.hash.indexOf('tabs') >= 0) {
    NS.tabs.init();
    var row = function (id, title, over) {
      var base = { sessionId: id, agentName: 'Claude Code', title: title, cwd: '/tmp',
        createdAt: '', loading: false, running: false, unread: false, waiting: false };
      for (var k in over) { if (Object.prototype.hasOwnProperty.call(over, k)) { base[k] = over[k]; } }
      return base;
    };
    NS.tabs.setSessions([
      row('s1', '空闲', {}),
      row('s2', '轮次在跑', { running: true }),
      row('s3', '等你回答', { running: true, waiting: true }),
      row('s4', '载入历史', { loading: true }),
      row('s5', '后台有新输出', { unread: true }),
      row('s6', '多词目录', { cwd: 'd:/work/demo/alpha-beta-gamma' }),
      row('s7', '驼峰目录', { cwd: 'd:/work/demo/AbcDeFg' }),
      row('s8', '短横线目录', { cwd: 'd:/work/demo/abc-de-fg' }),
      row('s9', '四词目录', { cwd: 'd:/work/demo/alpha-beta-gamma-delta' }),
      // [CUSTOM-20261013-228] 补齐 1/2 个字母两档：原来只有 ABG(3)/ADF(3)/ABGD(4)，
      // 而 228 的字号是**按字母数分档**的，缺了这两档就等于有一半没验过。
      row('s10', '单词目录', { cwd: 'd:/work/demo/pavilion' }),
      row('s11', '双词目录', { cwd: 'd:/work/demo/alpha-beta' }),
    ]);
    // [CUSTOM- 选一个"运行中"的 tab 作为当前项：截图要能看出选中态（底色 / 顶部强调线 /
    // 加粗）与未选中的差别 —— 这正是用户报"区分度不明显"的那一档。
    NS.tabs.setFocus(row('s2', '轮次在跑', { running: true }));
    // [CUSTOM-20261009-226/227，20261013-228/229] 探针：完成态（s1，无状态类）下背景与文字必须是**对比色**，
    // 不能同色撞车 —— 226 修的就是这个（背景被 currentColor 吃成灰、文字近黑 ⇒ 看不见）。
    // 227 追加：缩写要取**最底层目录名**（不是整条路径）。
    // 228 追加：字号按字母数分档（styles.ts 的 .tab-dot[data-len]）、圆角、dot 的 tooltip。
    // 229 追加：3 个字母改「上 2 下 1」、4 个折 2x2 且两列贴紧 —— letterRows 是"折成了几行"
    // 的唯一判据（3 和 4 都必须是 2），letters 的 l/w 用来算中缝（相邻两列的间隙约等于 column-gap 1px）。
    // 另：dot 的 tooltip 从"只有 cwd"变成两行带标签（Dir: / State:），title 读数里会有换行。
    // ⚠️ 本函数体是模板串：注释里**不能出现反引号**（写进去就是把模板提前终止）。
    if (location.hash.indexOf('probe') >= 0) {
      var dotEls = document.querySelectorAll('.tab-dot');
      var dots = [];
      for (var d = 0; d < dotEls.length; d++) {
        var cs = getComputedStyle(dotEls[d]);
        var letterEls = dotEls[d].querySelectorAll('.dir-letter');
        var letterTops = [];
        var letters = [];
        for (var le = 0; le < letterEls.length; le++) {
          var lr = letterEls[le].getBoundingClientRect();
          letterTops.push(Math.round(lr.top));
          letters.push({
            t: letterEls[le].textContent,
            w: Number(lr.width.toFixed(1)),
            l: Number(lr.left.toFixed(1)),
          });
        }
        dots.push({
          text: dotEls[d].textContent,
          bg: cs.backgroundColor,
          fg: cs.color,
          w: Math.round(dotEls[d].getBoundingClientRect().width),
          h: Math.round(dotEls[d].getBoundingClientRect().height),
          len: dotEls[d].getAttribute('data-len'),
          fontSize: cs.fontSize,
          radius: cs.borderRadius,
          title: dotEls[d].title,
          letters: letters,
          letterRows: letterTops.length > 0 ? (new Set(letterTops)).size : 0,
          // [CUSTOM- 涟漪有没有真的画得出来：工具态必须 overflow: visible 且动画
          // 是 tab-ring；228 的 overflow:hidden 曾把外圈裁进方块里（看起来像被屏蔽）。
          overflow: cs.overflow,
          ring: getComputedStyle(dotEls[d], '::after').animationName,
        });
      }
      // 228：把**字号基准**也记进读数。预览主题一旦漏掉 --vscode-font-size，
      // app CSS 的 body 那条 font-size: var(...) 就在"计算值阶段"失效，Blink 在 body
      // 之下解析 em 的基准会跑偏（实测 0.42em 算成 12px、而父级 getComputedStyle 报 16px），
      // 于是预览里所有 em 字号都被放大 —— 228 之前 tab-dot 的字母因此在截图里看着挺大，
      // 用户报的"字母太小"根本复现不出来。baseFont 就是这道闸门：它必须是 13px。
      var tabPre = document.getElementById('probe') || (function () {
        var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
      })();
      tabPre.textContent = JSON.stringify({
        kind: 'tabdots',
        baseFont: getComputedStyle(document.body).fontSize,
        dots: dots,
      });
    }
  }
  // #tabbusyprobe：运行中 tab 的涟漪会不会把**标签条带**撑出一根纵向滚动条。
  //
  // 症状（用户 2026-10-26 报）：tab 栏最右、最后一个 tab 与 + 之间那根"带上下箭头的细条"
  // 每 1.4s 闪一次，**每次闪整条 tab 带都跟着抖一下**。那不是我们画的控件 —— 是
  // 是 .tabs 的纵向滚动条：只写 overflow-x 时另一轴按规范算成 auto，而涟漪
  // （.tab-dot.busy::after，scale 到 1.9）属于 transformed overflow，被算进 scrollable
  // overflow ⇒ 涟漪一长过 tab 高度就冒出滚动条、占掉 10px 宽度，动画回落时又消失。
  //
  // 读数：tabsVScroll = 带子的 offsetWidth − clientWidth（纵向滚动条宽度，必须为 0）。
  // 涟漪**冻结在峰值**（scale 1.9）来量 —— 动画中的瞬时帧不可靠，而峰值才是它越界的那一刻。
  // ⚠️ 本档**不能**加 --hide-scrollbars：那条参数把滚动条从布局里也拿掉了，改不改都是 0，
  // 探针会静默失去判别力（实测：漏掉它时两种状态都读出 0）。
  if (location.hash.indexOf('tabbusyprobe') >= 0) {
    try {
      NS.tabs.init();
      var prow = function (id, title, over) {
        var base = { sessionId: id, agentName: 'Claude Code', title: title, cwd: 'd:/work/vac-demo',
          createdAt: '', loading: false, running: false, unread: false, waiting: false };
        for (var k in over) { if (Object.prototype.hasOwnProperty.call(over, k)) { base[k] = over[k]; } }
        return base;
      };
      // 三个短 tab：横向不溢出，于是**唯一可能出现的滚动条就是纵向那根**。
      NS.tabs.setSessions([
        prow('b1', 'running one', { running: true }),
        prow('b2', 'idle two', {}),
        prow('b3', 'idle three', {})
      ]);
      NS.tabs.setFocus(prow('b1', 'running one', { running: true }));
      var ringStyle = document.createElement('style');
      ringStyle.textContent = '.tab-dot.busy::after { animation: none !important;'
        + ' transform: scale(1.9) !important; opacity: .5 !important; }';
      document.head.appendChild(ringStyle);
      var tabsBox = document.getElementById('tabs');
      void tabsBox.offsetHeight;   // 强制一次布局，让冻结的涟漪先落地
      var firstTab = tabsBox.querySelector('.tab');
      var probeOut = document.createElement('pre');
      probeOut.id = 'probe';
      probeOut.textContent = JSON.stringify({
        kind: 'tabs-busy',
        busyDots: document.querySelectorAll('.tab-dot.busy').length,
        tabsVScroll: tabsBox.offsetWidth - tabsBox.clientWidth,
        tabsClient: tabsBox.clientWidth + 'x' + tabsBox.clientHeight,
        tabsScroll: tabsBox.scrollWidth + 'x' + tabsBox.scrollHeight,
        firstTabLeft: firstTab ? Math.round(firstTab.getBoundingClientRect().left) : null
      });
      document.body.appendChild(probeOut);
    } catch (e) {
      var errOut = document.createElement('pre');
      errOut.id = 'probe';
      errOut.textContent = JSON.stringify({ kind: 'tabs-busy-error', message: String((e && e.message) || e) });
      document.body.appendChild(errOut);
    }
  }
  // #times：打开每条记录的时刻（真面板里由 header 的 Times 开关切，
  // 这里只是给 #messages 加那个类）。
  if (location.hash.indexOf('times') >= 0) {
    messages.classList.add('show-times');
  }
  // markdown 回填"整批一次跑完" vs "分帧"的**对照读数**。
  //
  // 现场（2026-10-08 真机）：在草稿页打开一条 581 条记录的历史会话，客户端连着 50 秒写不出一行
  // 日志（输入被浏览器压后/丢掉），用户那时正在点标签栏 —— "loading 里切不了 tab"。同一批 139 条
  // 回填是一条长任务：每条都要解析 HTML、消毒、插 DOM，还要读一次几何（patch 收尾的 follow()）。
  // 这里把两种形状放在**同一份 DOM、同一批条目**上各量一次，数字写进 #probe：
  //   lump  = 旧形状（driver 里直接 for 一遍应用全部，就是切分前 boot 那段循环）
  //   slice = 新形状（NS.transcriptView.queueMarkdown，按时间片落地）
  // 读数：总时长 / 最长单任务 / 长任务条数。判据不是"总时长变小"（总量本来就一样），
  // 而是 **slice 的最长单任务必须远小于 lump 的**（输入能不能被处理，只看最长那一个）。
  if (hash.indexOf('mdsliceprobe') >= 0) {
    // 这一档量的就是**真面板**里的代价：先把 boot 补起来（模块加载时 document 还是 'loading'，
    // 它把 init 挂给了 DOMContentLoaded，而这个事件在预览里早就过去了）—— 否则 scroll/rail/
    // sticky 全是未初始化的空壳，patch 收尾的那次几何读就成了免费操作（第一版就是这么量出
    // "8ms"的：不是不贵，是根本没在量真东西）。
    document.dispatchEvent(new Event('DOMContentLoaded'));
    var perfTasks = [];
    try {
      if (typeof PerformanceObserver === 'function') {
        new PerformanceObserver(function (list) {
          var es = list.getEntries();
          for (var pi = 0; pi < es.length; pi++) { perfTasks.push(Math.round(es[pi].duration)); }
        }).observe({ entryTypes: ['longtask'] });
      }
    } catch (e) { /* 不支持就只读总时长 */ }

    var RECORDS = 600;
    var OPS = 300;
    function bigHtml(i) {
      return '<p>回填 ' + i + '</p><ul>'
        + '<li>' + '一段不短的正文，用来看消毒与插入的真实代价。'.repeat(6) + '</li>'
        + '<li>' + '第二行同样长，再来一段凑到几 KB。'.repeat(6) + '</li>'
        + '</ul><pre><code>' + ('const x = 1;' + String.fromCharCode(10)).repeat(40) + '</code></pre>';
    }
    var started = Date.now();
    function makeEntries() {
      var out = [];
      for (var i = 0; i < RECORDS; i++) {
        // 一半助手、一半工具卡（回放里的体量主要来自这两类；工具卡没有 view model 时
        // place() 会建一张最简卡，仍是真 DOM、真占位）。
        if (i % 2 === 0) {
          out.push({ id: 'p-a' + i, kind: 'assistant', at: started + i * 10, streaming: false,
            text: '条目 ' + i + '：' + '很长的一段正文，用来把 DOM 撑大。'.repeat(12) });
        } else {
          out.push({ id: 'p-t' + i, kind: 'tool', at: started + i * 10, toolCallId: 'call-' + i });
        }
      }
      return out;
    }
    function batchItems() {
      var out = [];
      // 助手记录的 id 是偶数位（见 makeEntries）。
      for (var i = 0; i < OPS; i++) { out.push({ entryId: 'p-a' + (i * 2), html: bigHtml(i) }); }
      return out;
    }
    function runLump(items) {
      var t0 = performance.now();
      for (var i = 0; i < items.length; i++) { NS.transcriptView.patch(items[i].entryId, { html: items[i].html }); }
      return performance.now() - t0;
    }
    function runSliced(items, done) {
      var t0 = performance.now();
      NS.transcriptView.queueMarkdown(items);
      // 排空的判据：这一批落的正文都进了 DOM（队列是排帧跑的，不能只看一帧）。
      // 用 querySelectorAll 数类名，别用 innerHTML —— 后者每帧序列化整棵树，量出来的就是它自己。
      var frames = 0;
      var wait = function () {
        frames++;
        var body = NS.dom.qs('messages');
        var landed = body && body.querySelectorAll('.bubble-body.md').length >= items.length;
        if (landed || frames >= 600) { done(performance.now() - t0, frames); return; }
        requestAnimationFrame(wait);
      };
      requestAnimationFrame(wait);
    }
    (function () {
      var report = { kind: 'mdslice' };
      NS.transcriptView.reset();
      NS.transcriptView.hydrate({ sessionId: 'perf', entries: makeEntries() });
      var tLump = runLump(batchItems());
      report.lumpMs = Math.round(tLump);
      report.lumpLongest = perfTasks.length > 0 ? Math.max.apply(null, perfTasks) : 0;
      report.lumpTasks = perfTasks.length;
      perfTasks.length = 0;
      NS.transcriptView.reset();
      NS.transcriptView.hydrate({ sessionId: 'perf', entries: makeEntries() });
      runSliced(batchItems(), function (ms) {
        report.slicedMs = Math.round(ms);
        report.slicedLongest = perfTasks.length > 0 ? Math.max.apply(null, perfTasks) : 0;
        report.slicedTasks = perfTasks.length;
        var pre = document.getElementById('probe') || (function () {
          var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
        })();
        pre.textContent += String.fromCharCode(10) + JSON.stringify(report);
      });
    })();
  }
  // #restorecard：会话恢复的提问态（真 boot + 真卡片）。
  // 走真路径：补一次 DOMContentLoaded 让 boot 真的 init，再喂一条带 recoverable 的 boot 消息。
  // 带 probe 时**额外点一次【Restore】**，然后读"客户端发出去的是什么"与 tab 栏里那几个待恢复的 tab
  // —— 这一段（boot 里的 restoreChoice）桩 DOM 够不着，只有真环境能验。
  if (hash.indexOf('restorecard') >= 0) {
    document.dispatchEvent(new Event('DOMContentLoaded'));
    var restorePosts = [];
    NS.bridge.post = function (m) { restorePosts.push(m); };
    window.postMessage({
      type: 'boot', focused: null, sessions: [], snapshot: null, meta: null,
      agentConnected: true, autoConnect: false, defaultCwd: '/work/example-project',
      recoverable: [
        { agentName: 'Claude Code', sessionId: 'aaaaaaaa-1111', cwd: '/tmp', title: 'Piano gameplay' },
        { agentName: 'Claude Code', sessionId: 'bbbbbbbb-2222', cwd: '/tmp', title: 'Commit both repos' },
        { agentName: 'Claude Code', sessionId: 'cccccccc-3333', cwd: '/tmp', title: 'Restore tabs' }
      ],
      restorePref: 'ask'
    }, '*');
    if (hash.indexOf('probe') >= 0) {
      window.setTimeout(function () {
        var accept = document.getElementById('restoreAccept');
        if (accept) { accept.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); }
        var restoreTabs = document.querySelectorAll('.tab[data-restore-id]');
        var pre = document.getElementById('probe') || (function () {
          var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
        })();
        pre.textContent += String.fromCharCode(10) + JSON.stringify({
          kind: 'restoreclick',
          phase: document.body.getAttribute('data-phase'),
          title: (document.getElementById('stateTitle') || {}).textContent,
          accept: (document.getElementById('restoreAccept') || {}).textContent,
          acceptHidden: (document.getElementById('restoreActions') || {}).hidden === true,
          hasChoice: !!(NS.boot && NS.boot.restoreChoice),
          bootKeys: Object.keys(NS.boot || {}),
          sameNs: window.__vac === NS,
          posted: restorePosts.map(function (m) { return m.type; }),
          restoreTabs: restoreTabs.length,
          labels: Array.prototype.map.call(restoreTabs, function (t) { return String(t.textContent).trim(); }),
        });
      }, 200);
    }
  }

  // #filechip：用户气泡里的**文件** chip（走真渲染路径 hydrate）。
  // 判据两条：①它与 caret / 图片 chip **同在第一行**（以前文件 chip 掉到第二行）；
  // ②tag 高一点、带 </> 图标。图片那一条是对照（它一直就在第一行）。
  if (hash.indexOf('filechip') >= 0) {
    NS.transcriptView.reset();
    NS.transcriptView.hydrate({ sessionId: 'filechip', entries: [
      { id: 'f1', kind: 'user', at: 1000, text: '两边都提交git', attachments: [{
        type: 'resource_link', uri: 'd:/work/src/DemoFile.cs',
        name: 'DemoFile.cs', title: 'DemoFile.cs',
        path: 'd:/work/src/DemoFile.cs',
      }] },
      { id: 'f2', kind: 'user', at: 2000, text: '带图片的', attachments: [{
        type: 'image', mimeType: 'image/png', name: 'shot.png',
        dataUri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AGtQ9RvAAAAAElFTkSuQmCC',
      }] },
    ] });
  }
  // [CUSTOM-20261009-217/219] #subagent：两件事一起看 ——
  //   · 委派给**子 agent** 的卡：卡头的 subagent chip + 正文那段 'Sub-agent report' 标签（219），
  //     读数取 chip 文本 / tooltip / 计算背景色 与那段标签；
  //   · 一条**长** Thought：217 把正文滚动上限从 300px 提到 600px，读数直接取 max-height
  //     （"看起来变高了"不是判据，数字才是）。
  if (hash.indexOf('subagent') >= 0) {
    NS.transcriptView.init(messages);
    NS.transcriptView.reset();
    NS.transcriptView.hydrate({ sessionId: 'subagent', entries: [
      { id: 'sq-t', kind: 'thought', at: 1000, streaming: false, elapsedMs: 52400,
        text: '长推理',
        html: '<p>第一段推理。</p><p>第二段推理。</p><p>第三段推理。</p><p>第四段推理。</p>'
          + '<p>第五段推理。</p><p>第六段推理。</p><p>第七段推理。</p><p>第八段推理。</p>'
          + '<p>第九段推理。</p><p>第十段推理。</p><p>第十一段推理。</p><p>第十二段推理。</p>' },
      { id: 'sq-tool', kind: 'tool', at: 2000,
        toolView: {
          toolCallId: 'call_agent_1', title: 'Task', kind: 'think', status: 'completed',
          toolName: 'Agent', description: '复核共享世界文档',
          command: null, locations: [], elapsedMs: 924103,
          subagent: {
            type: 'story_editor', agentId: 'a3bd09f1ce4d3cc7d',
            model: 'claude-opus-5.5', tokens: 152136, durationMs: 924103,
          },
          items: [{ type: 'content', block: {
            type: 'text', text: '啊唯，C-1 到 C-10 已逐条复核完毕，结论是 verdict=revise。' } }],
        } },
    ] });
    if (hash.indexOf('probe') >= 0) {
      var sqPre = document.getElementById('probe') || (function () {
        var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
      })();
      var sqChip = document.querySelector('.tool-subagent');
      var sqLabel = document.querySelector('.tool-seg-label');
      var sqBody = document.querySelector('.thought-body');
      sqPre.textContent = JSON.stringify({
        kind: 'subagent',
        chip: sqChip ? sqChip.textContent : null,
        chipTitle: sqChip ? sqChip.title : null,
        chipBg: sqChip ? getComputedStyle(sqChip).backgroundColor : null,
        sectionLabel: sqLabel ? sqLabel.textContent : null,
        thoughtMaxHeight: sqBody ? getComputedStyle(sqBody).maxHeight : null,
      });
    }
  }
  // #refchip：输入框引用栏里的「编辑器当前文件」格（'+' 还没引用）。
  // 走真路径：composer.init + setFocus（有会话）+ setActiveFile（宿主推来的那个文件）。
  if (hash.indexOf('refchip') >= 0) {
    // 相位必须是"已连接"：未连接时整块底栏 display:none（143），引用栏根本看不见。
    NS.stateCard.init();
    NS.stateCard.setConnected(true);
    NS.transcriptView.init(messages);
    NS.transcriptView.reset();
    NS.composer.init();
    NS.composer.setFocus({ sessionId: 'ref-session', agentName: 'Claude Code', title: null,
      cwd: '/tmp', createdAt: '', running: false, loading: false, unread: false }, null);
    NS.composer.setActiveFile({
      path: 'd:/work/src/DemoFile.cs', name: 'DemoFile.cs',
      lineStart: 12, lineEnd: 40,
    });
  }

  // #nosessionheader：**已连接但还没有会话**时的那条 header ——
  // 用户报的现场就是它（连接适配器要下载几十秒，这期间地址栏空着、Times 被挤到左边）。
  // 状态照真面板来：stateCard 置成已连接（它写 body[data-phase]，Times 的显隐由那个属性决定），
  // 再喂一份宿主会发的默认目录。
  if (location.hash.indexOf('nosessionheader') >= 0) {
    NS.tabs.init();
    NS.stateCard.init();
    NS.stateCard.setConnected(true);
    NS.tabs.setDefaultCwd('/work/example-project');
    NS.tabs.setFocus(null);
  }
  // #cwdmenuprobe：地址栏色块与目录抽屉的**左右边缘 / 宽度**必须一致（2026-11-23）。
  // 走真路径：两个模块都 init，喂一份聚焦会话，再点 cwdBtn 打开抽屉。
  if (location.hash.indexOf('cwdmenuprobe') >= 0) {
    NS.tabs.init();
    NS.directoryMenu.init();
    NS.tabs.setFocus({ sessionId: 'cwd-session', agentName: 'Claude Code', title: null,
      cwd: 'D:/work/example-project', createdAt: '', running: false, loading: false, unread: false });
    document.getElementById('cwdBtn').click();
  }
  // #gauge：底部那颗上下文圆环。#gaugehot 造高用量（红），
  // #gaugebusy 造"有轮次在跑"（外圈转起来）。composer.init 需要的那几个元素 body 里都有。
  if (location.hash.indexOf('gauge') >= 0) {
    var used = location.hash.indexOf('gaugehot') >= 0 ? 960000 : (location.hash.indexOf('gaugewarn') >= 0 ? 780000 : 450000);
    NS.composer.init();
    NS.composer.setMeta({ availableCommands: [], configOptions: [], usage: { used: used, size: 1000000 } });
    if (location.hash.indexOf('gaugebusy') >= 0) { NS.composer.setRunning(true); }
    // #gaugebig：把圆环放大若干倍，好看清环宽、圆心字号、外圈弧长这类细节（24px 的
    // 原尺寸在整页截图里只有几个像素大）。
    // 判据用 'big' 而不是 'gaugebig'：#gaugebusybig 里并没有 'gaugebig' 这个子串
    // （中间隔着 busy），按后者匹配会静默地什么都不做。
    if (location.hash.indexOf('big') >= 0) {
      var meter = document.getElementById('contextMeter');
      if (meter) {
        meter.style.transform = 'scale(5)';
        meter.style.transformOrigin = 'bottom right';
        meter.style.marginRight = '80px';
        meter.style.marginBottom = '40px';
      }
      // 标签栏：7px 的圆点与它的外圈在整页截图里只有几个像素，整体放大才看得清。
      var strip = document.getElementById('tabStrip');
      if (strip) {
        strip.style.transform = 'scale(2.5)';
        strip.style.transformOrigin = 'top left';
        strip.style.padding = '10px';
      }
    }
  }
  // 底部栏（输入卡 + 预留功能区）的验收档（#composer*）。
  // 为什么要专门给档：输入卡的限宽与右侧预留区只在面板够宽时才显形，而本脚本默认 500 ——
  // 不给宽档的话"改前 / 改后"两张截图会一模一样（见 shoot 的尺寸注释）。记录区在这一档里
  // 同样要有内容：rail 的点与大纲栏的锚点都从它来（上面已 hydrate）。
  if (location.hash.indexOf('composer') >= 0) {
    // rail 平时由 boot 初始化，这里补上 —— 引导条是"版心居中后脱不脱节"的第一现场，
    // 而它的横向位置**全靠 CSS**（.rail{left:0}），所以要把它挂到真节点上才看得见。
    NS.rail.init(document.getElementById('messages'),
      document.getElementById('rail'),
      document.getElementById('railTrack'));
    // hydrate 不会通知 rail（真面板里是 boot 在 append / renderMarkdown 后调 invalidate），
    // 少了这一句 railEl.hidden 会一直是 true —— 而引导条恰恰是"版心居中后脱不脱节"的第一
    // 现场，它不显示这一档就白截了。
    NS.rail.invalidate();
    // 滚动模块平时由 boot 初始化。不接上它，"贴底让位"那条规则在预览里
    // 永远不会生效（onScroll 没绑上），下面 composerbottom / composermid 两个档就白测了。
    NS.scroll.init(document.getElementById('messages'),
      document.getElementById('jumpToLatest'));
    NS.composer.init();
    // 三个 picker（Manual / Opus / Default）是这块界面既有的视觉重量：不给的话卡片底部
    // 空荡荡，截出来的观感不作数。形状照 protocol.ts 的 SessionConfigOption。
    var composerMeta = {
      availableCommands: [
        { name: 'clear', description: '清空当前会话' },
        { name: 'compact', description: '压缩上下文' },
        { name: 'init', description: '生成 AGENTS.md' },
      ],
      configOptions: [
        { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'manual',
          options: [{ value: 'manual', name: 'Manual' }, { value: 'auto', name: 'Auto' }] },
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'opus',
          options: [{ value: 'opus', name: 'Opus (1M context)' }, { value: 'sonnet', name: 'Sonnet' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'default',
          options: [{ value: 'default', name: 'Default' }, { value: 'high', name: 'High' }] },
      ],
      usage: { used: 450000, size: 1000000 },
    };
    if (location.hash.indexOf('composerbar') >= 0) {
      composerMeta.configOptions = [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'deepseek',
          options: [{ value: 'deepseek', name: '[sonnet] deepseek-v4.1-flash' }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'off',
          options: [{ value: 'off', name: 'Off' }] },
        { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'bypass',
          options: [{ value: 'bypass', name: 'Bypass permissions' }] },
      ];
      composerMeta.subagentModelsSupported = true;
      composerMeta.subagentModel = null;
    }
    NS.composer.setFocus(
      { sessionId: SESSION, agentName: 'Claude Code', running: false, loading: false }, composerMeta);
    if (location.hash.indexOf('composerbar') >= 0) {
      NS.agentMap.init();
      NS.agentMap.setFocus(SESSION);
      NS.agentMap.setSnapshot({ type: 'agentMap', sessionId: SESSION, running: 0, agents: [
        { agentId: 'child-1', parentId: SESSION, title: 'Explorer', state: 'idle' }
      ] });
    }
    // 一律走"设 value + 派发 input"而不是内部函数：这是用户真会触发的那条路径（监听器里
    // 才会 autoGrow / 弹斜杠菜单），与 preview 一贯的"别绕开真入口"一致。
    var inputEl = document.getElementById('promptInput');
    if (inputEl) {
      inputEl.value = '这一行用来撑出输入框的真实高度，看版心与卡片的观感。';
      inputEl.dispatchEvent(new Event('input'));
    }
    if (location.hash.indexOf('outline') >= 0) {
      // 钉住式侧栏这一档专门验 .composer 的 padding-right 有没有把侧栏宽度扣掉：
      // 不扣的话输入区的中心会比消息列的中心偏 S/2（S=240 时就是 120px）。
      NS.outline.init(document.getElementById('messages'),
        document.getElementById('outline'),
        document.getElementById('outlineBtn'));
      // hydrate 不会通知大纲（真面板里是 boot 在 append/hydrate 后调 invalidate），
      // 少了这一句 anchorsPresent 仍是 false，钉住的栏根本不会显示。
      NS.outline.invalidate();
      NS.outline.applyPrefs({ outlineMode: 'sidebar', outlineWidth: 240 });
    }
    if (location.hash.indexOf('focus') >= 0 && inputEl) { inputEl.focus(); }
    if (location.hash.indexOf('slash') >= 0 && inputEl) {
      inputEl.value = '/';
      inputEl.dispatchEvent(new Event('input'));
    }
    if (location.hash.indexOf('tall') >= 0 && inputEl) {
      var tallLines = [];
      for (var tl = 1; tl <= 24; tl++) { tallLines.push('第 ' + tl + ' 行 —— 用来把 autoGrow 顶到上限。'); }
      inputEl.value = tallLines.join('\\n');
      inputEl.dispatchEvent(new Event('input'));
    }
    // 草稿页：输入卡必须**完整**。走真路径 —— 先 setDraft（它会向宿主
    // 请求），再把宿主的应答喂给 setDraftOptions。改之前这一档只有光秃秃一个输入框，正是用户
    // 报的"输入框没显示完整（模式转换、模型选择等）"。
    if (location.hash.indexOf('draft') >= 0) {
      NS.composer.setDraft({ draftId: 'draft-1', cwd: null });
      // setDraft 清空了 configOptions（草稿本来没有会话），所以上面那个 value 也不该留着：
      // 真机上草稿是空的。这两句的顺序就是"用户点 + 之后，应答到达"那个瞬间。
      if (inputEl) { inputEl.value = ''; inputEl.dispatchEvent(new Event('input')); }
      NS.composer.setDraftOptions({
        draftId: 'draft-1',
        agentName: 'Claude Code',
        configOptions: composerMeta.configOptions,
        availableCommands: composerMeta.availableCommands
      });
    }
  }
  // '+' 菜单的**事件**探针（真 Chromium）：点 '+' 开一级菜单，再点
  // Workspace directories 切二级。关键读数 level2StillOpen —— DOM 重建后菜单若被「点外面」检查
  // 关掉（pitfalls #28 的重演，即用户报的"点了没反应"），它就是 false。
  if (location.hash.indexOf('addmenuprobe') >= 0) {
    NS.composer.init();
    NS.composer.setDraft({ draftId: 'draft-1', cwd: null, additionalDirectories: [] });
    NS.composer.setDirectoryChoices({ workspaceFolders: ['/ws/a', '/ws/b'], recent: [], defaultCwd: '/ws/a' });
    var addMenuPre = document.getElementById('probe') || (function () {
      var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
    })();
    var addOut = { kind: 'addmenu' };
    var addBtnEl = document.getElementById('addBtn');
    var addMenuEl = document.getElementById('addMenu');
    if (addBtnEl && addMenuEl) {
      addBtnEl.click();
      addOut.level1Open = addMenuEl.className.indexOf('open') !== -1;
      addOut.level1Items = addMenuEl.children.length;
      var dirsEl = addMenuEl.querySelector('[data-add-action="directories"]');
      addOut.dirsDisabled = dirsEl ? !!dirsEl.disabled : null;
      if (dirsEl) { dirsEl.click(); }
      addOut.level2StillOpen = addMenuEl.className.indexOf('open') !== -1;
      addOut.level2HasBack = !!addMenuEl.querySelector('[data-add-dir="__back__"]');
      addOut.level2HasBrowse = !!addMenuEl.querySelector('[data-add-dir="__browse__"]');
      addOut.level2DirCount = addMenuEl.querySelectorAll('[data-add-dir]').length;
    }
    addMenuPre.textContent = JSON.stringify(addOut);
  }
  // 表单抽屉（ACP elicitation / AskUserQuestion）：记录里只留一行
  // "待回答"条，表单本体在悬浮抽屉里 —— 多题按 tab 分页、单选用下拉（选项 = 名称 + 介绍）、
  // 可收起成一行。载荷形状照 adapter 的产物（'askUserQuestionsToCreateRequest'）：每题一个
  // 'oneOf'/'anyOf' 字段，外加一个 '_meta' 标记的自由文本框。
  if (location.hash.indexOf('elic') >= 0) {
    var elicState = {
      promptId: 'preview:1',
      sessionId: SESSION,
      status: 'pending',
      message: '「导出项目」→ 生成「发布1-图文」文档，这个功能在哪个位置？',
      fields: [
        { name: 'question_0', kind: 'select', title: '功能位置',
          options: [
            { value: 'in-repo', title: '就在当前项目', description: '和现有脚本放在一起，共用一套配置。',
              // [CUSTOM-231 选项预览：adapter 把 preview 放在选项的 _meta 里，宿主读出来放进
              // options[].preview。这里照抄它的形状（多行 + 对齐的 ASCII 框图）——
              // white-space: pre 一旦失效，这张图立刻会散架，所以它同时是那条样式的试纸。
              preview: 'n=1   0.70em = 9.1px   圆角 5px\\n\\n   ┌──────┐\\n   │  V   │\\n   └──────┘\\n\\n每个字母一个 span，结构不变' },
            { value: 'sibling', title: '同工作区的另一个项目', description: '跨仓库引用，需要额外的依赖声明。',
              preview: 'n=4   0.50em = 6.5px   圆角 5px\\n\\n   ┌──┬──┐\\n   │VA│CD│\\n   └──┴──┘' },
            { value: 'elsewhere', title: '在别的目录的项目', description: '与当前工作区无关，导出时才拉取。' }
          ] },
        { name: 'question_0_custom', kind: 'text', title: 'Other', customFor: 'question_0' },
        { name: 'question_1', kind: 'multi', title: '命令范围',
          options: [
            { value: 'new', title: 'new —— 新建文章', description: '骨架：交互式问模块/分类/标题/标签，生成带 frontmatter 的 md。' },
            { value: 'dev', title: 'dev / build / preview', description: '起 astro dev（4311）、build（含 pagefind 索引）、preview。' },
            { value: 'deploy', title: 'deploy —— 调阿里云部署', description: '转发到 .claude/skills/deploy-aliyun，默认 --dry-run。' }
          ] },
        { name: 'question_1_custom', kind: 'text', title: 'Other', customFor: 'question_1' }
      ]
    };
    // 'real' 档：**照抄 2026-10-01 那次真机请求**（日志
    // ~/.vac/vac.log 里的 'elicitation/create'）—— 用来复现用户报的两个现象：
    //   · 选项**带描述**（真 schema 里 4 个选项都有 description）；
    //   · 那个自由文本框**没有** _meta 标记 ⇒ 宿主算不出 customFor ⇒ 它成了独立的一题
    //     "Other"，问题块里因此看不到追加输入框（用户报的"缺少自定义内容"）。
    if (location.hash.indexOf('real') >= 0) {
      elicState = {
        promptId: 'preview:real',
        sessionId: SESSION,
        status: 'pending',
        message: '你说的「这个功能」指哪一个？想知道的是它在 UI 上的入口，还是它在代码里的位置？',
        fields: [
          { name: 'question_0', kind: 'select', title: '定位哪个',
            options: [
              { value: '📖 图文故事书 PDF', title: '📖 图文故事书 PDF',
                description: '「发布1-图文」→ AI 版面设计 → HTML → PDF 的书籍版式（services/book/ 十个小模块 + 五个端点 + 预览弹层）' },
              { value: '🗂 首页任务显示区', title: '🗂 首页任务显示区',
                description: '首页任务显示区 + 项目类型筛选记忆（background_tasks 表 + GET /api/tasks 聚合）' },
              { value: 'UI 上的入口位置', title: 'UI 上的入口位置',
                description: '进入某个项目后，这个功能的入口按钮/菜单挂在界面的哪一处（我来指路或建议放哪）' },
              { value: '代码里的所在位置', title: '代码里的所在位置',
                description: '我先把代码链路图谱作用域内的小节读出来，告诉你它在哪些文件/分层里' }
            ] },
          { name: 'question_0_custom', kind: 'text', title: 'Other', customFor: 'question_0',
            description: 'Type your own answer, or add a note to the option you chose above (optional).' }
        ]
      };
    }
    if (location.hash.indexOf('long') >= 0) {
      var longElicDesc = '这是一段很长的选项说明，用来把表单内容撑得远远超过抽屉的最大高度，确认按钮仍然可见可点。';
      longElicDesc = longElicDesc + longElicDesc + longElicDesc + longElicDesc + longElicDesc;
      elicState = {
        promptId: 'preview:long',
        sessionId: SESSION,
        status: 'pending',
        message: longElicDesc,
        fields: [
          { name: 'question_long', kind: 'select', title: 'Long question ' + longElicDesc,
            options: [
              { value: 'a', title: 'Option A ' + longElicDesc, description: longElicDesc },
              { value: 'b', title: 'Option B ' + longElicDesc, description: longElicDesc }
            ] }
        ]
      };
    }
    // [CUSTOM-231 'settled' 档：**已答态**。231 之前 #elic* 十档全是 pending，
    // 回执卡（标出所选 / 折起来 / 题数）**从来没有被截过图** —— 而它正是最该看的那一面。
    // 这一档把一条 accepted 的记录喂给记录区；'free' 子档把单选答案换成一个对不上任何选项的
    // 自拟值，看它有没有单独长出一行（231 前的实现里这种回答在卡上根本不存在）。
    if (location.hash.indexOf('settled') >= 0) {
      elicState = {
        promptId: 'preview:settled',
        sessionId: SESSION,
        status: 'accepted',
        message: elicState.message,
        fields: elicState.fields,
        summary: 'question_0: 同工作区的另一个项目 · question_1: new, deploy',
        answers: location.hash.indexOf('free') >= 0
          ? { question_0: '我自己写的方案', question_1: ['new', 'deploy'] }
          : { question_0: 'sibling', question_1: ['new', 'deploy'] }
      };
    }
    // 记录层：hydrate 一条表单记录 —— pending 时内联那行"待回答"就是它画的，
    // settled 时画的则是回执卡（同一个渲染入口，两种态）。
    try {
      NS.transcriptView.hydrate({
        sessionId: SESSION,
        entries: [{ id: 'preview-elic', kind: 'elicitation', at: Date.now(), elicitation: elicState }]
      });
    } catch (err) { failed++; console.warn('elicitation hydrate failed:', err); }
    // 底栏先初始化：抽屉的 bottom 用的是 --vac-composer-h（composer.ts 的观察器写的）。
    NS.composer.init();
    NS.elicitationView.init();
    NS.elicitationView.setSession(SESSION);
    NS.elicitationView.sync();
    // 钉住大纲栏那一档：抽屉必须与输入卡**同一条中线**（用户报的"没居中"）。
    // 输入卡的中心是"面板宽 − --vac-aside-w"再居中，所以这一档没有它根本量不出来。
    // 这里**直接写那个变量**而不是去驱动真大纲：抽屉与输入卡都只认这一个变量（CSS 的单一真相），
    // 而本档的记录里没有 user/assistant 锚点，真大纲栏不会显示（旁栏宽度就还是 0）。
    if (location.hash.indexOf('sidebar') >= 0) {
      if (document.body && document.body.style) {
        document.body.style.setProperty('--vac-aside-w', '240px');
      }
    }
    // 分档：默认第一题（单选，菜单关着）；menu 打开下拉；multi 切到第二题（多选）；
    // shrunk 收起成一行。**不要**用 collapsed 命名 —— 那个子串会命中记录区的折叠档。
    //
    // ⚠️ 下拉菜单的位置在**截图**里看着不对（会盖住抽屉的标题栏），那是本脚本的已知假象：
    // 截图模式与 dump-dom 模式的视口高度不一致（实测同一次 --window-size=1440,900，
    // dump-dom 报 innerH=808 而截图画布是 900），而菜单是 position: fixed、按视口算坐标。
    // **判定菜单落在哪一侧要用探针读数字**（'#elicmenuprobe' 的 menuBelowBtn / menuTopVsDrawerTop），
    // 不要照着截图改代码 —— 我为此白改了两版规则（pitfall #31）。
    if (location.hash.indexOf('multi') >= 0) {
      NS.elicitationView.selectTab(1);
      // 勾上第一项，好让"每项自带的补充框"显形（它跟着勾选态）。
      var firstMulti = document.querySelector('.elic-field input[data-kind="multi"]');
      // ⚠️ new Event('change') 默认 **不冒泡** —— 委托在抽屉上的 change 处理器收不到，
      // 于是 placeCustomBoxes 不会重跑（截图里就是"勾了却没长出补充框"）。
      if (firstMulti) { firstMulti.checked = true; firstMulti.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    if (location.hash.indexOf('shrunk') >= 0) { NS.elicitationView.setCollapsed(true); }
    // 单选那一档：点第一行（真实路径 —— 点 label 里的 radio 会触发 change）。
    if (location.hash.indexOf('pick') >= 0) {
      var firstRadio = document.querySelector('.elic-option-row input');
      if (firstRadio) { firstRadio.click(); }
    }
  }
  // [CUSTOM-231 本轮两个新面的探针。读数写进一个 id 为 elicprobe 的 pre，用 --dump-dom 读 ——
  // 与 #tabsprobe 同一套路：这类东西**只靠看截图是判不准的**（字重、间距、有没有折起来，
  // 都要数字）。三项：选项预览（就地展开、同一时刻只一个、等宽 pre）、
  // 回执卡（标出所选 / 题数 / 折起来）、折叠后正文真的被藏住。
  if (hash.indexOf('settled') >= 0 || hash.indexOf('previewpick') >= 0) {
    var pre231 = document.createElement('pre');
    pre231.id = 'elicprobe';
    document.body.appendChild(pre231);
    var out231 = { kind: 'elic-231' };
    var previewEls = document.querySelectorAll('.elic-preview');
    out231.preview = [];
    for (var pv = 0; pv < previewEls.length; pv++) {
      var pcs = getComputedStyle(previewEls[pv]);
      var prc = previewEls[pv].getBoundingClientRect();
      out231.preview.push({
        hidden: previewEls[pv].hidden,
        display: pcs.display,
        whiteSpace: pcs.whiteSpace,
        font: pcs.fontFamily,
        w: Math.round(prc.width), h: Math.round(prc.height),
        scrollW: Math.round(previewEls[pv].scrollWidth)
      });
    }
    var pickedEls = document.querySelectorAll('.elic-option.picked');
    out231.picked = [];
    for (var pk = 0; pk < pickedEls.length; pk++) {
      var pkl = pickedEls[pk].querySelector('.elic-option-label');
      out231.picked.push(pkl ? pkl.textContent : null);
    }
    out231.optionTotal = document.querySelectorAll('.elic-option.static').length;
    var countEl2 = document.querySelector('.elic-count');
    out231.count = countEl2 ? countEl2.textContent : null;
    var foldEl = document.querySelector('.elic-fold');
    out231.foldOpen = foldEl ? foldEl.open : null;
    var noteEl = document.querySelector('.elic-note');
    out231.note = noteEl ? noteEl.textContent : null;
    // 'folded' 子档：**真点一下 summary**（原生 details 的行为），证明"能折"不是脚本摆出来的。
    // ⚠️ 判据只能是**卡片自己的高度**。折叠态下正文既不是 display: none（计算值仍是作者写的
    // flex），rect 高度也**照旧**报 252 —— 浏览器是在渲染层把它藏起来的（115 那条注释说的就是
    // 这件事）。只有 .elic 的高度（319 → 61）会跟着变，所以它是唯一不会骗人的读数。
    if (hash.indexOf('folded') >= 0 && foldEl) {
      var cardEl = document.querySelector('.elic');
      out231.cardHBefore = Math.round(cardEl.getBoundingClientRect().height);
      foldEl.querySelector('summary').click();
      out231.foldOpenAfterClick = foldEl.open;
      out231.cardHAfter = Math.round(cardEl.getBoundingClientRect().height);
    }
    pre231.textContent = JSON.stringify(out231);
  }
  // 权限抽屉：记录区只留一行（⏳ + 标题 + Review），作答按钮在输入框
  // 上方的浮层里 —— 形状与表单抽屉一致（用户要求"跟选项弹框类似"）。
  // 'both' 档：表单 + 权限**同时** pending（同一会话先来表单又来权限的真实组合），
  // 两个抽屉上下堆叠，各自的高度变量相加；这一档是量"谁压在谁上面、有没有相交"的唯一现场。
  if (location.hash.indexOf('permdrawer') >= 0) {
    var permTitle = 'cd /workspace/demo/agent-kit && ls docs/ 2>/dev/null && echo "--- docs ---"';
    if (location.hash.indexOf('long') >= 0) {
      permTitle = 'cd "/workspace/demo/app" && node -e "const fs=require(\\'fs\\'); function edit(p,pairs){let s=fs.readFileSync(p,\\'utf8\\');for(const [a,b] of pairs){if(!s.includes(a))throw new Error(p+\\' missing: \\'+a.slice(0,60));s=s.split(a).join(b);}fs.writeFileSync(p,s);}" && ls -la && git status --short && git diff --stat';
      permTitle = permTitle + ' && ' + permTitle;
      permTitle = permTitle + ' && ' + permTitle;
      permTitle = permTitle + ' && ' + permTitle;
    }
    var permEntries = [{
      id: 'preview-perm', kind: 'permission', at: Date.now(),
      permission: {
        promptId: 'preview:perm',
        sessionId: SESSION,
        toolCallId: 'call_preview',
        title: permTitle,
        kind: 'execute',
        status: 'pending',
        options: [
          { optionId: 'allow-once', name: 'Yes', kind: 'allow_once' },
          { optionId: 'allow-with-updates', name: 'Yes, and allow access to zdev_ai_goal_loop and similar commands', kind: 'allow_always' },
          { optionId: 'reject', name: 'No', kind: 'reject_once' }
        ]
      }
    }];
    if (location.hash.indexOf('both') >= 0) {
      permEntries.push({
        id: 'preview-elic-both', kind: 'elicitation', at: Date.now(),
        elicitation: {
          promptId: 'preview:elic-both', sessionId: SESSION, status: 'pending',
          message: 'Which framework?',
          fields: [{ name: 'question_0', kind: 'select', title: 'Base',
            options: [{ value: 'astro', title: 'Astro official' }] }]
        }
      });
    }
    try {
      NS.transcriptView.hydrate({ sessionId: SESSION, entries: permEntries });
    } catch (err) { failed++; console.warn('permission hydrate failed:', err); }
    // 底栏先初始化：两个抽屉的 bottom 都认 --vac-composer-h。
    NS.composer.init();
    NS.permissionDrawer.init();
    NS.permissionDrawer.setSession(SESSION);
    NS.permissionDrawer.sync();
    if (location.hash.indexOf('both') >= 0) {
      NS.elicitationView.init();
      NS.elicitationView.setSession(SESSION);
      NS.elicitationView.sync();
    }
  }
  // 置顶条：规则改成「上方有用户消息就钉住最后那条滚出上沿的」。
  // 这一档摆出用户报的场景 —— 视口中间还有一条用户消息（u2），而更早的 u1 已经滚上去。
  // 卡堆之后同时可能有**多张**卡（旧卡被顶出上沿的那几帧），所以这一档
  // 又分出了 stickystack* 三种姿态（相接 / 两卡同钉 / 整条出界），见下面那段。
  // （169 删掉了卡片左侧那个收缩按钮，原先 stickyshrunk 档的"点一下按钮"随之作废 ——
  //   现在收缩控件是卡片里的折叠三角，走的是 stickystickyclick 档的真实点击。）
  if (hash.indexOf('sticky') >= 0) {
    // 滚动模块必须先 init：悬浮条的点击跳转走 NS.scroll.jumpTo（没 init 就静默不滚，
    // 探针量到的落点会一直是原位 —— 第一版就是这么白量了一轮）。
    NS.scroll.init(messages, document.getElementById('jumpToLatest'));
    NS.stickyUser.init();
    NS.stickyUser.setSession(SESSION);
    // 固件记录本身撑不满视口（scrollHeight == clientHeight ⇒ scrollTop 永远是 0），
    // 补几条把内容顶出去，否则这一档什么都量不到。
    for (var sx = 0; sx < 6; sx++) {
      NS.transcriptView.append({ id: 'sx-u' + sx, kind: 'user', at: 9000 + sx * 2,
        text: '填充提问 ' + (sx + 1) + '：' + '这一条用来把内容撑过视口。'.repeat(2) }, undefined);
      NS.transcriptView.append({ id: 'sx-a' + sx, kind: 'assistant', at: 9001 + sx * 2,
        text: '填充回答 ' + (sx + 1) + '：' + '内容 '.repeat(30) }, undefined);
    }
    NS.rail.invalidate();
    NS.outline.invalidate();
    // 先读一次 scrollHeight 强制布局：驱动脚本跑在解析期，此时还没有布局，
    // 直接写 scrollTop 会被钳成 0（截图里就表现为"根本没滚"）。
    void messages.scrollHeight;
    messages.scrollTop = Number((hash.match(/top=(\d+)/) || [])[1] || 260);
    messages.dispatchEvent(new Event('scroll'));
    NS.stickyUser.sync();
    // 窄档 + 引导条：真面板是窄侧边栏且**引导条的点就在同一条通道里**（x≈0..20），
    // 只初始化 sticky 而不摆出它们，等于漏掉了唯一的竞争者。
    if (hash.indexOf('narrow') >= 0) {
      NS.rail.init(document.getElementById('messages'),
        document.getElementById('rail'), document.getElementById('railTrack'));
      NS.rail.invalidate();
      NS.dom.schedule(function () { NS.rail.reflow(); });
    }
  }
  // 卡堆的三种姿态：三条**挨得近**的提问（各带一句短回答），顶边间距一百多
  // 像素 —— 只有挨得近，才会出现"新卡刚碰到旧卡底边"的那几帧。填充档里问答交替、回答很长，
  // 相邻提问隔了半屏，永远只钉得到一条。
  if (hash.indexOf('stickystack') >= 0) {
    for (var sk = 0; sk < 3; sk++) {
      NS.transcriptView.append({ id: 'stk-u' + sk, kind: 'user', at: 9500 + sk * 2,
        text: '紧凑提问 ' + (sk + 1) + '：这一条用来把卡堆撑出来，它是一个单行气泡。' }, undefined);
      NS.transcriptView.append({ id: 'stk-a' + sk, kind: 'assistant', at: 9501 + sk * 2,
        text: '一句话回答 ' + (sk + 1) }, undefined);
    }
    // 卡堆后面还要垫一大段内容：滚动范围只到 scrollHeight - clientHeight，垫不够的话
    // "把第二条提问滚到判定线附近"这个目标位置根本到不了 —— scrollTop 会被静默钳到最底，
    // 三档于是长得一模一样（第一版就是这么白量一轮的）。
    for (var sf = 0; sf < 8; sf++) {
      NS.transcriptView.append({ id: 'stk-fill' + sf, kind: 'assistant', at: 9600 + sf,
        text: '垫底内容 ' + (sf + 1) + '：' + '内容 '.repeat(40) }, undefined);
    }
    NS.rail.invalidate();
    NS.outline.invalidate();
    // 先读一次 scrollHeight 强制布局（理由同上面那段：驱动脚本跑在解析期，还没有布局）。
    void messages.scrollHeight;
    // 姿态由**量出来的**位置定，不猜一个 scrollTop：第二条提问的 offsetTop 只有布局之后才知道。
    //   push：它的顶边停在判定线下方 30px ⇒ 旧卡的底边应当正好压在它上面（相接，只有一张卡）
    //   two ：它的顶边只剩 2px      ⇒ 两张卡同时在（新卡钉在判定线上）
    //   gone：它的顶边已滚过 100px  ⇒ 旧卡整条出界，不再渲染
    // natural = u2.offsetTop - scrollTop，所以 scrollTop = u2.offsetTop + offset。
    var stackU2 = NS.transcriptView.node('stk-u1');
    if (stackU2) {
      var stackOffset = hash.indexOf('gone') >= 0 ? 100 : (hash.indexOf('two') >= 0 ? -2 : -30);
      messages.scrollTop = stackU2.offsetTop + stackOffset;
      messages.dispatchEvent(new Event('scroll'));
      NS.stickyUser.sync();
    }
  }
  // 目录过滤菜单：它挂在历史浮层内部的 .outline-head 里，而浮层原先
  // 是个 overflow: auto 的滚动容器 ⇒ 绝对定位的菜单会被裁成几行（历史列表越短越矮）。
  // 同一个嵌套结构后来还暴露了第二个问题：**菜单会被列表里的历史行盖住**（绘制顺序，不是尺寸）。
  // 这一档因此走**真路径**建行（真 boot → 真 ↺ → 宿主形状的 history 回复 + 真点击 chip），
  // 列表里是生产形状的 .session-row 行。旧版本手搭的是裸 .outline-item —— 静态元素、
  // z-index 无从谈起，永远压不住菜单，所以这个 bug 它在结构上就测不出来（夹具形状不对）。
  // 判据也不靠肉眼：在菜单与行重叠的那个点上问 elementFromPoint「最上面是谁」。
  if (location.hash.indexOf('historyfilter') >= 0) {
    var hfRun = function () {
      var hfSummary = { sessionId: 's1', agentName: 'Claude Code', title: 'here', cwd: 'D:/work/alpha',
        createdAt: '2026-09-20T00:00:00Z', loading: false, running: false, unread: false };
      NS.tabs.setSessions([hfSummary]);
      NS.tabs.setFocus(hfSummary);
      document.getElementById('historyBtn').click();
      // 六个目录、十二条会话：行要够多、菜单要够高（6+1 项），重叠区才压得住一个探针点。
      var hfDirs = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
      var hfSessions = [];
      for (var hf = 0; hf < 12; hf++) {
        var hfDir = hfDirs[hf % hfDirs.length];
        // 长标题是**故意**的：行若画在菜单之上，伸进菜单那块区域的文字就会盖在菜单文字上
        // （肉眼看得到），短标题全缩在左边，两张截图会长得一模一样（第一版就是这样）。
        var hfTitle = hf % 4 === 3
          ? '会话记录 ' + (hf + 1) + ' · 这条标题很长很长很长很长很长很长，会长到伸进右侧菜单占的那块区域'
          : '会话记录 ' + (hf + 1);
        hfSessions.push({ sessionId: 'hf' + hf, title: hfTitle,
          cwd: 'D:/work/' + hfDir, dirKey: 'd:/work/' + hfDir, updatedAt: '2026-09-20T00:00:00Z' });
      }
      NS.sessionMenu.setHistory({
        type: 'history', agentName: 'Claude Code', source: 'agent',
        sessions: hfSessions,
        directories: hfDirs.map(function (name, idx) {
          return { key: 'd:/work/' + name, cwd: 'D:/work/' + name, name: name, label: name,
            count: 2, current: idx === 0 };
        }),
      });
      var hfChip = document.getElementById('historyFilter');
      var hfMenu = document.getElementById('historyFilterMenu');
      var hfList = document.querySelector('#history .outline-list');
      if (!hfChip || !hfMenu || !hfList) { return; }
      hfChip.click();
      // 默认筛的是**当前目录**，只剩两行 —— 而菜单有 7 项（174px）比它还高，探针点会落到行外面
      // （第一版就是这么量出个假的 menuOnTop）。先点菜单里的 "All folders" 把 12 行放出来：
      // 按设计挑完一项菜单**不关**（见 applyFilter 的注释），于是"菜单压着一堆行"这个现场才成立。
      var hfAll = hfMenu.querySelector('[data-filter-key=""]');
      if (hfAll) { hfAll.click(); }
      // 静态截图拍不出 :hover，而用户**正是在鼠标停到行上时**被盖住的：那一刻行会填上悬停底色、
      // 右端的 Archive / Rename 图标也会现身，两者都正落在菜单底下（.row-actions 是 absolute
      // right: 6px，菜单是 right: 0 —— 同一块区域）。这里把那两个 hover 效果用内联样式摆出来：
      // 等价于真悬停，只是不靠鼠标（判据仍是下面那行 elementFromPoint，不靠这张图）。
      var hfRows = document.querySelectorAll('#history .session-row');
      var hfHoverBg = getComputedStyle(document.documentElement)
        .getPropertyValue('--vscode-list-hoverBackground');
      for (var hr = 4; hr < 8 && hr < hfRows.length; hr++) {
        var hfItem = hfRows[hr].querySelector('.outline-item');
        var hfActions = hfRows[hr].querySelector('.row-actions');
        if (hfItem && hfHoverBg) { hfItem.style.background = hfHoverBg; }
        if (hfActions) { hfActions.style.opacity = '1'; hfActions.style.pointerEvents = 'auto'; }
      }
      var hfRect = hfMenu.getBoundingClientRect();
      // 量点取菜单下半段（一定压在列表前几行上）、水平取菜单中心。
      var hfX = Math.round(hfRect.left + hfRect.width / 2);
      var hfY = Math.round(hfRect.top + hfRect.height * 0.75);
      var hfHit = document.elementFromPoint(hfX, hfY);
      var hfPre = document.getElementById('history-filter-order-probe') || (function () {
        var el = document.createElement('pre');
        el.id = 'history-filter-order-probe';
        el.style.cssText = 'position:fixed;left:0;bottom:0;margin:0;z-index:99999;'
          + 'background:#000;color:#0f0;font:11px Consolas,monospace;padding:2px 4px';
        document.body.appendChild(el);
        return el;
      })();
      hfPre.textContent = JSON.stringify({
        kind: 'history-filter-order',
        rows: document.querySelectorAll('#history .session-row').length,
        menuH: Math.round(hfRect.height),
        at: hfX + ',' + hfY,
        // true = 菜单画在上面（对的样子）；false = 被历史行盖住（用户报的 bug）。
        menuOnTop: !!(hfHit && hfMenu.contains(hfHit)),
        hit: hfHit ? (String(hfHit.className || '') || hfHit.tagName) : null,
        overlapsRows: hfRect.bottom > hfList.getBoundingClientRect().top,
      });
    };
    // 与 historydefault 同一理由：必须等**真的** load —— 早于它，sessionMenu.init 的第二遍
    // 收尾一次 close() 会把刚打开的抽屉关掉（数字对、图里却没有东西）。
    if (document.readyState === 'complete') { hfRun(); }
    else { window.addEventListener('load', hfRun); }
  }
  // 历史会话的**默认筛选**：走真路径（真 boot → 真 ↺ → 宿主形状的
  // history 回复 → 真标记 #history/#historyFilter），桩 DOM 测试测的是逻辑、这里测的是
  // **接线与真标记**（body.ts 的 id/class 与测试里手抄的那份对不对得上）。
  // 探针读 askedCwd（请求里带没带地址栏目录）/ rows（默认筛出几行）/ chip（chip 上写的是谁）。
  //
  // **必须等真的 DOMContentLoaded / load 之后再驱动**：本档手动派发过一次 DOMContentLoaded
  // 只是为了**提前**跑 boot，而真的那个事件随后还会到 —— 于是 boot.init 跑第二遍、
  // sessionMenu.init 的第二遍末尾一次 close() 会把刚打开的抽屉关掉（数字对、图里却没有抽屉）。
  // 等 load 再点，那个"第二次 init"就已经过去了。
  function historyDefaultMode() {
    var histSent = [];
    var nativeHistPost = NS.bridge.post;
    NS.bridge.post = function (m) { histSent.push(m); if (nativeHistPost) { nativeHistPost(m); } };
    var histSummary = { sessionId: 's1', agentName: 'Claude Code', title: 'here', cwd: 'D:/work/alpha',
      createdAt: '2026-09-20T00:00:00Z', loading: false, running: false, unread: false };
    NS.tabs.setSessions([histSummary]);
    NS.tabs.setFocus(histSummary);
    document.getElementById('historyBtn').click();
    NS.sessionMenu.setHistory({
      type: 'history', agentName: 'Claude Code', source: 'agent',
      sessions: [
        { sessionId: 'a1', title: 'alpha one', cwd: 'D:/work/alpha', dirKey: 'd:/work/alpha', updatedAt: '2026-09-20T00:00:00Z' },
        { sessionId: 'a2', title: 'alpha two', cwd: 'D:/work/alpha', dirKey: 'd:/work/alpha', updatedAt: '2026-09-19T00:00:00Z' },
        { sessionId: 'b1', title: 'beta one', cwd: 'D:/work/beta', dirKey: 'd:/work/beta', updatedAt: '2026-09-18T00:00:00Z' }
      ],
      directories: [
        { key: 'd:/work/alpha', cwd: 'D:/work/alpha', name: 'alpha', label: 'alpha', count: 2, current: true },
        { key: 'd:/work/beta', cwd: 'D:/work/beta', name: 'beta', label: 'beta', count: 1, current: false }
      ]
    });
    var histList = document.querySelector('#history .outline-list');
    var histChip = document.getElementById('historyFilter');
    var histCwdBtn = document.getElementById('cwdBtn');
    var histLine = JSON.stringify({
      kind: 'history-default',
      askedCwd: histSent.filter(function (m) { return m.type === 'listHistory'; }).map(function (m) { return m.cwd; })[0] || null,
      rows: histList ? histList.querySelectorAll('.outline-item').length : null,
      firstRow: histList && histList.querySelector('.outline-item') ? String(histList.querySelector('.outline-item').textContent).slice(0, 20) : null,
      chip: histChip ? String(histChip.textContent) : null,
      drawerHidden: document.getElementById('history') ? document.getElementById('history').hidden : null,
      cwdBtn: histCwdBtn ? String(histCwdBtn.textContent) : null
    });
    var histPre = document.createElement('pre');
    histPre.id = 'history-probe';
    histPre.textContent = histLine;
    document.body.appendChild(histPre);
  }
  if (location.hash.indexOf('historydefault') >= 0) {
    if (document.readyState === 'complete') { historyDefaultMode(); }
    else { window.addEventListener('load', historyDefaultMode); }
  }
  // 历史列表行的悬停动作（Archive / Rename）。桩 DOM 测的是逻辑；
  // 这一档在真 Chromium 里量**布局与接线**：默认隐藏（计算值）、按钮落在行内、图标画出来了、
  // 点击真的发出 archiveSession、回执后列表就地更新。
  // ⚠️ :hover 在无头里没法程序触发 —— "默认隐藏"读计算值，"显示态"用内联样式把悬停后的
  // 最终值摆出来（图给人看观感，数字看右侧布局）。
  function historyRowMode() {
    var rowSent = [];
    var nativeRowPost = NS.bridge.post;
    NS.bridge.post = function (m) { rowSent.push(m); if (nativeRowPost) { nativeRowPost(m); } };
    document.getElementById('historyBtn').click();
    NS.sessionMenu.setHistory({
      type: 'history', agentName: 'Claude Code', source: 'agent',
      sessions: [
        { sessionId: 'a1', title: 'alpha one', cwd: 'D:/work/alpha', dirKey: 'd:/work/alpha', updatedAt: '2026-09-20T00:00:00Z' },
        { sessionId: 'a2', title: 'alpha two', cwd: 'D:/work/alpha', dirKey: 'd:/work/alpha', updatedAt: '2026-09-19T00:00:00Z' },
        { sessionId: 'b1', title: 'beta one', cwd: 'D:/work/beta', dirKey: 'd:/work/beta', updatedAt: '2026-09-18T00:00:00Z' }
      ],
      directories: [
        { key: 'd:/work/alpha', cwd: 'D:/work/alpha', name: 'alpha', label: 'alpha', count: 2, current: true },
        { key: 'd:/work/beta', cwd: 'D:/work/beta', name: 'beta', label: 'beta', count: 1, current: false }
      ]
    });
    var rows = document.querySelectorAll('#history .session-row');
    var firstActions = rows.length ? rows[0].querySelector('.row-actions') : null;
    var defaultOpacity = firstActions ? getComputedStyle(firstActions).opacity : null;
    var defaultPE = firstActions ? getComputedStyle(firstActions).pointerEvents : null;
    // 点一次 Archive（元素 .click() 走真事件路径），再喂回执，看列表就地更新。
    var firstArchive = rows.length ? rows[0].querySelector('[data-session-action="archive"]') : null;
    if (firstArchive) { firstArchive.click(); }
    var sentArchive = rowSent.filter(function (m) { return m.type === 'archiveSession'; }).length;
    NS.sessionMenu.applyAction({ action: 'archive', sessionId: 'a1' });
    var afterArchive = document.querySelectorAll('#history .session-row').length;
    // 把剩下第一行的悬停动作摆出来并量几何（右缘在行内、纵向近似居中、按钮尺寸与图标）。
    var reveal = document.querySelectorAll('#history .session-row')[0];
    var revealActions = reveal ? reveal.querySelector('.row-actions') : null;
    var rect = null; var btnSizes = [];
    if (revealActions) {
      revealActions.style.opacity = '1';
      revealActions.style.pointerEvents = 'auto';
      var rowRect = reveal.getBoundingClientRect();
      var actRect = revealActions.getBoundingClientRect();
      rect = {
        insideRow: actRect.right <= rowRect.right + 0.5 && actRect.left >= rowRect.left,
        centred: Math.abs((actRect.top + actRect.bottom) / 2 - (rowRect.top + rowRect.bottom) / 2) <= 3
      };
      var btns = revealActions.querySelectorAll('.row-action');
      for (var bi = 0; bi < btns.length; bi++) {
        var br = btns[bi].getBoundingClientRect();
        btnSizes.push(Math.round(br.width) + 'x' + Math.round(br.height)
          + (btns[bi].firstChild && btns[bi].firstChild.childNodes && btns[bi].firstChild.childNodes.length ? '+icon' : ''));
      }
    }
    var rowPre = document.createElement('pre');
    rowPre.id = 'history-row-probe';
    rowPre.textContent = JSON.stringify({
      kind: 'history-row-actions',
      rowCount: rows.length,
      actionsPerRow: rows.length ? rows[0].querySelectorAll('[data-session-action]').length : null,
      // 动作**不能**嵌在行按钮里（button 嵌套 button 是无效 HTML）——这个选择器应当查不到。
      actionsInsideRowButton: !!document.querySelector('#history .outline-item .row-actions'),
      defaultOpacity: defaultOpacity, defaultPointerEvents: defaultPE,
      sentArchive: sentArchive, rowsAfterArchive: afterArchive, rect: rect, btnSizes: btnSizes
    });
    document.body.appendChild(rowPre);
  }
  // [CUSTOM-20261009-213 补] 用户气泡展开态"正文第一行可框选"的读数：第一行在 summary 里，
  // 而 summary 是 user-select: none 的切换区 —— 展开态必须给它解禁（userSelect=text）。
  // 只量不推（pitfall #31）：CSS 的 user-select 是否真的被覆盖，读 getComputedStyle 才算数。
  function userFoldSelectMode() {
    var out = {};
    var openBody = document.querySelector('.entry-user details.user-fold[open] .bubble-body');
    if (openBody) {
      var cs = getComputedStyle(openBody);
      out.openBody = { userSelect: cs.userSelect, cursor: cs.cursor };
      // 展开态：正文里划选一下（Range API，不需要真鼠标），看能不能选出文字。
      if (document.createRange && window.getSelection) {
        try {
          var range = document.createRange();
          range.selectNodeContents(openBody);
          var sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          out.selectedChars = String(sel.toString() || '').length;
        } catch (e) { out.selectError = String(e && e.message); }
      }
    }
    var openSummary = document.querySelector('.entry-user details.user-fold[open] > summary');
    if (openSummary) { out.summaryUserSelect = getComputedStyle(openSummary).userSelect; }
    var pre = document.createElement('pre');
    pre.id = 'userfold-select-probe';
    pre.textContent = JSON.stringify({ kind: 'userfold-select', ...out });
    document.body.appendChild(pre);
  }
  if (location.hash.indexOf('userfold') >= 0) {
    if (document.readyState === 'complete') { userFoldSelectMode(); }
    else { window.addEventListener('load', userFoldSelectMode); }
  }
  if (location.hash.indexOf('historyrow') >= 0) {
    if (document.readyState === 'complete') { historyRowMode(); }
    else { window.addEventListener('load', historyRowMode); }
  }
  // 未连接（disconnected / connecting）时底栏应当**整块消失** —— 那时
  // 输入框本来就用不了，露着一个"看得见却打不了字"的框只会让人以为它坏了。相位是 stateCard
  // 写在 body[data-phase] 上的，这里直接设属性来摆出那个状态。
  if (location.hash.indexOf('phasedisconnected') >= 0) {
    if (document.body) { document.body.setAttribute('data-phase', 'disconnected'); }
  }
  // [CUSTOM-20260930-140/144] 真悬浮的验收档：滚到最底，看最后一条记录有没有被输入卡压住
  // （贴底时 #messages 会拿到 .pin-bottom，把输入卡的高度让出来）。
  // 停止确认条：摆出来看观感（在输入卡上方、同宽同中线），
  // 并读一下它的高度有没有被算进底部留白（它长在 #composer 里 ⇒ 观察器应当自己认出来）。
  if (location.hash.indexOf('stopconfirm') >= 0) {
    var scEl = document.getElementById('stopConfirm');
    if (scEl) { scEl.hidden = false; }
    NS.composer.init();
  }
  if (location.hash.indexOf('popoverlong') >= 0) {
    NS.composer.init();
    NS.popover.install();
    var longTitle = 'This is a deliberately very long session title that keeps going and going so the confirmation message has to wrap across many lines ';
    longTitle = longTitle + longTitle + longTitle + longTitle + longTitle;
    longTitle = longTitle + longTitle + longTitle + longTitle + longTitle;
    longTitle = longTitle + longTitle;
    NS.popover.confirm({
      title: 'Delete session',
      message: 'Delete session "' + longTitle + '"? This cannot be undone.',
      confirmLabel: 'Delete',
      cancelLabel: 'Cancel',
      danger: true,
      anchor: document.getElementById('sendStopBtn')
    });
  }
  if (location.hash.indexOf('composerbottom') >= 0) {
    messages.scrollTop = messages.scrollHeight;
    // scroll 事件是**异步派发**的，而探针在同一个同步块里读数 —— 手动派发一次，让 scroll.ts
    // 的 onScroll（pinned 判定与 pin-bottom 类）先跑完。
    messages.dispatchEvent(new Event('scroll'));
  }
  // 「到底了、尾巴还被输入卡压住」的**自愈**复现。把 --vac-composer-h
  // 人为踩回 0px（模拟观测器在"文档没渲染"时段哑火后变量停在 0 的形态——真机截图里就是它），
  // 再滚到底派发 scroll：recompute 的按结果判据（末条底边 vs 卡片顶边）应当发现，并让
  // composer 重测、重写变量、跟到底。读三样：varAfter（应回到真实高度）、covered（应假）、
  // lastGap（应 ≥ 卡片高，即尾巴在卡片上方）。
  if (location.hash.indexOf('composerbottomtail') >= 0) {
    var tailMessages = document.getElementById('messages');
    var tailComposer = document.getElementById('composer');
    var tailLast = tailMessages.lastElementChild;
    document.body.style.setProperty('--vac-composer-h', '0px');
    // 变量一变留白立刻回落 —— 这正是真机里"变量停在 0"的形态：内容末尾会被卡片压住。
    tailMessages.scrollTop = tailMessages.scrollHeight;
    tailMessages.dispatchEvent(new Event('scroll'));
    var tailComposerRect = tailComposer.getBoundingClientRect();
    var tailLastRect = tailLast ? tailLast.getBoundingClientRect() : null;
    var tailLine = JSON.stringify({
      kind: 'tail-covered-heal',
      varAfter: (document.body.style.getPropertyValue('--vac-composer-h') || '').trim(),
      composerH: Math.round(tailComposerRect.height),
      padBottom: getComputedStyle(tailMessages).paddingBottom,
      covered: tailLastRect ? tailLastRect.bottom > tailComposerRect.top : null,
      lastGap: tailLastRect
        ? Math.round(tailMessages.getBoundingClientRect().bottom - tailLastRect.bottom) : null
    });
    var tailPre = document.createElement('pre');
    tailPre.id = 'tail-covered-probe';
    tailPre.textContent = tailLine;
    document.body.appendChild(tailPre);
  }
  // Tail=true 时布局滚动会把 pinned 打成 false；随后只让最后一条 stream Markdown 长高，
  // 不再发 append/patch。通过判据必须同时包含真实几何（末条在最高遮挡层之上）与 Tail 状态，
  // 不能只看 atMax —— 没跟到底时 atMax=false，但用户看到的同样是被底栏遮住。
  if (location.hash.indexOf('tailfollow') >= 0) { try {
    NS.stateCard.init();
    NS.stateCard.setConnected(true);
    NS.composer.setFocus(
      { sessionId: SESSION, agentName: 'Claude Code', running: false, loading: false },
      { availableCommands: [], configOptions: [] });
    NS.composer.refreshHeight();
    NS.scroll.init(messages, document.getElementById('jumpToLatest'));
    var followEntries = [];
    for (var tf = 0; tf < 24; tf++) {
      followEntries.push({
        id: 'tail-fill-' + tf, kind: 'assistant', at: Date.now() + tf,
        text: 'Tail filler ' + tf,
        html: '<p>Tail filler ' + tf + '</p><p>Enough transcript height to keep the viewport scrollable.</p>'
      });
    }
    var followRaw = 'TAIL-RAW-MARKER';
    followEntries.push({ id: 'tail-stream', kind: 'assistant', at: Date.now() + 24, text: followRaw, streaming: true });
    NS.transcriptView.hydrate({ sessionId: SESSION, entries: followEntries });
    NS.scroll.setTail(true, false);
    NS.scroll.toBottom();
    messages.scrollTop = Math.max(0, messages.scrollTop - 600);
    messages.dispatchEvent(new Event('scroll'));
    var followPinnedBefore = NS.scroll.isPinned();
    var followTailBefore = NS.scroll.isTail();
    var followHeightBefore = messages.scrollHeight;
    var followHtml = '';
    for (var tp = 0; tp < 30; tp++) {
      followHtml += '<p>Rendered markdown tail line ' + tp + '</p>';
    }
    followHtml += '<p>TAIL-RENDERED-MARKER</p>';
    NS.transcriptView.queueMarkdown([{
      entryId: 'tail-stream', sessionId: SESSION, html: '',
      stream: { source: followRaw, blocks: [], tailHtml: followHtml }
    }]);
    window.setTimeout(function () {
      var followLast = NS.transcriptView.node('tail-stream');
      var followLastRect = followLast ? followLast.getBoundingClientRect() : null;
      var followComposer = document.getElementById('composer');
      var followComposerRect = followComposer ? followComposer.getBoundingClientRect() : null;
      if (followComposerRect && followComposerRect.height <= 0) { followComposerRect = null; }
      var followDrawer = document.getElementById('elicDrawer');
      var followDrawerRect = followDrawer && !followDrawer.hidden
        ? followDrawer.getBoundingClientRect() : null;
      var followBlockerTop = followComposerRect ? followComposerRect.top : null;
      if (followDrawerRect && followDrawerRect.height > 0) {
        followBlockerTop = followBlockerTop === null
          ? followDrawerRect.top : Math.min(followBlockerTop, followDrawerRect.top);
      }
      var followMax = messages.scrollHeight - messages.clientHeight;
      var followAtMax = Math.abs(messages.scrollTop - followMax) < 1;
      var followClear = !!(followLastRect && followBlockerTop !== null
        && followLastRect.bottom <= followBlockerTop + 1);
      var followTailAfter = NS.scroll.isTail();
      var followGrew = messages.scrollHeight > followHeightBefore;
      var followMarker = !!(followLast
        && String(followLast.textContent || '').indexOf('TAIL-RENDERED-MARKER') >= 0);
      var followReport = {
        kind: 'tail-follow',
        composerVisible: !!followComposerRect,
        drawerVisible: !!(followDrawerRect && followDrawerRect.height > 0),
        pinnedBefore: followPinnedBefore,
        tailBefore: followTailBefore,
        tailAfter: followTailAfter,
        heightBefore: Math.round(followHeightBefore),
        heightAfter: Math.round(messages.scrollHeight),
        grew: followGrew,
        renderedMarker: followMarker,
        atMax: followAtMax,
        lastRecordBottom: followLastRect ? Math.round(followLastRect.bottom) : null,
        blockerTop: followBlockerTop === null ? null : Math.round(followBlockerTop),
        coveredByComposer: !!(followLastRect && followComposerRect
          && followLastRect.bottom > followComposerRect.top + 1),
        coveredByDrawer: !!(followLastRect && followDrawerRect && followDrawerRect.height > 0
          && followLastRect.bottom > followDrawerRect.top + 1),
        clear: followClear,
        passed: !!(followComposerRect && followDrawerRect && followDrawerRect.height > 0)
          && followPinnedBefore === false && followTailBefore && followTailAfter
          && followGrew && followMarker && followAtMax && followClear
      };
      var followPre = document.getElementById('probe') || (function () {
        var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
      })();
      followPre.textContent += String.fromCharCode(10) + JSON.stringify(followReport);
    }, 160);
  } catch (e) {
    var followError = document.getElementById('probe') || (function () {
      var el = document.createElement('pre'); el.id = 'probe'; document.body.appendChild(el); return el;
    })();
    followError.textContent += String.fromCharCode(10) + JSON.stringify({
      kind: 'tail-follow-error', message: String((e && e.message) || e)
    });
  } }
  // 原生中键自动滚动夹具。滚动容器与样式都是真实现，输入由 CDP 另发；
  // 不在页面里合成 PointerEvent，因为那不会触发 Chromium 的 autoscroll 默认动作。
  if (location.hash.indexOf('middleautoscroll') >= 0) {
    NS.stateCard.init();
    NS.stateCard.setConnected(true);
    NS.transcriptView.reset();
    document.getElementById('emptyState').style.display = 'none';
    messages.innerHTML = '';
    var middleCard = null;
    var middleInner = null;
    var middlePlain = null;
    var middleWide = null;
    var middleWideTool = null;
    var middleNested = null;
    for (var mi = 0; mi < 18; mi++) {
      if (mi === 10) {
        var wideToolCard = document.createElement('div');
        wideToolCard.className = 'tool';
        var wideToolBody = document.createElement('div');
        wideToolBody.className = 'tool-body';
        middleWideTool = document.createElement('div');
        middleWideTool.id = 'middleWideTool';
        middleWideTool.className = 'tool-seg-out';
        var wideToolText = document.createElement('pre');
        wideToolText.className = 'tool-text';
        wideToolText.style.whiteSpace = 'pre';
        wideToolText.style.wordBreak = 'normal';
        wideToolText.textContent = 'Horizontal-only tool output ' + new Array(220).join('T');
        middleWideTool.appendChild(wideToolText);
        wideToolBody.appendChild(middleWideTool);
        wideToolCard.appendChild(wideToolBody);
        messages.appendChild(wideToolCard);
        continue;
      }
      if (mi === 9) {
        var wideCard = document.createElement('div');
        wideCard.className = 'entry-assistant';
        middleWide = document.createElement('pre');
        middleWide.id = 'middleWide';
        middleWide.style.overflowX = 'auto';
        middleWide.style.whiteSpace = 'pre';
        middleWide.style.maxWidth = '100%';
        middleWide.style.margin = '0';
        middleWide.textContent = 'Horizontal-only native scrollbar ' + new Array(220).join('W');
        wideCard.appendChild(middleWide);
        messages.appendChild(wideCard);
        continue;
      }
      if (mi === 6) {
        middleCard = document.createElement('div');
        middleCard.id = 'middleCard';
        middleCard.className = 'tool';
        var middleBody = document.createElement('div');
        middleBody.className = 'tool-body';
        middleInner = document.createElement('div');
        middleInner.id = 'middleInner';
        middleInner.className = 'tool-seg-out';
        var middleText = document.createElement('pre');
        middleText.className = 'tool-text';
        middleText.id = 'middleNested';
        middleNested = middleText;
        middleText.style.overflowX = 'auto';
        middleText.style.width = '900px';
        middleText.style.whiteSpace = 'pre';
        middleText.style.wordBreak = 'normal';
        var middleLines = [];
        for (var ml = 0; ml < 100; ml++) {
          middleLines.push('Middle autoscroll inner line ' + ml + (ml === 0 ? ' ' + new Array(180).join('X') : ''));
        }
        middleText.textContent = middleLines.join(String.fromCharCode(10));
        middleInner.appendChild(middleText);
        middleBody.appendChild(middleInner);
        middleCard.appendChild(middleBody);
        messages.appendChild(middleCard);
        continue;
      }
      var middleFill = document.createElement('div');
      middleFill.className = 'entry-assistant';
      middleFill.style.height = '140px';
      middleFill.style.boxSizing = 'border-box';
      middleFill.style.padding = '16px';
      middleFill.textContent = 'Middle autoscroll panel filler ' + mi;
      if (mi === 3) { middlePlain = middleFill; middleFill.id = 'middlePlain'; }
      messages.appendChild(middleFill);
    }
    function appendMiddleDiff(id, nested) {
      var tool = document.createElement('div');
      tool.className = 'tool auto-expanded';
      var body = document.createElement('div');
      body.className = 'tool-body';
      var parent = body;
      if (nested) {
        parent = document.createElement('div');
        parent.className = 'tool-seg-out';
        body.appendChild(parent);
      }
      var diff = document.createElement('div');
      diff.className = 'diff';
      var diffBody = document.createElement('div');
      diffBody.id = id;
      diffBody.className = 'diff-body';
      diffBody.textContent = 'diff viewport';
      diff.appendChild(diffBody);
      parent.appendChild(diff);
      tool.appendChild(body);
      messages.appendChild(tool);
    }
    appendMiddleDiff('middleDirectDiff', false);
    appendMiddleDiff('middleNestedDiff', true);
    // [CUSTOM- 2026-12-08] 用户消息卡片自己的滚动条（设置里的 User message max height）：
    // 与工具卡同一套焦点门控，滚轮不能因为指针路过卡片就把记录区滚动打断。
    // 只在 wheel 档摆出来，别扰动中键探针的落点。
    if (location.search.indexOf('wheel=') >= 0) {
      var userCard = document.createElement('div');
      userCard.className = 'entry entry-user';
      userCard.setAttribute('data-kind', 'user');
      var userFold = document.createElement('details');
      userFold.id = 'middleUser';
      userFold.className = 'user-fold';
      userFold.open = true;
      var userSummary = document.createElement('summary');
      userSummary.className = 'bubble';
      var userBody = document.createElement('span');
      userBody.className = 'bubble-body';
      userBody.textContent = 'Long user message first line';
      userSummary.appendChild(userBody);
      userFold.appendChild(userSummary);
      var userRest = document.createElement('span');
      userRest.className = 'fold-body';
      var userLines = [];
      for (var ul = 0; ul < 80; ul++) { userLines.push('Long user message line ' + ul); }
      userRest.textContent = userLines.join(String.fromCharCode(10));
      userFold.appendChild(userRest);
      userCard.appendChild(userFold);
      // [CUSTOM- 放到最前面：探针会把目标滚到视口顶部往下 80px，卡片得还有下方内容可滚
      // （放在末尾时会贴着 #messages 的 max，wheel-down 无处可去）。
      messages.insertBefore(userCard, messages.firstChild);
    }
    // boot 会在随后的 DOMContentLoaded 初始化 scroll；这里再 init 会把首次左键误判成取消聚焦。
    var middleTarget = location.hash.indexOf('plain') >= 0 ? middlePlain
      : (location.hash.indexOf('horizontal') >= 0 ? middleWide : middleCard);
    messages.scrollTop = Math.max(0, middleTarget.offsetTop - 80);
    messages.dispatchEvent(new Event('scroll'));
    NS.scroll.setTail(false, false);
    document.body.setAttribute('data-middle-ready', 'true');
  }
  // 端到端：boot 自己初始化（真机就是这么走的），再由本档**模拟宿主**
  // 把 renderMarkdown 渲染成 html 回填进来。这是"最后一条不渲染"唯一能在本地复现的姿势 ——
  // 以前预览里没有 vscode API，boot 模块一加载就抛错，整条链路从来没被覆盖。
  if (location.hash.indexOf('bootround') >= 0) {
    // boot 模块在脚本加载时**自己**就 init 了（模块末尾那句自调用），不需要这里再调一次；
    // 本档只负责模拟宿主的那一半。
    // 先把 console.warn 抓下来：147 加的三条诊断（请求发出 / 回填到达 / patch 落空）都走它，
    // 预览里没有 Output 通道，抓进探针才能一次看出卡在哪一步。
    // boot 模块在脚本加载时**自己**就 init 了（模块末尾那句自调用）—— 但它那时看到的
    // document.readyState 还是 'loading'，于是把 init 挂给了 DOMContentLoaded；预览里这个
    // 事件早已派发过，所以监听**永远没注册**，回填也就永远到不了（这正是本档要复现的那一半）。
    // 手动补一次这个事件。
    document.dispatchEvent(new Event('DOMContentLoaded'));
    var warns = [];
    var nativeWarn2 = console.warn;
    console.warn = function () {
      warns.push('warn: ' + Array.prototype.slice.call(arguments).join(' '));
      nativeWarn2.apply(console, arguments);
    };
    // console.error 也抓：boot.init 中途抛错的话，installLogBridge 是把它转成 clientLog 消息的
    // （不进 warn），预览里就看不到 —— 而那正好能让"监听没注册"这种失败变得无声。
    var nativeError2 = console.error;
    console.error = function () {
      warns.push('error: ' + Array.prototype.slice.call(arguments).join(' '));
      nativeError2.apply(console, arguments);
    };
    // 自测监听：window.postMessage 到底有没有派发到本窗口。
    var seenMessages = 0;
    window.addEventListener('message', function () { seenMessages++; });
    var mdAsked = [];
    var mdDropped = 0;
    NS.bridge.post = function (m) {
      if (!m || m.type !== 'renderMarkdown') { return; }
      var items = [];
      for (var bi = 0; bi < m.items.length; bi++) {
        // 像真宿主那样**校验 sessionId**（verifySession）：没有会话身份就丢弃。
        // 这正是真机上那条 Output 日志（dropped markdown item … unknown session null）的来源。
        if (!m.items[bi].sessionId) { mdDropped++; continue; }
        mdAsked.push(m.items[bi].entryId + ':' + m.items[bi].text);
        items.push({
          entryId: m.items[bi].entryId, sessionId: m.items[bi].sessionId,
          html: '<p>' + m.items[bi].text + '</p>',
        });
      }
      window.postMessage({ type: 'markdownRendered', items: items }, '*');
    };
    NS.transcriptView.init(messages);
    // 真机那条路径：先来一次 boot（重开面板就是这样 —— **boot 的 currentSessionId 因此有值**，
    // 而 transcriptView 也被 hydrate 过）；随后 reset（切会话 / 清空）**只清掉后者**，而新记录
    // 照样会到。于是：
    //   · boot.currentSessionId 有值 ⇒ append 那道守卫放行、记录正常显示（用户看到的就是这个）
    //   · transcriptView.sessionId 是 null ⇒ markdown 请求带 null 出去 ⇒ **宿主静默丢弃**
    // 这正是 Output 里 dropped markdown item … unknown session null 的来源。
    window.postMessage({ type: 'boot', sessions: [], snapshot: { sessionId: 's1', entries: [] },
      focused: { sessionId: 's1', agentName: 'Claude Code', running: false, loading: false } }, '*');
    NS.transcriptView.reset();
    window.postMessage({ type: 'append', sessionId: 's1',
      entries: [{ id: 'md1', kind: 'assistant', at: Date.now(), text: 'v1', streaming: true }] }, '*');
    window.postMessage({ type: 'revise', sessionId: 's1', entryId: 'md1', patch: { text: 'v2' } }, '*');
    window.postMessage({ type: 'revise', sessionId: 's1', entryId: 'md1',
      patch: { streaming: false } }, '*');
    window.__vacMdAsked = mdAsked;
    window.__vacMdDropped = function () { return mdDropped; };
    // 采样必须**晚于**回填：window.postMessage 是异步派发的，而通用探针块是同步跑的 ——
    // 在那个时刻读永远看不出渲染过没有（假阴性）。挂一个 0ms 定时器（virtual-time 会推到），
    // 把结果**追加**到通用探针写好的 <pre id="probe"> 里。
    // 采样必须**足够晚**：window.postMessage 的派发是一个独立的 task，排在 setTimeout(0) 之后
    // —— 用 0 会在回填还没被处理时就下结论（这一版之前就是这么误判的）。
    window.setTimeout(function () {
      var mdBody = messages.querySelector('.bubble-body.md');
      var preEl = document.getElementById('probe');
      var line = JSON.stringify({
        kind: 'markdown-round',
        asked: mdAsked,
        hasMdClass: !!mdBody,
        text: mdBody ? String(mdBody.textContent).slice(0, 30) : null,
        warns: warns,
        droppedNoSession: window.__vacMdDropped ? window.__vacMdDropped() : null,
        seenMessages: seenMessages,
        bootErrors: window.__vacErrors || [],
      });
      if (preEl) { preEl.textContent = preEl.textContent + '\\n' + line; }
      else { document.title = line; }
      // 采样必须**足够晚**：window.postMessage 的派发是独立的一次 task，排在 setTimeout(0) 之后
      // —— 用 0 会在回填还没被处理时就下结论（这一版之前就是这么误判的）。
    }, 120);
  }
  // **编辑区面**：用户一直在编辑区面板里用，而本脚本默认渲染的是
  // 侧边栏面（body('view') 那个面）—— 两面只差 .surface-editor 那几条 CSS，而其中一条给
  // .composer 刷了 editor-background 背景，于是那条"浮在消息上的透明底栏"在编辑区里变成了
  // 一块**不透明带**：输入卡两侧、右侧大纲栏的底部全被它盖住。这一档就是把那个面摆出来。
  // ⚠️ 本函数的返回值是**模板字符串**：注释里不要写反引号（driver 不在 check-webview-client
  // 的扫描范围内，写错了要到运行时才炸 —— 这里踩过两次）。
  if (location.hash.indexOf('surfaceeditor') >= 0) {
    if (document.body) { document.body.className = 'surface-editor'; }
  }
  // 大纲侧栏的滚动：把列表塞到需要滚动，看最后一条能不能露出来
  // （用户报"滚动条已经拉到最后，但有几个条目被遮挡"）。塞假行是因为 fixtures 的锚点不够长 ——
  // 这一档看的是**布局**（flex 压缩 / 裁切），不是渲染逻辑。
  if (location.hash.indexOf('outlinescroll') >= 0) {
    var sideListEl0 = document.querySelector('.outline-sidebar .outline-list');
    if (sideListEl0) {
      for (var oi = 0; oi < 30; oi++) {
        sideListEl0.appendChild(NS.dom.el('div', 'outline-item', '大纲条目 ' + (oi + 1)));
      }
      sideListEl0.scrollTop = sideListEl0.scrollHeight;
    }
  }
  // 走**真实路径**复现（而不是手动 dispatch 一个 scroll 事件）：
  // 切换会话 / 重开面板走的是 NS.scroll.toBottom()（或 restore()）。它给 scrollTop 赋一个
  // **没变**的值时浏览器不派发 scroll 事件 ⇒ onScroll 不跑 ⇒ 画面看起来在底部（Jump 被藏了）
  // 却没有让位留白，最后一条紧贴输入卡 —— 用户第二次报的"还是遮挡"就是这个。
  if (location.hash.indexOf('composerrealbottom') >= 0) {
    messages.scrollTop = messages.scrollHeight;   // 先真滚到底（值变了，事件异步派发）
    NS.scroll.toBottom();                          // 再走一次程序路径：此刻值没变 ⇒ 没有事件
  }
  // 复现用户截图里的位置：**滚到底之后又上滚 40px**。
  // 那里 Jump to latest 是可见的（distance 高于阈值），所以留白**不该**还在 —— 第一版把
  // padding 从判据里减掉，"贴底区"被撑成 卡片高 + 阈值（108+32），这个位置仍被判成贴底。
  if (location.hash.indexOf('composerjustup') >= 0) {
    messages.scrollTop = messages.scrollHeight;
    messages.dispatchEvent(new Event('scroll'));
    messages.scrollTop = messages.scrollTop - 40;
    messages.dispatchEvent(new Event('scroll'));
  }
  // 中途档：不在底部时**不该**有那段留白 —— 消息要一路铺到面板底，
  // 卡片两侧仍能看到内容（用户报的"悬浮没出来"就是这里）。
  if (location.hash.indexOf('composermid') >= 0) {
    messages.scrollTop = Math.round((messages.scrollHeight - messages.clientHeight) / 2);
    messages.dispatchEvent(new Event('scroll'));
  }
  // 工具卡默认收起（118），要看 IN/OUT 就得把 body 展开 —— 这里直接模拟"用户点了 head"：
  // 产品代码里那一步是 links.toggleBody（它由 boot.init 的委托处理器驱动，本脚本不跑 boot）。
  if (location.hash.indexOf('tools') >= 0) {
    var bodies = messages.querySelectorAll('.tool-body');
    for (var b = 0; b < bodies.length; b++) { bodies[b].hidden = false; }
    var heads = messages.querySelectorAll('.tool-head');
    for (var h = 0; h < heads.length; h++) {
      heads[h].setAttribute('aria-expanded', 'true');
      var car = heads[h].querySelector('.tool-caret');
      if (car) { car.textContent = '\\u25be'; }
    }
  }
  // #probe：把 IN/OUT 两栏的**实测几何**写进 DOM，配合 chrome --dump-dom 读回来。
  // 对齐这类问题肉眼判断经常骗人（字体度量、内边距、UA 默认样式各差几像素），量一次最省事。
  if (location.hash.indexOf('probe') >= 0) {
    var out = [];
    // 权限抽屉：贴着输入卡（或表单抽屉）上沿、与输入卡同宽同中线；
    // 与表单同时 pending 时两者不得相交（gap 期望 0，权限在上）。这些只能量，不能推。
    // 置顶条：钉的是谁、收缩按钮在不在、以及它的**命中测试**
    // （elementFromPoint 必须命中按钮自己 —— 引导条与它同在左侧那条 18px 通道里）。
    // 真实点击：按 elementFromPoint 的**命中目标**点下去 —— 那就是用户
    // 的鼠标会落到的东西 —— 并临时挂钩 scroll.jumpTo，看这次点击有没有触发跳转。
    // 只在 stickyclick 档跑：它会改变状态（点击本来就是有副作用的）。
    // [CUSTOM-20261002-170/171] 点卡片跳转之后：卡片与"跳到的那个节点"的几何关系。
    // 目标取自**被点的那张卡**（卡堆里每张各代表一条消息），这里点最下面
    // 那张（最新的、也就是"本轮提问"）。
    if (location.hash.indexOf('stickyjump') >= 0) { try {
      var sjHost = document.getElementById('stickyUser');
      var sjCardEls = sjHost ? sjHost.querySelectorAll('.sticky-card') : [];
      var sjCard = sjCardEls.length ? sjCardEls[sjCardEls.length - 1] : null;
      var targetId = sjCard ? sjCard.getAttribute('data-sticky-id') : null;
      if (sjCard && sjCard.click) { sjCard.click(); }
      NS.stickyUser.sync();
      var node = targetId ? NS.transcriptView.node(targetId) : null;
      var an = node ? node.getBoundingClientRect() : null;
      // 量**最新那张卡**：用户报的"界面里的和悬浮的两条对话重叠"说的就是它 —— 它代表的正是
      // 刚跳过去的那条消息，所以两者的矩形不该相交（卡片接管原位、本体让位）。
      var landedCards = sjHost ? sjHost.querySelectorAll('.sticky-card') : [];
      var landed = landedCards.length ? landedCards[landedCards.length - 1] : null;
      var ac = landed ? landed.getBoundingClientRect() : null;
      out.push(JSON.stringify({
        kind: 'sticky-jump',
        target: targetId,
        scrollTop: Math.round(document.getElementById('messages').scrollTop),
        targetTop: an ? Math.round(an.top) : null, targetBottom: an ? Math.round(an.bottom) : null,
        cardTop: ac ? Math.round(ac.top) : null, cardBottom: ac ? Math.round(ac.bottom) : null,
        // 判据翻面了：落点**越过**交接线（natural >= TOP_GAP+缝）⇒ 本体
        // **不再让位**（visibility 仍可见）、上方卡堆按上夹公式自己滑出上沿 ⇒ 两者不相交。
        // 171 那版（落 0）读数是反的：targetVisibility='hidden'、overlap=true（克隆体接管）。
        nodeNatural: node ? Math.round(node.offsetTop - document.getElementById('messages').scrollTop) : null,
        overlap: (ac && an) ? (an.top < ac.bottom && an.bottom > ac.top) : null,
        targetVisibility: node ? getComputedStyle(node).visibility : null,
        stickyVisible: sjHost ? !sjHost.hidden : null,
        // 可见卡堆的区间（NS.stickyUser.stackInfo）：170 当年错用了
        // host.offsetHeight（含屏幕外的卡）来算让位量 —— 这个读数就是"该问的那个量"。
        stackBottom: NS.stickyUser.stackInfo ? NS.stickyUser.stackInfo().bottom : null,
        stackCards: NS.stickyUser.stackInfo ? NS.stickyUser.stackInfo().cards : null,
        seam: (function () {
          var info = NS.stickyUser.stackInfo ? NS.stickyUser.stackInfo() : null;
          var nat = node ? node.offsetTop - document.getElementById('messages').scrollTop : null;
          return (info && info.bottom !== null && nat !== null) ? Math.round(nat - info.bottom) : null;
        })()
      }));
    } catch (e) { out.push(JSON.stringify({ kind: 'sticky-jump-error', message: String((e && e.message) || e) })); } }
    var stickyHostEl2 = document.getElementById('stickyUser');
    if (stickyHostEl2 && location.hash.indexOf('stickyclick') >= 0) { try {
      var jumped = false;
      var origJump = NS.scroll.jumpTo;
      NS.scroll.jumpTo = function () { jumped = true; return origJump.apply(NS.scroll, arguments); };
      var caret2 = stickyHostEl2.querySelector('.fold-caret');
      var clickCard = caret2 && caret2.closest ? caret2.closest('.sticky-card') : null;
      // 卡片里的折叠三角是**唯一**收缩控件（169 删了左侧那个小方块），
      // 它走原生 <details>（171）—— 所以量的是那张卡的 details.open 与卡高，不是某个类名。
      function snap() {
        var det = clickCard ? clickCard.querySelector('details') : null;
        var fb0 = clickCard ? clickCard.querySelector('.fold-body') : null;
        // 同时读**记录本体**的 details.open：点卡片三角时它必须跟着折
        // （用户 2026-10-04 报的"消息面板里还是展开的"）。两份状态必须永远相等。
        var recId = clickCard ? clickCard.getAttribute('data-sticky-id') : null;
        var recNode = recId ? NS.transcriptView.node(recId) : null;
        var recDet = recNode && recNode.querySelector ? recNode.querySelector('details') : null;
        return {
          open: det ? det.open : null,
          recordOpen: recDet ? recDet.open : null,
          // 共用存储读到的那一位（定位断点：没写进去 / 写了但没应用 / 应用了但节点不对）。
          storeCollapsed: (recId && NS.transcriptView.userCollapsed) ? NS.transcriptView.userCollapsed(recId) : null,
          recFound: !!recNode,
          foldDisplay: fb0 ? getComputedStyle(fb0).display : null,
          cardH: clickCard ? Math.round(clickCard.getBoundingClientRect().height) : null
        };
      }
      var s0 = snap();
      if (caret2 && caret2.click) { caret2.click(); }
      var s1 = snap();
      if (caret2 && caret2.click) { caret2.click(); }
      var s2 = snap();
      NS.scroll.jumpTo = origJump;
      // 诊断：**直接**调一次共用存储的写入口（绕过 toggle 监听）。
      // 这一步能把"函数坏了"与"监听没挂上"分开 —— 两侧症状一模一样。
      var directOk = false;
      var directErr = null;
      try {
        var rid = clickCard ? clickCard.getAttribute('data-sticky-id') : null;
        if (rid && NS.transcriptView.setUserCollapsed) {
          NS.transcriptView.setUserCollapsed(rid, true);
          directOk = NS.transcriptView.userCollapsed(rid) === true;
        }
      } catch (e) { directErr = String((e && e.message) || e); }
      var s3 = snap();
      // ⚠️ details 的 toggle 事件是**异步派发**的（浏览器把它排成独立 task）——上面那三个
      // 同步快照读到的都是"监听还没跑"的状态，会得出"没同步"的错觉（本档第一版就是这么误判的）。
      // 所以真正的判据在下面的延时采样里（同 #bootround 的先例）。
      window.setTimeout(function () {
        try {
          var preLate = document.getElementById('probe');
          if (!preLate) { return; }
          var lateStore = null;
          var lateRecord = null;
          var rid2 = clickCard ? clickCard.getAttribute('data-sticky-id') : null;
          if (rid2 && NS.transcriptView.userCollapsed) { lateStore = NS.transcriptView.userCollapsed(rid2); }
          var rn2 = rid2 ? NS.transcriptView.node(rid2) : null;
          var rd2 = rn2 && rn2.querySelector ? rn2.querySelector('details') : null;
          if (rd2) { lateRecord = rd2.open; }
          preLate.textContent = preLate.textContent + String.fromCharCode(10) + JSON.stringify({
            kind: 'sticky-click-late', id: rid2, store: lateStore, recordOpen: lateRecord, snapshot: snap()
          });
        } catch (e) { /* 采样失败不该影响别的档 */ }
      }, 80);
      out.push(JSON.stringify({
        kind: 'sticky-click', caretFound: !!caret2, caretTitle: caret2 ? String(caret2.title || '') : null,
        directCall: directOk, directError: directErr, afterDirectCall: s3,
        cardId: clickCard ? clickCard.getAttribute('data-sticky-id') : null,
        jumped: jumped,
        initial: s0, afterFirstClick: s1, afterSecondClick: s2
      }));
    } catch (e) { out.push(JSON.stringify({ kind: 'sticky-click-error', message: String((e && e.message) || e) })); } }
    // 反向：点**记录本体**的三角，卡片要跟着折（toggle 不冒泡，
    // 客户端是逐节点挂的监听 —— 这一档就是为了证明那条监听真的挂上了）。
    if (stickyHostEl2 && location.hash.indexOf('stickyrecordclick') >= 0) { try {
      var recIds = NS.transcriptView.ordered();
      var recUser = null;
      for (var ri = 0; ri < recIds.length; ri++) {
        var re = NS.transcriptView.entry(recIds[ri]);
        if (re && re.kind === 'user' && NS.transcriptView.node(re.id).querySelector('.fold-caret')) { recUser = re; break; }
      }
      var recN = recUser ? NS.transcriptView.node(recUser.id) : null;
      var recCaret = recN ? recN.querySelector('.fold-caret') : null;
      var recBefore = recN && recN.querySelector('details') ? recN.querySelector('details').open : null;
      if (recCaret && recCaret.click) { recCaret.click(); }
      var recAfter = recN && recN.querySelector('details') ? recN.querySelector('details').open : null;
      var cardNow = recUser ? document.getElementById('stickyUser').querySelector('[data-sticky-id="' + recUser.id + '"]') : null;
      var cardDet = cardNow ? cardNow.querySelector('details') : null;
      out.push(JSON.stringify({
        kind: 'sticky-record-click',
        recordId: recUser ? recUser.id : null,
        caretFound: !!recCaret,
        recordBefore: recBefore, recordAfter: recAfter,
        cardFound: !!cardNow,
        cardOpen: cardDet ? cardDet.open : null
      }));
    } catch (e) { out.push(JSON.stringify({ kind: 'sticky-record-click-error', message: String((e && e.message) || e) })); } }
    var stickyHost = document.getElementById('stickyUser');
    if (stickyHost) {
      // 卡堆：**逐张**量几何（子节点顺序 = 从旧到新）。判定靠这些数字，不靠
      // 肉眼。坐标统一用"host 空间"（y=0 就是滚动口顶边）：用户消息的自然位置 = offsetTop -
      // scrollTop（与客户端同一条算式），卡片则是 rect.top - hostRect.top。
      var sRect = stickyHost.getBoundingClientRect();
      var userTops = [];
      (function () {
        var ids = NS.transcriptView.ordered();
        for (var k = 0; k < ids.length; k++) {
          var e = NS.transcriptView.entry(ids[k]);
          if (!e || e.kind !== 'user') { continue; }
          var n = NS.transcriptView.node(e.id);
          if (!n) { continue; }
          userTops.push({ id: e.id, top: Math.round(n.offsetTop - messages.scrollTop) });
        }
      })();
      var cardEls = stickyHost.querySelectorAll('.sticky-card');
      var cardsInfo = [];
      for (var ci = 0; ci < cardEls.length; ci++) {
        var cr = cardEls[ci].getBoundingClientRect();
        var cTop = Math.round(cr.top - sRect.top);
        var cBottom = Math.round(cr.bottom - sRect.top);
        // 下一条用户消息的顶边就是用户说的那条"判定线"：被顶出去的卡片底边应当压在它上面。
        var nextTop = null;
        for (var ui = 0; ui < userTops.length; ui++) {
          if (userTops[ui].top >= cTop) { nextTop = userTops[ui].top; break; }
        }
        cardsInfo.push({
          id: cardEls[ci].getAttribute('data-sticky-id'),
          top: cTop, bottom: cBottom, h: Math.round(cr.height),
          visible: Math.max(0, Math.round(Math.min(cr.bottom, sRect.bottom) - Math.max(cr.top, sRect.top))),
          nextUserTop: nextTop,
          contact: nextTop === null ? null : Math.abs(cBottom - nextTop) <= 1
        });
      }
      var hostStyle = getComputedStyle(stickyHost);
      out.push(JSON.stringify({
        kind: 'sticky',
        hidden: !!stickyHost.hidden,
        hostTop: Math.round(sRect.top), hostH: Math.round(sRect.height),
        padTop: hostStyle.paddingTop,
        // maxHeight 必须是 none（172 去掉了 40% —— 它会裁掉最下面、也就是**最新**的那张卡）。
        maxHeight: hostStyle.maxHeight, overflowY: hostStyle.overflowY,
        cards: cardsInfo,
        dbgScrollTop: Math.round(messages.scrollTop),
        dbgScrollHeight: messages.scrollHeight, dbgClientHeight: messages.clientHeight,
        dbgUsers: userTops,
        text: String(stickyHost.textContent || '').slice(0, 40)
      }));
    }
    var permDrawerEl = document.getElementById('permDrawer');
    if (permDrawerEl) {
      var pdRect = permDrawerEl.getBoundingClientRect();
      var elicEl = document.getElementById('elicDrawer');
      var elicRect = elicEl && !elicEl.hidden ? elicEl.getBoundingClientRect() : null;
      var bodyStyle = getComputedStyle(document.body);
      var composerEl = document.querySelector('.composer-card') || document.querySelector('.composer');
      var cardRect = composerEl ? composerEl.getBoundingClientRect() : null;
      var pdButtons = permDrawerEl.querySelectorAll('.perm-btn');
      var buttonsInDrawer = pdButtons.length > 0;
      for (var pbi = 0; pbi < pdButtons.length; pbi++) {
        var pbr = pdButtons[pbi].getBoundingClientRect();
        if (pbr.top < pdRect.top - 1 || pbr.bottom > pdRect.bottom + 1 || pbr.bottom > window.innerHeight) {
          buttonsInDrawer = false;
        }
      }
      out.push(JSON.stringify({
        kind: 'perm-drawer',
        hidden: !!permDrawerEl.hidden,
        drawerH: Math.round(pdRect.height),
        buttonsInDrawer: buttonsInDrawer,
        permH: bodyStyle.getPropertyValue('--vac-perm-h').trim(),
        elicH: bodyStyle.getPropertyValue('--vac-elic-h').trim(),
        // 抽屉下沿到输入卡上沿的距离：没有表单时应当就是 0（贴住）。
        gapToComposer: cardRect ? Math.round(cardRect.top - pdRect.bottom) : null,
        // 有表单时：权限的下沿应当等于表单的上沿（堆叠，不相交）。
        gapToElic: elicRect ? Math.round(elicRect.top - pdRect.bottom) : null,
        overlapsElic: elicRect ? pdRect.bottom > elicRect.top + 1 : null,
        buttons: permDrawerEl.querySelectorAll('.perm-btn').length,
        recordRow: !!document.querySelector('.perm-pending-row')
      }));
    }
    var elicDrawerProbe = document.getElementById('elicDrawer');
    if (elicDrawerProbe && !elicDrawerProbe.hidden) {
      var edRect = elicDrawerProbe.getBoundingClientRect();
      var edActions = elicDrawerProbe.querySelector('.elic-actions');
      var edActRect = edActions ? edActions.getBoundingClientRect() : null;
      out.push(JSON.stringify({
        kind: 'elic-drawer',
        drawerH: Math.round(edRect.height),
        actionsVisible: !!edActRect && edActRect.top >= 0
          && edActRect.bottom <= window.innerHeight + 1
          && edActRect.top >= edRect.top - 1 && edActRect.bottom <= edRect.bottom + 1
      }));
    }
    var popEl = document.getElementById('popover');
    if (popEl && !popEl.hidden) {
      var popRect = popEl.getBoundingClientRect();
      var popActions = popEl.querySelector('.popover-actions');
      var popActRect = popActions ? popActions.getBoundingClientRect() : null;
      var popMsg = popEl.querySelector('.popover-message');
      out.push(JSON.stringify({
        kind: 'popover',
        popH: Math.round(popRect.height),
        withinViewport: popRect.top >= 0 && popRect.bottom <= window.innerHeight + 1,
        actionsVisible: !!popActRect && popActRect.top >= 0
          && popActRect.bottom <= window.innerHeight + 1
          && popActRect.bottom <= popRect.bottom + 1,
        messageScrolls: !!popMsg && popMsg.scrollHeight > popMsg.clientHeight + 1
      }));
    }
    var segs = messages.querySelectorAll('.tool-seg');
    for (var s2 = 0; s2 < segs.length; s2++) {
      var seg = segs[s2];
      var label = seg.querySelector('.tool-seg-label');
      var kids = [];
      for (var c = 0; c < seg.childNodes.length; c++) {
        var n = seg.childNodes[c];
        if (n.nodeType === 1 && !(n.className || '').indexOf('tool-seg-label') === 0) { }
        if (n.nodeType === 1) { kids.push(n); }
      }
      var content = null;
      for (var k = 0; k < kids.length; k++) { if ((kids[k].className || '').indexOf('tool-seg-label') !== 0) { content = kids[k]; break; } }
      var inner = content ? content.querySelector('pre, code, span') || content : null;
      out.push(JSON.stringify({
        seg: (seg.className || ''),
        labelLeft: label ? Math.round(label.getBoundingClientRect().left) : null,
        contentLeft: content ? Math.round(content.getBoundingClientRect().left) : null,
        contentPadLeft: content ? getComputedStyle(content).paddingLeft : null,
        innerTag: inner ? inner.tagName : null,
        innerLeft: inner ? Math.round(inner.getBoundingClientRect().left) : null,
        innerPadLeft: inner ? getComputedStyle(inner).paddingLeft : null,
        innerMarginLeft: inner ? getComputedStyle(inner).marginLeft : null,
      }));
    }
    // 状态卡的实测几何。卡片是这次改动里唯一需要"量而不是推"的东西：
    // 居中是否真的居中、窄侧边栏下会不会被裁顶（pitfall #31）。
    var card = document.getElementById('stateCard');
    var area = document.getElementById('messageArea');
    if (card && area) {
      var cr = card.getBoundingClientRect();
      var ar = area.getBoundingClientRect();
      out.push(JSON.stringify({
        card: 'geometry',
        innerW: window.innerWidth,
        areaW: Math.round(ar.width), areaH: Math.round(ar.height),
        cardW: Math.round(cr.width), cardH: Math.round(cr.height),
        dx: Math.round((cr.left + cr.width / 2) - (ar.left + ar.width / 2)),
        dy: Math.round((cr.top + cr.height / 2) - (ar.top + ar.height / 2)),
        clippedTop: cr.top < ar.top - 0.5,
        clippedBottom: cr.bottom > ar.bottom + 0.5,
        cardOverflow: getComputedStyle(card).overflow,
        areaScrollH: area.scrollHeight, areaClientH: area.clientHeight,
      }));
    }
    // [CUSTOM-20260930-136 / 138] 底部栏与消息列的实测几何。主验收数字是
    // **dxCardVsCol**（输入卡片中心 − 消息列中心，期望 0）与 **dxAsideVsOutline**（预留功能区
    // 左边界 − 钉住的大纲栏左边界，期望 0 —— 也就是用户要的那根竖线究竟有没有对齐）。
    // 这类偏差肉眼根本看不出来（差 8px 就足以让线"看着歪了"却说不上来），量一次就知道。
    // 配套看：dxCardVsPanel 未钉住时应为 −A/2（A = 预留区宽，那是有意为之）；
    // dxRailVsCol 应恒为 0（引导条与内容左缘同一条线 —— 靠"搬进列"而不是靠算式，见
    // CUSTOM-20260930-132）。
    var colEl = document.querySelector('.messages-column');
    var cardEl = document.querySelector('.composer-card');
    var asideEl = document.querySelector('.composer-aside');
    var sideEl = document.getElementById('outlineSidebar');
    var jumpEl = document.getElementById('jumpToLatest');
    var railEl = document.getElementById('rail');
    var inputEl2 = document.getElementById('promptInput');
    var slashEl = document.getElementById('slashPopup');
    function midOf(el) { var r = el.getBoundingClientRect(); return r.left + r.width / 2; }
    // 表单抽屉的实测几何：抽屉与输入卡是否同宽同中线、下拉菜单落在
    // 按钮的哪一侧（"菜单把问题盖住了"这种事只能量，pitfall #31 —— 我一开始就是靠推断，
    // 连试了两版规则都没生效）。
    (function () {
      var elicDrawerEl = document.getElementById('elicDrawer');
      if (!elicDrawerEl || elicDrawerEl.hidden) { return; }
      var dRect = elicDrawerEl.getBoundingClientRect();
      var btnEl = document.querySelector('.elic-select-btn');
      var menuEl2 = document.querySelector('.elic-menu');
      var composerEl3 = document.getElementById('composer');
      var cRect3 = composerEl3 ? composerEl3.getBoundingClientRect() : null;
      var bRect = btnEl ? btnEl.getBoundingClientRect() : null;
      var mRect = menuEl2 ? menuEl2.getBoundingClientRect() : null;
      var innerEl = document.querySelector('.composer-inner');
      out.push(JSON.stringify({
        kind: 'elicitation',
        innerW: window.innerWidth, innerH: window.innerHeight,
        drawerW: Math.round(dRect.width), drawerCenter: Math.round(midOf(elicDrawerEl)),
        // 验收 1：抽屉中线必须等于输入卡中线（钉住大纲栏时最容易露馅 —— 差 asideW/2）。
        cardCenter: innerEl ? Math.round(midOf(innerEl)) : null,
        asideVar: getComputedStyle(document.body).getPropertyValue('--vac-aside-w').trim(),
        drawerTop: Math.round(dRect.top), drawerBottom: Math.round(dRect.bottom),
        composerTop: cRect3 ? Math.round(cRect3.top) : null,
        btnBottom: bRect ? Math.round(bRect.bottom) : null,
        // 单选改平铺后不再有下拉菜单；这两项改读"自拟框的落点"：
        // 没选时应当 hidden，选了一行之后应当落在**那一行**里（用户规则 2）。
        progress: document.querySelector('.elic-progress')
          ? document.querySelector('.elic-progress').textContent : null,
        // Submit 的门禁：多题时**第一页必须禁用、最后一页才可点**。
        // 探针临时把 tab 切一圈再切回来（同 136 的先例：为了量到真实状态，允许摆一下 DOM），
        // 因为"只看当前这一档"永远量不出另一半。
        submitGating: (function () {
          var submit = document.querySelector('.elic-submit');
          var tabs = document.querySelectorAll('.elic-tab');
          if (!submit) { return null; }
          if (tabs.length <= 1) { return { tabs: tabs.length, singleEnabled: submit.disabled === false }; }
          var current = 0;
          for (var i = 0; i < tabs.length; i++) {
            if (tabs[i].getAttribute('aria-selected') === 'true') { current = i; }
          }
          NS.elicitationView.selectTab(0);
          var firstDisabled = document.querySelector('.elic-submit').disabled;
          NS.elicitationView.selectTab(tabs.length - 1);
          var lastDisabled = document.querySelector('.elic-submit').disabled;
          NS.elicitationView.selectTab(current);
          return {
            tabs: tabs.length, firstTabDisabled: firstDisabled,
            lastTabDisabled: lastDisabled, restoredTab: current
          };
        })(),
        customHidden: document.querySelector('.elic-custom') ? document.querySelector('.elic-custom').hidden : null,
        customInPickedRow: (function () {
          var rows = document.querySelectorAll('.elic-option-row');
          for (var i = 0; i < rows.length; i++) {
            var radio = rows[i].querySelector('input');
            if (radio && radio.checked) { return rows[i].contains(document.querySelector('.elic-custom')); }
          }
          return null;
        })(),
        // 让位：消息区的底部留白必须把抽屉的高度也加进去（--vac-elic-h），否则最后一条记录
        // 会被抽屉压住 —— 同 144 对输入卡做的那件事。
        // 收起态必须**保留完整 tab 条**（用户要求）：每一题的标题与圆点
        // 状态都要在，藏起来的只有正文与操作栏。这两项是 CSS 的 display，桩 DOM 量不到 —— 只能在这量。
        tabsDisplay: (function () {
          var t = document.querySelector('.elic-tabs');
          return t ? getComputedStyle(t).display : null;
        })(),
        panesDisplay: (function () {
          var p = document.querySelector('.elic-panes');
          return p ? getComputedStyle(p).display : null;
        })(),
        tabSummary: (function () {
          var out = [];
          var tabs = document.querySelectorAll('.elic-tab');
          for (var ti = 0; ti < tabs.length; ti++) {
            var dot = tabs[ti].querySelector('.elic-tab-dot');
            var text = tabs[ti].querySelector('.elic-tab-text');
            out.push({
              title: text ? text.textContent : null,
              hasDot: !!dot,
              answered: tabs[ti].className.indexOf('answered') >= 0
            });
          }
          return out;
        })(),
        elicVar: document.body ? document.body.style.getPropertyValue('--vac-elic-h') : null,
        messagesPadBottom: document.getElementById('messages')
          ? getComputedStyle(document.getElementById('messages')).paddingBottom : null,
      }));
    })();
    // rail 与 jump-latest 在预览里通常都是 hidden 的（rail 由 transcriptView 的标记驱动、
    // jump-latest 由滚动位置驱动，而 hydrate 不会通知它们）。量位置之前先临时显示一下：
    // hidden 只决定"显不显示"，位置完全由 CSS（left:0 / left:50%）与**定位祖先**决定，
    // 所以这样量到的 left 与真面板一致 —— 而 display:none 的元素 rect 全为 0，不这么做
    // 根本量不到它们（本次改动的两处 DOM 搬迁就靠这两个读数验收）。
    var wasHidden = [];
    if (railEl && railEl.hidden) { railEl.hidden = false; wasHidden.push(railEl); }
    if (jumpEl && jumpEl.hidden) { jumpEl.hidden = false; wasHidden.push(jumpEl); }
    if (colEl && cardEl) {
      var colRect = colEl.getBoundingClientRect();
      var cardRect = cardEl.getBoundingClientRect();
      out.push(JSON.stringify({
        // 停止确认条：它的高度必须进 --vac-composer-h（消息让位）。
        bodyPhase: (document.body && document.body.getAttribute) ? document.body.getAttribute('data-phase') : null,
        composerDisplay: (function () {
          var el = document.getElementById('composer');
          return el ? getComputedStyle(el).display : null;
        })(),
        composerTop: (function () {
          var el = document.getElementById('composer');
          return el ? Math.round(el.getBoundingClientRect().top) : null;
        })(),
        composerBottom: (function () {
          var el = document.getElementById('composer');
          return el ? Math.round(el.getBoundingClientRect().bottom) : null;
        })(),
        stopConfirmHidden: (function () {
          var el = document.getElementById('stopConfirm');
          return el ? el.hidden : null;
        })(),
        stopConfirmH: (function () {
          var el = document.getElementById('stopConfirm');
          return el && !el.hidden ? Math.round(el.getBoundingClientRect().height) : 0;
        })(),
        kind: 'composer',
        innerW: window.innerWidth,
        colW: Math.round(colRect.width), colLeft: Math.round(colRect.left),
        colCenter: Math.round(midOf(colEl)),
        cardW: Math.round(cardRect.width), cardLeft: Math.round(cardRect.left),
        cardCenter: Math.round(midOf(cardEl)),
        dxCardVsCol: Math.round(midOf(cardEl) - midOf(colEl)),
        dxCardVsPanel: Math.round(midOf(cardEl) - window.innerWidth / 2),
        sidebarW: sideEl ? Math.round(sideEl.getBoundingClientRect().width) : null,
        sidebarHidden: sideEl ? !!sideEl.hidden : null,
        // 预留功能区：它的左边界（= 那根竖线）要与钉住的大纲栏左边界
        // 落在同一条竖线上 —— dxAsideVsOutline 就是这条要求的读数（期望 0）。
        asideW: asideEl ? Math.round(asideEl.getBoundingClientRect().width) : null,
        asideLeft: asideEl ? Math.round(asideEl.getBoundingClientRect().left) : null,
        dxAsideVsOutline: (asideEl && sideEl && !sideEl.hidden)
          ? Math.round(asideEl.getBoundingClientRect().left - sideEl.getBoundingClientRect().left) : null,
        asideVar: document.body.style.getPropertyValue
          ? (document.body.style.getPropertyValue('--vac-aside-w') || '(unset)') : '(no setProperty)',
        jumpHidden: jumpEl ? !!jumpEl.hidden : null,
        jumpCenter: jumpEl ? Math.round(midOf(jumpEl)) : null,
        dxJumpVsCol: jumpEl ? Math.round(midOf(jumpEl) - midOf(colEl)) : null,
        railParent: railEl && railEl.parentElement
          ? (railEl.parentElement.className || railEl.parentElement.id) : null,
        railLeft: railEl ? Math.round(railEl.getBoundingClientRect().left) : null,
        railW: railEl ? Math.round(railEl.getBoundingClientRect().width) : null,
        dxRailVsCol: railEl ? Math.round(railEl.getBoundingClientRect().left - colRect.left) : null,
        forcedVisible: wasHidden.length > 0,
        inputH: inputEl2 ? Math.round(inputEl2.getBoundingClientRect().height) : null,
        inputMaxH: inputEl2 ? getComputedStyle(inputEl2).maxHeight : null,
        cardRadius: getComputedStyle(cardEl).borderRadius,
        cardOverflow: getComputedStyle(cardEl).overflow,
        cardFocusWithin: cardEl.matches(':focus-within'),
        cardBorderColor: getComputedStyle(cardEl).borderTopColor,
        focusBorder: getComputedStyle(document.documentElement)
          .getPropertyValue('--vscode-focusBorder').trim(),
        slashW: (slashEl && !slashEl.hidden) ? Math.round(slashEl.getBoundingClientRect().width) : null,
        // ⚠️ --hide-scrollbars（见 shoot）会让这一项恒为 0，与真面板不符 —— 别拿无头截图的
        // 这个读数下结论，要看滚动条就单独去掉那个 flag 再跑一次。
        messagesOverflowX: messages.scrollWidth - messages.clientWidth,
      }));
    }
    for (var wh = 0; wh < wasHidden.length; wh++) { wasHidden[wh].hidden = true; }
    var barEl = document.querySelector('.composer-bar');
    if (barEl) {
      var barRect = barEl.getBoundingClientRect();
      var barBtns = barEl.querySelectorAll('.picker-btn, .agent-map-btn, .send-stop, .context-meter');
      var barHeights = [];
      var barRows = [];
      var barOverflow = false;
      for (var bi = 0; bi < barBtns.length; bi++) {
        var br = barBtns[bi].getBoundingClientRect();
        if (br.width === 0 && br.height === 0) { continue; }
        var bh = Math.round(br.height);
        if (barHeights.indexOf(bh) < 0) { barHeights.push(bh); }
        var brTop = Math.round(br.top);
        if (barRows.indexOf(brTop) < 0) { barRows.push(brTop); }
        if (br.right > barRect.right + 1 || br.left < barRect.left - 1) { barOverflow = true; }
      }
      var agentBtnEl = document.getElementById('agentMapBtn');
      out.push(JSON.stringify({
        kind: 'composer-bar',
        barH: Math.round(barRect.height),
        barW: Math.round(barRect.width),
        buttonHeights: barHeights,
        rows: barRows.length,
        overflow: barOverflow,
        agentHidden: agentBtnEl ? !!agentBtnEl.hidden : null,
        agentText: agentBtnEl ? String(agentBtnEl.textContent || '') : null,
        agentTitle: agentBtnEl ? agentBtnEl.title : null,
        agentClass: agentBtnEl ? agentBtnEl.className : null,
        subagentText: (function () {
          var sub = barEl.querySelector('.picker[data-category="subagent"] .picker-btn');
          return sub ? String(sub.textContent || '') : null;
        })(),
      }));
    }
    // 真悬浮：底栏是绝对定位，消息区要靠 padding-bottom 给它让位。
    // 判据是"滚到底时最后一条记录底边到面板底边的距离"（lastGap）≥ 底栏高度 ——
    // 小于就会被输入卡压住（而且是滚不动的那种压）。
    var composerEl2 = document.getElementById('composer');
    if (composerEl2) {
      var kidEls = messages.children;
      var lastGap = null;
      if (kidEls.length) {
        var lr = kidEls[kidEls.length - 1].getBoundingClientRect();
        lastGap = Math.round(messages.getBoundingClientRect().bottom - lr.bottom);
      }
      out.push(JSON.stringify({
        kind: 'layout',
        composerPosition: getComputedStyle(composerEl2).position,
        // 未连接时应当是 'none'（整块消失）。
        composerDisplay: getComputedStyle(composerEl2).display,
        composerBg: getComputedStyle(composerEl2).backgroundColor,
        composerH: composerEl2.offsetHeight,
        composerVar: document.body.style.getPropertyValue
          ? (document.body.style.getPropertyValue('--vac-composer-h') || '(unset)') : '(no setProperty)',
        messagesPadBottom: getComputedStyle(messages).paddingBottom,
        // 贴底时应当含 pin-bottom —— 它是那段留白的开关。
        messagesClasses: messages.className,
        lastGap: lastGap,
        // 诊断三件套：滚到底之后最后一次布局的实际数字（lastGap 为负时用它们定位原因）。
        messagesScrollTop: messages.scrollTop,
        messagesScrollH: messages.scrollHeight,
        messagesClientH: messages.clientHeight,
        messagesRectBottom: Math.round(messages.getBoundingClientRect().bottom),
        lastRectBottom: kidEls.length
          ? Math.round(kidEls[kidEls.length - 1].getBoundingClientRect().bottom) : null,
        jumpBottom: getComputedStyle(document.getElementById('jumpToLatest')).bottom,
      }));
    }
    // 目录过滤菜单：drawerOverflowY 应当是 visible（修好之前是 auto，
    // 会把 menuOverhang 那一段裁掉）；menuH 应当接近它自己的 max-height（260px）而不是几行。
    // 大纲侧栏的滚动：滚到底时最后一条应当落在侧栏可视区内
    // （overflowBeyondSidebar > 0 就说明它被挤到侧栏外面、被裁掉了）。
    var sideListEl = document.querySelector('.outline-sidebar .outline-list');
    var sidebarEl = document.getElementById('outlineSidebar');
    if (sideListEl && sidebarEl && !sidebarEl.hidden) {
      var sideItems = sideListEl.children;
      var lastSideItem = sideItems.length ? sideItems[sideItems.length - 1] : null;
      var sidebarRect = sidebarEl.getBoundingClientRect();
      out.push(JSON.stringify({
        kind: 'outline-scroll',
        listClientH: sideListEl.clientHeight,
        listScrollH: sideListEl.scrollHeight,
        listScrollTop: sideListEl.scrollTop,
        sidebarH: Math.round(sidebarRect.height),
        sidebarBottom: Math.round(sidebarRect.bottom),
        lastItemBottom: lastSideItem
          ? Math.round(lastSideItem.getBoundingClientRect().bottom) : null,
        overflowBeyondSidebar: lastSideItem
          ? Math.round(lastSideItem.getBoundingClientRect().bottom - sidebarRect.bottom) : null,
        // **最直接的遮挡判据**：在大纲最后一条的底边中点取样，看最上层元素是谁。
        // 被底栏盖住时这里返回的是 composer / composer-inner 之类，而不是 outline-item。
        topElementAtLastItem: (function () {
          if (!lastSideItem || !document.elementFromPoint) { return null; }
          var r = lastSideItem.getBoundingClientRect();
          var el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.bottom - 3));
          return el ? String(el.className || el.tagName) : null;
        })(),
        panelBottom: window.innerHeight,
      }));
    }
    // [CUSTOM-20260930-145 / 146] Times 的读数。146 起**只有工具卡**的时刻是可见的
    // （普通记录的元素还在 DOM 里，但选择器不放它出来），所以先按"可见"过滤再量位置 ——
    // visible 应当等于工具卡的数量，rows 里也只该出现 tool。
    if (messages.classList.contains('show-times')) {
      var stamps = messages.querySelectorAll('.rec-time');
      var rows = [];
      var visibleCount = 0;
      var msgRight = messages.getBoundingClientRect().right;
      for (var si2 = 0; si2 < stamps.length; si2++) {
        var sr = stamps[si2].getBoundingClientRect();
        if (sr.width === 0) { continue; }
        visibleCount++;
        var owner = stamps[si2].closest('[data-kind]') || stamps[si2].parentNode;
        var or2 = owner ? owner.getBoundingClientRect() : null;
        rows.push({
          kind: owner && owner.getAttribute ? owner.getAttribute('data-kind') : null,
          gapRight: Math.round(msgRight - sr.right),
          gapTop: or2 ? Math.round(sr.top - or2.top) : null,
        });
      }
      out.push(JSON.stringify({
        kind: 'times', visible: visibleCount, total: stamps.length, rows: rows,
      }));
    }
    // 空态 header 的几何（#nosessionheader 档）：地址栏该有内容且点不动，
    // 而 Times 该被顶到右边 —— 它原先靠 '.session-title' 的 flex:1 顶，那一格一隐藏整组就滑到左边。
    if (location.hash.indexOf('nosessionheader') >= 0) {
      var headerEl = document.getElementById('sessionHeader');
      var cwdEl = document.getElementById('cwdBtn');
      var timeEl = document.getElementById('timeToggle');
      if (headerEl && cwdEl && timeEl) {
        var hr = headerEl.getBoundingClientRect();
        var tr = timeEl.getBoundingClientRect();
        var cr2 = cwdEl.getBoundingClientRect();
        out.push(JSON.stringify({
          kind: 'header',
          phase: document.body.getAttribute('data-phase'),
          cwdHidden: cwdEl.hidden === true,
          cwdDisabled: cwdEl.disabled === true,
          cwdText: cwdEl.textContent,
          cwdWidth: Math.round(cr2.width),
          timeVisible: tr.width > 0,
          // Times 右缘与 header 右缘之差：应当只剩 header 的右内边距。
          gapRight: Math.round(hr.right - tr.right),
          padRight: Math.round(parseFloat(getComputedStyle(headerEl).paddingRight) || 0),
        }));
      }
    }
    // 地址栏色块 vs 目录抽屉（#cwdmenuprobe，2026-11-23）：左右边缘与宽度必须一致。
    if (location.hash.indexOf('cwdmenuprobe') >= 0) {
      var cwdBlock = document.getElementById('cwdBtn');
      var cwdDrawer = document.getElementById('cwdMenu');
      if (cwdBlock && cwdDrawer) {
        var cbr = cwdBlock.getBoundingClientRect();
        var cdr = cwdDrawer.getBoundingClientRect();
        out.push(JSON.stringify({
          kind: 'cwdmenu',
          hidden: cwdDrawer.hidden === true,
          dxLeft: Math.round(cdr.left - cbr.left),
          dxRight: Math.round(cdr.right - cbr.right),
          blockW: Math.round(cbr.width),
          drawerW: Math.round(cdr.width),
          radius: getComputedStyle(cwdBlock).borderRadius,
        }));
      }
    }
    // 引用栏那一格：#refchip 档下读"开关字形 / tag 文本 / 是否算出可点"。
    if (location.hash.indexOf('refchip') >= 0) {
      var refChip = document.querySelector('.ref-chip');
      var refToggle = document.querySelector('.ref-toggle');
      var refTag = document.querySelector('.ref-tag');
      out.push(JSON.stringify({
        kind: 'refchip',
        present: !!refChip,
        // 原 on=（两态里的"已引用"）随那一态退役 —— 引用栏只剩预选态，
        // 已引用时这格整个不渲染（下面的 refChipAfterAttach 读的就是它）。
        toggle: refToggle ? String(refToggle.textContent) : null,
        label: refTag ? String(refTag.textContent).trim() : null,
        href: refTag ? refTag.getAttribute('data-path') : null,
        barHidden: (function () { var b = document.getElementById('attachments'); return b ? b.hidden === true : null; })(),
        // 开关排在 tag **之后**（用户要求 + 与 × 一致）。
        toggleAfterTag: !!(refChip && refChip.lastChild && String(refChip.lastChild.className || '').indexOf('ref-toggle') >= 0),
        // 开关要在 **chip 里面**（预选态的强调色底 + 虚线由 styleOff 读）。
        toggleInside: !!(refChip && refToggle && refChip.contains && refChip.contains(refToggle)),
        styleOff: readRefStyle(refChip),
        // 探针自己翻一次状态（把这一段标成已引用）再读第二遍：
        // 引用栏那一格应当**整个消失**（重复 tag 的修法 —— 已引用的在附件行里有自己的 chip），
        // 且附件行里那条要带上 </> 图标。两态各一次读数，一次就把整条链看到底。
        refChipAfterAttach: (function () {
          if (!refChip || !NS.composer.setAttachments) { return null; }
          // 区间必须与当前选区一致 —— 同一性 = 路径 + 区间（207），不然这里翻不过去。
          NS.composer.setAttachments([{ path: 'd:/work/src/DemoFile.cs', name: 'x', kind: 'file', lineStart: 12, lineEnd: 40 }]);
          return !!document.querySelector('.ref-chip');
        })(),
        attachmentIconAfterAttach: !!document.querySelector('#attachments .attachment .chip-icon'),
      }));
      function readRefStyle(node) {
        if (!node || !window.getComputedStyle) { return null; }
        var cs = window.getComputedStyle(node);
        return { bg: cs.backgroundColor, border: cs.borderStyle };
      }
    }

    // 文件 chip 的几何：#filechip 档下量"同栏"与"tag 高度"。
    if (location.hash.indexOf('filechip') >= 0) {
      var bubbles = messages.querySelectorAll('.entry-user');
      for (var bi = 0; bi < bubbles.length; bi++) {
        var caret = bubbles[bi].querySelector('.fold-caret');
        var chip = bubbles[bi].querySelector('.chip');
        var img = bubbles[bi].querySelector('.content-image-chip');
        var cRect = caret ? caret.getBoundingClientRect() : null;
        var chipRect = chip ? chip.getBoundingClientRect() : null;
        var imgRect = img ? img.getBoundingClientRect() : null;
        out.push(JSON.stringify({
          kind: 'filechip',
          which: chip ? 'file' : (img ? 'image' : 'none'),
          // 同一行 ⇒ 两个 top 相差不到半个行高；差一整个 tag 高就是"掉到第二行"。
          caretTop: cRect ? Math.round(cRect.top) : null,
          chipTop: chipRect ? Math.round(chipRect.top) : (imgRect ? Math.round(imgRect.top) : null),
          chipH: chipRect ? Math.round(chipRect.height) : (imgRect ? Math.round(imgRect.height) : null),
          hasIcon: !!(chip && chip.querySelector('.chip-icon')),
          // 图标必须在**最前**（appendChild 会把它放到名字后面）。
          iconFirst: !!(chip && chip.firstChild && String(chip.firstChild.className || '').indexOf('chip-icon') >= 0),
          label: chip ? String(chip.textContent || '').trim() : '',
        }));
      }
    }
    var drawerEl3 = document.getElementById('history');
    var filterMenuEl3 = document.getElementById('historyFilterMenu');    if (drawerEl3 && filterMenuEl3) {
      out.push(JSON.stringify({
        kind: 'history-filter',
        drawerH: Math.round(drawerEl3.getBoundingClientRect().height),
        drawerOverflowY: getComputedStyle(drawerEl3).overflowY,
        menuH: Math.round(filterMenuEl3.getBoundingClientRect().height),
        menuScrollH: filterMenuEl3.scrollHeight,
        menuBorderColor: getComputedStyle(filterMenuEl3).borderTopColor,
        menuOverhang: Math.round(filterMenuEl3.getBoundingClientRect().bottom
          - drawerEl3.getBoundingClientRect().bottom),
      }));
    }
    // 复现用户 2026-10-03 报的"消息面板没到底（Jump 还在），可滚动条已经触底、
    // 鼠标再也滚不动"。**只能量不能推**（pitfall #31）：把滚动状态与"内容 / 表单抽屉 / 输入卡"三者的
    // 几何一起读出来。elic 档只 hydrate 了表单本身（滚不动），这里把标准夹具一并具上，才有得滚。
    if (location.hash.indexOf('bottomstuck') >= 0) { try {
      // 标准夹具重复几遍：本档要复现的是"长会话里滚到底"的状态，而 FIXTURES 只有一屏多一点
      // （内容只比视口短 ~96px）——那种状态下"上翻"根本翻不动，量出来的东西没有代表性。
      var longStuck = [];
      for (var repStuck = 0; repStuck < 4; repStuck++) {
        for (var fi = 0; fi < fixtures.length; fi++) {
          var cloned = {};
          for (var fk in fixtures[fi]) { if (Object.prototype.hasOwnProperty.call(fixtures[fi], fk)) { cloned[fk] = fixtures[fi][fk]; } }
          cloned.id = fixtures[fi].id + '-r' + repStuck;
          longStuck.push(cloned);
        }
      }
      NS.transcriptView.hydrate({
        sessionId: SESSION,
        entries: longStuck.concat([{ id: 'preview-elic', kind: 'elicitation', at: Date.now(), elicitation: elicState }])
      });
      NS.elicitationView.setSession(SESSION);
      NS.elicitationView.sync();
      // 真滚到底（值变了 ⇒ 浏览器异步派发 scroll），再手动派发一次让 onScroll 在同一同步块里跑完。
      messages.scrollTop = messages.scrollHeight;
      messages.dispatchEvent(new Event('scroll'));
      function measureStuck(tag) {
        var padStuck = parseFloat(getComputedStyle(messages).paddingBottom) || 0;
      var maxStuck = messages.scrollHeight - messages.clientHeight;
      var jumpStuck = document.getElementById('jumpToLatest');
      var drawerStuck = document.getElementById('elicDrawer');
      var dRectStuck = (drawerStuck && !drawerStuck.hidden) ? drawerStuck.getBoundingClientRect() : null;
      var compStuck = document.getElementById('composer');
      var cRectStuck = compStuck ? compStuck.getBoundingClientRect() : null;
      var orderStuck = NS.transcriptView.ordered() || [];
      var lastStuck = orderStuck.length ? NS.transcriptView.node(orderStuck[orderStuck.length - 1]) : null;
      var lRectStuck = lastStuck ? lastStuck.getBoundingClientRect() : null;
      out.push(JSON.stringify({
        kind: 'bottom-stuck-' + tag,
        scrollTop: Math.round(messages.scrollTop), max: Math.round(maxStuck),
        atMax: Math.abs(messages.scrollTop - maxStuck) < 1,
        padBottom: Math.round(padStuck),
        distance: Math.round(messages.scrollHeight - padStuck - messages.scrollTop - messages.clientHeight),
        pinned: NS.scroll.isPinned(),
        jumpHidden: jumpStuck ? jumpStuck.hidden : null,
        composerH: cRectStuck ? Math.round(cRectStuck.height) : -1,
        composerTop: cRectStuck ? Math.round(cRectStuck.top) : null,
        drawerH: dRectStuck ? Math.round(dRectStuck.height) : 0,
        drawerOffsetH: drawerStuck ? drawerStuck.offsetHeight : -1,
        drawerTop: dRectStuck ? Math.round(dRectStuck.top) : null,
        lastRecordBottom: lRectStuck ? Math.round(lRectStuck.bottom) : null,
        coveredByComposer: (lRectStuck && cRectStuck) ? lRectStuck.bottom > cRectStuck.top : null,
        coveredByDrawer: (lRectStuck && dRectStuck) ? lRectStuck.bottom > dRectStuck.top : null,
        elicVar: (document.body.style.getPropertyValue('--vac-elic-h') || '').trim(),
        composerVar: (document.body.style.getPropertyValue('--vac-composer-h') || '').trim(),
      }));
      }
      // ⚠️ 预览驱动**默认不接** scroll.ts（见本文件里 'onScroll 没绑上' 那条注释）——那会让
      // pinned / jumpHidden 两列恒为初值，读出来是假数据。本档要验的正是"几何变了之后视口判定
      // 有没有重算"，所以这里显式接上真监听。
      NS.scroll.init(messages, document.getElementById('jumpToLatest'));
      // 变高方向：基线先切到**较矮**的那一题，迁移时切回较高的一题 ⇒ 抽屉长高。
      if (location.hash.indexOf('tallgrow') >= 0) { NS.elicitationView.selectTab(1); }
      var padStuck0 = parseFloat(getComputedStyle(messages).paddingBottom) || 0;
      measureStuck('base');
      // 迁移：先上翻一点（Jump 出现、pinned=false），再让抽屉长高（换到更高的那一题）。
      // 这两步在真机上都不会产生 scroll 事件 —— 正是"Jump 还在、内容却被盖住"的嫌疑路径。
      // pullup：上翻到**留白之外**（真的 un-pin，Jump 出现）——"在看历史的人"那种状态。
      if (location.hash.indexOf('pullup') >= 0) {
        messages.scrollTop = Math.max(0, messages.scrollTop - (padStuck0 + 120));
        messages.dispatchEvent(new Event('scroll'));
      }
      if (location.hash.indexOf('growdrawer') >= 0) {
        NS.elicitationView.selectTab(1);
      }
      if (location.hash.indexOf('tallgrow') >= 0) {
        NS.elicitationView.selectTab(0);
      }
      measureStuck('after');
    } catch (e) { out.push(JSON.stringify({ kind: 'bottom-stuck-error', message: String((e && e.message) || e) })); } }
    // 长会话里"点一次折叠"的代价。
    // 量的是**布局读取次数**（确定性，不受 --virtual-time 影响）与两帧内的毫秒数：
    // 改前 rail.measure 边读边写（读一次 rect → 写一次 dot.top），每次写都让下一次读强制重排
    // ⇒ O(n) 次强制布局；改后只读一遍再只写一遍 ⇒ O(n) 次读、一次重排。
    // 计数口是三个（rect / offsetTop / offsetHeight），页面里别的模块也会读 —— 所以看的是
    // **同一个操作在改前/改后两次运行里的差**，不是绝对值。
    // 正文里的本地文件链接：**整条链**走一遍。
    //
    // 为什么要真浏览器：宿主侧（markdown.ts 写出 data-path）与客户端（点击委托发 openFile）
    // 各自都有单元测试，中间那一跳**只在真 webview 里存在** —— 宿主 HTML 要经过客户端的
    // sanitize()（真 DOMParser + 属性白名单）才会变成 DOM，而白名单正是"没列进去的属性
    // 静默消失"的地方。两端各证一遍 != 整条链通了（pitfalls #43）。
    // 输入用的是宿主 SafeMarkdown 的真实产物（buildHtml 现算的），不是手写近似。
    // ⚠️ 本模板体里**不能出现反引号**（pitfalls #11）：注释里也别写，用 sanitize() 这种写法。
    if (location.hash.indexOf('linkclick') >= 0) { try {
      var sent = [];
      var realPost = NS.bridge.post;
      // 只在桥的出口拦一道。这里**看不到 sessionId**：本页没有走过 boot 消息，boot 的
      // currentSessionId 是 null（postForSession 只在有聚焦会话时才补写）—— 这一档量的是
      // "点击有没有落到 openFile 这条通道上"，补写那一步由 boot 自己的路径负责。
      NS.bridge.post = function (m) { sent.push(m); return realPost(m); };
      NS.transcriptView.hydrate({ sessionId: SESSION, entries: [
        { id: 'link1', kind: 'assistant', at: Date.now(), streaming: false,
          text: '[GOAL.md:74](GOAL.md:74)', html: window.__vacLinkHtml }
      ]});
      var anchor = messages.querySelector('a[data-path]');
      var inert = messages.querySelector('.link-blocked');
      // boot 的 init 挂在 DOMContentLoaded 上，而驱动脚本在**解析期**就跑（文件末尾的
      // <script>）—— 那一刻委托还没装上。rail / composer 两个档也是这么各自补一次的。
      if (anchor) { NS.links.installDelegatedHandlers(document.body); }
      if (anchor) {
        // 真点击（冒泡 + 可取消），走的是 boot 装在 document.body 上的那条委托。
        anchor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
      out.push(JSON.stringify({
        kind: 'link-click',
        anchorFound: !!anchor,
        dataPath: anchor ? anchor.getAttribute('data-path') : null,
        dataLine: anchor ? anchor.getAttribute('data-line') : null,
        inertSpans: inert ? 1 : 0,
        sent: sent,
      }));
    } catch (e) { out.push(JSON.stringify({ kind: 'link-click-error', message: String((e && e.message) || e) })); } }
    // 表单里打字时**焦点会不会掉**。
    //
    // 用户报："在附加内容输入框（以及 Other 里的自定义输入框）输入内容时，每输入一个字符就
    // 失去焦点"。这是一个**浏览器行为**的断言（移动一个已聚焦的节点会不会让它失焦），按本仓库
    // 的规矩只能量不能推（pitfall #31）。做法完全照用户的操作：选中一行 → 点进那个框 → 派发
    // 一次真的 'input' 事件（打字就是它）→ 看 document.activeElement 还是不是那个框。
    if (location.hash.indexOf('elicfocus') >= 0) { try {
      // 计一次"这个宿主被 appendChild 了几次"：只有计数 > 0 才谈得上"是不是搬动弄丢了焦点"。
      function spyAppend(node) {
        var host = node && node.parentNode;
        if (!host) { return { moves: 0 }; }
        if (!host.__vacAppendCount) {
          var original = host.appendChild.bind(host);
          host.__vacAppendCount = 0;
          host.appendChild = function (child) { host.__vacAppendCount += 1; return original(child); };
        }
        return host;
      }
      function probeFocus(label, find, pick) {
        var result = { label: label, found: false, moves: 0, focusedBefore: null, focusedAfter: null, note: null };
        if (pick) { pick(); }
        var input = find();
        if (!input) { result.note = 'no input'; return result; }
        result.found = true;
        input.focus();
        result.focusedBefore = document.activeElement === input;
        var host = spyAppend(input);
        var chainBefore = [];
        for (var n = input; n; n = n.parentNode) { chainBefore.push(n); }
        // 先直接量**那条浏览器原语**：把已聚焦节点的祖先重新
        // appendChild 到**同一个**父级，焦点还在吗？appendChild 的语义是"先摘下来再插回去"，
        // 而"摘下来"正是会触发失焦的那一步 —— 这一格是"是不是搬动造成的"的判据本身，
        // 不靠推理（pitfall #31）。
        var box = input.closest ? input.closest('[data-elic-custom], .elic-note-box') : null;
        if (box && box.parentNode) {
          var keeper = box.parentNode;
          keeper.appendChild(box);          // 同一个父级，纯搬动
          result.focusAfterSameParentMove = document.activeElement === input;
          input.focus();
        }
        // 连打三个字符（每次 input 事件都是用户敲一下键）。
        for (var k = 0; k < 3; k++) {
          input.value += String(k);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        result.moves = host && host.__vacAppendCount ? host.__vacAppendCount : 0;
        result.focusedAfter = document.activeElement === input;
        result.sameChain = (function () {
          var now = []; for (var m = input; m; m = m.parentNode) { now.push(m); }
          return now.length === chainBefore.length;
        })();
        result.activeNow = document.activeElement
          ? String(document.activeElement.tagName + '.' + (document.activeElement.className || '')) : 'none';
        return result;
      }
      var otherResults = probeFocus('other', function () {
        var box = document.querySelector('[data-elic-custom]');
        return box ? box.querySelector('input') : null;
      }, function () {
        var radio = document.querySelector('.elic-field input[type="radio"]');
        if (radio) { radio.checked = true; radio.dispatchEvent(new Event('change', { bubbles: true })); }
      });
      // 多选那一题在第二页：先切过去，它的每行补充框才可能拿到焦点。
      var noteResults = probeFocus('note', function () {
        var box = document.querySelector('.elic-note-box');
        return box ? box.querySelector('input') : null;
      }, function () {
        if (NS.elicitationView.selectTab) { NS.elicitationView.selectTab(1); }
        var noteRow = document.querySelector('.elic-note-box');
        var cb = noteRow && noteRow.parentNode ? noteRow.parentNode.querySelector('input[type="checkbox"]') : null;
        if (cb) { cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); }
      });
      out.push(JSON.stringify({ kind: 'elic-focus', other: otherResults, note: noteResults }));
    } catch (e) { out.push(JSON.stringify({ kind: 'elic-focus-error', message: String((e && e.message) || e) })); } }
    // 圆环外圈那条动画有没有被重建打断。
    //
    // 截图看不出动没动（一帧而已），而无头 Edge 里 prefers-reduced-motion 恒为 true（实测），
    // 那条全局 animation:none!important 会把一切动画摁死 —— 所以本档**量不了动效**，
    // 也不装作量了。能确定量的是它的**成因**：动画会被节点被重建重置。
    // 判据 = 节点身份：调一次 setRunning（流式期间每个 chunk 都会来一次）后，那颗 svg 还是不是同一颗。
    // 修前 sameSvgNode:false（外圈永远停在起点 = 用户报的只剩下面多了一段圆环），修后 true。
    if (location.hash.indexOf('gauge') >= 0) { try {
      var meterEl = document.getElementById('contextMeter');
      var spinBefore = meterEl ? meterEl.querySelector('.gauge-spin') : null;
      var svgBefore = meterEl ? meterEl.querySelector('svg') : null;
      if (NS.composer && NS.composer.setRunning) { NS.composer.setRunning(true); }
      var svgAfter1 = meterEl ? meterEl.querySelector('svg') : null;
      if (NS.composer && NS.composer.setRunning) { NS.composer.setRunning(true); }
      var svgAfter2 = meterEl ? meterEl.querySelector('svg') : null;
      if (NS.composer && NS.composer.setRunning) { NS.composer.setRunning(true); }
      var svgAfter3 = meterEl ? meterEl.querySelector('svg') : null;
      out.push(JSON.stringify({
        kind: 'gauge-rebuild',
        className: meterEl ? String(meterEl.className) : null,
        hasSpin: !!spinBefore,
        sameSpinNode: !!spinBefore && spinBefore === (meterEl ? meterEl.querySelector('.gauge-spin') : null),
        sameSvgNode: !!svgBefore && svgBefore === svgAfter1,
        secondCallKept: !!svgAfter1 && svgAfter1 === svgAfter2,
        thirdCallKept: !!svgAfter2 && svgAfter2 === svgAfter3,
        hiddenBefore: !meterEl || meterEl.hidden,
        reducedMotion: window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)').matches : null,
        meterBox: (meterEl && meterEl.getBoundingClientRect)
          ? Math.round(meterEl.getBoundingClientRect().width) + 'x' + Math.round(meterEl.getBoundingClientRect().height)
          : null,
      }));
    } catch (e) { out.push(JSON.stringify({ kind: 'gauge-rebuild-error', message: String((e && e.message) || e) })); } }
    // 滚动诊断到底会不会打 —— 造两次几何变化（输入卡长高、抽屉/权限变量）
    // 与一次「到底再上翻」，把 console 捕下来看。
    if (location.hash.indexOf('scrolllog') >= 0) { try {
      var logLines = [];
      var nativeWarn3 = console.warn;
      console.warn = function () {
        logLines.push(Array.prototype.slice.call(arguments).join(' '));
        nativeWarn3.apply(console, arguments);
      };
      // ① 输入卡长高（多行 → autoGrow → --vac-composer-h 变化 → noteGeometry）
      var inputEl = document.getElementById('promptInput');
      if (inputEl) {
        inputEl.value = 'a\\nb\\nc\\nd\\ne\\nf';
        inputEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      // ② 滚到底，再上翻一点（user-scroll 两条 + pinned 翻转）
      var msgsEl = document.getElementById('messages');
      if (msgsEl) {
        msgsEl.scrollTop = msgsEl.scrollHeight;
        msgsEl.dispatchEvent(new Event('scroll'));
        if (NS.scroll && NS.scroll.reflowNow) { NS.scroll.reflowNow(); }
        msgsEl.scrollTop = Math.max(0, msgsEl.scrollTop - 300);
        msgsEl.dispatchEvent(new Event('scroll'));
      }
      // ③ 手势落点：在"记录区"与"大纲栏"各按一下（看 press@ 标签对不对）。
      // 隔 800ms 再按：诊断自带 700ms 节流，紧跟在前三条 geom 后面会被合理地压掉。
      window.setTimeout(function () {
        var msgsEl2 = document.getElementById('messages');
        if (msgsEl2) {
          var rect2 = msgsEl2.getBoundingClientRect();
          msgsEl2.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: rect2.left + msgsEl2.clientWidth + 5 }));
        }
        var outlineEl = document.querySelector('.outline-sidebar') || document.getElementById('outline');
        if (outlineEl) { outlineEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); }
      }, 800);
      window.setTimeout(function () {
        var preEl = document.getElementById('probe');
        if (preEl) {
          preEl.textContent += '\\n' + JSON.stringify({ kind: 'scroll-log', count: logLines.length, lines: logLines.slice(0, 10) });
        }
      }, 1200);
    } catch (e) { out.push(JSON.stringify({ kind: 'scroll-log-error', message: String((e && e.message) || e) })); } }
    var pre = document.createElement('pre');
    pre.id = 'probe';
    pre.textContent = out.join('\\n');
    document.body.appendChild(pre);
  }
  document.title = 'records' + location.hash + (failed ? ' (' + failed + ' failed)' : '');
})();
`;
}

function buildHtml() {
  const compiled = loadCompiled();
  // The module ships the <style> / <body> wrappers inline (that is how the webview
  // document is assembled); this page provides its own shell, so they are peeled off.
  const style = compiled.styles().replace(/^<style>/, '').replace(/<\/style>$/, '');
  const markup = compiled.body('view');
  const script = compiled.clientSource();
  const title = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>records</title></head>`;
  // webview API 的替身，**必须放在客户端脚本之前**：`boot.ts` 顶层就有
  // `var vscode = acquireVsCodeApi();`，本脚本以前没提供它 ⇒ boot 模块一加载就抛错 ⇒ `NS.boot`
  // 根本不存在 ⇒ markdown 的请求-回填那条链路**从来没被预览覆盖过**（`flushPending` 里有
  // `if (!hasNS.boot) return;` 的守卫，于是它静默什么都不做）。#bootround 档就靠它做端到端。
  const vscodeStub = '<script>window.acquireVsCodeApi = function () { return {'
    + ' postMessage: function () {}, setState: function () {}, getState: function () { return null; } }; };</script>';
  // 最早的未捕获错误收集器，**必须排在客户端脚本之前**：boot 是在模块
  // 加载时自调用 init 的，它若中途抛错，"注册 message 监听"那一步就永远不会执行 —— 而那正是
  // "请求发出去了、回填却像没发生"的成因之一。driver 里再监听就太晚了。
  const earlyErrors = '<script>window.__vacErrors = [];'
    + ' window.addEventListener("error", function (e) {'
    + ' window.__vacErrors.push(String(e.message || e) + " @" + (e.lineno || 0)); });</script>';
  // #linkclick 档的输入：宿主 SafeMarkdown 对
  // `[GOAL.md:74](GOAL.md:74)` 的真实产物。`<` 转义掉，免得序列化后提前结束脚本标签。
  const linkHtmlScript = '<script>window.__vacLinkHtml = '
    + JSON.stringify(compiled.fileLinkHtml).replace(/</g, '\\u003c') + ';</script>';
  // 工具正文的输入 → 宿主 SafeMarkdown 的真实 HTML。driver 按 text 精确匹配回填；
  // 不在表里的文本仍回落到转义 <pre>（保持既有夹具可用）。
  const toolMarkdownHtml = {};
  for (const entry of FIXTURES) {
    const items = entry.toolView && entry.toolView.items;
    if (!Array.isArray(items)) { continue; }
    for (const item of items) {
      const text = item && item.block && item.block.text;
      if (typeof text === 'string' && text.trim()) {
        toolMarkdownHtml[text] = compiled.renderMarkdown(text);
      }
    }
  }
  const toolMarkdownScript = '<script>window.__vacToolMarkdownHtml = '
    + JSON.stringify(toolMarkdownHtml).replace(/</g, '\\u003c') + ';</script>';
  return [title, `<style>${THEME}</style>`, `<style>${VSCODE_WEBVIEW_DEFAULT}</style>`,
    `<style>${style}</style>`, markup,
    vscodeStub, earlyErrors, linkHtmlScript, toolMarkdownScript,
    `<script>${script}</script>`, `<script>${driver()}</script>`].join('\n');
}

/** Chrome then Edge, whichever exists first. Never a dependency: absent ⇒ skip. */
function findBrowser() {
  const candidates = [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return candidates.find((p) => existsSync(p)) || null;
}

async function runNativeScrollProbe(browser, htmlPath, inputKind) {
  const profile = join(OUT_DIR, `${inputKind}-profile`);
  rmSync(profile, { recursive: true, force: true });
  const child = spawn(browser, [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--window-size=900,900',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let socket = null;
  try {
    const endpoint = await new Promise((resolve, reject) => {
      let stderr = '';
      const timer = setTimeout(() => reject(new Error('等待 Chromium DevTools 端点超时')), 15000);
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
        const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Chromium 提前退出 (${code})：${stderr.split('\n')[0]}`));
      });
    });
    const port = new URL(endpoint).port;
    let page = null;
    for (let attempt = 0; attempt < 100 && !page; attempt++) {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = pages.find((item) => item.type === 'page');
      if (!page) { await sleep(50); }
    }
    if (!page) { throw new Error('找不到 Chromium page target'); }

    socket = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    let nextId = 0;
    const pending = new Map();
    const exceptions = [];
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data));
      if (message.id) {
        const request = pending.get(message.id);
        if (!request) { return; }
        pending.delete(message.id);
        if (message.error) { request.reject(new Error(message.error.message)); }
        else { request.resolve(message.result); }
      } else if (message.method === 'Runtime.exceptionThrown') {
        exceptions.push(message.params.exceptionDetails.text || 'pageerror');
      }
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true });
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      }
      return result.result.value;
    };
    const mouse = (type, x, y, button = 'none', buttons = 0, clickCount = 0) => call(
      'Input.dispatchMouseEvent', { type, x, y, button, buttons, clickCount },
    );
    const wheel = (x, y, deltaX, deltaY, modifiers = 0) => call(
      'Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY, modifiers },
    );
    await call('Page.enable');
    await call('Runtime.enable');

    const reports = [];
    for (const mode of (inputKind === 'wheel' ? [] : ['unfocused', 'focused', 'plain', 'horizontal', 'horizontal-tool', 'nested'])) {
      const errorStart = exceptions.length;
      const hash = `#middleautoscroll-${mode}`;
      await call('Page.navigate', { url: `${pathToFileURL(htmlPath).href}?middle=${mode}${hash}` });
      let ready = false;
      for (let attempt = 0; attempt < 200 && !ready; attempt++) {
        ready = await evaluate(`location.hash === ${JSON.stringify(hash)}`
          + ' && document.body && document.body.getAttribute("data-middle-ready") === "true"');
        if (!ready) { await sleep(50); }
      }
      if (!ready) { throw new Error(`${mode} 夹具未就绪`); }
      const selector = mode === 'plain' ? '#middlePlain'
        : (mode === 'horizontal' ? '#middleWide'
          : (mode === 'horizontal-tool' ? '#middleWideTool' : (mode === 'nested' ? '#middleNested' : '#middleInner')));
      await sleep(100);
      await evaluate(`(function () {
        var panel = document.getElementById('messages');
        var target = document.querySelector(${JSON.stringify(selector)});
        panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - 80;
        panel.dispatchEvent(new Event('scroll'));
        window.__vac.scroll.setTail(true, false);
      })()`);
      const point = await evaluate(`(function () {
        var rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return { x: Math.round(rect.left + Math.min(60, rect.width / 2)),
          y: Math.round(rect.top + Math.min(80, rect.height / 2)) };
      })()`);
      await evaluate(`(function () {
        var panel = document.getElementById('messages');
        var inner = document.getElementById('middleInner');
        window.__middleScrollTargets = [];
        document.addEventListener('scroll', function (event) {
          var kind = event.target === panel ? 'outer' : (event.target === inner ? 'inner' : null);
          if (kind && window.__middleScrollTargets.indexOf(kind) < 0) {
            window.__middleScrollTargets.push(kind);
          }
        }, true);
      })()`);
      if (mode === 'focused') {
        await mouse('mouseMoved', point.x, point.y);
        await mouse('mousePressed', point.x, point.y, 'left', 1, 1);
        await mouse('mouseReleased', point.x, point.y, 'left', 0, 1);
        await sleep(50);
      }
      const stateExpression = `(function () {
        var panel = document.getElementById('messages');
        var inner = document.getElementById('middleInner');
        var target = document.querySelector(${JSON.stringify(selector)});
        var hit = document.elementFromPoint(${point.x}, ${point.y});
        return {
          outer: Math.round(panel.scrollTop), inner: Math.round(inner.scrollTop),
          inlineOverflow: inner.style.overflow || '', computedOverflow: getComputedStyle(inner).overflow,
          targetInlineOverflow: target.style.overflow || '', targetComputedOverflow: getComputedStyle(target).overflow,
          active: !!document.querySelector('#messages .scroll-active'),
          tail: window.__vac.scroll.isTail(), hitTarget: !!(hit && target.contains(hit)),
          targets: (window.__middleScrollTargets || []).slice()
        };
      })()`;
      const before = await evaluate(stateExpression);
      await mouse('mouseMoved', point.x, point.y);
      await mouse('mousePressed', point.x, point.y, 'middle', 4, 1);
      await mouse('mouseMoved', point.x, point.y + 120, 'none', 4);
      await sleep(700);
      const after = await evaluate(stateExpression);
      await mouse('mouseReleased', point.x, point.y + 120, 'middle', 0, 1);
      const stopPoint = await evaluate(`(function () {
        var rect = document.getElementById('messages').getBoundingClientRect();
        return { x: Math.round(rect.left + 8), y: Math.round(rect.top + 8) };
      })()`);
      await mouse('mouseMoved', stopPoint.x, stopPoint.y);
      await mouse('mousePressed', stopPoint.x, stopPoint.y, 'left', 1, 1);
      await mouse('mouseReleased', stopPoint.x, stopPoint.y, 'left', 0, 1);
      const restored = await evaluate(`(function () {
        var inner = document.getElementById('middleInner');
        var target = document.querySelector(${JSON.stringify(selector)});
        return { inlineOverflow: inner.style.overflow || '', computedOverflow: getComputedStyle(inner).overflow,
          targetInlineOverflow: target.style.overflow || '', targetComputedOverflow: getComputedStyle(target).overflow };
      })()`);
      const pageErrors = exceptions.slice(errorStart);
      const outerDelta = after.outer - before.outer;
      const innerDelta = after.inner - before.inner;
      const expected = mode === 'focused' ? 'inner' : 'outer';
      const guarded = mode === 'unfocused' || mode === 'horizontal' || mode === 'horizontal-tool' || mode === 'nested';
      const innerGuarded = mode === 'unfocused' || mode === 'nested';
      const base = before.hitTarget && restored.inlineOverflow === '' && restored.computedOverflow === 'auto'
        && after.inlineOverflow === (innerGuarded ? 'clip' : '')
        && after.targetInlineOverflow === (guarded ? 'clip' : '')
        && (mode === 'plain' || (restored.targetInlineOverflow === '' && restored.targetComputedOverflow === 'auto'))
        && after.targets.includes(expected) && pageErrors.length === 0;
      const passed = mode === 'focused'
        ? base && before.active && after.active && after.tail
          && innerDelta > 20 && Math.abs(outerDelta) <= 1
        : base && !before.active && !after.active && !after.tail
          && outerDelta > 20 && innerDelta === 0;
      reports.push({ kind: 'middle-autoscroll', mode, point, before, after, restored, outerDelta, innerDelta, pageErrors, passed });
    }
    if (inputKind === 'wheel') {
      const scenarios = [
        { mode: 'panel-content', selector: '#middleInner', kind: 'panel', dx: 0, dy: 120 },
        { mode: 'panel-inner-hbar', selector: '#middleInner', kind: 'panel', point: 'hbar', dx: 0, dy: 120 },
        { mode: 'panel-wide-content', selector: '#middleWide', kind: 'panel', dx: 0, dy: 120 },
        { mode: 'panel-wide-hbar', selector: '#middleWide', kind: 'panel', point: 'hbar', dx: 0, dy: 120 },
        { mode: 'panel-tool-wide-hbar', selector: '#middleWideTool', kind: 'panel', point: 'hbar', dx: 0, dy: 120 },
        { mode: 'focused-content', selector: '#middleInner', kind: 'inner', focus: true, dx: 0, dy: 120 },
        { mode: 'focused-hbar', selector: '#middleInner', kind: 'inner', focus: true, point: 'hbar', dx: 0, dy: 120 },
        { mode: 'native-x', selector: '#middleWide', kind: 'native-x', dx: 100, dy: 0 },
        { mode: 'native-shift', selector: '#middleWide', kind: 'native-x', dx: 0, dy: 100, modifiers: 8 },
        // [CUSTOM- 2026-12-08] 用户消息卡片内的滚轮也走焦点门控：未聚焦滚面板，
        // 点进气泡后才只滚卡片（面板不动、Tail 保持）。
        { mode: 'user-unfocused', selector: '#middleUser', kind: 'panel', dx: 0, dy: 120 },
        { mode: 'user-focused', selector: '#middleUser', kind: 'user', focus: true, dx: 0, dy: 120 },
        { mode: 'mixed', selector: '#middleInner', kind: 'mixed', dx: 100, dy: 60 },
      ];
      for (const scenario of scenarios) {
        const { mode, selector } = scenario;
        const errorStart = exceptions.length;
        const hash = `#middleautoscroll-wheel-${mode}`;
        await call('Page.navigate', { url: `${pathToFileURL(htmlPath).href}?wheel=${mode}${hash}` });
        let ready = false;
        for (let attempt = 0; attempt < 200 && !ready; attempt++) {
          ready = await evaluate(`location.hash === ${JSON.stringify(hash)}`
            + ' && document.body && document.body.getAttribute("data-middle-ready") === "true"');
          if (!ready) { await sleep(50); }
        }
        if (!ready) { throw new Error(`${mode} 夹具未就绪`); }
        await sleep(100);
        await evaluate(`(function () {
          var panel = document.getElementById('messages');
          var target = document.querySelector(${JSON.stringify(selector)});
          panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - 80;
          panel.dispatchEvent(new Event('scroll'));
          window.__vac.scroll.setTail(true, false);
        })()`);
        const point = await evaluate(`(function () {
          var target = document.querySelector(${JSON.stringify(selector)});
          var rect = target.getBoundingClientRect();
          var contentX = Math.round(rect.left + Math.min(60, rect.width / 2));
          var contentY = Math.round(rect.top + Math.min(80, rect.height / 2));
          var band = Math.max(0, target.offsetHeight - target.clientHeight);
          return { x: contentX, y: ${scenario.point === 'hbar' ? 'Math.round(rect.bottom - Math.max(2, band / 2))' : 'contentY'},
            contentX: contentX, contentY: contentY, band: band };
        })()`);
        if (scenario.focus) {
          await mouse('mouseMoved', point.contentX, point.contentY);
          await mouse('mousePressed', point.contentX, point.contentY, 'left', 1, 1);
          await mouse('mouseReleased', point.contentX, point.contentY, 'left', 0, 1);
          await sleep(50);
        }
        await evaluate(`(function () {
          var target = document.querySelector(${JSON.stringify(selector)});
          window.__wheelEvents = [];
          document.addEventListener('wheel', function (event) {
            window.__wheelEvents.push({
              onTarget: event.target === target || target.contains(event.target),
              target: event.target.id || event.target.className || event.target.tagName,
              deltaX: event.deltaX, deltaY: event.deltaY,
              cancelable: event.cancelable, defaultPrevented: event.defaultPrevented
            });
          }, true);
        })()`);
        const stateExpression = `(function () {
          var panel = document.getElementById('messages');
          var inner = document.getElementById('middleInner');
          var nested = document.getElementById('middleNested');
          var wide = document.getElementById('middleWide');
          var target = document.querySelector(${JSON.stringify(selector)});
          var hit = document.elementFromPoint(${point.x}, ${point.y});
          return {
            outer: Math.round(panel.scrollTop), inner: Math.round(inner.scrollTop),
            user: Math.round((document.getElementById('middleUser') || { scrollTop: 0 }).scrollTop),
            nestedTop: Math.round(nested.scrollTop), nestedLeft: Math.round(nested.scrollLeft),
            wideLeft: Math.round(wide.scrollLeft), active: !!document.querySelector('#messages .scroll-active'),
            tail: window.__vac.scroll.isTail(), hitTarget: !!(hit && target.contains(hit)),
            band: ${point.band}, events: (window.__wheelEvents || []).slice()
          };
        })()`;
        const before = await evaluate(stateExpression);
        await mouse('mouseMoved', point.x, point.y);
        await wheel(point.x, point.y, scenario.dx, scenario.dy, scenario.modifiers || 0);
        await sleep(120);
        const after = await evaluate(stateExpression);
        const pageErrors = exceptions.slice(errorStart);
        const outerDelta = after.outer - before.outer;
        const innerDelta = after.inner - before.inner;
        const userDelta = after.user - before.user;
        const nestedLeftDelta = after.nestedLeft - before.nestedLeft;
        const wideLeftDelta = after.wideLeft - before.wideLeft;
        const last = after.events[after.events.length - 1];
        const native = scenario.kind === 'native-x';
        const base = before.tail && last && last.onTarget && last.cancelable
          && last.defaultPrevented === !native && before.active === !!scenario.focus
          && after.active === !!scenario.focus && pageErrors.length === 0
          && (scenario.point === 'hbar' ? before.band > 0 : before.hitTarget);
        let passed = base;
        if (scenario.kind === 'panel') {
          passed = passed && outerDelta > 20 && innerDelta === 0 && userDelta === 0 && after.nestedTop === before.nestedTop && !after.tail;
        } else if (scenario.kind === 'inner') {
          passed = passed && innerDelta > 20 && Math.abs(outerDelta) <= 1 && after.tail;
        } else if (scenario.kind === 'native-x') {
          passed = passed && wideLeftDelta > 20 && Math.abs(outerDelta) <= 1 && after.tail;
        } else if (scenario.kind === 'user') {
          passed = passed && userDelta > 20 && Math.abs(outerDelta) <= 1 && after.tail;
        } else if (scenario.kind === 'mixed') {
          passed = passed && outerDelta > 20 && nestedLeftDelta > 20 && innerDelta === 0 && !after.tail;
        }
        reports.push({ kind: 'wheel-scroll', mode, point, before, after, outerDelta, innerDelta,
          nestedLeftDelta, wideLeftDelta, pageErrors, passed: !!passed });
      }
      const clickErrorStart = exceptions.length;
      const clickHash = '#middleautoscroll-wheel-hbar-click';
      await call('Page.navigate', { url: `${pathToFileURL(htmlPath).href}?wheel=hbar-click${clickHash}` });
      let clickReady = false;
      for (let attempt = 0; attempt < 200 && !clickReady; attempt++) {
        clickReady = await evaluate(`location.hash === ${JSON.stringify(clickHash)}`
          + ' && document.body && document.body.getAttribute("data-middle-ready") === "true"');
        if (!clickReady) { await sleep(50); }
      }
      if (!clickReady) { throw new Error('横条点击夹具未就绪'); }
      await sleep(100);
      const clickPoint = await evaluate(`(function () {
        var panel = document.getElementById('messages');
        var target = document.getElementById('middleInner');
        panel.scrollTop += target.getBoundingClientRect().top - panel.getBoundingClientRect().top - 80;
        panel.dispatchEvent(new Event('scroll'));
        window.__vac.scroll.setTail(true, false);
        var rect = target.getBoundingClientRect();
        var band = target.offsetHeight - target.clientHeight;
        return { contentX: Math.round(rect.left + 60), contentY: Math.round(rect.top + 80),
          x: Math.round(rect.left + 60), y: Math.round(rect.bottom - Math.max(2, band / 2)), band: band };
      })()`);
      await mouse('mouseMoved', clickPoint.contentX, clickPoint.contentY);
      await mouse('mousePressed', clickPoint.contentX, clickPoint.contentY, 'left', 1, 1);
      await mouse('mouseReleased', clickPoint.contentX, clickPoint.contentY, 'left', 0, 1);
      await sleep(50);
      await mouse('mouseMoved', clickPoint.x, clickPoint.y);
      await mouse('mousePressed', clickPoint.x, clickPoint.y, 'left', 1, 1);
      await mouse('mouseReleased', clickPoint.x, clickPoint.y, 'left', 0, 1);
      await sleep(50);
      const clickState = await evaluate(`(function () {
        return { active: !!document.querySelector('#messages .scroll-active'), tail: window.__vac.scroll.isTail() };
      })()`);
      const clickErrors = exceptions.slice(clickErrorStart);
      reports.push({ kind: 'horizontal-scrollbar-click', point: clickPoint, state: clickState,
        pageErrors: clickErrors, passed: clickPoint.band > 0 && clickState.active && clickState.tail && !clickErrors.length });
      const diff = await evaluate(`(function () {
        var direct = getComputedStyle(document.getElementById('middleDirectDiff')).maxHeight;
        var nested = getComputedStyle(document.getElementById('middleNestedDiff')).maxHeight;
        var geometry = ['middleWide', 'middleWideTool'].map(function (id) {
          var node = document.getElementById(id);
          return { id: id, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight,
            offsetHeight: node.offsetHeight, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
            horizontalOnly: node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth > node.clientWidth + 1
              && node.offsetHeight > node.clientHeight };
        });
        return { direct: direct, nested: nested, geometry: geometry,
          passed: direct === 'none' && nested === 'none' && geometry.every(function (item) { return item.horizontalOnly; }) };
      })()`);
      reports.push({ kind: 'diff-single-viewport', ...diff });
    }
    for (const report of reports) { console.log(JSON.stringify(report)); }
    return reports.every((report) => report.passed);
  } finally {
    if (socket) { socket.close(); }
    child.kill();
    await Promise.race([exited, sleep(2000)]);
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      console.warn(`  [WARN] ${inputKind} 探针临时目录待系统释放：${error && error.message ? error.message : error}`);
    }
  }
}

// size 参数化。默认的 500 是**故意的窄档**：Chrome 有约 500px 的
// 最小窗口宽度，给 430 时**布局视口仍是 500**、只有截图被裁到 430 —— 于是"卡片右边被切掉
// 一块"看起来像溢出，其实是假象（实测：window-size=430 ⇒ innerWidth=500；window-size=900
// ⇒ 884）。真要看窄侧边栏，用 #narrow 把消息区钉死（见 driver），不要调这里。
//
// 但输入卡的限宽（--vac-composer-max，720px）与右侧预留功能区（--vac-aside-w，默认 240）
// **只在面板够宽时才显形** —— 照默认档截，"改前/改后"两张图会一模一样。所以宽档必须往**上**
// 给（SHOTS 里写 '1440,1000'），并记得换算：window-size ⇒ innerWidth 要减约 16
// （1440 ⇒ 1424、900 ⇒ 884）。
function shoot(browser, htmlPath, outPath, hash, size) {
  const profile = join(OUT_DIR, 'profile');
  const res = spawnSync(browser, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    '--virtual-time-budget=2000',
    `--window-size=${size || '500,1500'}`,
    `--screenshot=${outPath}`,
    `file:///${htmlPath.replace(/\\/g, '/')}${hash}`,
  ], { encoding: 'utf8' });
  if (!existsSync(outPath)) {
    console.log(`  [WARN] 截图失败（${hash || 'plain'}）：${(res.stderr || '').split('\n')[0]}`);
    return false;
  }
  return true;
}

mkdirSync(OUT_DIR, { recursive: true });
const htmlPath = join(OUT_DIR, 'records.html');
writeFileSync(htmlPath, buildHtml(), 'utf8');
console.log(`  [OK] 生成 ${htmlPath}`);

if (PRINT_ONLY) { process.exit(0); }

const browser = findBrowser();
if (!browser) {
  console.log('  (本机没有 Chrome/Edge，跳过截图；HTML 已生成，可手动打开)');
  process.exit(0);
}
console.log(`  浏览器：${browser}`);
if (MIDDLE_SCROLL_PROBE || WHEEL_SCROLL_PROBE) {
  const inputKind = WHEEL_SCROLL_PROBE ? 'wheel' : 'middle';
  let passed = false;
  try {
    passed = await runNativeScrollProbe(browser, htmlPath, inputKind);
  } catch (error) {
    console.error(`  [FAIL] ${inputKind} 探针：${error && error.stack ? error.stack : error}`);
  }
  if (!KEEP) { rmSync(htmlPath, { force: true }); }
  process.exit(passed ? 0 : 1);
}
const shots = [];
// 三个状态卡相位各截一张。窄侧边栏档用 #narrow（把消息区钉到
// 260px）而不是 --window-size —— 后者只影响截图裁剪，测不出"卡片撑破容器没有"。
const SHOTS = [
  ['#expanded', 'expanded'],
  ['#collapsed', 'collapsed'],
  ['#tools', 'tools'],
  // 真实 SafeMarkdown + 净化器 + 工具卡装饰后的 Read 卡片：代码块只该有 <pre> 的
  // 一块底色，<code> 不逐行上色。#readblockprobe 的 #probe 读数用 --dump-dom 读
  // （codeBg 必须是 rgba(0, 0, 0, 0)、lineBoxes > 1、preBg 不透明）。
  ['#readblock', 'read-block', '900,900'],
  ['#readblockprobe', 'read-block-probe', '900,900'],
  ['#empty', 'empty'],
  ['#connecting', 'connecting'],
  ['#ready', 'ready'],
  ['#emptynarrow', 'empty-narrow'],
  ['#readynarrow', 'ready-narrow'],
  // 时刻改挂到标题行右侧（含折叠态），以及底部那颗上下文圆环的
  // 三档（正常 / 高用量 / 有轮次在跑）。
  ['#times', 'times'],
  // 窄面板下的 Times：工具卡的时刻到底贴不贴右缘（用户报的"不对齐"）。
  ['#timesnarrow', 'times-narrow', '1440,900'],
  ['#timescollapsed', 'times-collapsed'],
  // 会话恢复的提问卡片（空态 + 上次开着的三个会话）。
  ['#restorecard', 'restore-card'],
  // 输入框引用栏的当前文件格（`+` + 文件名 + 行区间）。
  ['#refchip', 'ref-chip'],
  // 用户气泡里的文件 chip（与 caret 同栏 + 加高 + </> 图标）。
  ['#filechip', 'file-chip'],
  // [CUSTOM-20261009-217/219] 子 agent 卡的标识 + 长 Thought 的滚动上限（带 probe：读数字）。
  ['#subagentprobe', 'subagent', '1440,900'],
  // 空态 header（已连接、还没有会话）：地址栏该有内容、Times 该贴右缘。
  // 带 probe：判据是数字（Times 右缘与 header 右缘之差），不是肉眼看截图。
  ['#nosessionheaderprobe', 'no-session-header', '1440,900'],
  // [CUSTOM-20261123] 地址栏色块与目录抽屉对齐（probe 读数字：左右边缘差、宽度、圆角）。
  ['#cwdmenuprobe', 'cwd-menu', '1440,900'],
  ['#gauge', 'gauge'],
  ['#gaugewarn', 'gauge-warn'],
  ['#gaugehot', 'gauge-hot'],
  ['#gaugebusy', 'gauge-busy'],
  ['#gaugebusybig', 'gauge-busy-big'],
  ['#gaugehotbig', 'gauge-hot-big'],
  // 标签栏状态点：颜色 = 状态，外圈 = 正在做事。
  ['#tabs', 'tabs'],
  // 标签栏目录标识：完成态下背景与文字必须是对比色（probe 读计算样式）。
  ['#tabsprobe', 'tabs-probe', '1440,900'],
  ['#tabsbig', 'tabs-big'],
  // 运行中 tab 的涟漪不许把带子撑出纵向滚动条（读数 tabsVScroll 必须为 0；
  // 2026-10-26 用户报的那根"会闪的细条"就是它）。⚠️ 读数时别加 --hide-scrollbars。
  ['#tabbusyprobe', 'tabs-busy', '1440,900'],
  // 底部栏（输入卡 + 预留功能区）。窄档走默认的 500（退化档：卡片随
  // 主列收缩、圆角与内边距不变，证明没有 media query 也能正常退化）；其余宽档必须显式给
  // 1440，否则输入卡的限宽与预留区根本不显形（见 shoot 的注释）。tall 档同一个 hash 截两个
  // 高度，验 max-height: min(320px, 38vh) 里那个 38vh 是否真的夹住了。
  // composeroutline 是 138 那条"竖线与大纲栏左边界对齐"的验收档（探针读 dxAsideVsOutline）。
  ['#composer', 'composer-narrow'],
  ['#composerwide', 'composer-wide', '1440,1000'],
  // 底栏控件规格：宽档单行、窄档允许换行；Agents 徽标与 picker 同规格（含图标）。
  ['#composerbarprobe', 'composer-bar-wide', '1440,1000'],
  ['#composerbarprobe', 'composer-bar-narrow', '500,900'],
  ['#composeroutline', 'composer-wide-outline', '1440,1000'],
  ['#composerfocus', 'composer-focus', '1440,1000'],
  ['#composerslash', 'composer-slash', '1440,1000'],
  ['#composertall', 'composer-tall', '1440,1000'],
  ['#composertall', 'composer-tall-short', '1440,560'],
  // [CUSTOM-20260930-140/141] 真悬浮（滚到最底，看最后一条会不会被卡片压住）与目录过滤菜单
  // （历史浮层里的嵌套菜单能不能完整显示）。
  // ⚠️ hash 必须是 `#composerbottom`：`#composerwidebottom` 里**不含** 'composerbottom' 这个
  // 子串（'wide' 夹在中间），driver 的 indexOf 判断会静默不匹配 —— 这个坑在本文件里出现过
  // 第二次了（`#gaugebusybig` 不含 'gaugebig'），凡是"给现有档加后缀"都要先念一遍。
  // 停止确认条（在输入卡上方）。
  // ⚠️ 截图档**不能**带 'probe'：探针会把几十行 <pre> 追加到 body 末尾，正好盖住底部的
  // composer（它是绝对定位）。数字用另一个 hash（#stopconfirmprobe）读。
  ['#stopconfirm', 'stop-confirm', '1440,1000'],
  // 已连接相位下再出一张（draft 页走 setConnected(true)）：composer 在纯 composer 档里
  // 一直截不到（既有现象，与 183 无关），借这个相位才能看到确认条的观感。
  ['#composerdraftstopconfirm', 'stop-confirm-connected', '1440,1000'],
  ['#composerbottom', 'composer-wide-bottom', '1440,1000'],
  // 「到底了、尾巴还被卡片压住」的自愈：变量被踩回 0px 后，滚到底
  // 派发 scroll 应当自己修复（varAfter 回真实高度、covered=false、lastGap ≥ 卡片高）。
  ['#composerbottomtailprobe', 'tail-covered', '1440,900'],
  // 中途（不在底部）：不该有那段让位留白，消息应当铺到面板底。
  ['#composermid', 'composer-mid', '1440,900'],
  // 贴底后上滚 40px（用户截图里的位置）：留白必须撤掉。
  ['#composerjustup', 'composer-just-up', '1440,900'],
  // 走 toBottom() 的程序路径贴底（切换会话/重开面板）：留白必须挂上。
  ['#composerrealbottom', 'composer-real-bottom', '1440,900'],
  // 大纲滚到底（最后一条会不会被底栏盖住），以及**编辑区面**下同一件事
  // ——用户报的遮挡只在编辑区面里出现（`.surface-editor .composer` 的不透明背景）。
  ['#composeroutlinescroll', 'outline-scroll', '1440,900'],
  ['#composeroutlinescrollsurfaceeditor', 'outline-scroll-editor', '1440,900'],
  // markdown 往返：走真机路径（boot → reset → append → revise），
  // 探针读 asked / hasMdClass / droppedNoSession —— 这三项一起看才能判定整条链路。
  ['#bootroundprobe', 'markdown-round', '1440,900'],
  ['#historyfilter', 'history-filter', '1440,900'],
  // 默认筛选（地址栏有目录 ⇒ 列表只出该目录）：截图看列表本身，
  // 探针（同 hash 带 probe）读 askedCwd / rows / chip —— 数字比肉眼可靠。
  ['#historydefaultprobe', 'history-default', '1440,900'],
  // 历史列表行的悬停动作：布局（默认隐藏 / 落在行内）+ 接线
  // （点击发出 archiveSession、回执后列表就地更新）。图里第一行是"悬停后"的摆法。
  ['#historyrowprobe', 'history-row-actions', '1440,900'],
  // 权限抽屉：记录一行 + 输入框上方的浮层（与表单抽屉同形）。
  // `both` 档把表单与权限**同时**摆出来 —— 两个抽屉上下堆叠，探针量 gapToElic / overlapsElic。
  ['#permdrawerprobe', 'perm-drawer', '1440,900'],
  // 置顶条：上面那条滚出上沿、视口里还摆着一条（新规则）。
  ['#stickyprobetop=260', 'sticky-prev', '1440,900'],
  // 卡堆的三种姿态（三条挨得近的提问，档位由脚本**量出来**的 offsetTop 定）：
  //   push = 旧卡的底边正压在下一条的顶边上（相接，只有一张卡）
  //   two  = 两张卡同时在（新卡钉在判定线上，旧卡只剩一条边）
  //   gone = 旧卡整条出界、不再渲染
  // 探针读 cards[] 的 top/bottom/contact + maxHeight（必须是 none）——
  // 169 删掉了左侧那个收缩按钮，原先的 sticky-shrunk 档随之作废。
  ['#stickystackpushprobe', 'sticky-stack-push', '1440,900'],
  ['#stickystacktwoprobe', 'sticky-stack-two', '1440,900'],
  ['#stickystackgoneprobe', 'sticky-stack-gone', '1440,900'],
  // [166] 窄档 + 引导条 + 真实点击：点卡片里的折叠三角，看它折叠了没有、跳转了没有。
  ['#stickynarrowstickyclickprobetop=260', 'sticky-click-narrow'],
  // [170] 点卡片跳转后，量与节点的重叠。
  ['#stickynarrowstickyjumpprobetop=260', 'sticky-jump-narrow'],
  ['#permdrawerbothprobe', 'perm-drawer-both', '1440,1000'],
  // 长标题（整条 shell 命令）下作答按钮必须仍在抽屉里、可点：标题区收缩滚动，按钮贴底常驻。
  ['#permdrawerlongprobe', 'perm-drawer-long', '1440,900'],
  // 长会话标题的删除确认浮层：按钮必须留在视口内，超长正文在浮层内滚动。
  ['#popoverlongprobe', 'popover-long', '1440,900'],
  ['#eliclongprobe', 'elic-long', '1440,900'],
  // 未连接时底栏应当整块消失。
  ['#phasedisconnected', 'phase-disconnected', '1440,900'],
  // 草稿页（点「+」的新会话页）的输入卡：模式/模型/努力度三个选择器
  // 与斜杠补全都必须出现（数据来自宿主回的 draftOptions 快照）。窄档走默认 500 看退化，
  // 宽档显式 1440 让限宽与选择器排布显形。
  ['#composerdraft', 'draft-narrow'],
  ['#composerdraftwide', 'draft-wide', '1440,1000'],
  // 表单抽屉：记录里的"待回答"条 + 抽屉本体（tab 分页 / 单选下拉 /
  // 多选 / 收起成一行）。窄档看侧边栏里的退化，宽档看 tab 与选项介绍的排布。
  ['#elic', 'elic-narrow'],
  ['#elicmenu', 'elic-wide', '1440,900'],
  ['#elicmulti', 'elic-multi', '1440,900'],
  ['#elicshrunk', 'elic-shrunk'],
  // 真机形状（照抄日志里那次请求）：选项带长描述、自拟框那题没有 _meta 标记。
  // 「贴底却看不全」的复现档（读的是几何与滚动状态，不是肉眼）。
  ['#elicbottomstuckprobe', 'bottom-stuck', '1440,1000'],
  // Tail 开启 + 布局滚动留下 pinned=false + 最后一片 stream Markdown 长高；
  // 同时摆出 composer 与表单抽屉，直接判末条是否仍在最高遮挡层之上。
  ['#elictailfollowprobe', 'tail-follow', '1440,1000'],
  ['#elicreal', 'elic-real', '1440,1000'],
  ['#elicrealpick', 'elic-real-pick', '1440,1000'],
  // [CUSTOM-231 两个新面：**选项预览**（就地展开在被选行下方）与**已答回执卡**
  // （标出所选 / 题数 / 折起来）。231 之前 #elic* 十档全是 pending —— 已答态从没被截过图，
  // 而它恰恰是"看不出答了什么"的那个面。
  ['#elicpreviewpick', 'elic-preview', '1440,1000'],
  ['#elicsettled', 'elic-settled', '1440,900'],
  ['#elicsettledfree', 'elic-settled-free', '1440,900'],
  ['#elicsettledfolded', 'elic-settled-folded', '1440,900'],
  // 钉住大纲栏：抽屉与输入卡必须同一条中线（asideW/2 = 120px 的偏移就是用户看到的"没居中"）。
  // 表单里打字掉不掉焦点（真 Chromium 量，不推）。
  ['#elicfocusprobe', 'elic-focus', '1440,900'],
  ['#elicrealsidebar', 'elic-real-sidebar', '1440,1000'],
  // 正文里的本地文件链接：宿主 SafeMarkdown 的真实 HTML → 真 sanitize →
  // 真点击 → 桥的出口。探针读 anchorFound / dataPath / dataLine / inertSpans / sent ——
  // 五项一起看才算"整条链通了"；截图看它长成了能点的样子（而不是带删除线的灰字）。
  // ⚠️ 档位必须带 'probe'：探针块整体在 `indexOf('probe')` 那道门后面（879 行），
  // 不带的话 hydrate 与点击都不会发生，截出来是普通夹具图（差点当成"渲染没生效"）。
  ['#linkclickprobe', 'file-link', '1440,900'],
];
for (const [hash, name, size] of SHOTS) {
  const out = join(OUT_DIR, `${name}.png`);
  if (shoot(browser, htmlPath, out, hash, size)) { shots.push(out); console.log(`  [OK] ${out}`); }
}
rmSync(join(OUT_DIR, 'profile'), { recursive: true, force: true });
if (!KEEP) { rmSync(htmlPath, { force: true }); }
if (!shots.length) { process.exit(1); }
