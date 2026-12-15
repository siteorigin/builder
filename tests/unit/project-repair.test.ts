/**
 * A project that won't open is repaired from its own saved versions (#3837): the versions it holds that can be read are
 * offered, newest first; restoring one keeps every document the folder held, and the records an open would replay over
 * it, in a folder of their own under .siteorigin/recovery/, under the project's lock, which another app's is never taken from.
 */
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inProcessGit, useTestGit } from './fixtures/git-in-process';

const env = vi.hoisted(() => ({ userData: '', failWrite: '' }));
// A write that fails part way through a restore (#6377): every other write is the real one.
vi.mock('../../src/main/project/fsutil', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/project/fsutil')>();
  return {
    ...real,
    atomicWrite: ((path, ...rest) =>
      env.failWrite && path === env.failWrite
        ? Promise.reject(new Error('the disk is full'))
        : real.atomicWrite(path, ...rest)) as typeof real.atomicWrite
  };
});
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, isPackaged: false, getAppPath: () => process.cwd(), getVersion: () => '0.0.0' },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: class {},
  shell: { showItemInFolder: vi.fn() }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { repairFolders, repairVersions, restoreForRepair } = await import('../../src/main/project/repair');
const { createStarterState } = await import('@catalogue/starters');

const git = inProcessGit();
let stopGit: () => void = () => undefined;
beforeAll(() => {
  stopGit = useTestGit(git);
  git.enabled = false;
});
afterAll(() => stopGit());

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = tmp('so-userdata-');
  env.failWrite = '';
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const DAMAGED = '{"themeId": "x"';
const SITE = 'siteorigin/site.json';

/** A closed project with versions "One" and then "Two" saved, edited since, and its site document then damaged. */
async function project(opts: { git?: boolean } = {}) {
  const dir = join(tmp('so-repair-'), 'cafe');
  mkdirSync(dir);
  git.enabled = !!opts.git;
  try {
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Cafe', false));
    const edit = async (description: string) =>
      expect((await s.apply({ operations: [{ type: 'site.update', description }] }, { label: description })).ok).toBe(true);
    await edit('First');
    const one = await s.saveVersion('One');
    await edit('Second');
    const two = await s.saveVersion('Two');
    await edit('Live');
    await s.close();
    expect(one.ok && two.ok).toBe(true);
    writeFileSync(join(dir, SITE), DAMAGED);
    return { dir, one: one.id!, two: two.id! };
  } finally {
    git.enabled = false;
  }
}

const versionsFile = (dir: string) =>
  JSON.parse(readFileSync(join(dir, '.siteorigin/versions/versions.json'), 'utf8')) as {
    versions: Array<{ id: string; time: string; docs: Record<string, string> }>;
  };
const objectOf = (dir: string, id: string, path: string) =>
  join(dir, '.siteorigin/versions/objects', versionsFile(dir).versions.find((v) => v.id === id)!.docs[path]);
/** Damage the stored copy of `path` in version `id`: by default with another version's copy, which reads as a document. */
function damageObject(dir: string, id: string, path: string, bytes: string | Buffer = 'not it') {
  writeFileSync(objectOf(dir, id, path), bytes);
}
const lock = (dir: string, l: object) =>
  writeFileSync(
    join(dir, '.siteorigin/lock.json'),
    JSON.stringify({ host: hostname(), started: new Date().toISOString(), token: 't', ...l })
  );

describe('the saved versions a project that won’t open offers', () => {
  it('are those that read back whole, newest first', async () => {
    const { dir, one, two } = await project();
    const times = new Map(versionsFile(dir).versions.map((v) => [v.id, v.time]));
    expect(await repairVersions(dir)).toEqual([
      { id: two, name: 'Two', time: times.get(two) },
      { id: one, name: 'One', time: times.get(one) }
    ]);
  });

  it('leave out one whose stored document is damaged', async () => {
    const { dir, one, two } = await project();
    // One's site document in Two's place: a sound document, but not the one Two recorded.
    damageObject(dir, two, SITE, readFileSync(objectOf(dir, one, SITE)));
    expect((await repairVersions(dir)).map((v) => v.id)).toEqual([one]);
  });

  it('are read from Git for versions saved there', async () => {
    const { dir, one, two } = await project({ git: true });
    expect((await repairVersions(dir)).map((v) => v.id)).toEqual([two, one]);
  });

  it('are none when the list of versions can’t be read, or there is none', async () => {
    const { dir } = await project();
    writeFileSync(join(dir, '.siteorigin/versions/versions.json'), '{');
    expect(await repairVersions(dir)).toEqual([]);
    rmSync(join(dir, '.siteorigin/versions'), { recursive: true });
    expect(await repairVersions(dir)).toEqual([]);
  });
});

describe('restoring one', () => {
  it('keeps every document and replayed record aside, puts the version back, and the project opens', async () => {
    const { dir, one } = await project();
    writeFileSync(join(dir, 'siteorigin/pages/stray copy.json'), '{}');
    const records = {
      'journal.json': 'an interrupted save',
      'sessions/active-run.json': 'a run',
      'conflicts.json': 'held',
      'versions/restoring.json': 'a restore',
      // The backup the save it finished owed (#6494): owed for documents set aside, never for the version put back.
      'backup-owed.json': 'a1b2c3d4e5f60718\n'
    };
    for (const [rel, text] of Object.entries(records)) {
      mkdirSync(join(dir, '.siteorigin', rel, '..'), { recursive: true });
      writeFileSync(join(dir, '.siteorigin', rel), text);
    }
    // The project keeps its own manifest; a damaged record of what was published goes aside on its own.
    const manifest = JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8'));
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ ...manifest, workingCopyName: 'Cafe working copy' }));
    writeFileSync(join(dir, 'siteorigin/published.json'), '[]');
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/orphan-1a2b3c.png'), 'png');
    const before = readdirSync(join(dir, '.siteorigin/history'));

    const r = await ProjectSession.whileLocked(dir, 'me', () => restoreForRepair(dir, one));
    if (!('done' in r) || !r.done.ok) throw new Error(`not restored: ${JSON.stringify(r)}`);
    const archive = r.done.archive;
    expect(r.done.name).toBe('One');
    expect(archive.startsWith(join(dir, '.siteorigin/recovery/repair-'))).toBe(true);

    // Nothing deleted: the damaged file byte for byte, the stray page, the records an open would replay, History.
    expect(readFileSync(join(archive, SITE), 'utf8')).toBe(DAMAGED);
    expect(readFileSync(join(archive, 'siteorigin/pages/stray copy.json'), 'utf8')).toBe('{}');
    for (const [rel, text] of Object.entries(records)) expect(readFileSync(join(archive, '.siteorigin', rel), 'utf8')).toBe(text);
    expect(readFileSync(join(archive, 'siteorigin/published.json'), 'utf8')).toBe('[]');
    expect(readdirSync(join(archive, '.siteorigin/history'))).toEqual(before);
    expect(readFileSync(join(archive, 'static/assets/orphan-1a2b3c.png'), 'utf8')).toBe('png');
    // And out of the project, but the imported file it no longer names, which a sweep takes in its own time.
    for (const gone of [
      'siteorigin/pages/stray copy.json',
      'siteorigin/published.json',
      '.siteorigin/history',
      ...Object.keys(records).map((r) => `.siteorigin/${r}`)
    ])
      expect(existsSync(join(dir, gone))).toBe(false);
    expect(existsSync(join(dir, 'static/assets/orphan-1a2b3c.png'))).toBe(true);
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);

    const s = await ProjectSession.open(dir, 'me');
    try {
      expect(s.state.site.description).toBe('First');
      expect(s.state.manifest.workingCopyName).toBe('Cafe working copy');
      expect(s.readOnly).toBeFalsy();
      expect(s.finishedSaveOnOpen).toBe(false);
    } finally {
      await s.close();
    }
  });

  it('refuses a version that went bad since it was offered, and changes nothing', async () => {
    const { dir, two } = await project();
    expect((await repairVersions(dir)).map((v) => v.id)).toContain(two);
    damageObject(dir, two, SITE);
    const r = await ProjectSession.whileLocked(dir, 'me', () => restoreForRepair(dir, two));
    expect(r).toEqual({ done: { ok: false, message: 'Part of this saved version is missing or damaged, so it can’t be restored.' } });
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
    expect(
      readdirSync(join(dir, '.siteorigin'))
        .concat(existsSync(join(dir, '.siteorigin/recovery')) ? readdirSync(join(dir, '.siteorigin/recovery')) : [])
        .filter((n) => n.startsWith('repair-'))
    ).toEqual([]);
    expect(existsSync(join(dir, '.siteorigin/history'))).toBe(true);
  });

  it('never writes over a document of a newer format', async () => {
    const { dir, one } = await project();
    const manifest = JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8'));
    const newer = JSON.stringify({ ...manifest, schemaVersion: manifest.schemaVersion + 1 });
    writeFileSync(join(dir, 'siteorigin.project.json'), newer);
    const r = await ProjectSession.whileLocked(dir, 'me', () => restoreForRepair(dir, one));
    expect('done' in r && r.done.ok).toBe(false);
    expect(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).toBe(newer);
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
    expect(existsSync(join(dir, '.siteorigin/history'))).toBe(true);
  });

  it('restores nothing in a project that opens now', async () => {
    const { dir, one } = await project();
    const sound = readFileSync(join(dir, 'siteorigin/tokens.json'), 'utf8');
    writeFileSync(join(dir, SITE), readFileSync(objectOf(dir, one, SITE)));
    const r = await ProjectSession.whileLocked(dir, 'me', () => restoreForRepair(dir, one));
    expect(r).toEqual({ done: { ok: false, message: 'This project opens now, so nothing was restored. Open it again.' } });
    expect(existsSync(join(dir, '.siteorigin/history'))).toBe(true);
    expect(readFileSync(join(dir, 'siteorigin/tokens.json'), 'utf8')).toBe(sound);
  });
});

/** The folders repairs kept, in .siteorigin/recovery. */
const keptFolders = (dir: string) => readdirSync(join(dir, '.siteorigin/recovery')).filter((n) => n.startsWith('repair-'));

/** While `run` runs, the disk is full for any rename `full` picks, by the project-relative path it lands at. */
async function diskFull<T>(dir: string, full: (to: string) => boolean, run: () => Promise<T>): Promise<T> {
  const rename = promises.rename.bind(promises);
  const spy = vi.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
    if (full(relative(dir, String(to)).replaceAll('\\', '/')))
      throw Object.assign(new Error('ENOSPC: no space left on device, rename'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  try {
    return await run();
  } finally {
    spy.mockRestore();
  }
}

describe('a repair tried again after one that stopped part way (#6383)', () => {
  const RECOVERY = '.siteorigin/recovery';
  /** The project with its latest page text, History and files, opened and refused: what an author must find again. */
  async function refused() {
    const { dir, one, two } = await project();
    const page = `siteorigin/pages/${readdirSync(join(dir, 'siteorigin/pages'))[0]}`;
    // The draft of the moment: a title no version has.
    const latest = JSON.stringify({ ...JSON.parse(readFileSync(join(dir, page), 'utf8')), title: 'Latest 156' });
    writeFileSync(join(dir, page), latest);
    const history = readdirSync(join(dir, '.siteorigin/history'));
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions.length).toBe(2);
    return { dir, one, two, page, latest, history, c };
  }
  const keptAt = (dir: string, folder: string, rel: string) => join(dir, RECOVERY, folder, rel);
  const listed = (dir: string) => JSON.parse(readFileSync(join(dir, RECOVERY, 'repairs.json'), 'utf8')) as { repairs: unknown[] };

  it('names the folder from before the first attempt, on opening too, and Project health lists both from then on', async () => {
    const { dir, one, page, latest, history, c } = await refused();
    const failed = await diskFull(
      dir,
      (to) => to === SITE,
      () => c.repairDamaged(dir, one)
    );
    const [original] = keptFolders(dir);
    expect(failed).toEqual({
      ok: false,
      message: expect.stringContaining(`Everything the project held is kept in ${RECOVERY}/${original}.`)
    });
    // The draft is gone from the project by now: the retry finds the version's text in its place.
    const older = readFileSync(join(dir, page), 'utf8');
    expect(older).not.toContain('Latest 156');

    // Tried again by the app started afresh, as after a crash: nothing of the first attempt is remembered but on disk.
    const next = new Controller(() => null);
    expect((await next.trustAndOpen(dir)).ok).toBe(false);
    const restored = await next.repairDamaged(dir, one);
    const archive = join(dir, RECOVERY, original);
    expect(restored).toEqual({ ok: true, name: 'One', archive, retried: true });
    expect(readFileSync(keptAt(dir, original, page), 'utf8')).toBe(latest);
    expect(readFileSync(keptAt(dir, original, SITE), 'utf8')).toBe(DAMAGED);
    expect(readdirSync(keptAt(dir, original, '.siteorigin/history'))).toEqual(history);
    // What the retry replaced is kept too, in a folder named as the retry's.
    expect(keptFolders(dir)).toEqual([original, `${original}-retry-1`]);
    expect(readFileSync(keptAt(dir, `${original}-retry-1`, SITE), 'utf8')).toBe(DAMAGED);
    expect(readFileSync(keptAt(dir, `${original}-retry-1`, page), 'utf8')).toBe(older);

    expect((await next.trustAndOpen(dir)).ok).toBe(true);
    expect(next.session?.recoveryNotes).toEqual([
      `This project was restored from “One”. Its files as they were before the first attempt are kept in ${archive}. Project health lists them.`
    ]);
    const folders = [
      { folder: `${RECOVERY}/${original}`, at: expect.any(Number), version: 'One', attempt: 1, attempts: 2 },
      { folder: `${RECOVERY}/${original}-retry-1`, at: expect.any(Number), version: 'One', attempt: 2, attempts: 2 }
    ];
    expect(next.snapshot()?.repairFolders).toEqual(folders);
    await next.close();

    // Opened again: told once, listed still.
    const later = new Controller(() => null);
    expect((await later.trustAndOpen(dir)).ok).toBe(true);
    expect(later.session?.recoveryNotes).toEqual([]);
    expect(later.snapshot()?.repairFolders).toEqual(folders);
    await later.close();
    // One deleted by the author is no longer listed.
    rmSync(join(dir, RECOVERY, `${original}-retry-1`), { recursive: true });
    const last = new Controller(() => null);
    expect((await last.trustAndOpen(dir)).ok).toBe(true);
    expect(last.snapshot()?.repairFolders).toEqual([folders[0]]);
    await last.close();
  });

  it('keeps with the first attempt’s files what it stopped before setting aside, whichever version is chosen next', async () => {
    const { dir, one, two, history, c } = await refused();
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    writeFileSync(join(dir, 'static/assets/early-1a2b3c.png'), 'early');
    // A file only “Two” names (its site's description is its name), so the first attempt has no need to keep it.
    writeFileSync(join(dir, 'static/assets/Second'), 'named');
    writeFileSync(join(dir, '.siteorigin/backup-owed.json'), 'owed\n');
    const failed = await diskFull(
      dir,
      (to) => to.endsWith('/.siteorigin/history'),
      () => c.repairDamaged(dir, two)
    );
    expect(failed.ok).toBe(false);
    const [original] = keptFolders(dir);
    expect(existsSync(keptAt(dir, original, '.siteorigin/history'))).toBe(false);
    expect(readdirSync(keptAt(dir, original, 'static/assets'))).toEqual(['early-1a2b3c.png']);
    writeFileSync(join(dir, 'static/assets/early-1a2b3c.png'), 'another');

    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true, name: 'One', retried: true });
    expect(readdirSync(keptAt(dir, original, '.siteorigin/history'))).toEqual(history);
    expect(readFileSync(keptAt(dir, original, '.siteorigin/backup-owed.json'), 'utf8')).toBe('owed\n');
    expect(readFileSync(keptAt(dir, original, 'static/assets/Second'), 'utf8')).toBe('named');
    // Never over what it holds: the later copy is the retry's own.
    expect(readFileSync(keptAt(dir, original, 'static/assets/early-1a2b3c.png'), 'utf8')).toBe('early');
    expect(readFileSync(keptAt(dir, `${original}-retry-1`, 'static/assets/early-1a2b3c.png'), 'utf8')).toBe('another');
    // The version that was put back is the one named, not the one tried first.
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.recoveryNotes).toEqual([expect.stringMatching(/^This project was restored from “One”\./)]);
    await c.close();
  });

  it('is told of at the next opening when the author keeps the project open now instead', async () => {
    const { dir, one, c } = await refused();
    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true });
    const { lifecycle } = c as unknown as { lifecycle: { makeWay: () => Promise<{ ok: boolean }> } };
    const stays = vi.spyOn(lifecycle, 'makeWay');
    stays.mockResolvedValueOnce({ ok: false });
    expect((await c.trustAndOpen(dir)).ok).toBe(false);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.recoveryNotes).toEqual([expect.stringMatching(/^This project was restored from “One”\./)]);
    await c.close();
    // And no more once it was.
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.recoveryNotes).toEqual([]);
    await c.close();
  });

  it('still knows the first attempt’s folder when the list is damaged or gone before the retry', async () => {
    for (const spoil of [(list: string) => writeFileSync(list, '{ "repairs": ['), (list: string) => rmSync(list)]) {
      const { dir, one, c } = await refused();
      await diskFull(
        dir,
        (to) => to === SITE,
        () => c.repairDamaged(dir, one)
      );
      const archive = join(dir, RECOVERY, keptFolders(dir)[0]);
      spoil(join(dir, RECOVERY, 'repairs.json'));
      expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true, archive, retried: true });
      expect((await repairFolders(dir)).map((f) => [f.attempt, f.attempts])).toEqual([
        [1, 2],
        [2, 2]
      ]);
    }
  });

  it('is another repair when the project is damaged again after one that finished, opened since or not', async () => {
    const { dir, one, c } = await refused();
    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true });
    writeFileSync(join(dir, SITE), DAMAGED);
    expect((await c.trustAndOpen(dir)).ok).toBe(false);
    const again = await c.repairDamaged(dir, one);
    expect(again).toMatchObject({ ok: true });
    expect(again).not.toHaveProperty('retried');
    expect((await repairFolders(dir)).map((f) => [f.attempt, f.attempts])).toEqual([
      [1, 1],
      [1, 1]
    ]);
  });

  it('says where the files are when every attempt fails, and when the project is put right by hand instead', async () => {
    const { dir, one, c } = await refused();
    const full = () =>
      diskFull(
        dir,
        (to) => to === SITE,
        () => c.repairDamaged(dir, one)
      );
    await full();
    const [original] = keptFolders(dir);
    expect(await full()).toEqual({
      ok: false,
      message: expect.stringContaining(
        `The project’s files as they were before the first attempt are kept in ${RECOVERY}/${original}, and as this attempt found them in ${RECOVERY}/${original}-retry-1.`
      )
    });
    // Deleted by the author: its name, which the list still holds, is never given to another attempt's.
    rmSync(join(dir, RECOVERY, `${original}-retry-1`), { recursive: true });
    expect(await full()).toEqual({ ok: false, message: expect.stringContaining(`${original}-retry-2.`) });
    writeFileSync(join(dir, SITE), readFileSync(objectOf(dir, one, SITE)));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.recoveryNotes).toEqual([
      `This project opens now, though restoring it from “One” may not have finished. Its files as they were before the first attempt are kept in ${join(dir, RECOVERY, original)}. Project health lists them.`
    ]);
    await c.close();

    // That repair is over: one after it starts from the files it finds, and is listed first.
    writeFileSync(join(dir, SITE), DAMAGED);
    expect((await c.trustAndOpen(dir)).ok).toBe(false);
    const again = await c.repairDamaged(dir, one);
    expect(again).toMatchObject({ ok: true });
    expect(again).not.toHaveProperty('retried');
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.snapshot()?.repairFolders?.map((f) => [join(dir, f.folder), f.attempt, f.attempts])).toEqual([
      [(again as { archive: string }).archive, 1, 1],
      [join(dir, RECOVERY, original), 1, 3],
      [join(dir, RECOVERY, `${original}-retry-2`), 3, 3]
    ]);
    await c.close();
  });

  it('changes nothing when the attempt can’t be listed, and a damaged list neither stops it nor loses a folder', async () => {
    const { dir, one, page, latest, history, c } = await refused();
    const failed = await diskFull(
      dir,
      (to) => to === `${RECOVERY}/repairs.json`,
      () => c.repairDamaged(dir, one)
    );
    expect(failed).toEqual({ ok: false, message: expect.stringMatching(/could not be set aside, so nothing was changed: ENOSPC/) });
    expect(readFileSync(join(dir, page), 'utf8')).toBe(latest);
    expect(readdirSync(join(dir, '.siteorigin/history'))).toEqual(history);

    await diskFull(
      dir,
      (to) => to === SITE,
      () => c.repairDamaged(dir, one)
    );
    const earlier = keptFolders(dir);
    for (const file of ['repairs.json', 'repairs-copy.json']) writeFileSync(join(dir, RECOVERY, file), '{ "repairs": [');
    const restored = await c.repairDamaged(dir, one);
    expect(restored).toMatchObject({ ok: true });
    expect(listed(dir).repairs).toHaveLength(1);
    const unlisted = (folder: string) => ({ folder, at: expect.any(Number), version: '', attempt: 0, attempts: 0 });
    expect(await repairFolders(dir)).toEqual([
      expect.objectContaining({ folder: relative(dir, (restored as { archive: string }).archive).replaceAll('\\', '/'), attempt: 1 }),
      ...earlier
        .sort()
        .reverse()
        .map((n) => unlisted(`${RECOVERY}/${n}`))
    ]);
    const aside = readdirSync(join(dir, RECOVERY)).filter((n) => /^repairs-unreadable-\d+\.json$/.test(n));
    expect(aside.map((n) => readFileSync(join(dir, RECOVERY, n), 'utf8'))).toEqual(['{ "repairs": [']);
  });

  it('never lists a folder outside the recovery folder, or one reached through a link', async () => {
    const { dir, one, c } = await refused();
    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true });
    const [name] = keptFolders(dir);
    const other = tmp('so-other-');
    symlinkSync(other, join(dir, RECOVERY, 'repair-linked'), 'junction');
    const list = listed(dir).repairs as Array<{ attempts: Array<{ folder: string }> }>;
    const entry = list[0].attempts[0];
    rmSync(join(dir, RECOVERY, 'repairs-copy.json'));
    const write = (folder: string) =>
      writeFileSync(join(dir, RECOVERY, 'repairs.json'), JSON.stringify({ repairs: [...list, { attempts: [{ ...entry, folder }] }] }));
    write('repair-linked');
    expect((await repairFolders(dir)).map((f) => f.folder)).toEqual([`${RECOVERY}/${name}`]);
    write('repair-/../../../siteorigin');
    expect((await repairFolders(dir)).map((f) => [f.folder, f.attempt])).toEqual([[`${RECOVERY}/${name}`, 0]]);
  });
});

describe('the lock a repair holds', () => {
  it('is never taken from another app that is running, nor from an opening in this one', async () => {
    const { dir, one } = await project();
    const run = vi.fn(() => restoreForRepair(dir, one));
    for (const instance of ['another-app', 'me']) {
      lock(dir, { pid: process.pid, instance });
      const r = await ProjectSession.whileLocked(dir, 'me', run);
      expect('locked' in r).toBe(true);
    }
    expect(run).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
  });

  it('is taken from an app on this computer that has gone', async () => {
    const { dir, one } = await project();
    lock(dir, { pid: 2 ** 22 + 12345, instance: 'gone' });
    const r = await ProjectSession.whileLocked(dir, 'me', () => restoreForRepair(dir, one));
    expect('done' in r && r.done.ok).toBe(true);
  });
});

describe('from the damaged project dialog', () => {
  it('offers the versions, restores only a folder it offered, and the project then opens', async () => {
    const { dir, one, two } = await project();
    const c = new Controller(() => null);
    const refused = { ok: false, message: 'This project can’t be restored from here. Open it again, then choose a version.' };
    expect(await c.repairDamaged(dir, one)).toEqual(refused);
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.damaged?.versions.map((v) => v.id)).toEqual([two, one]);
    // Only a version it offered.
    expect(await c.repairDamaged(dir, 'vnotoffered1')).toEqual(refused);
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
    const restored = await c.repairDamaged(dir, one);
    expect(restored).toMatchObject({ ok: true, name: 'One' });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.state.site.description).toBe('First');
    // Where its own files went is said once it is open, not only in a notice that the opening may clear.
    expect(c.session?.recoveryNotes).toEqual([
      `This project was restored from “One”. Its files as they were before are kept in ${(restored as { archive: string }).archive}. Project health lists them.`
    ]);
    await c.close();
  });

  it('says so, changing nothing, for a version it didn’t offer or while another app holds the project', async () => {
    const { dir, one, two } = await project();
    damageObject(dir, two, SITE);
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions.map((v) => v.id)).toEqual([one]);
    // In the list of versions, but not offered: it can't be read.
    expect(await c.repairDamaged(dir, two)).toEqual({
      ok: false,
      message: 'This project can’t be restored from here. Open it again, then choose a version.'
    });
    lock(dir, { pid: process.pid, instance: 'another-app' });
    const r = await c.repairDamaged(dir, one);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(
      /already open in SiteOrigin Studio on this computer\. Close it there, then restore it\. Nothing was changed\.$/
    );
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
  });
});

describe('a project whose manifest is missing (#6370)', () => {
  const MANIFEST = 'siteorigin.project.json';
  /** A closed project with "One" saved, edited since, and then its manifest moved away; its documents and versions stay. */
  async function manifestless() {
    const dir = join(tmp('so-repair-'), 'cafe');
    mkdirSync(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Cafe', false));
    expect((await s.apply({ operations: [{ type: 'site.update', description: 'First' }] }, { label: 'First' })).ok).toBe(true);
    const one = await s.saveVersion('One');
    expect(one.ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'site.update', description: 'Live' }] }, { label: 'Live' })).ok).toBe(true);
    await s.close();
    const id = projectIdIn(dir);
    expect(id).toMatch(/\S/);
    rmSync(join(dir, MANIFEST));
    return { dir, one: one.id!, id };
  }
  const projectIdIn = (dir: string) => (JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')) as { projectId: string }).projectId;
  const choose = async (path: string) => {
    const { dialog } = await import('electron');
    vi.mocked(dialog.showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [path] });
  };

  it('offers its readable versions to Find folder…, Open project…, a drop and a folder opened by name, and restores it', async () => {
    const { dir, one, id } = await manifestless();
    const c = new Controller(() => null);
    const offered = (r: Awaited<ReturnType<typeof c.open>>) => {
      expect(r.ok).toBe(false);
      expect(r.damaged).toMatchObject({ dir, versions: [{ id: one, name: 'One' }] });
      expect(r.damaged?.reason).toContain(MANIFEST);
    };
    await choose(dir);
    offered(await c.open(undefined, { folder: true, replaces: dir }));
    offered(await c.open(undefined, { folder: true }));
    offered(await c.open());
    offered(await c.open(dir));
    offered(await c.open(dir, { dropped: true }));
    // Open Recent still finds its entry missing, and looks for it with Find folder…, which offers the versions.
    expect(await c.open(dir, { recent: true })).toEqual({ ok: false, missing: true });
    // Offering it changed nothing in the folder.
    expect(existsSync(join(dir, MANIFEST))).toBe(false);
    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true, name: 'One' });
    // The project comes back as itself, by its own ID, and opens.
    expect(projectIdIn(dir)).toBe(id);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.state.site.description).toBe('First');
    await c.close();
  });

  it('is still no project, and nothing is written, when none of its versions can be read or it has none', async () => {
    const { dir, one } = await manifestless();
    damageObject(dir, one, SITE);
    const c = new Controller(() => null);
    await choose(dir);
    const unreadable = await c.open(undefined, { folder: true, replaces: dir });
    expect(unreadable.damaged).toBeUndefined();
    expect(unreadable.message).toBeTruthy();
    // An ordinary folder is answered as it always was, and nothing is made in it.
    const plain = tmp('so-plain-');
    writeFileSync(join(plain, 'notes.txt'), 'hello');
    await choose(plain);
    const r = await c.open(undefined, { folder: true, replaces: dir });
    expect(r.damaged).toBeUndefined();
    expect(r.message).toMatch(/not a SiteOrigin Studio project/);
    expect(readdirSync(plain)).toEqual(['notes.txt']);
    expect((await c.open(plain)).damaged).toBeUndefined();
    expect(readdirSync(plain)).toEqual(['notes.txt']);
  });

  it('is offered only for a folder with documents and saved versions of its own', async () => {
    const { dir } = await manifestless();
    const c = new Controller(() => null);
    // A copy of a project's saved versions kept in some other folder, with none of its documents beside it.
    const copy = tmp('so-copy-');
    cpSync(join(dir, '.siteorigin'), join(copy, '.siteorigin'), { recursive: true });
    expect((await c.open(copy)).damaged).toBeUndefined();
    // Saved versions reached through a link, documents and all, are not the folder's own.
    const linked = tmp('so-linked-');
    cpSync(join(dir, 'siteorigin'), join(linked, 'siteorigin'), { recursive: true });
    symlinkSync(join(dir, '.siteorigin'), join(linked, '.siteorigin'), 'junction');
    expect((await c.open(linked)).damaged).toBeUndefined();
    expect(existsSync(join(linked, MANIFEST))).toBe(false);
  });
});

describe('a project whose documents are inconsistent (#6377)', () => {
  /** A closed project with version "One" saved, edited since, and then its only page's file gone from the folder. */
  async function missingPage(extra = false) {
    const dir = join(tmp('so-repair-'), 'cafe');
    mkdirSync(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Cafe', false));
    const edit = async (description: string) =>
      expect((await s.apply({ operations: [{ type: 'site.update', description }] }, { label: description })).ok).toBe(true);
    await edit('First');
    const one = await s.saveVersion('One');
    await edit('Live');
    if (extra) expect((await s.apply({ operations: [{ type: 'page.create', title: 'Later' }] }, { label: 'Later' })).ok).toBe(true);
    const page = `siteorigin/pages/${s.state.site.homePageId}.json`;
    await s.close();
    expect(one.ok).toBe(true);
    const text = readFileSync(join(dir, page), 'utf8');
    rmSync(join(dir, page));
    return { dir, one: one.id!, page, text };
  }

  it('offers them as well while its History can’t be read (#6424), never opening it read-only', async () => {
    const { dir, one } = await missingPage();
    writeFileSync(join(dir, '.siteorigin', 'history', 'history.json'), '');
    const c = new Controller(() => null);
    const r = await c.trustAndOpen(dir);
    expect(r).toMatchObject({ ok: false, damaged: { reason: expect.stringMatching(/documents are inconsistent/) } });
    expect(r.damaged?.versions.map((v) => v.id)).toEqual([one]);
    expect(c.session).toBeNull();
  });

  it('never takes a page made since the version restored for one missing from the folder', async () => {
    const { dir, one } = await missingPage(true);
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions.map((v) => v.id)).toEqual([one]);
    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true, name: 'One' });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(Object.values(c.session!.state.pages).map((p) => p.title)).not.toContain('Later');
    expect(c.session!.missingHeld()).toEqual([]);
    expect(c.session!.conflicts).toEqual([]);
    await c.close();
  });

  it('offers its saved versions, and restoring one brings the missing page back and opens it', async () => {
    const { dir, one, page, text } = await missingPage();
    const c = new Controller(() => null);
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.damaged?.reason).toMatch(
      /^This project's documents are inconsistent, so it was not opened to protect your site: The site has no Home page\./
    );
    expect(r.damaged?.versions.map((v) => v.id)).toEqual([one]);
    expect(existsSync(join(dir, page))).toBe(false);
    const site = readFileSync(join(dir, SITE), 'utf8');
    chmodSync(join(dir, SITE), 0o600);
    const restored = await c.repairDamaged(dir, one);
    expect(restored).toMatchObject({ ok: true, name: 'One' });
    // The folder's own documents are kept aside first, as for a damaged file.
    const archive = (restored as { archive: string }).archive;
    expect(readFileSync(join(archive, SITE), 'utf8')).toBe(site);
    // Put back with the mode the folder's own had.
    if (process.platform !== 'win32') expect(statSync(join(dir, SITE)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(dir, page), 'utf8'))).toEqual(JSON.parse(text));
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.state.site.description).toBe('First');
    await c.close();
  });

  it('says how to recover when no saved version can be read, and changes nothing', async () => {
    const { dir, page } = await missingPage();
    rmSync(join(dir, '.siteorigin/versions'), { recursive: true });
    const site = readFileSync(join(dir, SITE), 'utf8');
    const c = new Controller(() => null);
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.damaged).toMatchObject({ dir, versions: [], reveal: join(dir, 'siteorigin.project.json') });
    expect(r.damaged?.reason).toMatch(/Page order references missing page/);
    expect(await c.repairDamaged(dir, 'vnone')).toEqual({
      ok: false,
      message: 'This project can’t be restored from here. Open it again, then choose a version.'
    });
    expect(existsSync(join(dir, page))).toBe(false);
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(site);
    const recovery = join(dir, '.siteorigin/recovery');
    expect(existsSync(recovery) ? readdirSync(recovery).filter((n) => n.startsWith('repair-')) : []).toEqual([]);
  });

  /**
   * A closed project with version "One" saved before About was added and Home renamed, About's file then gone, and no
   * History: written early, the version's site document would let the newer Home open without About, a mix of the two.
   */
  async function olderVersion() {
    const dir = join(tmp('so-repair-'), 'cafe');
    mkdirSync(dir);
    const s = await ProjectSession.create(dir, createStarterState('blank', 'Cafe', false));
    const home = `siteorigin/pages/${s.state.site.homePageId}.json`;
    const one = await s.saveVersion('One');
    const added = await s.apply(
      {
        operations: [
          { type: 'page.create', pageId: 'pg_about', title: 'About', route: '/about/' },
          { type: 'page.update', pageId: s.state.site.homePageId, title: 'Welcome' }
        ]
      },
      { label: 'About' }
    );
    expect(added.ok).toBe(true);
    await s.close();
    expect(one.ok).toBe(true);
    const site = readFileSync(join(dir, SITE), 'utf8');
    const newerHome = readFileSync(join(dir, home), 'utf8');
    rmSync(join(dir, 'siteorigin/pages/pg_about.json'));
    // With History, the page About's step made would be held as saved and the project open (#6376): a folder copied
    // without it is the one that stops at its documents.
    rmSync(join(dir, '.siteorigin/history'), { recursive: true });

    return { dir, home, newerHome, site, one: one.id! };
  }
  const repairs = (dir: string) => readdirSync(join(dir, '.siteorigin/recovery')).filter((n) => n.startsWith('repair-'));

  it('stays unopenable while a restore cut short is part way, and is offered the repair again', async () => {
    const { dir, home, newerHome, site, one } = await olderVersion();
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions.map((v) => v.id)).toEqual([one]);
    env.failWrite = join(dir, home);
    expect((await c.repairDamaged(dir, one)).ok).toBe(false);
    // Again from the same offer, without opening it in between: the site document, out already, still goes back last.
    expect((await c.repairDamaged(dir, one)).ok).toBe(false);
    expect(readFileSync(join(dir, home), 'utf8')).toBe(newerHome);
    // The folder's own site document is kept, in the first restore's folder.
    expect(repairs(dir).filter((n) => existsSync(join(dir, '.siteorigin/recovery', n, SITE)))).toHaveLength(1);
    const first = repairs(dir).find((n) => existsSync(join(dir, '.siteorigin/recovery', n, SITE)))!;
    expect(readFileSync(join(dir, '.siteorigin/recovery', first, SITE), 'utf8')).toBe(site);
    // Not opened as a mix: the site document is out of the folder until the rest is in place.
    env.failWrite = '';
    const again = await c.trustAndOpen(dir);
    expect(again.ok).toBe(false);
    expect(again.damaged?.reason).toBe('Could not read siteorigin/site.json: the file is missing.');
    expect(again.damaged?.versions.map((v) => v.id)).toEqual([one]);
    expect(await c.repairDamaged(dir, one)).toMatchObject({ ok: true, name: 'One' });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.state.pages[c.session.state.site.homePageId].title).not.toBe('Welcome');
    expect(c.session?.state.pages.pg_about).toBeUndefined();
    await c.close();
  });

  it('takes the site document out by the name the disk gave it, where the disk ignores case', async () => {
    const { dir, home } = await olderVersion();
    renameSync(join(dir, SITE), join(dir, 'siteorigin/SITE.json'));
    // A disk that minds case can't read the project this way at all: nothing to take out but by its own name.
    if (!existsSync(join(dir, SITE))) return;
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions).toHaveLength(1);
    const [one] = (await c.trustAndOpen(dir)).damaged!.versions;
    env.failWrite = join(dir, home);
    expect((await c.repairDamaged(dir, one.id)).ok).toBe(false);
    env.failWrite = '';
    expect((await c.trustAndOpen(dir)).damaged?.reason).toBe('Could not read siteorigin/site.json: the file is missing.');
    expect(await c.repairDamaged(dir, one.id)).toMatchObject({ ok: true, name: 'One' });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    await c.close();
  });

  it('changes nothing when the site document can’t be taken out', async () => {
    const { dir, home, newerHome, site, one } = await olderVersion();
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions.map((v) => v.id)).toEqual([one]);
    const refused = {
      ok: false,
      message:
        'The project’s files could not be set aside, so nothing was changed: siteorigin/site.json can’t be replaced (it is a link, is read-only or has another name)'
    };
    const unchanged = () => {
      expect(readFileSync(join(dir, home), 'utf8')).toBe(newerHome);
      expect(readFileSync(join(dir, SITE), 'utf8')).toBe(site);
    };
    chmodSync(join(dir, SITE), 0o444);
    expect(await c.repairDamaged(dir, one)).toEqual(refused);
    unchanged();
    chmodSync(join(dir, SITE), 0o644);
    if (process.platform === 'win32') return;
    renameSync(join(dir, SITE), join(dir, 'siteorigin/elsewhere.json'));
    symlinkSync('elsewhere.json', join(dir, SITE));
    expect(await c.repairDamaged(dir, one)).toEqual(refused);
    unchanged();
  });
});
