export type AgentKind = 'claude' | 'codex' | 'generic';

export interface AgentProfile {
  readonly kind: AgentKind;
  readonly label: string;
  /**
   * Whose private on-disk transcripts may supplement the history list and replay
   * (times, attachments). A vendor storage format, so opt-in per kind.
   */
  readonly transcriptStore: 'claude' | null;
  /** How tool calls are grouped under the call that delegated them (see `ui/chat/nesting`). */
  readonly nesting: 'claude-code' | 'flat';
  /** Honors the message-level fork `_meta` (Claude adapter's AIR extension). */
  readonly messageFork: boolean;
  /** Accepts extra model ids via `_meta.extraModels`. */
  readonly customModels: boolean;
  /** Accepts a separate sub-agent model (Claude via `CLAUDE_CODE_SUBAGENT_MODEL`). */
  readonly subagentModel: boolean;
  /**
   * Extra `_meta` merged into session/new | load | resume requests. `routingEnv` is the
   * provider env of a derived connection that must travel with every session (Claude only).
   */
  sessionMeta(opts: SessionMetaOptions): Record<string, unknown> | undefined;
}

export interface SessionMetaOptions {
  customModelIds: readonly string[];
  routingEnv?: Record<string, string>;
  /** Model id for sub-agents; omitted/null = inherit the main agent's model. */
  subagentModel?: string;
}

function extraModelsMeta(customModelIds: readonly string[]): Record<string, unknown> {
  return customModelIds.length > 0 ? { extraModels: [...customModelIds] } : {};
}

function orUndefined(meta: Record<string, unknown>): Record<string, unknown> | undefined {
  return Object.keys(meta).length > 0 ? meta : undefined;
}

const claudeProfile: AgentProfile = {
  kind: 'claude',
  label: 'Claude Code',
  transcriptStore: 'claude',
  nesting: 'claude-code',
  messageFork: true,
  customModels: true,
  subagentModel: true,
  sessionMeta({ customModelIds, routingEnv, subagentModel }) {
    const routingActive = !!routingEnv && Object.keys(routingEnv).length > 0;
    const env = {
      ...(routingActive ? routingEnv : {}),
      ...(subagentModel ? { CLAUDE_CODE_SUBAGENT_MODEL: subagentModel } : {}),
    };
    const hasEnv = Object.keys(env).length > 0;
    // The settings tier wins over `~/.claude/settings.json`, which applies after the process env.
    const claudeCode = hasEnv
      ? {
        options: {
          env: { ...env },
          settings: { env: { ...env }, ...(routingActive ? { apiKeyHelper: '' } : {}) },
        },
      }
      : undefined;
    return orUndefined({ ...extraModelsMeta(customModelIds), ...(claudeCode ? { claudeCode } : {}) });
  },
};

const codexProfile: AgentProfile = {
  kind: 'codex',
  label: 'Codex',
  transcriptStore: null,
  nesting: 'flat',
  messageFork: true,
  customModels: true,
  subagentModel: false,
  sessionMeta({ customModelIds }) {
    return orUndefined(extraModelsMeta(customModelIds));
  },
};

const genericProfile: AgentProfile = {
  kind: 'generic',
  label: 'Agent',
  transcriptStore: null,
  nesting: 'flat',
  messageFork: false,
  customModels: false,
  subagentModel: false,
  sessionMeta: () => undefined,
};

const PROFILES: Record<AgentKind, AgentProfile> = {
  claude: claudeProfile,
  codex: codexProfile,
  generic: genericProfile,
};

export function isAgentKind(value: unknown): value is AgentKind {
  return value === 'claude' || value === 'codex' || value === 'generic';
}

/** Explicit `kind` wins; otherwise infer from the agent name and launch command. */
export function inferAgentKind(
  name: string,
  entry: { kind?: unknown; command?: string; args?: readonly string[] } | undefined,
): AgentKind {
  if (isAgentKind(entry?.kind)) { return entry.kind; }
  const haystack = [name, entry?.command ?? '', ...(entry?.args ?? [])].join(' ').toLowerCase();
  if (haystack.includes('claude')) { return 'claude'; }
  if (haystack.includes('codex')) { return 'codex'; }
  return 'generic';
}

export function profileFor(kind: AgentKind): AgentProfile {
  return PROFILES[kind];
}

/**
 * The configured default agent when it is still configured, else the first
 * configured agent (the order the user wrote in `vac.agents`). Undefined when
 * no agent is configured.
 */
export function resolveDefaultAgent(
  names: readonly string[],
  preferred: string | undefined,
): string | undefined {
  const value = (preferred ?? '').trim();
  return value && names.includes(value) ? value : names[0];
}
