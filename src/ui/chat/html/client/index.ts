// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 客户端模块装配：按依赖顺序拼接成一个 <script nonce>。
//
// webview 内没有模块系统（CSP 只允许带 nonce 的内联脚本），所以每个模块是一个 IIFE，
// 统一挂到 `window.__vac` 命名空间下。顺序只影响**加载时**的相互引用；
// 运行时引用（如 NS.bridge 由 boot 提供）不受顺序影响。
import { domClient } from './dom';
import { i18nClient } from './i18n';
import { iconsClient } from './icons';
import { mermaidClient } from './mermaid';
import { scrollClient } from './scroll';
import { linksClient } from './links';
import { permissionViewClient } from './permissionView';
// [CUSTOM- 权限抽屉：与表单抽屉同形，注册在 permissionView 之后（它用
// permissionView.buildHead/buildActions 生成内容）。
import { permissionDrawerClient } from './permissionDrawer';
// [CUSTOM- Form cards (ACP elicitation / AskUserQuestion) — the permission
// card's sibling, so it loads next to it.
import { elicitationViewClient } from './elicitationView';
import { toolCallViewClient } from './toolCallView';
import { transcriptViewClient } from './transcriptView';
import { outlineClient } from './outline';
// [CUSTOM- Details 栏（右栏第二模式）：状态与容器，卡片仍由 toolCallView 渲染。
import { detailPaneClient } from './detailPane';
// [CUSTOM- 连接状态卡（取代 sessionMenu 里的空态按钮）。加载期不碰 DOM，
// 全部由 boot 的 init() 驱动——这也是它能在桩 DOM 测试里被单独加载的前提。
import { stateCardClient } from './stateCard';
import { sessionMenuClient } from './sessionMenu';
import { directoryMenuClient } from './directoryMenu';
import { railClient } from './rail';
import { tabsClient } from './tabs';
import { composerClient } from './composer';
// [CUSTOM- 模型菜单排序：设置面板的自定义模型顺序 → 输入卡选择器（只重排，不造项）。
import { modelOrderClient } from './modelOrder';
import { contextMenuClient } from './contextMenu';
// [CUSTOM- 通用浮层（确认 / 输入）：非模态，替代面板内触发的宿主 modal 与 InputBox。
import { popoverClient } from './popover';
import { lightboxClient } from './lightbox';
// [CUSTOM- 2026-11-16] 消息面板内搜索（Ctrl/Cmd+F）：只读 #messages，高亮用
// CSS Custom Highlight API；加载期不碰 DOM，init 由 boot 调。
import { findBarClient } from './findBar';
import { stickyUserClient } from './stickyUser';
// [CUSTOM- 记录区「Times」开关的状态机（按会话记 + 一个默认值）。与 stateCard 同类：
// 加载期不碰 DOM，全部由 boot 的 init() 驱动，因此能在桩 DOM 里被单独加载。
import { timesClient } from './times';
// [CUSTOM- 「Tail」（消息面板自动追尾）：与 Times 同一形态的状态机（按会话 + 默认值）。
import { tailClient } from './tail';
// [CUSTOM- 新输出自动展开（与 Times 同一形态：按会话 + 默认值 + 全局卡片类型）。
// 它只改 transcriptView 的状态，init 在 boot 里调用。
import { autoExpandClient } from './autoExpand';
// [CUSTOM- 设置面板（Tab 栏右侧齿轮）。宿主是唯一写者，模块只渲染与回传。
import { settingsPanelClient } from './settingsPanel';
import { shortcutsClient } from './shortcuts';
// [CUSTOM- Agent map（2026-11-09）：底栏 "N Agents" 徽标 + 子 agent 树面板。
import { agentMapClient } from './agentMap';
// [CUSTOM- 上下文用量 Tip（2026-11-12）：点输入卡圆环弹出，含增长曲线与本轮构成。
import { contextTipClient } from './contextTip';
// [CUSTOM- 长任务看门狗（记录区 markdown 回填分帧的验收手段，也是"点了没反应"
// 这类症状的常驻证据）。
import { perfClient } from './perf';
import { bootClient } from './boot';

const MODULES: ReadonlyArray<string> = [
  domClient,
  i18nClient,
  // Record-type icons are used by both transcriptView and toolCallView, so they
  // are registered before either of them.
  iconsClient,
  // Lazy Mermaid renderer; transcriptView/link handlers call it at runtime.
  mermaidClient,
  scrollClient,
  linksClient,
  // Must precede transcriptView: build() dispatches on entry kind at runtime,
  // which only works once every view module has been registered.
  permissionViewClient,
  // [CUSTOM- Same reason, one drawer over: it builds its content with
  // permissionView's head/actions builders.
  permissionDrawerClient,
  elicitationViewClient,
  toolCallViewClient,
  transcriptViewClient,
  outlineClient,
  // [CUSTOM- Runtime-only dependency on outline/toolCallView; init is called by boot.
  detailPaneClient,
  stateCardClient,
  sessionMenuClient,
  // [CUSTOM- The draft page's directory drawer (same drawer shape
  // as sessionMenu, which is why it sits next to it).
  directoryMenuClient,
  railClient,
  tabsClient,
  composerClient,
  // [CUSTOM- 纯排序函数，运行时由 composer 的 renderMenu 调用。
  modelOrderClient,
  // [CUSTOM- Takes the context menu over from Chromium's native one.
  contextMenuClient,
  // [CUSTOM- 通用浮层：必须在任何会调用 NS.popover 的模块之前注册（运行时引用，顺序只为清楚）。
  popoverClient,
  // [CUSTOM- 图片点击放大（lightbox），独立模块、boot 里 install。
  lightboxClient,
  // [CUSTOM- 消息面板搜索（Ctrl/Cmd+F）；init 由 boot 调，可在桩里单独驱动。
  findBarClient,
  // [CUSTOM- 最近一条已滚出视口的用户消息，克隆到消息区顶部。
  stickyUserClient,
  // [CUSTOM- Times 开关（它 apply 时要重渲染置顶副本，所以排在 stickyUser 之后）。
  timesClient,
  // [CUSTOM- Tail 要在 boot 之前注册（它 init 时读 #tailBtn、把状态推给 scroll）。
  tailClient,
  // [CUSTOM- 自动展开开关与设置面板：加载期不碰 DOM（init 由 boot 调），可在桩里单独驱动。
  autoExpandClient,
  shortcutsClient,
  settingsPanelClient,
  // [CUSTOM- Agent map 面板（加载期不碰 DOM，init 由 boot 调；可在桩里单独驱动）。
  agentMapClient,
  // [CUSTOM- 上下文 Tip（同 Agent map：加载期不碰 DOM，init 由 boot 调）。
  contextTipClient,
  // [CUSTOM- 看门狗：boot 的 init 里装（加载期不碰 DOM，可在桩里单独驱动）。
  perfClient,
  bootClient,
];

/** Concatenate every client module into one nonce'd inline script. */
export function clientScript(nonce: string): string {
  return `<script nonce="${nonce}">\n${MODULES.join('\n')}\n</script>`;
}

/** The concatenated client code, exposed for syntax verification. */
export function clientSource(): string {
  return MODULES.join('\n');
}
