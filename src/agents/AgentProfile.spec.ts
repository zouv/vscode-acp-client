import { describe, expect, it } from 'vitest';

import { inferAgentKind, isAgentKind, profileFor, resolveDefaultAgent } from './AgentProfile';

describe('inferAgentKind', () => {
  it('honours an explicit kind', () => {
    expect(inferAgentKind('Whatever', { kind: 'codex', command: 'claude' })).toBe('codex');
  });

  it('ignores an invalid kind and infers instead', () => {
    expect(inferAgentKind('Codex CLI', { kind: 'nope', command: 'npx' })).toBe('codex');
  });

  it('infers from the name, command or args', () => {
    expect(inferAgentKind('Claude Code', { command: 'npx' })).toBe('claude');
    expect(inferAgentKind('My Agent', { command: 'npx', args: ['@zed-industries/codex-acp@latest'] })).toBe('codex');
    expect(inferAgentKind('My Agent', { command: 'npx', args: ['-y', '@agentclientprotocol/codex-acp'] })).toBe('codex');
    expect(inferAgentKind('My Agent', { command: 'claude-code-acp' })).toBe('claude');
  });

  it('falls back to generic', () => {
    expect(inferAgentKind('Gemini CLI', { command: 'npx', args: ['@google/gemini-cli'] })).toBe('generic');
    expect(inferAgentKind('Nothing', undefined)).toBe('generic');
  });

  it('validates kinds', () => {
    expect(isAgentKind('claude')).toBe(true);
    expect(isAgentKind('Claude')).toBe(false);
    expect(isAgentKind(undefined)).toBe(false);
  });
});

describe('resolveDefaultAgent', () => {
  it('uses the configured agent when it still exists', () => {
    expect(resolveDefaultAgent(['Claude Code', 'Codex CLI'], 'Codex CLI')).toBe('Codex CLI');
    expect(resolveDefaultAgent(['Claude Code', 'Codex CLI'], '  Codex CLI  ')).toBe('Codex CLI');
  });

  it('falls back to the first configured agent', () => {
    expect(resolveDefaultAgent(['Claude Code', 'Codex CLI'], '')).toBe('Claude Code');
    expect(resolveDefaultAgent(['Claude Code', 'Codex CLI'], undefined)).toBe('Claude Code');
    expect(resolveDefaultAgent(['Claude Code', 'Codex CLI'], 'removed agent')).toBe('Claude Code');
  });

  it('returns undefined when no agent is configured', () => {
    expect(resolveDefaultAgent([], 'Codex CLI')).toBeUndefined();
  });
});

describe('agent profiles', () => {
  it('injects custom models as _meta.extraModels for Claude and Codex', () => {
    expect(profileFor('claude').sessionMeta({ customModelIds: ['opus-5', 'sonnet-5'] }))
      .toEqual({ extraModels: ['opus-5', 'sonnet-5'] });
    expect(profileFor('claude').sessionMeta({ customModelIds: [] })).toBeUndefined();
    expect(profileFor('codex').sessionMeta({ customModelIds: ['x'] })).toEqual({ extraModels: ['x'] });
    expect(profileFor('codex').sessionMeta({ customModelIds: [] })).toBeUndefined();
  });

  it('sends the provider routing env with Claude sessions, in the settings tier too', () => {
    const env = { ANTHROPIC_BASE_URL: 'https://acme.example', ANTHROPIC_AUTH_TOKEN: 'k' };
    const meta = profileFor('claude').sessionMeta({ customModelIds: ['m'], routingEnv: env }) as Record<string, any>;
    expect(meta.extraModels).toEqual(['m']);
    // The process env alone loses to ~/.claude/settings.json, so the settings tier repeats it.
    expect(meta.claudeCode.options.env).toEqual(env);
    expect(meta.claudeCode.options.settings.env).toEqual(env);
    expect(meta.claudeCode.options.settings.apiKeyHelper).toBe('');
  });

  it('injects the sub-agent model through the Claude session env and merges routing env', () => {
    const only = profileFor('claude').sessionMeta({ customModelIds: [], subagentModel: 'custom-model' }) as Record<string, any>;
    expect(only.claudeCode.options.env).toEqual({ CLAUDE_CODE_SUBAGENT_MODEL: 'custom-model' });
    expect(only.claudeCode.options.settings.env).toEqual({ CLAUDE_CODE_SUBAGENT_MODEL: 'custom-model' });

    const env = { ANTHROPIC_BASE_URL: 'https://acme.example' };
    const merged = profileFor('claude').sessionMeta({ customModelIds: ['m'], routingEnv: env, subagentModel: 'x' }) as Record<string, any>;
    expect(merged.claudeCode.options.env).toEqual({ ...env, CLAUDE_CODE_SUBAGENT_MODEL: 'x' });
    expect(merged.claudeCode.options.settings.env).toEqual({ ...env, CLAUDE_CODE_SUBAGENT_MODEL: 'x' });
    expect(merged.claudeCode.options.settings.apiKeyHelper).toBe('');
    expect(profileFor('codex').sessionMeta({ customModelIds: [], subagentModel: 'x' })).toBeUndefined();
    expect(profileFor('claude')).toMatchObject({ subagentModel: true });
    expect(profileFor('codex')).toMatchObject({ subagentModel: false });
  });

  it('Codex ignores the routing env (it is bonded to the process at startup)', () => {
    const meta = profileFor('codex').sessionMeta({ customModelIds: [], routingEnv: { A: 'b' } });
    expect(meta).toBeUndefined();
  });

  it('reports meta only when there is something to send', () => {
    expect(profileFor('claude').sessionMeta({ customModelIds: [], routingEnv: {} })).toBeUndefined();
    expect(profileFor('generic').sessionMeta({ customModelIds: ['x'], routingEnv: { A: 'b' } })).toBeUndefined();
  });

  it('only Claude reads its transcripts and nests tool calls', () => {
    expect(profileFor('claude')).toMatchObject({ transcriptStore: 'claude', nesting: 'claude-code' });
    expect(profileFor('codex')).toMatchObject({ transcriptStore: null, nesting: 'flat' });
    expect(profileFor('generic')).toMatchObject({ transcriptStore: null, nesting: 'flat' });
  });

  it('Claude and Codex fork at a message and accept custom models', () => {
    expect(profileFor('claude')).toMatchObject({ messageFork: true, customModels: true });
    expect(profileFor('codex')).toMatchObject({ messageFork: true, customModels: true });
    expect(profileFor('generic')).toMatchObject({ messageFork: false, customModels: false });
  });
});
