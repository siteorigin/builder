import { SCHEMA_VERSION } from '@shared/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { HISTORY_LIMIT } from '@shared/api';
import type { AssetRecord } from '@shared/types';
import { LOCK_STALE_MS, ProjectLockedError, ProjectSession } from '../../src/main/project/session';
import { sha, toJson } from '../../src/main/project/fsutil';
import { claimLock } from '../../src/main/project/project-lock';
import { instancesOf } from '@engine/tree';
import { denyAccess } from './deny-access';
import { makeInstance } from '@engine/install';
import { nodeClass } from '@shared/component-names';
import { defFile } from '@shared/component-paths';
import { P, prop, tok } from '@catalogue/dsl';
import { foundationDesign, projectDesign, type DesignSpec } from './fixtures/packs';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-recovery-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Persist', false));
  return { dir, s };
}
async function reopen(dir: string, id = 'test', opts: { force?: boolean | string } = {}) {
  const s = await ProjectSession.open(dir, id, opts);
  open.push(s);
  return s;
}
const read = (dir: string, rel: string) => JSON.parse(readFileSync(join(dir, rel), 'utf8'));
const write = (dir: string, rel: string, v: unknown) => writeFileSync(join(dir, rel), toJson(v));
const SITE = 'siteorigin/site.json';

/** An AI run that renamed the site and added a page, with site.json then edited outside the app. */
async function runWithExternalEdit(addPage = false) {
  const { dir, s } = await make();
  await s.beginRun('run_a');
  const ops = [{ type: 'site.update' as const, name: 'AI name' }, ...(addPage ? [{ type: 'page.create' as const, title: 'AI page' }] : [])];
  const r = await s.apply({ operations: ops }, { label: 'AI', source: 'ai', runId: 'run_a', history: false });
  expect(r.ok).toBe(true);
  const site = read(dir, SITE);
  site.description = 'Edited in another editor';
  write(dir, SITE, site);
  return { dir, s };
}

describe('canonical conflicts (spec 18.5)', () => {
  it('reverts what it safely can, holds the changed file and blocks edits until the user chooses', async () => {
    const { dir, s } = await runWithExternalEdit(true);
    const aiPage = Object.values(s.state.pages).find((p) => p.title === 'AI page')!;
    const r = await s.abortRun();
    expect(r).toMatchObject({ restored: false, conflict: SITE });
    // The untouched-by-anyone-else page file is rolled back; site.json keeps its external version on disk.
    expect(existsSync(join(dir, `siteorigin/pages/${aiPage.id}.json`))).toBe(false);
    expect(read(dir, SITE).description).toBe('Edited in another editor');
    expect(s.state.site.name).toBe('Persist');
    expect(s.conflicts).toEqual([expect.objectContaining({ path: SITE, kind: 'canonical' })]);
    // Shown once: conflicts are not repeated as diagnostics.
    expect(s.diagnostics().some((d) => d.code === 'CONFLICT')).toBe(false);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'x' }] }, { label: 'x' })).error?.code).toBe('CONFLICT');
    expect((await s.undo()).error?.code).toBe('CONFLICT');
    // Keeping the external version would leave the AI page in the page order with no page file.
    const keep = await s.resolveConflict(SITE, 'keep');
    expect(keep.ok).toBe(false);
    expect(keep.message).toMatch(/inconsistent/);
    const restore = await s.resolveConflict(SITE, 'restore');
    expect(restore.ok).toBe(true);
    expect(read(dir, SITE).description).not.toBe('Edited in another editor');
    expect(readdirSync(join(dir, '.siteorigin/recovery')).some((f) => f.endsWith('.external'))).toBe(true);
    expect(s.conflicts).toEqual([]);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'After' }] }, { label: 'x' })).ok).toBe(true);
  });

  it('treats an external save of exactly what an AI change would write as a conflict, so cancelling cannot erase it', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_e');
    const site = read(dir, SITE);
    site.name = 'Same name';
    write(dir, SITE, site);
    const r = await s.apply(
      { operations: [{ type: 'site.update', name: 'Same name' }] },
      { label: 'AI', source: 'ai', runId: 'run_e', history: false }
    );
    expect(r.error?.code).toBe('CONFLICT');
    await s.abortRun();
    expect(read(dir, SITE).name).toBe('Same name');
  });

  it('keeps the external version when the project stays valid, as an undoable change', async () => {
    const { dir, s } = await runWithExternalEdit();
    await s.abortRun();
    const keep = await s.resolveConflict(SITE, 'keep');
    expect(keep).toEqual({ ok: true });
    expect(s.state.site.description).toBe('Edited in another editor');
    // The AI's rename was in the same file: keeping the external file keeps what that file says.
    expect(s.state.site.name).toBe(read(dir, SITE).name);
    expect(s.conflicts).toEqual([]);
    expect(s.historyInfo().undoLabel).toBe('Keep external change');
    // Undo puts SiteOrigin Studio's (pre-run) version back on disk; redo brings the external version again.
    expect((await s.undo()).ok).toBe(true);
    expect(read(dir, SITE).description).not.toBe('Edited in another editor');
    expect((await s.redo()).ok).toBe(true);
    expect(read(dir, SITE).description).toBe('Edited in another editor');
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'After' }] }, { label: 'x' })).ok).toBe(true);
  });

  it('accepts unrelated external edits while a conflict is held, without settling it', async () => {
    const { dir, s } = await runWithExternalEdit();
    await s.abortRun();
    const tokens = read(dir, 'siteorigin/tokens.json');
    tokens.overrides['color.brand'] = '#123456';
    write(dir, 'siteorigin/tokens.json', tokens);
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect(s.state.tokens.overrides['color.brand']).toBe('#123456');
    // site.json is still read as SiteOrigin Studio's version, and still waits for a decision.
    expect(s.state.site.description).not.toBe('Edited in another editor');
    expect(s.conflicts.map((c) => c.path)).toEqual([SITE]);
  });

  it('opens a project whose interrupted AI run conflicts, instead of deadlocking it', async () => {
    const { dir } = await runWithExternalEdit();
    // Crash: the run never completed or aborted.
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('Persist');
    expect(again.conflicts.map((c) => c.path)).toEqual([SITE]);
    // A reload that finds nothing new must not leave the project stuck: the conflict stays resolvable.
    expect((await again.reloadFromDisk()).ok).toBe(true);
    expect((await again.resolveConflict(SITE, 'keep')).ok).toBe(true);
    expect((await again.apply({ operations: [{ type: 'site.update', name: 'Unstuck' }] }, { label: 'x' })).ok).toBe(true);
  });

  it('remembers a held conflict across a restart, and drops it once the file is put back', async () => {
    const { dir, s } = await runWithExternalEdit();
    const before = (await s.abortRun()).conflict;
    expect(before).toBe(SITE);
    await s.close();
    const again = await reopen(dir);
    expect(again.conflicts.map((c) => c.path)).toEqual([SITE]);
    expect(again.state.site.description).not.toBe('Edited in another editor');
    // Put the file back by hand: the conflict settles on the next reload. The AI's rename also reached the shared
    // header and footer, which site.json holds, so they go back too.
    const site = read(dir, SITE);
    expect(JSON.stringify(site.shell)).toContain('AI name');
    site.description = again.state.site.description;
    site.name = again.state.site.name;
    site.shell = again.state.site.shell;
    write(dir, SITE, site);
    await again.reloadFromDisk();
    expect(again.conflicts).toEqual([]);
  });

  it('treats a file still holding an earlier batch of the run as the run’s own work (marker crash window)', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_b');
    await s.apply(
      { operations: [{ type: 'site.update', name: 'Batch one' }] },
      { label: 'AI', source: 'ai', runId: 'run_b', history: false }
    );
    const batchOne = readFileSync(join(dir, SITE), 'utf8');
    await s.apply(
      { operations: [{ type: 'site.update', name: 'Batch two' }] },
      { label: 'AI', source: 'ai', runId: 'run_b', history: false }
    );
    // Crash after the marker named batch two but before batch two reached the file.
    writeFileSync(join(dir, SITE), batchOne);
    await s.releaseLock();
    const again = await reopen(dir);
    expect(again.conflicts).toEqual([]);
    expect(again.state.site.name).toBe('Persist');
    expect(read(dir, SITE).name).toBe('Persist');
  });

  it('keeps a partly replayed save consistent instead of refusing to open', async () => {
    const { dir, s } = await make();
    // A batch that adds a page: site.json (page order) and the new page file.
    const r = await s.apply({ operations: [{ type: 'page.create', title: 'Journal page' }] }, { label: 'x' });
    const pageId = Object.values(s.state.pages).find((p) => p.title === 'Journal page')!.id;
    const pagePath = `siteorigin/pages/${pageId}.json`;
    const siteAfter = readFileSync(join(dir, SITE), 'utf8');
    const pageAfter = readFileSync(join(dir, pagePath), 'utf8');
    expect(r.ok).toBe(true);
    await s.undo();
    await s.close();
    const siteBefore = readFileSync(join(dir, SITE), 'utf8');
    // Crash: the journal says both files should change; neither did, and site.json was then edited elsewhere.
    const external = { ...JSON.parse(siteBefore), description: 'Edited elsewhere' };
    write(dir, SITE, external);
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(siteAfter)}.json`), siteAfter);
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(pageAfter)}.json`), pageAfter);
    writeFileSync(
      join(dir, '.siteorigin/journal.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        writes: [
          { path: SITE, blob: sha(siteAfter), before: sha(siteBefore) },
          { path: pagePath, blob: sha(pageAfter), before: null }
        ],
        deletes: []
      })
    );
    const again = await reopen(dir);
    // The documents in use are the whole batch; the external site.json waits for a decision.
    expect(again.state.site.pageOrder).toContain(pageId);
    expect(again.state.pages[pageId]).toBeDefined();
    expect(again.conflicts.map((c) => c.path)).toEqual([SITE]);
    expect(read(dir, SITE).description).toBe('Edited elsewhere');
    // The held version is on record before the journal is gone, so another crash cannot lose it.
    expect(existsSync(join(dir, '.siteorigin/conflicts.json'))).toBe(true);
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses to open with a plain reason while an interrupted save may not replace a document, and finishes it once it can (#4571)',
    async () => {
      const { dir, s } = await make();
      await s.close();
      const siteBefore = readFileSync(join(dir, SITE), 'utf8');
      const siteAfter = toJson({ ...JSON.parse(siteBefore), description: 'From the interrupted save' });
      writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(siteAfter)}.json`), siteAfter);
      writeFileSync(
        join(dir, '.siteorigin/journal.json'),
        JSON.stringify({
          schemaVersion: SCHEMA_VERSION,
          writes: [{ path: SITE, blob: sha(siteAfter), before: sha(siteBefore) }],
          deletes: []
        })
      );
      chmodSync(join(dir, SITE), 0o444);
      try {
        await expect(reopen(dir)).rejects.toThrow(/“site\.json” is read-only/);
        // Nothing of it was lost: the file is as it was, and the journal waits for an opening that can finish it.
        expect(readFileSync(join(dir, SITE), 'utf8')).toBe(siteBefore);
        expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(true);
      } finally {
        chmodSync(join(dir, SITE), 0o644);
      }
      const again = await reopen(dir);
      expect(again.state.site.description).toBe('From the interrupted save');
      expect(read(dir, SITE).description).toBe('From the interrupted save');
      expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
    }
  );

  it('recovers a run whose document was deleted outside the app, instead of refusing to open', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_c');
    await s.apply(
      { operations: [{ type: 'site.update', name: 'AI name' }] },
      { label: 'AI', source: 'ai', runId: 'run_c', history: false }
    );
    rmSync(join(dir, SITE));
    await s.releaseLock();
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('Persist');
    expect(again.conflicts.map((c) => c.path)).toEqual([SITE]);
    expect((await again.resolveConflict(SITE, 'restore')).ok).toBe(true);
    expect(read(dir, SITE).name).toBe('Persist');
  });
});

describe('an interrupted save that cannot be read (#1435)', () => {
  it('is never taken for none: the project does not open, and the journal is left as it was', async () => {
    const { dir, s } = await make();
    await s.close();
    // Something is in the journal's place, and cannot be read as one.
    mkdirSync(join(dir, '.siteorigin', 'journal.json'));
    await expect(reopen(dir)).rejects.toThrow(/interrupted save that could not be read/);
    expect(statSync(join(dir, '.siteorigin', 'journal.json')).isDirectory()).toBe(true);
    // Once it is out of the way, the project opens.
    rmSync(join(dir, '.siteorigin', 'journal.json'), { recursive: true });
    expect((await reopen(dir)).state.site.name).toBe('Persist');
  });

  it('opens a project whose journal is empty, setting it aside as a save that may have been part way (#6425)', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(join(dir, '.siteorigin', 'journal.json'), '');
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('Persist');
    expect(again.recoveryNotes.join(' ')).toMatch(/Part of it may already be in your files/);
    expect(again.saveFailure).toMatchObject({ kind: 'partial' });
    expect(existsSync(join(dir, '.siteorigin', 'journal.json'))).toBe(false);
    const aside = readdirSync(join(dir, '.siteorigin/recovery')).filter((f) => f.startsWith('journal-'));
    expect(aside.map((f) => readFileSync(join(dir, '.siteorigin/recovery', f), 'utf8'))).toEqual(['']);
  });
});

/**
 * A save of three documents (#6425) stopped after the first two were replaced, before the third: its journal and the
 * versions it was writing as the crash left them.
 */
async function stoppedPartWay() {
  const { dir, s } = await make();
  const [first, second] = s.state.site.pageOrder;
  await s.close();
  const paths = [`siteorigin/pages/${first}.json`, `siteorigin/pages/${second}.json`, SITE];
  const before = paths.map((p) => readFileSync(join(dir, p), 'utf8'));
  const after = before.map((t, i) =>
    toJson({ ...JSON.parse(t), ...(i < 2 ? { title: `Sunrise at 8 (${i})` } : { description: 'Sunrise at 8' }) })
  );
  for (const t of after) writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(t)}.json`), t);
  const journal = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    writes: paths.map((path, i) => ({ path, blob: sha(after[i]), before: sha(before[i]) })),
    deletes: []
  });
  writeFileSync(join(dir, '.siteorigin/journal.json'), journal);
  writeFileSync(join(dir, paths[0]), after[0]);
  writeFileSync(join(dir, paths[1]), after[1]);
  return { dir, paths, before, after, journal };
}

describe('an interrupted save stopped part way (#6425)', () => {
  it('stops opening on a version it cannot read just now, keeping the save to finish once it can', async () => {
    const { dir, paths, before, after, journal } = await stoppedPartWay();
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    let failed = 0;
    vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (!failed && String(args[0]).endsWith(`${sha(after[0])}.json`)) {
        failed++;
        throw Object.assign(new Error('injected read failure'), { code: 'EIO' });
      }
      return real(...args);
    }) as typeof fsp.readFile);
    await expect(reopen(dir)).rejects.toThrow(/could not be read just now/);
    expect(failed).toBe(1);
    vi.restoreAllMocks();
    // Nothing was set aside or changed: the journal waits for an opening that can finish it.
    expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
    expect(readFileSync(join(dir, paths[2]), 'utf8')).toBe(before[2]);
    expect(existsSync(join(dir, '.siteorigin/recovery/partial-save.json'))).toBe(false);
    const again = await reopen(dir);
    for (const [i, p] of paths.entries()) expect(readFileSync(join(dir, p), 'utf8')).toBe(after[i]);
    expect(again.state.site.description).toBe('Sunrise at 8');
    expect(again.saveFailure).toBeNull();
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  });

  it('sets a damaged journal aside saying part of it may be in the files, and says so until they are checked', async () => {
    const { dir, journal } = await stoppedPartWay();
    writeFileSync(join(dir, '.siteorigin/journal.json'), journal.slice(0, journal.length / 2));
    const again = await reopen(dir);
    const notes = again.recoveryNotes.join(' ');
    expect(notes).toMatch(/Part of it may already be in your files/);
    expect(notes).not.toMatch(/not changed/);
    expect(again.saveFailure).toMatchObject({ kind: 'partial' });
    // Where what is left of it was kept is said.
    const aside = readdirSync(join(dir, '.siteorigin/recovery')).filter((f) => f.startsWith('journal-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(dir, '.siteorigin/recovery', aside[0]), 'utf8')).toBe(journal.slice(0, journal.length / 2));
    expect(again.saveFailure!.message).toContain(`.siteorigin/recovery/${aside[0]}`);
    await again.close();
    // Every opening says so until the files are checked.
    const later = await reopen(dir);
    expect(later.saveFailure).toMatchObject({ kind: 'partial' });
    expect(await later.settlePartialSave()).toEqual({ ok: true });
    expect(later.saveFailure).toBeNull();
    await later.close();
    expect((await reopen(dir)).saveFailure).toBeNull();
  });

  it('names the files a save missing data may already have changed, and says nothing changed when none had', async () => {
    const { dir, paths, after } = await stoppedPartWay();
    rmSync(join(dir, '.siteorigin/history/blobs', `${sha(after[2])}.json`));
    // One it replaced has been saved again since by another editor, with other formatting: it is still not as it was.
    writeFileSync(join(dir, paths[0]), JSON.stringify(JSON.parse(after[0])));
    const again = await reopen(dir);
    const notes = again.recoveryNotes.join(' ');
    expect(notes).toContain(`It may already have changed ${paths[0]}, ${paths[1]},`);
    expect(notes).not.toMatch(/not changed/);
    expect(again.saveFailure).toMatchObject({ kind: 'partial', message: expect.stringContaining(paths[1]) });

    const untouched = await stoppedPartWay();
    writeFileSync(join(untouched.dir, untouched.paths[0]), untouched.before[0]);
    writeFileSync(join(untouched.dir, untouched.paths[1]), untouched.before[1]);
    rmSync(join(untouched.dir, '.siteorigin/history/blobs', `${sha(untouched.after[2])}.json`));
    const clean = await reopen(untouched.dir);
    expect(clean.recoveryNotes.join(' ')).toMatch(/Your files were not changed/);
    expect(clean.saveFailure).toBeNull();
  });

  it('sets aside a journal naming a file it should not touch as one that may have been part way', async () => {
    const { dir, paths, after } = await stoppedPartWay();
    writeFileSync(
      join(dir, '.siteorigin/journal.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        writes: [paths[0], paths[0]].map((path) => ({ path, blob: sha(after[0]), before: null })),
        deletes: []
      })
    );
    const again = await reopen(dir);
    expect(again.recoveryNotes.join(' ')).toMatch(/Part of it may already be in your files/);
    expect(again.saveFailure).toMatchObject({ kind: 'partial' });
  });

  it('stops opening on a version of a finished AI change it cannot read just now, never undoing the change for it', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun('run_t')).toBeNull();
    const ops = [{ type: 'site.update' as const, name: 'AI name' }];
    expect((await s.apply({ operations: ops }, { label: 'AI', source: 'ai', runId: 'run_t', history: false })).ok).toBe(true);
    // The app stops once the completion's journal is in place, before History is.
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('history.json')) throw Object.assign(new Error('injected crash'), { code: 'EIO' });
      return rename(from, to);
    });
    await s.completeRun('AI: test').catch(() => undefined);
    vi.restoreAllMocks();
    const journal = JSON.parse(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8'));
    expect(journal.finishRun).toBe('run_t');
    const step = journal.history.entries.find((e: { runId?: string }) => e.runId === 'run_t');
    const blob = (Object.values(step.docs)[0] as { after: string }).after;
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).endsWith(`${blob}.json`)) throw Object.assign(new Error('injected read failure'), { code: 'EIO' });
      return real(...args);
    }) as typeof fsp.readFile);
    await expect(reopen(dir, 'test', { force: true })).rejects.toThrow(/could not be read just now/);
    vi.restoreAllMocks();
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(true);
    const again = await reopen(dir, 'test', { force: true });
    expect(again.state.site.name).toBe('AI name');
    expect(again.historyInfo().entries.find((e) => e.runId === 'run_t')?.applied).toBe(true);
  });
});

/**
 * A Redo that created a page (#6409) stopped after its journal was in place, and another copy of the page arrived while
 * the project was closed: the journal still creates the file (`before: null`), which now holds someone else's newer text.
 */
async function interruptedCreation() {
  const { dir, s } = await make();
  const r = await s.apply({ operations: [{ type: 'page.create', title: 'Draft' }] }, { label: 'x' });
  expect(r.ok).toBe(true);
  const pageId = Object.values(s.state.pages).find((p) => p.title === 'Draft')!.id;
  const pagePath = `siteorigin/pages/${pageId}.json`;
  await s.close();
  const page = read(dir, pagePath);
  const local = toJson({ ...page, title: 'Confirmed local C334' });
  const later = toJson({ ...page, title: 'Later from Desktop L921' });
  writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(local)}.json`), local);
  const journal = JSON.stringify({
    schemaVersion: SCHEMA_VERSION,
    writes: [{ path: pagePath, blob: sha(local), before: null }],
    deletes: []
  });
  writeFileSync(join(dir, '.siteorigin/journal.json'), journal);
  writeFileSync(join(dir, pagePath), later);
  return { dir, pageId, pagePath, local, later, journal };
}

describe('an interrupted creation whose file cannot be read as the project opens (#6409)', () => {
  /** Once the file can be read, both versions are kept for the author to choose between. */
  async function offersBoth(dir: string, pagePath: string, later: string, pageId: string) {
    const again = await reopen(dir);
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(later);
    expect(again.conflicts.map((c) => c.path)).toEqual([pagePath]);
    expect(again.state.pages[pageId].title).toBe('Confirmed local C334');
    // On record before the journal went, so another crash cannot lose the version it was saving.
    expect(read(dir, '.siteorigin/conflicts.json')).toBeTruthy();
    expect(JSON.stringify(read(dir, '.siteorigin/conflicts.json'))).toContain(pagePath);
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  }

  /**
   * The next read of `rel` in `dir` that interrupted-save recovery makes fails once with `code`; returns how many reads
   * it has failed.
   */
  function failReadOnce(dir: string, rel: string, code: string | undefined, call: 'readFile' | 'readdir' = 'readFile') {
    const real = (fsp[call] as (...args: unknown[]) => Promise<unknown>).bind(fsp);
    const failed = { count: 0 };
    vi.spyOn(fsp, call).mockImplementation((async (...args: unknown[]) => {
      if (!failed.count && String(args[0]) === join(dir, rel) && new Error().stack?.includes('recoverJournal')) {
        failed.count++;
        throw Object.assign(new Error('injected read failure'), code === undefined ? {} : { code });
      }
      return real(...args);
    }) as never);
    return failed;
  }

  it.each([
    ['EIO', 'EIO'],
    ['EPERM', 'EPERM'],
    ['no error code', undefined]
  ])('never writes over a file it cannot read just now (%s), and offers both versions once it can', async (_, code) => {
    const { dir, pageId, pagePath, later, journal } = await interruptedCreation();
    const failed = failReadOnce(dir, pagePath, code);
    await expect(reopen(dir)).rejects.toThrow(`because ${pagePath} could not be read just now`);
    expect(failed.count).toBe(1);
    vi.restoreAllMocks();
    // The newer file and the interrupted save both wait for an opening that can read the file.
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(later);
    expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
    await offersBoth(dir, pagePath, later, pageId);
  });

  // Write-only to its owner, in a folder they may change: replacing it would succeed. Windows has no such mode.
  it.skipIf(process.platform === 'win32')(
    'never writes over a file its owner may not read, and offers both versions once they may',
    async () => {
      const { dir, pageId, pagePath, later, journal } = await interruptedCreation();
      chmodSync(join(dir, pagePath), 0o200);
      try {
        await expect(reopen(dir)).rejects.toThrow(/could not be read just now/);
      } finally {
        chmodSync(join(dir, pagePath), 0o644);
      }
      expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(later);
      expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
      await offersBoth(dir, pagePath, later, pageId);
    }
  );

  it('never takes a file it is deleting for gone while it cannot be read just now', async () => {
    const { dir, s } = await make();
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Draft' }] }, { label: 'x' })).ok).toBe(true);
    const pageId = Object.values(s.state.pages).find((p) => p.title === 'Draft')!.id;
    const pagePath = `siteorigin/pages/${pageId}.json`;
    await s.close();
    const siteBefore = readFileSync(join(dir, SITE), 'utf8');
    const siteAfter = toJson({ ...JSON.parse(siteBefore), pageOrder: read(dir, SITE).pageOrder.filter((id: string) => id !== pageId) });
    const page = readFileSync(join(dir, pagePath), 'utf8');
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(siteAfter)}.json`), siteAfter);
    const journal = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      writes: [{ path: SITE, blob: sha(siteAfter), before: sha(siteBefore) }],
      deletes: [{ path: pagePath, before: sha(page) }]
    });
    writeFileSync(join(dir, '.siteorigin/journal.json'), journal);
    failReadOnce(dir, pagePath, 'EIO');
    await expect(reopen(dir)).rejects.toThrow(/could not be read just now/);
    vi.restoreAllMocks();
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(page);
    expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
    // Once it can be read, the deletion is finished.
    const again = await reopen(dir);
    expect(existsSync(join(dir, pagePath))).toBe(false);
    expect(again.state.pages[pageId]).toBeUndefined();
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  });

  it('never deletes a collection while its entries cannot be listed just now', async () => {
    const { dir, s } = await make();
    const ops = [
      { type: 'collection.create' as const, collectionId: 'posts' },
      { type: 'entry.create' as const, collectionId: 'posts', entryId: 'en_soon', title: 'Coming soon' }
    ];
    expect((await s.apply({ operations: ops }, { label: 'x' })).ok).toBe(true);
    await s.close();
    const settingsPath = 'siteorigin/collections/posts/collection.json';
    const settings = readFileSync(join(dir, settingsPath), 'utf8');
    const journal = JSON.stringify({ schemaVersion: SCHEMA_VERSION, writes: [], deletes: [{ path: settingsPath, before: sha(settings) }] });
    writeFileSync(join(dir, '.siteorigin/journal.json'), journal);
    const failed = failReadOnce(dir, 'siteorigin/collections/posts/entries', 'EIO', 'readdir');
    await expect(reopen(dir)).rejects.toThrow(/could not be read just now/);
    expect(failed.count).toBe(1);
    vi.restoreAllMocks();
    expect(readFileSync(join(dir, settingsPath), 'utf8')).toBe(settings);
    expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
    // Once they can be listed, the collection stays with its entry.
    const again = await reopen(dir);
    expect(readFileSync(join(dir, settingsPath), 'utf8')).toBe(settings);
    expect(again.state.collections?.posts).toBeDefined();
  });

  it('never writes over a file that arrived after it looked, holding both versions instead', async () => {
    const { dir, pageId, pagePath, later } = await interruptedCreation();
    rmSync(join(dir, pagePath));
    // Not there when recovery looks, then synced in from another computer before the save's version replaces it.
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    let looked = 0;
    vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (!looked && String(args[0]) === join(dir, pagePath) && new Error().stack?.includes('recoverJournal')) {
        looked++;
        try {
          return await real(...args);
        } finally {
          writeFileSync(join(dir, pagePath), later);
        }
      }
      return real(...args);
    }) as typeof fsp.readFile);
    const again = await reopen(dir);
    expect(looked).toBe(1);
    vi.restoreAllMocks();
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(later);
    expect(again.conflicts.map((c) => c.path)).toEqual([pagePath]);
    expect(again.state.pages[pageId].title).toBe('Confirmed local C334');
  });

  it('stops on a version of a deleted component it cannot read just now, never taking it for one with no code file', async () => {
    const { dir, s } = await make();
    await s.close();
    // A save deleting a code component, whose definition is already gone: what its stored version names decides
    // whether the deletion was made outside the app.
    const defPath = 'siteorigin/components/cmp_gone/component.json';
    const sourcePath = 'src/lib/siteorigin/custom/Gone.svelte';
    const def = toJson({ id: 'cmp_gone', kind: 'code', sourcePath });
    const source = '<p>Gone</p>\n';
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(def)}.json`), def);
    mkdirSync(join(dir, 'src/lib/siteorigin/custom'), { recursive: true });
    writeFileSync(join(dir, sourcePath), source);
    const journal = JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      writes: [],
      deletes: [
        { path: sourcePath, before: sha(source) },
        { path: defPath, before: sha(def) }
      ]
    });
    writeFileSync(join(dir, '.siteorigin/journal.json'), journal);
    const failed = failReadOnce(dir, `.siteorigin/history/blobs/${sha(def)}.json`, 'EIO');
    await expect(reopen(dir)).rejects.toThrow(/could not be read just now/);
    expect(failed.count).toBe(1);
    vi.restoreAllMocks();
    expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
    await reopen(dir);
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  });

  it('never brings back a component definition beside its code file that cannot be read just now', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun('run_gone')).toBeNull();
    await s.releaseLock();
    // The run removed a code component's definition; while the app was closed the definition went outside the app,
    // its code file still there. A run's delete removes the code file first, so this was not the run's.
    const defPath = 'siteorigin/components/cmp_gone/component.json';
    const sourcePath = 'src/lib/siteorigin/custom/Gone.svelte';
    const def = toJson({ schemaVersion: SCHEMA_VERSION, id: 'cmp_gone', kind: 'code', sourcePath });
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(def)}.json`), def);
    mkdirSync(join(dir, 'src/lib/siteorigin/custom'), { recursive: true });
    writeFileSync(join(dir, sourcePath), '<p>Gone</p>\n');
    const marker = read(dir, '.siteorigin/sessions/active-run.json');
    write(dir, '.siteorigin/sessions/active-run.json', { ...marker, paths: { [defPath]: { before: sha(def), after: null } } });
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === join(dir, sourcePath) && new Error().stack?.includes('recoverInterruptedRun'))
        throw Object.assign(new Error('injected read failure'), { code: 'EIO' });
      return real(...args);
    }) as typeof fsp.readFile);
    // The stand-in definition is no whole component, so the project does not load past recovery either way.
    await reopen(dir, 'test', { force: true }).catch(() => undefined);
    vi.restoreAllMocks();
    // Never written back: held, on record, as a change made outside the app.
    expect(existsSync(join(dir, defPath))).toBe(false);
    expect(JSON.stringify(read(dir, '.siteorigin/conflicts.json'))).toContain(defPath);
  });

  it('never deletes a file synced in while it was finishing the deletion', async () => {
    const { dir, s } = await make();
    expect((await s.apply({ operations: [{ type: 'collection.create', collectionId: 'posts' }] }, { label: 'x' })).ok).toBe(true);
    await s.close();
    const settingsPath = 'siteorigin/collections/posts/collection.json';
    const settings = readFileSync(join(dir, settingsPath), 'utf8');
    const later = toJson({ ...JSON.parse(settings), name: 'Later from Desktop L921' });
    writeFileSync(
      join(dir, '.siteorigin/journal.json'),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, writes: [], deletes: [{ path: settingsPath, before: sha(settings) }] })
    );
    // Another computer's settings land while recovery lists the collection's entries, after it checked the file.
    const real = fsp.readdir.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    let listed = 0;
    vi.spyOn(fsp, 'readdir').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]) === join(dir, 'siteorigin/collections/posts/entries') && new Error().stack?.includes('recoverJournal')) {
        listed++;
        writeFileSync(join(dir, settingsPath), later);
      }
      return real(...args);
    }) as never);
    const again = await reopen(dir);
    vi.restoreAllMocks();
    expect(listed).toBe(1);
    expect(readFileSync(join(dir, settingsPath), 'utf8')).toBe(later);
    expect(again.conflicts.map((c) => c.path)).toEqual([settingsPath]);
  });

  it('still finishes the creation when the file is not there', async () => {
    const { dir, pageId, pagePath, local } = await interruptedCreation();
    rmSync(join(dir, pagePath));
    const again = await reopen(dir);
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(local);
    expect(again.conflicts).toEqual([]);
    expect(again.state.pages[pageId].title).toBe('Confirmed local C334');
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  });
});

describe('a held version that cannot be read just now (#6430)', () => {
  const CONFLICTS = '.siteorigin/conflicts.json';
  const blobAt = (dir: string, text: string) => join(dir, '.siteorigin/history/blobs', `${sha(text)}.json`);

  /**
   * Two documents held in conflict on record, as a closed project leaves them: site.json, whose file has since been put
   * back to SiteOrigin Studio's version, and a page whose file another author changed.
   */
  async function twoHolds() {
    const { dir, s } = await make();
    const pagePath = `siteorigin/pages/${Object.keys(s.state.pages)[0]}.json`;
    await s.close();
    const siteText = readFileSync(join(dir, SITE), 'utf8');
    const draft = toJson({ ...read(dir, pagePath), title: 'Private supper Correct 805' });
    write(dir, pagePath, { ...read(dir, pagePath), title: 'Other author 42' });
    const other = readFileSync(join(dir, pagePath), 'utf8');
    writeFileSync(blobAt(dir, siteText), siteText);
    writeFileSync(blobAt(dir, draft), draft);
    const record = toJson({
      conflicts: [
        { path: SITE, reason: 'Changed outside SiteOrigin Studio.', builder: sha(siteText) },
        { path: pagePath, reason: 'Changed outside SiteOrigin Studio.', builder: sha(draft) }
      ]
    });
    writeFileSync(join(dir, CONFLICTS), record);
    return { dir, pagePath, draft, other, record };
  }

  /**
   * A page added outside the app while SiteOrigin Studio holds the site without it: both held on record, the page as a
   * removal (SiteOrigin Studio's version has no such file).
   */
  async function removalHeld() {
    const { dir, s } = await make();
    const siteBefore = readFileSync(join(dir, SITE), 'utf8');
    await s.apply({ operations: [{ type: 'page.create', title: 'Added elsewhere' }] }, { label: 'x' });
    const pageId = Object.values(s.state.pages).find((p) => p.title === 'Added elsewhere')!.id;
    const pagePath = `siteorigin/pages/${pageId}.json`;
    await s.close();
    writeFileSync(blobAt(dir, siteBefore), siteBefore);
    writeFileSync(
      join(dir, CONFLICTS),
      toJson({
        conflicts: [
          { path: SITE, reason: 'Changed outside SiteOrigin Studio.', builder: sha(siteBefore) },
          { path: pagePath, reason: 'Changed outside SiteOrigin Studio.', builder: null }
        ]
      })
    );
    return { dir, pagePath, page: readFileSync(join(dir, pagePath), 'utf8') };
  }

  it('does not open, and forgets no choice, while the version held for another file cannot be read', async () => {
    const { dir, pagePath, draft, other, record } = await twoHolds();
    const restore = denyAccess(blobAt(dir, draft), 'read');
    try {
      await expect(reopen(dir)).rejects.toThrow(/could not be read, so the project was not opened/);
    } finally {
      restore();
    }
    // Settling site.json saved nothing over the record: the draft's choice is still there to make.
    expect(readFileSync(join(dir, CONFLICTS), 'utf8')).toBe(record);
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(other);
    const again = await reopen(dir);
    expect(again.conflicts.map((c) => c.path)).toEqual([pagePath]);
    expect((await again.compareConflict(pagePath)).builder).toEqual({ state: 'text', text: draft });
    expect(readFileSync(join(dir, CONFLICTS), 'utf8')).toContain(sha(draft));
  });

  it('skips a held version with something other than a file in its place, as one gone, and opens', async () => {
    const { dir, pagePath, draft } = await twoHolds();
    rmSync(blobAt(dir, draft));
    mkdirSync(blobAt(dir, draft));
    const again = await reopen(dir);
    expect(again.conflicts.map((c) => c.path)).not.toContain(pagePath);
  });

  it('never takes a file an interrupted AI run created, and that cannot be read just now, for one already removed', async () => {
    const { dir, s } = await runWithExternalEdit(true);
    const pagePath = `siteorigin/pages/${Object.values(s.state.pages).find((p) => p.title === 'AI page')!.id}.json`;
    const page = readFileSync(join(dir, pagePath), 'utf8');
    // Crash mid-run, and the page the run created cannot be read as the project reopens.
    const restore = denyAccess(join(dir, pagePath), 'read');
    try {
      await reopen(dir).then(
        (again) => again.close(),
        () => undefined
      );
    } finally {
      restore();
    }
    // Whatever that opening did, the page is not let go of as removed: it is held, or the run is undone once it can be read.
    const again = await reopen(dir);
    const held = again.conflicts.some((c) => c.path === pagePath && c.builderMissing);
    const undone = !existsSync(join(dir, pagePath));
    expect(held || undone).toBe(true);
    if (held) expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(page);
  });

  it('does not open while the list of files in conflict cannot be read, and leaves it as it was', async () => {
    const { dir, pagePath, record } = await twoHolds();
    const restore = denyAccess(join(dir, CONFLICTS), 'read');
    try {
      await expect(reopen(dir)).rejects.toThrow(/list of files in conflict .* could not be read/);
    } finally {
      restore();
    }
    expect(readFileSync(join(dir, CONFLICTS), 'utf8')).toBe(record);
    expect((await reopen(dir)).conflicts.map((c) => c.path)).toEqual([pagePath]);
  });

  it('never takes a file it cannot read for one put back to a removal SiteOrigin Studio holds', async () => {
    const { dir, pagePath } = await removalHeld();
    const restore = denyAccess(join(dir, pagePath), 'read');
    try {
      // However the opening goes with the page unreadable, the removal is still held on record.
      await reopen(dir).then(
        (s) => s.close(),
        () => undefined
      );
    } finally {
      restore();
    }
    const record = JSON.parse(readFileSync(join(dir, CONFLICTS), 'utf8'));
    expect(record.conflicts).toContainEqual(expect.objectContaining({ path: pagePath, builder: null }));
    const again = await reopen(dir);
    expect(again.conflicts).toContainEqual(expect.objectContaining({ path: pagePath, builderMissing: true }));
  });

  it('keeps holding a file it cannot read when the project reads its files back', async () => {
    const { dir, pagePath, page } = await removalHeld();
    const s = await reopen(dir);
    expect(s.conflicts.map((c) => c.path).sort()).toEqual([pagePath, SITE].sort());
    const restore = denyAccess(join(dir, pagePath), 'read');
    try {
      await s.reloadFromDisk();
    } finally {
      restore();
    }
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: pagePath, builderMissing: true }));
    expect(JSON.parse(readFileSync(join(dir, CONFLICTS), 'utf8')).conflicts).toContainEqual(
      expect.objectContaining({ path: pagePath, builder: null })
    );
    expect(readFileSync(join(dir, pagePath), 'utf8')).toBe(page);
  });
});

describe('an interrupted AI change whose checkpoint cannot be read as the project opens (#6442)', () => {
  const MARKER = '.siteorigin/sessions/active-run.json';
  /** An ordinary edit, then an AI request that renamed the site and stopped with the app (its marker still there). */
  async function crashedRun() {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Mine' }] }, { label: 'Describe' })).ok).toBe(
      true
    );
    await s.beginRun('run_unread');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'Draft name' }] },
          { label: 'AI', source: 'ai', runId: 'run_unread', history: false }
        )
      ).ok
    ).toBe(true);
    const before = read(dir, MARKER).paths[SITE].before as string;
    await s.releaseLock();
    return { dir, home, blob: join(dir, '.siteorigin', 'history', 'blobs', `${before}.json`) };
  }

  it('is never taken for finished: the save is unfinished until Retry rolls it back', async () => {
    const { dir, home, blob } = await crashedRun();
    const readable = denyAccess(blob, 'read');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      // Left as it is, and still recorded as interrupted: never offered as a conflict that is not there.
      expect(existsSync(join(dir, MARKER))).toBe(true);
      expect(read(dir, SITE).name).toBe('Draft name');
      expect(again.conflicts).toEqual([]);
      expect(again.saveUnfinished).toBe(true);
      expect(again.recoveryNotes.join(' ')).toMatch(/could not be read/);
      expect(again.recoveryNotes.join(' ')).not.toMatch(/changed outside/);
      // Nothing is decided for the owner meanwhile: no Undo of the earlier edit, no new change.
      expect((await again.undo()).ok).toBe(false);
      expect(again.state.pages[home].seo.description).toBe('Mine');
      expect((await again.apply({ operations: [{ type: 'site.update', name: 'Other' }] }, { label: 'x' })).ok).toBe(false);
      // A Retry while it still cannot be read says so, and leaves the run to roll back.
      const retried = await again.retrySave();
      expect(retried.ok).toBe(false);
      expect(retried.ok === false && retried.message).toMatch(/could not be read/);
      expect(retried.ok === false && retried.message).not.toMatch(/written to/);
      expect(existsSync(join(dir, MARKER))).toBe(true);
      expect(read(dir, SITE).name).toBe('Draft name');
    } finally {
      readable();
    }
    expect((await again.retrySave()).ok).toBe(true);
    expect(again.saveUnfinished).toBe(false);
    expect(again.state.site.name).toBe('Persist');
    expect(read(dir, SITE).name).toBe('Persist');
    expect(existsSync(join(dir, MARKER))).toBe(false);
    expect(again.state.pages[home].seo.description).toBe('Mine');
  });

  it('rolls it back on a later reopen once it can be read', async () => {
    const { dir, blob } = await crashedRun();
    const readable = denyAccess(blob, 'read');
    try {
      const again = await reopen(dir);
      expect(again.saveUnfinished).toBe(true);
      await again.close();
    } finally {
      readable();
    }
    expect(existsSync(join(dir, MARKER))).toBe(true);
    const later = await reopen(dir);
    expect(later.saveUnfinished).toBe(false);
    expect(later.state.site.name).toBe('Persist');
    expect(read(dir, SITE).name).toBe('Persist');
    expect(existsSync(join(dir, MARKER))).toBe(false);
  });

  it('keeps a run whose record cannot be read as unfinished too', async () => {
    const { dir } = await crashedRun();
    const readable = denyAccess(join(dir, MARKER), 'read');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      expect(again.saveUnfinished).toBe(true);
      expect(again.recoveryNotes.join(' ')).toMatch(/could not be read/);
      expect(read(dir, SITE).name).toBe('Draft name');
    } finally {
      readable();
    }
    expect(existsSync(join(dir, MARKER))).toBe(true);
    expect((await again.retrySave()).ok).toBe(true);
    expect(read(dir, SITE).name).toBe('Persist');
    expect(existsSync(join(dir, MARKER))).toBe(false);
  });

  // The app only ever writes its record whole, so one read short (or empty) is a read that failed, never no run (#6529).
  for (const [kind, cut] of [
    ['cut short', (t: string) => t.slice(0, 40)],
    ['empty', () => ''],
    ['as JSON of another shape', () => JSON.stringify({ id: 'run_unread', paths: { [SITE]: {} } })]
  ] as const)
    it(`keeps a run whose record reads back ${kind} as unfinished, never discarding it`, async () => {
      const { dir, home } = await crashedRun();
      const whole = readFileSync(join(dir, MARKER), 'utf8');
      writeFileSync(join(dir, MARKER), cut(whole));
      const again = await reopen(dir);
      // The record is left as it is, the run is not taken for finished, and nothing more is saved meanwhile.
      expect(readFileSync(join(dir, MARKER), 'utf8')).toBe(cut(whole));
      expect(read(dir, SITE).name).toBe('Draft name');
      expect(again.saveUnfinished).toBe(true);
      expect(again.recoveryNotes.join(' ')).toMatch(/could not be read/);
      expect((await again.undo()).ok).toBe(false);
      expect(again.state.pages[home].seo.description).toBe('Mine');
      // A Retry while it still reads short says so, and leaves the record for one that can read it.
      const retried = await again.retrySave();
      expect(retried.ok).toBe(false);
      expect(retried.ok === false && retried.message).toMatch(/could not be read/);
      expect(existsSync(join(dir, MARKER))).toBe(true);
      expect(read(dir, SITE).name).toBe('Draft name');
      // Read whole, it rolls the run back.
      writeFileSync(join(dir, MARKER), whole);
      expect((await again.retrySave()).ok).toBe(true);
      expect(again.saveUnfinished).toBe(false);
      expect(read(dir, SITE).name).toBe('Persist');
      expect(existsSync(join(dir, MARKER))).toBe(false);
      expect(again.state.pages[home].seo.description).toBe('Mine');
    });

  /** Every read of the run's record returns only its first 40 bytes, with no error, while the file stays whole. */
  function readMarkerShort() {
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      const got = await real(...args);
      return String(args[0]).endsWith('active-run.json') ? (got as string | Buffer).slice(0, 40) : got;
    }) as typeof fsp.readFile);
  }

  it('leaves a whole record on disk as it is when it reads back short, and rolls the run back from a whole read', async () => {
    const { dir, home } = await crashedRun();
    const whole = readFileSync(join(dir, MARKER), 'utf8');
    readMarkerShort();
    const again = await reopen(dir);
    expect(again.saveUnfinished).toBe(true);
    expect(again.recoveryNotes.join(' ')).toMatch(/could not be read/);
    expect((await again.retrySave()).ok).toBe(false);
    vi.restoreAllMocks();
    expect(readFileSync(join(dir, MARKER), 'utf8')).toBe(whole);
    expect(read(dir, SITE).name).toBe('Draft name');
    expect((await again.retrySave()).ok).toBe(true);
    expect(again.saveUnfinished).toBe(false);
    expect(read(dir, SITE).name).toBe('Persist');
    expect(existsSync(join(dir, MARKER))).toBe(false);
    expect(again.state.pages[home].seo.description).toBe('Mine');
  });

  it('still finishes a save of the run’s own beside a record that reads back cut short, leaving the run to roll back', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_mid');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'Draft name' }] },
          { label: 'AI', source: 'ai', runId: 'run_mid', history: false }
        )
      ).ok
    ).toBe(true);
    // The run's next save lands its journal (a new page and the order naming it), and the app goes down at once.
    const session = s as unknown as { placeJournal: (...a: unknown[]) => Promise<void> };
    const place = session.placeJournal.bind(s);
    vi.spyOn(session, 'placeJournal').mockImplementation(async (...a: unknown[]) => {
      await place(...a);
      throw new Error('injected crash');
    });
    await s
      .apply({ operations: [{ type: 'page.create', title: 'AI page' }] }, { label: 'AI', source: 'ai', runId: 'run_mid', history: false })
      .catch(() => undefined);
    vi.restoreAllMocks();
    await s.releaseLock();
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(true);
    const whole = readFileSync(join(dir, MARKER), 'utf8');
    writeFileSync(join(dir, MARKER), whole.slice(0, 40));
    // The save is finished, so the project opens with its documents in step; the run waits, its record kept.
    const again = await reopen(dir, 'test', { force: true });
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
    expect(again.saveUnfinished).toBe(true);
    expect(readFileSync(join(dir, MARKER), 'utf8')).toBe(whole.slice(0, 40));
    writeFileSync(join(dir, MARKER), whole);
    expect((await again.retrySave()).ok).toBe(true);
    expect(read(dir, SITE).name).toBe('Persist');
    expect(Object.values(again.state.pages).map((p) => p.title)).not.toContain('AI page');
  });

  it('decides nothing of a finished run beside a record that reads back short: a whole read finishes it', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun('run_done')).toBeNull();
    const ops = [{ type: 'site.update' as const, name: 'AI name' }];
    expect((await s.apply({ operations: ops }, { label: 'AI', source: 'ai', runId: 'run_done', history: false })).ok).toBe(true);
    // The app stops once the completion's journal is in place, before History is.
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('history.json')) throw Object.assign(new Error('injected crash'), { code: 'EIO' });
      return rename(from, to);
    });
    await s.completeRun('AI: test').catch(() => undefined);
    vi.restoreAllMocks();
    await s.releaseLock();
    const journal = readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8');
    const whole = readFileSync(join(dir, MARKER), 'utf8');
    expect(JSON.parse(journal).finishRun).toBe('run_done');
    // Only the save's own read of the record is short; every other read, the run's rollback among them, is whole.
    // Neither the completion nor the rollback is decided from the short read, so the whole one after never undoes a
    // request that had finished.
    const real = fsp.readFile.bind(fsp) as (...args: unknown[]) => Promise<unknown>;
    let short = 0;
    vi.spyOn(fsp, 'readFile').mockImplementation((async (...args: unknown[]) => {
      const journalRead = String(args[0]).endsWith('active-run.json') && /recoverJournal/.test(new Error().stack ?? '');
      const got = await real(...args);
      if (!journalRead) return got;
      short++;
      return (got as string | Buffer).slice(0, 40);
    }) as typeof fsp.readFile);
    const again = await reopen(dir, 'test', { force: true });
    expect(short).toBe(1);
    expect(again.saveUnfinished).toBe(true);
    expect(read(dir, SITE).name).toBe('AI name');
    // A Retry while it still reads short stops, deciding nothing.
    expect((await again.retrySave()).ok).toBe(false);
    expect(short).toBe(2);
    vi.restoreAllMocks();
    expect(again.recoveryNotes.join(' ')).toMatch(/could not be read/);
    expect(readFileSync(join(dir, '.siteorigin/journal.json'), 'utf8')).toBe(journal);
    expect(readFileSync(join(dir, MARKER), 'utf8')).toBe(whole);
    expect(read(dir, SITE).name).toBe('AI name');
    expect((await again.retrySave()).ok).toBe(true);
    expect(read(dir, SITE).name).toBe('AI name');
    expect(again.historyInfo().entries.find((e) => e.runId === 'run_done')?.applied).toBe(true);
    expect(existsSync(join(dir, MARKER))).toBe(false);
    expect(existsSync(join(dir, '.siteorigin/journal.json'))).toBe(false);
  });

  it('changes none of its files until every one can be rolled back, so its documents stay in step', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_page');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.create', title: 'AI page' }] },
          { label: 'AI', source: 'ai', runId: 'run_page', history: false }
        )
      ).ok
    ).toBe(true);
    const marker = read(dir, MARKER);
    const page = Object.keys(marker.paths).find((p) => p.startsWith('siteorigin/pages/') && marker.paths[p].before === null)!;
    await s.releaseLock();
    // The page order the run wrote names the page it added: removing the page alone would leave it naming none.
    const readable = denyAccess(join(dir, '.siteorigin/history/blobs', `${marker.paths[SITE].before}.json`), 'read');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      expect(again.saveUnfinished).toBe(true);
      expect(existsSync(join(dir, page))).toBe(true);
    } finally {
      readable();
    }
    expect((await again.retrySave()).ok).toBe(true);
    expect(existsSync(join(dir, page))).toBe(false);
    expect(Object.values(again.state.pages).some((p) => p.title === 'AI page')).toBe(false);
  });

  it('puts back a project file the run changed with Retry, and tells the preview', async () => {
    const { dir, s } = await make();
    const quote = 'src/routes/api/quote/+server.js';
    mkdirSync(join(dir, 'src/routes/api/quote'), { recursive: true });
    writeFileSync(join(dir, quote), 'v1');
    await s.beginRun('run_quote');
    expect(await s.writeRunFiles('run_quote', [{ path: quote, expected: 'v1', next: 'v2' }])).toEqual({ ok: true });
    const before = read(dir, MARKER).files[quote].before as string;
    await s.releaseLock();
    const readable = denyAccess(join(dir, '.siteorigin/history/blobs', `${before}.json`), 'read');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      expect(again.saveUnfinished).toBe(true);
      expect(readFileSync(join(dir, quote), 'utf8')).toBe('v2');
    } finally {
      readable();
    }
    const told: string[][] = [];
    again.on('run-files', (paths: string[]) => told.push(paths));
    expect((await again.retrySave()).ok).toBe(true);
    expect(readFileSync(join(dir, quote), 'utf8')).toBe('v1');
    expect(told.flat()).toContain(quote);
  });

  it('never waits on a version it does not need: one of a file already back as it was', async () => {
    const { dir, s } = await make();
    const quote = 'src/routes/api/quote/+server.js';
    mkdirSync(join(dir, 'src/routes/api/quote'), { recursive: true });
    writeFileSync(join(dir, quote), 'v1');
    await s.beginRun('run_back');
    expect(await s.writeRunFiles('run_back', [{ path: quote, expected: 'v1', next: 'v2' }])).toEqual({ ok: true });
    expect(await s.writeRunFiles('run_back', [{ path: quote, expected: 'v2', next: 'v1' }])).toEqual({ ok: true });
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'Draft name' }] },
          { label: 'AI', source: 'ai', runId: 'run_back', history: false }
        )
      ).ok
    ).toBe(true);
    const blob = join(dir, '.siteorigin/history/blobs', `${read(dir, MARKER).files[quote].before}.json`);
    await s.releaseLock();
    const readable = denyAccess(blob, 'read');
    try {
      const again = await reopen(dir);
      expect(again.saveUnfinished).toBe(false);
      expect(again.state.site.name).toBe('Persist');
    } finally {
      // Named by nothing once the run is rolled back, it may be collected.
      if (existsSync(blob)) readable();
    }
    expect(existsSync(join(dir, MARKER))).toBe(false);
    expect(readFileSync(join(dir, quote), 'utf8')).toBe('v1');
  });

  it('never holds a page it removed as missing: Retry puts it back', async () => {
    const { dir, s } = await make();
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Team', route: '/team/' }] }, { label: 'Add page' })).ok).toBe(true);
    const team = Object.values(s.state.pages).find((p) => p.title === 'Team')!.id;
    await s.close();
    // Recorded as saved by the sweep of an opening.
    const s2 = await reopen(dir);
    await s2.beginRun('run_page_gone');
    const ops = [
      { type: 'page.remove' as const, pageId: team },
      { type: 'site.update' as const, name: 'Draft name' }
    ];
    expect((await s2.apply({ operations: ops }, { label: 'AI', source: 'ai', runId: 'run_page_gone', history: false })).ok).toBe(true);
    const before = read(dir, MARKER).paths[SITE].before as string;
    await s2.releaseLock();
    const readable = denyAccess(join(dir, '.siteorigin/history/blobs', `${before}.json`), 'read');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      expect(again.saveUnfinished).toBe(true);
      expect(again.conflicts).toEqual([]);
    } finally {
      readable();
    }
    expect((await again.retrySave()).ok).toBe(true);
    expect(again.conflicts).toEqual([]);
    expect(existsSync(join(dir, `siteorigin/pages/${team}.json`))).toBe(true);
    expect(again.state.pages[team]?.title).toBe('Team');
    expect(again.state.site.name).toBe('Persist');
  });

  it('takes a folder in the place of its record as damaged, and opens as before', async () => {
    const { dir, s } = await make();
    await s.close();
    mkdirSync(join(dir, MARKER));
    const again = await reopen(dir);
    expect(again.saveUnfinished).toBe(false);
    expect(again.state.site.name).toBe('Persist');
  });

  it('rolls back as before when it can be read', async () => {
    const { dir } = await crashedRun();
    const again = await reopen(dir);
    expect(again.saveUnfinished).toBe(false);
    expect(again.state.site.name).toBe('Persist');
    expect(existsSync(join(dir, MARKER))).toBe(false);
  });
});

describe('generated files edited outside the app', () => {
  it('drops the editor variant so the preview shows the external version', async () => {
    const { dir, s } = await make();
    const rel = 'src/routes/about/+page.svelte';
    expect(existsSync(join(dir, '.siteorigin/cache/dev', rel))).toBe(true);
    writeFileSync(join(dir, rel), '<h1>Hand edited</h1>\n');
    const aboutId = s.state.site.pageOrder[1];
    await s.apply({ operations: [{ type: 'page.update', pageId: aboutId, title: 'About us' }] }, { label: 'Rename' });
    expect(s.conflicts).toEqual([expect.objectContaining({ path: rel, kind: 'generated' })]);
    expect(existsSync(join(dir, '.siteorigin/cache/dev', rel))).toBe(false);
    // The preview compares the project file with this list to tell an outside edit from SiteOrigin Studio's own file.
    const hashes = () => JSON.parse(readFileSync(join(dir, '.siteorigin/cache/dev/.clean-hashes.json'), 'utf8'));
    expect(hashes()[rel]).not.toBe(sha(readFileSync(join(dir, rel), 'utf8')));
    expect((await s.resolveConflict(rel, 'restore')).ok).toBe(true);
    expect(hashes()[rel]).toBe(sha(readFileSync(join(dir, rel), 'utf8')));
    expect(existsSync(join(dir, '.siteorigin/cache/dev', rel))).toBe(true);
    expect(s.conflicts).toEqual([]);
  });
});

describe('project lock', () => {
  const lockFile = (dir: string) => join(dir, '.siteorigin/lock.json');
  const age = (dir: string, ms: number) => {
    const t = new Date(Date.now() - ms);
    utimesSync(lockFile(dir), t, t);
  };

  it('honours a fresh lock from another computer, and offers an unlock', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(
      lockFile(dir),
      JSON.stringify({ pid: 1, host: 'studio-imac.local', instance: 'other', started: new Date().toISOString() })
    );
    const err = await ProjectSession.open(dir, 'me').catch((e) => e);
    expect(err).toBeInstanceOf(ProjectLockedError);
    expect(err.owner.host).toBe('studio-imac.local');
    const forced = await reopen(dir, 'me', { force: true });
    expect(JSON.parse(readFileSync(lockFile(dir), 'utf8')).instance).toBe('me');
    expect(forced.readOnly).toBeNull();
  });

  /** Move this process's monotonic clock on, as if it had been watching the lock for `ms`. */
  const later = (ms: number) => {
    const t = performance.now() + ms;
    vi.spyOn(performance, 'now').mockReturnValue(t);
  };

  it('expires a lock that has stopped changing, whatever host or PID it names', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(lockFile(dir), JSON.stringify({ pid: process.pid, host: 'old-hostname.local', instance: 'gone' }));
    age(dir, LOCK_STALE_MS + 1000);
    // Another computer's lock time says nothing on this clock: it is stale once it has been seen unchanged for long enough.
    expect(await ProjectSession.open(dir, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    later(LOCK_STALE_MS + 1000);
    await reopen(dir, 'me');
    // Same host, a live PID (pid reuse), but no heartbeat: also stale once it has stopped changing.
    const { dir: dir2, s: s2 } = await make();
    await s2.close();
    writeFileSync(lockFile(dir2), JSON.stringify({ pid: process.pid, host: hostname(), instance: 'gone' }));
    expect(await ProjectSession.open(dir2, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    later(2 * LOCK_STALE_MS + 2000);
    await reopen(dir2, 'me');
    // Same host, a process that is gone: stale at once.
    const { dir: dir3, s: s3 } = await make();
    await s3.close();
    writeFileSync(lockFile(dir3), JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), instance: 'gone' }));
    await reopen(dir3, 'me');
  });

  it('treats a lock still being written as live, and one unreadable for a while as stale', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(lockFile(dir), '');
    expect(await ProjectSession.open(dir, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    later(11_000);
    await reopen(dir, 'me');
  });

  it('never compares another computer’s lock time with its own clock', async () => {
    const { dir, s } = await make();
    await s.close();
    // The owner's clock is hours behind this one: by its own reckoning it refreshed the lock just now.
    writeFileSync(
      lockFile(dir),
      JSON.stringify({ pid: 1, host: 'studio-imac.local', instance: 'other', token: 'abc123', started: new Date().toISOString() })
    );
    age(dir, 3 * 3600_000);
    expect(await ProjectSession.open(dir, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    // Its heartbeat keeps changing the time (still hours behind): it stays live however long this app waits.
    later(LOCK_STALE_MS + 1000);
    age(dir, 3 * 3600_000 - 30_000);
    expect(await ProjectSession.open(dir, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    // This app's clock is hours ahead of a lock refreshed a moment ago: still live.
    const { dir: dir2, s: s2 } = await make();
    await s2.close();
    writeFileSync(lockFile(dir2), JSON.stringify({ pid: 1, host: 'studio-imac.local', instance: 'other', token: 'def456' }));
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 3 * 3600_000);
    expect(await ProjectSession.open(dir2, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    // Once it stops changing for the stale period on this app's own clock, the owner is gone.
    later(2 * LOCK_STALE_MS + 2000);
    await reopen(dir2, 'me');
  });

  it('leaves exactly one writer when several apps take over a stale lock at once', async () => {
    const { dir, s } = await make();
    await s.close();
    // Left by a process on this computer that no longer exists.
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), instance: 'crashed', token: 'aaaa' }));
    const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) => ProjectSession.open(dir, id).catch((e) => e)));
    const winners = results.filter((r): r is ProjectSession => r instanceof ProjectSession);
    open.push(...winners);
    expect(winners).toHaveLength(1);
    for (const r of results) if (!(r instanceof ProjectSession)) expect(r).toBeInstanceOf(ProjectLockedError);
    const [winner] = winners;
    expect(JSON.parse(readFileSync(lockFile(dir), 'utf8')).instance).toBe((winner as unknown as { lockOwner: string }).lockOwner);
    expect((await winner.apply({ operations: [{ type: 'site.update', name: 'Only writer' }] }, { label: 'x' })).ok).toBe(true);
    expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock.json.'))).toEqual([]);
  });

  it('leaves one successor when two apps unlock the same owner at once', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const shown = await ProjectSession.open(dir, 'b').catch((e) => e);
    expect(shown).toBeInstanceOf(ProjectLockedError);
    const token = (shown as ProjectLockedError).owner.token!;
    expect(token).toBeTruthy();
    // Both confirmed "Unlock" for the owner they were shown.
    const results = await Promise.all(['b', 'c'].map((id) => ProjectSession.open(dir, id, { force: token }).catch((e) => e)));
    const winners = results.filter((r): r is ProjectSession => r instanceof ProjectSession);
    open.push(...winners);
    expect(winners).toHaveLength(1);
    const loser = results.find((r) => !(r instanceof ProjectSession)) as ProjectLockedError;
    expect(loser).toBeInstanceOf(ProjectLockedError);
    // The loser is shown the new owner, not told it took over.
    expect(loser.owner.token).toBe(JSON.parse(readFileSync(lockFile(dir), 'utf8')).token);
    await a.refreshLock();
    expect(a.readOnly?.canUnlock).toBe(true);
    expect((await a.apply({ operations: [{ type: 'site.update', name: 'a' }] }, { label: 'x' })).ok).toBe(false);
    expect((await winners[0].apply({ operations: [{ type: 'site.update', name: 'winner' }] }, { label: 'x' })).ok).toBe(true);
  });

  it('never brings back a lock it no longer holds, and offers to unlock instead', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const token = JSON.parse(readFileSync(lockFile(dir), 'utf8')).token;
    // Another app takes over, saves and closes before this one looks again.
    const b = await ProjectSession.open(dir, 'b', { force: token });
    expect((await b.apply({ operations: [{ type: 'site.update', name: 'From b' }] }, { label: 'x' })).ok).toBe(true);
    await b.close();
    expect(existsSync(lockFile(dir))).toBe(false);
    expect((await a.apply({ operations: [{ type: 'site.update', name: 'From a' }] }, { label: 'x' })).ok).toBe(false);
    expect(existsSync(lockFile(dir))).toBe(false);
    expect(a.readOnly?.canUnlock).toBe(true);
    expect(read(dir, SITE).name).toBe('From b');
    // Unlocking with what it was shown creates a lock; it can never replace one that appeared since.
    await reopen(dir, 'a2', { force: a.readOnly!.lockToken });
    expect(await ProjectSession.open(dir, 'a3', { force: a.readOnly!.lockToken }).catch((e) => e)).toBeInstanceOf(ProjectLockedError);
  });

  it('passes over a claim left by a process that is gone', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), instance: 'crashed', token: 'cccc' }));
    // It crashed part way through taking over, or through a save.
    writeFileSync(`${lockFile(dir)}.cccc.claim.1`, JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), holder: 'cccc' }));
    const results = await Promise.all(['a', 'b', 'c'].map((id) => ProjectSession.open(dir, id).catch((e) => e)));
    const winners = results.filter((r): r is ProjectSession => r instanceof ProjectSession);
    open.push(...winners);
    expect(winners).toHaveLength(1);
    expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock.json.'))).toEqual([]);
  });

  it('passes over an empty claim a crash left within one unlock, after a restart (#6473)', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), instance: 'crashed', token: 'dddd' }));
    // The owner stopped between creating its claim and writing it: nothing says whose it was.
    writeFileSync(`${lockFile(dir)}.dddd.claim.1`, '');
    // This app has never seen that claim (a restart forgets what it saw), and its clock runs on while the unlock waits.
    let t = performance.now();
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (t += 20));
    const unlocked = await reopen(dir, 'fresh', { force: 'dddd' });
    clock.mockRestore();
    expect(unlocked.readOnly).toBeNull();
    expect((await unlocked.apply({ operations: [{ type: 'site.update', name: 'Back to editing' }] }, { label: 'x' })).ok).toBe(true);
    expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock.json.'))).toEqual([]);
  });

  it('refuses an ordinary open while an empty claim is younger than the grace, offering an unlock', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), instance: 'crashed', token: 'eeee' }));
    writeFileSync(`${lockFile(dir)}.eeee.claim.1`, '');
    let t = performance.now();
    vi.spyOn(performance, 'now').mockImplementation(() => (t += 20));
    const shown = await ProjectSession.open(dir, 'me').catch((e) => e);
    expect(shown).toBeInstanceOf(ProjectLockedError);
    expect((shown as ProjectLockedError).owner.token).toBe('eeee');
    expect(readFileSync(`${lockFile(dir)}.eeee.claim.1`, 'utf8')).toBe('');
  });

  describe('a claim that names no one (#6473)', () => {
    const live = (holder: string) => JSON.stringify({ pid: process.pid, host: hostname(), holder });
    /** This process's clock, running on `step` each time it is read. */
    const running = (step = 100) => {
      let t = performance.now();
      vi.spyOn(performance, 'now').mockImplementation(() => (t += step));
    };
    /** Run `then` once, as the claim at `name` is made (between its creation and its being written). */
    const asMade = (name: string, then: () => void) => {
      const open = fsp.open.bind(fsp);
      vi.spyOn(fsp, 'open').mockImplementation(async (path, flags, mode) => {
        const handle = await open(path, flags, mode);
        if (String(path).endsWith(name)) then();
        return handle;
      });
    };

    it('is passed over only once it has stayed empty for the grace', async () => {
      const { dir, s } = await make();
      await s.close();
      writeFileSync(`${lockFile(dir)}.gggg.claim.1`, '');
      // Just made, it may be a writer about to fill it in: not even an unlock passes over it at once, nor a while later.
      expect(await claimLock(lockFile(dir), 'gggg', { holder: 'me', ownerGone: true })).toBeNull();
      running(400);
      expect(await claimLock(lockFile(dir), 'gggg', { holder: 'me', waitMs: 3000 })).toBeNull();
      expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock.json.'))).toEqual(['lock.json.gggg.claim.1']);
      expect(await claimLock(lockFile(dir), 'gggg', { holder: 'me', waitMs: 8000 })).toBe(`${lockFile(dir)}.gggg.claim.2`);
    });

    it('is not taken for passed over by a third claimant while the slow writer it hid writes', async () => {
      const { dir, s } = await make();
      await s.close();
      // The writer filled in its claim after an unlock made the next one, and that unlock stopped before it looked again.
      writeFileSync(`${lockFile(dir)}.jjjj.claim.1`, live('jjjj'));
      writeFileSync(`${lockFile(dir)}.jjjj.claim.2`, JSON.stringify({ pid: 2 ** 22 + 4321, host: hostname(), holder: 'gone' }));
      expect(await claimLock(lockFile(dir), 'jjjj', { holder: 'third', ownerGone: true })).toBeNull();
      expect(
        readdirSync(join(dir, '.siteorigin'))
          .filter((f) => f.startsWith('lock.json.'))
          .sort()
      ).toEqual(['lock.json.jjjj.claim.1', 'lock.json.jjjj.claim.2']);
    });

    it('is given up by a writer that was only slow, when an unlock passed over it before it wrote', async () => {
      const { dir, s } = await make();
      await s.close();
      // The writer stalls between creating its claim and writing it, and an unlock makes the next one meanwhile.
      asMade('.hhhh.claim.1', () => writeFileSync(`${lockFile(dir)}.hhhh.claim.2`, live('taker')));
      expect(await claimLock(lockFile(dir), 'hhhh', { holder: 'hhhh' })).toBeNull();
      expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock.json.'))).toEqual(['lock.json.hhhh.claim.2']);
    });

    it('stops an unlock that passed over it when its writer fills it in meanwhile', async () => {
      const { dir, s } = await make();
      await s.close();
      const slow = `${lockFile(dir)}.iiii.claim.1`;
      writeFileSync(slow, '');
      running();
      // The writer wakes and writes its claim as the unlock makes the next one.
      asMade('.iiii.claim.2', () => writeFileSync(slow, live('iiii')));
      expect(await claimLock(lockFile(dir), 'iiii', { holder: 'taker', ownerGone: true, waitMs: 5500 })).toBeNull();
      expect(readdirSync(join(dir, '.siteorigin')).filter((f) => f.startsWith('lock.json.'))).toEqual(['lock.json.iiii.claim.1']);
      expect(readFileSync(slow, 'utf8')).toBe(live('iiii'));
    });
  });

  it('answers a check that arrived while taking the claim once it is held, with a fresh read of the lock', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const lock = lockFile(dir);
    const time = statSync(lock).mtimeMs;
    const open = fsp.open.bind(fsp);
    let checking: Promise<boolean> | undefined;
    let reads = 0;
    let claims = 0;
    let answer: boolean | undefined;
    // The preview asks just as the command is taking its claim, before reaching the long part of its work.
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === lock && args[1] === 'r') reads++;
      if (String(args[0]).startsWith(lock + '.') && String(args[0]).includes('.claim.') && args[1] === 'wx' && ++claims === 1)
        checking = a.stillOwner().then((result) => (answer = result));
      return open(...args);
    }) as typeof fsp.open);
    let finish!: () => void;
    const pause = new Promise<void>((r) => (finish = r));
    let began!: () => void;
    const started = new Promise<void>((r) => (began = r));
    const writing = a.whileOwner(async () => {
      began();
      await pause;
    });
    try {
      await started;
      await vi.waitFor(() => expect(answer).toBe(true), { timeout: 3000 });
      expect(reads).toBe(2); // whileOwner and the preview each read it for themselves
      expect(claims).toBe(1);
      expect(statSync(lock).mtimeMs).toBe(time);
    } finally {
      finish();
      await writing;
      await checking;
    }
    expect(await a.stillOwner()).toBe(true);
    expect(claims).toBe(2);
  });

  it('makes a fresh check when the command failed to take its claim', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const lock = lockFile(dir);
    const open = fsp.open.bind(fsp);
    let checking: Promise<boolean> | undefined;
    let attempted = 0;
    vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (String(args[0]).startsWith(lock + '.') && String(args[0]).includes('.claim.') && args[1] === 'wx' && ++attempted === 1) {
        checking = a.stillOwner();
        throw Object.assign(new Error('cannot claim'), { code: 'EIO' });
      }
      return open(...args);
    }) as typeof fsp.open);
    const write = vi.fn();
    await expect(a.whileOwner(write)).rejects.toThrow('cannot claim');
    expect(write).not.toHaveBeenCalled();
    expect(await checking).toBe(true);
    expect(attempted).toBe(2);
  });

  it('does not authorize a write or a waiting check when the claimed lock cannot be read', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const lock = lockFile(dir);
    const open = fsp.open.bind(fsp);
    let checking: Promise<boolean> | undefined;
    let reads = 0;
    const failed = vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === lock && args[1] === 'r') {
        reads++;
        throw Object.assign(new Error('cannot read'), { code: 'EIO' });
      }
      if (!checking && String(args[0]).startsWith(lock + '.') && String(args[0]).includes('.claim.') && args[1] === 'wx')
        checking = a.stillOwner();
      return open(...args);
    }) as typeof fsp.open);
    const write = vi.fn();
    try {
      expect(await a.whileOwner(write)).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(await checking).toBe(false);
      expect(reads).toBe(2);
    } finally {
      failed.mockRestore();
    }
    expect(await a.stillOwner()).toBe(true);
  });

  it('moves its lock time only from the heartbeat, which a long read never holds up', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const t0 = statSync(lockFile(dir)).mtimeMs;
    expect(await a.stillOwner()).toBe(true);
    expect(statSync(lockFile(dir)).mtimeMs).toBe(t0);
    // An export reads the project under exclusive(); the heartbeat still runs meanwhile.
    let finish!: () => void;
    const reading = a.exclusive(() => new Promise<void>((r) => (finish = r)));
    expect(await a.refreshLock()).toBe('mine');
    expect(statSync(lockFile(dir)).mtimeMs).toBeGreaterThan(t0);
    finish();
    await reading;
  });

  it('keeps moving its lock time forward when its clock steps back', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    await a.refreshLock();
    const first = statSync(lockFile(dir)).mtimeMs;
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 120_000);
    await a.refreshLock();
    expect(statSync(lockFile(dir)).mtimeMs).toBeGreaterThan(first);
  });

  it('lets no takeover land part way through a save', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const token = JSON.parse(readFileSync(lockFile(dir), 'utf8')).token;
    const events: string[] = [];
    let resume!: () => void;
    const gate = new Promise<void>((r) => (resume = r));
    let reached!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith(join(SITE))) {
        reached();
        await gate;
        await rename(from, to);
        events.push('a wrote');
        return;
      }
      return rename(from, to);
    });
    const saving = a.apply({ operations: [{ type: 'site.update', name: 'From a' }] }, { label: 'x' });
    await atWrite;
    // Another app is told the owner is gone and takes over while the save is paused before its document is written.
    const taking = ProjectSession.open(dir, 'b', { force: token }).then((b) => {
      events.push('b took over');
      open.push(b);
      return b;
    });
    await new Promise((r) => setTimeout(r, 100));
    events.push('a resumed');
    resume();
    expect((await saving).ok).toBe(true);
    const b = await taking;
    expect(events).toEqual(['a resumed', 'a wrote', 'b took over']);
    expect(b.state.site.name).toBe('From a');
    expect((await a.apply({ operations: [{ type: 'site.update', name: 'a again' }] }, { label: 'x' })).ok).toBe(false);
    expect(a.readOnly).not.toBeNull();
  });

  it('refuses a write when its lock cannot be read back, without giving up the project', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    const body = readFileSync(lockFile(dir), 'utf8');
    writeFileSync(lockFile(dir), '');
    const r = await a.apply({ operations: [{ type: 'site.update', name: 'x' }] }, { label: 'x' });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('BUSY');
    expect(a.readOnly).toBeNull();
    writeFileSync(lockFile(dir), body);
    expect((await a.apply({ operations: [{ type: 'site.update', name: 'x' }] }, { label: 'x' })).ok).toBe(true);
  });

  it('never writes again once closed', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    await a.close();
    const b = await reopen(dir, 'b');
    expect((await a.apply({ operations: [{ type: 'site.update', name: 'late' }] }, { label: 'x' })).ok).toBe(false);
    expect((await b.apply({ operations: [{ type: 'site.update', name: 'b' }] }, { label: 'x' })).ok).toBe(true);
    expect(read(dir, SITE).name).toBe('b');
  });

  it('unlocks only the generation the user was shown, even from the same app', async () => {
    const { dir, s } = await make();
    await s.close();
    await reopen(dir, 'a');
    const shown = ((await ProjectSession.open(dir, 'me').catch((e) => e)) as ProjectLockedError).owner.token!;
    await reopen(dir, 'me', { force: shown });
    // A second confirmation of the same Unlock, from this same app, must not displace the successor.
    const again = await ProjectSession.open(dir, 'me', { force: shown }).catch((e) => e);
    expect(again).toBeInstanceOf(ProjectLockedError);
    expect((again as ProjectLockedError).owner.token).toBe(JSON.parse(readFileSync(lockFile(dir), 'utf8')).token);
    // A lock without a token (an older app) is identified by its content.
    const { dir: dir2, s: s2 } = await make();
    await s2.close();
    writeFileSync(lockFile(dir2), JSON.stringify({ pid: 1, host: 'studio-imac.local', instance: 'old' }));
    const old = ((await ProjectSession.open(dir2, 'me').catch((e) => e)) as ProjectLockedError).owner.token!;
    writeFileSync(lockFile(dir2), JSON.stringify({ pid: 2, host: 'studio-imac.local', instance: 'newer' }));
    expect(await ProjectSession.open(dir2, 'me', { force: old }).catch((e) => e)).toBeInstanceOf(ProjectLockedError);
    const newer = ((await ProjectSession.open(dir2, 'me').catch((e) => e)) as ProjectLockedError).owner.token!;
    await reopen(dir2, 'me', { force: newer });
  });

  it('treats a process it may not signal as alive', async () => {
    const { dir, s } = await make();
    await s.close();
    writeFileSync(lockFile(dir), JSON.stringify({ pid: 4242, host: hostname(), instance: 'other-user', token: 'b0b0' }));
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
    });
    expect(await ProjectSession.open(dir, 'me').catch((e) => e)).toBeInstanceOf(ProjectLockedError);
  });

  it('becomes read-only when another app takes the lock over', async () => {
    const { dir, s } = await make();
    await s.close();
    const a = await reopen(dir, 'a');
    await reopen(dir, 'b', { force: true });
    await a.refreshLock();
    expect(a.readOnly?.canUnlock).toBe(true);
    expect((await a.apply({ operations: [{ type: 'site.update', name: 'x' }] }, { label: 'x' })).ok).toBe(false);
  });
});

describe('read-only inspection (spec 16.6)', () => {
  it('refuses a newer-format project, for editing or for inspection, without writing anything', async () => {
    const { dir, s } = await make();
    await s.close();
    rmSync(join(dir, '.siteorigin'), { recursive: true, force: true });
    const manifest = read(dir, 'siteorigin.project.json');
    manifest.schemaVersion = 999;
    write(dir, 'siteorigin.project.json', manifest);
    await expect(ProjectSession.open(dir, 'me')).rejects.toThrow(/format 999, from a newer version/);
    await expect(ProjectSession.openReadOnly(dir, { reason: 'Locked.', canUnlock: true })).rejects.toThrow(/format 999/);
    expect(existsSync(join(dir, '.siteorigin'))).toBe(false);
  });
});

describe('history retention and garbage collection (spec 18.4)', () => {
  const blobs = (dir: string) => readdirSync(join(dir, '.siteorigin/history/blobs')).filter((f) => f.endsWith('.json'));

  it('deletes blobs that nothing references', async () => {
    const { dir, s } = await make();
    await s.apply({ operations: [{ type: 'site.update', name: 'One' }] }, { label: 'x' });
    const orphan = '{"orphan":true}\n';
    writeFileSync(join(dir, '.siteorigin/history/blobs', `${sha(orphan)}.json`), orphan);
    await s.collectGarbage();
    expect(blobs(dir)).not.toContain(`${sha(orphan)}.json`);
    // Undo still works: its blobs are kept.
    expect((await s.undo()).ok).toBe(true);
  });

  it(
    'acknowledges an edit that lets History’s oldest step go before sweeping what that step kept, and sweeps it a moment later (#962)',
    { timeout: 120_000 },
    async () => {
      const { dir, s } = await make();
      const first = `${sha(readFileSync(join(dir, SITE), 'utf8'))}.json`;
      s.sweepDelayMs = 0;
      for (let i = 1; i <= HISTORY_LIMIT; i++)
        expect((await s.apply({ operations: [{ type: 'site.update', name: `Name ${i}` }] }, { label: `Edit ${i}` })).ok).toBe(true);
      // Any sweep the edits so far made due has run: History is full, and its oldest step still needs the first version.
      await s.collectGarbage();
      expect(s.historyInfo().entries).toHaveLength(HISTORY_LIMIT);
      expect(blobs(dir)).toContain(first);
      s.sweepDelayMs = 50;
      const swept = vi.spyOn(s as unknown as { collectGarbageNow: () => Promise<void> }, 'collectGarbageNow');
      expect((await s.apply({ operations: [{ type: 'site.update', name: 'One more' }] }, { label: 'One more' })).ok).toBe(true);
      // The step that went was the only one that needed the first version: it is swept, but not before the edit returned.
      expect(s.historyInfo().entries).toHaveLength(HISTORY_LIMIT);
      expect(swept).not.toHaveBeenCalled();
      expect(blobs(dir)).toContain(first);
      await vi.waitFor(() => expect(blobs(dir)).not.toContain(first), { timeout: 5000 });
      expect(swept).toHaveBeenCalledTimes(1);
      // Everything History still holds can be undone.
      expect((await s.undo()).ok).toBe(true);
      expect(s.state.site.name).toBe(`Name ${HISTORY_LIMIT}`);
    }
  );

  it('schedules one sweep for saves that each make it due, and runs none once the project is closed (#962)', async () => {
    const { s } = await make();
    s.sweepDelayMs = 60_000;
    const swept = vi.spyOn(s as unknown as { collectGarbageNow: () => Promise<void> }, 'collectGarbageNow');
    const internal = s as unknown as { gcCountdown: number; sweepTimer: unknown };
    let scheduled: unknown = null;
    for (const name of ['A', 'B', 'C']) {
      internal.gcCountdown = 0;
      expect((await s.apply({ operations: [{ type: 'site.update', name }] }, { label: name })).ok).toBe(true);
      scheduled ??= internal.sweepTimer;
      expect(scheduled).not.toBeNull();
      expect(internal.sweepTimer).toBe(scheduled);
    }
    expect(swept).not.toHaveBeenCalled();
    // Closed before it runs: the next open sweeps instead.
    await s.close();
    expect(internal.sweepTimer).toBeNull();
    expect(swept).not.toHaveBeenCalled();
  });

  it('prunes the oldest groups past the byte cap', async () => {
    const { dir, s } = await make();
    // An edit to site.json alone: a rename also changes the manifest (#2755).
    for (let i = 0; i < 6; i++)
      await s.apply({ operations: [{ type: 'site.update', description: `Description ${i}` }] }, { label: `Edit ${i}` });
    expect(s.historyInfo().entries.length).toBe(6);
    const siteBytes = readFileSync(join(dir, SITE)).length;
    // Room for about two groups (each holds a before and an after copy of site.json).
    s.historyByteLimit = siteBytes * 3.5;
    await s.collectGarbage();
    const entries = s.historyInfo().entries;
    expect(entries.length).toBeLessThan(6);
    // Pruned to what fits, not to a single group.
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries[entries.length - 1].label).toBe('Edit 5');
    // The pruned steps' blobs are gone: what is left is the kept steps' and the documents' as saved (#6376).
    const saved = Object.values(
      (JSON.parse(readFileSync(join(dir, '.siteorigin/saved-documents.json'), 'utf8')) as { docs: Record<string, string> }).docs
    );
    expect(blobs(dir).filter((b) => !saved.some((h) => b.startsWith(h))).length).toBeLessThanOrEqual(entries.length + 1);
    expect((await s.undo()).ok).toBe(true);
  });

  it('trims redo from its far end when everything is undone, so redo still works', async () => {
    const { s } = await make();
    for (let i = 0; i < 3; i++) await s.apply({ operations: [{ type: 'site.update', name: `Name ${i}` }] }, { label: `Edit ${i}` });
    for (let i = 0; i < 3; i++) expect((await s.undo()).ok).toBe(true);
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(s.historyInfo().entries.map((e) => e.label)).toEqual(['Edit 0']);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.site.name).toBe('Name 0');
  });

  it('removes a deleted image and its sizes only once no retained history can bring it back', async () => {
    const { dir, s } = await make();
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    const files = ['photo-1a2b3c4d.jpg', 'photo-1a2b3c4d-480w.jpg', 'photo-1a2b3c4d-960w.jpg'];
    for (const f of files) writeFileSync(join(dir, 'static/assets', f), 'jpeg');
    writeFileSync(join(dir, 'static/assets', 'hand-placed.png'), 'png');
    const asset: AssetRecord = {
      id: 'a_photo',
      name: 'Photo',
      file: 'static/assets/photo-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 4,
      hash: '1a2b3c4d',
      kind: 'image',
      createdAt: new Date().toISOString(),
      variants: [
        { width: 480, file: 'static/assets/photo-1a2b3c4d-480w.jpg' },
        { width: 960, file: 'static/assets/photo-1a2b3c4d-960w.jpg' }
      ]
    };
    expect((await s.apply({ operations: [{ type: 'asset.add', asset }] }, { label: 'Import image' })).ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'asset.remove', assetId: 'a_photo' }] }, { label: 'Remove image' })).ok).toBe(true);
    const old = new Date(Date.now() - 60 * 60_000);
    for (const f of [...files, 'hand-placed.png']) utimesSync(join(dir, 'static/assets', f), old, old);
    // Undo can still restore the image, so its files stay.
    await s.collectGarbage();
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(true);
    // Pruning down to the latest group still keeps "Remove image" while it is the group undo would restore.
    await s.apply({ operations: [{ type: 'site.update', name: 'Later' }] }, { label: 'Later edit' });
    // Once history no longer holds a version with the image, the files go; files the importer never made stay.
    s.historyByteLimit = 1;
    await s.collectGarbage();
    expect(s.historyInfo().entries.length).toBe(1);
    for (const f of files) expect(existsSync(join(dir, 'static/assets', f))).toBe(false);
    expect(existsSync(join(dir, 'static/assets/hand-placed.png'))).toBe(true);
  });
});

describe('external edits against problems the project already has (#205)', () => {
  /** A page node that shows a component property, which only a component's design can. */
  const bind = (page: { rootIds: string[]; nodes: Record<string, unknown> }, id: string) => {
    page.nodes[id] = { id, kind: 'text', tag: 'p', text: { $prop: 'heading' } };
    page.rootIds.push(id);
  };

  it('accepts an unrelated external edit, and refuses one that brings in the same mistake elsewhere', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-recovery-'));
    dirs.push(dir);
    const start = createStarterState('business', 'Persist', false);
    bind(start.pages[start.site.homePageId] as never, 'n_old');
    const s = await ProjectSession.create(dir, start);
    open.push(s);
    expect(
      s
        .diagnostics()
        .filter((d) => d.code === 'BINDING_SCOPE')
        .map((d) => d.nodeId)
    ).toEqual(['n_old']);
    // Unrelated: the problem stays as it was, so the change is kept.
    const site = read(dir, SITE);
    site.description = 'Edited in another editor';
    write(dir, SITE, site);
    expect(await s.reloadFromDisk()).toEqual({ ok: true });
    expect(s.state.site.description).toBe('Edited in another editor');
    // The same mistake on another element is new, so the change is refused.
    const pagePath = `siteorigin/pages/${s.state.site.homePageId}.json`;
    const page = read(dir, pagePath);
    bind(page, 'n_new');
    write(dir, pagePath, page);
    const r = await s.reloadFromDisk();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/component property, list item field or UI state/);
    expect(s.state.pages[s.state.site.homePageId].nodes.n_new).toBeUndefined();
  });

  it('refuses an external edit that repeats an older problem on another element of the same page', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-recovery-'));
    dirs.push(dir);
    const start = createStarterState('business', 'Persist', false);
    const home = start.pages[start.site.homePageId];
    const missing = (id: string) => ({ id, kind: 'text', tag: 'p', text: 'x', styles: { base: { color: { token: 'color.gone' } } } });
    home.nodes.n_a = missing('n_a') as never;
    home.rootIds.push('n_a');
    const s = await ProjectSession.create(dir, start);
    open.push(s);
    const pagePath = `siteorigin/pages/${s.state.site.homePageId}.json`;
    const page = read(dir, pagePath);
    page.nodes.n_b = missing('n_b');
    page.rootIds.push('n_b');
    write(dir, pagePath, page);
    const r = await s.reloadFromDisk();
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/color\.gone/);
  });
});

describe('comparing conflict versions and saved copies (#82)', () => {
  const HOME = 'src/routes/+page.svelte';

  /** Home's generated page, edited outside the app, then a visual edit that finds it so. */
  async function generatedConflict() {
    const { dir, s } = await make();
    writeFileSync(join(dir, HOME), '<h1>Hero edited by hand</h1>\n');
    const about = s.state.site.pageOrder[1];
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: about, title: 'About us' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(s.conflicts).toEqual([expect.objectContaining({ path: HOME, kind: 'generated' })]);
    return { dir, s };
  }

  it.skipIf(process.platform === 'win32')(
    'keeps a generated file it may not replace (read-only) as a conflict that says why, and saves the change (#4571)',
    async () => {
      const { dir, s } = await make();
      const before = readFileSync(join(dir, HOME), 'utf8');
      chmodSync(join(dir, HOME), 0o444);
      try {
        const r = await s.apply({ operations: [{ type: 'site.update', name: 'Renamed by hand' }] }, { label: 'Rename site' });
        expect(r.ok).toBe(true);
        expect(s.state.site.name).toBe('Renamed by hand');
        expect(s.saveFailure).toBeNull();
        expect(readFileSync(join(dir, HOME), 'utf8')).toBe(before);
        expect(s.conflicts).toEqual([
          expect.objectContaining({ path: HOME, kind: 'generated', reason: expect.stringMatching(/“\+page\.svelte” is read-only/) })
        ]);
      } finally {
        chmodSync(join(dir, HOME), 0o644);
      }
    }
  );

  it('shows both versions of a generated file, keeps the hand-edited one under Saved copies when the generated one is used, and still lists it after reopening', async () => {
    const { dir, s } = await generatedConflict();
    const compared = await s.compareConflict(HOME);
    expect(compared.ok).toBe(true);
    expect(compared.disk).toEqual({ state: 'text', text: '<h1>Hero edited by hand</h1>\n' });
    expect(compared.builder).toMatchObject({ state: 'text', text: expect.stringContaining('Generated by SiteOrigin Studio') });

    expect(await s.resolveConflict(HOME, 'restore')).toEqual({ ok: true });
    expect(readFileSync(join(dir, HOME), 'utf8')).toContain('Generated by SiteOrigin Studio');
    expect(s.conflicts).toEqual([]);
    expect(s.savedCopies).toEqual([expect.objectContaining({ path: HOME, kind: 'generated', side: 'external' })]);
    const [copy] = s.savedCopies;
    expect(copy.file).toMatch(/^\.siteorigin\/recovery\/[^/]+\.external$/);
    expect(readFileSync(join(dir, copy.file), 'utf8')).toBe('<h1>Hero edited by hand</h1>\n');
    expect(await s.readSavedCopy(copy.id)).toEqual({ ok: true, content: { state: 'text', text: '<h1>Hero edited by hand</h1>\n' } });
    // Nothing left to compare once it is settled.
    expect((await s.compareConflict(HOME)).ok).toBe(false);

    await s.close();
    const again = await reopen(dir);
    expect(again.savedCopies).toEqual([copy]);
    expect(await again.readSavedCopy(copy.id)).toEqual({ ok: true, content: { state: 'text', text: '<h1>Hero edited by hand</h1>\n' } });

    // Taken off the list for good; the file itself stays.
    expect(await again.dismissSavedCopy(copy.id)).toEqual({ ok: true });
    expect(again.savedCopies).toEqual([]);
    expect(existsSync(join(dir, copy.file))).toBe(true);
    await again.close();
    open.splice(open.indexOf(again), 1);
    expect((await reopen(dir)).savedCopies).toEqual([]);
  });

  it('refuses to settle a file that is not in conflict, and a second choice once the first has settled it (#1856)', async () => {
    const { s } = await generatedConflict();
    for (const path of ['__proto__', 'constructor', SITE])
      for (const choice of ['keep', 'restore'] as const)
        expect(await s.resolveConflict(path, choice)).toEqual({ ok: false, message: 'That file is no longer in conflict.' });
    expect(s.conflicts).toEqual([expect.objectContaining({ path: HOME })]);
    // Two clicks queued on the same conflict: the first settles it, the second is told so, and one copy is kept.
    const [first, second] = await Promise.all([s.resolveConflict(HOME, 'restore'), s.resolveConflict(HOME, 'restore')]);
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, message: 'That file is no longer in conflict.' });
    expect(await s.resolveConflict(HOME, 'keep')).toEqual({ ok: false, message: 'That file is no longer in conflict.' });
    expect(s.conflicts).toEqual([]);
    expect(s.savedCopies).toHaveLength(1);
  });

  it('lists the copy a canonical conflict keeps, whichever version the author chooses', async () => {
    const restored = await runWithExternalEdit();
    await restored.s.abortRun();
    const external = readFileSync(join(restored.dir, SITE), 'utf8');
    const compared = await restored.s.compareConflict(SITE);
    expect(compared.disk).toEqual({ state: 'text', text: external });
    expect(compared.builder).toMatchObject({ state: 'text' });
    expect(compared.builder).not.toEqual(compared.disk);
    expect(await restored.s.resolveConflict(SITE, 'restore')).toEqual({ ok: true });
    // An AI run's conflict also keeps the version the run attempted (#739).
    expect(restored.s.savedCopies).toEqual([
      expect.objectContaining({ path: SITE, kind: 'canonical', side: 'external' }),
      expect.objectContaining({ path: SITE, kind: 'canonical', side: 'attempted' })
    ]);
    expect(readFileSync(join(restored.dir, restored.s.savedCopies[0].file), 'utf8')).toBe(external);

    const kept = await runWithExternalEdit();
    await kept.s.abortRun();
    const builder = (await kept.s.compareConflict(SITE)).builder;
    expect(await kept.s.resolveConflict(SITE, 'keep')).toEqual({ ok: true });
    expect(kept.s.savedCopies).toEqual([
      expect.objectContaining({ path: SITE, kind: 'canonical', side: 'builder' }),
      expect.objectContaining({ path: SITE, kind: 'canonical', side: 'attempted' })
    ]);
    expect(await kept.s.readSavedCopy(kept.s.savedCopies[0].id)).toEqual({ ok: true, content: builder });
  });

  it('never puts back SiteOrigin Studio’s version over a file it cannot read, and keeps the conflict', async () => {
    const { dir, s } = await runWithExternalEdit();
    await s.abortRun();
    rmSync(join(dir, SITE));
    mkdirSync(join(dir, SITE));
    const r = await s.resolveConflict(SITE, 'restore');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/could not be read/);
    expect(statSync(join(dir, SITE)).isDirectory()).toBe(true);
    expect(s.conflicts).toEqual([expect.objectContaining({ path: SITE })]);
    expect(s.savedCopies).toEqual([]);
  });

  it('finds copies by ID, and takes only the one asked for off the list', async () => {
    const { dir, s } = await generatedConflict();
    await s.resolveConflict(HOME, 'restore');
    // The same file edited by hand again, and put back again: a second copy, never written over the first.
    writeFileSync(join(dir, HOME), '<h1>Second hand edit</h1>\n');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.update', pageId: s.state.site.pageOrder[1], title: 'About again' }] },
          { label: 'Rename' }
        )
      ).ok
    ).toBe(true);
    await s.resolveConflict(HOME, 'restore');
    const [second, first] = s.savedCopies;
    expect(second.file).not.toBe(first.file);
    expect(second.savedAt).toBeGreaterThanOrEqual(first.savedAt);
    expect(await s.readSavedCopy(first.id)).toMatchObject({ content: { text: '<h1>Hero edited by hand</h1>\n' } });
    expect(await s.readSavedCopy(second.id)).toMatchObject({ content: { text: '<h1>Second hand edit</h1>\n' } });
    expect((await s.readSavedCopy('0123456789abcdef')).ok).toBe(false);
    await s.dismissSavedCopy(first.id);
    expect(existsSync(join(dir, first.file))).toBe(true);
    await s.close();
    expect((await reopen(dir)).savedCopies).toEqual([second]);
  });

  it('puts a copy taken off the list back on it, in date order, and only one this opening took off', async () => {
    const { dir, s } = await generatedConflict();
    await s.resolveConflict(HOME, 'restore');
    writeFileSync(join(dir, HOME), '<h1>Second hand edit</h1>\n');
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Touch' }] }, { label: 'Touch' })).ok).toBe(true);
    await s.resolveConflict(HOME, 'restore');
    const [second, first] = s.savedCopies;
    expect((await s.restoreSavedCopy(first.id)).ok).toBe(true);
    expect(s.savedCopies).toEqual([second, first]);
    expect((await s.restoreSavedCopy('0123456789abcdef')).ok).toBe(false);
    await s.dismissSavedCopy(first.id);
    expect(s.savedCopies).toEqual([second]);
    expect(await s.restoreSavedCopy(first.id)).toEqual({ ok: true });
    expect(s.savedCopies).toEqual([second, first]);
    // Put back on the list on disk too, so a reopened project lists it.
    await s.close();
    const again = await reopen(dir);
    expect(again.savedCopies).toEqual([second, first]);
    // A copy whose file has gone is not put back.
    await again.dismissSavedCopy(second.id);
    rmSync(join(dir, second.file));
    expect((await again.restoreSavedCopy(second.id)).ok).toBe(false);
    expect(again.savedCopies).toEqual([first]);
  });

  it('keeps a copy that is away for a while on the list, so it is shown again once it is back', async () => {
    const { dir, s } = await generatedConflict();
    await s.resolveConflict(HOME, 'restore');
    writeFileSync(join(dir, HOME), '<h1>Second hand edit</h1>\n');
    await s.apply({ operations: [{ type: 'site.update', name: 'Touch' }] }, { label: 'Touch' });
    await s.resolveConflict(HOME, 'restore');
    const [second, first] = s.savedCopies;
    // A sync tool moves the first copy away while the other is taken off the list.
    const away = join(dir, 'away.tmp');
    await fsp.rename(join(dir, first.file), away);
    await s.close();
    const again = await reopen(dir);
    expect(again.savedCopies).toEqual([second]);
    expect(await again.dismissSavedCopy(second.id)).toEqual({ ok: true });
    await again.close();
    open.splice(open.indexOf(again), 1);
    await fsp.rename(away, join(dir, first.file));
    expect((await reopen(dir)).savedCopies).toEqual([first]);
  });

  it('refuses to put a version back while the saved copies list cannot be read, and changes nothing', async () => {
    const { dir, s } = await generatedConflict();
    await s.resolveConflict(HOME, 'restore');
    writeFileSync(join(dir, HOME), '<h1>Edited again</h1>\n');
    await s.apply({ operations: [{ type: 'site.update', name: 'Touch' }] }, { label: 'Touch' });
    const list = join(dir, '.siteorigin/recovery/copies.json');
    const listed = readFileSync(list, 'utf8');
    const restore = denyAccess(list, 'read');
    try {
      await expect(s.resolveConflict(HOME, 'restore')).rejects.toThrow(/could not be read/);
    } finally {
      restore();
    }
    expect(readFileSync(list, 'utf8')).toBe(listed);
    expect(readFileSync(join(dir, HOME), 'utf8')).toBe('<h1>Edited again</h1>\n');
    expect(s.conflicts.some((c) => c.path === HOME)).toBe(true);
  });

  it('keeps nothing when the generated file already is what SiteOrigin Studio makes', async () => {
    const { s } = await make();
    await s.restoreGeneratedFile(HOME);
    expect(s.savedCopies).toEqual([]);
  });

  it('saves a copy of a file under a deep route, whose name is kept short enough to save', async () => {
    const { dir, s } = await make();
    const segment = 'a'.repeat(50);
    const route = `/${[segment, segment, segment, segment].join('/')}/`;
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Deep', route }] }, { label: 'Add' })).ok).toBe(true);
    const path = `src/routes/${[segment, segment, segment, segment].join('/')}/+page.svelte`;
    expect(existsSync(join(dir, path))).toBe(true);
    writeFileSync(join(dir, path), '<p>Hand edit</p>\n');
    await s.apply({ operations: [{ type: 'site.update', name: 'Touch' }] }, { label: 'Touch' });
    expect(s.conflicts.some((c) => c.path === path)).toBe(true);
    expect(await s.resolveConflict(path, 'restore')).toEqual({ ok: true });
    expect(s.savedCopies[0]).toMatchObject({ path });
    expect(s.savedCopies[0].file.split('/').pop()!.length).toBeLessThan(255);
  });

  it('says why a version is not shown as text: too large, or not text', async () => {
    const { dir, s } = await generatedConflict();
    writeFileSync(join(dir, HOME), Buffer.from([0x3c, 0x00, 0xff, 0xfe]));
    expect((await s.compareConflict(HOME)).disk).toEqual({ state: 'binary' });
    writeFileSync(join(dir, HOME), 'x'.repeat(600 * 1024));
    expect((await s.compareConflict(HOME)).disk).toEqual({ state: 'too-large' });
    rmSync(join(dir, HOME));
    expect((await s.compareConflict(HOME)).disk).toEqual({ state: 'missing' });
    // A binary file is kept byte for byte.
    writeFileSync(join(dir, HOME), Buffer.from([0x3c, 0x00, 0xff, 0xfe]));
    await s.resolveConflict(HOME, 'restore');
    expect(readFileSync(join(dir, s.savedCopies[0].file)).equals(Buffer.from([0x3c, 0x00, 0xff, 0xfe]))).toBe(true);
    expect(await s.readSavedCopy(s.savedCopies[0].id)).toEqual({ ok: true, content: { state: 'binary' } });
  });

  it('never writes over a saved copies list it could not read: it is set aside, and the new copy listed', async () => {
    const { dir, s } = await generatedConflict();
    const list = join(dir, '.siteorigin/recovery/copies.json');
    mkdirSync(join(dir, '.siteorigin/recovery'), { recursive: true });
    writeFileSync(list, '{ broken');
    await s.resolveConflict(HOME, 'restore');
    expect(s.savedCopies).toHaveLength(1);
    expect(JSON.parse(readFileSync(list, 'utf8')).copies).toHaveLength(1);
    expect(
      readdirSync(join(dir, '.siteorigin/recovery')).some(
        (f) => /^copies-unreadable-\d+\.json$/.test(f) && readFileSync(join(dir, '.siteorigin/recovery', f), 'utf8') === '{ broken'
      )
    ).toBe(true);
  });

  it('lists saved copies when the project is open read-only, and ignores entries that lead outside the recovery folder', async () => {
    const { dir, s } = await generatedConflict();
    await s.resolveConflict(HOME, 'restore');
    const [copy] = s.savedCopies;
    await s.close();
    const list = JSON.parse(readFileSync(join(dir, '.siteorigin/recovery/copies.json'), 'utf8'));
    list.copies.push(
      { ...copy, id: 'ffffffffffffffff', file: '.siteorigin/recovery/../../siteorigin/site.json' },
      { ...copy, id: 'eeeeeeeeeeeeeeee', file: '.siteorigin/recovery/gone.external' },
      { ...copy, id: 'dddddddddddddddd', file: 'siteorigin/site.json' },
      { ...copy, id: 'cccccccccccccccc', file: '.siteorigin/recovery/copies.json' }
    );
    writeFileSync(join(dir, '.siteorigin/recovery/copies.json'), toJson(list));
    const ro = await ProjectSession.openReadOnly(dir, { reason: 'Inspecting', canUnlock: false } as never);
    open.push(ro);
    expect(ro.savedCopies).toEqual([copy]);
    expect((await ro.readSavedCopy('ffffffffffffffff')).ok).toBe(false);
    expect((await ro.readSavedCopy(copy.id)).content).toMatchObject({ state: 'text' });
    // Nothing is written while read-only.
    const listed = readFileSync(join(dir, '.siteorigin/recovery/copies.json'), 'utf8');
    expect((await ro.dismissSavedCopy(copy.id)).ok).toBe(false);
    expect(ro.savedCopies).toEqual([copy]);
    expect(readFileSync(join(dir, '.siteorigin/recovery/copies.json'), 'utf8')).toBe(listed);
  });
});

describe('the version an AI run attempted, when it rolled back around a conflict (#739)', () => {
  const text = (v: unknown) => (v as { state: string; text?: string }).text ?? '';
  const nameIn = (v: unknown) => JSON.parse(text(v)).name as string;

  it('shows the file on disk, the pre-run version and the version the run tried to save', async () => {
    const { dir, s } = await runWithExternalEdit();
    const external = readFileSync(join(dir, SITE), 'utf8');
    await s.abortRun();
    expect(s.conflicts).toEqual([expect.objectContaining({ path: SITE, kind: 'canonical', aiRun: true })]);
    const compared = await s.compareConflict(SITE);
    expect(compared.disk).toEqual({ state: 'text', text: external });
    expect(nameIn(compared.builder)).toBe('Persist');
    expect(nameIn(compared.attempted)).toBe('AI name');
    expect(JSON.parse(text(compared.attempted)).description).not.toBe('Edited in another editor');
  });

  it('shows the latest version the run saved, not an earlier batch', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_b');
    for (const name of ['First batch', 'Second batch'])
      expect(
        (await s.apply({ operations: [{ type: 'site.update', name }] }, { label: 'AI', source: 'ai', runId: 'run_b', history: false })).ok
      ).toBe(true);
    const site = read(dir, SITE);
    site.description = 'Edited in another editor';
    write(dir, SITE, site);
    await s.abortRun();
    const attempted = JSON.parse(text((await s.compareConflict(SITE)).attempted));
    expect(attempted.name).toBe('Second batch');
    expect(attempted.description).not.toBe('Edited in another editor');
  });

  it('shows a file the run created as missing before the run, and one it deleted as missing in its attempt', async () => {
    const created = await runWithExternalEdit(true);
    const page = Object.values(created.s.state.pages).find((p) => p.title === 'AI page')!;
    const pagePath = `siteorigin/pages/${page.id}.json`;
    const edited = read(created.dir, pagePath);
    edited.title = 'AI page, edited by hand';
    write(created.dir, pagePath, edited);
    await created.s.abortRun();
    const newFile = await created.s.compareConflict(pagePath);
    expect(newFile.builder).toEqual({ state: 'missing' });
    expect(JSON.parse(text(newFile.attempted)).title).toBe('AI page');

    const { dir, s } = await make();
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Spare' }] }, { label: 'Add' })).ok).toBe(true);
    const about = Object.values(s.state.pages).find((p) => p.title === 'Spare')!.id;
    const aboutPath = `siteorigin/pages/${about}.json`;
    const original = readFileSync(join(dir, aboutPath), 'utf8');
    await s.beginRun('run_d');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.remove', pageId: about }] },
          { label: 'AI', source: 'ai', runId: 'run_d', history: false }
        )
      ).ok
    ).toBe(true);
    expect(existsSync(join(dir, aboutPath))).toBe(false);
    // Put back by hand, with an edit, while the run is still going.
    writeFileSync(join(dir, aboutPath), original.replace('"title"', '"note": "by hand",\n  "title"'));
    await s.abortRun();
    const removed = await s.compareConflict(aboutPath);
    expect(removed.attempted).toEqual({ state: 'missing' });
    expect(removed.builder).toEqual({ state: 'text', text: original });
    // A removal is listed with no file to keep, and still is after reopening.
    expect(await s.resolveConflict(aboutPath, 'restore')).toEqual({ ok: true });
    expect(s.savedCopies).toEqual([
      expect.objectContaining({ path: aboutPath, side: 'external' }),
      expect.objectContaining({ path: aboutPath, side: 'attempted', removed: true })
    ]);
    const removal = s.savedCopies[1];
    expect(existsSync(join(dir, removal.file))).toBe(false);
    expect(await s.readSavedCopy(removal.id)).toEqual({ ok: true, content: { state: 'missing' } });
    await s.close();
    expect((await reopen(dir)).savedCopies).toContainEqual(removal);
  });

  it('recovers a removal the run attempted as missing after a crash', async () => {
    const { dir, s } = await make();
    expect((await s.apply({ operations: [{ type: 'page.create', title: 'Spare' }] }, { label: 'Add' })).ok).toBe(true);
    const spare = Object.values(s.state.pages).find((p) => p.title === 'Spare')!.id;
    const sparePath = `siteorigin/pages/${spare}.json`;
    const original = readFileSync(join(dir, sparePath), 'utf8');
    await s.beginRun('run_r');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'page.remove', pageId: spare }] },
          { label: 'AI', source: 'ai', runId: 'run_r', history: false }
        )
      ).ok
    ).toBe(true);
    writeFileSync(join(dir, sparePath), original.replace('"title"', '"note": "by hand",\n  "title"'));
    const again = await reopen(dir);
    const compared = await again.compareConflict(sparePath);
    expect(compared.builder).toEqual({ state: 'text', text: original });
    expect(compared.attempted).toEqual({ state: 'missing' });
  });

  it('keeps the attempted version named while it cannot be read, and shows it once it can', async () => {
    const { dir } = await runWithExternalEdit();
    const marker = read(dir, '.siteorigin/sessions/active-run.json');
    const blob = join(dir, '.siteorigin/history/blobs', `${marker.paths[SITE].after}.json`);
    const away = join(dir, 'away.tmp');
    await fsp.rename(blob, away);
    // Crash, and the attempted version cannot be read as the project reopens.
    const again = await reopen(dir);
    expect((await again.compareConflict(SITE)).attempted).toEqual({ state: 'unreadable' });
    expect(readFileSync(join(dir, '.siteorigin/conflicts.json'), 'utf8')).toContain(marker.paths[SITE].after);
    await fsp.rename(away, blob);
    expect(nameIn((await again.compareConflict(SITE)).attempted)).toBe('AI name');
  });

  it('settles nothing while the attempted version cannot be read just now, and settles once it can', async () => {
    const { dir, s } = await runWithExternalEdit();
    const marker = read(dir, '.siteorigin/sessions/active-run.json');
    await s.abortRun();
    await s.close();
    const blob = join(dir, '.siteorigin/history/blobs', `${marker.paths[SITE].after}.json`);
    const external = readFileSync(join(dir, SITE), 'utf8');
    const restore = denyAccess(blob, 'read');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      expect((await again.compareConflict(SITE)).attempted).toEqual({ state: 'unreadable' });
      await expect(again.resolveConflict(SITE, 'restore')).rejects.toThrow(/could not be read/);
      await expect(again.resolveConflict(SITE, 'keep')).rejects.toThrow(/could not be read/);
      expect(again.conflicts).toEqual([expect.objectContaining({ path: SITE, aiRun: true })]);
      expect(again.savedCopies).toEqual([]);
      expect(readFileSync(join(dir, SITE), 'utf8')).toBe(external);
    } finally {
      restore();
    }
    expect(await again.resolveConflict(SITE, 'restore')).toEqual({ ok: true });
    expect(again.savedCopies.map((c) => c.side).sort()).toEqual(['attempted', 'external']);
  });

  it('settles a conflict whose attempted version is gone for good, with nothing of it to keep', async () => {
    const { dir, s } = await runWithExternalEdit();
    const marker = read(dir, '.siteorigin/sessions/active-run.json');
    await s.abortRun();
    await s.close();
    rmSync(join(dir, '.siteorigin/history/blobs', `${marker.paths[SITE].after}.json`));
    const again = await reopen(dir);
    expect((await again.compareConflict(SITE)).attempted).toEqual({ state: 'unreadable' });
    expect(await again.resolveConflict(SITE, 'restore')).toEqual({ ok: true });
    expect(again.savedCopies.map((c) => c.side)).toEqual(['external']);

    // A folder where the blob should be is damaged too, not a version to wait for.
    const other = await runWithExternalEdit();
    const named = read(other.dir, '.siteorigin/sessions/active-run.json').paths[SITE].after;
    await other.s.abortRun();
    await other.s.close();
    const blob = join(other.dir, '.siteorigin/history/blobs', `${named}.json`);
    rmSync(blob);
    mkdirSync(blob);
    const reopened = await reopen(other.dir);
    expect(await reopened.resolveConflict(SITE, 'keep')).toEqual({ ok: true });
    expect(reopened.conflicts).toEqual([]);
  });

  it('holds a conflict put back by hand until its attempted version can be listed under Saved copies', async () => {
    const { dir, s } = await runWithExternalEdit();
    const marker = readFileSync(join(dir, '.siteorigin/sessions/active-run.json'), 'utf8');
    await s.abortRun();
    const pre = text((await s.compareConflict(SITE)).builder);
    await s.close();
    // A crash before the rollback cleared its marker; the file is then put back by hand, and the recovery folder
    // cannot be written to as the project reopens.
    writeFileSync(join(dir, '.siteorigin/sessions/active-run.json'), marker);
    writeFileSync(join(dir, SITE), pre);
    const recovery = join(dir, '.siteorigin/recovery');
    mkdirSync(recovery, { recursive: true });
    const restore = denyAccess(recovery, 'write');
    let again: ProjectSession;
    try {
      again = await reopen(dir);
      expect(again.conflicts).toEqual([expect.objectContaining({ path: SITE, aiRun: true })]);
      expect(again.savedCopies).toEqual([]);
    } finally {
      restore();
    }
    expect((await again.reloadFromDisk()).ok).toBe(true);
    expect(again.conflicts).toEqual([]);
    expect(again.savedCopies).toEqual([expect.objectContaining({ path: SITE, side: 'attempted' })]);
  });

  it('keeps the attempted version when the file is put back by hand, in the open project or before it reopens', async () => {
    const live = await runWithExternalEdit();
    await live.s.abortRun();
    const compared = await live.s.compareConflict(SITE);
    writeFileSync(join(live.dir, SITE), text(compared.builder));
    expect((await live.s.reloadFromDisk()).ok).toBe(true);
    expect(live.s.conflicts).toEqual([]);
    expect(live.s.savedCopies).toEqual([expect.objectContaining({ path: SITE, side: 'attempted' })]);
    expect(await live.s.readSavedCopy(live.s.savedCopies[0].id)).toEqual({ ok: true, content: compared.attempted });

    const closed = await runWithExternalEdit();
    await closed.s.abortRun();
    const pre = text((await closed.s.compareConflict(SITE)).builder);
    await closed.s.close();
    writeFileSync(join(closed.dir, SITE), pre);
    const again = await reopen(closed.dir);
    expect(again.conflicts).toEqual([]);
    expect(again.savedCopies).toEqual([expect.objectContaining({ path: SITE, side: 'attempted' })]);
    expect(nameIn((await again.readSavedCopy(again.savedCopies[0].id)).content)).toBe('AI name');
  });

  it('recovers the attempted version after a crash in the middle of the run', async () => {
    const { dir } = await runWithExternalEdit();
    // Crash: the run never completed or aborted.
    const again = await reopen(dir);
    expect(again.conflicts).toEqual([expect.objectContaining({ path: SITE, aiRun: true })]);
    const compared = await again.compareConflict(SITE);
    expect(nameIn(compared.builder)).toBe('Persist');
    expect(nameIn(compared.attempted)).toBe('AI name');
  });

  it('recovers the latest attempted version after a crash between two batches', async () => {
    const { dir, s } = await make();
    await s.beginRun('run_c');
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'First batch' }] },
          { label: 'AI', source: 'ai', runId: 'run_c', history: false }
        )
      ).ok
    ).toBe(true);
    // The second batch is recorded in the run's marker, then the app dies before it is saved.
    const real = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).endsWith('journal.json')) throw Object.assign(new Error('injected crash'), { code: 'EIO' });
      return real(from, to);
    });
    await s
      .apply({ operations: [{ type: 'site.update', name: 'Second batch' }] }, { label: 'AI', source: 'ai', runId: 'run_c', history: false })
      .catch(() => undefined);
    vi.restoreAllMocks();
    const site = read(dir, SITE);
    expect(site.name).toBe('First batch');
    site.description = 'Edited in another editor';
    write(dir, SITE, site);
    const again = await reopen(dir, 'test', { force: true });
    const compared = await again.compareConflict(SITE);
    expect(nameIn(compared.builder)).toBe('Persist');
    expect(nameIn(compared.attempted)).toBe('Second batch');
  });

  it('keeps the attempted version across closing and reopening the project, and through garbage collection', async () => {
    const { dir, s } = await runWithExternalEdit();
    await s.abortRun();
    s.historyByteLimit = 0;
    await s.collectGarbage();
    await s.close();
    const again = await reopen(dir);
    expect(again.conflicts).toEqual([expect.objectContaining({ path: SITE, aiRun: true })]);
    await again.collectGarbage();
    const compared = await again.compareConflict(SITE);
    expect(nameIn(compared.builder)).toBe('Persist');
    expect(nameIn(compared.attempted)).toBe('AI name');
  });

  it('lists the attempted version under Saved copies once the conflict is settled, either way', async () => {
    const restored = await runWithExternalEdit();
    await restored.s.abortRun();
    const attempted = (await restored.s.compareConflict(SITE)).attempted;
    expect(await restored.s.resolveConflict(SITE, 'restore')).toEqual({ ok: true });
    expect(restored.s.savedCopies.map((c) => c.side).sort()).toEqual(['attempted', 'external']);
    const copy = restored.s.savedCopies.find((c) => c.side === 'attempted')!;
    expect(copy).toMatchObject({ path: SITE, kind: 'canonical' });
    expect(await restored.s.readSavedCopy(copy.id)).toEqual({ ok: true, content: attempted });
    await restored.s.close();
    const reopened = await reopen(restored.dir);
    expect(reopened.savedCopies).toContainEqual(copy);
    expect(await reopened.readSavedCopy(copy.id)).toEqual({ ok: true, content: attempted });

    const kept = await runWithExternalEdit();
    await kept.s.abortRun();
    const tried = (await kept.s.compareConflict(kept.s.conflicts[0].path)).attempted;
    expect(await kept.s.resolveConflict(SITE, 'keep')).toEqual({ ok: true });
    expect(kept.s.savedCopies.map((c) => c.side).sort()).toEqual(['attempted', 'builder']);
    expect(await kept.s.readSavedCopy(kept.s.savedCopies.find((c) => c.side === 'attempted')!.id)).toEqual({ ok: true, content: tried });
  });

  it('compares a conflict no AI run left as before: two versions, and no attempted copy when settled', async () => {
    const { dir, s } = await make();
    const HOME = 'src/routes/+page.svelte';
    writeFileSync(join(dir, HOME), '<h1>Hero edited by hand</h1>\n');
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Touch' }] }, { label: 'Touch' })).ok).toBe(true);
    expect(s.conflicts).toEqual([expect.not.objectContaining({ aiRun: true })]);
    const generated = await s.compareConflict(HOME);
    expect(Object.keys(generated).sort()).toEqual(['builder', 'disk', 'ok']);
    expect(generated.disk).toEqual({ state: 'text', text: '<h1>Hero edited by hand</h1>\n' });
    expect(generated.builder).toMatchObject({ state: 'text', text: expect.stringContaining('Generated by SiteOrigin Studio') });
    await s.resolveConflict(HOME, 'restore');
    expect(s.savedCopies.map((c) => c.side)).toEqual(['external']);

    // A project document an interrupted save (not an AI run) left in conflict.
    const other = await make();
    await other.s.close();
    const sitePath = join(other.dir, SITE);
    const site = JSON.parse(readFileSync(sitePath, 'utf8'));
    const content = toJson({ ...site, name: 'Saved by the app' });
    writeFileSync(join(other.dir, '.siteorigin/history/blobs', `${sha(content)}.json`), content);
    writeFileSync(
      join(other.dir, '.siteorigin/journal.json'),
      JSON.stringify({
        schemaVersion: SCHEMA_VERSION,
        writes: [{ path: SITE, blob: sha(content), before: sha(readFileSync(sitePath, 'utf8')) }],
        deletes: []
      })
    );
    write(other.dir, SITE, { ...site, description: 'Edited by hand' });
    const again = await reopen(other.dir);
    expect(again.conflicts).toEqual([expect.objectContaining({ path: SITE, kind: 'canonical' })]);
    expect(again.conflicts[0].aiRun).toBeUndefined();
    const manual = await again.compareConflict(SITE);
    expect(Object.keys(manual).sort()).toEqual(['builder', 'disk', 'ok']);
    expect(nameIn(manual.builder)).toBe('Saved by the app');
    expect(JSON.parse(text(manual.disk)).description).toBe('Edited by hand');
    expect(await again.resolveConflict(SITE, 'restore')).toEqual({ ok: true });
    expect(again.savedCopies.map((c) => c.side)).toEqual(['external']);
  });
});

describe('converting a design’s edited file to a code component (#737)', () => {
  /** A hero built in the editor, with a property and a tone axis (Foundation's own sections are code components). */
  const HERO_SPEC: DesignSpec = {
    componentId: 'project.hero',
    name: 'Hero',
    properties: { heading: P.str('Heading', 'Calm, considered rooms') },
    parts: { root: { nodeId: 'root', label: 'Hero' }, heading: { nodeId: 'heading', label: 'Heading' } },
    variantAxes: {
      tone: {
        label: 'Tone',
        default: 'default',
        options: {
          default: { label: 'Default' },
          inverse: { label: 'Dark', styles: { root: { base: { background: tok('color.inverse'), color: tok('color.on-inverse') } } } }
        }
      }
    },
    build: (b) =>
      b.el('root', 'section', { name: 'Hero', styles: { base: { paddingBlock: tok('space.3xl') } } }, [
        b.text('heading', 'h1', prop('heading'), { name: 'Heading' })
      ])
  };
  const HERO = foundationDesign(HERO_SPEC).id;
  const HERO_FILE = defFile(foundationDesign(HERO_SPEC));
  const placements = (st: ProjectSession['state'], defId: string) =>
    instancesOf(st, defId)
      .map((u) => `${u.owner.kind}:${u.owner.id}/${u.node.id}`)
      .sort();

  /** The business starter with the hero as the project's own design, placed first on Home. */
  async function makeWithHero() {
    const dir = mkdtempSync(join(tmpdir(), 'so-recovery-'));
    dirs.push(dir);
    const state = createStarterState('business', 'Persist', false);
    const hero = makeInstance(projectDesign(state, HERO_SPEC), {});
    const home = state.pages[state.site.homePageId];
    home.nodes[hero.id] = hero;
    home.rootIds.unshift(hero.id);
    const s = await ProjectSession.create(dir, state);
    return { dir, s };
  }

  /**
   * The hero placed on Home, on About, inside a project design and in the footer; then its generated file edited by
   * hand (a badge, its own count, a sibling design imported) and found so by a later save.
   */
  async function editedHero(edit = (text: string) => text) {
    const { dir, s } = await makeWithHero();
    const [, about] = s.state.site.pageOrder;
    const ok = async (operations: unknown[], label: string) => {
      const r = await s.apply({ operations } as never, { label });
      expect(r.ok, JSON.stringify(r.error)).toBe(true);
      return r;
    };
    await ok(
      [
        {
          type: 'node.insert',
          owner: { kind: 'page', id: about },
          parentId: null,
          definitionId: HERO,
          props: { heading: 'About hero' },
          variants: { tone: 'inverse' }
        }
      ],
      'Place'
    );
    const made = await ok([{ type: 'component.create', name: 'Landing block' }], 'Create');
    const design = made.results![0].definitionId as string;
    const root = s.state.components[design].tree!.rootIds[0];
    await ok([{ type: 'node.insert', owner: { kind: 'component', id: design }, parentId: root, definitionId: HERO }], 'Place in design');
    await ok([{ type: 'node.insert', owner: { kind: 'shell', id: 'footer' }, parentId: null, definitionId: HERO }], 'Place in footer');
    const before = placements(s.state, HERO);
    expect(before.length).toBeGreaterThanOrEqual(4);
    const generated = readFileSync(join(dir, HERO_FILE), 'utf8');
    const edited = edit(
      generated
        .replace('<script>\n', '<script>\n\timport Banner from "./foundation-cta-banner.svelte";\n\tlet count = $state(0);\n')
        .replace(/(<section [^>]*>)/, '$1\n\t<button type="button" class="hand-badge" onclick={() => count++}>New {count}</button>')
        .concat('\n<style>\n\t.hand-badge { color: rebeccapurple; }\n</style>\n')
    );
    writeFileSync(join(dir, HERO_FILE), edited);
    await ok([{ type: 'page.update', pageId: about, title: 'About us' }], 'Rename');
    return { dir, s, generated, edited, before, design };
  }
  const historySteps = (s: ProjectSession) => s.historyInfo().entries.filter((e) => e.applied).length;

  it('makes the edited file a code component every placement uses, keeps the design for its styles and clears the conflict', async () => {
    const { dir, s, generated, edited, before } = await editedHero();
    expect(edited).not.toBe(generated);
    expect(s.conflicts).toEqual([
      { path: HERO_FILE, kind: 'generated', reason: expect.stringMatching(/edited outside/), convert: { definitionId: HERO } }
    ]);
    const steps = historySteps(s);
    const r = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true, expect: sha(edited) });
    expect(r).toEqual({ ok: true, definitionId: expect.any(String) });
    const code = s.state.components[r.definitionId!];
    const hero = s.state.components[HERO];
    expect(code).toMatchObject({
      kind: 'code',
      owner: 'project',
      generatedFrom: HERO,
      componentId: hero.componentId,
      provenance: expect.objectContaining({ forkedFrom: HERO })
    });
    expect(code.sourcePath).toMatch(/^src\/lib\/siteorigin\/custom\/[A-Za-z0-9_-]+\.svelte$/);
    // The edited file byte for byte, but for the one import the new folder needs.
    expect(code.source).toBe(edited.replace('"./foundation-cta-banner.svelte"', '"../generated/foundation-cta-banner.svelte"'));
    expect(readFileSync(join(dir, code.sourcePath!), 'utf8')).toBe(code.source);
    // Its contract is the design's, so every placement's values and choices still apply.
    expect(Object.keys(code.properties)).toEqual(Object.keys(hero.properties));
    expect(Object.keys(code.variantAxes ?? {})).toEqual(Object.keys(hero.variantAxes ?? {}));
    expect(code.slots).toEqual(hero.slots);
    expect(code.dependencies).toContain(HERO);
    // Every placement moved, the About hero with its own heading and tone; the design is placed nowhere now.
    expect(placements(s.state, r.definitionId!)).toEqual(before);
    expect(placements(s.state, HERO)).toEqual([]);
    const aboutHero = instancesOf(s.state, r.definitionId!).find(
      (u) => u.owner.kind === 'page' && u.owner.id === s.state.site.pageOrder[1]
    )!.node;
    expect(aboutHero).toMatchObject({ props: { heading: 'About hero' }, variants: { tone: 'inverse' } });
    // The design's file is SiteOrigin Studio's again and the edited one is kept.
    expect(readFileSync(join(dir, HERO_FILE), 'utf8')).toBe(generated);
    expect(s.conflicts).toEqual([]);
    expect(s.savedCopies).toEqual([expect.objectContaining({ path: HERO_FILE, kind: 'generated', side: 'external' })]);
    expect(readFileSync(join(dir, s.savedCopies[0].file), 'utf8')).toBe(edited);
    // The design's rules, which the file's classes name, are still in the shared stylesheet; the pages use the code.
    expect(readFileSync(join(dir, 'src/lib/siteorigin/styles/components.css'), 'utf8')).toContain(
      `.${nodeClass(s.state.components[HERO], 'root')}`
    );
    const home = readFileSync(join(dir, 'src/routes/+page.svelte'), 'utf8');
    expect(home).toContain(`"${code.sourcePath!.replace('src/', '../')}"`);
    expect(home).not.toContain(HERO_FILE.split('/').pop());
    // One step of history.
    expect(historySteps(s)).toBe(steps + 1);
    expect(s.historyInfo().undoLabel).toBe(`Convert “${hero.name}” to code`);
  });

  it('undoes the whole conversion in one step without bringing the conflict back, and keeps it across a reopen', async () => {
    const { dir, s, before, edited, generated } = await editedHero();
    const r = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true });
    expect(r.ok).toBe(true);
    const code = s.state.components[r.definitionId!];
    expect((await s.undo()).ok).toBe(true);
    expect(placements(s.state, HERO)).toEqual(before);
    expect(Object.hasOwn(s.state.components, r.definitionId!)).toBe(false);
    expect(existsSync(join(dir, code.sourcePath!))).toBe(false);
    expect(s.conflicts).toEqual([]);
    expect(readFileSync(join(dir, HERO_FILE), 'utf8')).toBe(generated);
    // The edited file stays under Saved copies whatever is undone.
    expect(s.savedCopies).toHaveLength(1);
    expect((await s.redo()).ok).toBe(true);
    expect(placements(s.state, r.definitionId!)).toEqual(before);
    expect(readFileSync(join(dir, code.sourcePath!), 'utf8')).toBe(code.source);

    const [copy] = s.savedCopies;
    await s.close();
    const again = await reopen(dir);
    expect(again.state.components[r.definitionId!]).toMatchObject({ kind: 'code', source: code.source, generatedFrom: HERO });
    expect(placements(again.state, r.definitionId!)).toEqual(before);
    expect(again.conflicts).toEqual([]);
    expect(again.savedCopies).toEqual([copy]);
    expect(await again.readSavedCopy(copy.id)).toEqual({ ok: true, content: { state: 'text', text: edited } });
  });

  it('never offers it for a page, a stylesheet or a file that is not text, and refuses it there', async () => {
    const { dir, s } = await makeWithHero();
    const HOME = 'src/routes/+page.svelte';
    const CSS = 'src/lib/siteorigin/styles/components.css';
    writeFileSync(join(dir, HOME), '<h1>Hero edited by hand</h1>\n');
    writeFileSync(join(dir, CSS), '/* edited */\n');
    writeFileSync(join(dir, HERO_FILE), Buffer.from([0x3c, 0x70, 0x3e, 0x00, 0xff, 0x3c]));
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Touch' }] }, { label: 'Touch' })).ok).toBe(true);
    expect(s.conflicts.map((c) => c.path).sort()).toEqual([CSS, HERO_FILE, HOME].sort());
    expect(s.conflicts.filter((c) => c.convert)).toEqual([]);
    for (const path of [HOME, CSS, HERO_FILE]) {
      const r = await s.resolveConflict(path, 'convert', { codeAllowed: true });
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(/Only a component’s own file/);
    }
    expect(s.conflicts).toHaveLength(3);
    expect(Object.values(s.state.components).some((d) => d.kind === 'code' && d.owner === 'project')).toBe(false);
    expect(s.savedCopies).toEqual([]);
  });

  it('changes nothing when the edited code fails the checks, Developer mode is off, or the file changed since it was compared', async () => {
    const { dir, s, edited } = await editedHero((text) => text.replace('let count = $state(0);', 'let count = $state(0;'));
    const unchanged = () => {
      expect(s.conflicts).toEqual([expect.objectContaining({ path: HERO_FILE, convert: { definitionId: HERO } })]);
      expect(readFileSync(join(dir, HERO_FILE), 'utf8')).toBe(edited);
      expect(Object.values(s.state.components).some((d) => d.kind === 'code' && d.owner === 'project')).toBe(false);
      expect(s.savedCopies).toEqual([]);
    };
    const steps = historySteps(s);
    const bad = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true });
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/can’t become a code component: line \d+/);
    unchanged();
    // A valid file, but no Developer mode.
    const fixed = edited.replace('$state(0;', '$state(0);');
    writeFileSync(join(dir, HERO_FILE), fixed);
    const off = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: false });
    expect(off).toEqual({ ok: false, message: expect.stringMatching(/Custom code needs Developer mode/) });
    // Compared as one version, another there now.
    const stale = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true, expect: sha(edited) });
    expect(stale).toEqual({ ok: false, message: 'The file changed since you compared the versions. Look again, then choose.' });
    expect(s.conflicts).toEqual([expect.objectContaining({ path: HERO_FILE })]);
    expect(readFileSync(join(dir, HERO_FILE), 'utf8')).toBe(fixed);
    expect(s.savedCopies).toEqual([]);
    expect(historySteps(s)).toBe(steps);
    // An import that leads nowhere from the file's new folder is refused too.
    writeFileSync(join(dir, HERO_FILE), fixed.replace('"./foundation-cta-banner.svelte"', '"./no-such-design.svelte"'));
    const missing = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true });
    expect(missing.ok).toBe(false);
    expect(missing.message).toMatch(/no-such-design\.svelte.*not a file in this project/);
    expect(s.savedCopies).toEqual([]);
  });

  it('converts nothing once the file is SiteOrigin Studio’s version again, and lets the conflict go', async () => {
    const { dir, s, generated } = await editedHero();
    writeFileSync(join(dir, HERO_FILE), generated);
    const r = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true });
    expect(r).toEqual({ ok: false, message: 'The file is SiteOrigin Studio’s version again, so there is nothing to convert.' });
    expect(s.conflicts).toEqual([]);
    expect(Object.values(s.state.components).some((d) => d.kind === 'code' && d.owner === 'project')).toBe(false);
    expect(s.savedCopies).toEqual([]);
    // Without a plain yes for Developer mode, nothing is converted either.
    writeFileSync(join(dir, HERO_FILE), `${generated}<p>again</p>\n`);
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Again' }] }, { label: 'Touch' })).ok).toBe(true);
    expect((await s.resolveConflict(HERO_FILE, 'convert')).message).toMatch(/Custom code needs Developer mode/);
  });

  it('says to retry or reopen when the save stops after the project’s files are written', async () => {
    const { s } = await editedHero();
    // History and the revision cannot take their places once the documents and generated files have.
    vi.spyOn(s as unknown as { finishSave: () => Promise<unknown> }, 'finishSave').mockRejectedValueOnce(new Error('disk went away'));
    const r = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true });
    expect(r).toEqual({
      ok: false,
      message: expect.stringMatching(
        /could not be finished: disk went away Choose Retry in Project health, or close and reopen the project/
      )
    });
    expect(Object.values(s.state.components).some((d) => d.generatedFrom === HERO)).toBe(true);
  });

  it('leaves the edited file in place, still in conflict, when the conversion cannot be saved', async () => {
    const { dir, s, edited } = await editedHero();
    const persist = vi
      .spyOn(s as unknown as { persist: () => Promise<unknown> }, 'persist')
      .mockRejectedValueOnce(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' }));
    const r = await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/could not be saved, so nothing was converted/) });
    expect(readFileSync(join(dir, HERO_FILE), 'utf8')).toBe(edited);
    expect(s.conflicts).toEqual([expect.objectContaining({ path: HERO_FILE, convert: { definitionId: HERO } })]);
    expect(Object.values(s.state.components).some((d) => d.kind === 'code' && d.owner === 'project')).toBe(false);
    // And the choice can be made again.
    expect((await s.resolveConflict(HERO_FILE, 'convert', { codeAllowed: true })).ok).toBe(true);
    expect(s.conflicts).toEqual([]);
  });
});
