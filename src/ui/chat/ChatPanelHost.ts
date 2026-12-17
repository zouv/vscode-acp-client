// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 新面板的扩展侧实现：把 SessionManager / SessionUpdateHandler 的事件翻译成会话记录，
// 再通过 postMessage 推给 webview。
//
// 设计要点：
// · transcript 存在扩展宿主（TranscriptStore），因此切标签、切面板、重新 attach 都不丢内容——
// 不需要重新 session/load。
// · 记录在 panel 未 attach 时也照常累积（后台会话继续跑），只是 postMessage 被守卫丢弃。
// · 所有发出的消息都带 sessionId；所有收到的消息都先校验 sessionId 与 SessionManager 匹配，
// 不匹配一律丢弃并记日志，绝不静默落到「当前聚焦会话」上。
// · 两个 surface（侧边栏视图 / 编辑区面板）共享本实例：`post()` 广播、`boot` 只回给发起者
// （，见 ChatSurface.ts）。
import * as vscode from 'vscode';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { ContentBlock, SessionConfigOption, SessionConfigSelectOptions, SessionNotification } from '@agentclientprotocol/sdk';

import type { SessionManager, SessionInfo } from '../../core/SessionManager';
import type { ConnectionInfo } from '../../core/ConnectionManager';
import type { SessionUpdateHandler, SessionUpdateListener } from '../../handlers/SessionUpdateHandler';
import { log, logFilePath } from '../../utils/Logger';
import { buildStamp, readPackageVersion } from '../../utils/BuildInfo';
import { renderChatHtml, createNonce } from './html';
import { resolveUiLanguage, translateUiText, type UiLanguage } from './uiLanguage';
import { SafeMarkdown } from './markdown';
import { MarkdownStreamCache, streamSourceOf, type MarkdownStreamFrame } from './MarkdownStream';
// [CUSTOM- 回放里文件引用是一段文本（`[@名](file:///…)`），得先认出来。
import { fileMentionViews } from './markdown';
import { Outbox } from './Outbox';
// [CUSTOM- 上下文用量统计（圆环 + Tip 面板的数据源）：纯逻辑，不 import vscode。
import { ContextStats } from './usage/ContextStats';
import type {
  AgentChoice,
  Attachment,
  ChatToExt,
  CloseReason,
  ContextUsageParts,
  ExtToChat,
  ExtToChatMessage,
  MarkdownRendered,
  RenderMarkdownItem,
  ModelListSync,
  ModelProviderChoice,
  RecoverableSession,
  RestoreChoice,
  SessionMeta,
  SessionSummary,
  SettingItem,
  SettingOption,
  TabGroupsPref,
  TranscriptSnapshotWire,
  UiPrefs,
} from './protocol';
// [CUSTOM- 自定义模型读取迁到 config 层（SessionManager 也要读同一份）。
import { customModelSignature, normalizeCustomModels, type CustomModel } from '../../config/CustomModels';
// [CUSTOM- 按提供商分组的自定义模型（`vac.modelProviders`）。
import { apiKeyStatus, normalizeModelProviders, type ModelProvider } from '../../config/ModelProviders';
import { providerApplies, providerApiFor } from '../../agents/ProviderRouting';
import { providerEndpointFor } from '../../config/ModelProviders';
// [CUSTOM- 模型列表写入的串行队列（拖拽排序会连续提交；并发写会让基线互相冲突）。
import {
  modelListBaseline, modelListBaselineMatches, providerListBaseline, providerListBaselineMatches, SerialTaskQueue,
} from '../../config/ModelListSync';
// [CUSTOM- 设置项的作用域：工作区 > 用户 > 跨 IDE 全局文件 > 内置默认。
import { GLOBAL_SETTING_KEYS } from '../../config/GlobalSettings';
import {
  CONFIG_SETTING_KEYS, vscodeSettingIO, type SettingIO,
} from '../../config/SettingScope';
// [CUSTOM- 回放结束时的 markdown 预渲染（见 prefillReplayMarkdown）。
import type { AssistantEntry, ThoughtEntry, ToolInvocation, TranscriptEntry } from './transcript/types';
import type { IChatPanel, PanelContext, SideChatOpener } from './panelContract';
import {
  agentCustomModels, agentForProvider, baseAgentName, getAgentNames, getAgentConfig, getAgentKind, primaryAgentName,
  providerOfAgent,
} from '../../config/AgentConfig';
import { profileFor } from '../../agents/AgentProfile';
import { viewSurface, type ChatSurface, type SurfaceKey } from './ChatSurface';
// [CUSTOM- 会话状态通知（等待权限 / 等待表单 / 轮次完成）。宿主只认这个类型，
// 测试塞假 channel；真实的 vscode 通知调用在下面（vscodeNoticeChannel —— 本文件不 import 它
// 到 SessionNotifier 里去，那边必须保持不依赖 vscode）。
import { SessionNotifier } from './SessionNotifier';
import type { NoticeChannel } from './SessionNotifier';
import {
  SHORTCUT_ACTIONS, SHORTCUT_ACTION_LABELS,
  applyShortcutSetting, defaultShortcutMap, isShortcutAction, normalizeShortcutMap,
  type ShortcutAction,
} from './shortcuts';
import type { PermissionPresenter, PermissionState } from '../../handlers/PermissionBridge';
// [CUSTOM- 表单（elicitation）presenter —— 与权限卡同构。
import type {
  ElicitationPresenter,
  ElicitationState,
  ElicitationAction,
  ElicitationContent,
} from '../../handlers/ElicitationBridge';
import { PermissionBridge } from '../../handlers/PermissionBridge';
import { ElicitationBridge } from '../../handlers/ElicitationBridge';
import { TranscriptStore } from './transcript/TranscriptStore';
import { ToolInvocationStore } from './transcript/ToolInvocationStore';
// [CUSTOM- Claude 上下文压缩：摘要永远不进入用户消息/大纲，而是独立的 compact 记录。
import {
  compactSummaryBody,
  compactionError,
  compactionSummaryField,
  compactionText,
  isCompactSummaryText,
  isTerminalCompaction,
} from './transcript/compaction';
import { toToolCallView } from './content/toolCalls';
import { readLanguageForToolText } from './content/readHighlight';
import { toContentView, hasVisibleContent } from './content/contentBlocks';
import type { ContentBlockView } from './content/contentBlocks';
import type { SubagentEntry } from './transcript/types';
import { resolveNestingStrategy } from './nesting/NestingStrategy';
import { nestingInputsOf, type NestingInputs } from './nesting/ClaudeCodeNesting';
import {
  choiceChanges,
  choiceSnapshotFromState,
  choiceSnapshotPatched,
  selectValues,
  type ChoiceSnapshot,
} from './sessionChoices';
// [CUSTOM- The history picker's directory filter: `directoryKey` /
// `directoryOptions` are pure and unit-tested; `folderName` replaces the local
// `basename` (same "last path segment" idea the client's folderName implements, and
// two copies of it here is exactly how they drift — pitfalls #19).
import { directoryKey, directoryOptions, favoriteDirectoryList, folderName as basename, recentDirectoryList } from './historyDirs';
import { claudeTranscriptDir, readDiskSessions, readTranscriptCompactions, readTranscriptTimes, readTranscriptUserAttachments } from './diskSessions';
import type { TranscriptCompactionMeta, TranscriptUserParts } from './diskSessions';
import type { HistorySessionSummary } from './protocol';
// [CUSTOM- Agent map（2026-11-09）：`subagent_update` 的身份/状态 + 子会话自己流量
// （usage / tool）汇成一张按根会话分桶的注册表。纯逻辑，见 agentmap/AgentMapStore.ts。
import { AgentMapStore } from './agentmap/AgentMapStore';

/** Prefix of the output channel used for panel-level diagnostics. */
const LOG_PREFIX = 'chat-panel';

/** [CUSTOM- Aligned with TranscriptStore's per-entry text cap; a runaway agent must not grow it. */
const MAX_COMPACTION_TEXT = 64 * 1024;

/**
 * [CUSTOM- Message types that must NEVER be delayed or merged.
 *
 * INV-C: `sessionsChanged` drives the Send/Stop button — a late one leaves a
 * stale `Send` after the turn already started.
 * INV-D: `sessionClosed` must remove its tab immediately.
 * `boot`/`focus` are full snapshots and are always preceded by a flush, so they
 * can never arrive before an append they already contain (INV-E).
 */
const STRUCTURAL_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'boot', 'focus', 'sessionsChanged', 'sessionClosed', 'meta', 'attachments', 'error',
  // [CUSTOM- 连接相位必须立即发：它会被 `focus`（连接成功且有会话时紧随其后）
  // 语义性覆盖，排进合帧队列就可能反过来、让客户端多开一张草稿。
  'connection',
  // [CUSTOM- 自定义模型是整表状态（不是流式增量），且输入卡菜单要立刻换描述；
  // 排进合帧队列只会让"保存后看起来没生效"多一个 16ms 的窗口。
  'customModels',
  // [CUSTOM- 2026-11-21] 草稿页快照变了：这是一条"重新问一次"的整表信号，
  // 与 customModels 同类，合帧只会让空输入卡多停一帧。
  'draftOptionsChanged',
]);

/** [CUSTOM- globalState key for main-scoped and shared UI prefs. */
const UI_PREFS_KEY = 'vac.outlinePrefs.v1';
const SIDE_UI_PREFS_KEY = 'vac.sideUiPrefs.v1';

type UiPrefsScope = 'main' | 'side';

const DEFAULT_UI_PREFS: UiPrefs = {
  outlineMode: 'popup', outlineWidth: 240, shortcuts: defaultShortcutMap(),
};
const SESSION_FLAG_PREF_KEYS = [
  'timesBySession', 'tailBySession', 'outlineOpenBySession', 'autoExpandBySession',
] as const;
const SCOPED_UI_PREF_KEYS = [
  'outlineMode', 'outlineWidth',
  'timesBySession', 'timesDefault',
  'tailBySession', 'tailDefault',
  'outlineOpenBySession', 'outlineOpenDefault',
  'outlineTab',
  'autoExpandBySession', 'autoExpandDefault',
] as const;
const MAIN_SCOPED_UI_PREF_KEYS = [...SCOPED_UI_PREF_KEYS, 'tabOrder', 'tabGroups'] as const;
const GLOBAL_UI_PREF_KEYS = [
  'autoExpandKinds', 'autoExpandToolHeight', 'autoExpandThoughtHeight',
  'flatTools', 'findAllCards', 'composerMaxWidth', 'inputMaxHeight', 'userMessageMaxHeight', 'sendKey',
  'defaultModelByAgent', 'defaultEffortByAgent', 'recentDirectoryLimit', 'historyDisplayLimit',
  'historyWidth',
  'markdownStyle',
  'language',
  'shortcuts',
] as const;

function copyDefinedUiPrefs(
  target: UiPrefs,
  source: UiPrefs | null,
  keys: readonly (keyof UiPrefs)[],
): void {
  if (!source) { return; }
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined) { Object.assign(target, { [key]: value }); }
  }
}

function scopedUiPrefsOf(prefs: UiPrefs): UiPrefs {
  const scoped: UiPrefs = { outlineMode: prefs.outlineMode, outlineWidth: prefs.outlineWidth };
  copyDefinedUiPrefs(scoped, prefs, SCOPED_UI_PREF_KEYS);
  return scoped;
}

function restoredSideUiPrefs(prefs: UiPrefs): UiPrefs {
  const restored = scopedUiPrefsOf({ ...DEFAULT_UI_PREFS, ...prefs });
  for (const key of SESSION_FLAG_PREF_KEYS) { restored[key] = {}; }
  return restored;
}

function defaultPanelUiPrefs(): UiPrefs {
  return {
    outlineMode: 'popup',
    outlineWidth: 240,
    tabOrder: [],
    timesBySession: {},
    timesDefault: false,
    tailBySession: {},
    tailDefault: true,
    outlineOpenBySession: {},
    outlineOpenDefault: false,
    outlineTab: 'messages',
    autoExpandBySession: {},
    autoExpandDefault: false,
    autoExpandKinds: ['thought', 'tool'],
    autoExpandToolHeight: 360,
    autoExpandThoughtHeight: 240,
    flatTools: false,
    findAllCards: false,
    composerMaxWidth: 720,
    inputMaxHeight: 320,
    userMessageMaxHeight: 360,
    sendKey: 'enter',
    defaultModelByAgent: {},
    defaultEffortByAgent: {},
    recentDirectoryLimit: 8,
    historyDisplayLimit: 0,
    historyWidth: 600,
    markdownStyle: 'editor',
    shortcuts: defaultShortcutMap(),
  };
}

function uiPrefValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) { return true; }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') { return false; }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) { return false; }
    return left.every((value, index) => uiPrefValuesEqual(value, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).sort();
  const rightKeys = Object.keys(rightRecord).sort();
  if (!uiPrefValuesEqual(leftKeys, rightKeys)) { return false; }
  return leftKeys.every(key => uiPrefValuesEqual(leftRecord[key], rightRecord[key]));
}

function uiPrefsChanged(
  before: UiPrefs,
  after: UiPrefs,
  keys: readonly (keyof UiPrefs)[],
): boolean {
  return keys.some(key => !uiPrefValuesEqual(before[key], after[key]));
}

// [CUSTOM- 旧记录可能缺字段、拼写不规范或同键重复；下发给客户端/落盘前统一收敛。
function withNormalizedShortcuts(prefs: UiPrefs): UiPrefs {
  return { ...prefs, shortcuts: normalizeShortcutMap(prefs.shortcuts) };
}

// 草稿页的配置项/命令快照，按 agent 存。
// 为什么要持久化：VS Code 重载后宿主内存里的活动会话**全没了**，而"全新窗口点 + 时输入卡
// 还是只有输入框"正是用户报的那个现象——只存内存等于默认路径上不生效。
//
// [CUSTOM- 2026-11-21] globalState 还会**按窗口缓存**：A 窗口记录了 Codex 的快照，B 窗口
// 的 Memento 仍是激活时读到的那一份，于是 B 里新建草稿仍然是空输入卡（多窗口常见）。
// 因此以 globalStorage 下的文件为准（跨窗口实时可读），globalState 只作为旧数据兜底。
const DRAFT_OPTIONS_KEY = 'vac.draftOptions.v1';
const DRAFT_OPTIONS_FILE = 'draft-options.json';
// 1.23.0 起扩展 ID 改为 zouv.vscode-agent-client；旧 ID 的 globalStorage 下仍有
// 升级前的草稿快照（否则升级后第一次切到 Codex 等新 agent，输入卡只剩 + / 发送）。
const LEGACY_EXTENSION_IDS = ['zouv.vscode-acp-client'];

/** One agent's last-seen composer options (see ChatPanelHost.rememberAgentOptions). */
interface AgentOptionSnapshot {
  configOptions: SessionConfigOption[];
  availableCommands: SessionMeta['availableCommands'];
}

/** The persisted shape: agent name → snapshot. */
type DraftOptionsStore = Record<string, AgentOptionSnapshot>;

// 记住用户手动选过的模式，新建会话时套用。
//
// 为什么要**按 agent** 分开：模式是各 agent 自己的词表（Claude Code 的
// `bypassPermissions` 对别的 agent 毫无意义），按会话记则等于没记（新建会话正是要跨会话）。
//
// 为什么存在 globalState 而不是内存：重载窗口后内存里什么都不剩，而"新开会话又回到默认模式"
// 正是这个功能要消灭的现象（与 `vac.draftOptions.v1` 同一条理由）。
const LAST_MODE_KEY = 'vac.lastMode.v1';

/** One agent's remembered mode: the config option id and the value the user picked. */
interface RememberedMode {
  configId: string;
  value: string;
}

/** The persisted shape: agent name → remembered mode. */
type LastModeStore = Record<string, RememberedMode>;

/**
 * [CUSTOM- The setting behind the start card's auto-connect switch.
 * Declared in package.json, rendered as a checkbox by the panel — so a change made
 * in either place has to reach the other (see the configuration listener below).
 */
const AUTO_CONNECT_KEY = 'vac.autoConnectOnOpen';
// [CUSTOM- 「上次打开过的会话」快照（globalState）：重载/关闭重开后问一句要不要恢复它们。
const OPEN_SESSIONS_KEY = 'vac.openSessions.v1';
const RESTORE_KEY = 'vac.restoreSessionsOnOpen';
/** [CUSTOM- 快照写入的防抖：它挂在 created/closed/focus 三个事件上。 */
const SNAPSHOT_DEBOUNCE_MS = 300;

// 历史列表的本地覆盖（改名 / 归档）。
// 一份按 sessionId 记的账（globalState）：**任何来源**的行都能被改 —— agent 列的 / 本地
// 缓存的 / 转录目录补出来的。不写进 SessionHistoryStore 有两个理由：它只覆盖本地那一段
// （agent / disk 行不在里面），而且它的 memento key 是冻结的（architecture §4 铁律 2）。
// 归档 = 历史列表里不再出现；改名 = 列表 / tab / 树上的标题换成这个名字（覆盖优先于
// agent 的 session_info_update）。
const SESSION_LABELS_KEY = 'vac.sessionLabels.v1';
interface SessionLabelOverride {
  title?: string;
  archived?: boolean;
}

const SIDE_MESSAGE_TYPES = new Set([
  'ready', 'sendPrompt', 'cancelTurn', 'cancelSubagent',
  'requestAgentMap', 'stopAgent',
  'permissionAnswer', 'elicitationAnswer', 'renderMarkdown',
  'copy', 'clientLog', 'openLink', 'openFile', 'openDirectory', 'setUiPref',
  'detachFile', 'attachPath', 'attachImage', 'setMode', 'setModel',
  'setConfigOption', 'needToolView', 'resyncEntry', 'openTerminal', 'sideFocus', 'sideClose',
  'continueSessionWithProvider',
]);

/**
 * [CUSTOM- Child-session updates that may be aliased into the parent transcript.
 *
 * Aliasing EVERYTHING (the old behaviour) made a child's `usage_update` overwrite the
 * parent's context ring, its `plan` replace the parent's plan card, its
 * `session_info_update` rename the parent and its mode/config updates print bogus
 * "Switched to …" notices. Only transcript-bearing traffic is flattened into the
 * parent; everything else belongs to the child session and is dropped here (see
 * `subagentParents`).
 */
const SUBAGENT_TRANSCRIPT_KINDS: ReadonlySet<string> = new Set([
  'tool_call', 'tool_call_update',
  'agent_message_chunk', 'agent_thought_chunk',
  // Grandchild cards created by a child's own subagent_update stay visible.
  'subagent_update',
]);

/** Records/markdown that a `session/load` replay must not stream (see `post`). */
const TRANSCRIPT_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'append', 'appendText', 'revise', 'toolUpdate',
]);

export class ChatPanelHost implements IChatPanel, PermissionPresenter, ElicitationPresenter {

  // 单视图 → 多 surface（侧边栏 + 编辑区）。
  // 状态仍然只有这一份，两个面读同一个 store；`post()` 默认广播，两边自动同源。
  // `lastActive` 只用于「把某个面提到前面」（附件 chip），不参与路由决策。
  private readonly surfaces = new Map<SurfaceKey, ChatSurface>();
  private lastActive: SurfaceKey | null = null;
  private sideChatOpener: SideChatOpener | null = null;
  /** Which session each surface is showing. The two surfaces focus independently. */
  private readonly surfaceFocused = new Map<SurfaceKey, string | null>();
  /**
   * [CUSTOM- 正在连接中（postConnection('connecting') 之后、'connected'/'failed' 之前）。
   * 只用来决定"agent 的 stderr 要不要往卡片上送" —— 连接好了以后的 stderr 是噪声。
   */
  private connecting = false;
  /** Agent of the in-flight connect; keeps stderr updates and the status card on the same name. */
  private connectingAgent: string | null = null;

  private readonly transcripts = new TranscriptStore((sessionId, entries) => {
    // One uncopied pass over the remaining rows, and only when a tool row was removed
    // (a trim removes one entry per append; copying the snapshot per row was O(n) each).
    let visible: Set<string> | null = null;
    for (const entry of entries) {
      if (entry.kind !== 'tool') { continue; }
      if (!visible) {
        visible = new Set();
        for (const row of this.transcripts.peekEntries(sessionId)) {
          if (row.kind === 'tool') { visible.add(row.toolCallId); }
        }
      }
      // Duplicate ids can still have a newer visible transcript row.
      if (visible.has(entry.toolCallId)) { continue; }
      this.tools.remove(sessionId, entry.toolCallId);
      this.toolEntryIds.delete(toolKey(sessionId, entry.toolCallId));
    }
  });
  private readonly tools = new ToolInvocationStore();
  private readonly markdown = new SafeMarkdown();
  private readonly markdownStreams = new MarkdownStreamCache(this.markdown);

  /** sessionId → pending attachments (resource_link blocks for the next prompt). */
  private readonly attachments: Map<string, Attachment[]> = new Map();
  // [CUSTOM- sessionId → attachmentId → image 字节（base64 + mimeType）。
  // 字节只留宿主内存、不进 meta（否则每次 boot/focus 都重发整张图）；发送时据此拼
  // ACP `image` ContentBlock。
  private readonly imageData: Map<string, Map<string, { data: string; mimeType: string }>> = new Map();
  /**
   * [CUSTOM- sessionId → 上下文占用，渲染成输入卡右下角那颗圆环。
   *
   * **`used` 只有一个写入者：`usage_update`**（`used` = 当前上下文 token 数，`size` = 窗口大小）。
   * 曾经还有一个 `applyResponseUsage` 把 `PromptResponse.usage.totalTokens` 折进 `used` ——
   * 那是**单位张冠李戴**：协议里 `Usage.totalTokens` 是 *Sum of all token types across session*
   * （claude-agent-acp 实现为每轮 `+= input/output/cache_read/cache_write`，cache read 每轮都重算），
   * 是个只增不减的累计量，而 `size` 是窗口大小 ⇒ 长会话必然出现 `1841k / 1000k`。
   * 它当初的理由是"没发 usage_update 的 agent 也能有读数"，但那**不成立**：没有 usage_update
   * 就没有 `size`，`renderContext` 在 `!size` 时直接隐藏 —— 那个分支唯一能做到的事就是把
   * 已经正确的读数改坏。要再引入"会话累计 token"，请**另开字段**，别复用 `used`。
   * `ContextStats` 就是这么做的：`lastTurn` 存本轮 `PromptResponse.usage`（适配器按轮重置的
   * 累计值），`history` 存每轮结束时的 `used` 采样（Tip 的曲线），互不污染。
   */
  private readonly contextStats = new ContextStats();
  /** `${sessionId}::${toolCallId}` → transcript entry id. */
  private readonly toolEntryIds: Map<string, string> = new Map();
  /**
   * [CUSTOM- sub-agent 子会话 id → 它的父会话 id（ACP draft `subagent_update`）。
   *
   * 声明 `clientCapabilities.subagents` 后，适配器把子会话自己的流量**改路由到子 sessionId**。
   * 子会话不是注册过的会话，所以这里把它**别名回父会话**再走渲染原路 —— 现有行为（含已有的
   * 子 agent 分组）因此原样生效，卡片只承担身份、状态与取消。
   */
  private readonly subagentParents: Map<string, string> = new Map();
  /**
   * [CUSTOM- Agent map 的唯一写者：根会话 id → 子 agent 注册表。
   * 与 `subagentParents` 并存而不是合并：那张表服务于「把子会话流量别名回父会话」，
   * 这张表保留父子层级、状态、用量与时间，供底部徽标与 Agent map 面板读取。
   */
  private readonly agentMaps = new AgentMapStore();
  private readonly agentMapSoonTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly agentMapSignatures = new Map<string, string>();
  /**
   * [CUSTOM- Sessions this host is currently opening from history/restore.
   *
   * `SessionManager.openExistingSession` joins an in-flight open and then force-focuses
   * the session once it resolves (`openedLive`). A duplicate click while the agent is
   * still connecting therefore becomes a "steal focus back after the load" — exactly
   * what the tab-switch-during-load fix must not do. Dropping the duplicate request
   * here keeps one opener (which already focuses early) and avoids a second load.
   */
  private readonly openingHistorySessions = new Map<string, Promise<boolean>>();
  /**
   * [CUSTOM- Alt+T ("reopen the last closed session") undo stack, most recent last.
   *
   * Entries are captured from the live `SessionInfo` just before the close, because
   * `session-closed` fires after the store already dropped it. Bounded so a long
   * session never keeps stale descriptors alive.
   */
  private readonly recentlyClosed: Array<{
    agentName: string; sessionId: string; cwd: string; title?: string; additionalDirectories?: string[];
  }> = [];
  private static readonly RECENTLY_CLOSED_LIMIT = 20;
  /** Sessions with a rewind in flight (one fork per session at a time). */
  private readonly rewinding = new Set<string>();
  /** sessionId → entry id of the single plan card (ACP replaces the list). */
  private readonly planEntryIds: Map<string, string> = new Map();
  // [CUSTOM- Sessions that produced output while they were NOT the
  // focused one. Surfaced as the tab-strip "attention" dot, which is a HINT and
  // never a notification: no dialog, no focus stealing.
  private readonly unread: Set<string> = new Set();
  // [CUSTOM- sessionId → last known switchable state (mode + config
  // options), for the "Switched to <model>" notice. The cache is written ONLY here
  // (never read back from SessionManager at diff time), because the two paths that
  // report a change — our own setter and the agent's `*_update` notification — race
  // against SessionManager's listener order. Whatever lands first announces, and
  // the other one diffs to nothing: that is the de-duplication, by construction.
  private readonly choices: Map<string, ChoiceSnapshot> = new Map();
  // [CUSTOM- sessionId → last known title, for the rename notice.
  // Same "the cache is ours" rule as `choices`: SessionManager may already have
  // applied the new title by the time our listener runs, so its copy cannot tell us
  // what the OLD one was.
  private readonly sessionTitles: Map<string, string> = new Map();
  // [CUSTOM- sessionId → (replay messageId → real epoch ms), read from the
  // agent's transcript BEFORE a replay starts. ACP carries no per-message time, so
  // without this every record of a reopened conversation is stamped `Date.now()` and
  // the outline shows one identical second for a conversation spanning an hour.
  private readonly replayTimes: Map<string, Map<string, number>> = new Map();
  // [CUSTOM- sessionId → (messageId → 图片视图)。replay 把图片并回用户气泡
  // （100 的教训：文本与非文本块分成两条 chunk 到达，气泡里没有可合并的东西）。
  // [CUSTOM- 文件引用一并收在这里（它们连到同一批块），外加"这条消息有没有正文"
  // ——附件 chunk 该丢还是该自己渲染，判据是它（见 diskSessions.TranscriptUserParts）。
  private readonly replayUserParts: Map<string, Map<string, TranscriptUserParts>> = new Map();
  /**
   * [CUSTOM- `${sessionId}::${compactionId}` → 已流式收到的 summary 文本。
   * `compaction_summary_chunk` 不逐块刷 UI；终态 `compaction_update` 没带 summary 时
   * 用它补卡片正文（适配器在流式文本与清理后摘要相同时会省略 terminal summary）。
   */
  private readonly compactionSummaries: Map<string, string> = new Map();
  /** [CUSTOM- sessionId → (summary uuid → compact boundary metadata from the transcript). */
  private readonly replayCompactions: Map<string, Map<string, TranscriptCompactionMeta>> = new Map();
  /** [CUSTOM- sessionId → fallback-replayed compact ids whose summary may span chunks. */
  private readonly compactReplayIds: Map<string, Set<string>> = new Map();
  /** [CUSTOM- sessionId → compact id currently open without a messageId (fallback). */
  private readonly compactReplayOpen: Map<string, string> = new Map();
  /** Monotonic suffix for a fallback compact id when the adapter gave no messageId. */
  private compactFallbackSeq = 0;
  /**
   * [CUSTOM- IDE 上下文块（`<ide_opened_file>`）按「会话::messageId」暂存，
   * 等**同一条消息**的正文 chunk 到了再挂到那个气泡上（回放里两条 chunk 同 messageId，
   * 而代码顺序不保证 —— 用 messageId 配对就不必赌顺序）。见 user_message_chunk 分支。
   */
  private readonly ideFilesByMessage: Map<string, ContentBlockView> = new Map();
  /** [CUSTOM- 上一次推给客户端的"编辑器当前文件"签名（选区每次移动都会回调）。 */
  private activeFileSignature: string | null = null;
  // [CUSTOM- 会话恢复：上次退出时开着的会话（globalState 里的快照）+ 本次是否已经答复过。
  private openSessions: OpenSessionsSnapshot | null = null;
  private restoreDismissed = false;
  // [CUSTOM- 点 Restore 后待后台加载的会话。不能拿 `openSessions` 判存：
  // 目标会话一 `session-created` 就会 debounce 重写 `openSessions`（只含 live），
  // 会把尚未加载的恢复项从快照里冲掉；这里单独保存队列直到恢复完成/用户关闭页签。
  private restoreQueue: RecoverableSession[] = [];
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  /** 本生命周期里出现过会话吗 —— 只有出现过，才允许把快照写成空表（启动时的空态会把它抹掉）。 */
  private sawLiveSession = false;

  private focused: PanelContext = { agentName: null, sessionId: null };
  // [CUSTOM- 会话状态通知（等待权限 / 等待表单 / 轮次完成）。默认实现打到
  // vscode 通知；测试注入假的。分配放在 ctor 体内而不是参数属性：默认值要用 `this`
  // （点击回调 = revealSession）。
  private readonly notifier: SessionNotifier;
  /** [CUSTOM- 每会话的轮次序号，只用来给 turn-done 通知一个稳定去重键。 */
  private readonly turnSeq: Map<string, number> = new Map();
  /** [CUSTOM- Main-scoped and shared prefs, cached from globalState. */
  private uiPrefs: UiPrefs | null = null;
  private sideUiPrefs: UiPrefs | null = null;
  /** [CUSTOM- 最近一次快捷键写入被拒的原因；设置面板重发整表时随对应行返回。 */
  private readonly shortcutWarnings: Map<ShortcutAction, string> = new Map();
  // [CUSTOM- agent → 它最后一次会话的配置项/命令快照（草稿页拿它渲染输入卡）。
  // 只由 rememberAgentOptions / probeDraftOptions 写；**不是**可写状态——用户真正生效的那份永远在 SessionManager。
  private readonly draftOptions: Map<string, AgentOptionSnapshot> = new Map();
  // [CUSTOM- 新环境没有任何快照时，用一次性的 session/new → session/delete 探测配置项。
  private readonly optionProbes: Map<string, Promise<void>> = new Map();
  private readonly optionProbed = new Set<string>();

  // [CUSTOM- agent → 用户最后一次**手动**选的模式（新建会话时套用）。
  // 只由 rememberUserMode 写（三个用户动作的落点），从不读 agent 自己的切换。
  private readonly lastMode: Map<string, RememberedMode> = new Map();
  // [CUSTOM- `session-created('new')` 启动的那次应用，按会话挂着：
  // 草稿页在自己的显式选择之前要先 `await` 它落地，否则两个 setConfigOption 谁后到谁赢
  // （用户刚选的模式可能被"默认模式"盖回去）。
  private readonly modeApply: Map<string, Promise<void>> = new Map();
  // [CUSTOM- 每个 agent 的默认模型（设置面板）也只在**新建**会话时套用；
  // 与 modeApply 同一形态：草稿页的显式选择要排在它之后。
  private readonly modelApply: Map<string, Promise<void>> = new Map();
  /** Sessions whose config-option notifications must not print "Switched to …" notices. */
  private readonly choiceSilence = new Set<string>();
  // [CUSTOM- 每个 agent 的默认推理强度（设置面板）：与 modelApply 同一形态，
  // 但它排在默认模型之后（模型切换可能级联出新的 effort 候选）。
  private readonly effortApply: Map<string, Promise<void>> = new Map();

  // [CUSTOM- 轮次之外还在干活的后台子任务（见 noteBackgroundTask）。
  // 存在的理由：`running` 原本只看"轮次请求还没返回"，而 Claude Code 的后台子任务（Task 工具
  // 带 run_in_background）**在轮次结束后继续干活**——它一停，面板就把发送按钮变回普通状态，
  // 用户看到的就是"活还在跑，按钮却复原了"。
  private readonly backgroundTasks: Map<string, NodeJS.Timeout> = new Map();

  // [CUSTOM- 会话"安静下来"之后补渲染 markdown 的计时器（见 armSettlePrefill）。
  // 每个会话一个：客户端那条"请求 → 回填"往返会静默断掉，这条是宿主侧的兜底。
  private readonly settleTimers: Map<string, NodeJS.Timeout> = new Map();

  // [CUSTOM- 会话标题在"第二次发言"时冻结（见 trackTitle）。
  // 为什么不是"最新那个"：adapter 每轮结束去拉 SDK 标题（`maybeUpdateSessionTitle`），而 SDK
  // 的后台生成可能几轮之后才落盘 ⇒ 那些标题描述的是"聊了几轮之后的主题"，不是这次会话的名字。
  private readonly titleFrozen = new Set<string>();
  /** 已经跑完过至少一轮的会话 —— 冻结的判据（第二次发言时它一定在里面）。 */
  private readonly turnsDone = new Set<string>();

  // 合帧队列 + 标签栏快照签名（见 refreshSessions）。
  private readonly outbox: Outbox;
  private lastSessionsSignature: string | null = null;
  private lastSideSessionsSignature: string | null = null;

  private readonly updateListener: SessionUpdateListener;
  private readonly subscriptions: vscode.Disposable[] = [];
  // Held so dispose() can UNREGISTER the listener; the session update handler
  // sweeps up whatever is left when it is disposed.
  private readonly sessionUpdateHandler: SessionUpdateHandler;
  // [CUSTOM- 自定义模型列表写入串行化；回执随下一次 settings 广播回到发起面。
  private readonly modelListWrites = new SerialTaskQueue();
  private modelListSync: ModelListSync | null = null;
  private providerSync: ModelListSync | null = null;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly sessionManager: SessionManager,
    sessionUpdateHandler: SessionUpdateHandler,
    private readonly permissionBridge?: PermissionBridge,
    // [CUSTOM- globalState for UI prefs that survive webview disposal.
    private readonly globalState?: vscode.Memento,
    // [CUSTOM- 表单桥（晚绑定失败时的兜底同权限桥）。
    private readonly elicitationBridge?: ElicitationBridge,
    // [CUSTOM- settings 读写缝。注入而不是直接调 vscode.workspace：
    // 测试 harness 刻意不碰真实用户设置（见 chat-panel.test.ts 的 FakeMemento 注释），
    // 而写 ConfigurationTarget.Global 会改掉开发者的 settings.json。
    private readonly prefs: PanelPrefsIO = vscodePanelPrefs(),
    // [CUSTOM- 通知渠道（默认 = vscode 通知）。注入缝的理由与 prefs 相同：
    // 测试不该真的弹系统通知（会被测试宿主吞掉且无法断言）。注入的是 channel 而不是
    // SessionNotifier——这样"点击通知 → 聚焦会话"这条真路径（revealSession）也在被测范围里。
    private readonly noticeChannel: NoticeChannel = vscodeNoticeChannel(),
    // [CUSTOM- 后台子任务"多久没动静就不再等"（见 noteBackgroundTask）。
    // 测试会把它调到毫秒级；默认两分钟——比实测看到的最长静默间隔（57s）宽裕一倍。
    private readonly backgroundQuietMs: number = 120_000,
    // [CUSTOM- 设置面板的配置读写缝（与 prefs 同理：测试不能碰开发者的 settings.json /
    // ~/.vac/config.json）。默认走真实 VS Code 配置与跨 IDE 全局文件。
    private readonly settingsIO: SettingIO = vscodeSettingIO(),
  ) {
    this.notifier = new SessionNotifier(this.noticeChannel,
      // 显式用户动作（点了通知）：可以抢焦点、把面板抬到前台。
      notice => this.revealSession(notice.sessionId, notice.label),
    );
    this.sessionUpdateHandler = sessionUpdateHandler;
    this.uiPrefs = this.globalState?.get<UiPrefs>(UI_PREFS_KEY) ?? null;
    const storedSideUiPrefs = this.globalState?.get<UiPrefs>(SIDE_UI_PREFS_KEY) ?? null;
    if (storedSideUiPrefs) {
      this.sideUiPrefs = restoredSideUiPrefs(storedSideUiPrefs);
      void this.globalState?.update(SIDE_UI_PREFS_KEY, this.sideUiPrefs);
    }
    // [CUSTOM- 上一次退出时开着的会话（可能是上一次进程留下的 —— 本次还没人写它）。
    this.openSessions = this.globalState?.get<OpenSessionsSnapshot>(OPEN_SESSIONS_KEY) ?? null;
    // [CUSTOM- 草稿页的配置项/命令快照（重载窗口后仍可用）。
    // [CUSTOM- 2026-11-21] 文件（storageRoot 就绪后由 setStorageRoot 读）优先，
    // globalState 只兜旧数据 —— 多窗口下 Memento 是各窗口激活时的旧副本。
    const storedOptions = this.globalState?.get<DraftOptionsStore>(DRAFT_OPTIONS_KEY) ?? {};
    for (const agentName of Object.keys(storedOptions)) {
      const snapshot = storedOptions[agentName];
      if (!snapshot) { continue; }
      this.draftOptions.set(agentName, {
        configOptions: snapshot.configOptions ?? [],
        availableCommands: snapshot.availableCommands ?? [],
      });
    }
    // [CUSTOM- 记住的模式（重载窗口后仍然生效）。
    const storedModes = this.globalState?.get<LastModeStore>(LAST_MODE_KEY) ?? {};
    for (const agentName of Object.keys(storedModes)) {
      const entry = storedModes[agentName];
      if (entry && typeof entry.configId === 'string' && typeof entry.value === 'string') {
        this.lastMode.set(agentName, { configId: entry.configId, value: entry.value });
      }
    }
    // The host IS the permission presenter for the modern panel: no other
    // object knows whether a surface is on screen and which session is focused.
    this.permissionBridge?.setPresenter(this);
    this.elicitationBridge?.setPresenter(this);
    // [CUSTOM-20261029] Sub-agent traffic arrives under the child's own session id,
    // which is not a registered session. Resolve it to the parent so a permission/form
    // request is drawn in the parent's transcript instead of falling through to the
    // window-level QuickPick (the user's screenshot). Unknown ids stay as-is.
    const resolvePanelSession = (sessionId: string) => this.subagentParents.get(sessionId) ?? sessionId;
    this.permissionBridge?.setSessionResolver(resolvePanelSession);
    this.elicitationBridge?.setSessionResolver(resolvePanelSession);
    // [CUSTOM- One frame of coalescing for order-coupled messages.
    this.outbox = new Outbox({
      send: message => this.postNow(message),
      log: message => log(`${LOG_PREFIX}: ${message}`),
    });
    this.updateListener = (update: SessionNotification) => this.onSessionUpdate(update);
    this.sessionUpdateHandler.addListener(this.updateListener);

    const refresh = () => this.refreshSessions();
    const on = (event: string, handler: (...args: any[]) => void) => {
      this.sessionManager.on(event, handler);
      this.subscriptions.push({ dispose: () => this.sessionManager.off(event, handler) });
    };

    // [CUSTOM- agent 的 stderr → 连接卡片（只在连接中显示，见 noteAgentStderr）。
    on('agent-stderr', (evt: { line?: string }) => this.noteAgentStderr(evt?.line ?? ''));

    on('session-created', (sessionId: string, _agentName: string, origin?: string) => {
      if (origin === 'side') {
        refresh();
        return;
      }
      // [CUSTOM- 会话一建好就把它的配置项/命令收进草稿页快照——下一次点「+」用的
      // 就是这一份。
      this.rememberAgentOptions(sessionId);
      // [CUSTOM- 快照跟着"开着哪些会话"变（重载后要按它恢复）。
      this.sawLiveSession = true;
      this.saveOpenSessions();
      refresh();
      // [CUSTOM- 只有**新建**的会话套用记住的模式。打开历史（load）/恢复（resume）
      // 走的是同一个事件：那个会话有自己的模式，那是"重新打开它"的一部分，覆盖掉就是改坏它。
      // `undefined`（更老的调用方、测试直接 emit）按"不是新建"处理——宁可不动，也别在该不动时动。
      if (origin === 'new') {
        const applied = this.applyRememberedMode(sessionId);
        this.modeApply.set(sessionId, applied);
        // [CUSTOM- 默认模型（设置面板）同样只套用到新建会话；草稿页的选择排在它后面。
        const model = this.applyRememberedModel(sessionId);
        this.modelApply.set(sessionId, model);
        // [CUSTOM- 默认推理强度排在默认模型之后：模型切换可能级联出新的 effort 候选，
        // 先让模型落定、再套用一个仍然有效的值。草稿页的显式选择同样排在它们之后。
        this.effortApply.set(sessionId, model.then(() => this.applyRememberedEffort(sessionId)));
      }
    });
    on('session-closed', (sessionId: string, _agentName: string, reason: CloseReason) => {
      if (this.surfaceFocused.get('side') === sessionId) {
        this.surfaceFocused.set('side', null);
      }
      // Release everything keyed by this session, then tell the client so a
      // closed tab disappears immediately rather than waiting for the focus
      // change that follows.
      this.saveOpenSessions();
      const settle = this.settleTimers.get(sessionId);
      if (settle) { clearTimeout(settle); this.settleTimers.delete(sessionId); }
      this.transcripts.drop(sessionId);
      this.tools.drop(sessionId);
      this.attachments.delete(sessionId);
      this.imageData.delete(sessionId);
      this.replayTimes.delete(sessionId);
      this.replayUserParts.delete(sessionId);
      this.replayCompactions.delete(sessionId);
      this.clearCompactReplayState(sessionId);
      for (const key of Array.from(this.ideFilesByMessage.keys())) {
        if (key.startsWith(`${sessionId}::`)) { this.ideFilesByMessage.delete(key); }
      }
      this.contextStats.clear(sessionId);
      this.planEntryIds.delete(sessionId);
      // [CUSTOM- Session ids are never reused, so a stale switch
      // baseline could only ever suppress the first notice of a new session.
      this.choices.delete(sessionId);
      this.sessionTitles.delete(sessionId);
      // [CUSTOM-20261029] The child→parent aliases only exist to route sub-agent
      // prompts; a closed parent can never render them again.
      for (const [child, parent] of Array.from(this.subagentParents.entries())) {
        if (parent === sessionId) { this.subagentParents.delete(child); }
      }
      // [CUSTOM- Agent map：会话没了，它的子 agent 树也再没有可展示的归属。
      this.agentMaps.clear(sessionId);
      this.agentMapSignatures.delete(sessionId);
      const mapTimer = this.agentMapSoonTimers.get(sessionId);
      if (mapTimer) { clearTimeout(mapTimer); this.agentMapSoonTimers.delete(sessionId); }
      // [CUSTOM- Its notification keys can never fire again.
      this.notifier.forget(sessionId);
      // [CUSTOM- A closed tab must not leave an attention dot behind (the id is
      // never reused, so the marker could only leak).
      this.unread.delete(sessionId);
      this.turnSeq.delete(sessionId);
      // [CUSTOM- …and a mode application that never got awaited.
      this.modeApply.delete(sessionId);
      this.modelApply.delete(sessionId);
      this.effortApply.delete(sessionId);
      this.choiceSilence.delete(sessionId);
      // [CUSTOM- …and any wait on a background task of this session.
      this.endBackgroundTask(sessionId, 'closed');
      // [CUSTOM- Session ids are never reused: drop the title bookkeeping too.
      this.titleFrozen.delete(sessionId);
      this.turnsDone.delete(sessionId);
      for (const key of Array.from(this.toolEntryIds.keys())) {
        if (key.startsWith(`${sessionId}::`)) { this.toolEntryIds.delete(key); }
      }
      this.post({ type: 'sessionClosed', sessionId, reason });
      refresh();
    });
    on('agent-connected', refresh);
    on('agent-disconnected', refresh);
    on('session-info-changed', refresh);
    on('session-load-start', (sessionId: string, agentName: string) => {
      // [CUSTOM- 回放开始：本会话 append 的记录改成 0 起的相对时刻（拿不到转录
      // 真实时刻时不再用 Date.now() 冒充墙钟），命中真实时刻的由 stampReplayTime 覆盖。
      this.transcripts.beginReplay(sessionId, agentName);
      // [CUSTOM- 每次回放重新开始 compact 的 fallback 累计。**不要**清
      // `replayCompactions`：它是 preloadTranscriptTimes 在 openExistingSession 之前读好的。
      this.clearCompactReplayState(sessionId);
      refresh();
    });
    on('session-load-end', (sessionId: string, agentName: string) => {
      // [CUSTOM- 回放结束：之后的记录回到墙钟。
      this.transcripts.endReplay(sessionId);
      // [CUSTOM- No-messageId fallback chunks belong to the replay that just ended.
      this.compactReplayOpen.delete(sessionId);
      // [CUSTOM- A replay is a FINITE recorded stream, so once it
      // ends nothing can still be streaming — but nothing else closes the
      // entries it created: `finalizeTurn` only runs for a prompt WE sent, and a
      // `session/load` is not one. Left open, the trailing assistant entry keeps
      // the client in its streaming state forever and pins `aria-busy` to true,
      // which silently mutes the screen reader. (Found by
      // src/test/chat-panel.test.ts against a real captured replay.)
      this.finalizeEntries(sessionId);
      // [CUSTOM- Same argument for the tool index: a replay whose last tool call
      // has no terminal update would keep an interval open to `now`, swallowing
      // every call made after the session is reopened.
      this.closeOpenTools(sessionId, agentName);
      // [CUSTOM- 回放结束 ⇒ 宿主自己把 markdown 补齐（见 prefillReplayMarkdown）。
      // 放在 finalizeEntries 之后：只有**已收尾**的记录才该被渲染。
      this.prefillReplayMarkdown(sessionId);
      // [CUSTOM- 回放用的转录侧表（真实时刻 / 用户图片与文件引用）只服务这一次回放：
      // 留着它们等于让每个打开过的历史会话把整份图片 base64 常驻宿主内存。下次重开会重新读。
      this.replayTimes.delete(sessionId);
      this.replayUserParts.delete(sessionId);
      // [CUSTOM- `loadSession` 把 configOptions 写进 placeholder 是在
      // `session-created` **之后**（而且不走 applyConfigOptions）—— 不在这儿再记一次的话，
      // 打开一个历史会话会把草稿页快照的配置项清成空，用户点「+」就又看不到模式/模型了。
      this.rememberAgentOptions(sessionId);
      // [CUSTOM- The replay itself was not streamed (records are suppressed while
      // `isLoading`, see `post`), so the panel's copy of this session is only what the
      // pre-load focus carried (an empty snapshot + the loading overlay). Hand it the
      // finished transcript now.
      //
      // A load must NEVER steal focus: only refresh the snapshot when this session is
      // still the focused one, and only focus it when nothing else took over (e.g. the
      // session was focused when the load started and is still the only candidate).
      if (this.focused.sessionId === sessionId) {
        this.pushFocus();
      } else if (!this.focused.sessionId) {
        this.sessionManager.focusSession(sessionId, { force: true });
      }
      // [CUSTOM- Agent map：回放里的 `subagent_update` 已经重建了注册表。这里只按现有
      // 数据推一次（时间和用量缺就是缺，绝不拿回放结束时刻冒充）；签名没变则什么也不发。
      this.agentMapSoon(sessionId);
      refresh();
    });
    on('active-session-changed', (sessionId: string | null, agentName: string | null) => {
      // The router owns focus decisions, but a focus change originating from
      // elsewhere (e.g. the tree) must still reach an attached panel.
      this.focused = { agentName, sessionId };
      // [CUSTOM- Every main surface receives the `focus` broadcast below, so every
      // main surface's recorded session must move with it. Updating only
      // `lastActive` left the other surface's entry stale: pushMeta skipped it (old
      // usage/mode/attachments), openSide from it was dropped, isSessionOnScreen
      // claimed the old session was on screen (suppressing notifications) and
      // requestStop targeted the wrong surface. Side keeps its own entry (see
      // pushFocus: the side surface is never part of this broadcast).
      // [CUSTOM- Focusing a session consumes its unread marker; the strip
      // has to be told, otherwise the attention dot lingers.
      if (sessionId) { this.unread.delete(sessionId); }
      this.saveOpenSessions();
      this.pushFocus();
      this.refreshSessions();
    });

    // [CUSTOM- 配置项 / 可用命令一变就刷新草稿页快照。挂在 SessionManager 的
    // 事件上而不是 pushMeta 里：pushMeta 在"没有 surface attach"或"不是聚焦会话"时会提前
    // return，后台会话的变化就进不了快照——而那正是下一次草稿页要用的那份。
    //
    // 隐藏依赖（查过才敢写）：这两个事件由 **core** 产生——`SessionManager` 订阅了
    // `SessionUpdateHandler`，把 agent 推送的 `config_option_update` / `available_commands_update`
    // 落成会话状态后 emit。哪天那条订阅被摘掉，快照会**静默停止更新**（斜杠补全一起坏），
    // 而"某个事件没人 emit"这类缺口测试抓不到（见 pitfalls #65）。
    on('config-options-changed', (sessionId: string) => {
      if (!sessionOf(this.sessionManager, sessionId)?.sideChat) { this.rememberAgentOptions(sessionId); }
    });
    on('available-commands-changed', (sessionId: string) => {
      if (!sessionOf(this.sessionManager, sessionId)?.sideChat) { this.rememberAgentOptions(sessionId); }
    });

    // [CUSTOM- 本仓库第一次用 onDidChangeConfiguration。理由不是"同步方便"：
    // 面板把这个配置项**渲染成了一个控件**，控件显示过期值就是在撒谎（与 pitfalls #29 同族）。
    // 只认一个 key，disposable 进 subscriptions —— dispose() 已经统一释放它们。
    this.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration(AUTO_CONNECT_KEY)) { this.postAutoConnectPref(); }
        if (e.affectsConfiguration(RESTORE_KEY)) { this.postRestorePref(); }
        // [CUSTOM- 设置面板里的配置项（自动批准 / 协议日志 / 默认目录）也可能在
        // VS Code 的 Settings UI 里被改：面板上的控件不能显示过期值。
        if (e.affectsConfiguration('vac')) { this.postSettings(); }
        if (e.affectsConfiguration('vac.customModels')) { this.postCustomModels(); }
        if (e.affectsConfiguration('vac.modelProviders')) { this.postSettings(); }
        if (e.affectsConfiguration('vac.defaultAgent')) { this.postAgentChoices(); }
        if (e.affectsConfiguration('vac.agents')) {
          this.agentKindCache.clear();
          this.postAgentChoices();
          this.refreshSessions();
        }
      }),
    );
    // [CUSTOM- 编辑器里"当前打开的文件/选区"→ 输入框的引用栏（见 pushActiveFile）。
    // 选中变化**每次光标移动都会回调**，所以推送那边按签名去重（叠成行区间之后，同一行里动就不发）。
    this.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(() => this.pushActiveFile()),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (e.textEditor === vscode.window.activeTextEditor) { this.pushActiveFile(); }
      }),
    );
  }

  // --- IChatPanel ----------------------------------------------------------

  attach(view: vscode.WebviewView, ctx: PanelContext): void {
    this.attachSurface(viewSurface(view), ctx);
  }

  setSideChatOpener(opener: SideChatOpener | null): void {
    this.sideChatOpener = opener;
  }

  postSideQuote(sessionId: string, text: string): void {
    if (text.trim()) { this.post({ type: 'sideQuote', sessionId, text }, 'side'); }
  }

  activeSideSessionId(): string | null {
    return this.surfaceFocused.get('side') ?? null;
  }

  activateSideSession(sessionId: string): boolean {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!this.surfaces.has('side') || !session?.sideChat || !this.sideChatOpener?.has(sessionId)) {
      return false;
    }
    const changed = this.surfaceFocused.get('side') !== sessionId;
    this.surfaceFocused.set('side', sessionId);
    this.unread.delete(sessionId);
    if (changed) { this.pushFocus('side'); }
    this.refreshSessions();
    return true;
  }

  releaseSideSession(sessionId: string): void {
    this.clearSessionUiPrefs('side', sessionId);
  }

  /**
   * [CUSTOM- Attach (or re-attach) one surface. The same entry
   * point serves the sidebar view and the editor panel, so the HTML is rendered
   * per document — each webview needs its own CSP nonce and its own
   * `cspSource`, which is why the html string is never shared between surfaces.
   */
  /** The webview loads Mermaid lazily; the test stub has no `asWebviewUri`. */
  private mermaidAssetUri(webview: vscode.Webview): string {
    if (typeof webview.asWebviewUri !== 'function') { return ''; }
    try {
      return String(webview.asWebviewUri(
        vscode.Uri.joinPath(this.extensionUri, 'dist', 'media', 'mermaid.tiny.js'),
      ));
    } catch {
      return '';
    }
  }

  attachSurface(surface: ChatSurface, ctx: PanelContext): void {
    this.surfaces.set(surface.key, surface);
    // [CUSTOM- 新面立刻拿到编辑器当前文件（签名是全局的，这里必须 force）。
    this.pushActiveFile(true);
    if (surface.key !== 'side') {
      this.lastActive = surface.key;
      this.focused = ctx;
    }
    this.surfaceFocused.set(surface.key, ctx.sessionId);
    surface.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };
    surface.setHtml(renderChatHtml(surface.webview, createNonce(), surface.key, this.mermaidAssetUri(surface.webview)));
    // Targeted: a broadcast boot would force the OTHER document to reset and
    // re-hydrate (losing its scroll position) every time a surface attaches.
    this.pushBoot(surface.key);
  }

  /**
   * [CUSTOM- 2026-11-13] 灰屏自救：重写各面的 HTML（新 nonce），让已经崩掉的
   * webview 渲染进程重建文档。宿主状态（转录 / 页签 / 草稿）不受影响；新文档
   * boot 后照常发 `ready`，由 pushBoot 回全量快照。只重载可见面；一个都不可见时
   * 才退回全部，避免闪一下另一个正常工作的面。
   */
  reloadSurfaces(): SurfaceKey[] {
    const attached = Array.from(this.surfaces.entries());
    const visible = attached.filter(([, surface]) => surface.visible);
    const chosen = visible.length > 0 ? visible : attached;
    for (const [key, surface] of chosen) {
      surface.setHtml(renderChatHtml(surface.webview, createNonce(), key, this.mermaidAssetUri(surface.webview)));
    }
    if (chosen.length > 0) {
      log(`${LOG_PREFIX}: reloaded webview surface(s): ${chosen.map(([key]) => key).join(', ')}`);
    }
    return chosen.map(([key]) => key);
  }

  detach(): void {
    this.detachSurface('view');
  }

  detachSurface(key: SurfaceKey): void {
    this.surfaces.delete(key);
    this.surfaceFocused.delete(key);
    if (this.lastActive === key) {
      this.lastActive = this.surfaces.has('view')
        ? 'view'
        : (this.surfaces.has('editor') ? 'editor' : null);
    }
    // [CUSTOM- Last surface gone: any permission card still
    // waiting for a click is now unreachable, and the agent is blocked on it.
    // The bridge moves those prompts to the dialog instead of hanging.
    if (this.attachedCount === 0) {
      this.permissionBridge?.onPresenterLost();
      // [CUSTOM- 表单同理：没有面能画，就退回弹框，别让 agent 干等。
      this.elicitationBridge?.onPresenterLost();
    }
  }

  /** Zero means there is nowhere to render; every push must bail out. */
  private get attachedCount(): number {
    return this.surfaces.size;
  }

  onFocusChanged(ctx: PanelContext): void {
    this.focused = ctx;
    this.pushFocus();
  }

  hasContent(): boolean {
    return this.transcripts.hasContent(this.focused.agentName);
  }

  attachFile(uri: vscode.Uri): void {
    const sessionId = this.focused.sessionId;
    if (!sessionId) {
      void vscode.window.showWarningMessage('Attach File: no session is focused.');
      return;
    }
    this.addAttachments(sessionId, [{ path: uri.fsPath, name: basename(uri.fsPath) }]);
    // 提到「最近交互过的面」而不是固定的侧边栏视图。
    // 旧写法 `view?.show?.(true)` 对 WebviewPanel 会静默失效（面板没有 `show`），
    // 表现为附件 chip 不显示也不报错。
    const surface = this.surfaces.get(this.lastActive ?? 'view') ?? this.surfaces.values().next().value;
    surface?.reveal(true);
  }

  /**
   * [CUSTOM-20261029] Ask the visible panel to show `#stopConfirm` instead of
   * cancelling directly. Used by the view-title Stop button and the command
   * palette (both used to call `SessionManager.cancelTurn` straight away).
   *
   * Returns false when no surface is showing this session — the caller then
   * falls back to a non-modal native warning. Returns true when there is
   * nothing to stop (the turn already ended), so the caller does nothing.
   */
  requestStop(sessionId: string): boolean {
    if (!this.sessionManager.isTurnInFlight(sessionId)) { return true; }
    let sent = false;
    for (const surface of this.surfaces.values()) {
      if (!this.isSurfaceShowing(surface, sessionId)) { continue; }
      // Targeted + immediate: a confirmation bar must not wait for the outbox frame.
      this.post({ type: 'stopAsk', sessionId }, surface.key);
      sent = true;
    }
    return sent;
  }

  /**
   * [CUSTOM- Add attachments to a session's pending list.
   *
   * Extracted from `attachFile` so the drag-and-drop path can share it — that
   * path must NOT reveal a surface, because the drop already happened on a
   * visible one and raising another panel would steal focus for no reason.
   */
  private addAttachments(sessionId: string, incoming: Attachment[]): void {
    const list = this.attachments.get(sessionId) ?? [];
    for (const attachment of incoming) {
      // [CUSTOM- 去重按**引用**而不是按路径：同一个文件可以引用**多段**
      // （`foo.cs:12-40` 与 `foo.cs:5-9` 是两条引用，用户明确要求）。拖拽/粘贴没有区间，
      // 于是它们仍然按路径去重（同一条路径拖两次只留一份）。
      if (!list.some(existing => sameReference(existing, attachment))) { list.push(attachment); }
    }
    this.attachments.set(sessionId, list);
    this.post({ type: 'attachments', sessionId, attachments: list });
  }

  /** Files dropped onto (or pasted into) the panel. */
  private handleAttachPaths(sessionId: string, paths: unknown, meta?: unknown): void {
    if (!Array.isArray(paths)) { return; }
    const labels = Array.isArray(meta) ? (meta as Array<{ name?: unknown; lineStart?: unknown; lineEnd?: unknown; kind?: unknown }>) : [];
    const incoming: Attachment[] = [];
    for (let i = 0; i < paths.length; i++) {
      const raw = paths[i];
      if (typeof raw !== 'string' || raw.length === 0) { continue; }
      const m = labels[i] ?? {};
      const lineStart = typeof m.lineStart === 'number' ? m.lineStart : undefined;
      const lineEnd = typeof m.lineEnd === 'number' ? m.lineEnd : undefined;
      // [CUSTOM- 显示名优先用调用方给的（编辑器那条带行区间），否则 basename。
      const name = typeof m.name === 'string' && m.name.length > 0 ? m.name : basename(raw);
      // [CUSTOM- 目录引用（'Files or folders' 的目录选择器）单独标记，客户端据此换图标、
      // 并取消"点 chip 打开文件"（对目录 openTextDocument 会失败）。
      const kind = m.kind === 'folder' ? 'folder' as const : undefined;
      incoming.push({ path: raw, name, ...(kind ? { kind } : {}), ...(lineStart ? { lineStart, lineEnd } : {}) });
    }
    if (incoming.length === 0) { return; }
    this.addAttachments(sessionId, incoming);
    log(`${LOG_PREFIX}: attached ${incoming.length} dropped/pasted file(s) to ${sessionId}`);
  }

  // [CUSTOM- 剪贴板/拖入的位图：剥离 data URL 前缀后把 base64 存进 imageData，
  // 附件列表里只放轻量 chip（path=合成 id）。发送时由 handleSendPrompt 拼成 image 块。
  private handleAttachImage(sessionId: string, id: string, name: string, mimeType: string, dataUrl: string): void {
    if (!id) { return; }
    const data = stripDataUrlPrefix(dataUrl);
    if (!data) {
      log(`${LOG_PREFIX}: attachImage dropped ${id}: no base64 payload`);
      return;
    }
    let map = this.imageData.get(sessionId);
    if (!map) { map = new Map(); this.imageData.set(sessionId, map); }
    map.set(id, { data, mimeType });
    this.addAttachments(sessionId, [{ path: id, name, kind: 'image', mimeType }]);
    log(`${LOG_PREFIX}: attached image ${id} to ${sessionId}`);
  }

  onMessage(message: unknown, from: SurfaceKey = 'view'): void {
    const msg = message as Partial<ChatToExt> & { type?: string };
    if (!msg || typeof msg.type !== 'string') { return; }
    if (from === 'side' && !SIDE_MESSAGE_TYPES.has(msg.type)) { return; }
    if (from !== 'side') { this.lastActive = from; }

    switch (msg.type) {
      case 'ready':
        this.pushBoot(from);
        return;
      case 'openSide': {
        if (from === 'side') { return; }
        const sourceSessionId = (msg as { sessionId?: string }).sessionId ?? '';
        const source = sessionOf(this.sessionManager, sourceSessionId);
        if (!source || source.sideChat || this.surfaceFocused.get(from) !== sourceSessionId) { return; }
        const selectedText = (msg as { selectedText?: unknown }).selectedText;
        const opener = this.sideChatOpener;
        if (!opener) {
          this.reportError(sourceSessionId, new Error('Side Chat is not available.'));
          return;
        }
        void opener.open(sourceSessionId, typeof selectedText === 'string' ? selectedText : undefined)
          .catch(e => this.reportError(sourceSessionId, e));
        return;
      }
      case 'sideFocus': {
        if (from !== 'side') { return; }
        const sessionId = (msg as { sessionId?: string }).sessionId ?? '';
        const opener = this.sideChatOpener;
        if (!opener?.has(sessionId)) { return; }
        opener.activate(sessionId);
        return;
      }
      case 'sideClose': {
        if (from !== 'side') { return; }
        const sessionId = (msg as { sessionId?: string }).sessionId ?? '';
        const opener = this.sideChatOpener;
        if (!opener?.has(sessionId)) { return; }
        void opener.close(sessionId).catch(e => this.reportError(sessionId, e));
        return;
      }
      case 'newSession': {
        // 修「+ 按钮点了没反应」。
        // 原先这里调 `connectToAgent(agentName)`，而它的语义是**已有会话就复用**
        // （SessionManager.connectToAgent：liveIds.length > 0 时只 focusSession），
        // 于是「开新会话」在有会话时退化成「聚焦已有会话」。开新会话必须走
        // newConversation → createSession —— 那才是 010 引入的原子操作。
        const agentName = (msg as { agentName?: string }).agentName ?? this.focused.agentName;
        if (!agentName) {
          this.reportError(null, new Error(
            'No agent to start a session with. Connect one in the Agents view first.'));
          return;
        }
        void this.sessionManager.newConversation(agentName).catch(e => this.reportError(null, e));
        return;
      }


      // 面板内的「连接」与「历史会话」。
      // 都按设计不带 sessionId（要用它们时往往根本没有聚焦会话），所以在守卫之前处理。
      case 'connectAgent': {
        this.handleConnectAgent((msg as { agentName?: string }).agentName);
        return;
      }
      // [CUSTOM- 上下文 Tip 的「用量面板」：只打开 Dashboard 视图，不读写会话，
      // 因此与 connectAgent 同区（守卫之前）。
      case 'openDashboard': {
        void vscode.commands.executeCommand('vac-dashboard.focus');
        return;
      }
      case 'listHistory': {
        void this.handleListHistory(
          (msg as { agentName?: string }).agentName,
          // [CUSTOM- The directory the CLIENT's address bar is showing —
          // the only correct source for a draft page (drafts are client-local, 058).
          (msg as { cwd?: string }).cwd,
        );
        return;
      }
      // 按过滤目录补扫磁盘（非会话作用域，守卫前）。
      case 'supplementHistory': {
        void this.handleSupplementHistory(
          (msg as { agentName?: string }).agentName,
          (msg as { cwd?: string }).cwd ?? '',
        );
        return;
      }
      // [CUSTOM- 会话恢复的三条（都非会话作用域：快照里的会话此刻都还没活）。
      case 'startRestore': {
        // 「开始恢复」：快照**留着**（下一次重载还要用），本次不再问了 —— 客户端负责建那些"未加载"的
        // 本地 tab（懒恢复：点开才 load）。宿主这边只做一件事：把**上次聚焦的那条**现在就加载起来，
        // 好让面板一恢复就有内容（那也正是用户刚刚在看的那个会话）。
        const snapshot = this.openSessions;
        const sessions = snapshot?.sessions ?? [];
        const target = snapshot?.focused && sessions.some(s => s.sessionId === snapshot.focused)
          ? snapshot.focused
          : sessions[0]?.sessionId;
        this.restoreDismissed = true;
        this.restoreQueue = sessions.filter(s => s.sessionId !== target);
        log(`${LOG_PREFIX}: restoring the open-session snapshot (${sessions.length} tab(s), loading ${target ?? 'none'} now)`);
        if (target) {
          const entry = sessions.find(s => s.sessionId === target);
          if (entry) {
            // [CUSTOM- 2026-12-02 The client keeps a "Restoring…" card up until this
            // comes back. It must fire on success AND failure, or the card never
            // leaves the restoring phase.
            void this.openSnapshotSession(entry).then(
              ok => {
                this.post({ type: 'restoreFinished', sessionId: target, ok, snapshot: true }, from);
                this.restoreRemainingSnapshotSessions();
              },
              () => {
                this.post({ type: 'restoreFinished', sessionId: target, ok: false, snapshot: true }, from);
                this.restoreRemainingSnapshotSessions();
              },
            );
          } else {
            this.post({ type: 'restoreFinished', sessionId: target, ok: false, snapshot: true }, from);
            this.restoreRemainingSnapshotSessions();
          }
        } else {
          this.post({ type: 'restoreFinished', sessionId: '', ok: false, snapshot: true }, from);
        }
        return;
      }
      case 'dismissSessions':
        // 「开始新的」：用户不要这些 tab 了 —— 清掉快照，别再拿它问。
        this.restoreDismissed = true;
        this.openSessions = null;
        this.restoreQueue = [];
        // 排队中的防抖写入可能在清空后再把旧快照写回来（New session 不建会话，没有后续
        // session-created 去覆盖它），先取消。
        if (this.snapshotTimer) { clearTimeout(this.snapshotTimer); this.snapshotTimer = null; }
        this.globalState?.update(OPEN_SESSIONS_KEY, undefined);
        // 另一个已打开的面也要把恢复卡片撤掉（它靠随后的 connectAgent/focus 间接退场的旧路径
        // 已被 New session 的草稿页取代）。
        this.post({ type: 'sessionsDismissed' });
        log(`${LOG_PREFIX}: open-session snapshot dismissed`);
        return;
      case 'forgetRestorable': {
        const sessionId = (msg as { sessionId?: unknown }).sessionId;
        if (typeof sessionId === 'string') {
          this.restoreQueue = this.restoreQueue.filter(s => s.sessionId !== sessionId);
        }
        if (typeof sessionId === 'string' && this.openSessions) {
          this.openSessions = {
            ...this.openSessions,
            sessions: this.openSessions.sessions.filter(s => s.sessionId !== sessionId),
          };
          this.globalState?.update(OPEN_SESSIONS_KEY, this.openSessions);
        }
        return;
      }
      // 历史列表的归档 / 改名（会话 tab 右键菜单的 Rename
      // 走同一条 `renameSession`）。两条都**必须**在会话守卫之前：列表里的行大多不是活会话，
      // verifySession 只认 live 的，放在守卫后会整条丢掉。
      // 动作由宿主做（改名走原生输入框 —— webview 里没有等价控件），做完回一条 `sessionAction`
      // 让客户端**就地**更新列表；不重发整份 history，因为那会重置用户选的目录过滤。
      case 'archiveSession': {
        const id = (msg as { sessionId?: unknown }).sessionId;
        if (typeof id !== 'string' || !id) { return; }
        void this.updateSessionLabel(id, { archived: true }).then(() => {
          this.post({ type: 'sessionAction', action: 'archive', sessionId: id });
        });
        return;
      }
      case 'renameSession': {
        const id = (msg as { sessionId?: unknown }).sessionId;
        if (typeof id !== 'string' || !id) { return; }
        const current = (msg as { currentTitle?: unknown }).currentTitle;
        const title = (msg as { title?: unknown }).title;
        void this.handleRenameSession(
          id,
          typeof current === 'string' ? current : '',
          typeof title === 'string' ? title : undefined,
        );
        return;
      }
      // [CUSTOM- 真删除一条会话（历史列表行）。与 archiveSession 同区：**在 verifySession 守卫
      // 之前处理** —— 历史行大多不是活会话，守卫会把它整条丢掉。
      case 'deleteSession': {
        const id = (msg as { sessionId?: unknown }).sessionId;
        if (typeof id !== 'string' || !id) { return; }
        const requested = (msg as { agentName?: unknown }).agentName;
        const agentName = this.panelAgent(typeof requested === 'string' && requested ? requested : undefined);
        if (!agentName) { return; }
        void this.handleDeleteSession(agentName, id);
        return;
      }
      case 'setRestorePref':
        void this.handleSetRestorePref((msg as { value?: unknown }).value);
        return;
      case 'openHistorySession': {
        const sessionId = (msg as { sessionId?: string }).sessionId ?? '';
        const tracked = (msg as { trackRestore?: boolean }).trackRestore === true;
        const request = this.handleOpenHistorySession(
          (msg as { agentName?: string }).agentName ?? '',
          sessionId,
          // [CUSTOM- The row carries the session's own directory;
          // see handleOpenHistorySession for why it matters.
          (msg as { cwd?: string }).cwd || undefined,
          // [CUSTOM- And its title, so the tab matches the list.
          (msg as { title?: string }).title || undefined,
          // [CUSTOM- The CLIENT was on a draft page: that draft is what
          // steps aside, not the session the host still has focused.
          !!(msg as { fromDraft?: boolean }).fromDraft,
          // [CUSTOM- 恢复多个会话时：**别**关掉当前聚焦的那个（099 的替换语义不适用）。
          !!(msg as { keepOthers?: boolean }).keepOthers,
        );
        if (tracked) {
          void request.then(
            ok => this.post({ type: 'restoreFinished', sessionId, ok }, from),
            error => {
              this.reportError(null, error);
              this.post({ type: 'restoreFinished', sessionId, ok: false }, from);
            },
          );
        } else {
          void request.catch(error => this.reportError(null, error));
        }
        return;
      }

      // 草稿页：同样按设计不带 sessionId
      // （草稿就是"还没有会话"），所以在守卫之前处理。
      case 'listDirectoryChoices':
        void this.handleListDirectoryChoices((msg as { agentName?: string }).agentName, from);
        return;
      // [CUSTOM- 目录抽屉「Recently used」的删除（2026-10-28）。非会话作用域（草稿页也要能删）：
      // 记下这条路径并重发候选，客户端那边点完立刻把行拿掉、这里只是让它在下次也消失。
      case 'removeRecentDirectory':
        void this.handleRemoveRecentDirectory((msg as { path?: string }).path, from);
        return;
      // [CUSTOM- 目录抽屉的收藏开关（2026-12-07）。与 removeRecentDirectory 同为非会话作用域：
      // 草稿页也要能收藏，宿主记下后重发候选。
      case 'setDirectoryFavorite':
        void this.handleSetDirectoryFavorite(
          (msg as { path?: string }).path,
          (msg as { favorite?: unknown }).favorite === true,
          from,
        );
        return;
      case 'pickDirectory':
        // [CUSTOM- purpose 区分「选 cwd」还是「选 additionalDirectories」，随应答回传。
        void this.handlePickDirectory(from, (msg as { purpose?: 'cwd' | 'additionalDirectories' }).purpose);
        return;
      case 'pickFiles':
        // [CUSTOM- 'Files or folders'：文件 / 目录选择器（win32 不能同一个对话框里都选）。
        void this.handlePickFiles(from, (msg as { kind?: 'files' | 'folders' }).kind);
        return;
      case 'createDraftAndSend':
        void this.handleCreateDraftAndSend(
          (msg as { draftId?: string }).draftId ?? '',
          (msg as { agentName?: string }).agentName,
          (msg as { cwd?: string }).cwd,
          (msg as { text?: string }).text ?? '',
          (msg as { configSelections?: Array<{ configId: string; value: string }> }).configSelections ?? [],
          // [CUSTOM- 草稿页攒下的附件（草稿还没有会话，客户端先本地拿着）。
          (msg as { images?: Array<{ id: string; name: string; mimeType: string; dataUrl: string }> }).images ?? [],
          (msg as { paths?: string[] }).paths ?? [],
          // [CUSTOM- 与 paths 平行：标记草稿里哪些引用是目录，以及显示名/行区间。
          (msg as { pathMeta?: Array<{ kind?: 'folder'; name?: string; lineStart?: number; lineEnd?: number }> }).pathMeta ?? [],
          // [CUSTOM- 草稿页显式勾选的额外根目录（多根工作区）。
          (msg as { additionalDirectories?: string[] }).additionalDirectories ?? [],
          from,
          // [CUSTOM- 草稿页选中的模型所属提供商（见 ModelProviders）：会话建在派生连接上。
          (msg as { providerId?: string }).providerId,
          // [CUSTOM- 草稿页选中的子代理模型（缺省 = 跟随主模型）。
          (msg as { subagentModel?: string }).subagentModel,
        );
        return;
      // [CUSTOM- 草稿页的输入卡该显示什么（模式/模型/命令）。同区、同样不带
      // sessionId —— 放守卫之后会被静默丢弃（§5.4 规则二）。
      case 'listDraftOptions':
        this.handleListDraftOptions(
          (msg as { agentName?: string }).agentName,
          (msg as { draftId?: string }).draftId ?? '',
          from,
        );
        return;

      // --- NOT session-scoped: must be handled BEFORE the guard below -----
      // These carry no top-level `sessionId` by design, so routing them
      // through `verifySession` dropped every one of them — which is what made
      // markdown rendering (and therefore code blocks, Copy buttons and links)
      // dead on arrival.
      case 'renderMarkdown': {
        const items = (msg as { items?: RenderMarkdownItem[] }).items ?? [];
        this.handleRenderMarkdown(items.filter(item => !!item && this.canSurfaceAccess(from, item.sessionId)));
        return;
      }
      case 'copy': {
        // [CUSTOM- 复制是用户动作、频率低，但**失败必须留痕**：此前是裸 `void writeText`，
        // 剪贴板拒绝/超时只在渲染进程里变成一个没人看的 unhandled rejection ⇒ 界面表现
        // 就是"点了 Copy 没反应"，两进程都没有一行日志。
        const raw = (msg as { text?: unknown }).text;
        const text = typeof raw === 'string' ? raw : '';
        void vscode.env.clipboard.writeText(text).then(undefined, (e: unknown) => {
          log(`${LOG_PREFIX}: clipboard write failed (${text.length} chars): ${String(e)}`);
        });
        log(`${LOG_PREFIX}: copied ${text.length} char(s) to the clipboard`);
        return;
      }
      // [CUSTOM- NOT session-scoped: forward to the output channel.
      case 'clientLog': {
        const level = (msg as { level?: string }).level ?? 'info';
        const text = (msg as { message?: string }).message ?? '';
        log(`${LOG_PREFIX}: client(${level}): ${text}`);
        return;
      }
      // [CUSTOM- Outline pin/width prefs: NOT session-scoped, persist
      // to globalState so they survive webview disposal (window reload / editor panel).
      case 'setUiPref': {
        // [CUSTOM- **合并**而不是重建。原先这里按消息里的字段重建整个对象 ——
        // 那时只有一个写者（大纲）。现在有了第二个（tab 手工顺序），重建会把对方那一半抹掉
        // （同一条记录两个写者 = 后到的赢，而"赢"的代价是另一项被重置）。
        const scope: UiPrefsScope = from === 'side' ? 'side' : 'main';
        const previous = this.projectUiPrefs(scope);
        const mode = (msg as { outlineMode?: unknown }).outlineMode;
        const outlineWidth = Number((msg as { outlineWidth?: unknown }).outlineWidth);
        const tabOrder = (msg as { tabOrder?: unknown }).tabOrder;
        // [CUSTOM- 2026-12-03] 页签分组（组定义 / 归属 / 收起）与 tabOrder 同一条记录。
        const tabGroups = (msg as { tabGroups?: unknown }).tabGroups;
        // [CUSTOM- Times（第三个写者，同一条记录）：整份表 + 一个默认值。
        const timesBySession = (msg as { timesBySession?: unknown }).timesBySession;
        const timesDefault = (msg as { timesDefault?: unknown }).timesDefault;
        // [CUSTOM- Tail（消息面板自动追尾，第六个写者）：与 Times 完全同一形态。
        const tailBySession = (msg as { tailBySession?: unknown }).tailBySession;
        const tailDefault = (msg as { tailDefault?: unknown }).tailDefault;
        // [CUSTOM- 大纲侧栏的"按会话开/关"（第四个写者，同一形状）。
        const outlineOpenBySession = (msg as { outlineOpenBySession?: unknown }).outlineOpenBySession;
        const outlineOpenDefault = (msg as { outlineOpenDefault?: unknown }).outlineOpenDefault;
        const outlineTab = (msg as { outlineTab?: unknown }).outlineTab;
        // [CUSTOM- 新输出自动展开（第五个写者，同一形状：按会话 + 默认值 + 全局卡片类型）。
        const autoExpandBySession = (msg as { autoExpandBySession?: unknown }).autoExpandBySession;
        const autoExpandDefault = (msg as { autoExpandDefault?: unknown }).autoExpandDefault;
        const autoExpandKinds = (msg as { autoExpandKinds?: unknown }).autoExpandKinds;
        const autoExpandToolHeight = (msg as { autoExpandToolHeight?: unknown }).autoExpandToolHeight;
        const autoExpandThoughtHeight = (msg as { autoExpandThoughtHeight?: unknown }).autoExpandThoughtHeight;
        // [CUSTOM- 2026-10-21 第二批设置：子代理分组、输入卡尺寸、发送键、默认模型。
        const flatTools = (msg as { flatTools?: unknown }).flatTools;
        const composerMaxWidth = (msg as { composerMaxWidth?: unknown }).composerMaxWidth;
        const inputMaxHeight = (msg as { inputMaxHeight?: unknown }).inputMaxHeight;
        const userMessageMaxHeight = (msg as { userMessageMaxHeight?: unknown }).userMessageMaxHeight;
        const sendKey = (msg as { sendKey?: unknown }).sendKey;
        const defaultModelByAgent = (msg as { defaultModelByAgent?: unknown }).defaultModelByAgent;
        const defaultEffortByAgent = (msg as { defaultEffortByAgent?: unknown }).defaultEffortByAgent;
        // [CUSTOM- **先整份继承，再逐项覆盖**。原先这里只列了"这一轮认识的字段"，
        // 于是消息里没带的项（设置面板写的 markdownStyle / flatTools / sendKey /
        // recentDirectoryLimit）会被静默抹掉 —— 用户现象：改完 Markdown style 再点
        // 地址栏 Tail，样式退回默认。以后新增字段也不用再回来补一行。
        const next: UiPrefs = {
          ...previous,
          outlineMode: mode === undefined
            ? previous.outlineMode
            : (mode === 'sidebar' ? 'sidebar' : 'popup'),
          outlineWidth: Number.isFinite(outlineWidth) ? outlineWidth : previous.outlineWidth,
        };
        // 缺的字段 = 这一轮没改它 ⇒ 保留上一次的值。**从没写过的**那一项不落进记录里
        // （undefined 键会让 globalState 里那条记录读起来像"写过但没值"，也会让断言多出一堆噪声）。
        const order = tabOrder === undefined ? previous.tabOrder : sanitizeTabOrder(tabOrder);
        if (order !== undefined) { next.tabOrder = order; }
        // An object (even `{}`) is an explicit write: deleting every group must persist.
        // Only a missing field means "this message did not touch groups".
        const groups = tabGroups === undefined ? previous.tabGroups : sanitizeTabGroups(tabGroups);
        if (groups !== undefined) { next.tabGroups = groups; }
        const times = timesBySession === undefined ? previous.timesBySession : sanitizeSessionFlags(timesBySession);
        if (times !== undefined) { next.timesBySession = times; }
        const def = timesDefault === undefined ? previous.timesDefault : timesDefault === true;
        if (def !== undefined) { next.timesDefault = def; }
        const tailMap = tailBySession === undefined ? previous.tailBySession : sanitizeSessionFlags(tailBySession);
        if (tailMap !== undefined) { next.tailBySession = tailMap; }
        const tailDef = tailDefault === undefined ? previous.tailDefault : tailDefault === true;
        if (tailDef !== undefined) { next.tailDefault = tailDef; }
        const openMap = outlineOpenBySession === undefined
          ? previous.outlineOpenBySession
          : sanitizeSessionFlags(outlineOpenBySession);
        if (openMap !== undefined) { next.outlineOpenBySession = openMap; }
        const openDef = outlineOpenDefault === undefined ? previous.outlineOpenDefault : outlineOpenDefault === true;
        if (openDef !== undefined) { next.outlineOpenDefault = openDef; }
        if (outlineTab !== undefined) { next.outlineTab = outlineTab === 'cards' ? 'cards' : 'messages'; }
        const expandMap = autoExpandBySession === undefined
          ? previous.autoExpandBySession
          : sanitizeSessionFlags(autoExpandBySession);
        if (expandMap !== undefined) { next.autoExpandBySession = expandMap; }
        const expandDef = autoExpandDefault === undefined ? previous.autoExpandDefault : autoExpandDefault === true;
        if (expandDef !== undefined) { next.autoExpandDefault = expandDef; }
        const kinds = autoExpandKinds === undefined
          ? previous.autoExpandKinds
          : sanitizeAutoExpandKinds(autoExpandKinds);
        if (kinds !== undefined) { next.autoExpandKinds = kinds; }
        const toolHeight = autoExpandToolHeight === undefined
          ? previous.autoExpandToolHeight
          : clampExpandHeight(autoExpandToolHeight, 360);
        if (toolHeight !== undefined) { next.autoExpandToolHeight = toolHeight; }
        const thoughtHeight = autoExpandThoughtHeight === undefined
          ? previous.autoExpandThoughtHeight
          : clampExpandHeight(autoExpandThoughtHeight, 240);
        if (thoughtHeight !== undefined) { next.autoExpandThoughtHeight = thoughtHeight; }
        if (flatTools !== undefined) { next.flatTools = flatTools === true; }
        // [CUSTOM- 2026-11-16] 记录区搜索的 All cards 勾选：全局偏好（Main/Side 共用）。
        const findAllCards = (msg as { findAllCards?: unknown }).findAllCards;
        if (findAllCards !== undefined) { next.findAllCards = findAllCards === true; }
        const width = composerMaxWidth === undefined
          ? previous.composerMaxWidth
          : clampNumber(composerMaxWidth, 360, 1200, 720);
        if (width !== undefined) { next.composerMaxWidth = width; }
        const height = inputMaxHeight === undefined
          ? previous.inputMaxHeight
          : clampNumber(inputMaxHeight, 80, 800, 320);
        if (height !== undefined) { next.inputMaxHeight = height; }
        const userHeight = userMessageMaxHeight === undefined
          ? previous.userMessageMaxHeight
          : clampNumber(userMessageMaxHeight, 0, 1200, 360);
        if (userHeight !== undefined) { next.userMessageMaxHeight = userHeight; }
        if (sendKey !== undefined) { next.sendKey = sendKey === 'ctrlEnter' ? 'ctrlEnter' : 'enter'; }
        const models = defaultModelByAgent === undefined
          ? previous.defaultModelByAgent
          : sanitizeStringMap(defaultModelByAgent);
        if (models !== undefined) { next.defaultModelByAgent = models; }
        const efforts = defaultEffortByAgent === undefined
          ? previous.defaultEffortByAgent
          : sanitizeStringMap(defaultEffortByAgent);
        if (efforts !== undefined) { next.defaultEffortByAgent = efforts; }
        const recentLimit = (msg as { recentDirectoryLimit?: unknown }).recentDirectoryLimit;
        if (recentLimit !== undefined) {
          next.recentDirectoryLimit = ChatPanelHost.clampRecentDirectories(recentLimit);
        }
        const markdownStyle = (msg as { markdownStyle?: unknown }).markdownStyle;
        if (markdownStyle !== undefined) { next.markdownStyle = resolveMarkdownStyle(markdownStyle); }
        this.commitUiPrefs(scope, next);
        return;
      }
      // [CUSTOM- 设置面板（2026-10-21）：与 setUiPref 一样**非会话作用域**，放在
      // verifySession 守卫之前。宿主是唯一写者：配置项写 VS Code 设置，面板项写 UiPrefs；
      // 每次写完都把整张表重发一遍，两个面看到的是同一份真值。
      case 'getSettings': {
        this.postSettings();
        return;
      }
      case 'setSetting': {
        const key = String((msg as { key?: unknown }).key ?? '');
        void this.handleSetSetting(key, (msg as { value?: unknown }).value).catch(e => this.reportError(null, e));
        return;
      }
      // [CUSTOM- 自定义模型列表的 compare-and-set 写入（非会话作用域）。宿主按请求顺序
      // 串行处理：基线不匹配就不写，回执里带上当前生效层，由客户端决定 Reload / Overwrite。
      case 'setModelList': {
        const rawId = (msg as { requestId?: unknown }).requestId;
        const requestId = typeof rawId === 'string' ? rawId : '';
        const baseline = (msg as { baseline?: unknown }).baseline;
        if (!requestId || typeof baseline !== 'string') { return; }
        this.handleSetModelList(
          requestId,
          baseline,
          (msg as { value?: unknown }).value,
          (msg as { force?: unknown }).force === true,
        );
        return;
      }
      // [CUSTOM- 提供商分组列表（`vac.modelProviders`）的写入：与 setModelList 同一条 CAS 语义。
      case 'setProviderList': {
        const rawId = (msg as { requestId?: unknown }).requestId;
        const requestId = typeof rawId === 'string' ? rawId : '';
        const baseline = (msg as { baseline?: unknown }).baseline;
        if (!requestId || typeof baseline !== 'string') { return; }
        this.handleSetProviderList(
          requestId,
          baseline,
          (msg as { value?: unknown }).value,
          (msg as { force?: unknown }).force === true,
        );
        return;
      }
      case 'settingAction': {
        const action = String((msg as { action?: unknown }).action ?? '');
        const key = (msg as { key?: unknown }).key;
        const layer = (msg as { layer?: unknown }).layer;
        void this.handleSettingAction(
          action,
          typeof key === 'string' ? key : undefined,
          layer === 'workspace' || layer === 'user' || layer === 'global' ? layer : undefined,
        ).catch(e => this.reportError(null, e));
        return;
      }
      // [CUSTOM- The start card's auto-connect switch. NOT session-scoped
      // (the switch is exactly what you reach for when there is no session), so it is
      // handled here, before the verifySession guard (§5.4 rule 2).
      case 'setAutoConnect': {
        void this.handleSetAutoConnect((msg as { value?: unknown }).value === true);
        return;
      }
      case 'openLink':
        void this.handleOpenLink((msg as { href?: string }).href ?? '');
        return;
      // [CUSTOM-20261029] 引用标签在草稿页也能点（还没有会话），所以放在守卫之前。
      // 带 sessionId 的消息仍按旧语义校验：会话已不存在就丢弃，避免按错目录解析相对路径。
      // [CUSTOM- Alt+T：还原上一个关闭的会话。面板级动作（不绑定会话），
      // 因此必须放在下面"必须有活会话"的那张表之前。
      case 'restoreLastClosed':
        this.restoreLastClosed();
        return;
      case 'openFile': {
        const requested = (msg as { sessionId?: unknown }).sessionId;
        const requestedSession = typeof requested === 'string' && requested ? requested : undefined;
        if (requestedSession && !this.canSurfaceAccess(from, requestedSession)) {
          log(`${LOG_PREFIX}: dropped openFile for inaccessible session ${requestedSession}`);
          return;
        }
        void this.handleOpenFile(
          requestedSession,
          (msg as { path?: string }).path ?? '',
          (msg as { line?: number }).line,
          (msg as { endLine?: number }).endLine,
        );
        return;
      }
      // [CUSTOM- 会话 tab 右键「Open working directory」：交给系统的文件管理器
      // （与设置里的 Open log / agent cache 同一个出口）。路径没带或不存在时只记日志，
      // 不去猜"用户到底想打开哪个目录"。
      case 'openDirectory': {
        const path = ((msg as { path?: unknown }).path ?? '').toString().trim();
        if (!path) { return; }
        void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path))
          .then(undefined, (e: unknown) => {
            log(`${LOG_PREFIX}: could not open directory ${path}: ${String(e)}`);
          });
        return;
      }
      case 'executeCommand':
        log(`${LOG_PREFIX}: ignoring webview executeCommand (no allowlist yet)`);
        return;
      default:
        break;
    }

    // Everything below is session-scoped and must name a live session.
    const sessionId = verifySession(this.sessionManager, msg as { sessionId?: string });
    if (!sessionId || !this.canSurfaceAccess(from, sessionId)) {
      log(`${LOG_PREFIX}: dropped ${msg.type} for inaccessible session ${String((msg as { sessionId?: string }).sessionId)}`);
      return;
    }

    switch (msg.type) {
      case 'sendPrompt':
        void this.handleSendPrompt(sessionId, (msg as { text?: string }).text ?? '');
        return;
      case 'setSubagentModel': {
        const raw = (msg as { modelId?: unknown }).modelId;
        const next = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
        const session = sessionOf(this.sessionManager, sessionId);
        if (!session || !profileFor(getAgentKind(session.agentName)).subagentModel) {
          this.pushMeta(sessionId);
          return;
        }
        this.choiceSilence.add(sessionId);
        const pending = this.sessionManager.setSubagentModel(sessionId, next);
        this.pushMeta(sessionId);
        void pending
          .then(() => {
            this.choiceSilence.delete(sessionId);
            const state = this.choiceState(sessionId);
            if (state) { this.choices.set(sessionId, state); }
            this.rememberAgentOptions(sessionId);
            this.pushMeta(sessionId);
            this.refreshSessions();
          })
          .catch(e => {
            this.choiceSilence.delete(sessionId);
            const state = this.choiceState(sessionId);
            if (state) { this.choices.set(sessionId, state); }
            this.pushMeta(sessionId);
            this.reportError(sessionId, e);
          });
        return;
      }
      case 'cancelTurn':
        void this.sessionManager.cancelTurn(sessionId).catch(e => this.reportError(sessionId, e));
        this.refreshSessions();
        return;
      // [CUSTOM- 2026-10-29] 会话 tab 右键 "Mark as unread"：直接点亮 attention 圆点。
      // 聚焦到该会话时 active-session-changed 会清掉它（与后台输出同一条规则）。
      case 'markUnread':
        this.unread.add(sessionId);
        this.refreshSessions();
        return;
      case 'closeSession': {
        const agentName = sessionOf(this.sessionManager, sessionId)?.agentName;
        if (!agentName) { return; }
        // [CUSTOM- 运行中会话的确认在客户端（见 closeSession 的注释）：×、Delete、
        // 右键 Close、中键四条入口都汇到客户端的 closeModel，一次覆盖全部。
        void this.closeSession(agentName, sessionId);
        return;
      }
      // [CUSTOM- 取消一个 sub-agent 子会话（子会话 id 走 `subagentSessionId`，不是 sessionId）。
      case 'cancelSubagent': {
        const subagentSessionId = (msg as { subagentSessionId?: string }).subagentSessionId ?? '';
        if (!subagentSessionId) { return; }
        void this.sessionManager.cancelSubagent(sessionId, subagentSessionId)
          .catch(e => this.reportError(sessionId, e));
        return;
      }
      // [CUSTOM- Agent map：按需拉取（客户端切到某会话时问一次）。force = 忽略签名，
      // 因为上一个面可能刚把同一份签名发过、而这一面还没有。
      case 'requestAgentMap':
        this.pushAgentMap(sessionId, true);
        return;
      // [CUSTOM- Agent map 面板上的 Stop：只在注册表说这个子 agent 能取消、且仍在跑时
      // 才打 `session/cancel`。子会话 id 是 `agentId`；父会话仍是外层 sessionId。
      case 'stopAgent': {
        const agentId = (msg as { agentId?: string }).agentId ?? '';
        const node = agentId ? this.agentMaps.get(sessionId, agentId) : undefined;
        if (!node || !node.canCancel) { return; }
        if (node.state !== 'running' && node.state !== 'requires_action') { return; }
        void this.sessionManager.cancelSubagent(sessionId, agentId)
          .catch(e => this.reportError(sessionId, e));
        return;
      }
      case 'focusSession':
        // [CUSTOM- `force` — an explicit request from the client must
        // ALWAYS be answered.
        //
        // `SessionManager.focusSession` early-returns when the id is already active
        // (it emits only on a CHANGE), and the host's `focused` is not what the
        // client is showing: **drafts are client-local** (058), so the panel can be
        // sitting on a draft page while our `focused` already names this very
        // session. Without `force` the click produced no event, hence no `focus`
        // reply — and the panel stayed on the draft with a tab that "does nothing".
        // (Same idiom the manager itself uses for the user-visible focus changes of
        // newConversation / loadSession / resume.)
        this.sessionManager.focusSession(sessionId, { force: true });
        return;
      // [CUSTOM- Fork the session at the assistant message the user right-clicked.
      // The panel only sends an entry id; the ACP `messageId` is looked up here so the
      // record wire format does not have to carry it.
      case 'forkFromMessage': {
        const agentName = sessionOf(this.sessionManager, sessionId)?.agentName;
        const entryId = (msg as { entryId?: string }).entryId ?? '';
        const entry = entryId ? this.transcripts.getEntry(sessionId, entryId) : undefined;
        if (!agentName || !entry) { return; }
        const messageId = entry.kind === 'assistant' ? entry.messageId : undefined;
        if (!profileFor(getAgentKind(agentName)).messageFork) {
          this.reportError(sessionId, new Error(`${agentName} cannot fork at a message; copy the whole session instead.`));
          return;
        }
        log(`${LOG_PREFIX}: fork session ${sessionId} at entry ${entryId} (messageId=${messageId ?? 'end'})`);
        void this.sessionManager.forkSession(agentName, sessionId, messageId ? { messageId } : {})
          .then(() => this.refreshSessions())
          .catch(e => this.reportError(sessionId, e));
        return;
      }
      // [CUSTOM- Rewind：把会话截断到这条**用户**记录之前，并把它的正文交回面板。
      // ACP 没有"回退"原语，但可以用 fork 表达同一件事：在**上一条助手回复**处 fork
      // （适配器的 fork 点是含该消息的），新会话的历史就停在用户这条之前。
      // 文件改动不会回退（适配器未通过 ACP 暴露 rewindFiles）。
      case 'rewindTo': {
        void this.rewindTo(sessionId, (msg as { entryId?: string }).entryId ?? '');
        return;
      }
      // [CUSTOM- 会话 tab 右键：在同一个目录里再开一个新会话（目录取源会话的，
      // 额外根目录也一并继承）。新会话照常套用记住的模式/默认模型/默认强度。
      case 'newSessionInDirectory': {
        const source = sessionOf(this.sessionManager, sessionId);
        if (!source) { return; }
        log(`${LOG_PREFIX}: new session beside ${sessionId} in ${source.cwd} (agent ${source.agentName})`);
        void this.sessionManager.createSession(source.agentName, {
          cwd: source.cwd,
          additionalDirectories: source.additionalDirectories,
          focus: true,
        })
          .then(created => {
            if (created.additionalDirectories?.length) {
              this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
                created.agentName, created.sessionId, created.additionalDirectories);
            }
            this.placeSessionAfterInTabOrder(sessionId, created.sessionId);
            this.refreshSessions();
          })
          .catch(e => this.reportError(sessionId, e));
        return;
      }
      // [CUSTOM- 复制会话 = 在末尾 fork（不带 messageId）：新会话继承源会话的
      // 上下文与消息记录，随后由 `openExistingSession` 重放并聚焦。
      case 'duplicateSession': {
        const source = sessionOf(this.sessionManager, sessionId);
        if (!source) { return; }
        log(`${LOG_PREFIX}: duplicating session ${sessionId} (agent ${source.agentName})`);
        void this.sessionManager.forkSession(source.agentName, sessionId)
          .then(forked => {
            if (forked.additionalDirectories?.length) {
              this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
                forked.agentName, forked.sessionId, forked.additionalDirectories);
            }
            this.refreshSessions();
          })
          .catch(e => this.reportError(sessionId, e));
        return;
      }
      case 'detachFile': {
        const path = (msg as { path?: string }).path;
        // [CUSTOM- 带区间 = 只摘那一段（同一个文件的多段引用各自能删）；不带 = 整条路径
        // 全摘（拖拽/粘贴的 chip 没有区间，行为不变）。
        const start = (msg as { lineStart?: unknown }).lineStart;
        const end = (msg as { lineEnd?: unknown }).lineEnd;
        const ranged = typeof start === 'number';
        const list = (this.attachments.get(sessionId) ?? []).filter(a => ranged
          ? !(a.path === path && (a.lineStart ?? 0) === start && (a.lineEnd ?? 0) === (typeof end === 'number' ? end : start))
          : a.path !== path);
        this.attachments.set(sessionId, list);
        if (path) { this.imageData.get(sessionId)?.delete(path); }
        this.post({ type: 'attachments', sessionId, attachments: list });
        return;
      }
      // [CUSTOM- Session-scoped: sits AFTER the guard above.
      case 'attachPath':
        this.handleAttachPaths(
          sessionId,
          (msg as { paths?: unknown }).paths,
          // [CUSTOM- 与 paths 平行的显示名/行区间（只有"编辑器当前文件"那条带）。
          (msg as { meta?: unknown }).meta,
        );
        return;
      // 输入框图片：会话作用域，守卫之后（同 attachPath）。
      case 'attachImage':
        this.handleAttachImage(
          sessionId,
          (msg as { id?: string }).id ?? '',
          (msg as { name?: string }).name ?? 'image',
          (msg as { mimeType?: string }).mimeType ?? 'image/png',
          (msg as { dataUrl?: string }).dataUrl ?? '',
        );
        return;
      case 'setMode':
        void this.sessionManager.setMode(sessionId, (msg as { modeId: string }).modeId)
          // [CUSTOM- Announce the switch in the transcript, not just in
          // the picker: the record is what a reader scrolls back through.
          // [CUSTOM- …and remember it as the user's choice (this is a
          // user action by construction: the message only comes from the panel).
          .then(() => { this.rememberUserMode(sessionId); this.syncChoices(sessionId); this.pushMeta(sessionId); })
          .catch(e => this.reportError(sessionId, e));
        return;
      case 'setModel':
        void this.sessionManager.setModel(sessionId, (msg as { modelId: string }).modelId)
          .then(() => { this.syncChoices(sessionId); this.pushMeta(sessionId); })
          .catch(e => this.reportError(sessionId, e));
        return;
      case 'setConfigOption':
        void this.sessionManager.setConfigOption(
          sessionId,
          (msg as { configId: string }).configId,
          (msg as { value: string }).value,
        )
          // [CUSTOM- Remember only when the option that changed IS the mode
          // (this one message carries model, mode, effort and anything else the agent adds).
          .then(() => {
            const session = sessionOf(this.sessionManager, sessionId);
            const mode = modeOptionOf(session?.configOptions);
            if (mode && mode.id === (msg as { configId: string }).configId) { this.rememberUserMode(sessionId); }
            this.syncChoices(sessionId);
            this.pushMeta(sessionId);
          })
          .catch(e => this.reportError(sessionId, e));
        return;
      // [CUSTOM- 换提供商（2026-12-07）：在目标提供商连接上新开会话，同 cwd / 额外根；
      // 可选把源会话最近若干条消息作为交接上下文。确认框在客户端（菜单点击即弹）。
      case 'continueSessionWithProvider':
        void this.handleContinueSessionWithProvider(
          sessionId,
          (msg as { providerId?: string }).providerId,
          (msg as { modelId?: string }).modelId,
          (msg as { copyContext?: boolean }).copyContext === true,
        );
        return;
      // [CUSTOM- Session-scoped: an `appendText` delta did not line up with the
      // client's copy; answer with the whole entry, to the surface that asked.
      case 'resyncEntry': {
        const entry = this.transcripts.getEntry(sessionId, (msg as { entryId?: string }).entryId ?? '');
        if (entry) {
          this.outbox.flush();
          this.post({ type: 'append', sessionId, entries: [entry] }, from);
        }
        return;
      }
      // [CUSTOM- Session-scoped: it must sit AFTER the guard above.
      case 'needToolView': {
        this.resendToolView(
          sessionId,
          (msg as { entryId?: string }).entryId ?? '',
          (msg as { toolCallId?: string }).toolCallId ?? '',
          from,
        );
        return;
      }
      case 'openTerminal':
        this.handleOpenTerminal(sessionId, (msg as { terminalId?: string }).terminalId ?? '');
        return;
      // [CUSTOM- Session-scoped: it must sit AFTER the guard above.
      // [CUSTOM- 表单回答：与会话作用域守卫之后的位置要求一致。
      case 'elicitationAnswer': {
        const answer = msg as {
          promptId?: string;
          action?: ElicitationAction;
          content?: ElicitationContent;
        };
        if (answer.promptId && answer.action) {
          this.elicitationBridge?.submit(answer.promptId, answer.action, answer.content, sessionId);
        }
        return;
      }
      case 'permissionAnswer': {
        const promptId = (msg as { promptId?: string }).promptId;
        if (promptId) {
          this.permissionBridge?.answer(promptId, (msg as { optionId?: string }).optionId, sessionId);
        }
        return;
      }
      default:
        break;
    }
  }

  dispose(): void {
    // [CUSTOM- Unregister first: an update arriving while the
    // rest of this method runs would otherwise index into state that is being
    // torn down.
    this.sessionUpdateHandler.removeListener(this.updateListener);
    if (this.refreshSoonTimer) { clearTimeout(this.refreshSoonTimer); this.refreshSoonTimer = null; }
    for (const timer of this.agentMapSoonTimers.values()) { clearTimeout(timer); }
    this.agentMapSoonTimers.clear();
    this.outbox.dispose();
    for (const d of this.subscriptions) { d.dispose(); }
    this.subscriptions.length = 0;
    this.surfaces.clear();
    this.surfaceFocused.clear();
    this.lastActive = null;
    this.unread.clear();
    // [CUSTOM- No timers may outlive the host (they would refresh a
    // torn-down panel and keep the extension host awake for nothing).
    for (const timer of this.backgroundTasks.values()) { clearTimeout(timer); }
    this.backgroundTasks.clear();
    for (const timer of this.settleTimers.values()) { clearTimeout(timer); }
    this.settleTimers.clear();
    // setPresenter(null) also cancels every prompt still awaiting an answer:
    // nothing can render or answer them once the host is gone.
    this.permissionBridge?.setPresenter(null);
    this.elicitationBridge?.setPresenter(null);
  }

  // --- Prompt handling -----------------------------------------------------

  private async handleSendPrompt(sessionId: string, text: string, beforeSend?: Promise<void>): Promise<void> {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return; }

    // [CUSTOM- 第二次发言 = 第一次对话已经结束：此刻的标题就是它的名字，冻住。
    // 放在这里而不是"第一轮结束时"：adapter 是在 idle（轮次结束）那一刻才去推标题的，两者几乎
    // 同时到达 —— 在轮次结束处冻结会把刚刚生成的自动命名一起挡在门外（那是它唯一该被采纳的时机）。
    // 等到下一条消息发出时再判，既不抢跑也不迟到。
    if (this.turnsDone.has(sessionId) && !this.titleFrozen.has(sessionId)) {
      this.titleFrozen.add(sessionId);
      log(`${LOG_PREFIX}: session ${sessionId} keeps the title it had after the first exchange`);
    }

    // [CUSTOM- 注入块（<task-notification> 等）虽然是从输入框发出去的，
    // 但仍然是注入块——渲染成蓝色用户气泡一样会误导。发送路径与 replay 路径用同一个
    // 判据（isInjectedChunk）。
    if (isInjectedChunk(text)) {
      const preview = firstLineOf(stripInjectionWrapper(text));
      const entry = this.transcripts.appendNotice(sessionId, 'meta', preview);
      if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
      // 仍然要真的发出去（agent 期待收到这条注入），只是不把它当用户消息渲染。
      // 复用下面的发送逻辑：把 text 原样作为唯一 text block。
    }

    const attachments = this.attachments.get(sessionId) ?? [];
    const images = this.imageData.get(sessionId) ?? new Map();

    // The transcript is the panel's own record; the extension-side store keeps
    // it so the bubble survives a panel switch.
    this.transcripts.ensureSession(sessionId, session.agentName);
    // A new user turn ends any prose the agent was still streaming.
    this.finalizeEntries(sessionId, { only: 'assistant' });
    // [CUSTOM- 图片附件进用户气泡（不再独立成行）——它们是这次提问的
    // 一部分，不是另一条记录。
    // [CUSTOM- **文件引用**同样要进气泡（用户报："引用了文件的消息发出去后，
    // 消息面板里这条用户消息卡片里看不到引用的文件"——它只进了发给 agent 的 blocks，
    // 气泡里没有对应视图）。两处产出一遍算：气泡视图与 blocks 在**同一个循环**里砌出来，
    // uri / `#L` 片段 / name 各只有一个来源（pitfall #19），不会出现"发出去带区间、
    // 气泡里不带"这类两边漂移。
    const blocks: ContentBlock[] = [];
    const attachmentViews: ContentBlockView[] = [];
    if (text.trim().length > 0) { blocks.push({ type: 'text', text }); }
    for (const a of attachments) {
      if (a.kind === 'image') {
        const img = images.get(a.path);
        if (!img) {
          log(`${LOG_PREFIX}: image attachment ${a.path} has no stored bytes`);
          continue;
        }
        blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType });
        const view = toContentView({ type: 'image', data: img.data, mimeType: img.mimeType });
        if (view && view.type === 'image') {
          if (a.name) { view.name = a.name; }
          attachmentViews.push(view);
        }
      } else {
        // ACP `ResourceLink.uri` is a plain string (file:// URI per convention).
        // [CUSTOM- 带选区行区间时挂一个 `#L12-40` 片段：`name` 里已经有它是给人看的，
        // 片段则是让 agent 也能看到"引用的是哪几行"（不认识片段的实现会照旧忽略它）。
        const range = a.lineStart ? `#L${a.lineStart}-${a.lineEnd ?? a.lineStart}` : '';
        const uri = fileUri(a.path).toString() + range;
        blocks.push({ type: 'resource_link', uri, name: a.name });
        // 视图走同一条 uri（toContentView 会认出本地文件并给出 `path`）⇒ 气泡里的 chip
        // 点击走 openFile 通道（039/205 的既有约定）。
        const view = toContentView({ type: 'resource_link', uri, name: a.name });
        if (view && view.type === 'resource_link') { attachmentViews.push(view); }
      }
    }
    // [CUSTOM- 空文字 + 附件时跳过空的气泡。
    // [CUSTOM- 注入块已在上面作为 meta notice 落账，这里不再产生用户气泡。
    if (!isInjectedChunk(text) && text.trim().length > 0) {
      const userEntry = this.transcripts.appendUser(
        sessionId, text, attachmentViews.length > 0 ? attachmentViews : undefined);
      if (userEntry) { this.post({ type: 'append', sessionId, entries: [userEntry] }); }
    } else if (attachmentViews.length > 0) {
      const entry = this.transcripts.appendContent(sessionId, attachmentViews);
      if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
    }

    this.sessionManager.recordFirstPrompt(sessionId, text);

    // 轮次进行中：把这条消息**注入**正在跑的那一轮
    // （Claude Code 的 steering），而不是当第二个 `session/prompt` 发出去。
    //
    // 为什么要单独一条路：steering 是在**同一个**轮次里追加内容，它**不会**产生第二个
    // PromptResponse。走下面的正常路径要么被 SessionManager 的"已有轮次在跑"守卫拒掉
    // （那正是用户报的"任务进行中按回车没反应"），要么 await 一个永远不来的响应
    // （Stop 按钮永不熄灭、finalizeTurn 永不执行）。所以这里把用户气泡落账后**原样返回**：
    // 轮次状态一个都不动，让原来那一轮自己收尾。
    if (this.sessionManager.hasRunningTurn(sessionId) && this.sessionManager.supportsSteering(sessionId)) {
      try {
        const how = await this.sessionManager.steerPrompt(sessionId, blocks);
        if (how === 'steered') {
          // [CUSTOM- Only a send that actually went out consumes the attachments.
          // Clearing them up front lost pasted images when the prompt failed.
          this.clearPendingAttachments(sessionId);
          return;
        }
        // 'idle'：agent 说它没在跑（我们这边的标记陈旧了，例如后台任务）⇒ 落回普通路径。
      } catch (e: any) {
        this.reportError(sessionId, e);
        return;
      }
    }

    // [CUSTOM- How this turn ended, for the turn-done notification
    // (filled in below; `finalizeTurn` runs in the finally, so it has to be declared
    // out here).
    let outcome: TurnOutcome = {};

    try {
      // Start the turn and only THEN refresh: `sendPrompt` registers the
      // in-flight turn synchronously before its first await, so refreshing
      // beforehand would always report `running: false` (no Stop button).
      // [CUSTOM- 新轮次开始：不必再替后台任务"占着"运行中（轮次自己就会报告）。
      // [CUSTOM- 草稿页：界面（标签、清空的输入框、用户气泡）已经先出去了；只有这一发
      // RPC 等配置闸门，因为首轮必须跑在用户选的模式/模型上。
      if (beforeSend) { await beforeSend; }
      this.endBackgroundTask(sessionId, 'turn');
      const pending = this.sessionManager.sendPrompt(
        sessionId, blocks, () => this.clearPendingAttachments(sessionId));
      this.finalizeEntries(sessionId, { only: 'thought' });
      this.refreshSessions();
      this.pushMeta(sessionId);

      const response = await pending;
      this.applyStopReason(sessionId, response.stopReason);
      // [CUSTOM- 这里原来还有一次 `applyResponseUsage`（把 PromptResponse 的
      // totalTokens 折进圆环）—— 那是单位张冠李戴，已删除；圆环只认 usage_update。
      // 现在这个值交给 ContextStats：它是**本轮**的累计（适配器在轮次激活时重置），
      // 用来记 Tip 的「本轮构成」与曲线采样点，绝不写回 `used`。
      this.contextStats.noteTurn(sessionId, response.usage ?? undefined);
      this.pushMeta(sessionId);
      // [CUSTOM- 这一轮怎么结束的，决定要不要（以及怎么）通知。
      outcome = turnOutcome(response.stopReason);
    } catch (e: any) {
      this.reportError(sessionId, e);
      outcome = { failed: true, detail: e?.message ?? String(e) };
    } finally {
      this.finalizeTurn(sessionId, outcome);
    }
  }

  /**
   * Drop the pending attachments of a session after its prompt went out.
   * Kept separate so every successful send path (normal prompt / steering)
   * consumes them exactly once.
   */
  private clearPendingAttachments(sessionId: string): void {
    this.attachments.set(sessionId, []);
    this.imageData.delete(sessionId);
    this.post({ type: 'attachments', sessionId, attachments: [] });
  }

  /**
   * Surface a non-normal turn ending. The ACP spec is explicit that a
   * `refusal` turn's content is excluded from the next prompt, so the UI must
   * show it rather than ending silently.
   */
  private applyStopReason(sessionId: string, stopReason: string | undefined): void {
    // [CUSTOM- The wording lives in `stopReasonText` (shared with the
    // turn-done notification) so the record and the toast cannot tell two stories.
    const message = stopReasonText(stopReason);
    if (!message) { return; }
    const entry = this.transcripts.appendNotice(sessionId, 'warn', message);
    if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
  }

  // --- Switch notices () --------------------------------

  /** The session's switchable state right now, or null when it has no session. */
  private choiceState(sessionId: string): ChoiceSnapshot | null {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return null; }
    return choiceSnapshotFromState(session.modes, session.configOptions);
  }

  /**
   * Diff a session's switchable state against the cached snapshot and announce
   * whatever moved (model / mode / any other config option).
   *
   * The FIRST snapshot of a session is a BASELINE, not a change: opening a session
   * must not print "Switched to <the model it already had>". That also covers the
   * two racing reporters of the same change — whichever arrives first announces,
   * the second diffs to nothing.
   *
   * `next` lets a caller pass a state built from a NOTIFICATION payload (see
   * onSessionUpdate); omitted, the state is read from SessionManager.
   */
  private syncChoices(sessionId: string, next?: ChoiceSnapshot | null): void {
    const state = next === undefined ? this.choiceState(sessionId) : next;
    if (!state) { return; }
    const previous = this.choices.get(sessionId);
    this.choices.set(sessionId, state);
    if (!previous) { return; }
    const labels = choiceChanges(previous, state);
    if (labels.length === 0) { return; }
    const entry = this.transcripts.appendNotice(sessionId, 'switch', labels.join(' · '));
    if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
  }

  /**
   * [CUSTOM- Keep the session's title map in step with the agent.
   *
   * [CUSTOM- …but **without announcing the change in the transcript**
   * (user report: 会话进行中会自己改名，跳出一行 `Session renamed to “…”`).
   *
   * [CUSTOM- …and (user rule) **only until the first exchange is over**:
   * the name is decided by the first exchange — the auto-title if it landed by then,
   * otherwise the first user message — and NOTHING may rename the session afterwards.
   *
   * Why: the adapter pulls the SDK title at every turn end (`maybeUpdateSessionTitle`)
   * and the SDK generates it in a background task, so it can land several turns later —
   * by which time it describes what the conversation drifted INTO, not what it is
   * (user's words: 这时候对话信息已经脱离第一次对话内容了). Late is not "an update",
   * it is a different name for a different thing.
   */
  private trackTitle(sessionId: string, title: string): boolean {
    if (!title) { return false; }
    if (this.titleFrozen.has(sessionId)) {
      log(`${LOG_PREFIX}: ignoring a late title for ${sessionId} (the name is fixed by the first exchange)`);
      return false;
    }
    this.sessionTitles.set(sessionId, title);
    return true;
  }

  /**
   * [CUSTOM- Post a streamed prose entry. A merged chunk that only APPENDED to the
   * text the client already has goes out as an `appendText` delta (offset = old
   * length); a new entry, or a merge the 64KB clamp rewrote, goes out whole. Sending
   * the whole live entry every frame made a long reply quadratic in bytes.
   */
  private postProse(sessionId: string, entry: AssistantEntry | ThoughtEntry, previousText: string | undefined): void {
    if (previousText !== undefined && entry.text.length > previousText.length && entry.text.startsWith(previousText)) {
      this.post({
        type: 'appendText',
        sessionId,
        entryId: entry.id,
        offset: previousText.length,
        text: entry.text.slice(previousText.length),
      });
      return;
    }
    this.post({ type: 'append', sessionId, entries: [entry] });
  }

  private refreshSoonTimer: ReturnType<typeof setTimeout> | null = null;

  /** Trailing, coalesced `refreshSessions` for per-chunk callers. */
  private refreshSessionsSoon(): void {
    if (this.refreshSoonTimer) { return; }
    this.refreshSoonTimer = setTimeout(() => {
      this.refreshSoonTimer = null;
      this.refreshSessions();
    }, ChatPanelHost.REFRESH_SOON_MS);
  }

  /** A sub-agent belongs to exactly one root bucket, even under grandchildren. */
  private rootSubagentSession(sessionId: string): string {
    let current = sessionId;
    const seen = new Set<string>();
    while (!seen.has(current)) {
      seen.add(current);
      const parent = this.subagentParents.get(current);
      if (!parent) { break; }
      current = parent;
    }
    return current;
  }

  /**
   * Coalesced agent-map push: signature first (no post when nothing the panel
   * paints changed), then one trailing frame. Child chunks never reach here —
   * only announcements / usage / tool calls do.
   */
  private agentMapSoon(sessionId: string): void {
    if (this.attachedCount === 0) { return; }
    if (this.agentMapSoonTimers.has(sessionId)) { return; }
    if (this.agentMaps.signature(sessionId) === (this.agentMapSignatures.get(sessionId) ?? '')) { return; }
    this.agentMapSoonTimers.set(sessionId, setTimeout(() => {
      this.agentMapSoonTimers.delete(sessionId);
      this.pushAgentMap(sessionId);
    }, ChatPanelHost.REFRESH_SOON_MS));
  }

  /** Send the nested snapshot to surfaces currently showing that session. */
  private pushAgentMap(sessionId: string, force = false): void {
    if (this.attachedCount === 0) { return; }
    const signature = this.agentMaps.signature(sessionId);
    if (!force && signature === (this.agentMapSignatures.get(sessionId) ?? '')) { return; }
    this.agentMapSignatures.set(sessionId, signature);
    const snapshot = this.agentMaps.snapshot(sessionId);
    for (const surface of this.surfaces.values()) {
      if (this.surfaceFocused.get(surface.key) === sessionId) {
        this.post({ type: 'agentMap', sessionId, running: snapshot.running, agents: snapshot.agents }, surface.key);
      }
    }
    // [CUSTOM- 子 agent 的运行状态也参与会话 running；状态变化后摘要要重算并推给标签栏。
    this.refreshSessions();
  }

  /**
   * Close streaming entries and tell the webview, so its copy of the entry
   * learns `streaming: false` (and, for thoughts, the elapsed time).
   */
  private finalizeEntries(sessionId: string, opts: { only?: 'assistant' | 'thought' } = {}): void {
    for (const entryId of this.transcripts.finalizeStreaming(sessionId, opts)) {
      const entry = this.transcripts.getEntry(sessionId, entryId);
      if (!entry) { continue; }
      this.post({
        type: 'revise',
        sessionId,
        entryId,
        patch: { streaming: false, elapsedMs: (entry as { elapsedMs?: number }).elapsedMs },
      });
    }
  }

  /** Close streaming entries and ask the webview to render markdown. */
  private finalizeTurn(sessionId: string, outcome: TurnOutcome = {}): void {
    // [CUSTOM- 一轮跑完 ⇒ 下一次发言到来时标题就该冻住了。
    this.turnsDone.add(sessionId);
    this.finalizeEntries(sessionId);
    // [CUSTOM- A cancelled/interrupted turn can end with a Task (or any tool)
    // still `in_progress`; without an end it stays "running" and its open interval
    // contains every later call, so the nesting heuristic nests them under it.
    const agentName = sessionOf(this.sessionManager, sessionId)?.agentName;
    if (agentName) { this.closeOpenTools(sessionId, agentName); }
    this.sessionManager.touchHistory(sessionId);
    this.refreshSessions();
    this.pushTurnState(sessionId);
    // [CUSTOM- Batching health check: a high merged/queued ratio
    // means the coalescing is doing its job; if `queued` stays large at turn
    // end something is bypassing the outbox.
    // [CUSTOM- Per-turn, not cumulative (see Outbox.resetStats).
    // `queued` here is normally 0-2 (the frame still in flight); a value that
    // stays large across turns is the real signal.
    const stats = this.outbox.stats();
    log(`${LOG_PREFIX}: outbox sent=${stats.sent} merged=${stats.merged} queued=${stats.queued}`);
    this.outbox.resetStats();
    // [CUSTOM- 后台会话跑完一轮就通知一声。这里是**唯一**的轮次结束收敛点
    // （finalizeTurn 全仓只有 handleSendPrompt 的 finally 一处调用），所以"这一轮结束了吗"
    // 不需要第二份状态（pitfall #34）。
    if (!outcome.silent) {
      const turn = (this.turnSeq.get(sessionId) ?? 0) + 1;
      this.turnSeq.set(sessionId, turn);
      this.notifySession({
        kind: 'turn-done',
        sessionId,
        token: String(turn),
        detail: outcome.detail,
        failed: outcome.failed,
      });
    }
  }

  // --- Session update → transcript ----------------------------------------

  private onSessionUpdate(update: SessionNotification): void {
    // [CUSTOM- Agent map 要在**别名之前**看一眼：子会话自己的 usage / tool 更新马上会
    // 被下面的过滤器丢掉（不能并进父会话的上下文环/Todo），但它们正是子 agent 的
    // token、模型与"最后在干什么"的来源。这里只喂注册表，不改转录行为。
    const outerSessionId = update.sessionId;
    const incomingKind = (update.update as { sessionUpdate?: unknown } | null | undefined)?.sessionUpdate;
    if (typeof incomingKind === 'string' && this.subagentParents.has(outerSessionId)) {
      const rootId = this.rootSubagentSession(outerSessionId);
      const childData = update.update as any;
      if (incomingKind === 'usage_update') {
        const meta = childData && typeof childData._meta === 'object' && childData._meta
          ? childData._meta as Record<string, unknown>
          : undefined;
        const model = meta ? meta['_claude/model'] : undefined;
        this.agentMaps.noteUsage(rootId, outerSessionId, {
          used: finiteNumber(childData?.used),
          size: finiteNumber(childData?.size),
          cost: childData?.cost,
          model: typeof model === 'string' ? model : undefined,
        });
        this.agentMapSoon(rootId);
      } else if (incomingKind === 'tool_call' || incomingKind === 'tool_call_update') {
        const toolName = typeof childData?.title === 'string'
          ? childData.title
          : typeof childData?.toolName === 'string' ? childData.toolName : undefined;
        this.agentMaps.noteTool(rootId, outerSessionId, toolName);
        this.agentMapSoon(rootId);
      }
    }
    // [CUSTOM- 子会话别名（见 subagentParents 的注释）：只把**承载记录**的子会话流量
    // 并回父会话渲染；子会话自己的 usage / plan / 标题 / 模式 / 配置 / 压缩等状态属于
    // 子会话，并过来会直接改坏父会话的元数据（上下文圆环、Todo 卡、tab 名、"Switched to …"）。
    // 它们被丢弃（协议级子会话卡片已经承担身份/状态）。
    const parentOfChild = this.subagentParents.get(update.sessionId);
    let subagentOrigin: string | undefined;
    if (parentOfChild) {
      if (typeof incomingKind !== 'string' || !SUBAGENT_TRANSCRIPT_KINDS.has(incomingKind)) { return; }
      subagentOrigin = update.sessionId;
      update = { ...update, sessionId: parentOfChild };
    }
    const sessionId = update.sessionId;
    const data = update.update as any;
    const session = sessionOf(this.sessionManager, sessionId);
    if (!data || !session) { return; }

    this.transcripts.ensureSession(sessionId, session.agentName);
    // [CUSTOM- 每次更新都重新计一次"安静"窗口：窗口到了就把还没渲染的记录补齐
    // （见 settlePrefillMarkdown）。它覆盖的是"客户端那条往返没送到"的所有形态。
    this.armSettlePrefill(sessionId);

    // [CUSTOM- Take the switch baseline here, at the top, because this
    // runs for every update of every session regardless of whether a surface is
    // attached — so a baseline exists before any switch can be reported.
    if (!this.choices.has(sessionId)) { this.syncChoices(sessionId); }
    // [CUSTOM- ...and the rename baseline, for the same reason.
    if (!this.sessionTitles.has(sessionId)) { this.sessionTitles.set(sessionId, session.title ?? ''); }

    // [CUSTOM- 后台子任务：进入 / 续期"轮次之外仍在工作"（见 noteBackgroundTask）。
    // 放在 switch 之前：这两条判据只看通告本身，与具体分支无关。
    if (isBackgroundLaunch(data.rawInput)) {
      this.noteBackgroundTask(sessionId, 'a background task was launched');
    } else if (this.backgroundTasks.has(sessionId) && isWorkUpdate(data)) {
      this.noteBackgroundTask(sessionId, 'still producing output');
    }

    switch (data.sessionUpdate) {
      case 'agent_message_chunk': {
        const text = textOf(data.content);
        if (text.length === 0) {
          this.postContentNotice(sessionId, data.content);
          return;
        }
        // Close ONLY the thought block: prose beginning means the reasoning is
        // done. Closing the assistant entry here too was the bug that turned
        // one reply into one bubble per chunk.
        this.finalizeEntries(sessionId, { only: 'thought' });
        const before = this.transcripts.lastEntry(sessionId);
        const beforeText = before?.kind === 'assistant' ? before.text : undefined;
        const entry = this.transcripts.appendAssistantChunk(
          sessionId, text, data.messageId ?? undefined, subagentOrigin);
        const created = !!entry && entry !== before;
        if (entry) {
          this.stampReplayTime(sessionId, entry, data.messageId);
          this.postProse(sessionId, entry, created ? undefined : beforeText);
        }
        // A chunk means a turn is in flight even if we did not start it.
        // [CUSTOM- Immediately when a bubble opens; otherwise coalesced: the summary
        // cannot change per chunk, and rebuilding it (plus the side-surface JSON) per
        // token was measurable in long replies. INV-C still holds - any real state
        // change refreshes on its own path, and sessionsChanged itself is never delayed.
        if (created) { this.refreshSessions(); } else { this.refreshSessionsSoon(); }
        return;
      }

      case 'agent_thought_chunk': {
        const text = textOf(data.content);
        if (text.length === 0) {
          // [CUSTOM- Non-text content inside a THOUGHT chunk (an image
          // the agent pasted into its reasoning, a resource link) used to be dropped
          // on the floor. It becomes a content record like any other.
          //
          // The thought is closed first, and that is not cosmetic: entries only
          // merge into the LAST one, so a thought left open here would be stranded
          // with a permanent "Thinking…" spinner while the next thought chunk opens
          // a second block.
          this.finalizeEntries(sessionId, { only: 'thought' });
          this.postContentNotice(sessionId, data.content);
          return;
        }
        const before = this.transcripts.lastEntry(sessionId);
        const beforeText = before?.kind === 'thought' ? before.text : undefined;
        const entry = this.transcripts.appendThoughtChunk(
          sessionId, text, data.messageId ?? undefined, subagentOrigin);
        if (entry) {
          this.stampReplayTime(sessionId, entry, data.messageId);
          this.postProse(sessionId, entry, entry === before ? beforeText : undefined);
        }
        return;
      }

      case 'user_message_chunk': {
        // Replay path (`session/load`).
        const text = textOf(data.content);
        const parts = this.replayPartsFor(sessionId, data.messageId);
        const messageId = typeof data.messageId === 'string' && data.messageId.length > 0
          ? data.messageId
          : undefined;
        const inCompactReplay = !!messageId && (this.compactReplayIds.get(sessionId)?.has(messageId) ?? false);
        const openCompactId = this.compactReplayOpen.get(sessionId);
        const continuesOpenCompact = !messageId && !!openCompactId;
        // [CUSTOM- 上下文压缩摘要（预读标记 / 已开始的 fallback 分片 / 续接前缀）。
        // 它必须**先于** IDE / 附件 / 注入 / 正文判据分流，否则会变成蓝色用户气泡。
        if (parts?.compactSummary || inCompactReplay || isCompactSummaryText(text) || continuesOpenCompact) {
          this.handleCompactReplayChunk(sessionId, messageId, text);
          return;
        }
        // A real user chunk ends any no-messageId compact fallback.
        if (openCompactId) { this.compactReplayOpen.delete(sessionId); }
        // [CUSTOM- IDE 上下文块：**不建记录**，挂到同一条消息的用户气泡上。
        // 放在注入块判据之前 —— 它也是 `<ide_` 开头，但这里认得出来该做成 chip。
        const idePath = ideOpenedFilePath(text);
        if (idePath) {
          this.rememberIdeFile(sessionId, data.messageId, ideFileChip(idePath));
          return;
        }
        // [CUSTOM- 文件引用：agent 把 `resource_link` 块序列化成一段文本回放回来。
        // 这里必须**先于**注入块与正文判据认出它（它也长得像普通文本），否则它会变成一条
        // 蓝色气泡、把 `[@名](file:///…)` 原样显示出来（用户报的正是这个）。
        const mentions = fileMentionViews(text);
        if (mentions) {
          // 这条记录有正文 ⇒ 引用已经（或马上会）随正文 chunk 并进那个气泡，这条只丢不建。
          if (parts?.hasProse) { return; }
          // 没有正文的记录（只引用文件就发送）自己渲染 —— 与发送路径同形（215：落成 content 条目）。
          // 读不到转录时也走这里：无论如何都不把这段 markdown 当正文显示。
          const mentionEntry = this.transcripts.appendContent(sessionId, mentions);
          if (mentionEntry) { this.post({ type: 'append', sessionId, entries: [mentionEntry] }); }
          return;
        }
        if (text.length === 0) {
          // [CUSTOM- Non-text blocks of a USER message were dropped here
          // (a pasted image, a resource link), so a reopened conversation showed the
          // prompt without the picture it carried. Same treatment as the thought chunk
          // below (075): it becomes a content record like any other.
          // [CUSTOM- 丢弃的判据是"这条记录**有正文**"（那它已经随正文 chunk 进气泡了），
          // 不再是"转录里知道这条消息"：只有附件、没有正文的消息（111 起就存在）此前被无条件丢掉，
          // 于是重开后连图片一起消失。没有正文时这里就是它唯一的承载者，自己渲染。
          if (parts?.hasProse) { return; }
          if (parts && (parts.images.length > 0 || parts.files.length > 0)) {
            const ownEntry = this.transcripts.appendContent(sessionId, [...parts.images, ...parts.files]);
            if (ownEntry) { this.post({ type: 'append', sessionId, entries: [ownEntry] }); }
            return;
          }
          this.postContentNotice(sessionId, data.content);
          return;
        }
        // [CUSTOM- 注入块（<task-notification> 等）不是用户输入，
        // 却走同一个 user chunk 通道 —— 渲染成蓝色用户气泡会把"agent 的回报"误读成
        // "我说过这句话"。分流成 meta 提示条，正文截断一行。
        if (isInjectedChunk(text)) {
          // [CUSTOM- 后台任务汇报完毕：等的就是它（见 noteBackgroundTask）。
          if (isTaskNotification(text)) { this.endBackgroundTask(sessionId, 'reported'); }
          const preview = firstLineOf(stripInjectionWrapper(text));
          const entry = this.transcripts.appendNotice(sessionId, 'meta', preview);
          if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
          return;
        }
        // [CUSTOM- A user chunk IS a turn boundary, so it must
        // close any assistant prose still marked as streaming. Nothing else
        // does it on the replay path: `finalizeTurn` only runs for a prompt we
        // sent, and the tool_call branch only fires when a tool follows. An
        // entry left `streaming: true` forever keeps the client's copy in the
        // streaming state — which among other things pins `aria-busy` to true
        // () and silently mutes the screen reader for the
        // rest of the session. The legacy panel finalizes the pending assistant
        // turn here too ("finalizes pending assistant turn", its
        // user_message_chunk branch).
        this.finalizeEntries(sessionId, { only: 'assistant' });
        // [CUSTOM- 同一条消息的 IDE 上下文（若到过）与附件一起进气泡：chip 在前、正文在下。
        // [CUSTOM- 附件 = IDE 上下文 + 图片 + 文件引用（三者各只有一个来源）。
        const ideChip = this.takeIdeFile(sessionId, data.messageId);
        const views = (ideChip ? [ideChip] : []).concat(parts?.images ?? [], parts?.files ?? []);
        const entry = this.transcripts.appendUser(sessionId, text, views.length > 0 ? views : undefined);
        if (entry) {
          this.stampReplayTime(sessionId, entry, data.messageId);
          this.post({ type: 'append', sessionId, entries: [entry] });
        }
        return;
      }

      // [CUSTOM- sub-agent 子会话的通知（ACP draft，agent-client-protocol #1992）。
      // 通知**外层**的 sessionId 是父会话（已由上面的别名与守卫处理），update **里面**的
      // `sessionId` 才是子会话 —— 两者不要看错。
      case 'subagent_update': {
        const childId = typeof data.sessionId === 'string' ? data.sessionId : '';
        if (!childId) { return; }
        const caps = data.capabilities as { cancel?: unknown } | null | undefined;
        const rawState = data.state as { state?: unknown } | null | undefined;
        const state: SubagentEntry['state'] =
          rawState && typeof rawState.state === 'string'
            ? (rawState.state as SubagentEntry['state'])
            : 'unknown';
        // Remember the parent BEFORE the card exists: the child's own output can arrive first.
        this.subagentParents.set(childId, sessionId);
        // [CUSTOM- Agent map：身份/状态/能力来自 RFD 主体，时间与用量来自
        // `_meta["vac/agentMap"]`（客户端声明 `_meta["vac/agentMap"] = true` 后才有）。
        // `parentId` 用**别名之前**的外层 sessionId —— 孙 agent 的父是那个子会话，不是根。
        const rawMeta = data._meta && typeof data._meta === 'object'
          ? (data._meta as Record<string, unknown>)['vac/agentMap']
          : undefined;
        const mapMeta = rawMeta && typeof rawMeta === 'object' ? rawMeta as Record<string, unknown> : undefined;
        const rawError = rawState && typeof rawState === 'object'
          ? (rawState as { error?: { message?: unknown } }).error?.message
          : undefined;
        const stopReason = rawState && typeof rawState === 'object'
          ? (rawState as { stopReason?: unknown }).stopReason
          : undefined;
        this.agentMaps.upsert(this.rootSubagentSession(outerSessionId), {
          agentId: childId,
          parentId: outerSessionId,
          title: typeof data.title === 'string' ? data.title : undefined,
          description: typeof data.description === 'string' ? data.description : undefined,
          state: rawState && typeof rawState.state === 'string' ? rawState.state : undefined,
          stopReason: typeof stopReason === 'string' ? stopReason : undefined,
          error: typeof rawError === 'string' ? rawError : undefined,
          canCancel: !!caps && typeof caps === 'object' && caps.cancel !== undefined && caps.cancel !== null,
          startedAt: finiteNumber(mapMeta?.startedAt),
          endedAt: finiteNumber(mapMeta?.endedAt),
          durationMs: finiteNumber(mapMeta?.durationMs),
          totalTokens: finiteNumber(mapMeta?.totalTokens),
          toolUses: finiteNumber(mapMeta?.toolUses),
          summary: typeof mapMeta?.summary === 'string' ? mapMeta.summary : undefined,
          lastToolName: typeof mapMeta?.lastToolName === 'string' ? mapMeta.lastToolName : undefined,
        });
        this.agentMapSoon(this.rootSubagentSession(outerSessionId));
        // [CUSTOM- A state-only update can arrive after the 500-entry cap evicted
        // the card its announcement created. The agent map still remembers the
        // labels, so a card that is created now (the child still runs) is not
        // anonymous.
        const known = this.agentMaps.get(this.rootSubagentSession(outerSessionId), childId);
        const hasLabels = typeof data.title === 'string' || typeof data.description === 'string';
        const result = this.transcripts.upsertSubagent(sessionId, {
          subagentSessionId: childId,
          title: typeof data.title === 'string' ? data.title : known?.title,
          description: typeof data.description === 'string' ? data.description : known?.description,
          state,
          canCancel: !!caps && typeof caps === 'object' && caps.cancel !== undefined && caps.cancel !== null,
          // Backfilled labels must not make a state-only sweep look like an announcement.
          announced: hasLabels,
        });
        if (!result) { return; }
        if (result.created) {
          this.post({ type: 'append', sessionId, entries: [result.entry] });
        } else {
          this.post({
            type: 'revise', sessionId, entryId: result.entry.id,
            patch: {
              title: result.entry.title,
              description: result.entry.description,
              state: result.entry.state,
              canCancel: result.entry.canCancel,
            },
          });
        }
        return;
      }

      case 'tool_call': {
        this.applyToolCall(sessionId, session.agentName, data);
        return;
      }

      case 'tool_call_update': {
        this.applyToolCallUpdate(sessionId, session.agentName, data);
        return;
      }

      // [CUSTOM- Claude Code 的上下文压缩（ACP `session.compaction`）。
      // 回放时它代表旧转录里的 compact summary；实时则是 `/compact` 的生命周期。
      // 两者都落成独立的 compact 记录，绝不进入用户消息与大纲。
      case 'compaction_update': {
        this.applyCompactionUpdate(sessionId, data);
        return;
      }

      case 'compaction_summary_chunk': {
        this.noteCompactionChunk(sessionId, data);
        return;
      }

      case 'plan': {
        // ACP replaces the whole plan on every update, so consecutive
        // notifications must update ONE card rather than stack up.
        const previousId = this.planEntryIds.get(sessionId);
        const existing = previousId ? this.transcripts.getEntry(sessionId, previousId) : undefined;
        if (existing && existing.kind === 'plan') {
          existing.entries = data.entries ?? [];
          // [CUSTOM- 键名是 `entries`（= 记录字段名），不是 `plan`。
          // 曾用 `plan` 导致客户端的 patch 写进 entry.plan 而渲染读 entry.entries，
          // 于是 Todo 列表永远停在第一次快照且没有任何报错。
          this.post({ type: 'revise', sessionId, entryId: existing.id, patch: { entries: existing.entries } });
          return;
        }
        const entry = this.transcripts.appendPlan(sessionId, data.entries ?? []);
        if (entry) {
          this.planEntryIds.set(sessionId, entry.id);
          this.post({ type: 'append', sessionId, entries: [entry] });
        }
        return;
      }

      case 'usage_update': {
        const rawMeta = data._meta && typeof data._meta === 'object'
          ? data._meta as Record<string, unknown> : undefined;
        // [CUSTOM- 主会话也读 `_meta`：模型名与速率额度原先只有子会话分支在用，
        // 主会话的这两条信息被直接丢掉了（Tip 面板要用）。
        const model = rawMeta ? rawMeta['_claude/model'] : undefined;
        this.contextStats.noteUsage(sessionId, {
          used: Number(data.used ?? 0),
          size: Number(data.size ?? 0),
          costAmount: data.cost?.amount,
          costCurrency: data.cost?.currency,
          // [CUSTOM- 思考 token：ACP 的 Usage 里有这个字段，但实测当前适配器没发过来
          // （`used`/`size`/`_meta._claude/model` 之外什么都没有）。有就带上，没有就是 undefined。
          thoughtTokens: typeof (data as { thoughtTokens?: unknown }).thoughtTokens === 'number'
            ? (data as { thoughtTokens?: number }).thoughtTokens
            : undefined,
          model: typeof model === 'string' && model ? model : undefined,
          // [CUSTOM- 圆环双色：`used` 就是这四项之和，适配器在同一条 `_meta` 里给拆分。
          parts: rawMeta ? contextUsageParts(rawMeta['_claude/usage']) : undefined,
        });
        const rateLimit = rawMeta ? rawMeta['_claude/rateLimit'] : undefined;
        if (rateLimit && typeof rateLimit === 'object') {
          const info = rateLimit as {
            status?: unknown; rateLimitType?: unknown; utilization?: unknown; resetsAt?: unknown;
          };
          this.contextStats.noteRateLimit(sessionId, {
            status: typeof info.status === 'string' ? info.status : undefined,
            rateLimitType: typeof info.rateLimitType === 'string' ? info.rateLimitType : undefined,
            utilization: typeof info.utilization === 'number' ? info.utilization : undefined,
            resetsAt: typeof info.resetsAt === 'number' ? info.resetsAt : undefined,
          });
        }
        this.pushMeta(sessionId);
        return;
      }

      default: {
        // [CUSTOM- 标题的**单一判定点**：`trackTitle` 说收下，SessionManager 才写。
        // 拆成两处会漏 —— 第一版只挡了宿主那份 map，而 tab 的标题读的是 `session.title`
        // （`applySessionInfoUpdate` 写的），于是"迟到几轮的自动命名"照样改掉了名字。
        const titleAccepted = data.sessionUpdate === 'session_info_update'
          ? this.trackTitle(sessionId, typeof data.title === 'string' ? data.title : '')
          : false;
        if (titleAccepted) {
          this.sessionManager.applySessionInfoUpdate(sessionId, {
            title: data.title as string,
            updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : undefined,
          });
        }
        // available_commands_update / config_option_update / current_mode_update /
        // session_info_update need the host to re-read state after they land.
        if (data.sessionUpdate === 'available_commands_update'
          || data.sessionUpdate === 'config_option_update'
          || data.sessionUpdate === 'current_mode_update'
          || data.sessionUpdate === 'session_info_update') {
          this.pushMeta(sessionId);
          this.refreshSessions();
        }
        // [CUSTOM- 标题的记账已经在上面的 default 分支里做完（163/164 起静默、
        // 且只认第一次对话里的那一条），这里不再重复。
        // [CUSTOM- A switch the agent pushed (or that another surface
        // triggered). The PAYLOAD is used rather than SessionManager's copy: our
        // listener may run before SessionManager's, in which case its state is still
        // the old one and the diff would come out empty. If our own setter already
        // reported this change, the diff here is empty and nothing prints twice.
        const previous = this.choices.get(sessionId);
        if (!previous) { return; }
        if (data.sessionUpdate === 'config_option_update') {
          if (this.choiceSilence.has(sessionId)) {
            this.choices.set(sessionId, choiceSnapshotPatched(previous, { configOptions: data.configOptions }));
          } else {
            this.syncChoices(sessionId, choiceSnapshotPatched(previous, { configOptions: data.configOptions }));
          }
        } else if (data.sessionUpdate === 'current_mode_update') {
          if (this.choiceSilence.has(sessionId)) {
            this.choices.set(sessionId, choiceSnapshotPatched(previous, { modeId: data.currentModeId }));
          } else {
            this.syncChoices(sessionId, choiceSnapshotPatched(previous, { modeId: data.currentModeId }));
          }
        }
        return;
      }
    }
  }

  /** Apply one ACP `tool_call`. */
  private applyToolCall(sessionId: string, agentName: string, data: any): void {
    // Prose that continues after a tool call belongs in a new bubble, so
    // the transcript reads text → tool → text. (Only the assistant entry:
    // the thought block was already closed by the first prose chunk.)
    this.finalizeEntries(sessionId, { only: 'assistant' });
    // [CUSTOM- A thought followed DIRECTLY by a tool call (no prose in between)
    // never saw a prose chunk, so it stayed "Thinking…" for the whole tool run and
    // its elapsed_ms included the tool's runtime. A tool call ends the reasoning
    // too.
    this.finalizeEntries(sessionId, { only: 'thought' });
    const inv = this.tools.upsertCall(sessionId, data);
    const entry = this.transcripts.appendTool(sessionId, inv.toolCallId);
    if (!entry) { this.tools.remove(sessionId, inv.toolCallId); }
    if (entry) {
      this.toolEntryIds.set(toolKey(sessionId, inv.toolCallId), entry.id);
      // Nesting must run BEFORE rendering this card so it carries its
      // parent link on first paint.
      const changed = this.applyNesting(sessionId, agentName);
      this.post({ type: 'append', sessionId, entries: [{ ...entry, toolView: toToolCallView(inv) }] });
      this.pushNestingUpdates(sessionId, changed, inv.toolCallId);
    }
  }

  /** Apply one ACP `tool_call_update`. */
  private applyToolCallUpdate(sessionId: string, agentName: string, data: any): void {
    const existing = typeof data?.toolCallId === 'string' ? this.tools.get(sessionId, data.toolCallId) : undefined;
    const prior = existing ? nestingInputsOf(existing) : undefined;
    const inv = this.tools.upsertUpdate(sessionId, data);
    if (!inv) { return; }
    // A Task's output often arrives only at the END of the call, which is
    // when an explicit parent link becomes discoverable — so re-run the
    // strategy on every update that could move a link (see needsPass), not
    // just on first sight.
    const changed = this.applyNesting(sessionId, agentName, { prior, updated: inv });
    const entryId = this.toolEntryIds.get(toolKey(sessionId, inv.toolCallId));
    if (entryId) {
      this.post({ type: 'toolUpdate', sessionId, entryId, tool: toToolCallView(inv) });
    }
    this.pushNestingUpdates(sessionId, changed, inv.toolCallId);
  }

  /** [CUSTOM- Compact boundary metadata for a compaction id, if the transcript knew it. */
  private compactMetaFor(sessionId: string, compactionId: string): TranscriptCompactionMeta | undefined {
    return this.replayCompactions.get(sessionId)?.get(compactionId);
  }

  /** [CUSTOM- Drop per-replay compact accumulation; never touches `replayCompactions`. */
  private clearCompactReplayState(sessionId: string): void {
    this.compactReplayIds.delete(sessionId);
    this.compactReplayOpen.delete(sessionId);
    for (const key of Array.from(this.compactionSummaries.keys())) {
      if (key.startsWith(`${sessionId}::`)) { this.compactionSummaries.delete(key); }
    }
  }

  /**
   * [CUSTOM- One ACP `compaction_update`.
   *
   * In-progress updates only accumulate the streamed summary; the compact row is
   * materialized at the terminal update, so there is no half-built row while
   * `/compact` runs and replay lands it exactly at the boundary.
   */
  private applyCompactionUpdate(sessionId: string, data: any): void {
    const compactionId = typeof data.compactionId === 'string' ? data.compactionId : '';
    if (compactionId.length === 0) { return; }
    const key = compactionKey(sessionId, compactionId);
    const field = compactionSummaryField(data.summary);
    if (!isTerminalCompaction(data.status)) {
      if (field.provided) {
        if (field.text.length > 0) { this.compactionSummaries.set(key, field.text); }
        else { this.compactionSummaries.delete(key); }
      }
      return;
    }
    const text = compactionText(data, this.compactionSummaries.get(key));
    this.compactionSummaries.delete(key);
    const error = compactionError(data);
    const meta = this.compactMetaFor(sessionId, compactionId);
    this.finalizeEntries(sessionId, { only: 'assistant' });
    const beforeText = this.transcripts.getCompact(sessionId, compactionId)?.text;
    const result = this.transcripts.upsertCompact(sessionId, compactionId, {
      text,
      ...(meta?.trigger !== undefined ? { trigger: meta.trigger } : {}),
      ...(typeof meta?.preTokens === 'number' ? { preTokens: meta.preTokens } : {}),
      error: error ?? null,
      status: data.status,
    });
    if (!result) { return; }
    // [CUSTOM- 压缩成功的轮次是 Tip 曲线上的 ▼ 标记；失败的不算（上下文没被换掉）。
    if (!error) {
      this.contextStats.noteCompaction(sessionId);
      this.pushMeta(sessionId);
    }
    if (result.created) {
      this.stampReplayTime(sessionId, result.entry, compactionId);
      this.post({ type: 'append', sessionId, entries: [result.entry] });
    } else if (beforeText !== result.entry.text) {
      // A text change without html makes the client drop the stale rendering
      // and ask for a fresh one (see transcriptView.patch).
      this.post({ type: 'revise', sessionId, entryId: result.entry.id, patch: { text: result.entry.text } });
    }
  }

  /**
   * [CUSTOM- `compaction_summary_chunk` streams the raw summary text. Accumulate
   * it; the terminal `compaction_update` renders the row once. Late chunks after a
   * terminal entry are ignored.
   */
  private noteCompactionChunk(sessionId: string, data: any): void {
    const compactionId = typeof data.compactionId === 'string' ? data.compactionId : '';
    if (compactionId.length === 0) { return; }
    if (this.transcripts.getCompact(sessionId, compactionId)?.status !== undefined) { return; }
    const text = textOf(data.content);
    if (text.length === 0) { return; }
    const key = compactionKey(sessionId, compactionId);
    const next = (this.compactionSummaries.get(key) ?? '') + text;
    this.compactionSummaries.set(key, next.length > MAX_COMPACTION_TEXT ? next.slice(0, MAX_COMPACTION_TEXT) : next);
  }

  /**
   * [CUSTOM- Fallback replay path: an older adapter (no `session.compaction`)
   * sends the persisted compact summary as `user_message_chunk`. One summary may
   * arrive in several chunks; `compactReplayIds` keeps them on one compact record
   * instead of letting the tail leak as user bubbles.
   */
  private handleCompactReplayChunk(sessionId: string, messageId: string | undefined, text: string): void {
    let compactionId = messageId;
    if (!compactionId) {
      compactionId = this.compactReplayOpen.get(sessionId)
        ?? `replay-compact:${sessionId}:${++this.compactFallbackSeq}`;
    }
    if (messageId) {
      let ids = this.compactReplayIds.get(sessionId);
      if (!ids) { ids = new Set(); this.compactReplayIds.set(sessionId, ids); }
      ids.add(messageId);
    }
    this.compactReplayOpen.set(sessionId, compactionId);
    const existing = this.transcripts.getCompact(sessionId, compactionId);
    if (existing?.status !== undefined) { return; }
    this.finalizeEntries(sessionId, { only: 'assistant' });
    if (text.length === 0) { return; }
    const key = compactionKey(sessionId, compactionId);
    const raw = (this.compactionSummaries.get(key) ?? '') + text;
    const bounded = raw.length > MAX_COMPACTION_TEXT ? raw.slice(0, MAX_COMPACTION_TEXT) : raw;
    this.compactionSummaries.set(key, bounded);
    const meta = this.compactMetaFor(sessionId, compactionId);
    const beforeText = existing?.text;
    const result = this.transcripts.upsertCompact(sessionId, compactionId, {
      text: compactSummaryBody(bounded),
      ...(meta?.trigger !== undefined ? { trigger: meta.trigger } : {}),
      ...(typeof meta?.preTokens === 'number' ? { preTokens: meta.preTokens } : {}),
    });
    if (!result) { return; }
    if (result.created) {
      this.stampReplayTime(sessionId, result.entry, messageId ?? compactionId);
      this.post({ type: 'append', sessionId, entries: [result.entry] });
    } else if (beforeText !== result.entry.text) {
      this.post({ type: 'revise', sessionId, entryId: result.entry.id, patch: { text: result.entry.text } });
    }
  }

  /**
   * [CUSTOM- Read a session's real message times BEFORE replaying it.
   *
   * Done up front rather than on `session-load-start` (an event): the replay notifications
   * arrive synchronously once the agent starts streaming, so a table still being read
   * would be too late for the first chunks — and those are exactly the rows a reader
   * scrolls to the top of the outline to find.
   */
  private async preloadTranscriptTimes(agent: string, sessionId: string, cwd?: string): Promise<void> {
    if (this.replayTimes.has(sessionId)) { return; }
    const dirCwd = cwd || this.workspaceCwd();
    if (!dirCwd) { return; }
    const dir = transcriptDirFor(agent, dirCwd);
    if (!dir) { return; }
    try {
      const times = await readTranscriptTimes(dir, sessionId);
      if (times.size > 0) {
        this.replayTimes.set(sessionId, times);
        log(`${LOG_PREFIX}: replayed times available for ${sessionId} (${times.size} messages)`);
      }
    } catch (e) {
      // Best effort: no times means the records keep the host clock, as before.
      log(`${LOG_PREFIX}: transcript times unavailable (${(e as Error)?.message ?? e})`);
    }
    // [CUSTOM- Images / file references / prose flags, plus compact summary markers
    // and the boundary metadata for the "Compacted chat" header. One read each,
    // in parallel; any failure is "no attachments / no metadata", never an error.
    const [partsResult, compactionsResult] = await Promise.allSettled([
      readTranscriptUserAttachments(dir, sessionId),
      readTranscriptCompactions(dir, sessionId),
    ]);
    if (partsResult.status === 'fulfilled') {
      if (partsResult.value.size > 0) {
        this.replayUserParts.set(sessionId, partsResult.value);
        log(`${LOG_PREFIX}: replayed user attachments available for ${sessionId} (${partsResult.value.size} messages)`);
      }
    } else {
      log(`${LOG_PREFIX}: transcript user attachments unavailable (${(partsResult.reason as Error)?.message ?? partsResult.reason})`);
    }
    if (compactionsResult.status === 'fulfilled') {
      if (compactionsResult.value.size > 0) {
        this.replayCompactions.set(sessionId, compactionsResult.value);
        log(`${LOG_PREFIX}: replayed compaction metadata available for ${sessionId} (${compactionsResult.value.size})`);
      }
    } else {
      log(`${LOG_PREFIX}: transcript compaction metadata unavailable (${(compactionsResult.reason as Error)?.message ?? compactionsResult.reason})`);
    }
  }

  /** Real parts (images / file references / prose) of a replayed user message, or undefined. */
  private replayPartsFor(sessionId: string, messageId: unknown): TranscriptUserParts | undefined {
    if (typeof messageId !== 'string' || messageId.length === 0) { return undefined; }
    return this.replayUserParts.get(sessionId)?.get(messageId);
  }

  /**
   * [CUSTOM- 存一个"这条消息的 IDE 上下文文件"，等同一条消息的正文 chunk 来取。
   * 认不出 messageId 的 chunk 直接丢掉 —— 没有配对的键，挂到别人身上比不显示更糟。
   */
  private rememberIdeFile(sessionId: string, messageId: unknown, chip: ContentBlockView): void {
    if (typeof messageId !== 'string' || messageId.length === 0) {
      log(`${LOG_PREFIX}: IDE context block without a messageId (dropped)`);
      return;
    }
    this.ideFilesByMessage.set(ideKey(sessionId, messageId), chip);
    // 只留最近 20 条：若用户只是"打开了个文件"而没有下文，这条就永远没人来取。
    while (this.ideFilesByMessage.size > 20) {
      const oldest = this.ideFilesByMessage.keys().next().value;
      if (oldest === undefined) { break; }
      this.ideFilesByMessage.delete(oldest);
    }
  }

  /** [CUSTOM- 取走这条消息的 IDE 上下文（取过即删，不会挂到第二条消息上）。 */
  private takeIdeFile(sessionId: string, messageId: unknown): ContentBlockView | undefined {
    if (typeof messageId !== 'string' || messageId.length === 0) { return undefined; }
    const key = ideKey(sessionId, messageId);
    const chip = this.ideFilesByMessage.get(key);
    if (chip) { this.ideFilesByMessage.delete(key); }
    return chip;
  }

  /** Real epoch ms for a replay chunk's message, or undefined when the agent gave none. */
  private replayTimeFor(sessionId: string, messageId: unknown): number | undefined {
    if (typeof messageId !== 'string' || messageId.length === 0) { return undefined; }
    return this.replayTimes.get(sessionId)?.get(messageId);
  }

  /**
   * Stamp a replay entry with its real time when the transcript knows it. The entry is
   * the store's OWN object (`append*` returns a live reference), so correcting `at` here
   * also fixes every later snapshot — the client is handed the same object.
   */
  private stampReplayTime(sessionId: string, entry: { at: number; atIsElapsed?: boolean } | null, messageId: unknown): void {
    if (!entry) { return; }
    const at = this.replayTimeFor(sessionId, messageId);
    if (at !== undefined) { entry.at = at; entry.atIsElapsed = false; }
  }

  /**
   * Non-text content in a message chunk becomes a real transcript entry so the
   * webview renders it (image inline, resource as a chip, …) instead of a
   * `[image content]` placeholder.
   *
   * [CUSTOM- An **empty text block** reaches here whenever the
   * agent uses one as a chunk separator (`textOf` returns '' so the caller
   * treats it as non-text). `toContentView` maps it to a perfectly valid
   * `{type:'text', text:''}` view, and rendering that produced a blank strip in
   * the transcript — that was the source of the "empty bars" between real
   * blocks. A block nobody can see is not content: drop it.
   */
  private postContentNotice(sessionId: string, block: unknown): void {
    const view = toContentView(block as ContentBlock | null);
    if (!hasVisibleContent(view)) { return; }
    const entry = this.transcripts.appendContent(sessionId, [view!]);
    if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
  }

  // --- Sub-agent nesting ---------------------------------------------------

  /**
   * Recompute parent links for a session's tool calls.
   *
   * ACP has no nesting concept, so this is inference — see `nesting/`. The
   * strategy is per-agent and the default is a no-op, which is why the flat
   * list is the guaranteed-correct baseline rather than a fallback branch.
   */
  private applyNesting(
    sessionId: string,
    agentName: string,
    update?: { prior: NestingInputs | undefined; updated: ToolInvocation },
  ): string[] {
    const strategy = resolveNestingStrategy(agentName);
    const all = this.tools.list(sessionId);
    if (update && strategy.needsPass && !strategy.needsPass(update.prior, update.updated, all)) { return []; }
    return strategy.apply(all);
  }

  /** Push fresh views for cards whose nesting changed since they were sent. */
  private pushNestingUpdates(sessionId: string, changed: readonly string[], skip?: string): void {
    for (const toolCallId of changed) {
      if (toolCallId === skip) { continue; }
      const inv = this.tools.get(sessionId, toolCallId);
      const entryId = this.toolEntryIds.get(toolKey(sessionId, toolCallId));
      if (!inv || !entryId) { continue; }
      this.post({ type: 'toolUpdate', sessionId, entryId, tool: toToolCallView(inv) });
    }
  }

  /** Stamp `endedAt` on tools the turn/load never closed, then re-run nesting. */
  private closeOpenTools(sessionId: string, agentName: string): void {
    const closed = this.tools.finalizeOpen(sessionId);
    if (closed.length === 0) { return; }
    const changed = this.applyNesting(sessionId, agentName);
    this.pushNestingUpdates(sessionId, changed);
  }

  // --- Markdown round-trip -------------------------------------------------

  private handleRenderMarkdown(items: RenderMarkdownItem[]): void {
    // [CUSTOM- A malformed item must never take the whole batch with it.
    //
    // 这条请求是一条**批**：客户端把"所有还缺 html 的记录"一次发来（大会话回放时
    // 几百条）。旧实现在 `item.entryId` / `item.sessionId` 上直接取值，只要数组里混进
    // 一个 null/非对象，模板字符串就先抛了 —— 整批不渲染、不回包，而且一行日志都没有。
    // 排在批尾的正好是最后一条消息，表现就是"只有最后一条停在原文"。
    // 现在逐项校验 + 逐项 try/catch：坏项跳过并记账，其余照常渲染、照常回包。
    if (!Array.isArray(items)) {
      log(`${LOG_PREFIX}: renderMarkdown without an items array ignored`);
      return;
    }
    const rendered: Array<{ entryId: string; sessionId: string; html: string; key?: string; stream?: MarkdownStreamFrame }> = [];
    let skipped = 0;
    for (const item of items) {
      if (!item || typeof item !== 'object' || typeof item.entryId !== 'string' || typeof item.text !== 'string') {
        skipped++;
        continue;
      }
      try {
        const sessionId = verifySession(this.sessionManager, item);
        if (!sessionId) {
          // [CUSTOM- Do not drop it silently: a dropped item means that record
          // stays raw markdown forever, and this line is the only place that can say so
          // (pitfall #33's lesson — the 120 bug was invisible for exactly this reason).
          log(`${LOG_PREFIX}: dropped markdown item ${item.entryId} (unknown session ${item.sessionId})`);
          continue;
        }
        const streamKey = JSON.stringify([sessionId, item.entryId]);
        // Streaming replies are transient views, never stored as settled HTML.
        // Accept an older prefix so fast streams do not starve rendering.
        if (!item.key && item.streaming === true) {
          const current = this.transcripts.getEntry(sessionId, item.entryId);
          const source = current && (current.kind === 'assistant' || current.kind === 'thought') && current.streaming
            ? streamSourceOf(current.text, item)
            : undefined;
          if (source !== undefined) {
            const have = typeof item.streamGeneration === 'number' && typeof item.streamBlocks === 'number'
              ? { generation: item.streamGeneration, blocks: item.streamBlocks }
              : undefined;
            rendered.push({ entryId: item.entryId, sessionId, html: '',
              stream: this.markdownStreams.render(streamKey, source, have) });
          }
          continue;
        }
        this.markdownStreams.delete(streamKey);
        const readLanguage = item.key
          ? this.readLanguageForMarkdown(sessionId, item.entryId, item.text)
          : undefined;
        const html = this.markdown.render(item.text, { readLanguage });
        // [CUSTOM- A render only applies to the text it was made from.
        //
        // `item.text` is a snapshot of the record as it looked when the client asked;
        // the record can have grown since (prose streams, and the ask goes out the
        // moment the record lands — 128). Storing that html anyway leaves the STORE
        // holding a rendering of a prefix, which the next snapshot (session switch,
        // reopen, tab focus) hands to the client as if it were current — the record
        // then shows its first few lines and nothing else. Dropping it is not a loss:
        // the record still has no html, so the client's settle-time request renders
        // the text it actually has.
        // [CUSTOM- A KEYED item is a sub-block of a tool card, not a
        // transcript record: there is nothing in the store to patch, the HTML goes
        // back to the element that asked for it. Skipping the patch also avoids a
        // pointless lookup for an id that can never be found.
        if (!item.key) {
          const current = this.transcripts.getEntry(sessionId, item.entryId);
          const renderedFrom = (current as { text?: string } | undefined)?.text;
          if (current && renderedFrom !== undefined && renderedFrom !== item.text) {
            log(`${LOG_PREFIX}: stale markdown reply dropped for ${item.entryId} (asked ${item.text.length} chars, now ${renderedFrom.length})`);
            continue;
          }
          this.transcripts.patch(sessionId, item.entryId, { html });
        }
        rendered.push({ entryId: item.entryId, sessionId, html, key: item.key });
      } catch (e) {
        skipped++;
        log(`${LOG_PREFIX}: markdown item ${item.entryId} failed: ${String(e)}`);
      }
    }
    if (rendered.length > 0) {
      this.post({ type: 'markdownRendered', items: rendered });
    }
    if (skipped > 0) {
      log(`${LOG_PREFIX}: skipped ${skipped} malformed markdown item(s) (rendered ${rendered.length})`);
    }
  }

  /** Trusted Read context comes from the host's own entry/tool stores, never the request. */
  private readLanguageForMarkdown(sessionId: string, entryId: string, text: string): string | undefined {
    const entry = this.transcripts.getEntry(sessionId, entryId);
    if (!entry || entry.kind !== 'tool') { return undefined; }
    const inv = this.tools.get(sessionId, entry.toolCallId);
    if (!inv) { return undefined; }
    return readLanguageForToolText(inv.kind, inv.locations, inv.content, text);
  }

  /**
   * [CUSTOM- 回放结束时由**宿主自己**把 markdown 补齐（2026-10-27 用户报
   * 「进场时消息没有渲染成 markdown」）。
   *
   * 正常路径是客户端来要：记录落地 / 定稿时发 `renderMarkdown`，宿主渲染后回填。
   * 真机日志里出现过一次 37 条记录的回放 —— 客户端**只**为最后一条发过请求，其余全部
   * 停在原文，而且两端都没有一条报错（客户端的请求计数、宿主的丢弃计数都是干净的）。
   * 也就是说这条往返会静默断在客户端那侧，而从那侧的日志看不出断在哪一步。
   *
   * 宿主手上有渲染器与权威文本，所以回放这种**有限且已经收尾**的流不该依赖那条往返：
   * 这里直接渲染一遍并推给客户端（补丁带 text 与 streaming:false，见客户端 patch 的
   * 「与文本一起到的 html 才作数」规则）。它同时修好另一种形态：客户端若丢了收尾的
   * revise，记录会永远停在 streaming，看起来像永远"正在输入"。
   *
   * 只处理已收尾的 assistant / thought（流式中的正文不能冻结在某一段上，见 pitfalls #49）。
   */
  private prefillReplayMarkdown(sessionId: string): void {
    const entries = this.collectMissingMarkdown(sessionId);
    if (entries.length === 0) { return; }
    log(`${LOG_PREFIX}: pre-rendering markdown for ${entries.length} replayed record(s) in ${sessionId}`);
    // [CUSTOM- Only tell the client when it is actually showing this session.
    // A load that finished after the user switched tabs must not push hundreds of
    // HTML revisions behind the new tab; the next `focus` snapshot carries them.
    const notify = this.isSessionFocusedOnAnySurface(sessionId);
    for (let at = 0; at < entries.length; at += ChatPanelHost.PREFILL_BATCH) {
      const batch = entries.slice(at, at + ChatPanelHost.PREFILL_BATCH);
      if (at === 0) {
        this.renderMarkdownBatch(sessionId, batch, notify);
      } else {
        // [CUSTOM- 大回放分片跑：一次渲染几百条会在宿主线程上造成一段可见的长任务。
        setTimeout(() => this.renderMarkdownBatch(sessionId, batch, notify), 0);
      }
    }
  }

  /** Is any MAIN surface recording this session as what it shows? */
  private isSessionFocusedOnAnySurface(sessionId: string): boolean {
    for (const [key, value] of this.surfaceFocused) {
      if (key !== 'side' && value === sessionId) { return true; }
    }
    return false;
  }

  /** 快照路径同样补齐：切回一个会话时不该再出现"先原文、后 markdown"。 */
  // [CUSTOM- 只同步补最新的 SNAPSHOT_PREFILL_LIMIT 条：快照在每次 boot/focus 上同步构建，
  // 一个刚回放完、几百条都没 html 的会话会在这里把 highlight.js 跑成一整个长任务。
  // 视口恢复后几乎总在末尾；更早的那些照常走客户端 markPending → renderMarkdown 往返。
  private prefillSnapshotMarkdown(sessionId: string): void {
    const entries = this.collectMissingMarkdown(sessionId);
    if (entries.length === 0) { return; }
    const recent = entries.length > ChatPanelHost.SNAPSHOT_PREFILL_LIMIT
      ? entries.slice(entries.length - ChatPanelHost.SNAPSHOT_PREFILL_LIMIT)
      : entries;
    this.renderMarkdownBatch(sessionId, recent, false);
  }

  /**
   * [CUSTOM- 会话安静下来之后把还缺 html 的记录补齐（2026-10-27 用户报
   * 「对话中的会话，最后一条消息卡片经常没有渲染，关掉重开就正常」）。
   *
   * 需要这一条的理由是"请求 → 回填"那条往返并不总是成立：
   * · 一轮结束后**轮次之外**还有输出（后台子任务、收尾晚到的分片）⇒ 这条记录再也收不到
   *   `streaming:false`，客户端的"定稿重试点"因此永远不触发（思考块连落地时都不入队）；
   * · 请求本身也会在客户端侧静默丢掉（回放取证：37 条记录只有最后一条被要过）。
   * 两种形态的后果一样：卡片停在原文，关掉重开会话（走快照）才恢复。
   *
   * 做法保守：会话**安静**了 SETTLE_PREFILL_MS 才动手；轮次仍在跑时**跳过还在 stream 的
   * 记录**（半截正文渲染出来，下一片又会变回原文）。轮次已结束则连 stream 的一起渲染 ——
   * 那正是"最后一条"的形状。
   */
  private armSettlePrefill(sessionId: string): void {
    const previous = this.settleTimers.get(sessionId);
    if (previous) { clearTimeout(previous); }
    const timer = setTimeout(() => {
      this.settleTimers.delete(sessionId);
      this.settlePrefillMarkdown(sessionId);
    }, ChatPanelHost.SETTLE_PREFILL_MS);
    this.settleTimers.set(sessionId, timer);
  }

  private settlePrefillMarkdown(sessionId: string): void {
    if (!this.sessionManager.getSession(sessionId)) { return; }
    const running = this.sessionManager.hasRunningTurn(sessionId);
    const entries = this.collectMissingMarkdown(sessionId, { includeStreaming: !running });
    if (entries.length === 0) { return; }
    log(`${LOG_PREFIX}: settled markdown for ${entries.length} record(s) in ${sessionId}`);
    this.renderMarkdownBatch(sessionId, entries, true);
  }

  /** 已收尾、有正文、还没有 html 的 assistant / thought / compact 记录。 */
  private collectMissingMarkdown(
    sessionId: string,
    opts: { includeStreaming?: boolean } = {},
  ): TranscriptEntry[] {
    const out: TranscriptEntry[] = [];
    for (const entry of this.transcripts.peekEntries(sessionId)) {
      if (entry.kind !== 'assistant' && entry.kind !== 'thought' && entry.kind !== 'compact') { continue; }
      const prose = entry as { text?: string; html?: string; streaming?: boolean };
      if (prose.streaming && !opts.includeStreaming) { continue; }
      // 空白正文渲染出来是空串（客户端也当"没有 html"），会让安静窗口每 600ms 重试一次。
      if (!prose.text || prose.text.trim().length === 0 || prose.html) { continue; }
      out.push(entry);
    }
    return out;
  }

  /** 渲染一批并落盘；`notify` 时逐条推给客户端（携带 text，客户端据此认领这份 html）。 */
  private renderMarkdownBatch(sessionId: string, entries: readonly TranscriptEntry[], notify: boolean): void {
    for (const entry of entries) {
      const prose = entry as { text?: string; html?: string };
      if (!prose.text || prose.html) { continue; }
      let html: string;
      try {
        html = this.markdown.render(prose.text);
      } catch (e) {
        log(`${LOG_PREFIX}: markdown pre-render failed for ${entry.id}: ${String(e)}`);
        continue;
      }
      if (!html) { continue; }
      // [CUSTOM- 只对**还在 store 里**的记录下发：分片跑的时候会话可能已经被关掉了。
      const updated = this.transcripts.patch(sessionId, entry.id, { html });
      if (notify && updated) {
        this.post({
          type: 'revise',
          sessionId,
          entryId: entry.id,
          // compact is not a streaming record; do not add a `streaming` field
          // that its client object does not define.
          patch: entry.kind === 'compact'
            ? { text: prose.text, html }
            : { text: prose.text, html, streaming: false },
        });
      }
    }
  }

  // --- Links / files -------------------------------------------------------

  private async handleOpenLink(href: string): Promise<void> {
    // Scheme allowlist. `command:` would turn agent output into IDE command
    // execution; javascript:/data:/file: are equally unacceptable here.
    let parsed: vscode.Uri;
    try {
      parsed = vscode.Uri.parse(href, true);
    } catch {
      return;
    }
    if (parsed.scheme !== 'http' && parsed.scheme !== 'https' && parsed.scheme !== 'mailto') {
      void vscode.window.showWarningMessage(`Blocked link with unsupported scheme: ${parsed.scheme}`);
      return;
    }
    await vscode.env.openExternal(parsed);
  }

  private async handleOpenFile(
    sessionId: string | undefined,
    rawPath: string,
    line?: number,
    endLine?: number,
  ): Promise<void> {
    if (!rawPath) { return; }
    // [CUSTOM- Resolve relative paths against the session that OWNS
    // the chip rather than whatever happens to be focused. The `verifySession`
    // guard already validated this id, so there is one source of truth for the
    // working directory (previously this read `this.focused.sessionId`, which
    // was equivalent only because the client filters by the focused session).
    // [CUSTOM-20261029] `sessionId` may be absent on the draft page; `fileUri`
    // then falls back to the first workspace folder.
    const session = sessionId ? sessionOf(this.sessionManager, sessionId) : undefined;
    const uri = fileUri(rawPath, session?.cwd);
    try {
      const doc = await vscode.workspace.openTextDocument(uri);
      let selection: vscode.Range | undefined;
      if (line && line > 0) {
        const lastRow = Math.max(0, doc.lineCount - 1);
        const startRow = Math.min(Math.max(0, line - 1), lastRow);
        if (endLine && endLine > 0) {
          // [CUSTOM-20261029] Reference chips carry an inclusive 1-based range:
          // select the whole range, ending at the end of the last line (not at
          // the start of the next one, so the trailing newline is not included).
          const endRow = Math.min(Math.max(startRow, endLine - 1), lastRow);
          selection = new vscode.Range(
            new vscode.Position(startRow, 0),
            doc.lineAt(endRow).range.end,
          );
        } else {
          const position = new vscode.Position(startRow, 0);
          selection = new vscode.Range(position, position);
        }
      }
      const options: vscode.TextDocumentShowOptions = { preview: true };
      if (selection) { options.selection = selection; }
      // [CUSTOM- 2026-12-06] `vscode.open` follows `workbench.editorAssociations`
      // (so an MPE/Preview association actually applies); `showTextDocument`
      // forces a text editor and bypasses those associations.
      await vscode.commands.executeCommand('vscode.open', uri, options);
      if (selection) {
        const active = vscode.window.activeTextEditor;
        const editor = active && active.document.uri.toString() === uri.toString()
          ? active
          : vscode.window.visibleTextEditors.find(
            (candidate) => candidate.document.uri.toString() === uri.toString(),
          );
        if (editor) {
          editor.selection = new vscode.Selection(selection.start, selection.end);
          editor.revealRange(selection, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        }
      }
    } catch (e: any) {
      void vscode.window.showWarningMessage(`Could not open ${rawPath}: ${e?.message ?? e}`);
    }
  }

  /**
   * Show a tool call's terminal output.
   *
   * ACP's `Terminal` tool-content is only a *reference* (`{terminalId}`) — the
   * client owns the terminal and must render it. Until now the chip was a dead
   * control because there was no path to the handler at all.
   */
  private handleOpenTerminal(sessionId: string, terminalId: string): void {
    if (!terminalId) { return; }
    const handlers = this.sessionManager.getConnectionForSession(sessionId)?.terminals;
    const snapshot = handlers?.readOutput(terminalId) ?? null;
    if (!snapshot) {
      this.reportError(sessionId, new Error(`Terminal ${terminalId} is no longer available.`));
      return;
    }
    const status = snapshot.exited
      ? `exited: ${snapshot.exitCode ?? 'signal ' + (snapshot.exitSignal ?? 'unknown')}`
      : 'still running';
    const text = [
      `$ terminal ${terminalId} (${status})${snapshot.truncated ? ' — output truncated' : ''}`,
      '',
      snapshot.output || '(no output yet)',
    ].join('\n');
    const entry = this.transcripts.appendContent(sessionId, [{ type: 'text', text }]);
    if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
  }

  // --- Permission presenter () --------------------------

  /**
   * Whether this prompt belongs to the modern panel — i.e. whether the panel can
   * eventually render it and the user can answer it there.
   *
   * [CUSTOM- This used to require the prompt's session to be the
   * FOCUSED one, which handed every background session's request to the window-level
   * QuickPick. That is wrong for a multi-session panel: the user's screenshot shows
   * the result — a modal question at the top of the window about a session they were
   * not looking at. A record is now created for any modern session (the client
   * filters by focused session, and the focus/boot snapshot brings it back), and when
   * it is NOT on screen the host sends a notification instead (see notifySession).
   *
   * Three conditions, all required: the session exists and its OWN agent is a modern
   * one (matching the focused agent's name was a latent bug — with only one modern
   * agent configured it never showed), and some surface exists to draw on. A hidden
   * surface is raised only for the FOCUSED session — the agent is blocked until this
   * is answered, and that is the session the user is working in. A background
   * session never steals the view; its notification does the telling.
   *
   * "No surface" still returns false on purpose: nothing can render, so the bridge's
   * dialog fallback stays the exit that cannot hang the agent (pitfall #14).
   */
  canPresent(sessionId: string): boolean {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return false; }
    if (session.sideChat) {
      const side = this.surfaces.get('side');
      if (!side || !this.sideChatOpener?.has(sessionId)) { return false; }
      if (this.surfaceFocused.get('side') === sessionId && !side.visible) { side.reveal(true); }
      return true;
    }
    const surface = this.surfaceShowing(sessionId) ?? this.activeSurface();
    if (!surface) { return false; }
    if (this.focused.sessionId === sessionId && !surface.visible) { surface.reveal(true); }
    return true;
  }

  private canSurfaceAccess(from: SurfaceKey, sessionId: string): boolean {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return false; }
    if (from === 'side') {
      return !!session.sideChat && this.surfaceFocused.get('side') === sessionId;
    }
    return !session.sideChat;
  }

  /** The surface a prompt would be drawn on (last active, else any). */
  private activeSurface(): ChatSurface | undefined {
    const active = this.lastActive && this.lastActive !== 'side'
      ? this.surfaces.get(this.lastActive)
      : undefined;
    return active ?? this.surfaces.get('view') ?? this.surfaces.get('editor');
  }

  /**
   * The surface a permission card for `sessionId` may be drawn on. A surface other
   * than the focused one can be showing that session (the two chat surfaces focus
   * independently), so the focused/active fast path comes first and the rest are
   * consulted as a fallback.
   */
  private surfaceShowing(sessionId: string): ChatSurface | undefined {
    if (sessionOf(this.sessionManager, sessionId)?.sideChat) {
      const side = this.surfaces.get('side');
      return side && this.isSurfaceShowing(side, sessionId) ? side : undefined;
    }
    const active = this.activeSurface();
    if (active && this.isSurfaceShowing(active, sessionId)) { return active; }
    for (const key of ['view', 'editor'] as const) {
      const surface = this.surfaces.get(key);
      if (surface && this.isSurfaceShowing(surface, sessionId)) { return surface; }
    }
    return undefined;
  }

  /** True when the surface is on screen and its focused session is `sessionId`. */
  private isSurfaceShowing(surface: ChatSurface, sessionId: string): boolean {
    return surface.visible && this.surfaceFocused.get(surface.key) === sessionId;
  }

  /**
   * [CUSTOM- True when the user is actually looking at this session:
   * it is the focused one AND a visible surface shows it. Everything else gets a
   * notification instead (the panel may be closed, hidden behind an editor, or
   * showing a different session entirely).
   */
  private isSessionOnScreen(sessionId: string): boolean {
    return !!this.surfaceShowing(sessionId);
  }

  /**
   * [CUSTOM- Tell the user about a session they are not looking at.
   * The on-screen check lives HERE rather than inside SessionNotifier: the host owns
   * `focused`/`surfaces`, and keeping the notifier free of host state is what makes
   * it testable with two lines (see SessionNotifier).
   */
  private notifySession(input: {
    kind: 'waiting-permission' | 'waiting-form' | 'turn-done' | 'background-stalled';
    sessionId: string;
    token: string;
    detail?: string;
    failed?: boolean;
  }): void {
    if (this.isSessionOnScreen(input.sessionId)) { return; }
    const label = this.sessionLabel(input.sessionId);
    const sent = this.notifier.notify({ ...input, label });
    // The persisted log is the debugging entry point (docs/dev-workflow.md): "did we
    // notify, and about what" must be answerable without a screenshot. The wording
    // itself is `composeNotice`'s; this line carries the identity.
    log(`${LOG_PREFIX}: notify ${input.kind} ${input.sessionId} ${sent ? 'sent' : 'duplicate'} (${label})`);
  }

  /**
   * "Claude Code · 修复登录 bug" — the same fallback chain `toSummary` uses for the tab
   * title, so a session named after its first message is called the same thing in a
   * notification as in the strip (078/164).
   */
  private sessionLabel(sessionId: string): string {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return sessionId.slice(0, 8); }
    const title = this.sessionTitles.get(sessionId)
      || session.title
      || this.sessionManager.getHistoryStore()?.get(session.agentName, sessionId)?.firstPrompt
      || '';
    return title ? `${session.agentDisplayName} · ${title}` : session.agentDisplayName;
  }

  // 轮次之外的 agent 工作（后台子任务）。
  //
  // 现象（用户报）：任务还在跑（在等子 agent），发送按钮却已经变回普通状态。
  // 根因：`running` 只由"`session/prompt` 请求还没返回"决定，而后台子任务**在轮次结束后继续
  // 干活**——轮次一结束，面板就让它看起来"空闲"了。
  //
  // 状态机（三条进出条件都要求**有证据**，不猜）：
  // · 进入：某个 tool call 的 `rawInput.run_in_background` 为真 —— 这是 agent 明说"我在后台
  // 起了个任务"，也是唯一能提前知道的信号（轮次还在飞时就要记下来，因为任务会比轮次活得久）；
  // · 保持：该会话还有**产出型**通知（助手/思考分片、工具调用/更新）⇒ 看门狗重新武装；
  // · 退出：① 收到 `<task-notification>` 注入块（后台任务汇报完毕，109 已经在处理这类块）
  // ② 新轮次开始（轮次自己就报告 running）③ 看门狗超时 —— 此刻**发一条通知**再恢复：
  // 静默地变回"可以发消息"正是用户看到的那种"没人告诉我发生了什么"。

  /**
   * [CUSTOM- This session keeps working outside the turn: stay "running"
   * until it reports back or goes quiet (see the block above).
   */
  private noteBackgroundTask(sessionId: string, reason: string): void {
    const existing = this.backgroundTasks.get(sessionId);
    if (existing) { clearTimeout(existing); }
    this.backgroundTasks.set(sessionId, setTimeout(
      () => this.endBackgroundTask(sessionId, 'quiet'),
      this.backgroundQuietMs,
    ));
    if (existing) { return; }
    log(`${LOG_PREFIX}: session ${sessionId} keeps running outside the turn (${reason})`);
    this.refreshSessions();
  }

  /** Stop waiting on background work (cause is for the log; `quiet` also notifies). */
  private endBackgroundTask(sessionId: string, cause: 'reported' | 'quiet' | 'turn' | 'closed'): void {
    const timer = this.backgroundTasks.get(sessionId);
    if (!timer) { return; }
    clearTimeout(timer);
    this.backgroundTasks.delete(sessionId);
    log(`${LOG_PREFIX}: session ${sessionId} is no longer waiting on background work (${cause})`);
    this.refreshSessions();
    if (cause === 'quiet') {
      // The wait is over, but not silently: "the button came back and nobody said why"
      // is exactly the experience this whole state exists to remove.
      this.notifySession({
        kind: 'background-stalled',
        sessionId,
        token: String(Date.now()),
        detail: `已 ${Math.round(this.backgroundQuietMs / 1000)} 秒没有输出`,
      });
    }
  }

  /** [CUSTOM- "running" for the summary: a turn in flight OR background work (task / sub-agent). */
  private isSessionRunning(sessionId: string): boolean {
    return this.sessionManager.isTurnInFlight(sessionId)
      || this.backgroundTasks.has(sessionId)
      || this.agentMaps.runningCount(sessionId) > 0;
  }

  /**
   * [CUSTOM- 关闭一个会话。2026-10-29：运行中会话的二次确认改由客户端负责
   * （`html/client/tabs.ts` 的 closeModel → NS.popover.confirm）——触发点是面板里的
   * ×/中键/右键/Delete，不需要宿主 modal 挡住整个窗口。这里仍走 closeSession：
   * 它在 `session/close` 之前先 `cancelTurn`，并保证待决的权限/表单请求被回答（ACP 契约）。
   */
  private async closeSession(agentName: string, sessionId: string): Promise<void> {
    // [CUSTOM- Alt+T 的撤销栈：关掉之后 store 里就没有这条会话了，所以描述符必须
    // 在关闭**之前**取下来（side chat 不参与还原 —— 它不是一个可单独重开的普通会话）。
    const closing = this.sessionManager.getSession(sessionId);
    const undo = closing && !closing.sideChat ? {
      agentName,
      sessionId,
      cwd: closing.cwd,
      title: closing.title,
      additionalDirectories: closing.additionalDirectories,
    } : undefined;
    try {
      await this.sessionManager.closeSession(agentName, sessionId);
      if (undo) { this.rememberClosed(undo); }
    } catch (e) {
      this.reportError(sessionId, e);
    }
  }

  private rememberClosed(entry: {
    agentName: string; sessionId: string; cwd: string; title?: string; additionalDirectories?: string[];
  }): void {
    // Re-closing the same id (close → reopen → close) must not leave two entries.
    for (let i = this.recentlyClosed.length - 1; i >= 0; i--) {
      if (this.recentlyClosed[i].sessionId === entry.sessionId) { this.recentlyClosed.splice(i, 1); }
    }
    this.recentlyClosed.push(entry);
    while (this.recentlyClosed.length > ChatPanelHost.RECENTLY_CLOSED_LIMIT) { this.recentlyClosed.shift(); }
  }

  /**
   * [CUSTOM- Alt+T: reopen the most recently closed session (a panel-level action,
   * not bound to the focused session). Reuses the history-open path, so a session
   * is replayed/resumed exactly as picking it from history would; already-live or
   * no-longer-configured entries are skipped.
   */
  /**
   * [CUSTOM- Rewind to a user message: keep the conversation up to the reply just
   * before it, retire the old tab, and hand the message text back to the composer.
   *
   * ACP has no rewind primitive, but a fork expresses the same thing: the adapter's
   * fork point is the assistant message id and the fork keeps everything up to it,
   * so forking at the previous reply ends the new session exactly before this user
   * message. File changes are NOT reverted (the adapter does not expose
   * `rewindFiles` over ACP). Rewinding before the first question is a fresh session
   * in the same place.
   */
  private async rewindTo(sessionId: string, entryId: string): Promise<void> {
    const session = sessionOf(this.sessionManager, sessionId);
    const entry = entryId ? this.transcripts.getEntry(sessionId, entryId) : undefined;
    if (!session || !entry || entry.kind !== 'user') { return; }
    if (this.isSessionRunning(sessionId) || this.sessionManager.isLoading(sessionId)) {
      this.reportError(sessionId, new Error('Stop the current turn before rewinding.'));
      return;
    }
    if (this.rewinding.has(sessionId)) { return; }
    const text = entry.text ?? '';
    const agentName = session.agentName;
    if (!profileFor(getAgentKind(agentName)).messageFork) {
      this.reportError(sessionId, new Error(
        `Rewind is not supported by ${agentName}: it needs message-level fork.`));
      return;
    }
    this.rewinding.add(sessionId);
    try {
      const entries = this.transcripts.peekEntries(sessionId);
      const index = entries.findIndex(e => e.id === entryId);
      let forkAt: string | undefined;
      // The nearest reply BEFORE this user message is the fork point.
      for (let i = index - 1; i >= 0; i--) {
        const candidate = entries[i];
        if (candidate.kind === 'assistant') { forkAt = candidate.messageId; break; }
      }
      log(`${LOG_PREFIX}: rewind ${sessionId} to entry ${entryId} (forkAt=${forkAt ?? 'new session'})`);
      let nextId: string;
      if (forkAt) {
        const forked = await this.sessionManager.forkSession(agentName, sessionId, { messageId: forkAt });
        nextId = forked.sessionId;
      } else {
        const created = await this.sessionManager.createSession(agentName, {
          cwd: session.cwd,
          additionalDirectories: session.additionalDirectories,
          focus: true,
        });
        nextId = created.sessionId;
      }
      // The new tab takes the old one's place (before the old one is closed).
      this.placeSessionAfterInTabOrder(sessionId, nextId);
      // The fork is live and focused; retire the old tab. It stays undoable via Alt+T.
      await this.closeSession(agentName, sessionId);
      this.post({ type: 'rewindReady', sessionId: nextId, text });
      this.refreshSessions();
    } catch (e) {
      this.reportError(sessionId, e);
    } finally {
      this.rewinding.delete(sessionId);
    }
  }

  private restoreLastClosed(): void {
    while (this.recentlyClosed.length > 0) {
      const rec = this.recentlyClosed.pop()!;
      if (this.sessionManager.getSession(rec.sessionId)) { continue; }
      if (!this.panelAgent(rec.agentName)) {
        log(`${LOG_PREFIX}: cannot reopen ${rec.sessionId}: agent "${rec.agentName}" is not configured`);
        continue;
      }
      log(`${LOG_PREFIX}: reopening last closed session ${rec.sessionId} (Alt+T)`);
      if (rec.additionalDirectories?.length) {
        // The history path reads the extra roots from the cache; make sure the ones the
        // live session had are there (agent-side lists never carried them).
        this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
          rec.agentName, rec.sessionId, rec.additionalDirectories);
      }
      void this.handleOpenHistorySession(rec.agentName, rec.sessionId, rec.cwd, rec.title, false, true)
        .then(opened => {
          if (!opened) {
            this.reportError(rec.sessionId, new Error('Could not reopen the last closed session.'));
          }
        })
        .catch(e => this.reportError(rec.sessionId, e));
      return;
    }
    this.reportError(null, new Error('No recently closed session to reopen.'));
  }

  /**
   * [CUSTOM- Clicking a notification: bring that session up.
   *
   * `force` is the established way to focus a session the host already considers
   * active (080/087) — without it the focus event never fires and the panel would
   * stay where it was. A visible surface is raised WITH focus (this is an explicit
   * user action, unlike canPresent's reveal); with no surface at all, the sidebar
   * is opened through the same command extension.ts already uses.
   */
  private revealSession(sessionId: string, label: string): void {
    if (!this.sessionManager.getSession(sessionId)) {
      // The notification outlived its session (it was closed meanwhile). Silence
      // here would look like a dead button (pitfall #29).
      log(`${LOG_PREFIX}: notification clicked for a session that is gone (${sessionId})`);
      return;
    }
    log(`${LOG_PREFIX}: notification clicked — revealing ${label} (${sessionId})`);
    if (sessionOf(this.sessionManager, sessionId)?.sideChat) {
      this.sideChatOpener?.activate(sessionId, { reveal: true, preserveFocus: false });
      return;
    }
    this.sessionManager.focusSession(sessionId, { force: true });
    const surface = this.activeSurface();
    if (surface) { surface.reveal(false); return; }
    void vscode.commands.executeCommand('vac-chat.focus');
  }

  // PermissionPresenter + ElicitationPresenter 共用
  // 这一对方法（两个接口的方法名相同，所以实现必须收一个联合类型再按形状分派；
  // 写两个同名方法在 TS 里是重复实现，编译不过）。canPresent 也共用同一套判据。
  show(state: PermissionState | ElicitationState): void {
    // [CUSTOM- This session goes from "the agent is working" to "nothing
    // moves until you answer", and the tab dot has to say so. The bridge has already put
    // the request in its pending list by the time it calls this (see PermissionBridge.show).
    this.refreshSessions();
    if (isElicitationState(state)) { this.showElicitation(state); return; }
    const session = sessionOf(this.sessionManager, state.sessionId);
    if (!session) {
      // [CUSTOM- Reachable for a request whose session went away in the
      // same tick; silence here would be a request nobody ever heard about (#29).
      log(`${LOG_PREFIX}: permission prompt for unknown session ${state.sessionId} (dropped)`);
      return;
    }
    this.transcripts.ensureSession(state.sessionId, session.agentName);
    const entry = this.transcripts.appendPermission(state.sessionId, state);
    if (entry) { this.post({ type: 'append', sessionId: state.sessionId, entries: [entry] }); }
    // [CUSTOM- Not on screen ⇒ tell the user (the record is there for
    // when they jump over; the notification is the way they learn about it).
    this.notifySession({ kind: 'waiting-permission', sessionId: state.sessionId, token: state.promptId, detail: state.title });
  }

  update(state: PermissionState | ElicitationState): void {
    // [CUSTOM- …and here it may go back (the bridge removes the request from
    // its pending list BEFORE calling this — see settleWith). A mere state change on a
    // card leaves the pending list alone, and the signature check makes this free.
    this.refreshSessions();
    if (isElicitationState(state)) { this.updateElicitation(state); return; }
    // appendPermission returns the existing entry for this promptId (after
    // applying the new state), so `patch` below only needs to tell the webview.
    const entry = this.transcripts.appendPermission(state.sessionId, state);
    if (!entry) { return; }
    this.post({ type: 'revise', sessionId: state.sessionId, entryId: entry.id, patch: { permission: state } });
  }

  // 表单卡的 presenter。与权限卡逐条同构：
  // 卡是 transcript 的一条记录（所以 boot/focus 的全量快照天然能把它带回来——重开面板、
  // 切走再切回、两个 surface 切换都不需要额外机制），回答走 elicitationAnswer 消息。
  showElicitation(state: ElicitationState): void {
    const session = sessionOf(this.sessionManager, state.sessionId);
    if (!session) {
      // [CUSTOM- Same reasoning as the permission branch above.
      log(`${LOG_PREFIX}: form for unknown session ${state.sessionId} (dropped)`);
      return;
    }
    this.transcripts.ensureSession(state.sessionId, session.agentName);
    const entry = this.transcripts.appendElicitation(state.sessionId, state);
    if (entry) { this.post({ type: 'append', sessionId: state.sessionId, entries: [entry] }); }
    // [CUSTOM- "会话等待选项确认" —— 与权限同一条通知纪律。
    this.notifySession({ kind: 'waiting-form', sessionId: state.sessionId, token: state.promptId, detail: state.message });
  }

  updateElicitation(state: ElicitationState): void {
    const entry = this.transcripts.appendElicitation(state.sessionId, state);
    if (!entry) { return; }
    this.post({ type: 'revise', sessionId: state.sessionId, entryId: entry.id, patch: { elicitation: state } });
  }

  // --- Tool views () ------------------------------------

  /**
   * The client reported a tool card with no view model.
   *
   * This is the recovery path for a card that was placed before its view model
   * existed (a bare `.tool` shell that `updateTool` used to be unable to repair).
   * If the invocation is genuinely gone there is nothing to send — but the log
   * line is the answer to "why is this card empty", which used to be invisible
   * (it only produced a `console.warn` inside the webview console).
   */
  private resendToolView(sessionId: string, entryId: string, toolCallId: string, to: SurfaceKey): void {
    const inv = toolCallId ? this.tools.get(sessionId, toolCallId) : undefined;
    if (!inv) {
      log(`${LOG_PREFIX}: client asked for the view of tool ${toolCallId || '(no id)'} in ${sessionId} but the invocation is not in the store (entry ${entryId})`);
      return;
    }
    log(`${LOG_PREFIX}: resending view for tool ${toolCallId} (client had none for entry ${entryId})`);
    // Targeted at the surface that asked: the other one already has it, and an
    // unnecessary toolUpdate would be a visual no-op anyway.
    this.post({ type: 'toolUpdate', sessionId, entryId, tool: toToolCallView(inv) }, to);
  }

  // --- Panel entry points: connect + history () ------

  /** Falls back to the panel's own agent when nothing is focused. */
  /**
   * [CUSTOM- Is the panel's agent connected right now?
   *
   * The empty state has to know. "No session yet — connect an agent" is WRONG once the
   * agent is already running: the panel can be sessionless with a live process (closing
   * the last session keeps the process; only `disconnectAgent` stops it), and its Connect
   * button then offers to do something that has already been done. Sent with every message
   * that can change what the empty state shows (boot / focus / sessionsChanged).
   */
  private panelAgentConnected(): boolean {
    const agent = this.panelAgent();
    return !!agent && this.sessionManager.isAgentConnected(agent);
  }

  private panelAgent(preferred?: string): string | null {
    if (preferred) { return preferred; }
    if (this.focused.agentName) { return this.focused.agentName; }
    return primaryAgentName() ?? null;
  }

  /** What the empty state calls the agent: the configured display name, else the config key. */
  private agentLabelOf(agent: string | null): string | undefined {
    if (!agent) { return undefined; }
    return getAgentConfig(agent)?.displayName || agent;
  }

  /** Every configured agent and its profile kind, for the tab-strip default-agent picker. */
  private agentChoices(): AgentChoice[] {
    return getAgentNames().map(name => ({ name, kind: getAgentKind(name) }));
  }

  private postAgentChoices(): void {
    if (this.attachedCount === 0) { return; }
    this.post({ type: 'agents', agents: this.agentChoices(), defaultAgent: primaryAgentName() ?? null });
  }

  /** Workspace folder used to scope the local history cache, when there is one. */
  private workspaceCwd(): string | undefined {
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  }

  /**
   * [CUSTOM- 面板一出现就把 agent 拉起来，不等 webview 渲染完再回一句 connectAgent。
   *
   * 首次连接慢在 npx 冷启动（真机日志里 initialize 花了 36s），而面板打开到发 connectAgent
   * 之间还隔着一整轮 HTML 渲染 + 1s 自动连接延时 —— 这段时间完全可以和 npx 重叠。
   * 只预热连接、**不建会话**：有可恢复会话时仍由空态卡片先问用户（同 handleConnectAgent）。
   * 失败不在这里报错：真正的连接流程会重试一次，并把原因显示在状态卡上。
   */
  prewarm(): void {
    if (!this.prefs.getAutoConnect()) { return; }
    const agent = this.panelAgent();
    if (!agent) { return; }
    // 已经有活的会话/连接 ⇒ ensureConnected 会直接命中缓存，这里只是省一次日志噪声。
    if (this.sessionManager.getSessionIdsForAgent(agent).length > 0) { return; }
    const startedAt = Date.now();
    log(`${LOG_PREFIX}: prewarming ${agent} while the panel renders`);
    void this.sessionManager.ensureConnected(agent)
      .then(() => log(`${LOG_PREFIX}: prewarm connected in ${Date.now() - startedAt}ms`))
      .catch(e => log(`${LOG_PREFIX}: prewarm failed after ${Date.now() - startedAt}ms: ${(e as any)?.message ?? String(e)}`));
  }

  /**
   * [CUSTOM- "Connect" button.
   *
   * [CUSTOM- Now means "make sure the process is up, then hand back
   * to the client": the client opens a DRAFT, and the session is created on the
   * first message. Creating one here (as `connectToAgent` does when none exists)
   * would leave an empty session in the agent's history for a user who only
   * wanted to check that the agent starts — and `session/close` does not remove
   * it again. The connectivity feedback the button exists for is preserved
   * because `ensureConnected` still throws when the process will not start.
   *
   * If sessions already exist, the newest is focused (reuse, not pile up).
   *
   * [CUSTOM- Every outcome now answers with a `connection` phase.
   * The client's "Connecting…" is driven by it, and it is the ONLY signal that
   * can end that phase: `refreshSessions` de-dups on a signature whose `conn:` bit
   * is already 1 when the process is up, and `ensureConnected` emits nothing in
   * that case — so a user with a live process and no session would otherwise be
   * stuck on "Connecting…" forever (pitfall #29).
   */
  private handleConnectAgent(agentName?: string): void {
    const agent = this.panelAgent(agentName);
    if (!agent) {
      // Answer anyway: without it the client never leaves the connecting phase.
      this.postConnection('failed', 'No agent available to connect.');
      this.reportError(null, new Error('No agent available to connect.'));
      return;
    }
    log(`${LOG_PREFIX}: connect requested for ${agent}`);
    const startedAt = Date.now();
    this.connectingAgent = agent;
    this.postConnection('connecting');
    void this.sessionManager.ensureConnected(agent)
      .then(async conn => {
        // [CUSTOM- 把"慢在哪一段"写进日志：spawn+npx+initialize 与 session/new 分开计时。
        log(`${LOG_PREFIX}: ${agent} initialized in ${Date.now() - startedAt}ms`);
        if ((this.draftSnapshot(agent)?.configOptions.length ?? 0) === 0) { this.probeDraftOptions(agent, conn); }
        const ids = this.sessionManager.getSessionIdsForAgent(agent);
        const newest = ids[ids.length - 1];
        if (newest) {
          this.sessionManager.focusSession(newest);
        } else {
          // [CUSTOM- 没有会话时**不要**在这里建：交给客户端开一张 New Session 草稿。
          // 草稿页现在有完整的目录 / 额外目录 / 模型 / 模式选择器（快照来自
          // `draft-options.json`），首条消息才 `session/new`。在这里建会话会在 agent
          // 历史里白留一个空会话，而且重载后恢复快照会把它当成「上次开着的标签」再端回来。
          // 有可恢复的会话时也只是先记日志：面板会停在恢复卡片上问用户。
          const recoverable = this.recoverableSessions();
          if (recoverable.length > 0) {
            log(`${LOG_PREFIX}: ${recoverable.length} session(s) are restorable — asking before creating a new one`);
          }
        }
        // [CUSTOM- 'connected' goes out AFTER the focus above, and the
        // order is load-bearing: the client opens a draft on 'connected' only when no
        // session is focused, so an inversion would hand the user a spare tab next to the
        // session that was just opened.
        this.postConnection('connected');
      })
      .catch(e => {
        this.postConnection('failed', (e as any)?.message ?? String(e));
        this.reportError(null, e);
      });
  }

  /** [CUSTOM- Broadcast one connection attempt's phase. */
  private postConnection(state: 'connecting' | 'connected' | 'failed', message?: string, detail?: string): void {
    // [CUSTOM- `connecting` 期间 agent 的 stderr 会以 detail 的形式跟着这条消息下发
    // （见 noteAgentStderr）—— 用户卡在连接界面时，那几行才是"为什么"。
    this.connecting = state === 'connecting';
    const payload: Record<string, unknown> = { type: 'connection', state };
    if (message) { payload.message = message; }
    if (detail) { payload.detail = detail; }
    const agentLabel = this.agentLabelOf(this.connectingAgent ?? this.panelAgent());
    if (agentLabel) { payload.agentLabel = agentLabel; }
    this.post(payload as never);
  }

  /**
   * [CUSTOM- agent 进程的 stderr：**只在连接中**转发给面板。
   *
   * 起因：用户报"一直卡在连接界面"。日志里真相很清楚 —— npx 在下载新版本适配器
   * （`The following package was not found and will be installed: …`），而 `initialize` 要等它；
   * 可那几行只进了日志，卡片上永远只有一句 "Connecting…"，用户无从判断是在下载还是死了。
   * 连接建立之后 stderr 就是噪声（各种无关 warn），所以那时不再往卡片上灌。
   */
  private noteAgentStderr(line: string): void {
    if (!this.connecting) { return; }
    const text = String(line ?? '').trim().slice(0, 160);
    if (!text) { return; }
    this.postConnection('connecting', undefined, text);
  }

  /**
   * [CUSTOM- Persist the start card's switch, then answer with whatever the
   * setting ACTUALLY holds — including when the write failed. Echoing the requested value
   * back would leave the checkbox showing something settings.json does not say, which is
   * the same lie the configuration listener exists to prevent.
   */
  private async handleSetAutoConnect(value: boolean): Promise<void> {
    try {
      await this.prefs.setAutoConnect(value);
    } catch (e) {
      log(`${LOG_PREFIX}: could not write ${AUTO_CONNECT_KEY}: ${String(e)}`);
    }
    this.postAutoConnectPref();
  }

  /** [CUSTOM- Tell every surface what the setting currently says. */
  /** [CUSTOM- 卡片上那个「记住我的选择」写回来的值（走 prefs 注入缝，同 autoConnect）。 */
  private async handleSetRestorePref(value: unknown): Promise<void> {
    const choice = resolveRestoreChoice(value);
    try {
      await this.prefs.setRestore(choice);
    } catch (e) {
      log(`${LOG_PREFIX}: could not write ${RESTORE_KEY}: ${String(e)}`);
    }
    this.postRestorePref();
  }

  private postAutoConnectPref(): void {
    this.post({ type: 'autoConnectPref', value: this.prefs.getAutoConnect() });
  }

  /**
   * [CUSTOM- History picker contents for one agent.
   *
   * Source order matters: **the local cache first when the agent is not
   * connected**, because `sessionManager.listSessions` calls `ensureConnected`
   * and would spawn an agent process just to render a menu. Once it IS connected
   * the agent-side list wins: it is authoritative and includes sessions this
   * window never saw.
   */
  private async handleListHistory(agentName?: string, cwd?: string): Promise<void> {
    const agent = this.panelAgent(agentName);
    // [CUSTOM- The client's address-bar directory, when it sent one. It is
    // what the filter's default is derived from (see postHistory); an empty or missing
    // value falls back to the host-side guess, which keeps older clients working.
    const askedCwd = typeof cwd === 'string' && cwd.trim().length > 0 ? cwd : undefined;
    if (!agent) {
      this.post({ type: 'history', agentName: '', sessions: [], source: 'local', error: 'No agent selected.' });
      return;
    }

    const connected = this.sessionManager.isAgentConnected(agent);
    const caps = this.sessionManager.getCachedCapabilities(agent);
    const local = (): Array<Omit<HistorySessionSummary, 'dirKey'>> => {
      const store = this.sessionManager.getHistoryStore();
      // [CUSTOM- 提供商连接（`<agent>@<providerId>`）上的会话也属于这个 agent 的历史。
      const names = [agent, ...(store?.agentNames() ?? []).filter(
        name => name !== agent && baseAgentName(name) === agent && !!getAgentConfig(name),
      )];
      const entries = names.flatMap(name => store?.list(name, this.workspaceCwd()) ?? []);
      // [CUSTOM- Live sessions are no longer hidden — the current
      // session should appear in the picker too (clicking it just re-focuses).
      return entries
        .map(e => ({
          sessionId: e.sessionId,
          title: e.title ?? e.firstPrompt ?? null,
          cwd: e.cwd,
          updatedAt: e.lastActiveAt,
          // [CUSTOM- Marked here (the merge no longer invents the mark): a
          // row only the cache knows about may be gone agent-side, and the client says so.
          fromCache: true,
          agentName: e.agentName,
        }));
    };

    try {
      if (connected && caps?.list) {
        const response = await this.sessionManager.listSessions(agent);
        const fromAgent = response.sessions
          .map(s => {
            const info = s as { sessionId?: unknown; title?: unknown; cwd?: unknown; updatedAt?: unknown };
            const sessionId = String(info.sessionId ?? '');
            // 历史列表 agent 侧缺 title 时回退本地缓存的 title/firstPrompt。
            const stored = this.sessionManager.getHistoryStore()?.get(agent, sessionId);
            const title = typeof info.title === 'string'
              ? info.title
              : (stored?.title ?? stored?.firstPrompt ?? null);
            return {
              sessionId,
              title,
              cwd: typeof info.cwd === 'string' ? info.cwd : undefined,
              updatedAt: typeof info.updatedAt === 'string' ? info.updatedAt : undefined,
              // A row from the agent's own list lives on the connection it was listed from, unless
              // the local cache knows it belongs to a provider connection.
              agentName: stored?.agentName ?? this.sessionManager.routeSessionAgent(agent, sessionId),
            };
          });
        // [CUSTOM- UNION with the local cache instead of replacing it.
        // The agent's `session/list` is not the whole truth: it omits sessions that are
        // still OPEN in another Claude Code window (measured — see
        // scripts/probe-session-list.mjs: 227 sessions listed, none
        // without a cwd, and two of this workspace's eight absent). A session this
        // workspace opened earlier lives in OUR cache regardless, so the union is what
        // makes "the list I saw before" and "the list I see now" agree.
        // [CUSTOM- …and with the agent's own transcript directory, which is
        // the only source that also covers sessions this workspace never opened (the
        // official Claude Code panel reads exactly that directory).
        this.postHistory(agent, 'merged', mergeHistoryRows(fromAgent, await this.readDiskHistory(agent), local()), askedCwd);
        return;
      }
      // Not connected: the cache plus (for Claude Code) the transcripts on disk.
      this.postHistory(agent, 'merged', mergeHistoryRows(await this.readDiskHistory(agent), local()), askedCwd);
    } catch (e: any) {
      // An agent-side failure still has the cache as a usable answer.
      this.postHistory(agent, 'local', local(), askedCwd,
        `Could not query the agent (${e?.message ?? e}); showing the local cache.`);
    }
  }

  /**
   * [CUSTOM- Rows recovered from the agent's OWN transcript directory.
   *
   * Only for Claude Code (that storage is a vendor detail — see diskSessions.ts), only for
   * the current workspace folder (the same scope the local cache uses), and never fatal:
   * every failure degrades to "no supplement", because this is an addition to the agent's
   * list, not a replacement for it.
   *
   * [CUSTOM- `cwd` overrides the scan directory — the history picker's
   * directory filter asks for the folder it is showing, which may be any folder the
   * agent lists (not just `workspaceFolders[0]`).
   */
  private async readDiskHistory(agent: string, cwd?: string): Promise<Array<Omit<HistorySessionSummary, 'dirKey'>>> {
    const dirCwd = cwd ?? this.workspaceCwd();
    if (!dirCwd) { return []; }
    const dir = transcriptDirFor(agent, dirCwd);
    if (!dir) { return []; }
    try {
      const rows = await readDiskSessions(dir, dirCwd);
      log(`${LOG_PREFIX}: transcript supplement ${rows.length} rows from ${dir}`);
      return rows
        // [CUSTOM- Keep live sessions in the list (deduped by the merge);
        // still drop rows without a cwd — they cannot be filtered or reopened.
        .filter(r => !!r.cwd)
        .map(r => ({
          sessionId: r.sessionId,
          title: r.title ?? null,
          cwd: r.cwd,
          updatedAt: r.updatedAt,
          fromDisk: true,
          agentName: this.sessionManager.routeSessionAgent(agent, r.sessionId),
        }));
    } catch (e) {
      log(`${LOG_PREFIX}: transcript supplement failed (ignored): ${(e as Error)?.message ?? e}`);
      return [];
    }
  }

  /**
   * [CUSTOM- Scan the transcript directory of ONE folder the picker's
   * filter selected, and hand back only the disk rows — as an INCREMENT, so the client
   * merges them without a full `history` replacement (which would reset the filter).
   */
  private async handleSupplementHistory(agentName: string | undefined, cwd: string): Promise<void> {
    const agent = this.panelAgent(agentName);
    if (!agent || !cwd) { return; }
    const rows = await this.readDiskHistory(agent, cwd);
    if (rows.length === 0) { return; }
    // [CUSTOM- 补扫也会带回归档过的行（磁盘转录不认我们的账）——同一个出口
    // 同一套过滤/覆盖，别让归档在"补扫"这条路上漏回来。
    const supplementLabels = this.sessionLabels();
    const sessions: HistorySessionSummary[] = rows
      .filter(s => !supplementLabels[s.sessionId]?.archived)
      .map(s => {
        const dirKey = directoryKey(s.cwd);
        const titled = supplementLabels[s.sessionId]?.title
          ? { ...s, title: supplementLabels[s.sessionId].title } : s;
        return dirKey ? { ...titled, dirKey } : titled;
      });
    this.post({ type: 'historySupplement', agentName: agent, cwd, sessions });
  }

  // 会话的本地覆盖（改名 / 归档）——读、写、改名流程。
  private sessionLabels(): Record<string, SessionLabelOverride> {
    return this.globalState?.get<Record<string, SessionLabelOverride>>(SESSION_LABELS_KEY) ?? {};
  }

  /** 覆盖标题；没有覆盖时返回 undefined，调用方继续走原来的回退链。 */
  private sessionLabelTitle(sessionId: string): string | undefined {
    const t = this.sessionLabels()[sessionId]?.title;
    return t ? t : undefined;
  }

  private async updateSessionLabel(sessionId: string, patch: SessionLabelOverride): Promise<void> {
    if (!this.globalState) { return; }
    const all = this.sessionLabels();
    await this.globalState.update(SESSION_LABELS_KEY, {
      ...all,
      [sessionId]: { ...(all[sessionId] ?? {}), ...patch },
    });
  }

  /**
   * 真删除一条会话（历史列表行的 Delete）。比 Archive 重：Archive 只是本地收起，这一步
   * 会向 agent 发 `session/delete` 并清掉本地缓存，**不可撤销**。
   *
   * 2026-10-29：二次确认改由客户端负责（`html/client/popover.ts` 的非模态浮层）——
   * 触发点就在历史列表里，不必用宿主 modal 挡住整个 IDE。宿主收到这条消息时用户已经确认过。
   * 做完回一条 `sessionAction {action:'delete'}`，列表据此摘掉那行（与 Archive 同一对账路径）。
   */
  private async handleDeleteSession(agentName: string, sessionId: string): Promise<void> {
    try {
      await this.sessionManager.deleteSession(this.sessionManager.routeSessionAgent(agentName, sessionId), sessionId);
      this.post({ type: 'sessionAction', action: 'delete', sessionId });
    } catch (e) {
      this.reportError(sessionId, e);
    }
  }

  /**
   * 改名：客户端带 `title` 时直接应用（2026-10-29：面板内输入浮层，不再弹宿主
   * InputBox）；缺省时保留原生输入框兜底。做完回一条 `sessionAction`。
   * 清空 / 取消都当"没改"——清空意味着"回到原始标题"，而那需要知道这条行的底层标题
   * （agent 的 / 缓存的 / 磁盘的都可能），列表这边拿不到它。宁可不动，也不猜。
   */
  private async handleRenameSession(sessionId: string, currentTitle: string, title?: string): Promise<void> {
    let next = title;
    if (next === undefined) {
      next = await vscode.window.showInputBox({
        title: 'Rename Session',
        prompt: 'New name for this session',
        value: currentTitle,
      });
    }
    if (next === undefined || next.trim() === '') { return; }
    const clean = next.trim();
    await this.updateSessionLabel(sessionId, { title: clean });
    this.post({ type: 'sessionAction', action: 'rename', sessionId, title: clean });
    // 开着这条会话的 tab / 树也要换名字：toSummary 的 title 链已插了覆盖，推一把让
    // 客户端拿到新的 sessionsChanged（签名里含 title，所以不会被去重掉）。
    this.refreshSessions();
  }

  /**
   * [CUSTOM- The ONE place a `history` reply is assembled.
   *
   * It exists because a reply now carries derived data as well as the rows: the
   * directory identity of every row and the filter's candidate directories. Three
   * reply paths (agent list, local cache, cache-after-error) each building that by
   * hand is how one of them ends up without a `dirKey` — the failure mode would be
   * rows that silently vanish from a filtered list.
   */
  private postHistory(
    agent: string,
    source: 'agent' | 'local' | 'merged',
    sessions: Array<Omit<HistorySessionSummary, 'dirKey'>>,
    currentCwd?: string,
    error?: string,
  ): void {
    // [CUSTOM- 本地覆盖在**唯一装配点**落地：归档的整行滤掉，改过名的换标题
    // （覆盖优先于任何来源的标题）。
    const labels = this.sessionLabels();
    const rows: HistorySessionSummary[] = sessions
      .filter(s => !labels[s.sessionId]?.archived)
      .map(s => {
        const dirKey = directoryKey(s.cwd);
        const titled = labels[s.sessionId]?.title ? { ...s, title: labels[s.sessionId].title } : s;
        return dirKey ? { ...titled, dirKey } : titled;
      });
    this.post({
      type: 'history',
      agentName: agent,
      // [CUSTOM- 2026-11-22] 抽屉标题行只画品牌图标（名称在 tooltip 里）。
      agentKind: getAgentKind(agent),
      source,
      sessions: rows,
      // [CUSTOM- `currentCwd` is the CLIENT's address-bar directory when it
      // sent one; the host-side guess is the fallback.
      directories: directoryOptions(rows, currentCwd ?? this.historyFilterCwd(agent)),
      ...(error ? { error } : {}),
    });
  }

  /**
   * [CUSTOM- The directory the history filter defaults to.
   *
   * [CUSTOM- Now only the FALLBACK (see postHistory): the panel's client
   * sends the directory its address bar is showing, which is the correct answer on a
   * draft page (drafts are client-local, 058) and is what the user actually sees. This
   * guess stays for callers that send none.
   *
   * The focused session's OWN directory, when that session belongs to the agent
   * being listed — the picker is per-agent and the focused session may belong to a
   * different one. Otherwise the first workspace folder. Undefined means "no
   * default": the client then opens the list unfiltered, which is the honest answer
   * for a session that has no directory yet (a draft).
   */
  private historyFilterCwd(agent: string): string | undefined {
    const focused = this.focused.sessionId
      ? sessionOf(this.sessionManager, this.focused.sessionId)
      : undefined;
    if (focused && focused.agentName === agent && focused.cwd) { return focused.cwd; }
    return this.workspaceCwd();
  }

  /** [CUSTOM- Open a session from the picker (load, else resume). */
  private async handleOpenHistorySession(
    agentName: string,
    sessionId: string,
    cwd?: string,
    title?: string,
    fromDraft = false,
    keepOthers = false,
  ): Promise<boolean> {
    const inFlight = sessionId ? this.openingHistorySessions.get(sessionId) : undefined;
    if (inFlight) {
      const ok = await inFlight;
      if (ok) {
        const live = sessionOf(this.sessionManager, sessionId);
        if (live) { this.sessionManager.focusSession(sessionId, { force: true }); }
      }
      return ok;
    }
    const run = this.openHistorySession(agentName, sessionId, cwd, title, fromDraft, keepOthers);
    if (sessionId) { this.openingHistorySessions.set(sessionId, run); }
    try {
      return await run;
    } finally {
      if (sessionId && this.openingHistorySessions.get(sessionId) === run) {
        this.openingHistorySessions.delete(sessionId);
      }
    }
  }

  private async openHistorySession(
    agentName: string,
    sessionId: string,
    cwd?: string,
    title?: string,
    fromDraft = false,
    // [CUSTOM- 恢复上次的会话：**保留**其它已打开的会话（099 的"替换语义"是给历史
    // 选择器用的 —— 那是导航，不该越点越多；恢复则相反，它就是要多开）。
    keepOthers = false,
  ): Promise<boolean> {
    // [CUSTOM- 行里记的连接可能已经被删掉的提供商：退回配置过的 agent 或仍存在的提供商连接。
    const routed = this.panelAgent(agentName ? this.sessionManager.routeSessionAgent(agentName, sessionId) : undefined);
    const agent = routed && getAgentConfig(routed) ? routed : this.panelAgent(agentName);
    if (!agent || !sessionId) { return false; }
    log(`${LOG_PREFIX}: opening history session ${sessionId} of ${agent}${cwd ? ` (cwd ${cwd})` : ''}`);
    try {
      // [CUSTOM- Picking from the history list SWITCHES the panel, it does
      // not pile up another tab: the currently focused session steps aside so the picked
      // one takes its place. Reported as "每次选历史都多开一个 tab" — the strip grew by
      // one on every visit, which is not what a history list means.
      //
      // Nothing is destroyed by this: the session stepping aside is still in the agent's
      // own history AND on disk, so the very same list reopens it later (that is the whole
      // point of §5.14/§5.24). A session that is ALREADY live keeps its tab — there is
      // nothing to replace, the pick is just a focus change.
      //
      // [CUSTOM- `fromDraft`: the CLIENT asked while sitting on a draft page.
      // That draft is what should step aside — not the focused SESSION, which the host
      // still holds (a draft is client-local, 058, so the host's `focused` names some
      // other session). The client discards its draft itself.
      const alreadyLive = !!this.sessionManager.getSession(sessionId);
      const current = this.focused.sessionId ? this.sessionManager.getSession(this.focused.sessionId) : undefined;
      let replaced: SessionInfo | undefined;
      if (!alreadyLive && !fromDraft && !keepOthers && current && current.sessionId !== sessionId) {
        // [CUSTOM- Never tear down a session that is still working: a running
        // turn would be cancelled, and a `session/load` in flight is closed under
        // its own loader (which then reports "Session was closed while loading").
        // The pick simply opens as an extra tab in that case.
        if (!this.isSessionRunning(current.sessionId) && !this.sessionManager.isLoading(current.sessionId)) {
          replaced = current;
        }
      }
      // [CUSTOM- Real per-message times, read before the replay starts
      // (the notifications arrive synchronously once it does).
      await this.preloadTranscriptTimes(agent, sessionId, cwd);
      // [CUSTOM- Pass the session's OWN directory. The picker shows
      // sessions from other directories (the agent-side list spans them), and
      // without this the agent was told the current workspace instead — so a
      // session belonging elsewhere was reopened as if it lived here.
      // [CUSTOM- The title too: the replay does not always re-send
      // session_info_update, so without it the tab would show the id prefix.
      // [CUSTOM- …and the extra roots this session was created with, so a
      // multi-root session reopens with the same view (persisted by the host on
      // first open, see SessionHistoryStore.setAdditionalDirectories).
      const stored = this.sessionManager.getHistoryStore()?.get(agent, sessionId);
      const how = await this.sessionManager.openExistingSession(agent, sessionId, {
        cwd, title, additionalDirectories: stored?.additionalDirectories,
      });
      if (how === 'resume') {
        const entry = this.transcripts.appendNotice(sessionId, 'info',
          'Resumed without replaying history (this agent does not support session/load).');
        if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
      }
      // [CUSTOM- The replace happens only AFTER the new session opened: a
      // failed load must leave the previous tab exactly where it was. `replaced`
      // was decided before the open (running/loading sessions are never replaced).
      if (replaced && this.sessionManager.getSession(replaced.sessionId)) {
        try {
          await this.sessionManager.closeSession(replaced.agentName, replaced.sessionId);
        } catch (e) {
          // A failed teardown must not undo the session the user asked for.
          log(`${LOG_PREFIX}: could not close ${replaced.sessionId} after switch (${String(e)})`);
        }
      }
      // [CUSTOM- Persist what this session actually has (the first open is the
      // only chance to learn it for sessions that came from the agent's list).
      const opened = sessionOf(this.sessionManager, sessionId);
      if (opened?.additionalDirectories?.length) {
        this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
          opened.agentName, sessionId, opened.additionalDirectories);
      }
      return true;
    } catch (e) {
      this.reportError(null, e);
      return false;
    }
  }

  // --- Draft page: directory choices + create-on-first-send (058) ----------

  /** How many recent directories the picker offers (user-configurable; keeps the drawer scannable). */
  private static readonly DEFAULT_RECENT_DIRECTORIES = 8;

  /** 「Recently used」的条数范围；0 = 不显示该分组。 */
  private static readonly RECENT_DIRECTORIES_MIN = 0;
  private static readonly RECENT_DIRECTORIES_MAX = 30;

  /**
   * 条数的唯一夹紧口（读取 / 回显 / 写入共用）。空串与空白视为「没填」→ 默认值：
   * `Number('') === 0`，直接交给 clampNumber 会把清空输入框静默解释成 0（隐藏分组）。
   */
  private static clampRecentDirectories(value: unknown): number {
    if (value === undefined || value === null
      || (typeof value === 'string' && value.trim() === '')) {
      return ChatPanelHost.DEFAULT_RECENT_DIRECTORIES;
    }
    return clampNumber(value, ChatPanelHost.RECENT_DIRECTORIES_MIN,
      ChatPanelHost.RECENT_DIRECTORIES_MAX, ChatPanelHost.DEFAULT_RECENT_DIRECTORIES);
  }

  /** 历史抽屉最多显示的条数；0 = 不限（默认），空/非法也落回 0。 */
  private static readonly HISTORY_DISPLAY_LIMIT_MAX = 10_000;

  private static clampHistoryDisplayLimit(value: unknown): number {
    if (typeof value !== 'number' && typeof value !== 'string') { return 0; }
    if (typeof value === 'string' && value.trim() === '') { return 0; }
    const n = Number(value);
    if (!Number.isFinite(n)) { return 0; }
    return Math.max(0, Math.min(ChatPanelHost.HISTORY_DISPLAY_LIMIT_MAX, Math.round(n)));
  }

  /** 历史抽屉宽度（px）：默认 600，空/非法也落回默认。 */
  private static readonly DEFAULT_HISTORY_WIDTH = 600;
  private static readonly HISTORY_WIDTH_MIN = 320;
  private static readonly HISTORY_WIDTH_MAX = 1200;

  private static clampHistoryWidth(value: unknown): number {
    if (value === undefined || value === null
      || (typeof value === 'string' && value.trim() === '')) {
      return ChatPanelHost.DEFAULT_HISTORY_WIDTH;
    }
    return clampNumber(value, ChatPanelHost.HISTORY_WIDTH_MIN,
      ChatPanelHost.HISTORY_WIDTH_MAX, ChatPanelHost.DEFAULT_HISTORY_WIDTH);
  }

  /** 回放预渲染 markdown 的每片条数（一次几百条会变成宿主线程上的长任务）。 */
  private static readonly PREFILL_BATCH = 40;
  /** Upper bound on how stale the tab strip may be while a reply streams. */
  private static readonly REFRESH_SOON_MS = 200;
  /** Snapshot prefill renders only this many newest records synchronously (see prefillSnapshotMarkdown). */
  private static readonly SNAPSHOT_PREFILL_LIMIT = 30;

  /** 会话安静多久之后补渲染 markdown（见 armSettlePrefill）。 */
  private static readonly SETTLE_PREFILL_MS = 600;

  private recentLimit(): number {
    return ChatPanelHost.clampRecentDirectories(this.uiPrefs?.recentDirectoryLimit);
  }

  // 草稿页的输入卡要"显示完整"（模式/模型/命令）。
  // 数据只能来自**该 agent 上一次会话**：模式/模型/可用命令在 ACP 里都是会话级的，而
  // `session/new` 没有 mode/model 入参（已核对 SDK 的 NewSessionRequest），草稿又还没有会话。
  // 所以这里按 agent 留一份"上次见到的快照"，草稿页拿它渲染、创建会话时再逐项校验后应用。
  /**
   * 记下某个会话当前的配置项与可用命令，作为该 agent 的草稿页快照。
   *
   * 调用点都挂在 SessionManager 的事件上（session-created / session-load-end /
   * config-options-changed / available-commands-changed），**不**挂 pushMeta —— 那个在
   * "没 surface attach"或"不是聚焦会话"时提前 return，后台会话的变化就进不来（而那正是下次
   * 点「+」要用的那份）。
   *
   * **空值不覆盖**：三条创建路径的时序并不一致，`[]` 常常只表示"这条路径还没填"而不是"这个
   * agent 没有"：
   * · `loadSession` 在建好 placeholder 后才把 `configOptions` 写回去（`session-created`
   * 早于它，且不走 `applyConfigOptions`）—— 所以这里还额外订阅了 `session-load-end`；
   * · `resumeSession` 的 `availableCommands` 恒为 `[]`（不重放），会把上一次好快照里的
   * 斜杠命令**清空**。
   * 一个陈旧的选项列表是无害的（应用时会逐项校验后跳过），而"快照退化"会让草稿页又变得不完整
   * —— 那正是这个功能要修的东西。空数组的代价则只是显示一个用不上、用不上就跳过的选项。
   */
  private rememberAgentOptions(sessionId: string): void {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return; }
    this.storeAgentOptions(session.agentName, session.configOptions ?? [], wireCommands(session));
  }

  /** Records one agent's composer options, persists them, and tells open drafts to re-ask. */
  private storeAgentOptions(
    agentName: string,
    configOptions: SessionConfigOption[],
    availableCommands: AgentOptionSnapshot['availableCommands'],
  ): void {
    const previous = this.draftOptions.get(agentName);
    const next: AgentOptionSnapshot = {
      configOptions: configOptions.length > 0 ? configOptions : (previous?.configOptions ?? []),
      availableCommands: availableCommands.length > 0 ? availableCommands : (previous?.availableCommands ?? []),
    };
    const signature = JSON.stringify(next);
    if (previous && JSON.stringify(previous) === signature) { return; }
    this.draftOptions.set(agentName, next);
    // globalState 只在真的变了才写：这个函数会跟着会话的每一次配置项变化跑。
    // [CUSTOM- 2026-11-21] 先并入磁盘上的其他窗口记录再写：只写本窗口内存会把
    // 另一个窗口刚记下的 agent 快照整个抹掉。
    const store: DraftOptionsStore = { ...(this.readDraftOptionsFile() ?? {}) };
    for (const [name, snapshot] of this.draftOptions) { store[name] = snapshot; }
    this.writeDraftOptionsFile(store);
    void this.globalState?.update(DRAFT_OPTIONS_KEY, store);
    // [CUSTOM- 2026-11-21] 已经打开的草稿页要跟着刷新：它在建快照之前就打开了，
    // 客户端不会自己重问 —— 不通知的话输入卡会一直停在"只有 + 和 /"。
    this.post({ type: 'draftOptionsChanged', agentName });
    log(`${LOG_PREFIX}: draft options for ${agentName}: ${next.configOptions.length} option(s), ${next.availableCommands.length} command(s)`);
  }

  /**
   * Fills a missing draft snapshot in a fresh environment: probes the agent once with a
   * throwaway session (see SessionManager.probeAgentOptions) and announces the snapshot so the
   * open draft re-requests its options.
   */
  private probeDraftOptions(agent: string, existingConn?: ConnectionInfo): void {
    if (this.optionProbes.has(agent) || this.optionProbed.has(agent) || !getAgentConfig(agent)) { return; }
    this.optionProbed.add(agent);
    const task = this.sessionManager.probeAgentOptions(agent, existingConn)
      .then(snapshot => {
        if (!snapshot || snapshot.configOptions.length === 0) { return; }
        const current = this.draftOptions.get(agent);
        if (current && current.configOptions.length > 0) { return; }
        this.storeAgentOptions(agent, snapshot.configOptions, wireCommandsOf(snapshot.availableCommands));
      })
      .catch(e => log(`${LOG_PREFIX}: options probe for ${agent} failed: ${(e as any)?.message ?? e}`));
    this.optionProbes.set(agent, task);
    void task.finally(() => {
      if (this.optionProbes.get(agent) === task) { this.optionProbes.delete(agent); }
    });
  }

  /**
   * [CUSTOM- The mode the user just picked, remembered per agent.
   *
   * Only USER actions call this (the three setters below) — never an agent-reported
   * change: a mode the agent switched to on its own (plan mode activating itself) is
   * not a preference, and letting those in would make the "default" silently follow
   * whatever the last session happened to do.
   *
   * The value is read from the config option (`category === 'mode'`), never from
   * `session.modes.currentModeId` — 128's rule: the option is the authoritative copy,
   * the other is a mirror only `applyConfigOptions` writes.
   */
  private rememberUserMode(sessionId: string): void {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session || session.sideChat) { return; }
    const option = modeOptionOf(session.configOptions);
    if (!option) { return; }
    const value = String((option as { currentValue?: unknown }).currentValue ?? '');
    if (!value) { return; }
    const previous = this.lastMode.get(session.agentName);
    if (previous && previous.configId === option.id && previous.value === value) { return; }
    this.lastMode.set(session.agentName, { configId: option.id, value });
    const store: LastModeStore = {};
    for (const [agentName, mode] of this.lastMode) { store[agentName] = mode; }
    void this.globalState?.update(LAST_MODE_KEY, store);
    log(`${LOG_PREFIX}: remembered mode ${option.id}=${value} for ${session.agentName}`);
  }

  /**
   * [CUSTOM- Apply the remembered mode to a BRAND NEW session.
   *
   * Same three gates as a draft selection (the shape is deliberately the same — this
   * IS "the value the user chose, applied to a session that did not exist yet"):
   * the option must still be offered, the value must still be a candidate, and an
   * equal current value is skipped (no round trip, no chance for a spurious notice).
   *
   * Unlike a draft selection, a failure is logged and NOT announced in the record: a
   * default is not a request. The user never asked for this particular value here, so
   * a line about it failing would be noise about something they cannot see.
   */
  private async applyRememberedMode(sessionId: string): Promise<void> {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return; }
    const remembered = this.lastMode.get(session.agentName);
    if (!remembered) { return; }
    const option = (session.configOptions ?? []).find(o => o.id === remembered.configId);
    if (!option || (option as { category?: string }).category !== 'mode') {
      log(`${LOG_PREFIX}: remembered mode ${remembered.configId} is not offered by ${sessionId} (agent ${session.agentName}); skipped`);
      return;
    }
    if (String((option as { currentValue?: unknown }).currentValue ?? '') === remembered.value) { return; }
    const valid = option.type === 'boolean'
      ? remembered.value === 'true' || remembered.value === 'false'
      : selectValues(option).includes(remembered.value);
    if (!valid) {
      log(`${LOG_PREFIX}: remembered mode value ${remembered.value} is no longer a candidate; skipped`);
      return;
    }
    try {
      await this.sessionManager.setConfigOption(sessionId, remembered.configId, remembered.value);
      // Seed the switch baseline: our own setter has already written the authoritative
      // copy, so the agent's next notification about the same state diffs to nothing.
      // Without it the application would be announced as a switch the user never made
      // (the same trap applyDraftSelections documents at length).
      const state = this.choiceState(sessionId);
      if (state) { this.choices.set(sessionId, state); }
      this.pushMeta(sessionId);
      log(`${LOG_PREFIX}: applied remembered mode ${remembered.configId}=${remembered.value} to ${sessionId}`);
    } catch (e: any) {
      log(`${LOG_PREFIX}: applying the remembered mode failed (ignored): ${e?.message ?? e}`);
    }
  }

  /**
   * [CUSTOM- Wait for the mode application `session-created` kicked off.
   *
   * The draft page must run its OWN selections after the default: both land as
   * `session/set_config_option` on one connection, and the one that arrives last wins
   * — the user's explicit pick may not be overwritten by a default.
   */
  private async awaitModeApply(sessionId: string): Promise<void> {
    const pending = this.modeApply.get(sessionId);
    this.modeApply.delete(sessionId);
    if (pending) { await pending; }
  }

  /**
   * [CUSTOM- 把设置面板里的「默认模型」套用到新建会话（2026-10-21）。
   * 与记住的模式同一组门槛：选项还在、值仍是候选、相同就跳过；失败只记日志，不打扰用户。
   */
  private async applyRememberedModel(sessionId: string): Promise<void> {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return; }
    const modelId = this.uiPrefs?.defaultModelByAgent?.[session.agentName];
    if (!modelId) { return; }
    const option = (session.configOptions ?? []).find(
      o => (o as { category?: string }).category === 'model',
    ) as { id?: string; currentValue?: unknown; options?: unknown } | undefined;
    if (!option || typeof option.id !== 'string') {
      log(`${LOG_PREFIX}: default model ${modelId} is not offered by ${sessionId} (agent ${session.agentName}); skipped`);
      return;
    }
    if (String(option.currentValue ?? '') === modelId) { return; }
    const values = selectValues(option as SessionConfigOption);
    const custom = agentCustomModels(session.agentName).some(model => model.modelId === modelId);
    if (!values.includes(modelId) && !custom) {
      log(`${LOG_PREFIX}: default model ${modelId} is no longer a candidate; skipped`);
      return;
    }
    try {
      await this.sessionManager.setConfigOption(sessionId, option.id, modelId);
      const state = this.choiceState(sessionId);
      if (state) { this.choices.set(sessionId, state); }
      this.pushMeta(sessionId);
      log(`${LOG_PREFIX}: applied default model ${option.id}=${modelId} to ${sessionId}`);
    } catch (e: any) {
      log(`${LOG_PREFIX}: applying the default model failed (ignored): ${e?.message ?? e}`);
    }
  }

  /**
   * [CUSTOM- 把设置面板里的「默认推理强度」套用到新建会话（2026-10-27）。
   * 推理强度在 ACP 里就是 category === 'thought_level' 的 config option
   * （Claude 的 Effort / Codex 的 reasoning_effort 都是这个类目），所以与默认模型同一组门槛：
   * 选项还在、值仍是候选、相同就跳过；失败只记日志，不打扰用户。
   */
  private async applyRememberedEffort(sessionId: string): Promise<void> {
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return; }
    const effort = this.uiPrefs?.defaultEffortByAgent?.[session.agentName];
    if (!effort) { return; }
    const option = (session.configOptions ?? []).find(
      o => (o as { category?: string }).category === 'thought_level',
    ) as { id?: string; currentValue?: unknown; options?: unknown } | undefined;
    if (!option || typeof option.id !== 'string') {
      log(`${LOG_PREFIX}: default effort ${effort} is not offered by ${sessionId} (agent ${session.agentName}); skipped`);
      return;
    }
    if (String(option.currentValue ?? '') === effort) { return; }
    if (!selectValues(option as SessionConfigOption).includes(effort)) {
      log(`${LOG_PREFIX}: default effort ${effort} is no longer a candidate; skipped`);
      return;
    }
    try {
      await this.sessionManager.setConfigOption(sessionId, option.id, effort);
      const state = this.choiceState(sessionId);
      if (state) { this.choices.set(sessionId, state); }
      this.pushMeta(sessionId);
      log(`${LOG_PREFIX}: applied default effort ${option.id}=${effort} to ${sessionId}`);
    } catch (e: any) {
      log(`${LOG_PREFIX}: applying the default effort failed (ignored): ${e?.message ?? e}`);
    }
  }

  private async awaitEffortApply(sessionId: string): Promise<void> {
    const pending = this.effortApply.get(sessionId);
    this.effortApply.delete(sessionId);
    if (pending) { await pending; }
  }

  private async awaitModelApply(sessionId: string): Promise<void> {
    const pending = this.modelApply.get(sessionId);
    this.modelApply.delete(sessionId);
    if (pending) { await pending; }
  }

  /**
   * [CUSTOM- 草稿页问"这个 agent 的输入卡该显示什么"。
   *
   * 必须**无条件回话**（哪怕是空的）：客户端要靠这条应答才把选择器/斜杠列表布置好，让它在
   * 没有快照时静默等，正是 pitfalls #29 的形态（"效果上没变化 ≠ 可以不回话"）。
   * 定向发给发起请求的那个面，理由同 058 那四条：这是"某个文档正在编辑的草稿"。
   */
  private handleListDraftOptions(agentName: string | undefined, draftId: string, to: SurfaceKey): void {
    const agent = this.panelAgent(agentName);
    const snapshot = agent ? this.draftSnapshot(agent) : undefined;
    const profile = profileFor(agent ? getAgentKind(agent) : 'generic');
    // [CUSTOM- 2026-11-21] 请求侧也留一行：多窗口/首次使用时要能直接看出是
    // "快照没读到" 还是 "客户端没渲染"（真机日志里排除这两类）。
    log(`${LOG_PREFIX}: listDraftOptions for ${agent ?? '(no agent)'}: `
      + `${snapshot?.configOptions.length ?? 0} option(s), ${snapshot?.availableCommands.length ?? 0} command(s)`);
    this.post({
      type: 'draftOptions',
      draftId,
      agentName: agent,
      // [CUSTOM- 2026-12-08] 草稿的初始 agent 可能是派生连接（New Session in This Folder）；
      // 客户端要据此区分"没选模型时沿用它"与"选了 Agent default 模型时回到基础 agent"。
      baseAgentName: agent ? baseAgentName(agent) : null,
      ...(providerOfAgent(agent ?? '')
        ? { providerId: providerOfAgent(agent ?? '')!.id, providerName: providerOfAgent(agent ?? '')!.name }
        : {}),
      // [CUSTOM- 模式那一项显示**记住的值**而不是上一条会话快照里的值：草稿页
      // 显示的就是"你不改的话会建成什么样"，而新建会话套用的正是记住的那个（159）。两处读的
      // 是同一条记录 —— 不是两份真相（pitfall #19）。
      configOptions: withRememberedMode(snapshot?.configOptions ?? [], agent ? this.lastMode.get(agent) : undefined),
      availableCommands: snapshot?.availableCommands ?? [],
      // [CUSTOM- 自定义模型别名——只对接受 `_meta.extraModels` 的 agent 下发。
      customModels: profile.customModels ? agentCustomModels(agent ?? '') : [],
      customModelsSupported: profile.customModels,
      // [CUSTOM- 2026-12-08 「Agent default」这一组用**全局**自定义模型（与当前连接无关）。
      defaultCustomModels: profile.customModels ? this.customModels() : [],
      // [CUSTOM- 可选提供商（草稿页的模型菜单按它分组：选中某个提供商的模型即锁定该提供商）。
      modelProviders: this.providerChoicesFor(agent),
      subagentModelsSupported: profile.subagentModel,
    }, to);
    if (agent && (snapshot?.configOptions.length ?? 0) === 0 && this.prefs.getAutoConnect()) {
      this.probeDraftOptions(agent);
    }
  }

  /**
   * [CUSTOM- Candidate directories for the draft page.
   *
   * Targeted at the asking surface: it is that document's draft being edited.
   */
  private async handleListDirectoryChoices(agentName: string | undefined, to: SurfaceKey): Promise<void> {
    const agent = this.panelAgent(agentName);
    this.post({
      type: 'directoryChoices',
      agentName: agent,
      workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath),
      favorites: this.favoriteDirectories(),
      recent: await this.recentDirectories(agent),
      defaultCwd: this.sessionManager.resolveDefaultCwd(),
      // [CUSTOM- 2026-11-13] 多根工作区：由客户端在草稿创建时把其它根种进
      // additionalDirectories（默认关，见 vac.autoAddWorkspaceFolders）。
      autoAddWorkspaceFolders: vscode.workspace.getConfiguration('vac').get<boolean>('autoAddWorkspaceFolders', false),
    }, to);
  }

  /**
   * [CUSTOM- 「Recently used」删一条（2026-10-28）。列表是**派生**的（会话条目的 cwd +
   * agent 的 session/list），所以删的是"不想再看到"的标记，随后重发候选让两处收敛。
   */
  private async handleRemoveRecentDirectory(path: string | undefined, to: SurfaceKey): Promise<void> {
    if (typeof path === 'string' && path.length > 0) {
      this.sessionManager.getHistoryStore()?.dismissRecentDirectory(path);
    }
    await this.handleListDirectoryChoices(undefined, to);
  }

  /**
   * [CUSTOM- 收藏一条目录（2026-12-07）。收藏是用户显式钉住的路径集合，与「Recently used」
   * 的派生列表分开存；同一目录在「Recently used」里再新建会话也不会改变收藏。
   */
  private favoriteDirectories(): string[] {
    const store = this.sessionManager.getHistoryStore();
    return favoriteDirectoryList(store?.favoriteDirectories() ?? []);
  }

  private async handleSetDirectoryFavorite(
    path: string | undefined,
    favorite: boolean,
    to: SurfaceKey,
  ): Promise<void> {
    if (typeof path === 'string' && path.length > 0) {
      const store = this.sessionManager.getHistoryStore();
      const key = directoryKey(path);
      // 收藏集合按原字符串存；同目录的另一种写法（F:/x / f:/x）必须落到同一条，
      // 否则取消收藏只删掉一种写法，列表里还会剩另一条。
      const existing = store?.favoriteDirectories().find(cwd => directoryKey(cwd) === key);
      if (favorite && !existing) { store?.setFavoriteDirectory(path, true); }
      else if (!favorite && existing) { store?.setFavoriteDirectory(existing, false); }
    }
    await this.handleListDirectoryChoices(undefined, to);
  }

  /**
   * Directories this agent has used, most recent first.
   *
   * Two sources, merged: the local history cache (durable, but `workspaceState`
   * scoped — a fresh workspace knows nothing) and the AGENT's own
   * `session/list`, which spans directories (it is what the "open previous
   * session" picker shows). The agent side needs a live connection and the
   * `list` capability, so it is only consulted when both are present — a
   * directory list is never worth spawning a process for.
   */
  private async recentDirectories(agent: string | null): Promise<string[]> {
    if (!agent) { return []; }
    const limit = this.recentLimit();
    // 0 = 分组关掉：连 agent 的 session/list 都不必问。
    if (limit <= 0) { return []; }
    const store = this.sessionManager.getHistoryStore();
    // [CUSTOM- 同一目录的不同写法只留一条（2026-10-28）。Windows 上同一个文件夹会被写成
    // 大写盘符与小写盘符两种（本地缓存与 agent 的 session/list 各记一种），原来按**原字符串**
    // 去重 ⇒ 下拉里出现两条一模一样的路径。身份归一在 historyDirs.recentDirectoryList 里
    // （与历史筛选器同一个 directoryKey，不另造一份）。
    const candidates: unknown[] = [];
    for (const cwd of store?.recentDirectories(agent) ?? []) { candidates.push(cwd); }
    if (this.sessionManager.isAgentConnected(agent)
      && this.sessionManager.getCachedCapabilities(agent)?.list) {
      try {
        const response = await this.sessionManager.listSessions(agent);
        for (const session of response.sessions) { candidates.push((session as { cwd?: unknown }).cwd); }
      } catch (e) {
        // A failed agent query is not worth failing the picker over: the local
        // cache is still a usable answer.
        log(`${LOG_PREFIX}: directory choices: agent list failed (${String(e)})`);
      }
    }
    return recentDirectoryList(candidates, limit, store?.dismissedRecentDirectories() ?? []);
  }

  /**
   * [CUSTOM- 换提供商（2026-12-07）：在目标提供商连接上**新开会话**，同 cwd / 额外根。
   * 可选把源会话最近若干条 user/assistant 消息作为首条提示带入（交接上下文）。
   * 源会话保留，新会话聚焦；标签页落在源会话右边。
   */
  private async handleContinueSessionWithProvider(
    sourceSessionId: string,
    providerId: string | undefined,
    modelId: string | undefined,
    copyContext: boolean,
  ): Promise<void> {
    const source = sessionOf(this.sessionManager, sourceSessionId);
    if (!source) { return; }
    const base = baseAgentName(source.agentName);
    const routed = providerId
      && this.providerChoicesFor(base).some(choice => choice.id === providerId && choice.compatible)
      ? agentForProvider(base, providerId)
      : base;
    log(`${LOG_PREFIX}: continue session ${sourceSessionId} on ${routed} (cwd ${source.cwd})`);

    try {
      const created = await this.sessionManager.createSession(routed, {
        cwd: source.cwd,
        additionalDirectories: source.additionalDirectories,
        focus: true,
      });
      if (created.additionalDirectories?.length) {
        this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
          created.agentName, created.sessionId, created.additionalDirectories);
      }
      this.placeSessionAfterInTabOrder(sourceSessionId, created.sessionId);
      this.refreshSessions();

      // 可选：把源会话的最近若干条对话作为首条提示带入。
      // [CUSTOM- 2026-12-08] 先等「记住的默认模型」落地，再应用用户点选的模型：
      // 两者都是同一条连接上的 setConfigOption，后到的赢；不等待会让默认模型覆盖选择。
      const modelReady = this.awaitModelApply(created.sessionId)
        .then(() => this.applyModelIfOffered(created.sessionId, modelId));
      if (copyContext) {
        const entries = this.transcripts.peekEntries(sourceSessionId);
        const context = this.contextFromEntries(entries);
        if (context) {
          void this.handleSendPrompt(created.sessionId, context, modelReady)
            .catch(e => this.reportError(created.sessionId, e));
        } else {
          void modelReady;
        }
      } else {
        void modelReady;
      }
    } catch (e: any) {
      this.reportError(sourceSessionId, e);
    }
  }

  /** 把最近若干条 user/assistant 消息拼成一条交接上下文（条数与字节双上限）。 */
  private contextFromEntries(entries: readonly TranscriptEntry[]): string {
    const MAX_ENTRIES = 12;
    const MAX_CHARS = 24 * 1024;
    const picked: Array<{ role: string; text: string }> = [];
    for (let i = entries.length - 1; i >= 0 && picked.length < MAX_ENTRIES; i--) {
      const entry = entries[i];
      if (entry.kind !== 'user' && entry.kind !== 'assistant') { continue; }
      if (entry.kind === 'assistant' && entry.streaming) { continue; }
      picked.unshift({ role: entry.kind === 'user' ? 'User' : 'Assistant', text: entry.text });
    }
    if (picked.length === 0) { return ''; }
    const lines = picked.map(p => `${p.role}: ${p.text}`);
    let body = lines.join('\n\n');
    if (body.length > MAX_CHARS) {
      body = body.slice(body.length - MAX_CHARS);
      const firstNewline = body.indexOf('\n');
      if (firstNewline > 0) { body = body.slice(firstNewline + 1); }
    }
    return [
      'The following is the conversation history from a previous session. Continue the conversation naturally.',
      '',
      body,
    ].join('\n');
  }

  /** 目标模型在新会话的候选里时才设置；不在则跳过（与草稿页的选择校验同义）。 */
  private async applyModelIfOffered(sessionId: string, modelId: string | undefined): Promise<void> {
    if (!modelId) { return; }
    const session = sessionOf(this.sessionManager, sessionId);
    if (!session) { return; }
    const option = (session.configOptions ?? []).find(
      o => (o as { category?: string }).category === 'model',
    ) as { id?: string; currentValue?: unknown } | undefined;
    if (!option || typeof option.id !== 'string') { return; }
    if (String(option.currentValue ?? '') === modelId) { return; }
    const values = selectValues(option as SessionConfigOption);
    const custom = agentCustomModels(session.agentName).some(model => model.modelId === modelId);
    if (!values.includes(modelId) && !custom) {
      log(`${LOG_PREFIX}: model ${modelId} is not offered by new session ${sessionId}; skipped`);
      return;
    }
    try {
      await this.sessionManager.setConfigOption(sessionId, option.id, modelId);
      this.syncChoices(sessionId);
      this.pushMeta(sessionId);
    } catch (e: any) {
      log(`${LOG_PREFIX}: applying model ${modelId} to ${sessionId} failed: ${e?.message ?? e}`);
    }
  }

  /** Native folder picker — the webview cannot open one itself. */
  private async handlePickDirectory(to: SurfaceKey, purpose?: 'cwd' | 'additionalDirectories'): Promise<void> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Use this directory',
      defaultUri: vscode.Uri.file(this.sessionManager.resolveDefaultCwd()),
    });
    this.post({ type: 'directoryPicked', path: picked?.[0]?.fsPath ?? null, purpose }, to);
  }

  /** [CUSTOM- Native file / folder picker — 'Files or folders' 菜单项（多选）。 */
  private async handlePickFiles(to: SurfaceKey, kind?: 'files' | 'folders'): Promise<void> {
    const folders = kind === 'folders';
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: !folders,
      canSelectFolders: folders,
      canSelectMany: true,
      openLabel: folders ? 'Add folder' : 'Add files',
      defaultUri: vscode.Uri.file(this.sessionManager.resolveDefaultCwd()),
    });
    this.post({
      type: 'filesPicked',
      paths: (picked ?? []).map(uri => uri.fsPath),
      ...(folders ? { kind: 'folders' as const } : {}),
    }, to);
  }

  /**
   * [CUSTOM- The draft's first message: create the session **with
   * the chosen directory**, then send.
   *
   * This is the whole point of the draft page. Creating the session earlier (on
   * `+`) and recreating it when the directory changes would be simpler code, but
   * `session/close` does NOT remove a session from the agent's history — so every
   * directory change would leave another empty session behind (my own two
   * capture sessions are visible in that list as evidence).
   *
   * On failure the draft is left alone: the client keeps the tab AND the typed
   * text, and shows the message.
   */
  private async handleCreateDraftAndSend(
    draftId: string,
    agentName: string | undefined,
    cwd: string | undefined,
    text: string,
    selections: Array<{ configId: string; value: string }>,
    // [CUSTOM- 草稿页攒的附件：客户端本地拿着（草稿没有会话），随这条消息一起交上来。
    images: Array<{ id: string; name: string; mimeType: string; dataUrl: string }> = [],
    paths: string[] = [],
    // [CUSTOM- 与 paths 平行：草稿页攒下的目录引用（kind: 'folder'）与显示名/行区间。
    pathMeta: Array<{ kind?: 'folder'; name?: string; lineStart?: number; lineEnd?: number }> = [],
    // [CUSTOM- 草稿页显式勾选的额外根目录（多根工作区）。
    additionalDirectories: string[] = [],
    to: SurfaceKey = 'view',
    // [CUSTOM- 选中的模型所属提供商：会话建在 `<agent>@<providerId>` 这条派生连接上，
    // 提供商由此锁定（换提供商要新建会话）。
    providerId?: string,
    // [CUSTOM- 草稿页选中的子代理模型（缺省 = 跟随主模型）。
    subagentModel?: string,
  ): Promise<void> {
    const agent = this.panelAgent(agentName);
    if (!agent) {
      this.post({ type: 'draftFailed', draftId, message: 'No agent to start a session with.' }, to);
      return;
    }
    // [CUSTOM- 有附件就该能发（客户端那条"空文字 + 有附件也可以发"的判据同义）。
    if (text.trim().length === 0 && images.length === 0 && paths.length === 0) {
      this.post({ type: 'draftFailed', draftId, message: 'Nothing to send.' }, to);
      return;
    }
    const target = cwd?.trim() || this.sessionManager.resolveDefaultCwd();
    // [CUSTOM- 提供商只在仍然存在、且协议对得上时生效；否则退回 Agent 默认路由。
    const routed = providerId
      && this.providerChoicesFor(agent).some(choice => choice.id === providerId && choice.compatible)
      ? agentForProvider(agent, providerId)
      : agent;
    log(`${LOG_PREFIX}: draft ${draftId}: creating a session for ${routed} in ${target}`);

    try {
      const subagent = profileFor(getAgentKind(routed)).subagentModel
        && typeof subagentModel === 'string' && subagentModel.trim()
        ? subagentModel.trim()
        : undefined;
      const session = await this.sessionManager.createSession(routed, {
        cwd: target,
        focus: true,
        additionalDirectories,
        ...(subagent ? { subagentModel: subagent } : {}),
      });
      // [CUSTOM- Remember the extra roots with the history row so reopening this
      // session (also after a window reload) can pass them to session/load.
      if (session.additionalDirectories?.length) {
        this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
          session.agentName, session.sessionId, session.additionalDirectories);
      }
      // [CUSTOM- 草稿页攒的附件：会话已经有了，**走与普通附件完全相同的那条路**
      // （handleAttachImage / handleAttachPaths），于是 handleSendPrompt 读 this.attachments /
      // imageData 时自然就带上了 —— 这里不另存一份，避免两份账（pitfall #19）。
      // 必须排在 `draftResolved` 前面：客户端收到它会把本地草稿态（含附件 chip）清空，
      // 晚到的 `attachments` 广播会把用户刚发出去的 chip 又装回来。
      for (const image of images) {
        this.handleAttachImage(session.sessionId, image.id, image.name, image.mimeType, image.dataUrl);
      }
      if (paths.length > 0) { this.handleAttachPaths(session.sessionId, paths, pathMeta); }

      // [CUSTOM- 会话一建好就放行界面（清空输入框、把草稿换成真会话、把用户气泡画出来），
      // 不再等模式/模型/推理强度与草稿选择落地 —— 那几发 set_config_option 只属于"首轮必须
      // 跑在用户选的配置上"这条发送前约束，不该挡界面刷新。原先它们是串在 `session/new`
      // 后面的第二段等待，用户看到的就是"顿一下，然后输入框和消息面板才一起刷新"。
      this.post({ type: 'draftResolved', draftId, sessionId: session.sessionId }, to);
      const ready = this.applyDraftConfiguration(session, selections).catch((e: unknown) => {
        log(`${LOG_PREFIX}: applying the draft's configuration failed (the message still goes out): ${String(e)}`);
      });
      void this.handleSendPrompt(session.sessionId, text, ready)
        .catch(e => this.reportError(session.sessionId, e));
    } catch (e: any) {
      this.post({ type: 'draftFailed', draftId, message: errorDetail(e) }, to);
    }
  }

  /** [CUSTOM- 草稿页首条消息前必须落地、但不必挡住界面刷新的配置工作。 */
  private async applyDraftConfiguration(
    session: SessionInfo,
    selections: Array<{ configId: string; value: string }>,
  ): Promise<void> {
    // 先等"记住的默认模式"落地（session-created 那次应用），再应用用户显式选过的值：
    // 两个都是同一条连接上的 setConfigOption，后到的赢。
    await this.awaitModeApply(session.sessionId);
    // [CUSTOM- 默认模型也要先落地，避免和草稿页的显式模型选择抢同一条连接（后到的赢）。
    await this.awaitModelApply(session.sessionId);
    // [CUSTOM- 默认推理强度排在默认模型之后（见 session-created 那处注释）。
    await this.awaitEffortApply(session.sessionId);
    await this.applyDraftSelections(session, selections);
  }

  /**
   * [CUSTOM- 把草稿页选好的配置项应用到刚建出来的这个会话上。
   *
   * 三道闸门，缺一不可：
   * · 按**新会话**的 configOptions 校验（id 存在 + 取值仍在候选里）——快照可能来自 agent
   * 的旧版本，这正是"陈旧无害"这句话兑现的地方；
   * · 与当前值相同的直接跳过：省一次往返，也少一次让 agent 推通知的机会；
   * · 单项失败**不阻断**首条消息（一个坏值不该让用户发不出话），但也不许静默（pitfalls #29）：
   * 记日志 + 在记录区留一行，否则用户只会看到选择器自己弹回默认值。
   */
  private async applyDraftSelections(
    session: SessionInfo,
    selections: Array<{ configId: string; value: string }>,
  ): Promise<void> {
    if (selections.length === 0) { return; }
    // 记录区可能还没有这个会话的桶：`ensureSession` 平时由 `onSessionUpdate` 负责，而这里跑的时候
    // 首条消息还没发出去。少了这一句，下面那条"没能应用"的提示会被 `append` **静默丢掉**
    // （没有桶就返回 null）—— 正好复现它要避免的那个坑（这条是测试发现的）。
    this.transcripts.ensureSession(session.sessionId, session.agentName);
    const options = session.configOptions ?? [];
    // [CUSTOM- 自定义模型（`vac.customModels`）不在 agent 的候选列表里，但用户
    // 在草稿页显式选过它 —— 放行并照常转发给 agent（agent 最终裁决），否则会被当成坏值跳过。
    // 只对接受 `_meta.extraModels` 的 agent 放行：其它 agent 从没收到过这些 id。
    const customAllowed = profileFor(getAgentKind(session.agentName)).customModels;
    const customModelIds = new Set(customAllowed ? agentCustomModels(session.agentName).map(m => m.modelId) : []);
    let applied = 0;
    for (const { configId, value } of selections) {
      const option = options.find(o => o.id === configId);
      if (!option) {
        log(`${LOG_PREFIX}: draft selection ${configId} is not offered by session ${session.sessionId}; skipped`);
        continue;
      }
      if (String((option as { currentValue?: unknown }).currentValue) === value) { continue; }
      const valid = option.type === 'boolean'
        ? value === 'true' || value === 'false'
        : selectValues(option).includes(value)
          || ((option as { category?: string }).category === 'model' && customModelIds.has(value));
      if (!valid) {
        log(`${LOG_PREFIX}: draft selection ${configId}=${value} is no longer a valid value; skipped`);
        continue;
      }
      try {
        await this.sessionManager.setConfigOption(session.sessionId, configId, value);
        applied += 1;
        // [CUSTOM- 用户在草稿页显式选过的模式，也算"用户的选择"——下次新建会话
        // 的默认值就是它（否则这里选一次、下个会话又弹回旧值，看起来就是没记住）。
        if ((option as { category?: string }).category === 'mode') {
          this.rememberUserMode(session.sessionId);
        }
      } catch (e: any) {
        const message = errorDetail(e);
        log(`${LOG_PREFIX}: draft selection ${configId}=${value} failed: ${message}`);
        const entry = this.transcripts.appendNotice(
          session.sessionId, 'info',
          `Could not apply the ${option.name || configId} chosen on the new-session page. ${message}`,
        );
        if (entry) { this.post({ type: 'append', sessionId: session.sessionId, entries: [entry] }); }
      }
    }
    // 播种切换基线：我们自己的 setter 已经把权威那份写对了，所以 agent 随后推来的同状态通知
    // diff 为空（pitfall #34 那套"两份副本 + 去重"的既定前提）。不播种的话，只要 agent 在应用
    // 之前已经推过一次 session/update（onSessionUpdate 会拿**默认值**当基线），应用后的通知就
    // 会被当成一次用户从未做过的"切换"播报出来。
    if (applied > 0) {
      const state = this.choiceState(session.sessionId);
      if (state) { this.choices.set(session.sessionId, state); }
      this.pushMeta(session.sessionId);
      log(`${LOG_PREFIX}: draft applied ${applied} selection(s) to ${session.sessionId}`);
    }
  }

  // --- Outbound messages ---------------------------------------------------

  // 单目标 → 广播（可定向）。
  // 两个面同时存在时，除 `boot` 外的一切都必须两端一致：客户端本来就按
  // `currentSessionId` 过滤，所以广播既安全又是让两侧保持同步的最简做法。
  //
  // [CUSTOM- 这里同时是**合帧队列的入口**：按消息类型决定走
  // 「攒一帧再发」（可按条目合并）还是「立即发」（结构性）。路由表放在这一处，
  // 而不是散在每个调用点——漏改一个调用点就会静默破坏 INV-A（revise 越过 append）
  // 或 INV-C（sessionsChanged 被延迟，Send/Stop 按钮状态错）。
  private post(message: ExtToChat | MarkdownRendered, to?: SurfaceKey): void {
    const type = (message as { type?: string }).type ?? '';
    // [CUSTOM- While a `session/load` replay is running, its records are NOT
    // streamed to the webview. The client shows the loading overlay anyway, and
    // thousands of per-entry appends would fill the webview's FIFO message queue;
    // a tab switch made during the load (the client posts `focusSession`) would
    // then wait behind that backlog and the message panel would only follow once
    // the load ended. The store still receives every record; the load-end handler
    // sends one fresh `focus` snapshot when the session is still the focused one.
    if (TRANSCRIPT_MESSAGE_TYPES.has(type)) {
      const sessionId = (message as { sessionId?: string }).sessionId;
      if (sessionId && this.sessionManager.isLoading(sessionId)) { return; }
    }
    // [CUSTOM- One choke point for "a session produced output": every
    // transcript-bearing message goes through here, so the unread marker cannot be
    // remembered on some append paths and forgotten on others (which is what a
    // per-call-site approach would eventually do).
    if (type === 'append' || type === 'appendText' || type === 'revise' || type === 'toolUpdate') {
      const sessionId = (message as { sessionId?: string }).sessionId;
      const session = sessionId ? sessionOf(this.sessionManager, sessionId) : undefined;
      const current = session?.sideChat
        ? this.surfaceFocused.get('side') === sessionId
        : this.focused.sessionId === sessionId;
      if (sessionId && !current && !this.unread.has(sessionId)) {
        this.unread.add(sessionId);
        // Tell the strip immediately. Without this the dot could wait for the next
        // unrelated refresh — some append paths (a notice, terminal output) never
        // call refreshSessions themselves.
        this.refreshSessions();
      }
    }
    if (!to && !STRUCTURAL_MESSAGE_TYPES.has(type)) {
      this.outbox.enqueue(message as ExtToChatMessage);
      return;
    }
    this.postNow(message, to);
  }

  /** Broadcast (or target) immediately, bypassing the coalescing queue. */
  private postNow(message: ExtToChat | MarkdownRendered, to?: SurfaceKey): void {
    if (to) {
      const only = this.surfaces.get(to);
      if (only) { this.send(only, message); }
      return;
    }
    const type = (message as { type?: string }).type;
    for (const surface of this.surfaces.values()) {
      if (surface.key === 'side' && (type === 'boot' || type === 'focus' || type === 'sessionsChanged')) { continue; }
      this.send(surface, message);
    }
  }

  private send(surface: ChatSurface, message: ExtToChat | MarkdownRendered): void {
    // Watch the returned promise: a payload that fails structured clone rejects,
    // and a bare `void` would swallow that. Silent send failures are exactly
    // what makes "the UI just shows nothing" impossible to diagnose.
    const sent = surface.webview.postMessage(message);
    void sent?.then(undefined, (e: unknown) => {
      log(`${LOG_PREFIX}: postMessage failed for "${(message as { type?: string }).type}" on "${surface.key}": ${String(e)}`);
    });
  }

  /**
   * [CUSTOM- 编辑器里「当前打开的文件」（含多行选区的行区间）→ 输入框的引用栏。
   *
   * 它让「把正在看的这个文件加进这条消息」从「找文件 + Attach File」变成点一下 `+`（与官方插件同一件事）。
   * 只在**签名变化**时推：`onDidChangeTextEditorSelection` 每次光标移动都会回调，而区间叠成「行号」之后，
   * 同一行里移动是不该发的（否则光标一动就是一条消息）。
   * `force` 用于面刚挂上来的那一刻 —— 签名是全局的，第二个面挂上来时不该因为「另一个面拿过了」而拿不到。
   */
  private pushActiveFile(force = false): void {
    if (this.attachedCount === 0) { return; }
    const info = readActiveFileFrom(vscode.window.activeTextEditor as ActiveEditorLike | undefined);
    const signature = info
      ? info.path + '|' + (info.lineStart ?? '') + '|' + (info.lineEnd ?? '')
      : '';
    if (!force && signature === this.activeFileSignature) { return; }
    this.activeFileSignature = signature;
    this.post({ type: 'activeFile', file: info });
  }

  /**
   * [CUSTOM- 记下「此刻开着哪些会话、聚焦哪一个」，供下次重开面板时恢复。
   *
   * - **顺序按 uiPrefs.tabOrder**：那正是客户端的手工顺序，恢复出来的 tab 才会回到原位。
   * - **只有本生命周期出现过会话之后，才允许写空表** —— 否则重载后刚启动、一个会话都还没有的
   * 那一瞬间就会把上一次的快照抹掉（而那正是要读它的时刻）。
   * - **防抖**：它挂在 created / closed / focus 三个事件上，而 focus 会因为"切标签"频繁发生。
   */
  private saveOpenSessions(): void {
    if (this.snapshotTimer) { clearTimeout(this.snapshotTimer); }
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      const live = this.liveSessionsInTabOrder();
      if (live.length === 0 && !this.sawLiveSession) { return; }
      // [CUSTOM- 恢复中的待加载页签仍是"开着的"，合并进快照并按上次顺序排好；
      // 否则目标会话的 session-created 一写快照就把其余恢复项冲掉了。
      const liveIds = new Set(live.map(s => s.sessionId));
      const pending = this.restoreQueue.filter(s => !liveIds.has(s.sessionId));
      const byId = new Map<string, RecoverableSession>();
      for (const s of live) { byId.set(s.sessionId, s); }
      for (const s of pending) { byId.set(s.sessionId, s); }
      const ordered: RecoverableSession[] = [];
      for (const prev of this.openSessions?.sessions ?? []) {
        const current = byId.get(prev.sessionId);
        if (current) { ordered.push(current); byId.delete(prev.sessionId); }
      }
      for (const current of byId.values()) { ordered.push(current); }
      const snapshot: OpenSessionsSnapshot = { sessions: ordered, focused: this.focused.sessionId };
      this.openSessions = snapshot;
      const write = this.globalState?.update(OPEN_SESSIONS_KEY, snapshot);
      if (write) { void Promise.resolve(write).catch(() => undefined); }
    }, SNAPSHOT_DEBOUNCE_MS);
  }

  /**
   * [CUSTOM- 恢复时把一条快照会话真正加载回来。
   *
   * 与历史选择器走**同一个决策点**（`openExistingSession`：load 优先、否则 resume），差别只有两点：
   * · 它**不动**其它已打开的会话（历史选择器有"替换语义"，恢复是"多开"）；
   * · 失败（会话在 agent 侧已经没了/转录被删）时把这一条从快照里摘掉，别下次再拿它问用户。
   */
  private async openSnapshotSession(entry: RecoverableSession, background = false): Promise<boolean> {
    const inFlight = this.openingHistorySessions.get(entry.sessionId);
    if (inFlight) { return inFlight; }
    const run = this.openSnapshotSessionOnce(entry, background);
    this.openingHistorySessions.set(entry.sessionId, run);
    try {
      return await run;
    } finally {
      if (this.openingHistorySessions.get(entry.sessionId) === run) {
        this.openingHistorySessions.delete(entry.sessionId);
      }
    }
  }

  private async openSnapshotSessionOnce(entry: RecoverableSession, background: boolean): Promise<boolean> {
    const agent = this.panelAgent(entry.agentName);
    if (!agent) { return false; }
    try {
      await this.preloadTranscriptTimes(agent, entry.sessionId, entry.cwd);
      const stored = this.sessionManager.getHistoryStore()?.get(agent, entry.sessionId);
      await this.sessionManager.openExistingSession(agent, entry.sessionId, {
        cwd: entry.cwd, title: entry.title, additionalDirectories: stored?.additionalDirectories,
        focus: !background,
      });
      const opened = sessionOf(this.sessionManager, entry.sessionId);
      if (opened?.additionalDirectories?.length) {
        this.sessionManager.getHistoryStore()?.setAdditionalDirectories(
          opened.agentName, entry.sessionId, opened.additionalDirectories);
      }
      return true;
    } catch (e) {
      log(`${LOG_PREFIX}: could not restore ${entry.sessionId}: ${(e as Error)?.message ?? String(e)}`);
      this.restoreQueue = this.restoreQueue.filter(s => s.sessionId !== entry.sessionId);
      this.openSessions = {
        sessions: (this.openSessions?.sessions ?? []).filter(s => s.sessionId !== entry.sessionId),
        focused: this.openSessions?.focused ?? null,
      };
      this.globalState?.update(OPEN_SESSIONS_KEY, this.openSessions);
      if (!background) { this.reportError(null, e); }
      return false;
    }
  }

  /**
   * After the focused restored tab is back, initialize the remaining snapshot tabs in the
   * background (one at a time, without stealing focus). Each finished load registers its
   * session and `refreshSessions` replaces the local "not loaded yet" tab.
   */
  private restoreRemainingSnapshotSessions(): void {
    if (this.restoreQueue.length === 0) { return; }
    void (async () => {
      while (this.restoreQueue.length > 0) {
        const entry = this.restoreQueue.shift()!;
        if (this.sessionManager.getSession(entry.sessionId)) { continue; }
        if (this.openingHistorySessions.has(entry.sessionId)) { continue; }
        await this.openSnapshotSession(entry, true);
        await new Promise(resolve => setTimeout(resolve, 0));
      }
    })();
  }

  /** 活着的会话，按客户端那份手工顺序排（不在表里的按 SessionManager 的顺序接在后面）。 */
  private liveSessionsInTabOrder(): RecoverableSession[] {
    const app = ideLabel();
    const out: RecoverableSession[] = this.sessionManager.getMainLiveSessions().map(session => ({
      agentName: session.agentName,
      sessionId: session.sessionId,
      ...(session.cwd ? { cwd: session.cwd } : {}),
      ...(session.title ? { title: session.title } : {}),
      ...(app ? { app } : {}),
    }));
    const rank = new Map<string, number>();
    (this.uiPrefs?.tabOrder ?? []).forEach((id, index) => rank.set(id, index));
    const known = out.filter(s => rank.has(s.sessionId));
    const unknown = out.filter(s => !rank.has(s.sessionId));
    known.sort((a, b) => (rank.get(a.sessionId) ?? 0) - (rank.get(b.sessionId) ?? 0));
    return known.concat(unknown);
  }

  /** [CUSTOM- 新会话 tab 落在源会话右边：把完整顺序写回 `uiPrefs.tabOrder` 并广播。 */
  private placeSessionAfterInTabOrder(sourceId: string, newSessionId: string): void {
    const liveIds = this.sessionManager.getMainLiveSessions().map(session => session.sessionId);
    const order = sanitizeTabOrder(
      insertSessionAfter(this.uiPrefs?.tabOrder ?? [], liveIds, sourceId, newSessionId),
    );
    const next: UiPrefs = { ...this.projectUiPrefs('main'), tabOrder: order };
    this.commitUiPrefs('main', next);
  }

  private clearSessionUiPrefs(scope: UiPrefsScope, sessionId: string): void {
    const previous = this.projectUiPrefs(scope);
    const next: UiPrefs = { ...previous };
    let changed = false;
    for (const key of SESSION_FLAG_PREF_KEYS) {
      const values = previous[key];
      if (!values || !Object.prototype.hasOwnProperty.call(values, sessionId)) { continue; }
      const copy = { ...values };
      delete copy[sessionId];
      next[key] = copy;
      changed = true;
    }
    if (scope === 'main' && previous.tabOrder?.includes(sessionId)) {
      next.tabOrder = previous.tabOrder.filter(id => id !== sessionId);
      changed = true;
    }
    if (!changed) { return; }
    this.commitUiPrefs(scope, next);
  }

  /**
   * [CUSTOM- 可以恢复的会话：快照里**现在不活的**那些（活着的已经是 tab 了）。
   *
   * 已被答复（选过"开始新的"）或设置是 `never` 时返回空 —— 上层据此决定"问不问"，
   * `handleConnectAgent` 也据此决定"要不要当场建一个新会话"。
   */
  private recoverableSessions(): RecoverableSession[] {
    if (this.restoreDismissed) { return []; }
    if (this.prefs.getRestore() === 'never') { return []; }
    const snapshot = this.openSessions;
    if (!snapshot || snapshot.sessions.length === 0) { return []; }
    // [CUSTOM- 与当前 IDE 相同的 app 就不必送到面板上：只有"跨环境"的那几条才需要标注。
    const self = ideLabel();
    return snapshot.sessions
      .filter(s => !this.sessionManager.getSession(s.sessionId))
      .map(({ app, ...rest }) => (app && self && app === self ? rest : { ...rest, app }));
  }

  /**
   * [CUSTOM- 设置面板的数据源（2026-10-21）。宿主是唯一写者：
   * · `vac.*` 键 → VS Code 配置 / 跨 IDE 全局文件（写当前生效层，见 writeSetting）；
   * · `panel.*` 键 → 面板 UiPrefs（globalState，跨窗口/两个面共享）；
   * · `action.*` / `about.*` → 按钮与只读信息。
   * 新增一项设置 = 这里加一行 + `handleSetSetting` 加一个 case。
   */
  /** [CUSTOM- 设置面板与设置项的语言（默认英文；`UiPrefs.language` 可切到中文）。 */
  private uiLanguage(): UiLanguage {
    return resolveUiLanguage((this.uiPrefs ?? DEFAULT_UI_PREFS).language);
  }

  /** 需要按语言分支的文案（动态拼接/带参数的设置项；静态文案由客户端共享词典翻译）。 */
  private uiText(en: string, zh: string): string {
    return this.uiLanguage() === 'zh' ? zh : en;
  }

  private settingsItems(): SettingItem[] {
    const config = vscode.workspace.getConfiguration('vac');
    const prefs = this.uiPrefs ?? DEFAULT_UI_PREFS;
    const shortcuts = normalizeShortcutMap(prefs.shortcuts);
    const customSource = this.settingsIO.resolve('vac.customModels', 'global');
    const customValue = customSource.layers.find(entry => entry.layer === customSource.effective)?.value;
    const customModels = normalizeCustomModels(customValue);
    const providerSource = this.settingsIO.resolve('vac.modelProviders', 'global');
    const providerValue = providerSource.layers.find(entry => entry.layer === providerSource.effective)?.value;
    const providers = normalizeModelProviders(providerValue);
    const keyStatus: Record<string, ReturnType<typeof apiKeyStatus>> = {};
    for (const provider of providers) { keyStatus[provider.id] = apiKeyStatus(provider, process.env); }
    const agentNames = getAgentNames();
    // A renamed/removed agent falls back to "First agent", matching primaryAgentName().
    const configuredDefaultAgent = config.get<string>('defaultAgent') ?? '';
    const defaultAgent = agentNames.includes(configuredDefaultAgent) ? configuredDefaultAgent : '';
    // [CUSTOM- 从未写过时与客户端同一份默认（推理块 + 工具卡）；写过空数组就是"全不展开"。
    const kinds = prefs.autoExpandKinds === undefined
      ? ['thought', 'tool']
      : sanitizeAutoExpandKinds(prefs.autoExpandKinds);
    const logPath = logFilePath();
    return this.localizeSettingItems([
      {
        key: 'panel.language', group: 'general', type: 'select', scope: 'panel',
        label: this.uiText('Language', '语言'),
        description: this.uiText(
          'Language for the VAC settings panel and setting labels.',
          'VAC 设置面板与设置项文案的语言。',
        ),
        value: this.uiLanguage(),
        options: [
          { value: 'en', label: 'English' },
          { value: 'zh', label: '中文' },
        ],
      },
      {
        key: 'vac.autoConnectOnOpen', group: 'general', type: 'boolean',
        label: 'Connect automatically',
        description: 'Start the agent as soon as the chat panel opens.',
        value: this.prefs.getAutoConnect(),
        ...this.configScope('vac.autoConnectOnOpen', 'ide'),
      },
      {
        key: 'vac.defaultAgent', group: 'general', type: 'select',
        label: 'Default agent',
        description: 'Agent a sessionless panel connects to. “First agent” uses the first entry in vac.agents.',
        value: defaultAgent,
        options: [
          { value: '', label: 'First agent' },
          ...agentNames.map(name => ({ value: name, label: name })),
        ],
        ...this.configScope('vac.defaultAgent', 'ide'),
      },
      {
        key: 'vac.restoreSessionsOnOpen', group: 'general', type: 'select',
        label: 'Restore sessions on open',
        description: 'What to do with the sessions that were open when the window closed.',
        value: this.prefs.getRestore(),
        options: [
          { value: 'ask', label: 'Ask me' },
          { value: 'always', label: 'Always restore' },
          { value: 'never', label: 'Never restore' },
        ],
        ...this.configScope('vac.restoreSessionsOnOpen', 'ide'),
      },
      {
        key: 'vac.defaultWorkingDirectory', group: 'general', type: 'text',
        label: 'Default working directory',
        description: 'Leave empty to use the workspace folder of the active editor (falling back to the first workspace folder).',
        value: config.get<string>('defaultWorkingDirectory') ?? '',
        ...this.configScope('vac.defaultWorkingDirectory', 'ide'),
      },
      {
        key: 'vac.autoAddWorkspaceFolders', group: 'general', type: 'boolean',
        label: 'Add other workspace folders',
        description: 'For new sessions, add the other workspace folders as additional working directories (removable on the draft page).',
        value: config.get<boolean>('autoAddWorkspaceFolders', false),
        ...this.configScope('vac.autoAddWorkspaceFolders', 'ide'),
      },
      {
        key: 'panel.autoExpandDefault', group: 'chat', type: 'boolean', scope: 'panel',
        label: 'Auto-expand new output',
        description: 'Expand cards as new output arrives (sessions without their own setting).',
        value: prefs.autoExpandDefault === true,
      },
      {
        key: 'panel.autoExpandKinds.tool', group: 'chat', type: 'boolean', indent: true, scope: 'panel',
        label: 'Tool calls', value: kinds.includes('tool'),
      },
      {
        key: 'panel.autoExpandKinds.thought', group: 'chat', type: 'boolean', indent: true, scope: 'panel',
        label: 'Reasoning blocks', value: kinds.includes('thought'),
      },
      {
        key: 'panel.autoExpandKinds.diff', group: 'chat', type: 'boolean', indent: true, scope: 'panel',
        label: 'Diffs inside tool calls', value: kinds.includes('diff'),
      },
      {
        key: 'panel.flatTools', group: 'chat', type: 'boolean', scope: 'panel',
        label: 'Group sub-agent tool calls',
        description: 'Show a sub-agent’s tool calls under the call that started it.',
        value: prefs.flatTools !== true,
      },
      {
        key: 'panel.sendKey', group: 'chat', type: 'select', scope: 'panel',
        label: 'Send with',
        description: 'Shift+Enter always inserts a newline.',
        value: prefs.sendKey === 'ctrlEnter' ? 'ctrlEnter' : 'enter',
        options: [
          { value: 'enter', label: 'Enter' },
          { value: 'ctrlEnter', label: 'Ctrl/Cmd+Enter' },
        ],
      },
      ...this.defaultAgentItems(prefs),
      ...SHORTCUT_ACTIONS.map((action): SettingItem => ({
        key: 'panel.shortcut.' + action,
        group: 'shortcuts',
        type: 'shortcut',
        scope: 'panel',
        label: SHORTCUT_ACTION_LABELS[action],
        description: 'Use Disable to remove the binding.',
        value: shortcuts[action],
        ...(this.shortcutWarnings.has(action)
          ? { warning: this.shortcutWarnings.get(action) }
          : {}),
      })),
      {
        key: 'vac.autoApprovePermissions', group: 'chat', type: 'select',
        label: 'Permission requests',
        description: 'How permission requests from the agent are answered.',
        value: config.get<string>('autoApprovePermissions') ?? 'ask',
        options: [
          { value: 'ask', label: 'Ask me' },
          { value: 'allowAll', label: 'Approve everything' },
        ],
        warning: 'Approving everything lets the agent edit files and run tools without asking.',
        ...this.configScope('vac.autoApprovePermissions', 'ide'),
      },
      {
        key: 'panel.timesDefault', group: 'appearance', type: 'boolean', scope: 'panel',
        label: 'Show record times',
        description: 'Default for sessions that have no per-session value.',
        value: prefs.timesDefault === true,
      },
      {
        key: 'panel.markdownStyle', group: 'appearance', type: 'select', scope: 'panel',
        label: 'Markdown style',
        description: 'Typeface and accent colors for rendered messages. “Follow editor” uses the current theme as-is.',
        value: resolveMarkdownStyle(prefs.markdownStyle),
        options: [
          { value: 'editor', label: 'Follow editor' },
          { value: 'github', label: 'GitHub' },
          { value: 'obsidian', label: 'Obsidian' },
          { value: 'typora', label: 'Typora' },
          { value: 'atom', label: 'Atom' },
          { value: 'minimal', label: 'Minimal' },
          { value: 'things', label: 'Things' },
        ],
      },
      {
        key: 'panel.outlineMode', group: 'appearance', type: 'select', scope: 'panel',
        label: 'Outline layout',
        description: 'Where the conversation outline lives.',
        value: prefs.outlineMode === 'sidebar' ? 'sidebar' : 'popup',
        options: [
          { value: 'popup', label: 'Dropdown' },
          { value: 'sidebar', label: 'Pinned sidebar' },
        ],
      },
      {
        key: 'panel.outlineWidth', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Outline width (px)',
        description: 'Pinned sidebar width, between 160 and 480.',
        value: prefs.outlineWidth,
      },
      {
        key: 'panel.composerMaxWidth', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Composer width (px)',
        description: 'Maximum width of the input card, between 360 and 1200.',
        value: prefs.composerMaxWidth ?? 720,
      },
      {
        key: 'panel.inputMaxHeight', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Input box max height (px)',
        description: 'Between 80 and 800; also capped at 38% of the panel height.',
        value: prefs.inputMaxHeight ?? 320,
      },
      {
        key: 'panel.userMessageMaxHeight', group: 'appearance', type: 'number', scope: 'panel',
        label: 'User message max height (px)',
        description: 'Long user messages scroll inside the card; 0 = no limit. Also capped at 50% of the panel height.',
        value: prefs.userMessageMaxHeight ?? 360,
        min: 0,
        max: 1200,
        step: 20,
      },
      {
        key: 'panel.autoExpand.toolHeight', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Expanded tool card height (px)',
        description: 'For auto-expanded cards; 0 = no limit, taller output scrolls inside the card.',
        value: prefs.autoExpandToolHeight ?? 360,
      },
      {
        key: 'panel.autoExpand.thoughtHeight', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Expanded reasoning height (px)',
        description: 'For auto-expanded cards; 0 = no limit, taller reasoning scrolls inside the block.',
        value: prefs.autoExpandThoughtHeight ?? 240,
      },
      {
        key: 'panel.recentDirectoryLimit', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Recently used directories',
        description: this.uiLanguage() === 'zh'
          ? `选择器最多列出多少条最近目录（${ChatPanelHost.RECENT_DIRECTORIES_MIN}–${ChatPanelHost.RECENT_DIRECTORIES_MAX}；0 表示隐藏该分组）。`
          : `How many recent directories the picker offers (${ChatPanelHost.RECENT_DIRECTORIES_MIN}–${ChatPanelHost.RECENT_DIRECTORIES_MAX}; 0 hides the group).`,
        value: ChatPanelHost.clampRecentDirectories(prefs.recentDirectoryLimit),
        min: ChatPanelHost.RECENT_DIRECTORIES_MIN,
        max: ChatPanelHost.RECENT_DIRECTORIES_MAX,
      },
      {
        key: 'panel.historyDisplayLimit', group: 'appearance', type: 'number', scope: 'panel',
        label: 'Sessions in history list',
        description: this.uiLanguage() === 'zh'
          ? `历史抽屉筛选后最多显示多少条会话（0–${ChatPanelHost.HISTORY_DISPLAY_LIMIT_MAX}；0 表示全部显示）。`
          : `How many sessions the history drawer shows after filtering (0–${ChatPanelHost.HISTORY_DISPLAY_LIMIT_MAX}; 0 shows all).`,
        value: ChatPanelHost.clampHistoryDisplayLimit(prefs.historyDisplayLimit),
        min: 0,
        max: ChatPanelHost.HISTORY_DISPLAY_LIMIT_MAX,
        step: 1,
      },
      {
        key: 'panel.historyWidth', group: 'appearance', type: 'number', scope: 'panel',
        label: 'History list width (px)',
        description: this.uiLanguage() === 'zh'
          ? `历史抽屉宽度（${ChatPanelHost.HISTORY_WIDTH_MIN}–${ChatPanelHost.HISTORY_WIDTH_MAX}）；面板较窄时会自动收缩。`
          : `Width of the history drawer (${ChatPanelHost.HISTORY_WIDTH_MIN}–${ChatPanelHost.HISTORY_WIDTH_MAX}); it shrinks to fit a narrower panel.`,
        value: ChatPanelHost.clampHistoryWidth(prefs.historyWidth),
        min: ChatPanelHost.HISTORY_WIDTH_MIN,
        max: ChatPanelHost.HISTORY_WIDTH_MAX,
        step: 10,
      },
      {
        key: 'vac.logTraffic', group: 'advanced', type: 'boolean',
        label: 'Log ACP traffic',
        description: 'Write the JSON-RPC stream to the VAC Traffic channel and the log file.',
        value: config.get<boolean>('logTraffic') !== false,
        ...this.configScope('vac.logTraffic', 'ide'),
      },
      {
        key: 'vac.customModels', group: 'advanced', type: 'models',
        label: 'Agent default models',
        description: "Extra models for the agent's own routing (\"Agent default\"), injected as extra model choices (per agent support). Requests use the agent tool's own configured base URL (not Model providers). Stored in the cross-IDE global config unless overridden here.",
        value: customModels,
        modelBaseline: modelListBaseline(customSource.effective, customSource.writeTarget, customValue),
        ...(this.modelListSync ? { modelSync: this.modelListSync } : {}),
        ...this.configScope('vac.customModels', 'global', customSource),
      },
      {
        key: 'vac.modelProviders', group: 'advanced', type: 'providers',
        label: 'Model providers',
        description: 'Providers grouped by API key and base URL; each carries its own models. Stored in the cross-IDE global config (~/.vac/config.json) — keys are never written to settings.json. A session picks its provider when it is created: Claude takes "anthropic" providers, Codex takes "openai" (Responses API) ones.',
        value: providers,
        providerBaseline: providerListBaseline(providerSource.effective, providerSource.writeTarget, providerValue),
        ...(this.providerSync ? { providerSync: this.providerSync } : {}),
        providerKeyStatus: keyStatus,
        ...this.configScope('vac.modelProviders', 'global', providerSource),
      },
      {
        key: 'vac.agents', group: 'advanced', type: 'json',
        label: 'Agent configuration',
        description: 'JSON object: name → { command, args, env, kind }. Saved per IDE.',
        value: config.get('agents') ?? {},
        ...this.configScope('vac.agents', 'ide'),
      },
      {
        key: 'action.openAgentCache', group: 'advanced', type: 'action', actionLabel: 'Open',
        label: 'Open agent cache folder',
        description: this.agentCacheDir() ?? 'No cached runtime yet.',
      },
      {
        key: 'action.clearAgentCache', group: 'advanced', type: 'action', actionLabel: 'Clear',
        label: 'Clear agent runtime cache',
        description: 'Deletes the local agent install; the next start re-creates it with npm.',
        confirm: 'Delete the local agent runtime cache? The next start will re-create it with npm.',
      },
      {
        key: 'action.resetPanelPrefs', group: 'advanced', type: 'action', actionLabel: 'Reset',
        label: 'Reset panel preferences',
        description: 'Restore the panel UI defaults (outline, Times, auto-expand, composer size).',
        confirm: 'Reset the panel UI preferences to their defaults?',
      },
      {
        key: 'action.openLog', group: 'advanced', type: 'action', actionLabel: 'Open',
        label: 'Open log file',
        description: logPath ?? 'Not available yet.',
      },
      {
        key: 'action.copyBuildInfo', group: 'advanced', type: 'action', actionLabel: 'Copy',
        label: 'Copy build info',
        description: buildStamp(),
      },
      { key: 'about.version', group: 'advanced', type: 'info', label: 'Version', value: readPackageVersion() || '—' },
      { key: 'about.author', group: 'advanced', type: 'info', label: 'Author', value: '@zouv' },
      { key: 'about.agent', group: 'advanced', type: 'info', label: 'Agent', value: this.panelAgent() ?? '—' },
    ]);
  }

  /** [CUSTOM- 把静态设置项文案按当前界面语言翻成中文；默认英文原样返回。 */
  private localizeSettingItems(items: SettingItem[]): SettingItem[] {
    const language = this.uiLanguage();
    if (language !== 'zh') { return items; }
    return items.map(item => {
      const next: SettingItem = { ...item };
      next.label = translateUiText(language, item.label);
      if (item.description !== undefined) {
        next.description = translateUiText(language, item.description);
      }
      if (item.warning !== undefined) { next.warning = translateUiText(language, item.warning); }
      if (item.actionLabel !== undefined) {
        next.actionLabel = translateUiText(language, item.actionLabel);
      }
      if (item.confirm !== undefined) { next.confirm = translateUiText(language, item.confirm); }
      if (item.options) {
        next.options = item.options.map(option => ({
          value: option.value,
          label: translateUiText(language, option.label),
        }));
      }
      return next;
    });
  }

  /** [CUSTOM- 设置面板每行的作用域：默认层 + 当前生效层/各层取值。 */
  private configScope(
    key: string,
    scope: 'global' | 'ide',
    source = this.settingsIO.resolve(key, scope),
  ): Pick<SettingItem, 'scope' | 'source'> {
    return { scope, source };
  }

  // [CUSTOM- 扩展的 globalStorage 根目录：设置面板里的「打开/清除 agent 运行时缓存」
  // 需要它（缓存位于 `<root>/agents/<agent>`，见 core/AgentInstall.ts）。
  // 草稿页快照也落在这里（`draft-options.json`）：文件不按窗口缓存，多窗口即时可见。
  private storageRoot?: string;

  /** [CUSTOM- 由 ChatViewProvider 在构造后注入（避免把 9 个位置参数的顺序耦合进测试桩）。 */
  setStorageRoot(root: string | undefined): void {
    this.storageRoot = root;
    this.mergeDraftOptions(this.readDraftOptionsFile());
    this.importLegacyDraftOptions(root);
  }

  /** 从旧扩展 ID 的 globalStorage（同级目录）补回升级前的草稿快照。 */
  private importLegacyDraftOptions(root: string | undefined): void {
    if (!root) { return; }
    let imported = false;
    for (const legacyId of LEGACY_EXTENSION_IDS) {
      const store = this.readDraftOptionsFile(join(dirname(root), legacyId, DRAFT_OPTIONS_FILE));
      if (!store) { continue; }
      for (const agentName of Object.keys(store)) {
        const snapshot = store[agentName];
        if (!snapshot) { continue; }
        const existing = this.draftOptions.get(agentName);
        if (existing && (existing.configOptions.length > 0 || existing.availableCommands.length > 0)) { continue; }
        this.draftOptions.set(agentName, {
          configOptions: snapshot.configOptions ?? [],
          availableCommands: snapshot.availableCommands ?? [],
        });
        imported = true;
      }
    }
    if (!imported) { return; }
    const merged: DraftOptionsStore = {};
    for (const [agentName, snapshot] of this.draftOptions) { merged[agentName] = snapshot; }
    this.writeDraftOptionsFile(merged);
    log(`${LOG_PREFIX}: imported legacy draft options`);
  }

  private agentCacheDir(): string | undefined {
    return this.storageRoot ? join(this.storageRoot, 'agents') : undefined;
  }

  private draftOptionsFile(): string | undefined {
    return this.storageRoot ? join(this.storageRoot, DRAFT_OPTIONS_FILE) : undefined;
  }

  private readDraftOptionsFile(file = this.draftOptionsFile()): DraftOptionsStore | null {
    if (!file) { return null; }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as DraftOptionsStore;
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  private writeDraftOptionsFile(store: DraftOptionsStore): void {
    const file = this.draftOptionsFile();
    if (!file) { return; }
    try {
      mkdirSync(dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(store), 'utf8');
      renameSync(temp, file);
    } catch (e) {
      log(`${LOG_PREFIX}: could not persist draft options: ${String(e)}`);
    }
  }

  /** [CUSTOM- 只补缺：文件里已有的条目覆盖内存（文件是跨窗口的最新副本）。 */
  private mergeDraftOptions(store: DraftOptionsStore | null): void {
    if (!store) { return; }
    for (const agentName of Object.keys(store)) {
      const snapshot = store[agentName];
      if (!snapshot) { continue; }
      this.draftOptions.set(agentName, {
        configOptions: snapshot.configOptions ?? [],
        availableCommands: snapshot.availableCommands ?? [],
      });
    }
  }

  /**
   * [CUSTOM- 该 agent 的快照：内存优先，空/缺时**按需重读文件**。
   * 理由见 DRAFT_OPTIONS_KEY 的注释（多窗口时 Memento 不会更新，草稿页会退回空输入卡）。
   */
  private draftSnapshot(agent: string): AgentOptionSnapshot | undefined {
    const cached = this.draftOptions.get(agent);
    if (this.hasDraftSnapshot(cached)) { return cached; }
    const stored = this.readDraftOptionsFile()?.[agent];
    if (stored) {
      const next: AgentOptionSnapshot = {
        configOptions: stored.configOptions ?? [],
        availableCommands: stored.availableCommands ?? [],
      };
      this.draftOptions.set(agent, next);
      if (this.hasDraftSnapshot(next)) { return next; }
    }
    // 同一基础 agent 的派生提供商连接（`<agent>@<providerId>`）共享一套选项词表：用户之前
    // 只在提供商连接下用过该 agent 时，基础 agent 名下没有条目，草稿页不能因此变成空输入卡。
    const related = this.relatedDraftSnapshot(agent);
    return related ?? cached;
  }

  private hasDraftSnapshot(snapshot: AgentOptionSnapshot | undefined): boolean {
    return !!snapshot && (snapshot.configOptions.length > 0 || snapshot.availableCommands.length > 0);
  }

  private relatedDraftSnapshot(agent: string): AgentOptionSnapshot | undefined {
    const base = baseAgentName(agent);
    const stored = this.readDraftOptionsFile();
    const entries: Array<[string, AgentOptionSnapshot | undefined]> = [];
    for (const [name, snapshot] of this.draftOptions) { entries.push([name, snapshot]); }
    if (stored) {
      for (const name of Object.keys(stored)) { entries.push([name, stored[name]]); }
    }
    for (const [name, snapshot] of entries) {
      if (!name || name === agent || baseAgentName(name) !== base) { continue; }
      const next: AgentOptionSnapshot = {
        configOptions: snapshot?.configOptions ?? [],
        availableCommands: snapshot?.availableCommands ?? [],
      };
      if (this.hasDraftSnapshot(next)) { return next; }
    }
    return undefined;
  }

  /**
   * [CUSTOM- 每个 agent 两行「默认模型 / 默认推理强度」（新建会话时套用）：
   * 有候选就下拉，没候选就退化成文本输入（值在应用时仍会逐项校验）。
   */
  private defaultAgentItems(prefs: UiPrefs): SettingItem[] {
    const rows: SettingItem[] = [];
    for (const agent of getAgentNames()) {
      const modelKey = `panel.defaultModel.${agent}`;
      const modelValue = prefs.defaultModelByAgent?.[agent] ?? '';
      const modelChoices = this.agentChoicesFor(agent, 'model');
      const modelLabel = this.uiText(`${agent} default model`, `${agent} 默认模型`);
      const modelHint = this.uiText(
        'Empty = the agent default. Enter a model id.',
        '留空 = 使用 Agent 自身默认值。输入模型 ID。',
      );
      rows.push(modelChoices
        ? {
          key: modelKey, group: 'chat', type: 'select', indent: true,
          label: modelLabel,
          value: modelValue,
          options: modelChoices,
        }
        : {
          key: modelKey, group: 'chat', type: 'text', indent: true,
          label: modelLabel,
          description: modelHint,
          value: modelValue,
        });
      const effortKey = `panel.defaultEffort.${agent}`;
      const effortValue = prefs.defaultEffortByAgent?.[agent] ?? '';
      const effortChoices = this.agentChoicesFor(agent, 'thought_level');
      const effortLabel = this.uiText(`${agent} default effort`, `${agent} 默认推理强度`);
      const effortHint = this.uiText(
        'Empty = the agent default. Enter an effort id.',
        '留空 = 使用 Agent 自身默认值。输入推理强度 ID。',
      );
      rows.push(effortChoices
        ? {
          key: effortKey, group: 'chat', type: 'select', indent: true,
          label: effortLabel,
          value: effortValue,
          options: effortChoices,
        }
        : {
          key: effortKey, group: 'chat', type: 'text', indent: true,
          label: effortLabel,
          description: effortHint,
          value: effortValue,
        });
    }
    // 这一族都是面板 UiPrefs（globalState），不是 VS Code 配置。
    for (const row of rows) { row.scope = 'panel'; }
    return rows;
  }

  /**
   * [CUSTOM- 某个 agent 最后一次见到的某类配置项的候选值（用于设置面板的下拉）。
   * `category` 是 ACP 的类目：`model` / `thought_level` / `mode`…
   * 自定义模型（`vac.customModels`）不在 agent 的候选里，但用户显式配置过，所以一并列出。
   */
  private agentChoicesFor(agent: string, category: string): SettingOption[] | null {
    const snapshot = this.draftSnapshot(agent);
    const option = (snapshot?.configOptions ?? []).find(
      o => (o as { category?: string }).category === category,
    ) as { options?: unknown } | undefined;
    if (!option || !Array.isArray(option.options)) { return null; }
    const customAllowed = category === 'model' && profileFor(getAgentKind(agent)).customModels;
    const connectionModels = agentCustomModels(agent);
    const names = new Map<string, string>();
    if (customAllowed) {
      for (const model of connectionModels) { names.set(model.modelId, model.name || model.modelId); }
    }
    const out: SettingOption[] = [{ value: '', label: 'Agent default' }];
    for (const entry of option.options as Array<{ value?: unknown; name?: unknown; options?: unknown }>) {
      if (entry && Array.isArray(entry.options)) {
        for (const grouped of entry.options as Array<{ value?: unknown; name?: unknown }>) {
          if (grouped?.value === undefined) { continue; }
          const id = String(grouped.value);
          out.push({ value: id, label: names.get(id) || String(grouped.name ?? id) });
        }
      } else if (entry && entry.value !== undefined) {
        const id = String(entry.value);
        out.push({ value: id, label: names.get(id) || String(entry.name ?? id) });
      }
    }
    // [CUSTOM- 快照来自上一次会话，可能早于用户配置自定义模型（extraModels 只在
    // session/new 时注入）。新会话一定会带上它们，所以这里也补进候选——否则刚配好的模型
    // 无法设为默认值，看起来就像设置没生效。
    if (customAllowed) {
      for (const model of connectionModels) {
        const id = String(model.modelId || '').trim();
        if (!id || out.some(item => item.value === id)) { continue; }
        out.push({ value: id, label: model.name || id });
      }
    }
    return out.length > 1 ? out : null;
  }

  private postSettings(): void {
    if (this.attachedCount === 0) { return; }
    this.post({ type: 'settings', items: this.settingsItems(), language: this.uiLanguage() });
  }

  private postCustomModels(): void {
    if (this.attachedCount === 0) { return; }
    this.post({ type: 'customModels', customModels: this.customModels() });
  }

  /** 写进当前生效层：工作区覆盖存在时改工作区，否则改用户层/全局层。 */
  private async writeConfigSetting(key: string, value: unknown, scope: 'global' | 'ide'): Promise<void> {
    const source = this.settingsIO.resolve(key, scope);
    await this.settingsIO.write(key, value, source.writeTarget);
  }

  /**
   * [CUSTOM- 自定义模型列表的 compare-and-set 写入。
   *
   * · 基线 = 设置面板打开编辑器时拿到的 `modelBaseline`（生效层 + 写目标 + 值签名）。
   * · 写入前重新解析生效层；其他面 / 外部 settings.json 已改过则拒绝，并把当前值回给
   *   发起面（客户端保留本地草稿，明确让用户选 Reload / Overwrite）。
   * · `force` 只表示用户已确认 Overwrite，**不跳过** CAS：确认后若其他面又写入，
   *   仍按最新生效层重新报冲突，避免一次确认静默覆盖更新的数据。
   * · 所有写入经 `modelListWrites` 串行，连续拖拽提交不会互相把基线判冲突；单条失败
   *   只回自己的 error，不阻塞后续。
   */
  private handleSetModelList(requestId: string, baseline: string, value: unknown, force: boolean): void {
    void this.modelListWrites.enqueue(async () => {
      const source = this.settingsIO.resolve('vac.customModels', 'global');
      const currentValue = source.layers.find(entry => entry.layer === source.effective)?.value;
      const currentBaseline = modelListBaseline(source.effective, source.writeTarget, currentValue);
      if (!modelListBaselineMatches(baseline, source.effective, source.writeTarget, currentValue)) {
        this.modelListSync = {
          requestId,
          status: 'conflict',
          models: normalizeCustomModels(currentValue),
          baseline: currentBaseline,
          message: force
            ? 'Custom models changed again after your overwrite confirmation.'
            : 'Custom models changed elsewhere.',
        };
        this.postCustomModels();
        this.postSettings();
        return;
      }
      const next = normalizeCustomModels(value);
      const expectedSignature = customModelSignature(next);
      try {
        await this.settingsIO.write('vac.customModels', next, source.writeTarget);
      } catch (e) {
        // 包含 SettingScope 对"workspace 目标但没有打开文件夹"的拒绝：不假装保存成功。
        this.modelListSync = { requestId, status: 'error', message: errorDetail(e) };
        this.postSettings();
        return;
      }
      const savedSource = this.settingsIO.resolve('vac.customModels', 'global');
      const savedValue = savedSource.layers.find(entry => entry.layer === savedSource.effective)?.value;
      const writtenValue = savedSource.layers.find(entry => entry.layer === source.writeTarget)?.value;
      const saved = normalizeCustomModels(savedValue);
      // 写后核对：只有"写进的层"和"当前生效值"都等于本次期望，才算保存成功。
      // 不一致（被降级到别的层 / 被外部改回 / 写后又被覆盖）返回 conflict 并附最新值，
      // 客户端可以 Reload，而不是反复自动重试形成无限循环。
      if (customModelSignature(writtenValue) !== expectedSignature
        || customModelSignature(savedValue) !== expectedSignature) {
        this.modelListSync = {
          requestId,
          status: 'conflict',
          models: saved,
          baseline: modelListBaseline(savedSource.effective, savedSource.writeTarget, savedValue),
          message: 'Custom models were changed by another writer before the save could take effect.',
        };
        this.postCustomModels();
        this.postSettings();
        return;
      }
      this.modelListSync = {
        requestId,
        status: 'saved',
        models: saved,
        baseline: modelListBaseline(savedSource.effective, savedSource.writeTarget, savedValue),
      };
      // 先让输入卡选择器立刻换顺序/别名，再回设置面板（回执随 settings 下发）。
      this.postCustomModels();
      this.postSettings();
    }).catch(e => {
      // 队列本身不该把 error 吞掉：留日志，下一轮提交仍继续；同时必须回执，
      // 否则客户端会永远停在 in-flight（连关闭编辑器都会被拒绝）。
      this.modelListSync = { requestId, status: 'error', message: errorDetail(e) };
      log(`${LOG_PREFIX}: model list write failed: ${errorDetail(e)}`);
      this.postSettings();
    });
  }

  /**
   * [CUSTOM- 提供商分组列表（`vac.modelProviders`）的写入：与 `handleSetModelList` 同一套
   * compare-and-set 与串行队列。值只落跨 IDE 全局文件（可含明文 key，见 GlobalSettings）。
   */
  private handleSetProviderList(requestId: string, baseline: string, value: unknown, force: boolean): void {
    void this.modelListWrites.enqueue(async () => {
      const source = this.settingsIO.resolve('vac.modelProviders', 'global');
      const currentValue = source.layers.find(entry => entry.layer === source.effective)?.value;
      const conflict = (current: unknown, message: string): void => {
        this.providerSync = {
          requestId,
          status: 'conflict',
          providers: normalizeModelProviders(current),
          baseline: providerListBaseline(source.effective, source.writeTarget, current),
          message,
        };
        this.postSettings();
      };
      if (!providerListBaselineMatches(baseline, source.effective, source.writeTarget, currentValue)) {
        conflict(currentValue, force
          ? 'Model providers changed again after your overwrite confirmation.'
          : 'Model providers changed elsewhere.');
        return;
      }
      const next = normalizeModelProviders(value);
      const expected = JSON.stringify(next);
      try {
        await this.settingsIO.write('vac.modelProviders', next, source.writeTarget);
      } catch (e) {
        this.providerSync = { requestId, status: 'error', message: errorDetail(e) };
        this.postSettings();
        return;
      }
      const savedSource = this.settingsIO.resolve('vac.modelProviders', 'global');
      const savedValue = savedSource.layers.find(entry => entry.layer === savedSource.effective)?.value;
      const writtenValue = savedSource.layers.find(entry => entry.layer === source.writeTarget)?.value;
      if (JSON.stringify(normalizeModelProviders(writtenValue)) !== expected
        || JSON.stringify(normalizeModelProviders(savedValue)) !== expected) {
        conflict(savedValue, 'Model providers were changed by another writer before the save could take effect.');
        return;
      }
      this.providerSync = {
        requestId,
        status: 'saved',
        providers: normalizeModelProviders(savedValue),
        baseline: providerListBaseline(savedSource.effective, savedSource.writeTarget, savedValue),
      };
      // 输入卡的提供商分组与设置面板的 key 状态都跟着新值重算。
      this.postSettings();
      // 输入卡的提供商分组 / 别名都跟着新值重算；会话内只显示自己那个提供商的模型。
      for (const session of this.sessionManager.getLiveSessions()) { this.pushMeta(session.sessionId); }
      this.postCustomModels();
      // 已经打开的草稿页要重新问一次候选：否则刚配好的提供商要等重新进草稿页才出现。
      this.post({ type: 'draftOptionsChanged', agentName: '' });
    }).catch(e => {
      this.providerSync = { requestId, status: 'error', message: errorDetail(e) };
      log(`${LOG_PREFIX}: provider list write failed: ${errorDetail(e)}`);
      this.postSettings();
    });
  }

  /** [CUSTOM- 设置面板的快捷键写入：非法值/重复键不落盘，只挂一条 UI 可见的警告。 */
  private handleShortcutSetting(action: string, value: unknown): void {
    if (!isShortcutAction(action)) {
      log(`${LOG_PREFIX}: unknown shortcut action ${action}`);
      return;
    }
    const result = applyShortcutSetting(this.projectUiPrefs('main').shortcuts, action, value);
    this.shortcutWarnings.clear();
    if (!result.ok) {
      const usedLabel = result.reason === 'duplicate' ? SHORTCUT_ACTION_LABELS[result.conflictAction] : '';
      this.shortcutWarnings.set(action, result.reason === 'duplicate'
        ? this.uiText(
          `"${result.binding}" is already used by "${usedLabel}". Choose another shortcut.`,
          `“${result.binding}”已被“${usedLabel}”使用。请选择其他快捷键。`,
        )
        : this.uiText(
          'Use at least one modifier: Ctrl, Alt or Meta (Shift may be combined), plus a letter, digit, arrow, Home, End, PageUp or PageDown key.',
          '至少使用一个修饰键：Ctrl、Alt 或 Meta（可同时加 Shift），再加字母、数字、方向键、Home、End、PageUp 或 PageDown。',
        ));
      return;
    }
    this.patchUiPrefs({ shortcuts: result.shortcuts });
  }

  private async handleSetSetting(key: string, value: unknown): Promise<void> {
    switch (key) {
      case 'vac.autoConnectOnOpen':
        await this.writeConfigSetting('vac.autoConnectOnOpen', value === true, 'ide');
        this.postAutoConnectPref();
        break;
      case 'vac.defaultAgent': {
        const requested = String(value ?? '').trim();
        const next = getAgentNames().includes(requested) ? requested : '';
        await this.writeConfigSetting('vac.defaultAgent', next, 'ide');
        this.postAgentChoices();
        break;
      }
      case 'vac.restoreSessionsOnOpen':
        await this.writeConfigSetting('vac.restoreSessionsOnOpen', resolveRestoreChoice(value), 'ide');
        this.postRestorePref();
        break;
      case 'vac.defaultWorkingDirectory':
        await this.writeConfigSetting('vac.defaultWorkingDirectory', String(value ?? '').trim(), 'ide');
        break;
      case 'vac.autoAddWorkspaceFolders':
        await this.writeConfigSetting('vac.autoAddWorkspaceFolders', value === true, 'ide');
        break;
      case 'vac.autoApprovePermissions':
        await this.writeConfigSetting(
          'vac.autoApprovePermissions', value === 'allowAll' ? 'allowAll' : 'ask', 'ide',
        );
        break;
      case 'vac.logTraffic':
        await this.writeConfigSetting('vac.logTraffic', value === true, 'ide');
        break;
      case 'panel.autoExpandDefault':
        this.patchUiPrefs({ autoExpandDefault: value === true });
        break;
      case 'panel.autoExpandKinds.tool':
        this.patchUiPrefs({ autoExpandKinds: this.toggledKind('tool', value === true) });
        break;
      case 'panel.autoExpandKinds.thought':
        this.patchUiPrefs({ autoExpandKinds: this.toggledKind('thought', value === true) });
        break;
      case 'panel.autoExpandKinds.diff':
        this.patchUiPrefs({ autoExpandKinds: this.toggledKind('diff', value === true) });
        break;
      case 'panel.autoExpand.toolHeight':
        this.patchUiPrefs({ autoExpandToolHeight: clampExpandHeight(value, 360) });
        break;
      case 'panel.autoExpand.thoughtHeight':
        this.patchUiPrefs({ autoExpandThoughtHeight: clampExpandHeight(value, 240) });
        break;
      case 'panel.flatTools':
        // 复选框语义是"分组显示"；存储的是相反值（flatTools）。
        this.patchUiPrefs({ flatTools: value !== true });
        break;
      case 'panel.sendKey':
        this.patchUiPrefs({ sendKey: value === 'ctrlEnter' ? 'ctrlEnter' : 'enter' });
        break;
      case 'panel.composerMaxWidth':
        this.patchUiPrefs({ composerMaxWidth: clampNumber(value, 360, 1200, 720) });
        break;
      case 'panel.inputMaxHeight':
        this.patchUiPrefs({ inputMaxHeight: clampNumber(value, 80, 800, 320) });
        break;
      case 'panel.userMessageMaxHeight':
        this.patchUiPrefs({ userMessageMaxHeight: clampNumber(value, 0, 1200, 360) });
        break;
      case 'panel.recentDirectoryLimit':
        this.patchUiPrefs({
          recentDirectoryLimit: ChatPanelHost.clampRecentDirectories(value),
        });
        break;
      case 'panel.historyDisplayLimit':
        this.patchUiPrefs({
          historyDisplayLimit: ChatPanelHost.clampHistoryDisplayLimit(value),
        });
        break;
      case 'panel.historyWidth':
        this.patchUiPrefs({ historyWidth: ChatPanelHost.clampHistoryWidth(value) });
        break;
      case 'panel.markdownStyle':
        this.patchUiPrefs({ markdownStyle: resolveMarkdownStyle(value) });
        break;
      case 'panel.language':
        this.patchUiPrefs({ language: value === 'zh' ? 'zh' : 'en' });
        break;
      case 'vac.customModels': {
        // [CUSTOM- 旧调用口（测试 / 兼容）：同样进串行队列，避免与 setModelList 交错。
        const next = normalizeCustomModels(value);
        await this.modelListWrites.enqueue(async () => {
          await this.writeConfigSetting('vac.customModels', next, 'global');
          this.postCustomModels();
        });
        break;
      }
      case 'vac.modelProviders':
        await this.modelListWrites.enqueue(async () => {
          await this.writeConfigSetting('vac.modelProviders', normalizeModelProviders(value), 'global');
          this.postSettings();
        });
        break;
      case 'vac.agents':
        await this.writeConfigSetting('vac.agents', sanitizeAgentsConfig(value), 'ide');
        break;
      case 'panel.timesDefault':
        this.patchUiPrefs({ timesDefault: value === true });
        break;
      case 'panel.outlineMode':
        this.patchUiPrefs({ outlineMode: value === 'sidebar' ? 'sidebar' : 'popup' });
        break;
      case 'panel.outlineWidth': {
        const width = Math.max(160, Math.min(480, Number(value) || 240));
        this.patchUiPrefs({ outlineWidth: width });
        break;
      }
      default:
        // [CUSTOM- 快捷键：与模型默认值同属 `panel.*` 族，但动作是固定白名单。
        if (key.startsWith('panel.shortcut.')) {
          this.handleShortcutSetting(key.slice('panel.shortcut.'.length), value);
          break;
        }
        // [CUSTOM- 每个 agent 的默认模型/默认推理强度走同一族 key
        // （`panel.defaultModel.<agent>` / `panel.defaultEffort.<agent>`）。
        if (key.startsWith('panel.defaultModel.')) {
          const agent = key.slice('panel.defaultModel.'.length);
          const map = { ...(this.uiPrefs?.defaultModelByAgent ?? {}) };
          const modelId = typeof value === 'string' ? value.trim() : '';
          if (modelId) { map[agent] = modelId; } else { delete map[agent]; }
          this.patchUiPrefs({ defaultModelByAgent: sanitizeStringMap(map) });
          break;
        }
        if (key.startsWith('panel.defaultEffort.')) {
          const agent = key.slice('panel.defaultEffort.'.length);
          const map = { ...(this.uiPrefs?.defaultEffortByAgent ?? {}) };
          const effortId = typeof value === 'string' ? value.trim() : '';
          if (effortId) { map[agent] = effortId; } else { delete map[agent]; }
          this.patchUiPrefs({ defaultEffortByAgent: sanitizeStringMap(map) });
          break;
        }
        log(`${LOG_PREFIX}: unknown setting ${key}`);
        return;
    }
    // 值可能被夹紧/规整过（宽度、枚举），回发整张表让控件显示真实值。
    this.postSettings();
  }

  private projectUiPrefs(scope: UiPrefsScope): UiPrefs {
    if (scope === 'main') { return withNormalizedShortcuts({ ...(this.uiPrefs ?? DEFAULT_UI_PREFS) }); }
    const projected = scopedUiPrefsOf(this.sideUiPrefs ?? DEFAULT_UI_PREFS);
    copyDefinedUiPrefs(projected, this.uiPrefs, GLOBAL_UI_PREF_KEYS);
    return withNormalizedShortcuts(projected);
  }

  private commitUiPrefs(scope: UiPrefsScope, next: UiPrefs): void {
    const previous = this.projectUiPrefs(scope);
    const scopedKeys = scope === 'main' ? MAIN_SCOPED_UI_PREF_KEYS : SCOPED_UI_PREF_KEYS;
    const scopedChanged = uiPrefsChanged(previous, next, scopedKeys);
    const globalChanged = uiPrefsChanged(previous, next, GLOBAL_UI_PREF_KEYS);
    if (!scopedChanged && !globalChanged) { return; }

    let nextMain = this.uiPrefs ?? DEFAULT_UI_PREFS;
    if (scope === 'main') {
      nextMain = next;
    } else if (globalChanged) {
      nextMain = { ...nextMain };
      copyDefinedUiPrefs(nextMain, next, GLOBAL_UI_PREF_KEYS);
    }
    if ((scope === 'main' && scopedChanged) || globalChanged) {
      this.uiPrefs = nextMain;
      void this.globalState?.update(UI_PREFS_KEY, nextMain);
    }
    if (scope === 'side' && scopedChanged) {
      this.sideUiPrefs = scopedUiPrefsOf(next);
      void this.globalState?.update(SIDE_UI_PREFS_KEY, this.sideUiPrefs);
    }
    if (globalChanged) {
      this.postUiPrefs();
    } else if (scopedChanged) {
      this.postUiPrefs(scope);
    }
  }

  private postUiPrefs(scope?: UiPrefsScope): void {
    const targets: SurfaceKey[] = scope === 'main'
      ? ['view', 'editor']
      : scope === 'side' ? ['side'] : ['view', 'editor', 'side'];
    for (const target of targets) {
      const targetScope: UiPrefsScope = target === 'side' ? 'side' : 'main';
      this.post({ type: 'uiPrefs', ...this.projectUiPrefs(targetScope) }, target);
    }
  }

  /** [CUSTOM- 设置面板写入 main scope；共享字段由 commitUiPrefs 定向扇出。 */
  private patchUiPrefs(patch: Partial<UiPrefs>): void {
    const previous = this.projectUiPrefs('main');
    this.commitUiPrefs('main', { ...previous, ...patch });
  }

  private toggledKind(kind: string, on: boolean): string[] {
    const current = this.uiPrefs?.autoExpandKinds === undefined
      ? ['thought', 'tool']
      : sanitizeAutoExpandKinds(this.uiPrefs.autoExpandKinds);
    return on
      ? sanitizeAutoExpandKinds([...current, kind])
      : current.filter(entry => entry !== kind);
  }

  private async handleSettingAction(
    action: string,
    key?: string,
    layer?: 'workspace' | 'user' | 'global',
  ): Promise<void> {
    if (action === 'openSettingFile') {
      if (layer) { await this.settingsIO.open(layer); }
      return;
    }
    if (action === 'removeSettingLayer' || action === 'makeSettingGlobal') {
      const allowed = !!key && (GLOBAL_SETTING_KEYS.has(key) || CONFIG_SETTING_KEYS.has(key));
      if (!key || !allowed) { return; }
      if (action === 'removeSettingLayer' && !layer) { return; }
      if (action === 'makeSettingGlobal' && !GLOBAL_SETTING_KEYS.has(key)) { return; }
      const apply = async (): Promise<void> => {
        if (action === 'removeSettingLayer') {
          await this.settingsIO.clear(key, layer!);
        } else {
          const source = this.settingsIO.resolve(key, 'global');
          const value = source.layers.find(entry => entry.layer === source.effective)?.value;
          await this.settingsIO.write(key, value, 'global');
          if (source.effective === 'workspace') { await this.settingsIO.clear(key, 'workspace'); }
          if (source.effective === 'user') { await this.settingsIO.clear(key, 'user'); }
        }
        if (key === 'vac.customModels') { this.postCustomModels(); }
        this.postSettings();
      };
      // [CUSTOM- vac.customModels 的层操作与 CAS 写入共用一条队列：否则 Inspect 的
      // Remove / Make global 可能插到保存中间，把刚写好的层又改掉。队列任务不回调
      // handleSettingAction，因此不会死锁。
      if (key === 'vac.customModels') {
        await this.modelListWrites.enqueue(apply);
      } else {
        await apply();
      }
      return;
    }
    if (action === 'openAgentCache') {
      const dir = this.agentCacheDir();
      if (!dir || !existsSync(dir)) {
        void vscode.window.showInformationMessage('No cached agent runtime yet.');
        return;
      }
      mkdirSync(dir, { recursive: true });
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(dir));
      return;
    }
    if (action === 'clearAgentCache') {
      const dir = this.agentCacheDir();
      if (!dir || !existsSync(dir)) {
        void vscode.window.showInformationMessage('No cached agent runtime to clear.');
        return;
      }
      try {
        rmSync(dir, { recursive: true, force: true });
        log(`${LOG_PREFIX}: cleared the agent runtime cache at ${dir}`);
        void vscode.window.showInformationMessage('Agent runtime cache cleared. It will be re-created on the next start.');
      } catch (e) {
        // Windows 上正在运行的 node 可能锁住已加载的模块文件。
        void vscode.window.showWarningMessage(
          `Could not clear the agent runtime cache: ${(e as Error)?.message ?? String(e)}`,
        );
      }
      this.postSettings();
      return;
    }
    if (action === 'resetPanelPrefs') {
      // [CUSTOM- 一键恢复 Main、Side 与共享 UI 默认值；客户端需要显式字段覆盖旧状态。
      this.shortcutWarnings.clear();
      const defaults = defaultPanelUiPrefs();
      this.uiPrefs = defaults;
      this.sideUiPrefs = scopedUiPrefsOf(defaults);
      void this.globalState?.update(UI_PREFS_KEY, defaults);
      void this.globalState?.update(SIDE_UI_PREFS_KEY, this.sideUiPrefs);
      this.postUiPrefs();
      this.postSettings();
      void vscode.window.showInformationMessage('Panel preferences reset.');
      return;
    }
    if (action === 'pickDefaultWorkingDirectory') {
      // [CUSTOM- 系统目录选择器（2026-10-21）：与输入框并排的 Browse… 按钮。
      const config = vscode.workspace.getConfiguration('vac');
      const current = (config.get<string>('defaultWorkingDirectory') ?? '').trim();
      const picked = await vscode.window.showOpenDialog({
        canSelectFiles: false,
        canSelectFolders: true,
        canSelectMany: false,
        openLabel: 'Use this folder',
        ...(current ? { defaultUri: vscode.Uri.file(current) } : {}),
      });
      if (picked && picked[0]) {
        await config.update('defaultWorkingDirectory', picked[0].fsPath, vscode.ConfigurationTarget.Global);
        this.postSettings();
      }
      return;
    }
    if (action === 'openLog') {
      const path = logFilePath();
      if (!path) {
        void vscode.window.showInformationMessage('The VAC log file is not available yet.');
        return;
      }
      await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path));
      return;
    }
    if (action === 'copyBuildInfo') {
      await vscode.env.clipboard.writeText(buildStamp());
      void vscode.window.showInformationMessage('VAC build info copied.');
      return;
    }
    log(`${LOG_PREFIX}: unknown settings action ${action}`);
  }

  private postRestorePref(): void {
    this.post({ type: 'restorePref', value: this.prefs.getRestore() });
  }

  private pushBoot(to: SurfaceKey): void {
    if (this.attachedCount === 0) { return; }
    // INV-E: the snapshot must not overtake anything still sitting in the queue.
    this.outbox.flush();
    this.refreshLiveSessionIds();
    const side = to === 'side';
    const focusedId = side ? this.surfaceFocused.get('side') : this.focused.sessionId;
    const focused = focusedId ? this.buildSummary(focusedId) : null;
    const recoverable = side ? [] : this.recoverableSessions();
    const sessions = side ? this.buildSideSummaries() : this.buildSummaries();
    // Restore preferences before boot because scroll restoration can cancel Tail and persist immediately.
    // [CUSTOM- 快捷键是全局字段：即使没有旧记录也先下发一份完整、规范化后的映射。
    this.post({ type: 'uiPrefs', ...this.projectUiPrefs(side ? 'side' : 'main') }, to);
    this.post({
      type: 'boot',
      focused,
      sessions,
      snapshot: focused ? this.snapshotOf(focused.sessionId) : null,
      meta: focused ? this.metaOf(focused.sessionId) : null,
      agentConnected: side && focused
        ? this.sessionManager.isAgentConnected(focused.agentName)
        : this.panelAgentConnected(),
      agentLabel: this.agentLabelOf(this.panelAgent()),
      agents: this.agentChoices(),
      defaultAgent: primaryAgentName() ?? null,
      autoConnect: side ? false : this.prefs.getAutoConnect(),
      ...(!side ? { defaultCwd: this.sessionManager.resolveDefaultCwd() } : {}),
      ...(recoverable.length > 0 ? { recoverable } : {}),
      restorePref: this.prefs.getRestore(),
    }, to);
  }

  private pushFocus(to?: SurfaceKey): void {
    if (this.attachedCount === 0) { return; }
    this.outbox.flush();
    const side = to === 'side';
    const sessionId = (side ? this.surfaceFocused.get('side') : this.focused.sessionId) ?? null;
    // The focus message is broadcast to both main surfaces, so both now show
    // this session (the client applies `focus` unconditionally). Recording it
    // for every main surface (not just `lastActive`) is what keeps
    // pushMeta / openSide / isSessionOnScreen / requestStop honest.
    if (!side) {
      for (const surface of this.surfaces.values()) {
        if (surface.key !== 'side') { this.surfaceFocused.set(surface.key, sessionId); }
      }
    }
    const summary = sessionId ? this.buildSummary(sessionId) : null;
    this.post({
      type: 'focus',
      summary,
      snapshot: summary ? this.snapshotOf(sessionId!) : null,
      meta: summary ? this.metaOf(sessionId!) : null,
      agentConnected: side && summary
        ? this.sessionManager.isAgentConnected(summary.agentName)
        : this.panelAgentConnected(),
    }, to);
  }

  private pushMeta(sessionId: string): void {
    if (this.attachedCount === 0) { return; }
    for (const surface of this.surfaces.values()) {
      if (this.surfaceFocused.get(surface.key) === sessionId) {
        this.post({ type: 'meta', sessionId, meta: this.metaOf(sessionId) }, surface.key);
      }
    }
  }

  private pushTurnState(sessionId: string): void {
    this.refreshSessions();
    this.pushMeta(sessionId);
  }

  private refreshSessions(): void {
    if (this.attachedCount === 0) { return; }
    this.refreshLiveSessionIds();
    const sessions = this.buildSummaries();
    // [CUSTOM- This runs on EVERY agent message chunk, so without
    // the signature check each streamed token rebuilt the whole tab strip and
    // agent dropdown on the client. Skipping the no-op case is also what keeps
    // `flushThenPost` from flushing the coalescing queue on every chunk.
    // [CUSTOM- The connection flag is part of the signature: an agent
    // connecting or disconnecting changes what the empty state must say, and a signature
    // that missed it would never refresh the strip — the same trap 022 documented for
    // `unread`.
    const agentConnected = this.panelAgentConnected();
    const agentLabel = this.agentLabelOf(this.panelAgent());
    const signature = `conn:${agentConnected ? 1 : 0}\nlabel:${agentLabel ?? ''}\n` + sessions
      .map(s => `${s.sessionId}|${s.agentName}|${s.agentKind ?? ''}|${s.title ?? ''}|${s.loading ? 1 : 0}|${s.running ? 1 : 0}|${s.subagentsRunning ?? 0}|${s.unread ? 1 : 0}|${s.waiting ? 1 : 0}`)
      .join('\n');
    if (signature !== this.lastSessionsSignature) {
      this.lastSessionsSignature = signature;
      this.outbox.flushThenPost({ type: 'sessionsChanged', sessions, agentConnected, agentLabel });
    }
    const sideId = this.surfaceFocused.get('side');
    const sideSessions = this.buildSideSummaries();
    const sideFocused = sideSessions.find(session => session.sessionId === sideId);
    const sideAgentConnected = sideFocused
      ? this.sessionManager.isAgentConnected(sideFocused.agentName)
      : false;
    const sideSignature = JSON.stringify({
      focused: sideId ?? null,
      agentConnected: sideAgentConnected,
      sessions: sideSessions,
    });
    if (!this.surfaces.has('side')) {
      this.lastSideSessionsSignature = null;
    } else if (sideSignature !== this.lastSideSessionsSignature) {
      this.lastSideSessionsSignature = sideSignature;
      this.outbox.flush();
      this.post({ type: 'sessionsChanged', sessions: sideSessions, agentConnected: sideAgentConnected }, 'side');
    }
  }

  // --- State assembly ------------------------------------------------------

  private refreshLiveSessionIds(): void {
    this.transcripts.setLiveSessionIds(this.sessionManager.getLiveSessions().map(s => s.sessionId));
  }

  private buildSummaries(): SessionSummary[] {
    return this.sessionManager.getMainLiveSessions().map(s => this.toSummary(s));
  }

  private buildSideSummaries(): SessionSummary[] {
    const ids = this.sideChatOpener?.sessionIds() ?? [];
    return ids.flatMap(sessionId => {
      const session = sessionOf(this.sessionManager, sessionId);
      return session?.sideChat ? [this.toSummary(session)] : [];
    });
  }

  private buildSummary(sessionId: string): SessionSummary | null {
    const session = sessionOf(this.sessionManager, sessionId);
    return session ? this.toSummary(session) : null;
  }

  private toSummary(session: SessionInfo): SessionSummary {
    const stored = this.sessionManager.getHistoryStore()?.get(session.agentName, session.sessionId);
    const parent = session.sideChat
      ? sessionOf(this.sessionManager, session.sideChat.parentSessionId)
      : undefined;
    const parentStored = parent
      ? this.sessionManager.getHistoryStore()?.get(parent.agentName, parent.sessionId)
      : undefined;
    return {
      sessionId: session.sessionId,
      agentName: session.agentName,
      // [CUSTOM- Title first, then the cached title, then the first
      // prompt — matching the history picker's fallback chain (078), not just
      // firstPrompt (which left a reopened session showing its id prefix).
      // [CUSTOM- 本地改名排在最前：覆盖就是覆盖（tab / 树跟着换名字靠这条）。
      title: this.sessionLabelTitle(session.sessionId)
        ?? session.title ?? stored?.title ?? stored?.firstPrompt ?? null,
      cwd: session.cwd,
      createdAt: session.createdAt,
      loading: this.sessionManager.isLoading(session.sessionId),
      // [CUSTOM- A turn in flight OR background work still reporting (see
      // noteBackgroundTask) — the composer's Send/Stop follows this.
      running: this.isSessionRunning(session.sessionId),
      subagentsRunning: this.agentMaps.runningCount(session.sessionId),
      // [CUSTOM- Drives the tab-strip "attention" dot. NOTE:
      // refreshSessions()'s signature string must include it too, or the strip
      // would never be told this changed (022's signature de-dup trap).
      unread: this.unread.has(session.sessionId),
      // [CUSTOM- A prompt or a form is parked on this session. Read from the
      // bridges — they own the pending lists, so there is exactly one copy of "who is
      // waiting" (pitfalls #19).
      waiting: (this.permissionBridge?.hasPendingFor(session.sessionId) ?? false)
        || (this.elicitationBridge?.hasPendingFor(session.sessionId) ?? false),
      // [CUSTOM- agent 选择器的第二行说明用它（2026-10-27）。
      agentKind: this.agentKindOf(session.agentName),
      ...(session.sideChat ? {
        sideChat: {
          parentSessionId: session.sideChat.parentSessionId,
          parentTitle: parent
            ? this.sessionLabelTitle(parent.sessionId) ?? parent.title ?? parentStored?.title ?? parentStored?.firstPrompt ?? null
            : null,
          forkedAt: session.sideChat.forkedAt,
        },
      } : {}),
    };
  }

  /** [CUSTOM- summary 会在每条流式 chunk 上重建，所以 agent kind 按名字缓存。 */
  private readonly agentKindCache = new Map<string, string>();

  private agentKindOf(agentName: string): string {
    const cached = this.agentKindCache.get(agentName);
    if (cached) { return cached; }
    const kind = getAgentKind(agentName);
    this.agentKindCache.set(agentName, kind);
    return kind;
  }

  /**
   * Snapshot for the webview. Tool entries are hydrated with their view model
   * here — the raw entry only knows a `toolCallId`, so without this step a
   * session switch (or a panel re-attach) renders an empty tool card that a
   * later `tool_call_update` cannot repair.
   */
  private snapshotOf(sessionId: string): TranscriptSnapshotWire | null {
    // [CUSTOM- 快照自带 html：客户端 hydrate 之后不必再为"缺 html"跑一轮往返，
    // 那条往返正是会静默断掉的地方（见 prefillReplayMarkdown）。
    this.prefillSnapshotMarkdown(sessionId);
    const snapshot = this.transcripts.snapshot(sessionId);
    if (!snapshot) { return null; }
    return {
      sessionId: snapshot.sessionId,
      agentName: snapshot.agentName,
      entries: snapshot.entries.map(entry => {
        if (entry.kind !== 'tool') { return entry; }
        const inv = this.tools.get(sessionId, entry.toolCallId);
        if (!inv) {
          // NOT temporary (the earlier label said otherwise): a tool entry whose
          // invocation cannot be found is sent WITHOUT a view model, so the client
          // renders it as an empty shell — and this log line is the only place
          // that says WHY. 027's lesson was that the reason must be visible in the
          // output channel rather than in a webview console nobody opens, and it
          // costs one line only when the invocation is genuinely gone.
          log(`${LOG_PREFIX}: snapshot missing invocation ${entry.toolCallId} in ${sessionId}`);
          return entry;
        }
        return { ...entry, toolView: toToolCallView(inv) };
      }),
    };
  }

  /**
   * [CUSTOM- 用户自定义模型别名（`vac.customModels`），随 meta / 草稿选项下发。
   * 全局共享，读自 config 层（`readCustomModels`）。
   */
  private customModels(): CustomModel[] {
    const source = this.settingsIO.resolve('vac.customModels', 'global');
    const value = source.layers.find(entry => entry.layer === source.effective)?.value;
    return normalizeCustomModels(value);
  }

  /** The provider groups (`vac.modelProviders`), read from the cross-IDE global config. */
  private modelProviders(): ModelProvider[] {
    const source = this.settingsIO.resolve('vac.modelProviders', 'global');
    return normalizeModelProviders(source.layers.find(entry => entry.layer === source.effective)?.value);
  }

  /**
   * The providers a draft page may route a new session of `agent` through. Providers whose
   * protocol does not fit the agent are included with `compatible: false` so the draft menu can
   * say why they are not selectable, instead of making them look missing.
   */
  private providerChoicesFor(agent: string | null): ModelProviderChoice[] {
    const kind = agent ? getAgentKind(agent) : 'generic';
    if (!providerApiFor(kind)) { return []; }
    return this.modelProviders().map(provider => ({
      id: provider.id,
      name: provider.name,
      apiType: provider.apiType,
      protocols: (['anthropic', 'openai'] as const).filter(api => !!providerEndpointFor(provider, api)),
      models: provider.models,
      compatible: providerApplies(provider, kind),
    }));
  }

  private metaOf(sessionId: string): SessionMeta {
    const session = sessionOf(this.sessionManager, sessionId);
    const profile = profileFor(session ? getAgentKind(session.agentName) : 'generic');
    const usage = this.contextStats.snapshot(sessionId);
    if (usage) {
      // Codex 不上报 `_claude/model`；用本次会话的模型配置补上，Tip 才能显示模型名。
      if (!usage.model) {
        const option = (session?.configOptions ?? []).find(
          o => (o as { category?: string }).category === 'model',
        ) as { currentValue?: unknown } | undefined;
        const modelId = session?.models?.currentModelId
          ?? (typeof option?.currentValue === 'string' ? option.currentValue : undefined);
        if (modelId) { usage.model = modelId; }
      }
      const subagentCostUsd = this.agentMaps.totalCostUsd(sessionId);
      if (subagentCostUsd !== undefined) { usage.subagentCostUsd = subagentCostUsd; }
    }
    return {
      sessionId,
      modes: session?.modes ?? null,
      models: session?.models ?? null,
      configOptions: session?.configOptions ?? null,
      availableCommands: wireCommands(session),
      usage,
      // [CUSTOM- Whether Enter may send while a turn is running.
      steering: this.sessionManager.supportsSteering(sessionId),
      // Attachments live here so they survive a focus/boot round-trip; the
      // standalone `attachments` message is only for immediate feedback.
      attachments: this.attachments.get(sessionId) ?? [],
      // [CUSTOM- 额外根目录（多根工作区）——只读展示，随 focus/boot 下发。
      additionalDirectories: session?.additionalDirectories ?? [],
      // [CUSTOM- 自定义模型别名——只对接受 `_meta.extraModels` 的 agent 下发。
      // 派生连接上就是它那个提供商的模型列表。
      customModels: profile.customModels ? agentCustomModels(session?.agentName ?? '') : [],
      customModelsSupported: profile.customModels,
      // [CUSTOM- 2026-12-08 「Agent default」这一组用**全局**自定义模型（与当前连接无关）。
      defaultCustomModels: profile.customModels ? this.customModels() : [],
      // [CUSTOM- 2026-12-08 当前在提供商连接上时，模型菜单的「Agent default」分组要显示
      // 基础 agent 的模型候选（来自它上一次会话的快照），否则会退化成只有一条 Continue。
      ...(session && providerOfAgent(session.agentName)
        ? {
          agentDefaultModels: (() => {
            // 只读内存快照：metaOf 在流式输出时每片都会调用，不能在这里做同步文件读。
            const snapshot = this.draftOptions.get(baseAgentName(session.agentName));
            const modelOption = (snapshot?.configOptions ?? []).find(
              o => (o as { category?: string }).category === 'model',
            ) as { options?: SessionConfigSelectOptions } | undefined;
            return modelOption?.options ?? [];
          })(),
        }
        : {}),
      messageFork: profile.messageFork,
      // [CUSTOM- 会话所属提供商；缺省 = Agent 默认路由。名字也带上：模型按钮要显示
      // "(Provider) 模型名"。
      ...(providerOfAgent(session?.agentName ?? '')
        ? { providerId: providerOfAgent(session?.agentName ?? '')!.id, providerName: providerOfAgent(session?.agentName ?? '')!.name }
        : {}),
      // [CUSTOM- 已开始的会话也可换提供商（2026-12-07）：与草稿页同一份候选，
      // 选中其它提供商的模型 → 客户端弹二次确认后新开会话。
      modelProviders: this.providerChoicesFor(session?.agentName ?? null),
      // [CUSTOM- 子代理模型选择器：Claude 支持独立环境变量，其它 agent 不显示。
      subagentModelsSupported: profile.subagentModel,
      subagentModel: this.sessionManager.getSubagentModel(sessionId),
    };
  }

  /**
   * Record a failure.
   *
   * For a known session the notice goes into the transcript store and is
   * delivered as a normal `append` — the same path as every other entry, so it
   * survives a session switch and is not duplicated on the client. The
   * standalone `error` message is reserved for failures with no session to
   * attach to.
   */
  private reportError(sessionId: string | null, e: unknown): void {
    const message = errorDetail(e);
    log(`${LOG_PREFIX}: error ${message}`);
    if (!sessionId) {
      this.post({ type: 'error', message });
      return;
    }
    const entry = this.transcripts.appendNotice(sessionId, 'error', message);
    if (entry) { this.post({ type: 'append', sessionId, entries: [entry] }); }
  }
}

// --- helpers ---------------------------------------------------------------

/**
 * [CUSTOM- globalState 里的「上次打开过的会话」：条目的顺序就是 tab 的顺序。
 */
interface OpenSessionsSnapshot {
  sessions: RecoverableSession[];
  focused: string | null;
}

/**
 * [CUSTOM- 设置值的消毒：手改过的 settings.json 不该把客户端的相位机带进未知状态
 * （同 `resolveAutoConnect` 的理由）。抽成**导出的纯函数**是为了可测。
 */
export function resolveRestoreChoice(value: unknown): RestoreChoice {
  return value === 'always' || value === 'never' ? value : 'ask';
}

/**
 * [CUSTOM- The one settings interaction this host has, behind an interface
 * so tests can hand it a stub instead of writing the developer's settings.json.
 */
export interface PanelPrefsIO {
  getAutoConnect(): boolean;
  setAutoConnect(value: boolean): Promise<void>;
  // [CUSTOM- 「重开面板要不要恢复上次的会话」：ask / always / never。
  getRestore(): RestoreChoice;
  setRestore(value: RestoreChoice): Promise<void>;
}

/** [CUSTOM- Default implementation: the real VS Code configuration. */
export function vscodePanelPrefs(): PanelPrefsIO {
  const config = () => vscode.workspace.getConfiguration('vac');
  return {
    // Through the resolver: `get<boolean>` is a cast, not a runtime check, and a
    // hand-edited settings.json must not be able to feed a non-boolean to a checkbox.
    getAutoConnect: () => resolveAutoConnect(config().get<unknown>('autoConnectOnOpen')),
    setAutoConnect: async value => {
      await config().update('autoConnectOnOpen', value, vscode.ConfigurationTarget.Global);
    },
    getRestore: () => resolveRestoreChoice(config().get<unknown>('restoreSessionsOnOpen')),
    setRestore: async value => {
      await config().update('restoreSessionsOnOpen', value, vscode.ConfigurationTarget.Global);
    },
  };
}

/**
 * [CUSTOM- Default implementation: a real VS Code notification.
 *
 * Lives here rather than in SessionNotifier for the same reason `vscodePanelPrefs`
 * lives here: that module must not import vscode, or its unit test could not run
 * outside the Extension Host. `Promise.resolve` adopts the extension API's own
 * thenable, so the seam stays a plain Promise.
 */
export function vscodeNoticeChannel(): NoticeChannel {
  return {
    show: (level, message, action) => Promise.resolve(
      level === 'warning'
        ? vscode.window.showWarningMessage(message, action)
        : vscode.window.showInformationMessage(message, action),
    ),
  };
}

/** [CUSTOM- Exported for its table test: only the boolean true is true. */
export function resolveAutoConnect(raw: unknown): boolean {
  return raw === true;
}

/**
 * [CUSTOM- Which presenter interface this state belongs to. The two
 * states share `promptId` / `sessionId` / `status` but nothing else: a permission
 * prompt carries `options`, a form carries `fields`.
 */
function isElicitationState(state: PermissionState | ElicitationState): state is ElicitationState {
  return Array.isArray((state as ElicitationState).fields);
}

/**
 * [CUSTOM- How a turn ended, for the turn-done notification.
 * `silent` is the third state on purpose: a turn the USER cancelled needs no toast
 * ("你可真行，你按的 Stop 你自己知道") — but it also must not read as "已完成".
 */
interface TurnOutcome {
  silent?: boolean;
  failed?: boolean;
  detail?: string;
}

/**
 * The agent's own transcript directory for `cwd`, or null when its profile does not
 * opt into reading one. The agent's configured env wins (e.g. its `CLAUDE_CONFIG_DIR`).
 */
function transcriptDirFor(agent: string, cwd: string): string | null {
  if (profileFor(getAgentKind(agent)).transcriptStore !== 'claude') { return null; }
  return claudeTranscriptDir(cwd, { ...process.env, ...(getAgentConfig(agent)?.env ?? {}) });
}

/**
 * [CUSTOM- The one wording for a non-normal stop reason, or null when
 * there is nothing to say (`end_turn` = normal, `cancelled` = the user did it).
 *
 * Two consumers render it — the transcript notice (`applyStopReason`) and the
 * turn-done notification — so it lives in exactly one place; two hand-written
 * copies is precisely how the record and the toast end up disagreeing (#19).
 */
export function stopReasonText(stopReason: string | undefined): string | null {
  if (!stopReason || stopReason === 'end_turn' || stopReason === 'cancelled') { return null; }
  return stopReason === 'refusal'
    ? 'The agent refused to continue. This turn will not be included in the next prompt.'
    : stopReason === 'max_tokens'
      ? 'The turn was cut short by the token limit.'
      : stopReason === 'max_turn_requests'
        ? 'The turn was cut short by the agent-request limit.'
        : `Turn ended with reason: ${stopReason}`;
}

/** [CUSTOM- A finished turn → what (if anything) the notification says. */
export function turnOutcome(stopReason: string | undefined): TurnOutcome {
  if (stopReason === 'cancelled') { return { silent: true }; }
  const detail = stopReasonText(stopReason);
  return detail ? { failed: true, detail } : {};
}

/**
 * [CUSTOM- 把 agent 报的错翻译成人话：ACP 的 `RequestError` 常把真实原因藏在
 * `data.details`（`message` 只是个笼统的 "Internal error"，见 2026-10-10 用户报「切自定义模型
 * 报 Internal error」，agent 实际说的是 `Invalid value for config option model: grok-4.6`）。
 * 优先取 details，否则回落 message，再否则 String(e)。
 */
export function errorDetail(e: unknown): string {
  const err = e as { message?: unknown; data?: unknown } | null | undefined;
  const data = err?.data;
  if (data && typeof data === 'object') {
    const details = (data as { details?: unknown }).details;
    if (typeof details === 'string' && details.trim()) { return details; }
  }
  return typeof err?.message === 'string' && err.message ? err.message : String(e);
}

/**
 * [CUSTOM- The session's mode, as the config option list spells it
 * (`category === 'mode'`), or undefined when this agent does not offer one.
 *
 * One place answers "which option is the mode": the picker, the remember step and
 * the apply step all ask this, and three copies of the predicate is how they drift
 * (pitfall #19). Note it is the OPTION's own id that is returned — never the literal
 * string 'mode' — because that id is what `setConfigOption` needs.
 */
export function modeOptionOf(
  options: readonly SessionConfigOption[] | null | undefined,
): SessionConfigOption | undefined {
  return (options ?? []).find(o => (o as { category?: string }).category === 'mode');
}

/**
 * [CUSTOM- The draft page's option list, with the remembered mode shown
 * as the current value (see handleListDraftOptions).
 *
 * A pure copy: the snapshot in `draftOptions` is the agent's own last-seen state and
 * must not be rewritten with a preference — the next session's real configOptions
 * (not this display copy) is what `applyRememberedMode` validates against.
 */
export function withRememberedMode(
  options: readonly SessionConfigOption[],
  remembered: RememberedMode | undefined,
): SessionConfigOption[] {
  if (!remembered) { return options as SessionConfigOption[]; }
  return options.map(option => (option.id === remembered.configId
    // The union (select | boolean) does not survive a spread — the cast is the shape
    // the spread cannot express, not a lie about the value.
    ? { ...option, currentValue: remembered.value } as SessionConfigOption
    : option));
}

function sessionOf(manager: SessionManager, sessionId: string): SessionInfo | undefined {
  return manager.getSession(sessionId);
}

/**
 * [CUSTOM- ACP 的 `AvailableCommand` → 协议里的命令视图。
 *
 * 宿主里只有这一份映射：`metaOf`（会话）与草稿页快照（还没有会话）必须给出同一个形状，
 * 否则客户端要按来源分两套读法——那正是 pitfalls #19 说的"跨边界的重复知识"。
 */
function wireCommands(session: SessionInfo | undefined): SessionMeta['availableCommands'] {
  return wireCommandsOf(session?.availableCommands ?? []);
}

function wireCommandsOf(commands: SessionInfo['availableCommands']): SessionMeta['availableCommands'] {
  return commands.map(c => {
    const meta = c._meta as { kind?: unknown; jetbrains?: { air?: { kind?: unknown } } } | null | undefined;
    const airKind = meta?.jetbrains?.air?.kind;
    const kind = typeof airKind === 'string' ? airKind
      : (typeof meta?.kind === 'string' ? meta.kind : null);
    return {
      name: c.name,
      description: c.description,
      inputHint: (c.input as any)?.hint ?? null,
      // [CUSTOM- 2026-12-03] AIR-aware adapters mark skill commands here; the slash list
      // groups them under "Skills". Absent → everything is a plain command.
      ...(kind ? { kind } : {}),
    };
  });
}

/**
 * [CUSTOM- Tab 顺序来自 webview，只信它是个字符串数组，并且有上限：
 * 一个坏掉的客户端（或手改过的 state）不该让这条偏好无限长，也不该把非字符串写进 globalState。
 */
function sanitizeTabOrder(value: unknown): string[] {
  if (!Array.isArray(value)) { return []; }
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.length === 0 || out.includes(entry)) { continue; }
    out.push(entry);
    if (out.length >= 200) { break; }
  }
  return out;
}

/** [CUSTOM- 2026-12-03] Grouped tab strip state is client-owned; the host only keeps it
 * bounded and internally consistent (unique group ids, assignments only to live groups,
 * collapsed only live groups). Invalid parts are dropped, never guessed. */
export function sanitizeTabGroups(value: unknown): TabGroupsPref {
  const raw = (value && typeof value === 'object') ? value as Record<string, unknown> : {};
  const groups: TabGroupsPref['groups'] = [];
  const ids = new Set<string>();
  const rawGroups = Array.isArray(raw.groups) ? raw.groups : [];
  for (const entry of rawGroups) {
    if (!entry || typeof entry !== 'object') { continue; }
    const group = entry as Record<string, unknown>;
    const id = typeof group.id === 'string' ? group.id.slice(0, 64) : '';
    if (!id || ids.has(id)) { continue; }
    const name = typeof group.name === 'string' ? group.name.trim().slice(0, 80) : '';
    const color = typeof group.color === 'string' ? group.color.slice(0, 24) : 'blue';
    ids.add(id);
    groups.push({ id, name: name || 'Group', color });
    if (groups.length >= 100) { break; }
  }
  const assignments: Record<string, string> = {};
  const rawAssignments = (raw.assignments && typeof raw.assignments === 'object')
    ? raw.assignments as Record<string, unknown> : {};
  for (const [sessionId, groupId] of Object.entries(rawAssignments)) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 256) { continue; }
    if (typeof groupId !== 'string' || !ids.has(groupId)) { continue; }
    assignments[sessionId] = groupId;
  }
  const collapsed: string[] = [];
  const rawCollapsed = Array.isArray(raw.collapsed) ? raw.collapsed : [];
  for (const entry of rawCollapsed) {
    if (typeof entry !== 'string' || !ids.has(entry) || collapsed.includes(entry)) { continue; }
    collapsed.push(entry);
    if (collapsed.length >= 100) { break; }
  }
  // [CUSTOM- 2026-12-03] Mixed visual order: `tab:<sessionId>` / `group:<groupId>`.
  // Unknown prefixes and dangling groups are dropped; duplicates are not meaningful.
  const layout: string[] = [];
  const rawLayout = Array.isArray(raw.layout) ? raw.layout : [];
  for (const entry of rawLayout) {
    if (typeof entry !== 'string' || entry.length > 300) { continue; }
    if (entry.startsWith('group:')) {
      if (!ids.has(entry.slice('group:'.length))) { continue; }
    } else if (!entry.startsWith('tab:')) {
      continue;
    }
    if (layout.includes(entry)) { continue; }
    layout.push(entry);
    if (layout.length >= 500) { break; }
  }
  return { groups, assignments, collapsed, layout };
}

/**
 * [CUSTOM- 把新会话插到源会话右边。`tabOrder` 里可能留着已关闭 / 待恢复的 id
 * （客户端会忽略不存在的），所以先原样保留，再把不在表里的 live 会话按宿主顺序补齐 ——
 * 这正是客户端 `tabModels()` 的排序规则；只 push 新 id 会让源会话不在表里时新 tab 排到末尾。
 */
export function insertSessionAfter(
  tabOrder: readonly string[],
  liveIds: readonly string[],
  sourceId: string,
  newSessionId: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of tabOrder) {
    if (typeof id !== 'string' || id.length === 0 || seen.has(id)) { continue; }
    seen.add(id);
    out.push(id);
  }
  for (const id of liveIds) {
    if (typeof id !== 'string' || id.length === 0 || id === newSessionId || seen.has(id)) { continue; }
    seen.add(id);
    out.push(id);
  }
  const existing = out.indexOf(newSessionId);
  if (existing >= 0) { out.splice(existing, 1); }
  const source = out.indexOf(sourceId);
  if (source >= 0) { out.splice(source + 1, 0, newSessionId); }
  else { out.push(newSessionId); }
  return out;
}

/**
 * [CUSTOM- 「会话 id → 开/关」这张表的消毒器（Times 与大纲侧栏的开/关共用）。
 *
 * 来源是 webview，所以只信它的**形状**：键必须是非空短字符串（会话 id 的实际字符集，防手改过的
 * state 塞进来一整篇文本）、值只收布尔、条数有上限（同 `sanitizeTabOrder`：这两张表都随用户动作
 * 增长，客户端已经在写之前裁过，上限是第二道闸）。非对象 = 什么都没留下 ⇒ 空表 —— 与
 * `sanitizeTabOrder` 对"不是数组"的处理**同形**。"这一轮没改它"是另一件事，由调用方按
 * "字段缺不缺"判断，不靠这里的返回值。
 *
 * [CUSTOM- 从 `sanitizeTimesMap` 改名而来：大纲侧栏的按会话开关与它**同一形状**，
 * 共用一份比抄第二份强（两份迟早漂移 —— pitfalls #19）。
 */
function sanitizeSessionFlags(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) { return {}; }
  const out: Record<string, boolean> = {};
  let count = 0;
  for (const [key, on] of Object.entries(value as Record<string, unknown>)) {
    if (typeof on !== 'boolean' || !/^[A-Za-z0-9._-]{1,80}$/.test(key)) { continue; }
    out[key] = on;
    count += 1;
    if (count >= 200) { break; }
  }
  return out;
}

/** Validate that a message's sessionId names a live session; else return null. */
function verifySession(manager: SessionManager, msg: { sessionId?: string }): string | null {
  const sessionId = msg?.sessionId;
  if (typeof sessionId !== 'string' || sessionId.length === 0) { return null; }
  return manager.getSession(sessionId) ? sessionId : null;
}

/** 自动展开的类型白名单：只有这三种卡片有可展开的折叠面。 */
const AUTO_EXPAND_KINDS = ['tool', 'thought', 'diff'] as const;

function sanitizeAutoExpandKinds(value: unknown): string[] {
  if (!Array.isArray(value)) { return []; }
  const out: string[] = [];
  for (const entry of value) {
    const kind = String(entry);
    if ((AUTO_EXPAND_KINDS as readonly string[]).includes(kind) && !out.includes(kind)) { out.push(kind); }
    if (out.length >= AUTO_EXPAND_KINDS.length) { break; }
  }
  return out;
}

/** 自动展开卡片的限高：0 = 不限；其余夹到 80–2000px（亚像素取整到整数）。 */
function clampExpandHeight(value: unknown, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) { return fallback; }
  if (n <= 0) { return 0; }
  return Math.max(80, Math.min(2000, Math.round(n)));
}

/** 通用数值夹紧：非数字落回默认值，整数取整。 */
function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) { return fallback; }
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** Keep only real numbers (agent payloads are `unknown`; undefined must stay undefined). */
function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** [CUSTOM- `usage_update._meta["_claude/usage"]` → 圆环双色的拆分。
 *  四项全缺 = 适配器没给（旧版 / 压缩后），返回 undefined，客户端退回单色。 */
function contextUsageParts(value: unknown): ContextUsageParts | undefined {
  if (!value || typeof value !== 'object') { return undefined; }
  const data = value as Record<string, unknown>;
  const inputTokens = finiteNumber(data.inputTokens);
  const outputTokens = finiteNumber(data.outputTokens);
  const cachedReadTokens = finiteNumber(data.cachedReadTokens);
  const cachedWriteTokens = finiteNumber(data.cachedWriteTokens);
  if (inputTokens === undefined && outputTokens === undefined
    && cachedReadTokens === undefined && cachedWriteTokens === undefined) {
    return undefined;
  }
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    cachedReadTokens: cachedReadTokens ?? 0,
    cachedWriteTokens: cachedWriteTokens ?? 0,
  };
}

/** [CUSTOM- Markdown 渲染预设的合法值（设置面板与 setUiPref 共用一处白名单）。 */
export function resolveMarkdownStyle(value: unknown): 'editor' | 'github' | 'obsidian' | 'typora' | 'atom' | 'minimal' | 'things' {
  return value === 'github' || value === 'obsidian' || value === 'typora'
    || value === 'atom' || value === 'minimal' || value === 'things' ? value : 'editor';
}

/** agent → 默认模型 id 的小表（键/值都有长度上限，最多 20 条）。 */
function sanitizeStringMap(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== 'object') { return out; }
  let count = 0;
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 20) { break; }
    const name = String(key).trim().slice(0, 80);
    const modelId = typeof raw === 'string' ? raw.trim().slice(0, 120) : '';
    if (!name) { continue; }
    if (!modelId) { continue; }
    out[name] = modelId;
    count += 1;
  }
  return out;
}

/** `vac.agents` 的形状校验：必须是 name → { command: string, ... } 的对象。 */
function sanitizeAgentsConfig(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Agent configuration must be a JSON object.');
  }
  const out: Record<string, unknown> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error(`Agent "${name}" must be a JSON object.`);
    }
    const entry = raw as Record<string, unknown>;
    if (typeof entry.command !== 'string' || !entry.command.trim()) {
      throw new Error(`Agent "${name}" needs a non-empty "command".`);
    }
    out[name] = entry;
  }
  return out;
}

/**
 * [CUSTOM- 快照里那条会话是在哪个 IDE 里开着的（VS Code / Insiders / VSCodium / Cursor…）。
 * 各 fork 默认各用各的 userData，快照本来不会串；portable 或共享 `--user-data-dir` 时会，
 * 所以按条记下来、只用于标注，不参与任何筛选。
 */
function ideLabel(): string | undefined {
  const name = vscode.env.appName?.trim();
  if (!name) { return undefined; }
  if (/insiders/i.test(name)) { return 'VS Code Insiders'; }
  if (/vscodium/i.test(name)) { return 'VSCodium'; }
  if (/cursor/i.test(name)) { return 'Cursor'; }
  if (/visual studio code/i.test(name)) { return 'VS Code'; }
  return name;
}

function toolKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}::${toolCallId}`;
}

/** [CUSTOM- 压缩摘要的累计键：与 toolKey 同样的「会话 + 实体 id」形状。 */
function compactionKey(sessionId: string, compactionId: string): string {
  return `${sessionId}::${compactionId}`;
}

/**
 * [CUSTOM- Union the agent's history rows with the local cache's.
 *
 * The agent's row wins field by field (it is the authority on what still exists), and a
 * session only the cache knows about is marked `fromCache` so the client can say where it
 * came from — such a row may have been deleted agent-side, and pretending otherwise would
 * make the picker look authoritative when it is not. Sorted newest first, because the
 * picker's whole point is "the sessions I was just in".
 */
function mergeHistoryRows(
  ...sources: Array<Array<Omit<HistorySessionSummary, 'dirKey'>>>
): Array<Omit<HistorySessionSummary, 'dirKey'>> {
  // First source wins per field ('agent' beats 'transcripts' beats 'cache'), and a row
  // only a later source knows about keeps that source's mark so the client can say where
  // it came from — such a row may no longer exist agent-side, and pretending otherwise
  // would make the picker look authoritative when it is not.
  const byId = new Map<string, Omit<HistorySessionSummary, 'dirKey'>>();
  for (let i = sources.length - 1; i >= 0; i--) {
    for (const row of sources[i]) { byId.set(row.sessionId, row); }
  }
  return Array.from(byId.values()).sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
}

function textOf(content: unknown): string {
  if (!content || typeof content !== 'object') { return ''; }
  const block = content as { type?: string; text?: unknown };
  return block.type === 'text' && typeof block.text === 'string' ? block.text : '';
}

// [CUSTOM- 注入块（<task-notification> 等）不是用户输入，却走同一个
// user chunk 通道 —— 渲染成蓝色用户气泡会把"agent 的回报"误读成"我说过这句话"。
// 判据是前缀（与 diskSessions.ts:66 的 <local-command 先例同一类）。
const INJECTED_PREFIXES = [
  '<task-notification', '<system-reminder', '<local-command', '<command-name', '<command-message',
  // [CUSTOM- 其它 IDE 上下文块（`<ide_selection>` / `<ide_diagnostics>` …）也不是
  // 用户说过的话：认不出形状时至少别渲染成蓝色气泡。认得出来的那个（`<ide_opened_file>`）走下面
  // 的专用通道，变成消息上的文件 chip。
  '<ide_',
];

// [CUSTOM- IDE 注入的"当前打开的文件"上下文。
const IDE_OPENED_FILE_BLOCK = /^\s*<ide_opened_file>([\s\S]*?)<\/ide_opened_file>\s*$/;

/**
 * [CUSTOM- 从 IDE 上下文块里取出文件路径；不是这个块就返回 null。
 *
 * 它是**上下文**，不是用户说过的话 —— 用户报的"附加的文件被拆成了两条对话"就是它：这个块以前按
 * 普通 user chunk 走，于是同一条消息渲染成**两个**蓝色气泡（一个只有 `<ide_opened_file>…` 的原文，
 * 一个才是正文）。官方插件把它渲染成消息上的一个**文件 chip**（同一气泡里、正文在下），这里照做 ——
 * 块本身不建记录，文件挂到同一条消息的用户气泡上（见 user_message_chunk 分支）。
 */
function ideOpenedFilePath(text: string): string | null {
  const m = IDE_OPENED_FILE_BLOCK.exec(text);
  if (!m) { return null; }
  const named = /opened the file\s+(.+?)\s+in the IDE/i.exec(m[1]);
  if (named) { return named[1].trim(); }
  // 措辞若变了也不能把它变回蓝色气泡：退一步找第一个像路径的片段（盘符，或以 / 开头）。
  const guess = /([A-Za-z]:[\\/][^\s<>"']+|\/[^\s<>"']+)/.exec(m[1]);
  return guess ? guess[1].trim() : null;
}

/** [CUSTOM- 路径 → 用户气泡上那个文件 chip 的视图（点它走 openFile，见 039）。 */
function ideFileChip(filePath: string): ContentBlockView {
  const name = filePath.split(/[\\/]/).filter(Boolean).pop() ?? filePath;
  return { type: 'resource_link', uri: filePath, name, title: name, path: filePath };
}

/**
 * [CUSTOM- `readActiveFileFrom` 要的那几样（**结构子集**，不是 vscode.TextEditor 全量）
 * —— 抽出来是为了**可测**：真 `vscode.window.activeTextEditor` 在测试宿主里造不出来，而"1 基行号 /
 * 停在下一行行首不算"这类判据值得钉住（同 `pickDefaultCwd` 的既有做法：把 vscode 外壳与纯函数分开）。
 */
export interface ActiveEditorLike {
  document: { uri: { scheme: string; fsPath: string } };
  selection: {
    isEmpty: boolean;
    start: { line: number; character: number };
    end: { line: number; character: number };
  };
}

/**
 * [CUSTOM- 编辑器里当前打开的文件 + 选区的行区间（1 基、含两端），喂给输入框的引用栏。
 *
 * **行号是 0 基、界面上是 1 基**：这里统一换成 1 基。选区若停在下一行的行首（character 0），那一行
 * 不算选中 —— 与编辑器自己的显示一致（否则从第 3 行拖到第 5 行开头会显示成 3-5，而编辑器显示 3-4）。
 * **单行选区也算行选择**（2026-10-27 用户报：选中一行里的几个字时识别不出行号）：返回
 * `lineStart === lineEnd` 的单行区间，而不是退化成整个文件。只有**空选区**（光标停留）才引用整个文件。
 * 没有可见编辑器、或不是本地文件（`untitled:` / 虚拟文档）时返回 null。
 */
export function readActiveFileFrom(
  editor: ActiveEditorLike | undefined,
): { path: string; name: string; lineStart?: number; lineEnd?: number } | null {
  if (!editor || editor.document.uri.scheme !== 'file') { return null; }
  const path = editor.document.uri.fsPath;
  const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const sel = editor.selection;
  if (!sel || sel.isEmpty) { return { path, name }; }
  let endLine = sel.end.line;
  if (sel.end.character === 0 && endLine > sel.start.line) { endLine -= 1; }
  return { path, name, lineStart: sel.start.line + 1, lineEnd: endLine + 1 };
}

/** [CUSTOM- IDE 上下文的暂存键：会话 + messageId（回放里同一消息的两条 chunk 靠它配对）。 */
function ideKey(sessionId: string, messageId: string): string {
  return `${sessionId}::${messageId}`;
}

/**
 * [CUSTOM- 两条引用是不是**同一条**：路径 + 行区间。
 *
 * 同一个文件的不同段是**不同的引用**（用户可以引用 foo.cs 的 12-40 行和 5-9 行两次，207 的要求）；
 * 没有区间的（拖拽/粘贴进来的文件、图片）按路径比 —— 与它们原来的行为一致。
 */
function sameReference(a: Attachment, b: Attachment): boolean {
  if (a.path !== b.path) { return false; }
  return (a.lineStart ?? 0) === (b.lineStart ?? 0) && (a.lineEnd ?? 0) === (b.lineEnd ?? 0);
}

function isInjectedChunk(text: string): boolean {
  const t = text.trimStart();
  for (const p of INJECTED_PREFIXES) { if (t.startsWith(p)) { return true; } }
  return false;
}

/**
 * [CUSTOM- A background task reporting back (Claude Code injects these
 * into the session when a `run_in_background` sub-agent finishes).
 *
 * Separate from `isInjectedChunk` on purpose: that one answers "is this the user
 * speaking" (five prefixes), this one answers "did the work we were waiting for
 * finish" (one). Reusing the wider predicate would end the wait on any injection.
 */
function isTaskNotification(text: string): boolean {
  return text.trimStart().startsWith('<task-notification');
}

/** [CUSTOM- The agent just launched a background task (Task 工具的 run_in_background)。 */
function isBackgroundLaunch(rawInput: unknown): boolean {
  if (!rawInput || typeof rawInput !== 'object') { return false; }
  const flag = (rawInput as Record<string, unknown>).run_in_background;
  return flag === true || flag === 'true';
}

/**
 * [CUSTOM- Which updates count as "still working".
 *
 * Deliberately NOT every notification: `session_info_update` / `available_commands_update` /
 * `current_mode_update` / `usage_update` are housekeeping and can arrive while the agent
 * is idle — counting them would pin a Stop button onto a session with nothing running.
 */
function isWorkUpdate(update: { sessionUpdate?: string }): boolean {
  switch (update?.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk':
    case 'tool_call':
    case 'tool_call_update':
    case 'compaction_update':
    case 'compaction_summary_chunk':
      return true;
    default:
      return false;
  }
}

/** 剥掉外层 <tag>…</tag>，取第一行可见内容。 */
function stripInjectionWrapper(text: string): string {
  const t = text.trim();
  const m = t.match(/^<[a-z][\w-]*>/);
  if (!m) { return t; }
  const closeTag = '</' + m[0].slice(1);
  const inner = t.endsWith(closeTag) ? t.slice(m[0].length, -closeTag.length) : t.slice(m[0].length);
  return inner.trim();
}

function firstLineOf(text: string): string {
  const nl = text.indexOf('\n');
  const line = nl >= 0 ? text.slice(0, nl) : text;
  return line.trim() || '(no content)';
}

function fileUri(path: string, cwd?: string): vscode.Uri {
  if (/^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\\\')) {
    return vscode.Uri.file(path);
  }
  // Relative paths resolve against the session's working directory.
  const base = cwd ?? vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
  return vscode.Uri.file(base ? `${base}/${path}` : path);
}

/** [CUSTOM- Strip `data:image/png;base64,` from a data URL (ACP `image.data` wants raw base64). */
function stripDataUrlPrefix(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}
