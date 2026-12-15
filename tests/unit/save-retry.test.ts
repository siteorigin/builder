import { afterEach, describe, expect, it, vi } from 'vitest';
import { cpSync, existsSync, mkdtempSync, promises as fsp, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { ENV_DECLARATIONS, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE } from '@shared/endpoint-env';
import { ProjectSession } from '../../src/main/project/session';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-save-retry-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Retry', false));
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

/** Make every read of the file at `path` fail as `code` does, until the returned function puts reads back. */
function unreadable(path: string, code: string) {
  const read = fsp.readFile.bind(fsp);
  const spy = vi
    .spyOn(fsp, 'readFile')
    .mockImplementation(((p: Parameters<typeof fsp.readFile>[0], ...rest: unknown[]) =>
      String(p) === path
        ? Promise.reject(Object.assign(new Error(`${code}: cannot read, open '${String(p)}'`), { code, path: String(p) }))
        : (read as (...a: unknown[]) => Promise<unknown>)(p, ...rest)) as typeof fsp.readFile);
  return () => spy.mockRestore();
}

/** A copy of the project as it is on disk now, opened as a reopen would open it. */
async function reopenedCopy(dir: string) {
  const copy = mkdtempSync(join(tmpdir(), 'so-save-retry-copy-'));
  dirs.push(copy);
  cpSync(dir, copy, { recursive: true });
  rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
  const s = await ProjectSession.open(copy, 'reopen');
  sessions.push(s);
  return s;
}

const journal = (dir: string) => join(dir, '.siteorigin', 'journal.json');
const pageFile = (dir: string, id: string) => JSON.parse(readFileSync(join(dir, 'siteorigin', 'pages', `${id}.json`), 'utf8'));

describe('retrying a save that stopped part way (#3840)', () => {
  it('finishes the save from its journal and saves again, as reopening would leave the project', async () => {
    const { dir, s } = await make();
    const [home, about] = s.state.site.pageOrder;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'First' }] }, { label: 'First' })).ok).toBe(
      true
    );
    const revision = s.revision;
    // The documents of the next change cannot be written once its journal is in place.
    failOnce(s, 'publishing', 'placeJournal');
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
    expect(s.saveFailure).toMatchObject({ kind: 'unfinished', label: 'Two pages' });
    expect(existsSync(journal(dir))).toBe(true);
    // Nothing more is saved meanwhile.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Refused' }] }, { label: 'Rename' })).ok).toBe(false);
    const reopened = await reopenedCopy(dir);

    const notes = s.recoveryNotes.length;
    const changed: Array<{ revision: number; label: string; changedDocs: string[] }> = [];
    s.on('changed', (ev) => changed.push(ev));
    const r = await s.retrySave();
    // What finishing it found is told with the Retry, as reopening tells of it, never with the notes of the opening.
    expect(r).toEqual({ ok: true, finished: true, notes: [expect.stringMatching(/^Finished an interrupted save/)] });
    expect(s.recoveryNotes).toHaveLength(notes);
    expect(s.saveFailure).toBeNull();
    expect(s.saveUnfinished).toBe(false);
    expect(existsSync(journal(dir))).toBe(false);
    expect(pageFile(dir, home).seo.description).toBe('One');
    expect(pageFile(dir, about).seo.description).toBe('Two');
    // What the project holds now is what closing and reopening it gives.
    expect(s.revision).toBe(revision + 1);
    expect(s.revision).toBe(reopened.revision);
    expect(s.state).toEqual(reopened.state);
    // Announced once, at its revision, with the documents it changed: the editor, its History and the preview follow it.
    expect(changed).toEqual([
      expect.objectContaining({
        revision: s.revision,
        label: 'Finish interrupted save',
        changedDocs: expect.arrayContaining([`siteorigin/pages/${home}.json`, `siteorigin/pages/${about}.json`])
      })
    ]);
    const strip = (h: ReturnType<ProjectSession['historyInfo']>) => ({ ...h, entries: h.entries.map(({ time: _t, ...e }) => e) });
    expect(strip(s.historyInfo())).toEqual(strip(reopened.historyInfo()));
    expect(s.historyInfo().undoLabel).toBe('Two pages');

    // Saving goes on in the same session, and Undo takes back the finished save in one step.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Saved again' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin', 'site.json'), 'utf8')).name).toBe('Saved again');
    await s.undo();
    expect(s.state.site.name).toBe('Retry');
    await s.undo();
    expect(pageFile(dir, home).seo.description).toBe('First');
    expect(pageFile(dir, about).seo?.description).not.toBe('Two');
  });

  it('finishes a save whose documents were in place when it stopped', async () => {
    const { dir, s } = await make();
    const revision = s.revision;
    // Its History and revision cannot be written once the documents are in place.
    failOnce(s, 'finishSave');
    await expect(s.apply({ operations: [{ type: 'site.update', name: 'Landed' }] }, { label: 'Rename' })).rejects.toThrow(/ENOSPC/);
    expect(s.saveUnfinished).toBe(true);
    const reopened = await reopenedCopy(dir);
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.saveUnfinished).toBe(false);
    expect(s.state).toEqual(reopened.state);
    expect(s.historyInfo().undoLabel).toBe('Rename');
    // The editor was shown its documents at the revision they made: what Retry announces comes after it, and is recorded,
    // so the project reopens at it.
    expect(reopened.revision).toBe(revision + 1);
    expect(s.revision).toBe(revision + 2);
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'state.json'), 'utf8')).revision).toBe(s.revision);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.revision).toBe(revision + 2);
    expect(again.historyInfo().undoLabel).toBe('Rename');
  });

  it('says why a retry failed again, and leaves the save for a later retry or a reopen to finish', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Kept' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    const kept = readFileSync(journal(dir), 'utf8');
    // The disk is still full when the save is tried again.
    failOnce(s, 'recoverJournal');
    const told: number[] = [];
    s.on('save-failed', () => told.push(s.revision));
    const again = await s.retrySave();
    // Told at once, though the save was unfinished already.
    expect(told).toHaveLength(1);
    expect(again).toEqual({ ok: false, message: expect.stringMatching(/not enough space on the disk.*Retry again/) });
    const why = again.ok ? null : again.message;
    // As safe as before: still unfinished, its journal as it was, and nothing more saved.
    expect(s.saveFailure).toMatchObject({ kind: 'unfinished', label: 'Describe' });
    expect(s.saveFailure?.retryError).toBe(why);
    expect(readFileSync(journal(dir), 'utf8')).toBe(kept);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Refused' }] }, { label: 'Rename' })).ok).toBe(false);
    // Reopening still finishes it.
    const reopened = await reopenedCopy(dir);
    expect(reopened.state.pages[home].seo?.description).toBe('Kept');
    // And so does a later retry, once there is room.
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.state.pages[home].seo?.description).toBe('Kept');
    expect(s.saveFailure).toBeNull();
  });

  it('refuses to finish from documents found inconsistent, on the save gate’s checks alone (#4397)', async () => {
    const { dir, s } = await make();
    const [home, about] = s.state.site.pageOrder;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Kept' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    // A page the site still lists is gone from the folder by the time the save is tried again.
    rmSync(join(dir, 'siteorigin', 'pages', `${about}.json`));
    const advice = vi.spyOn(s, 'documentDiagnostics');
    const again = await s.retrySave();
    expect(again).toEqual({
      ok: false,
      message: `The save still could not be finished: The project’s documents are inconsistent: Page order references missing page ${about}. Choose Retry again, or close and reopen the project.`
    });
    expect(advice).not.toHaveBeenCalled();
    expect(s.saveFailure).toMatchObject({ kind: 'unfinished', label: 'Describe' });
  });

  it('finishes the read and publication with a later Retry when one fails after the journal is finished', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Replayed' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    // The website's files cannot be written once the journal is finished.
    failOnce(s, 'publishGenerated');
    const first = await s.retrySave();
    expect(first.ok).toBe(false);
    expect(existsSync(journal(dir))).toBe(false);
    expect(s.saveUnfinished).toBe(true);
    // Nothing more is saved until the website's files are written too.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Refused' }] }, { label: 'Rename' })).ok).toBe(false);
    // The next Retry has no journal left, yet still says the save that stopped was finished, and what finishing it found,
    // writes the website's files, and announces the documents the first one changed.
    const session = s as unknown as Patchable;
    const publish = session.publishGenerated.bind(s);
    let published = 0;
    session.publishGenerated = (...a: unknown[]) => (published++, publish(...a));
    const changed: Array<{ changedDocs: string[] }> = [];
    s.on('changed', (ev) => changed.push(ev));
    const second = await s.retrySave();
    expect(published).toBe(1);
    expect(changed).toEqual([expect.objectContaining({ changedDocs: [`siteorigin/pages/${home}.json`] })]);
    expect(second).toEqual({ ok: true, finished: true, notes: [expect.stringMatching(/^Finished an interrupted save/)] });
    expect(s.state.pages[home].seo?.description).toBe('Replayed');
    expect(s.historyInfo().undoLabel).toBe('Describe');
    const reopened = await reopenedCopy(dir);
    expect(s.revision).toBe(reopened.revision);
    expect(s.state).toEqual(reopened.state);
  });

  it('writes a file again whose hold was settled since the project opened, as reopening would (#3840)', async () => {
    const { dir, s } = await make();
    // An AI request whose document was deleted outside the app: reopened, its file is held for the author.
    await s.beginRun('run_held');
    await s.apply(
      { operations: [{ type: 'site.update', name: 'AI name' }] },
      { label: 'AI', source: 'ai', runId: 'run_held', history: false }
    );
    rmSync(join(dir, 'siteorigin', 'site.json'));
    await s.releaseLock();
    sessions.push(await ProjectSession.open(dir, 'test'));
    await sessions.at(-1)!.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.conflicts.map((c) => c.path)).toEqual(['siteorigin/site.json']);
    expect((await again.resolveConflict('siteorigin/site.json', 'restore')).ok).toBe(true);
    // The next save of that file stops part way; Retry writes it, as reopening would, never taking it for still held.
    failOnce(again, 'publishing', 'placeJournal');
    await expect(again.apply({ operations: [{ type: 'site.update', name: 'After the hold' }] }, { label: 'Rename' })).rejects.toThrow(
      /ENOSPC/
    );
    expect((await again.retrySave()).ok).toBe(true);
    expect(again.conflicts).toEqual([]);
    expect(again.state.site.name).toBe('After the hold');
    expect(JSON.parse(readFileSync(join(dir, 'siteorigin', 'site.json'), 'utf8')).name).toBe('After the hold');
  });

  it('undoes an AI request a save stopped part way through, as reopening would', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_stopped');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'AI name' }] },
          { label: 'AI', source: 'ai', runId: 'run_stopped', history: false }
        )
      ).ok
    ).toBe(true);
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply(
        { operations: [{ type: 'site.update', name: 'AI again' }] },
        { label: 'AI', source: 'ai', runId: 'run_stopped', history: false }
      )
    ).rejects.toThrow(/ENOSPC/);
    expect(s.saveUnfinished).toBe(true);
    // Retry waits for the request to end; ending, it leaves its rollback to Retry or a reopen.
    expect(await s.retrySave()).toEqual({ ok: false, message: expect.stringMatching(/AI is still working/) });
    expect(await s.abortRun()).toEqual({ restored: false });
    const reopened = await reopenedCopy(dir);
    const r = await s.retrySave();
    expect(r).toMatchObject({ ok: true });
    expect(s.state.site.name).toBe('Retry');
    expect(s.state).toEqual(reopened.state);
    // Never behind the revision the editor was shown.
    expect(s.revision).toBeGreaterThanOrEqual(reopened.revision);
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'state.json'), 'utf8')).revision).toBe(s.revision);
    expect(existsSync(join(dir, '.siteorigin', 'sessions', 'active-run.json'))).toBe(false);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Mine' }] }, { label: 'Rename' })).ok).toBe(true);
  });

  it('never takes a History it cannot read for none: Retry fails, and History stays as it was', async () => {
    const { s } = await make();
    const home = s.state.site.homePageId;
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Kept in History' }] }, { label: 'Rename' })).ok).toBe(true);
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Replayed' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    const before = s.historyInfo();
    // The drive falters as History is read back.
    const readable = unreadable(join(s.dir, '.siteorigin', 'history', 'history.json'), 'EIO');
    try {
      expect((await s.retrySave()).ok).toBe(false);
    } finally {
      readable();
    }
    expect(s.saveUnfinished).toBe(true);
    expect(s.historyInfo()).toEqual(before);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Refused' }] }, { label: 'Rename' })).ok).toBe(false);
    // Read once the drive answers: the finished save is the step to undo, with the one before it behind.
    expect((await s.retrySave()).ok).toBe(true);
    expect(
      s
        .historyInfo()
        .entries.map((e) => e.label)
        .slice(-2)
    ).toEqual(['Rename', 'Describe']);
  });

  it.each([
    ['emptied', /could not be read/],
    ['removed', /could not be read/],
    ['earlier', /earlier copy/]
  ] as const)('never goes on from a list %s since it was last read', async (how, why) => {
    const { dir, s } = await make();
    const list = join(dir, '.siteorigin', 'history', 'history.json');
    const rename = (name: string) => s.apply({ operations: [{ type: 'site.update', name }] }, { label: name });
    expect((await rename('First')).ok).toBe(true);
    const earlier = readFileSync(list);
    expect((await rename('Second')).ok).toBe(true);
    await s.collectGarbage();
    const current = readFileSync(list);
    // A save whose journal holds no History, stopped once it was in place.
    (s as unknown as { unsettled: boolean }).unsettled = true;
    const before = s.historyInfo();
    const revision = s.revision;
    if (how === 'removed') rmSync(list);
    else writeFileSync(list, how === 'emptied' ? '' : earlier);
    const r = await s.retrySave();
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(why) });
    expect(s.saveUnfinished).toBe(true);
    expect(s.historyInfo()).toEqual(before);
    expect(s.revision).toBe(revision);
    writeFileSync(list, current);
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.historyInfo().undoLabel).toBe('Second');
    expect((await rename('Third')).ok).toBe(true);
  });

  it('never writes over a file it cannot read: a new page’s replay waits for it, then keeps the file found there', async () => {
    const { dir, s } = await make();
    failOnce(s, 'publishing', 'placeJournal');
    await expect(s.apply({ operations: [{ type: 'page.create', title: 'Team', route: '/team/' }] }, { label: 'Add page' })).rejects.toThrow(
      /ENOSPC/
    );
    const journal = join(dir, '.siteorigin', 'journal.json');
    const created = (JSON.parse(readFileSync(journal, 'utf8')) as { writes: Array<{ path: string; before: string | null }> }).writes.find(
      (w) => w.before === null
    )!.path;
    // Another app puts a file of its own there meanwhile, which this one cannot read just now.
    const theirs = `${JSON.stringify({ written: 'elsewhere' })}\n`;
    writeFileSync(join(dir, created), theirs);
    const readable = unreadable(join(dir, created), 'EACCES');
    try {
      expect((await s.retrySave()).ok).toBe(false);
    } finally {
      readable();
    }
    expect(readFileSync(join(dir, created), 'utf8')).toBe(theirs);
    expect(existsSync(journal)).toBe(true);
    expect(s.saveUnfinished).toBe(true);
    // Read once it can be: theirs is kept, and the page waits in Project health for the author to choose.
    expect((await s.retrySave()).ok).toBe(true);
    expect(readFileSync(join(dir, created), 'utf8')).toBe(theirs);
    expect(s.conflicts.map((c) => c.path)).toEqual([created]);
  });

  it('stops, never setting the save aside, when a version it writes cannot be read just now', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Kept for later' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    const journal = join(dir, '.siteorigin', 'journal.json');
    const [write] = (JSON.parse(readFileSync(journal, 'utf8')) as { writes: Array<{ blob: string }> }).writes;
    const readable = unreadable(join(dir, '.siteorigin', 'history', 'blobs', `${write.blob}.json`), 'EIO');
    try {
      expect((await s.retrySave()).ok).toBe(false);
    } finally {
      readable();
    }
    // Still there to finish, never set aside (which takes it away).
    expect(existsSync(journal)).toBe(true);
    expect(await s.retrySave()).toEqual({ ok: true, finished: true, notes: [expect.stringMatching(/^Finished an interrupted save/)] });
    expect(s.state.pages[home].seo.description).toBe('Kept for later');
  });

  it('holds again a file on record that a failed Retry let go of in memory alone, as a reopen does', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const path = `siteorigin/pages/${home}.json`;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Ours' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    // Changed outside the app meanwhile.
    const doc = JSON.parse(readFileSync(join(dir, path), 'utf8')) as { title: string };
    const theirs = `${JSON.stringify({ ...doc, title: 'Theirs' }, null, 2)}\n`;
    writeFileSync(join(dir, path), theirs);
    // The first Retry holds it and records the hold, then stops before the website's files are written.
    failOnce(s, 'publishGenerated');
    expect((await s.retrySave()).ok).toBe(false);
    expect(s.conflicts.map((c) => c.path)).toEqual([path]);
    // Let go of in memory alone, as a Retry that stopped while recording the holds again leaves it.
    (s as unknown as { releaseConflict(p: string): void }).releaseConflict(path);
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.conflicts.map((c) => c.path)).toEqual([path]);
    expect(readFileSync(join(dir, path), 'utf8')).toBe(theirs);
    expect(s.state.pages[home].seo.description).toBe('Ours');
    const reopened = await reopenedCopy(dir);
    expect(reopened.conflicts.map((c) => c.path)).toEqual([path]);
    expect(reopened.state).toEqual(s.state);
  });

  it('never lets go of a hold on record whose version cannot be read just now', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const path = `siteorigin/pages/${home}.json`;
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Ours' }] }, { label: 'Describe' })
    ).rejects.toThrow(/ENOSPC/);
    const doc = JSON.parse(readFileSync(join(dir, path), 'utf8')) as { title: string };
    const theirs = `${JSON.stringify({ ...doc, title: 'Theirs' }, null, 2)}\n`;
    writeFileSync(join(dir, path), theirs);
    failOnce(s, 'publishGenerated');
    expect((await s.retrySave()).ok).toBe(false);
    const [held] = (
      JSON.parse(readFileSync(join(dir, '.siteorigin', 'conflicts.json'), 'utf8')) as {
        conflicts: Array<{ path: string; builder: string }>;
      }
    ).conflicts;
    expect(held.path).toBe(path);
    // SiteOrigin Studio's version cannot be read as the holds are read back: Retry stops, and the hold stays.
    const readable = unreadable(join(dir, '.siteorigin', 'history', 'blobs', `${held.builder}.json`), 'EIO');
    try {
      expect((await s.retrySave()).ok).toBe(false);
    } finally {
      readable();
    }
    expect(s.conflicts.map((c) => c.path)).toEqual([path]);
    expect(s.saveUnfinished).toBe(true);
    expect((await s.retrySave()).ok).toBe(true);
    expect(s.conflicts.map((c) => c.path)).toEqual([path]);
    expect(readFileSync(join(dir, path), 'utf8')).toBe(theirs);
    expect(s.state.pages[home].seo.description).toBe('Ours');
  });

  it('never rolls an AI request back over a file it cannot read: it waits, then keeps the file found there', async () => {
    const { dir, s } = await make();
    const pages = new Set(Object.keys(s.state.pages));
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Team', route: '/team/' }] }, { label: 'Add page' })).ok).toBe(true);
    const team = Object.keys(s.state.pages).find((id) => !pages.has(id))!;
    const path = `siteorigin/pages/${team}.json`;
    await s.beginRun('run_gone');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.remove', pageId: team }] },
          { label: 'AI', source: 'ai', runId: 'run_gone', history: false }
        )
      ).ok
    ).toBe(true);
    expect(existsSync(join(dir, path))).toBe(false);
    failOnce(s, 'publishing', 'placeJournal');
    await expect(
      s.apply({ operations: [{ type: 'site.update', name: 'AI again' }] }, { label: 'AI', source: 'ai', runId: 'run_gone', history: false })
    ).rejects.toThrow(/ENOSPC/);
    expect(await s.abortRun()).toEqual({ restored: false });
    // Someone puts a page of their own where the AI deleted one, which cannot be read just now.
    const theirs = `${JSON.stringify({ written: 'elsewhere' })}\n`;
    writeFileSync(join(dir, path), theirs);
    const readable = unreadable(join(dir, path), 'EACCES');
    try {
      expect((await s.retrySave()).ok).toBe(false);
    } finally {
      readable();
    }
    expect(readFileSync(join(dir, path), 'utf8')).toBe(theirs);
    expect(existsSync(join(dir, '.siteorigin', 'sessions', 'active-run.json'))).toBe(true);
    expect(s.saveUnfinished).toBe(true);
    // Read once it can be: theirs is kept, and the page the AI deleted waits in Project health.
    expect((await s.retrySave()).ok).toBe(true);
    expect(readFileSync(join(dir, path), 'utf8')).toBe(theirs);
    expect(s.conflicts.map((c) => c.path)).toContain(path);
  });

  it('restarts the preview’s server for the files a stopped Undo had moved already, as a reopen does', async () => {
    const { dir, s } = await make();
    const lead = 'src/routes/api/lead/+server.ts';
    await s.beginRun('run_lead');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'Solar leads' }] },
          { label: 'AI', source: 'ai', runId: 'run_lead', history: false }
        )
      ).ok
    ).toBe(true);
    expect(
      await s.writeRunFiles('run_lead', [{ path: lead, expected: null, next: 'export const POST = () => new Response("ok");\n' }])
    ).toEqual({ ok: true });
    expect(
      await s.writeRunFiles('run_lead', [
        { path: ENV_NAMES_FILE, expected: null, next: '["CRM_URL"]\n' },
        { path: ENV_DECLARATIONS_FILE, expected: null, next: ENV_DECLARATIONS }
      ])
    ).toEqual({ ok: true });
    expect(await s.completeRun('AI: Solar lead endpoint')).toBe(true);
    const moved: string[][] = [];
    s.on('run-files', (paths: string[]) => moved.push(paths));
    // The files go back, then saving stops before it is told.
    failOnce(s, 'finishSave');
    await s.undoGroup('run_lead').catch(() => undefined);
    expect(s.saveUnfinished).toBe(true);
    for (const f of [lead, ENV_NAMES_FILE, ENV_DECLARATIONS_FILE]) expect(existsSync(join(dir, f)), f).toBe(false);
    expect(moved).toEqual([]);
    expect((await s.retrySave()).ok).toBe(true);
    expect(moved.map((paths) => [...paths].sort())).toEqual([[lead, ENV_DECLARATIONS_FILE, ENV_NAMES_FILE].sort()]);
    expect(s.state.site.name).toBe('Retry');
  });

  it('has nothing to retry when no save is unfinished', async () => {
    const { s } = await make();
    const revision = s.revision;
    expect(await s.retrySave()).toEqual({ ok: true, finished: false, notes: [] });
    expect(s.revision).toBe(revision);
  });
});
