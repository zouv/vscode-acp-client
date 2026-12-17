// 新 Chat 面板（Claude Code 优先）与面板路由层：新增文件。
// 扩展侧的每会话记录存储。这是「切标签瞬时完成」的关键：transcript 不在 webview 里，
// 而在扩展宿主中，切走再切回只需推一次快照，不需要重新 session/load。
import { isBlankText } from '../content/contentBlocks';
// 表单卡类型（见 appendElicitation）。
import type { ElicitationState } from '../../../handlers/ElicitationBridge';
import type {
  AssistantEntry,
  CompactEntry,
  CompactStatus,
  ContentEntry,
  ElicitationEntry,
  EntryPatch,
  NoticeEntry,
  PermissionEntry,
  PermissionState,
  PlanEntryRecord,
  SubagentEntry,
  ThoughtEntry,
  ToolEntry,
  TranscriptEntry,
  TranscriptSnapshot,
  UserEntry,
} from './types';
import type { ContentBlockView } from '../content/contentBlocks';

const MAX_ENTRIES_PER_SESSION = 500;
const MAX_SESSIONS = 24;
const MAX_TEXT_PER_ENTRY = 64 * 1024;

interface SessionTranscript {
  sessionId: string;
  agentName: string;
  entries: TranscriptEntry[];
  /** Monotonic counter for entry-id generation. */
  seq: number;
  /** LRU stamp. */
  touched: number;
  /** Assistant / thought entries still marked streaming (finalize must not scan every entry). */
  open: Set<AssistantEntry | ThoughtEntry>;
  /**
   * [CUSTOM- 回放计时起点（epoch ms）。设置后，本会话所有 append 的记录
   * `at` 都写成「从该起点 0 起的相对毫秒」并打 `atIsElapsed`——回放拿不到转录
   * 真实时刻时，不再用 `Date.now()` 冒充墙钟。由 beginReplay/endReplay 控制。
   */
  replayAnchor?: number;
}

function clampText(text: string): string {
  if (text.length <= MAX_TEXT_PER_ENTRY) { return text; }
  return `${text.slice(0, MAX_TEXT_PER_ENTRY)}\n\n…[truncated ${text.length - MAX_TEXT_PER_ENTRY} chars]`;
}

/**
 * Per-session transcripts held in the extension host.
 *
 * Capacity is bounded three ways: entries per session, sessions overall (LRU),
 * and characters per entry. Live sessions are exempt from LRU eviction —
 * a dropped transcript on a running session would look like data loss.
 *
 * [CUSTOM- The per-session cap evicts old **process** records (tool cards,
 * thinking, notices) before it touches user/assistant messages: those two are
 * the conversation itself, and a long session losing its first question while
 * keeping the reply was a real, silent data loss (see `trimOverflow`).
 */
export class TranscriptStore {
  private sessions: Map<string, SessionTranscript> = new Map();
  private entrySeq = 0;
  private clock = 0;
  /** Session ids exempt from LRU eviction (their process is running). */
  private liveSessionIds: Set<string> = new Set();

  constructor(private readonly onRemove?: (sessionId: string, entries: TranscriptEntry[]) => void) {}

  /** Replace the live-session exemption set. Called by ChatPanelHost. */
  setLiveSessionIds(ids: Iterable<string>): void {
    this.liveSessionIds = new Set(ids);
  }

  /**
   * [CUSTOM- 进入回放计时态：之后 append 的记录 `at` 都写成 0 起的相对毫秒。
   * 幂等（重新打开同一会话不会重置起点）。由 ChatPanelHost 挂在 `session-load-start`。
   * 先 ensureSession：回放通知还没到时桶可能不存在，不建桶这里就找不到会话、成了空操作。
   */
  beginReplay(sessionId: string, agentName: string): void {
    this.ensureSession(sessionId, agentName);
    const t = this.sessions.get(sessionId);
    if (t && t.replayAnchor === undefined) { t.replayAnchor = Date.now(); }
  }

  /** [CUSTOM- 结束回放计时态：之后的记录回到墙钟。挂在 `session-load-end`。 */
  endReplay(sessionId: string): void {
    const t = this.sessions.get(sessionId);
    if (t) { delete t.replayAnchor; }
  }

  /** Create a transcript bucket if absent. Idempotent. */
  ensureSession(sessionId: string, agentName: string): void {
    const existing = this.sessions.get(sessionId);
    if (existing) {
      existing.touched = ++this.clock;
      return;
    }
    this.sessions.set(sessionId, {
      sessionId,
      agentName,
      entries: [],
      seq: 0,
      touched: ++this.clock,
      open: new Set(),
    });
    this.evictIfNeeded();
  }

  /** Drop a session's transcript (session closed / agent disconnected). */
  drop(sessionId: string): void {
    const removed = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (removed) { this.onRemove?.(sessionId, removed.entries); }
    this.liveSessionIds.delete(sessionId);
  }

  /** Drop every transcript belonging to an agent. */
  dropAgent(agentName: string): void {
    for (const [sessionId, t] of Array.from(this.sessions)) {
      if (t.agentName === agentName) {
        this.drop(sessionId);
      }
    }
  }

  /** Snapshot for the webview (a deep-enough copy: entries are replaced, not mutated). */
  snapshot(sessionId: string): TranscriptSnapshot | null {
    const t = this.sessions.get(sessionId);
    if (!t) { return null; }
    t.touched = ++this.clock;
    return {
      sessionId: t.sessionId,
      agentName: t.agentName,
      entries: t.entries.map(e => ({ ...e })),
    };
  }

  /**
   * The live entry list, read-only and uncopied (no LRU touch). For host-side scans
   * that only read; anything handed to the webview must go through `snapshot`.
   */
  peekEntries(sessionId: string): readonly TranscriptEntry[] {
    return this.sessions.get(sessionId)?.entries ?? [];
  }

  /** The session's last entry, if any. */
  lastEntry(sessionId: string): TranscriptEntry | undefined {
    const entries = this.sessions.get(sessionId)?.entries;
    return entries ? entries[entries.length - 1] : undefined;
  }

  /** True when any session of this agent holds content (confirm dialogs). */
  hasContent(agentName: string | null): boolean {
    if (!agentName) { return false; }
    for (const t of this.sessions.values()) {
      if (t.agentName === agentName && t.entries.length > 0) { return true; }
    }
    return false;
  }

  // [CUSTOM- `sessionHasContent`, `listSessionIds` and `size` were
  // removed here — all three had no callers. The live-session bookkeeping the
  // host actually needs goes the other way (setLiveSessionIds below).

  // --- Appends -------------------------------------------------------------

  appendUser(sessionId: string, text: string, attachments?: ContentBlockView[]): UserEntry | null {
    return this.append<UserEntry>(sessionId, t => ({
      id: this.nextEntryId(t),
      kind: 'user',
      at: Date.now(),
      text: clampText(text),
      // [CUSTOM- 发送时带的图片附件（chip 视图模型）。
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
    }));
  }

  appendNotice(sessionId: string, level: NoticeEntry['level'], text: string): NoticeEntry | null {
    return this.append<NoticeEntry>(sessionId, t => ({
      id: this.nextEntryId(t),
      kind: 'notice',
      at: Date.now(),
      level,
      text,
    }));
  }

  appendPlan(sessionId: string, entries: PlanEntryRecord['entries']): PlanEntryRecord | null {
    return this.append<PlanEntryRecord>(sessionId, t => ({
      id: this.nextEntryId(t),
      kind: 'plan',
      at: Date.now(),
      entries,
    }));
  }

  /** [CUSTOM- The compact boundary for a compaction id, if it has been materialized. */
  getCompact(sessionId: string, compactionId: string): CompactEntry | undefined {
    const t = this.sessions.get(sessionId);
    return t?.entries.find(
      (e): e is CompactEntry => e.kind === 'compact' && e.compactionId === compactionId,
    );
  }

  /**
   * [CUSTOM- Create or update the "Compacted chat" row, keyed by the ACP
   * compaction id (in replay this is the summary message's uuid).
   *
   * `text` replaces the summary, `appendText` adds a streamed fallback chunk;
   * either way a text change clears `html` so a snapshot can never carry a
   * rendering of an older prefix. `status` is host-side only (late fallback
   * chunks are ignored once terminal), and is not patched to the client.
   */
  upsertCompact(
    sessionId: string,
    compactionId: string,
    update: {
      text?: string;
      appendText?: string;
      trigger?: string;
      preTokens?: number;
      error?: string | null;
      status?: CompactStatus;
    },
  ): { entry: CompactEntry; created: boolean } | null {
    const t = this.sessions.get(sessionId);
    if (!t || compactionId.length === 0) { return null; }
    const existing = t.entries.find(
      (e): e is CompactEntry => e.kind === 'compact' && e.compactionId === compactionId,
    );
    if (existing) {
      if (update.text !== undefined) {
        const next = clampText(update.text);
        if (next !== existing.text) { existing.text = next; existing.html = undefined; }
      } else if (update.appendText !== undefined && update.appendText.length > 0) {
        existing.text = clampText(existing.text + update.appendText);
        existing.html = undefined;
      }
      if (update.trigger !== undefined) { existing.trigger = update.trigger; }
      if (typeof update.preTokens === 'number') { existing.preTokens = update.preTokens; }
      if (update.error === null) { delete existing.error; }
      else if (update.error !== undefined) { existing.error = update.error; }
      if (update.status !== undefined) { existing.status = update.status; }
      t.touched = ++this.clock;
      return { entry: existing, created: false };
    }
    const text = clampText(update.text ?? update.appendText ?? '');
    const entry = this.append<CompactEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'compact',
      at: Date.now(),
      compactionId,
      text,
      ...(update.trigger !== undefined ? { trigger: update.trigger } : {}),
      ...(typeof update.preTokens === 'number' ? { preTokens: update.preTokens } : {}),
      ...(typeof update.error === 'string' ? { error: update.error } : {}),
      ...(update.status !== undefined ? { status: update.status } : {}),
    }));
    return entry ? { entry, created: true } : null;
  }

  /** Non-text content the agent attached to a message chunk. */
  appendContent(sessionId: string, blocks: ContentEntry['blocks']): ContentEntry | null {
    return this.append<ContentEntry>(sessionId, t => ({
      id: this.nextEntryId(t),
      kind: 'content',
      at: Date.now(),
      blocks,
    }));
  }

  // 权限卡：一个 promptId 一条记录。
  // 与 plan 同一套路（ACP 也是"同一件事的重复通知"），重复到达时复用已有记录而不是堆卡片。
  appendPermission(sessionId: string, permission: PermissionState): PermissionEntry | null {
    const t = this.sessions.get(sessionId);
    if (t) {
      const existing = t.entries.find(
        e => e.kind === 'permission' && (e as PermissionEntry).permission.promptId === permission.promptId,
      );
      if (existing) {
        (existing as PermissionEntry).permission = permission;
        t.touched = ++this.clock;
        return existing as PermissionEntry;
      }
    }
    return this.append<PermissionEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'permission',
      at: Date.now(),
      permission,
    }));
  }

  // 表单卡：一个 promptId 一条记录（同权限卡）。
  appendElicitation(sessionId: string, elicitation: ElicitationState): ElicitationEntry | null {
    const t = this.sessions.get(sessionId);
    if (t) {
      const existing = t.entries.find(
        e => e.kind === 'elicitation' && (e as ElicitationEntry).elicitation.promptId === elicitation.promptId,
      );
      if (existing) {
        (existing as ElicitationEntry).elicitation = elicitation;
        t.touched = ++this.clock;
        return existing as ElicitationEntry;
      }
    }
    return this.append<ElicitationEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'elicitation',
      at: Date.now(),
      elicitation,
    }));
  }

  appendTool(sessionId: string, toolCallId: string): ToolEntry | null {    // One transcript row per tool call, even if the agent re-announces it.
    const t = this.sessions.get(sessionId);
    if (t) {
      const existing = t.entries.find(
        e => e.kind === 'tool' && (e as ToolEntry).toolCallId === toolCallId,
      );
      if (existing) { return existing as ToolEntry; }
    }
    return this.append<ToolEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'tool',
      at: Date.now(),
      toolCallId,
    }));
  }

  /** Append raw text to the current assistant entry, creating one if needed. */
  appendAssistantChunk(sessionId: string, text: string, messageId?: string, origin?: string): AssistantEntry | null {
    const t = this.sessions.get(sessionId);
    if (!t) { return null; }
    const last = t.entries[t.entries.length - 1];
    // [CUSTOM- `origin` keeps two flattened prose streams apart: without it a
    // chunk from a parallel sub-agent merged into the parent's (or a sibling's)
    // still-open bubble whenever messageId was absent.
    const merges = !!last && last.kind === 'assistant' && last.streaming
      && last.origin === origin
      && (messageId === undefined || last.messageId === undefined || last.messageId === messageId);
    // [CUSTOM- Merging blank text into an open bubble is fine (it
    // is how paragraph breaks arrive), but STARTING a bubble from blank text is
    // never wanted: the agent sends "\n\n" after a tool call, and the old code
    // opened a new entry for it, which rendered as an empty bordered bubble.
    if (!merges && isBlankText(text)) { return null; }
    if (merges) {
      last.text = clampText(last.text + text);
      last.html = undefined;
      t.touched = ++this.clock;
      return last;
    }
    return this.append<AssistantEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'assistant',
      at: Date.now(),
      text: clampText(text),
      streaming: true,
      messageId,
      ...(origin !== undefined ? { origin } : {}),
    }));
  }

  /** Append raw text to the current thought entry, creating one if needed. */
  appendThoughtChunk(sessionId: string, text: string, messageId?: string, origin?: string): ThoughtEntry | null {
    const t = this.sessions.get(sessionId);
    if (!t) { return null; }
    const last = t.entries[t.entries.length - 1];
    const merges = !!last && last.kind === 'thought' && last.streaming
      && last.origin === origin
      && (messageId === undefined || last.messageId === undefined || last.messageId === messageId);
    // [CUSTOM- Same rule as the assistant entry above: never start
    // a reasoning block that has nothing in it (it showed up as a bare
    // "Thought" row with an empty body).
    if (!merges && isBlankText(text)) { return null; }
    if (merges) {
      last.text = clampText(last.text + text);
      // [CUSTOM- Drop any rendered markdown with the text it was
      // rendered FROM. The assistant branch has always done this; without it here,
      // every subsequent chunk shipped the html of an older prefix (the append
      // message serializes the live entry), so the body froze or oscillated.
      last.html = undefined;
      t.touched = ++this.clock;
      return last;
    }
    return this.append<ThoughtEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'thought',
      at: Date.now(),
      text: clampText(text),
      streaming: true,
      messageId,
      ...(origin !== undefined ? { origin } : {}),
    }));
  }

  /**
   * Create or update the card for one sub-agent child session, keyed by
   * `subagentSessionId` so the successive `subagent_update` patches for one child
   * land on a single card. Returns it (existing or new) so the host can post it.
   * `null` fields clear nothing — an omitted patch field keeps its previous value.
   */
  upsertSubagent(
    sessionId: string,
    update: {
      subagentSessionId: string;
      title?: string | null;
      description?: string | null;
      state?: SubagentEntry['state'];
      canCancel?: boolean;
      /** Whether THIS update carried the labels (an announcement), as opposed
       *  to them being backfilled from the caller's own registry. */
      announced?: boolean;
    },
  ): { entry: SubagentEntry; created: boolean } | null {
    const t = this.sessions.get(sessionId);
    if (!t) { return null; }
    const existing = t.entries.find(
      (e): e is SubagentEntry => e.kind === 'subagent' && e.subagentSessionId === update.subagentSessionId,
    );
    if (existing) {
      if (typeof update.title === 'string') { existing.title = update.title; }
      if (typeof update.description === 'string') { existing.description = update.description; }
      if (update.state !== undefined) { existing.state = update.state; }
      if (update.canCancel !== undefined) { existing.canCancel = update.canCancel; }
      t.touched = ++this.clock;
      return { entry: existing, created: false };
    }
    // [CUSTOM- A state-only patch (the replay's end-of-history sweep) must not
    // resurrect a card the 500-entry cap already evicted: it would land at the
    // bottom of the transcript, far from where the child ran, and without the
    // title its announcement carried ("Sub-agent · unnamed"). Only an update that
    // announces the child or shows it working creates a card — labels backfilled
    // by the caller do not count as an announcement.
    const announced = update.announced
      ?? (typeof update.title === 'string' || typeof update.description === 'string');
    const active = update.state === 'running' || update.state === 'requires_action';
    if (!announced && !active && update.canCancel !== true) { return null; }
    const entry = this.append<SubagentEntry>(sessionId, s => ({
      id: this.nextEntryId(s),
      kind: 'subagent',
      at: Date.now(),
      subagentSessionId: update.subagentSessionId,
      ...(typeof update.title === 'string' ? { title: update.title } : {}),
      ...(typeof update.description === 'string' ? { description: update.description } : {}),
      state: update.state ?? 'unknown',
      canCancel: update.canCancel ?? false,
    }));
    return entry ? { entry, created: true } : null;
  }

  /**
   * Close open streaming entries — called when a thought block ends, when a
   * tool call interrupts the prose, and at turn end.
   *
   * `only` restricts which entry kind is closed. It exists because closing
   * *everything* on every `agent_message_chunk` was a real bug: it marked the
   * still-growing assistant entry as finished, so the next chunk started a
   * new entry and one reply rendered as one bubble per chunk.
   */
  finalizeStreaming(sessionId: string, opts: { only?: 'assistant' | 'thought' } = {}): string[] {
    const t = this.sessions.get(sessionId);
    if (!t || t.open.size === 0) { return []; }
    const closing: Array<AssistantEntry | ThoughtEntry> = [];
    for (const entry of t.open) {
      if (!entry.streaming) { t.open.delete(entry); continue; }
      if (opts.only && entry.kind !== opts.only) { continue; }
      closing.push(entry);
    }
    // Same order as a scan of the transcript would produce.
    if (closing.length > 1) { closing.sort((a, b) => t.entries.indexOf(a) - t.entries.indexOf(b)); }
    const finalized: string[] = [];
    for (const entry of closing) {
      t.open.delete(entry);
      entry.streaming = false;
      // [CUSTOM- elapsed 记录（`at` 是 0 起的相对毫秒）没有真实起点，
      // 算 `Date.now() - at` 会得到巨大的错数——直接不产耗时。
      if (entry.kind === 'thought' && entry.elapsedMs === undefined && !entry.atIsElapsed) {
        entry.elapsedMs = Math.max(0, Date.now() - entry.at);
      }
      finalized.push(entry.id);
    }
    return finalized;
  }

  /** Apply a partial update to an entry. Returns the updated entry, if any. */
  patch(sessionId: string, entryId: string, patch: EntryPatch): TranscriptEntry | null {
    const t = this.sessions.get(sessionId);
    if (!t) { return null; }
    const entry = t.entries.find(e => e.id === entryId);
    if (!entry) { return null; }
    if (entry.kind === 'assistant') {
      if (patch.text !== undefined) { entry.text = clampText(patch.text); }
      if (patch.html !== undefined) { entry.html = patch.html; }
      if (patch.streaming !== undefined) { entry.streaming = patch.streaming; this.trackOpen(t, entry); }
    } else if (entry.kind === 'thought') {
      if (patch.text !== undefined) { entry.text = clampText(patch.text); }
      // [CUSTOM- Thoughts render markdown too. Without this line the
      // host's own patch (handleRenderMarkdown) was a silent no-op: the round trip
      // succeeded, the client got its html, and the store kept nothing — so a
      // session switch re-hydrated the thought as raw text again.
      if (patch.html !== undefined) { entry.html = patch.html; }
      if (patch.streaming !== undefined) { entry.streaming = patch.streaming; this.trackOpen(t, entry); }
      if (patch.elapsedMs !== undefined) { entry.elapsedMs = patch.elapsedMs; }
    } else if (entry.kind === 'plan') {
      // [CUSTOM- 键名 = 记录字段名（`entries`），不要写成 `plan`。
      if (patch.entries !== undefined) { entry.entries = patch.entries; }
    } else if (entry.kind === 'content') {
      // [CUSTOM- 同上，键名 = `blocks`。
      if (patch.blocks !== undefined) { entry.blocks = patch.blocks; }
    } else if (entry.kind === 'permission') {
      // [CUSTOM-
      if (patch.permission !== undefined) { entry.permission = patch.permission; }
    } else if (entry.kind === 'compact') {
      // [CUSTOM- The markdown round-trip lands here (`handleRenderMarkdown`),
      // so without this branch the host renders the summary but the store keeps
      // no html and a session switch shows the raw text again.
      if (patch.text !== undefined) {
        const next = clampText(patch.text);
        if (next !== entry.text) { entry.html = undefined; }
        entry.text = next;
      }
      if (patch.html !== undefined) { entry.html = patch.html; }
      if (patch.trigger !== undefined) { entry.trigger = patch.trigger; }
      if (patch.preTokens !== undefined) { entry.preTokens = patch.preTokens; }
      if (patch.error === null) { delete entry.error; }
      else if (patch.error !== undefined) { entry.error = patch.error; }
    }
    t.touched = ++this.clock;
    return entry;
  }

  /** Look up an entry (used to answer `renderMarkdown` requests). */
  getEntry(sessionId: string, entryId: string): TranscriptEntry | undefined {
    return this.sessions.get(sessionId)?.entries.find(e => e.id === entryId);
  }

  /** Assistant entries that still need markdown rendering. */
  // [CUSTOM- `entriesNeedingMarkdown` was removed here: no callers.
  // The markdown round-trip is driven from the CLIENT side (transcriptView keeps
  // its own `pending` map and posts `renderMarkdown`), so a host-side query for
  // "who still needs html" was never on the path.

  // --- Internals -----------------------------------------------------------

  private trackOpen(t: SessionTranscript, entry: AssistantEntry | ThoughtEntry): void {
    if (entry.streaming) { t.open.add(entry); } else { t.open.delete(entry); }
  }

  private nextEntryId(t: SessionTranscript): string {
    return `${t.sessionId}:${++t.seq}:${++this.entrySeq}`;
  }

  private append<T extends TranscriptEntry>(
    sessionId: string,
    build: (t: SessionTranscript) => T,
  ): T | null {
    const t = this.sessions.get(sessionId);
    if (!t) { return null; }
    const entry = build(t);
    // [CUSTOM- 回放计时态下，把 `at` 从 builder 写的 `Date.now()` 改成 0 起的
    // 相对毫秒并打标记：拿不到转录真实时刻的记录不再冒充墙钟。命中真实时刻时
    // 由 ChatPanelHost.stampReplayTime 覆盖 `at` 并清掉 `atIsElapsed`。
    if (t.replayAnchor !== undefined) {
      entry.at = Date.now() - t.replayAnchor;
      entry.atIsElapsed = true;
    }
    t.entries.push(entry);
    if ((entry.kind === 'assistant' || entry.kind === 'thought') && entry.streaming) { t.open.add(entry); }
    t.touched = ++this.clock;
    this.trimOverflow(t, sessionId);
    return entry;
  }

  /**
   * Keep a session under the entry cap without eating the conversation.
   *
   * [CUSTOM- 原来是从**头部**统一 `splice`：长会话里最早的那条用户消息
   * （以及它前面的工具卡）会先被裁掉，而紧接着的助手回复却还在——用户看到的就是
   * 「这条会话的第一问凭空消失」。用户消息与助手消息是这段记录**唯一不可再生**的骨架，
   * 工具卡/思考只是过程，所以先裁掉最旧的过程记录；只有当整段记录几乎全是消息
   * （消息本身就超过上限）时，才从头部裁最旧的消息。
   *
   * 上限仍是总数（内存边界不变），只是**裁剪顺序**变了。
   */
  private trimOverflow(t: SessionTranscript, sessionId: string): void {
    let over = t.entries.length - MAX_ENTRIES_PER_SESSION;
    if (over <= 0) { return; }
    // [CUSTOM- A pending permission/form record is the only place the user can answer
    // it. Evicting it while the agent is still blocked leaves the prompt with no UI
    // anywhere (the long sub-agent session bug: 500-entry overflow dropped it).
    const isPendingPrompt = (entry: TranscriptEntry): boolean =>
      (entry.kind === 'permission' && entry.permission?.status === 'pending')
      || (entry.kind === 'elicitation' && entry.elicitation?.status === 'pending');
    const removed: TranscriptEntry[] = [];
    const kept: TranscriptEntry[] = [];
    for (const entry of t.entries) {
      if (over > 0 && entry.kind !== 'user' && entry.kind !== 'assistant' && !isPendingPrompt(entry)) {
        removed.push(entry);
        over -= 1;
        continue;
      }
      kept.push(entry);
    }
    // Only messages/pending prompts left and still over: drop the oldest messages
    // (never a pending prompt).
    if (over > 0) {
      for (let i = 0; i < kept.length && over > 0;) {
        if (isPendingPrompt(kept[i])) { i++; continue; }
        removed.push(kept.splice(i, 1)[0]);
        over -= 1;
      }
    }
    t.entries = kept;
    for (const gone of removed) {
      if (gone.kind === 'assistant' || gone.kind === 'thought') { t.open.delete(gone); }
    }
    this.onRemove?.(sessionId, removed);
  }

  /** LRU-evict non-live transcripts beyond MAX_SESSIONS. */
  private evictIfNeeded(): void {
    if (this.sessions.size <= MAX_SESSIONS) { return; }
    const evictable = Array.from(this.sessions.values())
      .filter(t => !this.liveSessionIds.has(t.sessionId))
      .sort((a, b) => a.touched - b.touched);
    let overflow = this.sessions.size - MAX_SESSIONS;
    for (const t of evictable) {
      if (overflow <= 0) { break; }
      this.drop(t.sessionId);
      overflow--;
    }
  }
}
