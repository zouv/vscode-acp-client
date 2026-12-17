import { describe, expect, it } from 'vitest';

import type { ModelProvider } from '../config/ModelProviders';
import {
  CODEX_EXTRA_MODELS_ENV, CODEX_PROVIDER_KEY_ENV, claudeRoutingEnv, codexExtraModelsEnv, codexProviderEnv, codexProviderId,
  providerApplies, providerApiFor, providerLaunchEnv, providerSessionEnv,
} from './ProviderRouting';

const provider = (over: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'acme',
  name: 'Acme',
  apiType: 'anthropic',
  baseUrl: 'https://acme.example/anthropic',
  apiKey: 'sk-plain',
  models: [{ modelId: 'acme-large', name: 'Acme Large' }],
  ...over,
});

describe('providerApplies', () => {
  it('routes anthropic providers to Claude and openai ones to Codex', () => {
    expect(providerApiFor('claude')).toBe('anthropic');
    expect(providerApiFor('codex')).toBe('openai');
    expect(providerApiFor('generic')).toBeNull();
    expect(providerApplies(provider(), 'claude')).toBe(true);
    expect(providerApplies(provider(), 'codex')).toBe(false);
    expect(providerApplies(provider({ apiType: 'openai' }), 'codex')).toBe(true);
    expect(providerApplies(provider(), 'generic')).toBe(false);
  });
});

describe('dual-endpoint providers', () => {
  const dual = provider({
    apiType: 'anthropic',
    baseUrl: 'https://gw.example/anthropic',
    openaiBaseUrl: 'https://gw.example/v1',
    apiKey: 'k',
  });

  it('serves both agent kinds with their own endpoint', () => {
    expect(providerApplies(dual, 'claude')).toBe(true);
    expect(providerApplies(dual, 'codex')).toBe(true);
    expect(claudeRoutingEnv(dual, 'k').ANTHROPIC_BASE_URL).toBe('https://gw.example/anthropic');
    const config = JSON.parse(codexProviderEnv(dual, 'k', {}).CODEX_CONFIG) as Record<string, any>;
    expect(config.model_providers[codexProviderId(dual)].base_url).toBe('https://gw.example/v1');
  });

  it('still refuses a kind with no endpoint at all', () => {
    const anthropicOnly = provider({ apiType: 'anthropic' });
    expect(providerApplies(anthropicOnly, 'codex')).toBe(false);
    expect(providerApplies(provider({ apiType: 'openai' }), 'claude')).toBe(false);
  });
});

describe('claudeRoutingEnv', () => {
  it('points the CLI at the provider and resets the other routes', () => {
    const env = claudeRoutingEnv(provider(), 'sk-plain');
    expect(env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://acme.example/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'sk-plain',
      ANTHROPIC_API_KEY: '',
      CLAUDE_CODE_OAUTH_TOKEN: '',
      CLAUDE_CODE_USE_BEDROCK: '0',
      CLAUDE_CODE_USE_VERTEX: '0',
    });
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined();
  });

  it('uses a placeholder token when there is no key, so the CLI skips its own login', () => {
    expect(claudeRoutingEnv(provider(), undefined).ANTHROPIC_AUTH_TOKEN).toBe(' ');
  });

  it('forwards custom headers and extra env', () => {
    const env = claudeRoutingEnv(provider({
      headers: { 'X-Key': 'v' },
      env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'acme-small' },
    }), 'k');
    expect(env.ANTHROPIC_CUSTOM_HEADERS).toBe('X-Key: v');
    expect(env.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('acme-small');
  });
});

describe('codexProviderEnv', () => {
  it('registers a model_providers entry and starts on the provider model', () => {
    const env = codexProviderEnv(provider({ apiType: 'openai' }), 'sk-plain', {});
    expect(env.MODEL_PROVIDER).toBe(codexProviderId(provider()));
    expect(env[CODEX_PROVIDER_KEY_ENV]).toBe('sk-plain');
    const config = JSON.parse(env.CODEX_CONFIG) as Record<string, any>;
    expect(config.model).toBe('acme-large');
    expect(config.model_providers[codexProviderId(provider())]).toMatchObject({
      base_url: 'https://acme.example/anthropic',
      wire_api: 'responses',
      env_key: CODEX_PROVIDER_KEY_ENV,
    });
  });

  it('never puts the key itself into CODEX_CONFIG', () => {
    const env = codexProviderEnv(provider({ apiType: 'openai' }), 'sk-secret', {});
    expect(env.CODEX_CONFIG).not.toContain('sk-secret');
  });

  it('merges an existing CODEX_CONFIG instead of dropping it', () => {
    const baseEnv = { CODEX_CONFIG: JSON.stringify({ model_providers: { other: { name: 'Other' } }, model: 'oi' }) };
    const env = codexProviderEnv(provider({ apiType: 'openai' }), undefined, baseEnv);
    const config = JSON.parse(env.CODEX_CONFIG) as Record<string, any>;
    expect(config.model_providers.other).toEqual({ name: 'Other' });
    expect(config.model_providers[codexProviderId(provider())]).toBeDefined();
    expect(env[CODEX_PROVIDER_KEY_ENV]).toBeUndefined();
  });

  it('survives a malformed CODEX_CONFIG', () => {
    const env = codexProviderEnv(provider({ apiType: 'openai' }), undefined, { CODEX_CONFIG: '{not json' });
    expect(() => JSON.parse(env.CODEX_CONFIG)).not.toThrow();
  });

  it('passes headers through env_http_headers', () => {
    const env = codexProviderEnv(provider({ apiType: 'openai', headers: { 'X-Key': 'v' } }), 'k', {});
    const config = JSON.parse(env.CODEX_CONFIG) as Record<string, any>;
    expect(config.model_providers[codexProviderId(provider())].env_http_headers).toEqual({ 'X-Key': 'VAC_PROVIDER_HEADER_0' });
    expect(env.VAC_PROVIDER_HEADER_0).toBe('v');
  });
});

describe('providerLaunchEnv / providerSessionEnv', () => {
  it('returns null when the provider does not fit the agent', () => {
    expect(providerLaunchEnv('codex', provider(), 'k', {})).toBeNull();
    expect(providerLaunchEnv('generic', provider(), 'k', {})).toBeNull();
    expect(providerLaunchEnv('claude', provider(), 'k', {})?.ANTHROPIC_BASE_URL).toBe('https://acme.example/anthropic');
  });

  it('sends the routing env with Claude sessions only', () => {
    expect(providerSessionEnv('claude', provider(), 'k')?.ANTHROPIC_AUTH_TOKEN).toBe('k');
    expect(providerSessionEnv('codex', provider({ apiType: 'openai' }), 'k')).toBeUndefined();
    expect(providerSessionEnv('claude', provider({ apiType: 'openai' }), 'k')).toBeUndefined();
  });

  it('passes trimmed, deduped client model ids to the Codex adapter', () => {
    expect(codexExtraModelsEnv([])).toEqual({});
    expect(codexExtraModelsEnv([' ', 'model-a[1m]', 'model-b', 'model-b'])).toEqual({
      [CODEX_EXTRA_MODELS_ENV]: JSON.stringify(['model-b']),
    });
  });
});
