import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSnapshot, UnfinishedSaveFate } from '@shared/api';

// Leaving the project with post text whose save stopped with its journal on disk (#6489): the question says what becomes
// of it, and Leave without it lets go of that save first, so reopening never brings the text back. Through the editor's
// own store and leave, behind a stand-in for the preload bridge.
const asked: Array<{ opening: string; revision: number; discard: boolean }> = [];
let fates: { check: UnfinishedSaveFate; discard: UnfinishedSaveFate } = {
  check: { ok: true, fate: 'discardable' },
  discard: { ok: true, fate: 'discarded' }
};
const bridge = {
  project: {
    flush: async () => true,
    saveLocalState: async () => undefined,
    unfinishedSave: async (opening: string, revision: number, discard: boolean) => {
      asked.push({ opening, revision, discard });
      return discard ? fates.discard : fates.check;
    },
    discardDraftCopies: async () => undefined
  },
  drafts: { discardAll: async () => undefined },
  platform: 'darwin'
};
vi.stubGlobal('window', { builder: bridge, addEventListener: () => undefined, removeEventListener: () => undefined });
vi.stubGlobal('document', { activeElement: null, getElementById: () => null, querySelector: () => null, body: null });
vi.stubGlobal('HTMLElement', class {});

interface Detail {
  kind: string;
  text: string;
}
interface Question {
  title: string;
  body: string;
  confirmLabel: string;
  details?: Detail[];
  resolve: (ok: boolean | null) => void;
}
const load = (path: string) => import(/* @vite-ignore */ path);
const store = (await load('../../src/renderer/src/store')) as {
  setState: (p: { snapshot: ProjectSnapshot | null; leaving?: boolean; toasts?: unknown[] }) => void;
  getState: () => { toasts: Array<{ text: string }> };
  getConfirm: () => Question | null;
  markDraft: (key: string, on: boolean, message?: string | null) => void;
};
const leave = (await load('../../src/renderer/src/lib/leave')) as {
  prepareToLeave: (asking: () => void) => Promise<boolean>;
  provideJournaledDraft: (read: () => { revision: number; later: boolean } | null) => () => void;
  endEditingHold: () => void;
};
const pending = (await load('../../src/renderer/src/lib/pending')) as { resetPendingForTests: () => void };

const DRAFT = 'post:test';
const tick = () => new Promise((r) => setTimeout(r, 0));
/** The question leaving asks, once it is asked. */
async function question(): Promise<Question> {
  for (let i = 0; i < 50 && !store.getConfirm(); i++) await tick();
  return store.getConfirm()!;
}

let off: (() => void) | null = null;
function open(journaled: { revision: number; later: boolean } | null) {
  store.setState({ snapshot: { workspaceKey: 'w1', revision: 3 } as unknown as ProjectSnapshot, leaving: false, toasts: [] });
  store.markDraft(DRAFT, true, 'Your text could not be saved: an earlier save did not finish.');
  off = leave.provideJournaledDraft(() => journaled);
}

afterEach(() => {
  off?.();
  off = null;
  store.getConfirm()?.resolve(null);
  store.markDraft(DRAFT, false);
  leave.endEditingHold();
  pending.resetPendingForTests();
  asked.length = 0;
  fates = { check: { ok: true, fate: 'discardable' }, discard: { ok: true, fate: 'discarded' } };
});

describe('leaving with post text in a save that did not finish (#6489)', () => {
  it('lets go of that save before leaving, so the discard it promises holds', async () => {
    open({ revision: 4, later: false });
    const left = leave.prepareToLeave(() => undefined);
    const q = await question();
    expect(q.title).toBe('Leave without your last change?');
    expect(q.details?.map((d) => d.text)).toContain('Leaving now discards that text for good.');
    // Only checked so far: nothing is let go of until the author chooses.
    expect(asked).toEqual([{ opening: 'w1', revision: 4, discard: false }]);
    q.resolve(true);
    expect(await left).toBe(true);
    expect(asked.at(-1)).toEqual({ opening: 'w1', revision: 4, discard: true });
  });

  it('keeps the project open with the text when that save cannot be let go of after all', async () => {
    open({ revision: 4, later: false });
    fates.discard = { ok: true, fate: 'kept' };
    const left = leave.prepareToLeave(() => undefined);
    (await question()).resolve(true);
    expect(await left).toBe(false);
    expect(store.getState().toasts.map((t) => t.text)).toEqual([expect.stringMatching(/^The project is still open, with your text/)]);
  });

  it('says reopening finishes a save that already reached the files, and promises no discard of it', async () => {
    open({ revision: 4, later: false });
    fates.check = { ok: true, fate: 'kept' };
    const left = leave.prepareToLeave(() => undefined);
    const q = await question();
    expect(q.title).toBe('Leave before your change is saved?');
    expect(q.confirmLabel).toBe('Leave');
    const said = q.details!.map((d) => d.text).join(' ');
    expect(said).toMatch(/Reopening the project finishes that save/);
    expect(said).not.toMatch(/discard/);
    q.resolve(true);
    expect(await left).toBe(true);
    // Nothing is let go of: reopening finishes it, as the question said.
    expect(asked.every((a) => !a.discard)).toBe(true);
  });

  it('says what else is lost, when reopening finishes the save', async () => {
    open({ revision: 4, later: true });
    fates.check = { ok: true, fate: 'kept' };
    const left = leave.prepareToLeave(() => undefined);
    const q = await question();
    expect(q.title).toBe('Leave without your last change?');
    expect(q.details!.map((d) => d.text)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Reopening the project finishes that save/),
        'Anything else that is not saved is discarded for good.'
      ])
    );
    q.resolve(null);
    expect(await left).toBe(false);
  });

  it('says other unsaved text is lost, when reopening finishes the save of the post', async () => {
    open({ revision: 4, later: false });
    store.markDraft('field:other', true, 'Another field could not be saved.');
    fates.check = { ok: true, fate: 'kept' };
    const left = leave.prepareToLeave(() => undefined);
    const q = await question();
    store.markDraft('field:other', false);
    expect(q.confirmLabel).toBe('Leave without it');
    expect(q.details!.map((d) => d.text)).toContain('Anything else that is not saved is discarded for good.');
    q.resolve(null);
    expect(await left).toBe(false);
  });

  it('asks as before, and checks nothing, when no text is in a save that did not finish', async () => {
    open(null);
    const left = leave.prepareToLeave(() => undefined);
    const q = await question();
    expect(q.details?.map((d) => d.text)).toContain('Leaving now discards that text for good.');
    q.resolve(true);
    expect(await left).toBe(true);
    expect(asked).toEqual([]);
  });
});
