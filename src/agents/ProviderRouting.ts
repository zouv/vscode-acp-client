// 提供商路由（纯逻辑，禁 import vscode）：把一个 `ModelProvider` 变成派生连接的启动 env
// 与会话级 env。fork 不用改：
// · Claude：`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` 进进程 env（initialize 时的登录检查），
//   同一份 env 再经 `_meta.claudeCode.options.settings.env` 下发 —— 否则用户
//   `~/.claude/settings.json` 里的 env 会在进程 env 之后生效、把路由改回去。
// · Codex：codex-acp 启动时读 `CODEX_CONFIG`（JSON）与 `MODEL_PROVIDER`；app-server 只接受启动时
//   那个提供商的 thread，所以一个提供商一个进程。key 只放 `env_key` 指向的变量
//   （codex-acp 会把 `CODEX_CONFIG` 原文写进日志）。
import { providerEndpointFor, type ModelProvider } from '../config/ModelProviders';
import type { AgentKind } from './AgentProfile';

/** Placeholder token: Claude Code skips its own login check when one is set (the fork does the same). */
const CLAUDE_TOKEN_PLACEHOLDER = ' ';
export const CODEX_PROVIDER_KEY_ENV = 'VAC_PROVIDER_API_KEY';
export const CODEX_EXTRA_MODELS_ENV = 'CODEX_ACP_EXTRA_MODELS';
const CODEX_HEADER_ENV_PREFIX = 'VAC_PROVIDER_HEADER_';

export function providerApiFor(kind: AgentKind): ModelProvider['apiType'] | null {
  if (kind === 'claude') { return 'anthropic'; }
  if (kind === 'codex') { return 'openai'; }
  return null;
}

export function providerApplies(provider: ModelProvider, kind: AgentKind): boolean {
  return providerEndpoint(provider, kind) !== undefined;
}

/** The endpoint this provider serves for the agent's protocol; undefined = not supported. */
function providerEndpoint(provider: ModelProvider, kind: AgentKind): string | undefined {
  const api = providerApiFor(kind);
  return api ? providerEndpointFor(provider, api) : undefined;
}

/** The Claude Code routing env; also resets the other routes so the user's own key never reaches the gateway. */
export function claudeRoutingEnv(provider: ModelProvider, apiKey: string | undefined): Record<string, string> {
  const headers = Object.entries(provider.headers ?? {}).map(([name, value]) => `${name}: ${value}`).join('\n');
  return {
    ANTHROPIC_BASE_URL: providerEndpointFor(provider, 'anthropic') ?? provider.baseUrl,
    ANTHROPIC_AUTH_TOKEN: apiKey ?? CLAUDE_TOKEN_PLACEHOLDER,
    ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_OAUTH_TOKEN: '',
    CLAUDE_CODE_USE_BEDROCK: '0',
    CLAUDE_CODE_USE_VERTEX: '0',
    ...(headers ? { ANTHROPIC_CUSTOM_HEADERS: headers } : {}),
    ...(provider.env ?? {}),
  };
}

export function codexProviderId(provider: ModelProvider): string {
  return `vac-${provider.id}`;
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw) { return {}; }
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * The codex-acp launch env for `provider`. An existing `CODEX_CONFIG` (from the agent's own env)
 * is kept and only gains the provider entry; `model` starts on the provider's first model, because
 * the configured default would not exist on the gateway.
 */
export function codexProviderEnv(
  provider: ModelProvider,
  apiKey: string | undefined,
  baseEnv: NodeJS.ProcessEnv,
): Record<string, string> {
  const env: Record<string, string> = {};
  const envHeaders: Record<string, string> = {};
  Object.entries(provider.headers ?? {}).forEach(([name, value], index) => {
    const variable = `${CODEX_HEADER_ENV_PREFIX}${index}`;
    env[variable] = value;
    envHeaders[name] = variable;
  });
  const id = codexProviderId(provider);
  const existing = parseJsonObject(baseEnv.CODEX_CONFIG);
  const providers = existing.model_providers && typeof existing.model_providers === 'object' && !Array.isArray(existing.model_providers)
    ? existing.model_providers as Record<string, unknown>
    : {};
  const firstModel = provider.models[0]?.modelId;
  const config = {
    ...existing,
    ...(firstModel ? { model: firstModel } : {}),
    model_providers: {
      ...providers,
      [id]: {
        name: provider.name,
        base_url: providerEndpointFor(provider, 'openai') ?? provider.baseUrl,
        wire_api: 'responses',
        ...(apiKey ? { env_key: CODEX_PROVIDER_KEY_ENV } : {}),
        ...(Object.keys(envHeaders).length > 0 ? { env_http_headers: envHeaders } : {}),
      },
    },
  };
  return {
    ...env,
    ...(provider.env ?? {}),
    CODEX_CONFIG: JSON.stringify(config),
    MODEL_PROVIDER: id,
    ...(apiKey ? { [CODEX_PROVIDER_KEY_ENV]: apiKey } : {}),
  };
}

/** Env added to the derived connection's process; `null` when the agent kind cannot be routed. */
/** Client-supplied model ids for the adapter's model catalog, in the same shape as `_meta.extraModels`. */
export function codexExtraModelsEnv(modelIds: readonly string[]): Record<string, string> {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of modelIds) {
    const id = String(raw ?? '').trim();
    if (!id || id.includes('[') || id.includes(']') || seen.has(id)) { continue; }
    seen.add(id);
    ids.push(id);
    if (ids.length >= 64) { break; }
  }
  return ids.length > 0 ? { [CODEX_EXTRA_MODELS_ENV]: JSON.stringify(ids) } : {};
}

export function providerLaunchEnv(
  kind: AgentKind,
  provider: ModelProvider,
  apiKey: string | undefined,
  baseEnv: NodeJS.ProcessEnv,
): Record<string, string> | null {
  if (!providerApplies(provider, kind)) { return null; }
  return kind === 'claude' ? claudeRoutingEnv(provider, apiKey) : codexProviderEnv(provider, apiKey, baseEnv);
}

/** Env that must also travel with each session request (Claude only, see the header). */
export function providerSessionEnv(
  kind: AgentKind,
  provider: ModelProvider,
  apiKey: string | undefined,
): Record<string, string> | undefined {
  return kind === 'claude' && providerApplies(provider, kind) ? claudeRoutingEnv(provider, apiKey) : undefined;
}
