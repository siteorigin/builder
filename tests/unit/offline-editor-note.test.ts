/** What Welcome's Offline editor row says for each state of the two downloads, and the size Settings opens at (#6979). */
import { describe, expect, it } from 'vitest';
import type { LocalStudent } from '@shared/ai-students';
import type { EditorModelInfo, EditorModelStatus } from '@shared/editor-models';
import { offlineEditorNote } from '../../src/renderer/src/lib/offline-editor-note';

type Row = Partial<EditorModelInfo> & Pick<EditorModelInfo, 'phase'>;
const BIG = 'local-2b';
const SMALL = 'local-0.8b';

function note(
  big: Row,
  small: Row,
  {
    selected = null,
    canDownload = true,
    recommended = BIG
  }: { selected?: LocalStudent | null; canDownload?: boolean; recommended?: LocalStudent } = {}
) {
  const models = [
    { target: BIG, ...big },
    { target: SMALL, ...small }
  ].map((m) => ({ version: 'v', bytes: 1000, precision: 'q6', memoryBytes: 3 * 1024 ** 3, received: 0, ...m })) as EditorModelInfo[];
  const status: EditorModelStatus = {
    sequence: 1,
    platform: 'darwin-arm64',
    downloads: true,
    memory: { total: 1, available: 1 },
    recommended,
    memoryTarget: 0,
    performance: 'auto',
    resolvedPerformance: 'balanced',
    recommendedPrecision: 'q6',
    activePrecision: models.some((m) => m.phase === 'ready') ? 'q6' : null,
    models,
    active: models.find((m) => m.phase === 'ready')?.target ?? null
  };
  return offlineEditorNote(status, selected, canDownload);
}
const none: Row = { phase: 'available' };

describe('the Offline editor row on Welcome', () => {
  it('reports another precision downloading while the same size is ready and names the right start action', () => {
    const running: EditorModelInfo = {
      target: BIG,
      precision: 'q6',
      version: 'v',
      phase: 'ready',
      received: 1000,
      bytes: 1000,
      memoryBytes: 3000
    };
    const small: EditorModelInfo = { ...running, precision: 'q4', phase: 'downloading', received: 520 };
    const status: EditorModelStatus = {
      sequence: 2,
      platform: 'darwin-arm64',
      downloads: true,
      memory: { total: 10000, available: 6000 },
      recommended: BIG,
      recommendedPrecision: 'q6',
      performance: 'auto',
      resolvedPerformance: 'balanced',
      memoryTarget: 0,
      active: BIG,
      activePrecision: 'q6',
      models: [running, small]
    };
    const progress = offlineEditorNote(status, BIG, true, 'q6');
    expect(progress.badge).toBe('52%');
    expect(progress.detail).toMatch(/4-bit.*6-bit.*ready/);
    const idle: EditorModelStatus = {
      ...status,
      active: null,
      activePrecision: null,
      models: [
        { ...running, phase: 'available', received: 0 },
        { ...small, phase: 'installed', received: 1000 }
      ]
    };
    expect(offlineEditorNote(idle, BIG, true, 'q6').detail).toContain('Use for new chats');
    expect(offlineEditorNote(idle, BIG, true, 'q4').detail).toContain('choose Start');
  });

  it('says nothing before a download', () => {
    expect(note(none, none)).toEqual({ target: null });
    // A chosen size whose files were removed leaves the other to speak of.
    expect(note(none, { phase: 'installed' }, { selected: BIG }).target).toBe(SMALL);
  });

  it('follows a first download to the step that is left', () => {
    expect(note(none, { phase: 'downloading', received: 429 })).toMatchObject({ target: SMALL, badge: '42%' });
    expect(note(none, { phase: 'downloading', received: 429, bytes: 2000 }).badge).toBe('21%');
    expect(note(none, { phase: 'verifying', received: 1000 })).toMatchObject({ target: SMALL, badge: 'Checking' });
    expect(note(none, { phase: 'installed' })).toEqual({
      target: SMALL,
      badge: 'Downloaded',
      detail: 'To edit offline with Studio One 0.8B, choose Use for new chats in Settings.'
    });
    expect(note(none, { phase: 'loading' }, { selected: SMALL })).toMatchObject({ target: SMALL, badge: 'Starting' });
    expect(note(none, { phase: 'ready' }, { selected: SMALL })).toEqual({
      target: null,
      badge: 'Ready',
      detail: 'Studio One 0.8B can edit offline.'
    });
  });

  it('names the button Settings shows for a size already chosen', () => {
    expect(note({ phase: 'installed' }, none, { selected: BIG }).detail).toContain('choose Start');
    expect(note({ phase: 'error', canReload: true }, none, { selected: BIG })).toEqual({
      target: BIG,
      badge: 'Not started',
      detail: 'Studio One 2B could not start. Choose Reload in Settings.'
    });
    expect(note({ phase: 'error', canReload: true }, none).detail).toContain('Choose Use for new chats');
  });

  it('tells a paused download, a failed one and an update apart', () => {
    expect(note(none, { phase: 'paused', received: 10 })).toMatchObject({ target: SMALL, badge: 'Paused' });
    expect(note(none, { phase: 'error' })).toMatchObject({ target: SMALL, badge: 'Failed' });
    expect(note(none, { phase: 'update' })).toMatchObject({ target: SMALL, badge: 'Update' });
  });

  it('offers no download step that cannot be taken now', () => {
    for (const [phase, verb] of [
      ['paused', 'Resume'],
      ['error', 'Repair'],
      ['update', 'Update']
    ] as const) {
      expect(note(none, { phase }).detail).toContain(`Choose ${verb} in Settings.`);
      expect(note(none, { phase }, { canDownload: false }).detail).not.toContain('Choose');
    }
    expect(note(none, { phase: 'installed' }, { canDownload: false }).detail).toContain('Use for new chats');
  });

  it('speaks of the second size while another is in use, and says that one still works', () => {
    const ready: Row = { phase: 'ready' };
    for (const phase of ['downloading', 'verifying', 'paused', 'error'] as const) {
      const said = note(ready, { phase }, { selected: BIG });
      expect(said.target).toBe(SMALL);
      expect(said.detail).toMatch(/ Studio One 2B is ready\.$/);
    }
    expect(note({ phase: 'paused' }, ready, { selected: SMALL }).detail).toMatch(/2B download .* Studio One 0\.8B is ready\.$/);
    // A finished second size is a choice, never a step left undone.
    expect(note(ready, { phase: 'installed' }, { selected: BIG })).toEqual({
      target: SMALL,
      badge: 'Ready',
      detail: 'Studio One 2B can edit offline. Studio One 0.8B is downloaded too.'
    });
    expect(note(ready, { phase: 'update' }, { selected: BIG })).toMatchObject({ target: null, badge: 'Ready' });
  });

  it('puts the chosen size first when nothing can edit, and mentions another that is downloaded', () => {
    expect(note({ phase: 'paused' }, { phase: 'error' }, { selected: BIG })).toMatchObject({ target: BIG, badge: 'Paused' });
    expect(note({ phase: 'paused' }, { phase: 'downloading' }, { selected: BIG }).target).toBe(SMALL);
    // A chosen size that only waits for Start doesn't hide the other's stopped download.
    expect(note({ phase: 'installed' }, { phase: 'paused' }, { selected: BIG })).toMatchObject({ target: SMALL, badge: 'Paused' });
    expect(note({ phase: 'paused' }, { phase: 'error' }).target).toBe(SMALL);
    expect(note({ phase: 'installed' }, { phase: 'installed' }, { recommended: SMALL }).target).toBe(SMALL);
    expect(note({ phase: 'installed' }, { phase: 'paused' })).toMatchObject({ target: SMALL, badge: 'Paused' });
    expect(note({ phase: 'installed' }, { phase: 'paused' }).detail).toMatch(/Studio One 2B is downloaded\.$/);
  });
});
