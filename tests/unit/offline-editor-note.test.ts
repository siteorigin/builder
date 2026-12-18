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
  { selected = null, canDownload = true }: { selected?: LocalStudent | null; canDownload?: boolean } = {}
) {
  const models = [
    { target: BIG, ...big },
    { target: SMALL, ...small }
  ].map((m) => ({ version: 'v', bytes: 1000, received: 0, ...m })) as EditorModelInfo[];
  const status: EditorModelStatus = {
    sequence: 1,
    platform: 'darwin-arm64',
    downloads: true,
    memory: { total: 1, available: 1 },
    recommended: BIG,
    models,
    active: models.find((m) => m.phase === 'ready')?.target ?? null
  };
  return offlineEditorNote(status, selected, canDownload);
}
const none: Row = { phase: 'available' };

describe('the Offline editor row on Welcome', () => {
  it('says nothing before a download', () => {
    expect(note(none, none)).toEqual({ target: null });
  });

  it('follows a first download to the step that is left', () => {
    expect(note(none, { phase: 'downloading', received: 429 })).toMatchObject({ target: SMALL, badge: '42%' });
    expect(note(none, { phase: 'verifying', received: 1000 })).toMatchObject({ target: SMALL, badge: 'Checking' });
    expect(note(none, { phase: 'installed' })).toEqual({
      target: SMALL,
      badge: 'Downloaded',
      detail: 'To edit offline with Studio One 0.8B, choose Use for new chats in Settings.'
    });
    expect(note(none, { phase: 'loading' }, { selected: SMALL }).badge).toBe('Starting');
    expect(note(none, { phase: 'ready' }, { selected: SMALL })).toEqual({
      target: null,
      badge: 'Ready',
      detail: 'Studio One 0.8B can edit offline.'
    });
  });

  it('names the button Settings shows for a size already chosen', () => {
    expect(note({ phase: 'installed' }, none, { selected: BIG }).detail).toContain('choose Start');
    expect(note({ phase: 'error', canReload: true }, none, { selected: BIG }).detail).toContain('Choose Reload');
    expect(note({ phase: 'error', canReload: true }, none).detail).toContain('Choose Use for new chats');
  });

  it('tells a paused download, a failed one and an update apart', () => {
    expect(note(none, { phase: 'paused', received: 10 })).toMatchObject({ target: SMALL, badge: 'Paused' });
    expect(note(none, { phase: 'error' })).toMatchObject({ target: SMALL, badge: 'Failed' });
    expect(note(none, { phase: 'update' })).toMatchObject({ target: SMALL, badge: 'Update' });
  });

  it('offers no download step that cannot be taken now', () => {
    for (const phase of ['paused', 'error', 'update'] as const) {
      expect(note(none, { phase }).detail).toContain('in Settings');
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
    expect(note({ phase: 'installed' }, { phase: 'paused' })).toMatchObject({ target: SMALL, badge: 'Paused' });
    expect(note({ phase: 'installed' }, { phase: 'paused' }).detail).toMatch(/Studio One 2B is downloaded\.$/);
  });
});
