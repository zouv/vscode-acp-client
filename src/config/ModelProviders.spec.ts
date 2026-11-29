import { describe, expect, it } from 'vitest';

import {
  apiKeyStatus, decodeProviderModel, encodeProviderModel, normalizeModelProviders, providerAgentName,
  providerEndpointFor, resolveApiKey, splitProviderAgent, type ModelProvider,
} from './ModelProviders';

const provider = (over: Partial<ModelProvider> = {}): ModelProvider => ({
  id: 'acme',
  name: 'Acme',
  apiType: 'anthropic',
  baseUrl: 'https://acme.example/anthropic',
  apiKey: 'sk-plain',
  models: [{ modelId: 'acme-large', name: 'Acme Large' }],
  ...over,
});

describe('normalizeModelProviders', () => {
  it('keeps usable entries and trims strings', () => {
    const out = normalizeModelProviders([
      { id: '  acme  ', name: ' Acme ', apiType: 'anthropic', baseUrl: ' https://acme.example ', models: [{ modelId: ' m1 ', name: '' }] },
    ]);
    expect(out).toEqual([{
      id: 'acme',
      name: 'Acme',
      apiType: 'anthropic',
      baseUrl: 'https://acme.example',
      models: [{ modelId: 'm1', name: 'm1', description: undefined }],
    }]);
  });

  it('drops entries without a usable id, api type or http(s) base URL', () => {
    const out = normalizeModelProviders([
      { id: '', apiType: 'anthropic', baseUrl: 'https://a.example' },
      { id: 'has space', apiType: 'anthropic', baseUrl: 'https://a.example' },
      { id: 'noapi', apiType: 'grpc', baseUrl: 'https://a.example' },
      { id: 'nourl', apiType: 'anthropic', baseUrl: 'file:///etc/passwd' },
      { id: 'relative', apiType: 'anthropic', baseUrl: 'api.example.com' },
      null,
      'nope',
    ]);
    expect(out).toEqual([]);
  });

  it('keeps the first of duplicate ids and falls the name back to the id', () => {
    const out = normalizeModelProviders([
      { id: 'dup', apiType: 'openai', baseUrl: 'https://first.example' },
      { id: 'dup', apiType: 'openai', baseUrl: 'https://second.example' },
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].baseUrl).toBe('https://first.example');
    expect(out[0].name).toBe('dup');
  });

  it('lets one id carry both protocols (same gateway, two endpoints)', () => {
    const out = normalizeModelProviders([
      { id: 'gw', apiType: 'anthropic', baseUrl: 'https://gw.example/anthropic', apiKey: 'k' },
      { id: 'gw', apiType: 'openai', baseUrl: 'https://gw.example/v1', apiKey: 'k' },
    ]);
    expect(out.map(p => p.apiType)).toEqual(['anthropic', 'openai']);
    expect(out.map(p => p.baseUrl)).toEqual(['https://gw.example/anthropic', 'https://gw.example/v1']);
  });

  it('normalises keys, headers and env names; ignores junk', () => {
    const out = normalizeModelProviders([{
      id: 'x', apiType: 'openai', baseUrl: 'https://x.example',
      apiKey: '  sk-1  ', apiKeyEnv: ' NOT A NAME ',
      headers: { ' X-Key ': ' v ', bad: 3 },
      env: { GOOD: '1', 'bad name': '2' },
    }]);
    expect(out[0].apiKey).toBe('sk-1');
    expect(out[0].apiKeyEnv).toBeUndefined();
    expect(out[0].headers).toEqual({ 'X-Key': 'v' });
    expect(out[0].env).toEqual({ GOOD: '1' });
  });

  it('keeps the optional per-protocol endpoints and drops malformed ones', () => {
    const out = normalizeModelProviders([{
      id: 'gw', apiType: 'anthropic', baseUrl: 'https://gw.example/anthropic',
      anthropicBaseUrl: ' not-a-url ', openaiBaseUrl: ' https://gw.example/v1 ',
    }]);
    expect(out[0].openaiBaseUrl).toBe('https://gw.example/v1');
    expect(out[0].anthropicBaseUrl).toBeUndefined();
  });

  it('resolves the endpoint each protocol uses', () => {
    const dual = provider({
      apiType: 'anthropic', baseUrl: 'https://gw.example/anthropic',
      openaiBaseUrl: 'https://gw.example/v1',
    });
    expect(providerEndpointFor(dual, 'anthropic')).toBe('https://gw.example/anthropic');
    expect(providerEndpointFor(dual, 'openai')).toBe('https://gw.example/v1');
    // One protocol only: the other resolves to nothing, so the provider does not apply there.
    expect(providerEndpointFor(provider({ apiType: 'anthropic' }), 'openai')).toBeUndefined();
    // An override for the primary protocol wins over baseUrl.
    const overridden = provider({ apiType: 'openai', baseUrl: 'https://x.example', openaiBaseUrl: 'https://y.example' });
    expect(providerEndpointFor(overridden, 'openai')).toBe('https://y.example');
  });

  it('keeps a provider with no models so the editor can round-trip it', () => {
    const out = normalizeModelProviders([{ id: 'x', apiType: 'anthropic', baseUrl: 'https://x.example', models: [] }]);
    expect(out[0].models).toEqual([]);
  });

  it('returns an empty list for non-arrays', () => {
    expect(normalizeModelProviders(undefined)).toEqual([]);
    expect(normalizeModelProviders({ id: 'x' })).toEqual([]);
  });
});

describe('api keys', () => {
  it('prefers the plain key over the environment variable', () => {
    const p = provider({ apiKey: 'sk-plain', apiKeyEnv: 'ACME_KEY' });
    expect(resolveApiKey(p, { ACME_KEY: 'sk-env' })).toBe('sk-plain');
    expect(apiKeyStatus(p, { ACME_KEY: 'sk-env' })).toBe('plain');
  });

  it('reads the named variable when there is no plain key', () => {
    const p = provider({ apiKey: undefined, apiKeyEnv: 'ACME_KEY' });
    expect(resolveApiKey(p, { ACME_KEY: '  sk-env  ' })).toBe('sk-env');
    expect(apiKeyStatus(p, { ACME_KEY: 'sk-env' })).toBe('env');
  });

  it('reports a missing variable instead of inventing a key', () => {
    const p = provider({ apiKey: undefined, apiKeyEnv: 'ACME_KEY' });
    expect(resolveApiKey(p, {})).toBeUndefined();
    expect(resolveApiKey(p, { ACME_KEY: '   ' })).toBeUndefined();
    expect(apiKeyStatus(p, {})).toBe('env-missing');
  });

  it('reports no key when neither is configured', () => {
    expect(apiKeyStatus(provider({ apiKey: undefined }), {})).toBe('none');
  });
});

describe('derived connection names', () => {
  const configured = new Set(['Claude Code', 'Codex CLI', 'Team@work']);

  it('splits a derived name back into its agent and provider', () => {
    expect(providerAgentName('Claude Code', 'acme')).toBe('Claude Code@acme');
    expect(splitProviderAgent('Claude Code@acme', n => configured.has(n)))
      .toEqual({ base: 'Claude Code', providerId: 'acme' });
  });

  it('never splits a name that is itself a configured agent', () => {
    expect(splitProviderAgent('Team@work', n => configured.has(n))).toEqual({ base: 'Team@work' });
  });

  it('leaves unknown agents and providers with an invalid id alone', () => {
    expect(splitProviderAgent('Nobody@acme', n => configured.has(n))).toEqual({ base: 'Nobody@acme' });
    expect(splitProviderAgent('Claude Code@bad id', n => configured.has(n))).toEqual({ base: 'Claude Code@bad id' });
    expect(splitProviderAgent('@acme', n => configured.has(n))).toEqual({ base: '@acme' });
  });
});

describe('draft provider model values', () => {
  it('round-trips a provider model', () => {
    const value = encodeProviderModel('acme', 'acme-large');
    expect(value).toBe('vac-provider:acme:acme-large');
    expect(decodeProviderModel(value)).toEqual({ providerId: 'acme', modelId: 'acme-large' });
  });

  it('keeps the model id whole when it contains a colon', () => {
    expect(decodeProviderModel(encodeProviderModel('acme', 'vendor:model:v2')))
      .toEqual({ providerId: 'acme', modelId: 'vendor:model:v2' });
  });

  it('ignores plain model ids and malformed values', () => {
    expect(decodeProviderModel('claude-opus-5')).toBeNull();
    expect(decodeProviderModel('vac-provider:acme')).toBeNull();
    expect(decodeProviderModel('vac-provider::m')).toBeNull();
    expect(decodeProviderModel('vac-provider:acme:')).toBeNull();
  });
});
