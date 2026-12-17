import * as vscode from 'vscode';

import { migrateAgents } from '../agents/AgentMigration';
import { inferAgentKind, resolveDefaultAgent, type AgentKind } from '../agents/AgentProfile';
import { providerApplies, codexExtraModelsEnv, providerLaunchEnv } from '../agents/ProviderRouting';
import { log } from '../utils/Logger';
import { readCustomModels, readModelProviders, type CustomModel } from './CustomModels';
import { providerAgentName, resolveApiKey, splitProviderAgent, type ModelProvider } from './ModelProviders';

export interface AgentConfigEntry {
  kind?: AgentKind;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  displayName?: string;
  /** Set on derived provider connections: they share the configured agent's runtime cache. */
  installName?: string;
}

export function getAgentConfigs(): Record<string, AgentConfigEntry> {
  return vscode.workspace.getConfiguration('vac').get<Record<string, AgentConfigEntry>>('agents', {});
}

/**
 * The launch config of an agent name. A derived connection name (`<agent>@<providerId>`, see
 * `ModelProviders.ts`) resolves to the configured agent plus the provider's routing env; it is
 * undefined once the provider is gone or no longer fits the agent.
 */
export function getAgentConfig(name: string): AgentConfigEntry | undefined {
  const configs = getAgentConfigs();
  const config = configs[name] ?? providerRoute(name, configs)?.config;
  if (!config) { return undefined; }
  const { base } = splitProviderAgent(name, candidate => !!configs[candidate]);
  if (inferAgentKind(base, configs[base]) !== 'codex') { return config; }
  const extra = codexExtraModelsEnv(agentCustomModels(name).map(model => model.modelId));
  if (Object.keys(extra).length === 0) { return config; }
  return { ...config, env: { ...(config.env ?? {}), ...extra } };
}

export function getAgentKind(name: string): AgentKind {
  const configs = getAgentConfigs();
  const { base } = splitProviderAgent(name, candidate => !!configs[candidate]);
  return inferAgentKind(base, configs[base]);
}

/** The configured agent a (possibly derived) connection name belongs to. */
export function baseAgentName(name: string): string {
  const configs = getAgentConfigs();
  return splitProviderAgent(name, candidate => !!configs[candidate]).base;
}

/**
 * The provider a derived connection name routes through. The id is matched **together with the
 * agent's protocol**, so a gateway configured once for Anthropic and once for OpenAI (same id)
 * resolves to the right entry. Undefined for a configured agent.
 */
export function providerOfAgent(name: string): ModelProvider | undefined {
  return providerRoute(name, getAgentConfigs())?.provider;
}

/** Providers whose protocol the agent speaks (`anthropic` → Claude, `openai` → Codex). */
export function providersForAgent(agentName: string): ModelProvider[] {
  const kind = getAgentKind(agentName);
  return readModelProviders().filter(provider => providerApplies(provider, kind));
}

export function agentForProvider(baseAgent: string, providerId: string): string {
  return providerAgentName(baseAgentName(baseAgent), providerId);
}

/** The custom models a connection injects: its provider's, or the "Agent default" group. */
export function agentCustomModels(name: string): CustomModel[] {
  const configs = getAgentConfigs();
  if (configs[name]) { return readCustomModels(); }
  return providerRoute(name, configs)?.provider.models ?? [];
}

function providerRoute(
  name: string,
  configs: Record<string, AgentConfigEntry>,
): { provider: ModelProvider; config: AgentConfigEntry } | undefined {
  const { base, providerId } = splitProviderAgent(name, candidate => !!configs[candidate]);
  const baseConfig = configs[base];
  if (!providerId || !baseConfig) { return undefined; }
  const kind = inferAgentKind(base, baseConfig);
  // 同一个 id 可能同时有 anthropic 与 openai 两份配置：按 agent 的协议挑那一份。
  const provider = readModelProviders().find(p => p.id === providerId && providerApplies(p, kind));
  if (!provider) { return undefined; }
  const baseEnv = { ...process.env, ...(baseConfig.env ?? {}) };
  const routing = providerLaunchEnv(kind, provider, resolveApiKey(provider, process.env), baseEnv);
  if (!routing) { return undefined; }
  return {
    provider,
    config: {
      ...baseConfig,
      kind,
      env: { ...(baseConfig.env ?? {}), ...routing },
      displayName: `${baseConfig.displayName || base} · ${provider.name}`,
      installName: base,
    },
  };
}

/** Configured agent names in the order the user wrote them (`vac.agents` object order). */
export function getAgentNames(): string[] {
  return Object.keys(getAgentConfigs());
}

/** The agent a sessionless panel connects to: `vac.defaultAgent`, else the first configured. */
export function primaryAgentName(): string | undefined {
  const preferred = vscode.workspace.getConfiguration('vac').get<string>('defaultAgent');
  return resolveDefaultAgent(getAgentNames(), preferred);
}

const MIGRATION_DISMISSED_KEY = 'vac.agentMigrationDismissed.v1';

/**
 * Offers to swap deprecated adapter packages in the user's own `vac.agents`
 * (the shipped default is already current). Each configured scope is rewritten in place.
 */
export async function offerAgentMigration(state: vscode.Memento): Promise<void> {
  if (state.get<boolean>(MIGRATION_DISMISSED_KEY)) { return; }
  const inspected = vscode.workspace.getConfiguration('vac').inspect<Record<string, AgentConfigEntry>>('agents');
  if (!inspected) { return; }
  const scopes: Array<[vscode.ConfigurationTarget, Record<string, AgentConfigEntry> | undefined]> = [
    [vscode.ConfigurationTarget.Global, inspected.globalValue],
    [vscode.ConfigurationTarget.Workspace, inspected.workspaceValue],
  ];
  const pending = scopes
    .map(([target, value]) => ({ target, result: value ? migrateAgents(value) : null }))
    .filter(p => p.result && p.result.changed.length > 0);
  if (pending.length === 0) { return; }

  const names = Array.from(new Set(pending.flatMap(p => p.result!.changed))).join(', ');
  const choice = await vscode.window.showInformationMessage(
    `VAC: ${names} uses an outdated ACP adapter configuration. Update it?`,
    'Update', 'Not now', "Don't ask again",
  );
  if (choice === "Don't ask again") { await state.update(MIGRATION_DISMISSED_KEY, true); return; }
  if (choice !== 'Update') { return; }
  for (const { target, result } of pending) {
    await vscode.workspace.getConfiguration('vac').update('agents', result!.agents, target);
  }
  log(`Agent config migrated: ${names}`);
}
