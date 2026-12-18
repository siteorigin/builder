import { describe, expect, it } from 'vitest';
import type { EditorModelInfo, EditorModelPhase, EditorModelStatus } from '@shared/editor-models';
import { personalizeSetup } from '../../src/renderer/src/lib/ai-features';

const status = (models: Array<EditorModelPhase | Partial<EditorModelInfo>>, over: Partial<EditorModelStatus> = {}): EditorModelStatus => ({
  sequence: 1,
  platform: 'win32-x64',
  downloads: true,
  memory: { total: 8, available: 4 },
  recommended: null,
  active: null,
  memoryTarget: 0,
  performance: 'auto',
  resolvedPerformance: 'balanced',
  recommendedPrecision: 'q6',
  activePrecision: null,
  models: models.map((m) => ({
    target: 'local-2b',
    version: '1',
    precision: 'q6',
    memoryBytes: 3 * 1024 ** 3,
    bytes: 1,
    received: 0,
    phase: 'available',
    ...(typeof m === 'string' ? { phase: m } : m)
  })),
  ...over
});

describe('the setup Personalize with AI needs of the offline editor (#6993)', () => {
  it('names the next step for each state of the models', () => {
    for (const phase of ['available', 'paused', 'update', 'error'] as const)
      expect(personalizeSetup(status([phase]), false)).toBe('download');
    for (const phase of ['downloading', 'verifying', 'loading'] as const) expect(personalizeSetup(status([phase]), false)).toBe('progress');
    expect(personalizeSetup(status(['available', 'installed']), false)).toBe('start');
    expect(personalizeSetup(status(['installed', 'available']), false)).toBe('start');
    expect(personalizeSetup(status([{ phase: 'error', canReload: true }]), false)).toBe('start');
    expect(personalizeSetup(status(['installed', 'downloading']), false)).toBe('progress');
    expect(personalizeSetup(status(['downloading', 'available']), false)).toBe('progress');
  });

  it('offers a download only where one can be made, and a downloaded model without a connection', () => {
    expect(personalizeSetup(status(['available']), true)).toBeNull();
    expect(personalizeSetup(status(['available'], { downloads: false }), false)).toBeNull();
    expect(personalizeSetup(status(['installed'], { downloads: false }), true)).toBe('start');
    expect(personalizeSetup(status([{ phase: 'error', canReload: true }]), true)).toBe('start');
    expect(personalizeSetup(status(['loading']), true)).toBe('progress');
  });

  it('offers nothing before the status is read, or on a computer the offline editor can’t run on', () => {
    expect(personalizeSetup(null, false)).toBeNull();
    expect(personalizeSetup(status([], { platform: null, unavailable: 'Not here' }), false)).toBeNull();
  });
});
