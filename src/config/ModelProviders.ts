// 按提供商分组的自定义模型（`vac.modelProviders`，只存在跨 IDE 全局配置 `~/.vac/config.json`）。
// 纯逻辑（禁 import vscode）：类型、规整、派生连接名与草稿页复合模型值的编解码、key 解析。
//
// 一个提供商 = 一条**派生连接**：连接键编码成 agent 名 `<agent>@<providerId>`，于是会话、历史、
// 恢复快照这些按 agent 名索引的机制原样工作，提供商在会话创建时就锁定了。
// `vac.customModels` 仍是「Agent default」那一组（沿用 agent 自己的路由），不在这里。
import { normalizeCustomModels, type CustomModel } from './CustomModelList';

export type ProviderApiType = 'anthropic' | 'openai';

export interface ModelProvider {
  /** 稳定 id：派生连接名、草稿页复合值都用它。 */
  id: string;
  name: string;
  /** anthropic → Claude；openai（Responses API）→ Codex。 */
  apiType: ProviderApiType;
  baseUrl: string;
  /**
   * [CUSTOM- Extra endpoint for the **other** protocol, so one gateway can serve Claude and
   * Codex from a single entry (one key, one model list). The protocol that matches `apiType`
   * uses `baseUrl`; `providerEndpointFor` resolves which URL applies.
   */
  anthropicBaseUrl?: string;
  openaiBaseUrl?: string;
  /** 明文 key；与 `apiKeyEnv` 同时给时以它为准。 */
  apiKey?: string;
  /** 从 VS Code 进程环境变量里取 key 的变量名。 */
  apiKeyEnv?: string;
  headers?: Record<string, string>;
  /** 额外注入 agent 进程的环境变量（如 `ANTHROPIC_DEFAULT_HAIKU_MODEL`）。 */
  env?: Record<string, string>;
  models: CustomModel[];
}

export const MODEL_PROVIDERS_KEY = 'vac.modelProviders';
export const PROVIDER_ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PROVIDER_VALUE_PREFIX = 'vac-provider:';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function stringMap(raw: unknown, keyPattern?: RegExp): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { return undefined; }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const name = key.trim();
    if (!name || typeof value !== 'string' || (keyPattern && !keyPattern.test(name))) { continue; }
    out[name] = value.trim();
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalise the raw `vac.modelProviders` value: drop entries without a valid id, apiType or
 * http(s) base URL; trim strings; normalise the models like `vac.customModels`. Entries without
 * models are kept so the settings editor round-trips them.
 *
 * [CUSTOM- Uniqueness is per **id + apiType**, not per id: one gateway usually speaks both
 * protocols (an Anthropic-compatible and an OpenAI-compatible endpoint), and an agent kind only
 * ever uses the one that matches it. Two entries with the same id and the same protocol are
 * still duplicates — the first wins.
 */
export function normalizeModelProviders(raw: unknown): ModelProvider[] {
  const out: ModelProvider[] = [];
  const seen = new Set<string>();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object') { continue; }
    const entry = item as Record<string, unknown>;
    const id = text(entry.id);
    const apiType = entry.apiType === 'anthropic' || entry.apiType === 'openai' ? entry.apiType : null;
    const baseUrl = text(entry.baseUrl);
    const key = `${id}|${apiType}`;
    if (!PROVIDER_ID_PATTERN.test(id) || seen.has(key) || !apiType || !isHttpUrl(baseUrl)) { continue; }
    seen.add(key);
    const apiKey = text(entry.apiKey);
    const apiKeyEnv = text(entry.apiKeyEnv);
    const anthropicBaseUrl = text(entry.anthropicBaseUrl);
    const openaiBaseUrl = text(entry.openaiBaseUrl);
    const headers = stringMap(entry.headers);
    const env = stringMap(entry.env, ENV_NAME_PATTERN);
    out.push({
      id,
      name: text(entry.name) || id,
      apiType,
      baseUrl,
      ...(isHttpUrl(anthropicBaseUrl) ? { anthropicBaseUrl } : {}),
      ...(isHttpUrl(openaiBaseUrl) ? { openaiBaseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(ENV_NAME_PATTERN.test(apiKeyEnv) ? { apiKeyEnv } : {}),
      ...(headers ? { headers } : {}),
      ...(env ? { env } : {}),
      models: normalizeCustomModels(entry.models),
    });
  }
  return out;
}

/**
 * [CUSTOM- The base URL this provider uses for `api`: its own protocol-specific override when
 * set, else the primary `baseUrl` when the protocol matches. Undefined = the provider does not
 * serve that protocol.
 */
export function providerEndpointFor(provider: ModelProvider, api: ProviderApiType): string | undefined {
  const override = api === 'anthropic' ? provider.anthropicBaseUrl : provider.openaiBaseUrl;
  if (override) { return override; }
  return provider.apiType === api ? provider.baseUrl : undefined;
}

export function providerSignature(provider: ModelProvider | undefined): string {
  return JSON.stringify(provider ?? null);
}

/** The key the provider authenticates with: the plain value, else the named environment variable. */
export function resolveApiKey(provider: ModelProvider, env: NodeJS.ProcessEnv): string | undefined {
  if (provider.apiKey) { return provider.apiKey; }
  const value = provider.apiKeyEnv ? env[provider.apiKeyEnv] : undefined;
  return value && value.trim() ? value.trim() : undefined;
}

export type ApiKeyStatus = 'plain' | 'env' | 'env-missing' | 'none';

export function apiKeyStatus(provider: ModelProvider, env: NodeJS.ProcessEnv): ApiKeyStatus {
  if (provider.apiKey) { return 'plain'; }
  if (!provider.apiKeyEnv) { return 'none'; }
  return resolveApiKey(provider, env) ? 'env' : 'env-missing';
}

// --- Derived connection names ------------------------------------------------

export function providerAgentName(baseAgent: string, providerId: string): string {
  return `${baseAgent}@${providerId}`;
}

/**
 * Split a connection name into its configured agent and provider id. A name that is itself
 * a configured agent is never split (agent names may contain `@`).
 */
export function splitProviderAgent(
  name: string,
  isConfiguredAgent: (candidate: string) => boolean,
): { base: string; providerId?: string } {
  if (isConfiguredAgent(name)) { return { base: name }; }
  const at = name.lastIndexOf('@');
  if (at <= 0) { return { base: name }; }
  const base = name.slice(0, at);
  const providerId = name.slice(at + 1);
  if (!PROVIDER_ID_PATTERN.test(providerId) || !isConfiguredAgent(base)) { return { base: name }; }
  return { base, providerId };
}

// --- Draft-page model values -------------------------------------------------

/** The model value a draft offers for a provider's model: it names the provider as well. */
export function encodeProviderModel(providerId: string, modelId: string): string {
  return `${PROVIDER_VALUE_PREFIX}${providerId}:${modelId}`;
}

export function decodeProviderModel(value: string): { providerId: string; modelId: string } | null {
  if (!value.startsWith(PROVIDER_VALUE_PREFIX)) { return null; }
  const rest = value.slice(PROVIDER_VALUE_PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon <= 0) { return null; }
  const providerId = rest.slice(0, colon);
  const modelId = rest.slice(colon + 1);
  return PROVIDER_ID_PATTERN.test(providerId) && modelId ? { providerId, modelId } : null;
}
