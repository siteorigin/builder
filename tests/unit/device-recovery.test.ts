/** What a chat kept on a missing offline model says, and where it leads (#6980). */
import { describe, expect, it } from 'vitest';
import type { EditorModelInfo, EditorModelPhase, EditorModelStatus } from '@shared/editor-models';
import { deviceRecovery } from '../../src/renderer/src/lib/device-recovery';

const model = (target: EditorModelInfo['target'], phase: EditorModelPhase, canReload?: boolean): EditorModelInfo => ({
  target,
  phase,
  version: '1',
  precision: 'q6',
  memoryBytes: 3 * 1024 ** 3,
  bytes: 10,
  received: 0,
  ...(canReload ? { canReload } : {})
});
const status = (
  two: EditorModelInfo,
  patch: Partial<EditorModelStatus> = {},
  small: EditorModelPhase = 'available'
): EditorModelStatus => ({
  sequence: 1,
  platform: 'darwin-arm64',
  downloads: true,
  memory: { total: 1, available: 1 },
  recommended: null,
  memoryTarget: 0,
  performance: 'auto',
  resolvedPerformance: 'balanced',
  recommendedPrecision: 'q6',
  activePrecision: null,
  active: null,
  models: [two, model('local-0.8b', small)],
  ...patch
});
const at = 'local-2b' as const;
const about = (phase: EditorModelPhase, opts: { selected?: boolean; offline?: boolean; canReload?: boolean; downloads?: boolean } = {}) =>
  deviceRecovery(
    at,
    status(model(at, phase, opts.canReload), { downloads: opts.downloads ?? true }),
    opts.selected === false ? 'local-0.8b' : at,
    opts.offline ?? false
  );

describe('a chat’s missing offline model', () => {
  it('recognises a selected precision beside another copy of the same size', () => {
    const basic = model(at, 'available');
    const lite = { ...model(at, 'loading'), precision: 'q4' as const };
    const waiting = deviceRecovery(at, status(basic, { models: [basic, lite] }), at, false, 'q4');
    expect(waiting.busy).toBe(true);
    expect(waiting.text).toContain('Starting');
    const loaded = { ...lite, phase: 'installed' as const };
    const available = status(basic, { models: [basic, loaded] });
    expect(deviceRecovery(at, available, at, true, 'q4').text).toContain('Start it');
    expect(deviceRecovery(at, available, at, true, 'q6').text).toContain('Use for new chats');
    const paused = { ...lite, phase: 'paused' as const };
    expect(deviceRecovery(at, status(basic, { models: [basic, paused] }), at, false, 'q4').text).toContain('Resume');
  });

  it.each([
    ['available', 'Download Studio One 2B'],
    ['paused', 'Resume Studio One 2B'],
    ['update', 'Update Studio One 2B'],
    ['error', 'Manage offline models'],
    ['installed', 'Start Studio One 2B']
  ] as const)('needs the author while %s', (phase, label) => {
    expect(about(phase)).toMatchObject({ target: at, busy: false, action: { label, at } });
  });

  it.each(['downloading', 'verifying', 'loading', 'ready'] as const)('only has to wait while %s', (phase) => {
    expect(about(phase)).toMatchObject({ busy: true, action: { label: 'View progress', at } });
    expect(about(phase, { offline: true, downloads: false }).busy).toBe(true);
  });

  it('says a size that isn’t the one Settings starts needs Use for new chats', () => {
    for (const r of [about('installed', { selected: false }), about('error', { selected: false, canReload: true })]) {
      expect(r.text).toBe('Studio One 2B is downloaded but not in use. Choose Use for new chats in Settings to start it.');
      expect(r.action).toEqual({ label: 'Set up Studio One 2B', at });
    }
    expect(about('downloading', { selected: false }).text).toContain('When it finishes, choose Use for new chats');
    expect(about('downloading').text).toBe('Downloading Studio One 2B…');
  });

  it('starts or reloads files already here without the network or download access', () => {
    const cut = { offline: true, downloads: false };
    expect(about('installed', cut).action?.label).toBe('Start Studio One 2B');
    expect(about('error', { ...cut, canReload: true }).action?.label).toBe('Reload Studio One 2B');
  });

  it.each(['available', 'paused', 'update', 'error'] as const)('offers no download it can’t make while %s', (phase) => {
    expect(about(phase, { offline: true })).toMatchObject({ busy: false, action: null });
    expect(about(phase, { offline: true }).text).toContain('Connect to the internet');
    expect(about(phase, { downloads: false })).toMatchObject({ busy: false, action: null });
    expect(about(phase, { downloads: false }).text).toContain('preview access');
  });

  it('speaks for the size the chat is kept on, whichever comes first', () => {
    const r = deviceRecovery('local-0.8b', status(model(at, 'ready')), at, false);
    expect(r).toMatchObject({ target: 'local-0.8b', action: { label: 'Download Studio One 0.8B', at: 'local-0.8b' } });
    expect(r.text).toContain('When it finishes, choose Use for new chats');
    expect(about('available').text).not.toContain('Use for new chats');
  });

  it('gives the reason a download failed', () => {
    const failed = { ...model(at, 'error'), error: 'This model is not available to download yet. Try again later.' };
    expect(deviceRecovery(at, status(failed), at, false).text).toBe(`Studio One 2B isn’t ready. ${failed.error}`);
  });

  it('waits for the size Settings is working on, whose turn comes first', () => {
    for (const phase of ['downloading', 'verifying', 'loading'] as const) {
      const r = deviceRecovery(at, status(model(at, 'installed'), {}, phase), at, false);
      expect(r).toMatchObject({ busy: false, action: { label: 'Manage offline models', at } });
      expect(r.text).toContain('still setting up Studio One 0.8B');
    }
  });

  it('still leads to another size that is already here', () => {
    const r = deviceRecovery(at, status(model(at, 'available'), { downloads: false }, 'installed'), at, false);
    expect(r.action).toEqual({ label: 'Manage offline models' });
  });

  it('promises nothing where the model can’t run or its state isn’t known', () => {
    const none = deviceRecovery(at, status(model(at, 'available'), { platform: null, models: [] }), at, false);
    expect(none).toMatchObject({ busy: false, action: null });
    expect(none.text).toContain('can’t run on this computer');
    expect(deviceRecovery(at, null, at, false)).toMatchObject({ busy: false, action: null });
  });
});
