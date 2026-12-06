/**
 * A project that won't open is repaired from its own saved versions (#3837): the versions it holds that can be read are
 * offered, newest first; restoring one keeps every document the folder held, and the records an open would replay over
 * it, in a folder of their own under .siteorigin/recovery/, under the project's lock, which another app's is never taken from.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inProcessGit, useTestGit } from './fixtures/git-in-process';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, isPackaged: false, getAppPath: () => process.cwd(), getVersion: () => '0.0.0' },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: class {},
  shell: { showItemInFolder: vi.fn() }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { repairVersions, restoreForRepair } = await import('../../src/main/project/repair');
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
    const edit = async (description: string) => expect((await s.apply({ operations: [{ type: 'site.update', description }] }, { label: description })).ok).toBe(true);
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

const versionsFile = (dir: string) => JSON.parse(readFileSync(join(dir, '.siteorigin/versions/versions.json'), 'utf8')) as { versions: Array<{ id: string; time: string; docs: Record<string, string> }> };
/** Damage the stored copy of `path` in version `id`. */
function damageObject(dir: string, id: string, path: string) {
  const h = versionsFile(dir).versions.find((v) => v.id === id)!.docs[path];
  writeFileSync(join(dir, '.siteorigin/versions/objects', h), 'not it');
}
const lock = (dir: string, l: object) => writeFileSync(join(dir, '.siteorigin/lock.json'), JSON.stringify({ host: hostname(), started: new Date().toISOString(), token: 't', ...l }));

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
    damageObject(dir, two, SITE);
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
    writeFileSync(join(dir, '.siteorigin/journal.json'), 'an interrupted save');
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
    expect(readFileSync(join(archive, '.siteorigin/journal.json'), 'utf8')).toBe('an interrupted save');
    expect(readdirSync(join(archive, '.siteorigin/history'))).toEqual(before);
    expect(readFileSync(join(archive, 'static/assets/orphan-1a2b3c.png'), 'utf8')).toBe('png');
    // And out of the project, but the imported file it no longer names, which a sweep takes in its own time.
    for (const gone of ['siteorigin/pages/stray copy.json', '.siteorigin/journal.json', '.siteorigin/history']) expect(existsSync(join(dir, gone))).toBe(false);
    expect(existsSync(join(dir, 'static/assets/orphan-1a2b3c.png'))).toBe(true);
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);

    const s = await ProjectSession.open(dir, 'me');
    try {
      expect(s.state.site.description).toBe('First');
      expect(s.readOnly).toBeFalsy();
    } finally {
      await s.close();
    }
  });

  it('refuses a version that went bad since it was offered, and changes nothing', async () => {
    const { dir, two } = await project();
    damageObject(dir, two, SITE);
    const r = await ProjectSession.whileLocked(dir, 'me', () => restoreForRepair(dir, two));
    expect(r).toEqual({ done: { ok: false, message: 'Part of this saved version is missing or damaged, so it can’t be restored.' } });
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
    expect(readdirSync(join(dir, '.siteorigin')).concat(existsSync(join(dir, '.siteorigin/recovery')) ? readdirSync(join(dir, '.siteorigin/recovery')) : []).filter((n) => n.startsWith('repair-'))).toEqual([]);
    expect(existsSync(join(dir, '.siteorigin/history'))).toBe(true);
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
    expect(await c.repairDamaged(dir, one)).toEqual({ ok: false, message: 'This project can’t be restored from here. Open it again, then choose a version.' });
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.damaged?.versions.map((v) => v.id)).toEqual([two, one]);
    const restored = await c.repairDamaged(dir, one);
    expect(restored).toMatchObject({ ok: true, name: 'One' });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.session?.state.site.description).toBe('First');
    await c.close();
  });

  it('says so, changing nothing, while another app holds the project', async () => {
    const { dir, one } = await project();
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged?.versions.length).toBe(2);
    lock(dir, { pid: process.pid, instance: 'another-app' });
    const r = await c.repairDamaged(dir, one);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/already open in SiteOrigin Builder on this computer\. Close it there, then restore it\. Nothing was changed\.$/);
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(DAMAGED);
  });
});
