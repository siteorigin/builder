import { describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';
import {
  modelPickerRows,
  providerToActivate,
  routingDescription,
  type LocalListing,
  type ModelPickerRow
} from '../../src/renderer/src/lib/modelPicker';

const status = (id: ProviderStatus['id'], configured: boolean, models: ProviderStatus['models'] = []): ProviderStatus => ({
  id,
  label: { siteorigin: 'SiteOrigin AI', openai: 'OpenAI', anthropic: 'Anthropic', local: 'Local model' }[id],
  configured,
  source: configured ? 'stored' : null,
  storage: 'local-file',
  models
});
const OPENAI = [
  { id: 'gpt-a', label: 'GPT A', note: 'Recommended for most edits' },
  { id: 'gpt-b', label: 'GPT B' }
];
const ANTHROPIC = [{ id: 'claude-a', label: 'Claude A' }];
const ai = (provider: 'openai' | 'anthropic' | 'local', models: Partial<Record<'openai' | 'anthropic' | 'local', string>> = {}) => ({
  provider,
  models: { siteorigin: 'siteorigin-qwen4-35b-a3b', openai: 'gpt-a', anthropic: 'claude-a', local: '', ...models }
});
const shape = (rows: ModelPickerRow[]) =>
  rows.map((r) =>
    r.kind === 'routing'
      ? `${r.checked ? '✓' : ' '} ${r.label}`
      : r.kind === 'heading'
        ? `# ${r.label}`
        : r.kind === 'model'
          ? `${r.checked ? '✓' : ' '} ${r.provider}:${r.id ?? 'auto'} ${r.label}`
          : r.kind === 'setup'
            ? `${r.provider} [${r.action}]`
            : `${r.provider} (${r.label})`
  );

describe('the composer’s model menu (#954)', () => {
  it('lists every provider’s models under its name, with one tick on the next message’s model', () => {
    const rows = modelPickerRows(
      [status('openai', true, OPENAI), status('anthropic', true, ANTHROPIC), status('local', true)],
      ai('anthropic'),
      { state: 'listed', ok: true, models: ['first-model', 'second-model'], server: 'http://127.0.0.1:1234/v1' }
    );
    expect(shape(rows)).toEqual([
      '# OpenAI',
      '  openai:gpt-a GPT A',
      '  openai:gpt-b GPT B',
      '# Anthropic',
      '✓ anthropic:claude-a Claude A',
      '# Local model',
      '  local:auto Automatic',
      '  local:first-model first-model',
      '  local:second-model second-model'
    ]);
    expect(rows.filter((r) => r.kind === 'model' && r.checked)).toHaveLength(1);
    expect(rows.find((r) => r.kind === 'model' && r.id === 'gpt-a')).toMatchObject({ description: 'Recommended for most edits' });
  });

  it('lists the free SiteOrigin AI tier first, choosable with nothing set up, switching provider and model at once (#3865)', () => {
    const FREE = [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Qwen 4 35B-A3B' }];
    const rows = modelPickerRows(
      [status('openai', false, OPENAI), status('siteorigin', true, FREE), status('anthropic', true, ANTHROPIC), status('local', false)],
      ai('anthropic'),
      { state: 'loading' }
    );
    expect(shape(rows).slice(0, 3)).toEqual(['  Automatic', '# SiteOrigin AI', '  siteorigin:siteorigin-qwen4-35b-a3b Qwen 4 35B-A3B']);
    expect(rows.find((r) => r.kind === 'model' && r.provider === 'siteorigin')).toMatchObject({
      patch: { ai: { provider: 'siteorigin', models: { siteorigin: 'siteorigin-qwen4-35b-a3b' } } }
    });
  });

  it('switches the provider and its model in one change', () => {
    const rows = modelPickerRows([status('openai', true, OPENAI), status('anthropic', true, ANTHROPIC)], ai('anthropic'), {
      state: 'loading'
    });
    expect(rows.find((r) => r.kind === 'model' && r.id === 'gpt-b')).toMatchObject({
      patch: { ai: { provider: 'openai', models: { openai: 'gpt-b' } } }
    });
    expect(
      modelPickerRows([status('anthropic', true, ANTHROPIC)], ai('openai'), { state: 'loading' }).find((r) => r.kind === 'model')
    ).toMatchObject({ checked: false, patch: { ai: { provider: 'anthropic', models: { anthropic: 'claude-a' } } } });
  });

  it('keeps a provider with no key in the menu as one row that opens its setup', () => {
    const rows = modelPickerRows(
      [status('openai', true, OPENAI), status('anthropic', false, ANTHROPIC), status('local', false)],
      ai('openai'),
      { state: 'loading' }
    );
    expect(shape(rows).slice(3)).toEqual(['# Anthropic', 'anthropic [Add key]', '# Local model', 'local [Set up]']);
  });

  it('offers a model ID typed in Developer mode with the listed ones, ticked while it is in use', () => {
    const rows = modelPickerRows([status('openai', true, OPENAI)], ai('openai', { openai: 'gpt-custom' }), { state: 'loading' });
    expect(shape(rows)).toEqual(['# OpenAI', '  openai:gpt-a GPT A', '  openai:gpt-b GPT B', '✓ openai:gpt-custom gpt-custom']);
    expect(rows.at(-1)).toMatchObject({ description: 'Custom model ID' });
  });

  it('says the local server is being asked, and asks for setup when it does not answer or lists nothing', () => {
    const providers = [status('local', true)];
    expect(shape(modelPickerRows(providers, ai('local'), { state: 'loading' }))).toEqual([
      '# Local model',
      'local (Asking your local server for its models…)'
    ]);
    expect(shape(modelPickerRows(providers, ai('local'), { state: 'listed', ok: false, models: [] }))).toEqual([
      '# Local model',
      'local [Set up]'
    ]);
    expect(shape(modelPickerRows(providers, ai('local'), { state: 'listed', ok: true, models: [] }))).toEqual([
      '# Local model',
      'local [Set up]'
    ]);
    // A server that answered with an error is not offered, whatever models came with it.
    expect(shape(modelPickerRows(providers, ai('local'), { state: 'listed', ok: false, models: ['first-model'] }))).toEqual([
      '# Local model',
      'local [Set up]'
    ]);
  });

  it('ticks Automatic only when no local model is chosen, even when the server’s first model is the one named', () => {
    const listed: LocalListing = { state: 'listed', ok: true, models: ['first-model'], server: 'http://127.0.0.1:1234/v1/' };
    expect(shape(modelPickerRows([status('local', true)], ai('local'), listed))).toEqual([
      '# Local model',
      '✓ local:auto Automatic',
      '  local:first-model first-model'
    ]);
    expect(shape(modelPickerRows([status('local', true)], ai('local', { local: 'first-model' }), listed))).toEqual([
      '# Local model',
      '  local:auto Automatic',
      '✓ local:first-model first-model'
    ]);
    // Nothing local is ticked while another provider takes the next message.
    expect(shape(modelPickerRows([status('local', true)], ai('openai'), listed))).toEqual([
      '# Local model',
      '  local:auto Automatic',
      '  local:first-model first-model'
    ]);
  });

  it('saves a local choice for the server that listed it, and Automatic as no choice', () => {
    const rows = modelPickerRows([status('local', true)], ai('openai'), {
      state: 'listed',
      ok: true,
      models: ['first-model'],
      server: 'http://127.0.0.1:1234/v1/'
    });
    expect(rows.find((r) => r.kind === 'model' && r.id === 'first-model')).toMatchObject({
      patch: { ai: { provider: 'local', local: { modelsByServer: { 'http://127.0.0.1:1234/v1': 'first-model' } } } }
    });
    expect(rows.find((r) => r.kind === 'model' && r.id === null)).toMatchObject({
      patch: { ai: { provider: 'local', local: { modelsByServer: { 'http://127.0.0.1:1234/v1': '' } } } }
    });
  });

  it('offers no model from a list another server gave, once the saved server has changed', () => {
    const rows = modelPickerRows(
      [status('local', true)],
      { ...ai('openai'), local: { baseURL: 'http://127.0.0.1:5678/v1' } },
      { state: 'listed', ok: true, models: ['first-model'], server: 'http://127.0.0.1:1234/v1' }
    );
    expect(shape(rows)).toEqual(['# Local model', 'local (Asking your local server for its models…)']);
    // The same server written another way is the same server.
    for (const [saved, listed] of [
      ['http://127.0.0.1:1234/v1/', 'http://127.0.0.1:1234/v1'],
      ['http://127.0.0.1:1234/v1', 'http://127.0.0.1:1234/v1/']
    ]) {
      const same = modelPickerRows(
        [status('local', true)],
        { ...ai('openai'), local: { baseURL: saved } },
        { state: 'listed', ok: true, models: ['first-model'], server: listed }
      );
      expect(shape(same)).toEqual(['# Local model', '  local:auto Automatic', '  local:first-model first-model']);
    }
  });

  it('keeps a chosen local model the server no longer lists, so the tick is not lost', () => {
    const rows = modelPickerRows([status('local', true)], ai('local', { local: 'gone-model' }), {
      state: 'listed',
      ok: true,
      models: ['first-model']
    });
    expect(shape(rows)).toEqual([
      '# Local model',
      '  local:auto Automatic',
      '  local:first-model first-model',
      '✓ local:gone-model gone-model'
    ]);
  });
});

describe('a local server on another machine in the model menu (#2251)', () => {
  it('is named as that remote server, while it is asked and once it lists its models', () => {
    const remote = { ...ai('local'), local: { baseURL: 'http://10.0.0.5:8080/v1' } };
    expect(shape(modelPickerRows([status('local', true)], remote, { state: 'loading' }))).toEqual([
      '# Remote server (10.0.0.5:8080)',
      'local (Asking the server at 10.0.0.5:8080 for its models…)'
    ]);
    const listed = modelPickerRows([status('local', true)], remote, {
      state: 'listed',
      ok: true,
      models: ['llama-3.3-70b-cloud'],
      server: 'http://10.0.0.5:8080/v1'
    });
    expect(shape(listed)).toEqual([
      '# Remote server (10.0.0.5:8080)',
      '✓ local:auto Automatic',
      '  local:llama-3.3-70b-cloud llama-3.3-70b-cloud'
    ]);
    expect(shape(modelPickerRows([status('local', false)], remote, { state: 'loading' }))).toEqual([
      '# Remote server (10.0.0.5:8080)',
      'local [Set up]'
    ]);
    // A server on this computer keeps its name.
    expect(
      shape(
        modelPickerRows([status('local', true)], { ...ai('local'), local: { baseURL: 'http://127.0.0.1:8080/v1' } }, { state: 'loading' })
      )
    ).toEqual(['# Local model', 'local (Asking your local server for its models…)']);
  });
});

describe('the provider a setup in Settings switches Chat to (#1855)', () => {
  it('switches only away from a provider in use that is not set up, and only to one that is', () => {
    expect(providerToActivate([status('openai', false), status('anthropic', true), status('local', true)], 'openai', 'anthropic')).toBe(
      'anthropic'
    );
    expect(providerToActivate([status('openai', false), status('anthropic', false), status('local', true)], 'openai', 'local')).toBe(
      'local'
    );
    // A provider in use that is set up stays in use: setting another up is not choosing it.
    expect(
      providerToActivate([status('openai', true), status('anthropic', true), status('local', true)], 'openai', 'anthropic')
    ).toBeNull();
    // The one set up is not ready after all (its save was refused), or it is already the one in use.
    expect(
      providerToActivate([status('openai', false), status('anthropic', false), status('local', true)], 'openai', 'anthropic')
    ).toBeNull();
    expect(providerToActivate([status('openai', true), status('anthropic', false), status('local', true)], 'openai', 'openai')).toBeNull();
    // Any provider in use that is set up holds, not only OpenAI; with none chosen, the one set up is taken.
    expect(
      providerToActivate([status('openai', false), status('anthropic', true), status('local', true)], 'anthropic', 'local')
    ).toBeNull();
    expect(providerToActivate([status('openai', false), status('anthropic', true), status('local', true)], null, 'anthropic')).toBe(
      'anthropic'
    );
    // Before the statuses load, nothing is known to be set up.
    expect(providerToActivate([], 'openai', 'anthropic')).toBeNull();
  });
});

describe('Automatic routing in the model menu (#3866)', () => {
  const FREE = [{ id: 'siteorigin-qwen4-35b-a3b', label: 'Qwen 4 35B-A3B' }];
  const providers = [status('siteorigin', true, FREE), status('openai', true, OPENAI), status('anthropic', false, ANTHROPIC)];

  it('offers Automatic first, ticked for a chat that routes, and then no one model', () => {
    const fixed = modelPickerRows(providers, { ...ai('openai'), frontier: 'openai' }, { state: 'loading' });
    expect(shape(fixed).slice(0, 2)).toEqual(['  Automatic', '# SiteOrigin AI']);
    expect(shape(fixed)).toContain('✓ openai:gpt-a GPT A');
    // A routed chat reads as the free tier, which must not be ticked as its model.
    const routed = modelPickerRows(
      providers,
      { ...ai('openai'), provider: 'siteorigin' as const, frontier: 'openai' },
      { state: 'loading' },
      true
    );
    expect(shape(routed)[0]).toBe('✓ Automatic');
    expect(routed.filter((r) => r.kind === 'model' && r.checked)).toHaveLength(0);
  });

  it('is not offered without the free tier, which routing always has to send to', () => {
    expect(modelPickerRows([status('openai', true, OPENAI)], ai('openai'), { state: 'loading' }).some((r) => r.kind === 'routing')).toBe(
      false
    );
  });

  it('names the frontier model routing may use, once its provider has a key', () => {
    expect(routingDescription(providers, { ...ai('openai', { openai: 'gpt-b' }), frontier: 'openai' })).toBe(
      'Free models for routine edits, GPT B for bigger or failing ones'
    );
    // Anthropic has no key: routing will not use it, and says where to choose one.
    expect(routingDescription(providers, { ...ai('openai'), frontier: 'anthropic' })).toBe(
      'Free models for every request. Choose a frontier model in Settings for bigger work'
    );
    expect(routingDescription(providers, { ...ai('openai'), frontier: null })).toBe(
      'Free models for every request. Choose a frontier model in Settings for bigger work'
    );
  });
});
