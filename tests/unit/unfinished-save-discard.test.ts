/**
 * Leaving without text whose save stopped with its journal on disk (#6489): reopening the project would finish that save
 * and bring the text back, so leaving lets go of the journal, but only when none of its files has changed yet. One that
 * changed a file already is the only way back to a whole project, and stays for reopening to finish.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, promises as fsp, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { ProjectSession } from '../../src/main/project/session';
import { written } from '../../src/main/project/save-error';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-unfinished-discard-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Discard', false));
  sessions.push(s);
  return { dir, s };
}

type Patchable = Record<string, (...a: unknown[]) => Promise<unknown>>;

/** Make the session's next call of `method` fail as a full disk does, once, after `after` (when given) has run. */
function failOnce(s: ProjectSession, method: string, after?: string) {
  const session = s as unknown as Patchable;
  const original = session[method].bind(s);
  const arm = () => {
    session[method] = async () => {
      session[method] = original;
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    };
  };
  if (!after) return arm();
  const before = session[after].bind(s);
  session[after] = async (...a: unknown[]) => {
    const r = await before(...a);
    session[after] = before;
    arm();
    return r;
  };
}

/** The project as it is on disk now, opened as a reopen would open it. */
async function reopenedCopy(dir: string) {
  const copy = mkdtempSync(join(tmpdir(), 'so-unfinished-discard-copy-'));
  dirs.push(copy);
  cpSync(dir, copy, { recursive: true });
  rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
  const s = await ProjectSession.open(copy, 'reopen');
  sessions.push(s);
  return s;
}

const journal = (dir: string) => join(dir, '.siteorigin', 'journal.json');
const pageFile = (dir: string, id: string) => JSON.parse(readFileSync(join(dir, 'siteorigin', 'pages', `${id}.json`), 'utf8'));

describe('leaving without a save that stopped with its journal on disk (#6489)', () => {
  it('lets go of a journal none of whose files changed, so reopening never brings its text back', async () => {
    const { dir, s } = await make();
    const [home] = s.state.site.pageOrder;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Kept.' }] }, { label: 'Keep' })).ok).toBe(true);
    // The documents of the next change cannot be written once its journal is in place.
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Kept. Drop171.' }] }, { label: 'Drop' })
    ).rejects.toThrow(/ENOSPC/);
    expect(s.saveFailure).toMatchObject({ kind: 'unfinished', label: 'Drop' });
    expect(existsSync(journal(dir))).toBe(true);
    const revision = s.revision + 1;

    // Without the fix, reopening finishes it: the text the author left without is back.
    expect((await reopenedCopy(dir)).state.pages[home].seo?.description).toBe('Kept. Drop171.');

    // Another save's journal is not this one: nothing of it to let go of.
    expect(await s.unfinishedSave(revision + 1, true)).toEqual({ ok: true, fate: 'none' });
    expect(existsSync(journal(dir))).toBe(true);
    // Checked first, nothing let go of.
    expect(await s.unfinishedSave(revision, false)).toEqual({ ok: true, fate: 'discardable' });
    expect(existsSync(journal(dir))).toBe(true);
    expect(await s.unfinishedSave(revision, true)).toEqual({ ok: true, fate: 'discarded' });
    expect(existsSync(journal(dir))).toBe(false);
    // The save indicator no longer names a change reopening finishes; nothing more is saved until then.
    expect(s.saveFailure).toMatchObject({ kind: 'unfinished' });
    expect(s.saveFailure?.label).toBeUndefined();
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Refused' }] }, { label: 'Rename' })).ok).toBe(false);
    expect(await s.unfinishedSave(revision, true)).toEqual({ ok: true, fate: 'none' });

    const reopened = await reopenedCopy(dir);
    expect(reopened.recoveryNotes).toEqual([]);
    expect(reopened.state.pages[home].seo?.description).toBe('Kept.');
    expect(pageFile(dir, home).seo.description).toBe('Kept.');
    expect(reopened.historyInfo().undoLabel).toBe('Keep');
  });

  it('keeps a journal one of whose files changed already, for reopening to finish', async () => {
    const { dir, s } = await make();
    const [home, about] = s.state.site.pageOrder;
    // Its History and revision cannot be written once its documents are in place.
    failOnce(s, 'finishSave');
    await expect(
      s.apply(
        {
          operations: [
            { type: 'page.update', pageId: home, description: 'One' },
            { type: 'page.update', pageId: about, description: 'Two' }
          ]
        },
        { label: 'Two pages' }
      )
    ).rejects.toThrow(/ENOSPC/);
    expect(existsSync(journal(dir))).toBe(true);
    // Its documents are in place, so the journal names the revision they made.
    const revision = s.revision;
    expect(await s.unfinishedSave(revision, false)).toEqual({ ok: true, fate: 'kept' });
    expect(await s.unfinishedSave(revision, true)).toEqual({ ok: true, fate: 'kept' });
    expect(existsSync(journal(dir))).toBe(true);
    expect(pageFile(dir, home).seo.description).toBe('One');
    expect(pageFile(dir, about).seo.description).toBe('Two');
  });

  it('never takes a journal it cannot read just now for none, nor lets go of one whose file is held for a choice', async () => {
    const { dir, s } = await make();
    const [home] = s.state.site.pageOrder;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Drop171.' }] }, { label: 'Drop' })
    ).rejects.toThrow(/ENOSPC/);
    const revision = s.revision + 1;
    const read = fsp.readFile.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'readFile')
      .mockImplementation(((p: Parameters<typeof fsp.readFile>[0], ...rest: unknown[]) =>
        String(p) === journal(dir)
          ? Promise.reject(Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO', path: String(p) }))
          : (read as (...a: unknown[]) => Promise<unknown>)(p, ...rest)) as typeof fsp.readFile);
    try {
      expect(await s.unfinishedSave(revision, true)).toMatchObject({ ok: false });
    } finally {
      spy.mockRestore();
    }
    expect(existsSync(journal(dir))).toBe(true);
    // A Retry found the page changed and holds this save's version of it for the author to choose: that version stays.
    const held = (s as unknown as { pending: Map<string, string | null> }).pending;
    held.set(`siteorigin/pages/${home}.json`, '{}');
    expect(await s.unfinishedSave(revision, true)).toEqual({ ok: true, fate: 'kept' });
    held.delete(`siteorigin/pages/${home}.json`);
    expect(existsSync(journal(dir))).toBe(true);
    expect(await s.unfinishedSave(revision, false)).toEqual({ ok: true, fate: 'discardable' });
  });

  it('names the journal of a save that stopped with it on disk in the refusal the editor is sent', async () => {
    const enospc = Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
    const unfinished = await written({ dir: '/p', revision: 4, writeFailure: () => 'unfinished' }, Promise.reject(enospc));
    expect(unfinished).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED', details: { save: 'unfinished', journal: 5 } } });
    // One whose documents landed moved the revision to its own already.
    const landed = await written({ dir: '/p', revision: 5, writeFailure: () => 'landed' }, Promise.reject(enospc));
    expect(landed).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED', details: { save: 'landed', journal: 5 } } });
    const failed = await written({ dir: '/p', revision: 4, writeFailure: () => 'failed' }, Promise.reject(enospc));
    expect(failed).toMatchObject({ ok: false, error: { code: 'SAVE_FAILED', details: { save: 'failed' } } });
    expect((failed as { error: { details: object } }).error.details).not.toHaveProperty('journal');
  });
});
