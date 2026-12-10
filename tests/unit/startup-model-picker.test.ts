import { describe, expect, it } from 'vitest';
import type { AppSettings, ProviderStatus } from '@shared/api';
import { SITEORIGIN_AI_MODEL } from '@shared/siteorigin-ai';
import { readStartupModelChoice, type StartupChatModel } from '@shared/startup-chat';
import {
  pinnedChoice,
  sameChoice,
  sendChoice,
  startupPickerRows,
  startupReadiness,
  startupTarget,
  startupTargetText,
  type StartupPickerRow
} from '../../src/renderer/src/lib/startup-model-picker';

const status = (id: ProviderStatus['id'], configured: boolean, extra: Partial<ProviderStatus> = {}): ProviderStatus => ({
  id,
  label: { siteorigin: 'SiteOrigin AI', openai: 'OpenAI', anthropic: 'Anthropic', local: 'Local model' }[id],
  configured,
  source: configured ? 'stored' : null,
  storage: 'local-file',
  models:
    id === 'openai'
      ? [
          { id: 'gpt-a', label: 'GPT A' },
          { id: 'gpt-b', label: 'GPT B' }
        ]
      : id === 'anthropic'
        ? [{ id: 'claude-a', label: 'Claude A' }]
        : id === 'siteorigin'
          ? [{ id: SITEORIGIN_AI_MODEL.id, label: 'SiteOrigin AI' }]
          : [],
  ...extra
});
const LOCAL_URL = 'http://127.0.0.1:1234/v1';
const ai = (over: Partial<AppSettings['ai']> = {}): AppSettings['ai'] =>
  ({
    enabled: true,
    provider: 'openai',
    models: { siteorigin: SITEORIGIN_AI_MODEL.id, openai: 'gpt-a', anthropic: 'claude-a', local: '' },
    local: { baseURL: LOCAL_URL, allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} },
    routing: 'fixed',
    frontier: null,
    sendOnEnter: true,
    setupAcknowledged: true,
    ...over
  }) as AppSettings['ai'];
const READY = { state: 'ready' as const, model: 'tiny' };
const NONE = { state: 'unavailable' as const };
const WARMING = { state: 'warming' as const };
const ALL = [status('siteorigin', true), status('openai', true), status('anthropic', false), status('local', true)];

const shape = (rows: StartupPickerRow[]) =>
  rows.map((r) =>
    r.kind === 'heading'
      ? `# ${r.label}`
      : r.kind === 'setup'
        ? `${r.provider} [${r.action}]`
        : r.kind === 'info'
          ? `${r.provider} (${r.label})`
          : r.kind === 'model'
            ? `${r.checked ? '✓' : ' '} ${r.provider}:${r.id ?? 'auto'}`
            : `${r.checked ? '✓' : ' '} ${r.kind}${r.kind === 'bundled' && !r.ready ? ' (getting ready)' : ''}`
  );

describe('the design finder’s model (#5339)', () => {
  it('goes, by default, to the on-device model while it is ready, else to what Settings choose', () => {
    expect(startupTarget(undefined, ai(), READY)).toEqual({ kind: 'bundled' });
    expect(startupTarget(undefined, ai(), WARMING)).toEqual({ kind: 'model', provider: 'openai', id: 'gpt-a' });
    expect(startupTarget(undefined, ai({ routing: 'automatic' }), NONE)).toEqual({ kind: 'routed' });
    expect(
      startupTarget(undefined, ai({ provider: 'local', local: { ...ai().local, modelsByServer: { [LOCAL_URL]: 'qwen' } } }), NONE)
    ).toEqual({ kind: 'model', provider: 'local', id: 'qwen', localServer: LOCAL_URL });
    // A choice of its own wins over both.
    expect(startupTarget({ provider: 'anthropic', model: 'claude-a' }, ai(), READY)).toEqual({
      kind: 'model',
      provider: 'anthropic',
      id: 'claude-a',
      localServer: undefined
    });
  });

  it('says whether the target can take a message: ready, getting ready, to set up, or a local server that failed', () => {
    const t = (choice: Parameters<typeof startupTarget>[0], a = ai(), b: typeof READY | typeof NONE | typeof WARMING = NONE) =>
      startupReadiness(startupTarget(choice, a, b), ALL, b).kind;
    expect(t(undefined, ai(), READY)).toBe('ready');
    expect(t('bundled', ai(), WARMING)).toBe('warming');
    // A fresh install: OpenAI is Settings' provider, with no key.
    expect(startupReadiness(startupTarget(undefined, ai(), NONE), [status('siteorigin', true), status('openai', false)], NONE)).toEqual({
      kind: 'setup',
      provider: 'openai'
    });
    expect(t(undefined, ai({ provider: 'siteorigin' }))).toBe('ready');
    expect(t(undefined, ai({ routing: 'automatic' }))).toBe('ready');
    const failed = [...ALL.slice(0, 3), status('local', true, { check: { ok: false, stage: 'server', message: 'Nothing answered.' } })];
    expect(startupReadiness(startupTarget(undefined, ai({ provider: 'local' }), NONE), failed, NONE)).toEqual({
      kind: 'not-ready',
      provider: 'local',
      message: 'Nothing answered.',
      remote: false
    });
  });

  it('lists the default and the on-device model first, then each provider’s models with no routing row, ticking its own choice', () => {
    const listing = { state: 'listed' as const, ok: true, models: ['qwen', 'llama'], server: LOCAL_URL };
    expect(shape(startupPickerRows(ALL, ai(), listing, READY, undefined))).toEqual([
      '✓ default',
      '  bundled',
      '# SiteOrigin AI',
      `  siteorigin:${SITEORIGIN_AI_MODEL.id}`,
      '# OpenAI',
      '  openai:gpt-a',
      '  openai:gpt-b',
      '# Anthropic',
      'anthropic [Add key]',
      '# Local model',
      '  local:auto',
      '  local:qwen',
      '  local:llama'
    ]);
    // Settings' own provider is never ticked for it: only the finder's choice is.
    expect(
      shape(startupPickerRows(ALL, ai(), listing, WARMING, { provider: 'openai', model: 'gpt-b' })).filter((r) => r.startsWith('✓'))
    ).toEqual(['✓ openai:gpt-b']);
    expect(shape(startupPickerRows(ALL, ai(), listing, WARMING, 'bundled'))[1]).toBe('✓ bundled (getting ready)');
    expect(shape(startupPickerRows(ALL, ai(), listing, NONE, undefined))).not.toContain('  bundled');
  });

  it('gives every model row a choice main accepts as it is, a local one for the server that listed it', () => {
    const listing = { state: 'listed' as const, ok: true, models: ['qwen'], server: LOCAL_URL };
    const rows = startupPickerRows(ALL, ai(), listing, NONE, undefined).filter((r) => r.kind === 'model');
    expect(rows.map((r) => r.choice)).toEqual([
      { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id },
      { provider: 'openai', model: 'gpt-a' },
      { provider: 'openai', model: 'gpt-b' },
      { provider: 'local', model: null, localServer: LOCAL_URL },
      { provider: 'local', model: 'qwen', localServer: LOCAL_URL }
    ]);
    for (const r of rows) expect(readStartupModelChoice(r.choice)).toEqual(r.choice);
    // A list from a server other than the saved one is not offered (modelPickerRows asks again).
    const elsewhere = { state: 'listed' as const, ok: true, models: ['other'], server: 'http://127.0.0.1:9999/v1' };
    expect(startupPickerRows(ALL, ai(), elsewhere, NONE, undefined).some((r) => r.kind === 'model' && r.provider === 'local')).toBe(false);
  });

  it('names the on-device model when it sends there by default, so a model that stops never lets it go elsewhere', () => {
    expect(sendChoice(undefined, { kind: 'bundled' })).toBe('bundled');
    expect(sendChoice(undefined, { kind: 'model', provider: 'openai', id: 'gpt-a' })).toBeUndefined();
    expect(sendChoice(undefined, { kind: 'routed' })).toBeUndefined();
    expect(sendChoice({ provider: 'openai', model: 'gpt-b' }, { kind: 'bundled' })).toEqual({ provider: 'openai', model: 'gpt-b' });
  });

  it('pins a shared message to the model the author agreed to, as a choice main accepts', () => {
    const model = (m: Partial<StartupChatModel>): StartupChatModel => ({
      source: 'openai',
      id: 'gpt-a',
      label: 'GPT A',
      vision: false,
      leavesComputer: true,
      ...m
    });
    const remote = 'http://10.0.0.5:8080/v1';
    for (const [m, want] of [
      [model({}), { provider: 'openai', model: 'gpt-a' }],
      [model({ source: 'siteorigin', id: SITEORIGIN_AI_MODEL.id }), { provider: 'siteorigin', model: SITEORIGIN_AI_MODEL.id }],
      [model({ source: 'local', id: 'qwen', localServer: remote }), { provider: 'local', model: 'qwen', localServer: remote }],
      [
        model({ source: 'local', id: 'qwen', localServer: remote, auto: true }),
        { provider: 'local', model: 'qwen', localServer: remote, auto: true }
      ]
    ] as const) {
      expect(pinnedChoice(m)).toEqual(want);
      expect(readStartupModelChoice(pinnedChoice(m))).toEqual(want);
    }
    expect(pinnedChoice(model({ source: 'local', id: 'qwen' }))).toBeNull();
  });

  it('tells choices apart by provider, model and server, and names a target in a few words', () => {
    expect(sameChoice(undefined, undefined)).toBe(true);
    expect(sameChoice('bundled', undefined)).toBe(false);
    expect(sameChoice({ provider: 'local', model: 'q', localServer: 'a' }, { provider: 'local', model: 'q', localServer: 'b' })).toBe(
      false
    );
    expect(startupTargetText({ kind: 'bundled' }, ALL)).toBe('On-device model');
    expect(startupTargetText({ kind: 'model', provider: 'openai', id: 'gpt-b' }, ALL)).toBe('GPT B');
    expect(startupTargetText({ kind: 'model', provider: 'local', id: null, localServer: LOCAL_URL }, ALL)).toBe('Local model');
    expect(startupTargetText({ kind: 'model', provider: 'local', id: 'qwen', localServer: 'http://10.0.0.5:8080/v1' }, ALL)).toBe(
      'qwen on 10.0.0.5:8080'
    );
  });
});
