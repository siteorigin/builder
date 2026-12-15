/**
 * A ZIP export the app ended during (#6373) leaves the archive it was about to rename into place: a readable copy of
 * the project as it was, drafts included. The app clears it once it runs again, or with the next export there, and
 * never touches a file it has no record of making, nor one an export is writing.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: { fork: () => undefined }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { readProjectZip } = await import('../../src/main/unzip');
const { zipDirectory } = await import('../../src/main/zip');
const { ZipLeftovers, ZipNotRecorded } = await import('../../src/main/zip-leftovers');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-zip-leftovers-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const record = () => JSON.parse(readFileSync(join(env.userData, 'zip-exports.json'), 'utf8')) as string[];
const temporary = (dir: string) => readdirSync(dir).filter((n) => n.endsWith('.tmp'));
/** An export's leftovers as the next run of the app sees them. */
const nextRun = () => new ZipLeftovers(() => env.userData);

/**
 * Run `work`, putting the folders in `kept` back as they were when its archive was about to be renamed onto `zip`:
 * what is on disk when the app is killed there.
 */
async function killedBeforeRename(zip: string, kept: string[], work: () => Promise<unknown>): Promise<void> {
  const copies = kept.map((dir) => ({ dir, copy: join(temp('killed'), 'copy') }));
  const rename = fsp.rename.bind(fsp);
  let killed = false;
  const spy = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    if (to === zip && !killed) {
      killed = true;
      for (const { dir, copy } of copies) cpSync(dir, copy, { recursive: true });
    }
    return rename(from, to);
  });
  try {
    await work();
  } finally {
    spy.mockRestore();
  }
  expect(killed).toBe(true);
  for (const { dir, copy } of copies) {
    rmSync(dir, { recursive: true, force: true });
    cpSync(copy, dir, { recursive: true });
  }
}

/** An export of `text` into `zip`, killed before its rename. */
async function killedExport(zip: string, text = 'earlier draft') {
  const src = temp('src');
  writeFileSync(join(src, 'draft.txt'), text);
  await killedBeforeRename(zip, [env.userData, join(zip, '..')], () =>
    nextRun().during(zip, (tmp) => zipDirectory(src, zip, '', undefined, undefined, tmp))
  );
}

describe('an editable project ZIP export the app was killed during', () => {
  async function openProject(dir: string) {
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    return c;
  }

  it('leaves no earlier copy beside the ZIP file once the project is exported there again', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, createStarterState('business', 'Handoff', false))).close();
    const out = temp('out');
    const zip = join(out, 'editable.zip');
    const first = await openProject(dir);
    expect(await first.exportSourceTo(zip, 'zip')).toMatchObject({ ok: true });
    const delivered = readFileSync(zip);
    await killedBeforeRename(zip, [env.userData, out], () => first.exportSourceTo(zip, 'zip'));
    await first.close();
    // The interrupted export left a whole archive, and the ZIP file delivered before as it was.
    const [left] = temporary(out);
    expect((await readProjectZip(join(out, left))).kind).toBe('project');
    expect(readFileSync(zip).equals(delivered)).toBe(true);
    // A file named like one, which this app has no record of making.
    const other = 'editable.zip.0d2f6f0e-3b1c-4c55-9a3e-2f6b8f0f4a11.tmp';
    writeFileSync(join(out, other), 'someone else’s');

    const next = await openProject(dir);
    const r = await next.exportSourceTo(zip, 'zip');
    expect(r, r.message).toMatchObject({ ok: true });
    expect(readdirSync(out).sort()).toEqual(['editable.zip', other]);
    expect((await readProjectZip(zip)).kind).toBe('project');
    expect(r.warnings.join('\n')).not.toContain('temporary cop');
    expect(record()).toEqual([]);
  });

  it('names the copy it couldn’t remove, and tries again with the next export', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, createStarterState('business', 'Handoff', false))).close();
    const out = temp('out');
    const zip = join(out, 'editable.zip');
    await killedExport(zip);
    const [left] = temporary(out);
    const c = await openProject(dir);
    const rm = fsp.rm.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'rm')
      .mockImplementation(async (path, o) =>
        path === join(out, left) ? Promise.reject(Object.assign(new Error('in use'), { code: 'EPERM' })) : rm(path, o)
      );
    const r = await c.exportSourceTo(zip, 'zip');
    expect(r, r.message).toMatchObject({ ok: true });
    expect(r.warnings.filter((w) => w.includes(left))).toEqual([
      `An earlier ZIP export stopped part way and left a temporary copy beside the ZIP file that SiteOrigin Studio couldn’t remove, which may hold earlier drafts: ${left}. Delete it before handing over or syncing the folder.`
    ]);
    expect(record()).toEqual([join(out, left)]);
    // One that fails says so too.
    const rename = fsp.rename.bind(fsp);
    const refused = vi
      .spyOn(fsp, 'rename')
      .mockImplementation(async (from, to) =>
        to === zip ? Promise.reject(Object.assign(new Error('refused'), { code: 'EACCES' })) : rename(from, to)
      );
    const failed = await c.exportSourceTo(zip, 'zip');
    spy.mockRestore();
    refused.mockRestore();
    expect(failed.ok).toBe(false);
    expect(failed.warnings).toHaveLength(1);
    expect(failed.warnings[0]).toContain(left);
    expect((await c.exportSourceTo(zip, 'zip')).warnings.join('\n')).not.toContain(left);
    expect(readdirSync(out)).toEqual(['editable.zip']);
  });

  it('is cleared when the app starts, with no export made', async () => {
    const out = temp('out');
    const zip = join(out, 'editable.zip');
    writeFileSync(zip, 'the previous export');
    await killedExport(zip);
    expect(temporary(out)).toHaveLength(1);
    const c = new Controller(() => null);
    controllers.push(c);
    await c.clearZipLeftovers();
    expect(readdirSync(out)).toEqual(['editable.zip']);
    expect(readFileSync(zip, 'utf8')).toBe('the previous export');
    expect(record()).toEqual([]);
  });

  it('exports nothing when the copy can’t be recorded first', async () => {
    const dir = temp('project');
    await (await ProjectSession.create(dir, createStarterState('business', 'Handoff', false))).close();
    const c = await openProject(dir);
    const out = temp('out');
    // The record reads, and can't be saved.
    const rename = fsp.rename.bind(fsp);
    const spy = vi
      .spyOn(fsp, 'rename')
      .mockImplementation(async (from, to) =>
        to === join(env.userData, 'zip-exports.json')
          ? Promise.reject(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
          : rename(from, to)
      );
    const r = await c.exportSourceTo(join(out, 'editable.zip'), 'zip');
    spy.mockRestore();
    expect(r).toMatchObject({ ok: false, message: new ZipNotRecorded().message });
    expect(readdirSync(out)).toEqual([]);
  });
});

describe('the record of temporary archives', () => {
  it('leaves the archive another export is writing', async () => {
    const out = temp('out');
    const run = nextRun();
    await run.during(join(out, 'a.zip'), async (tmp) => {
      writeFileSync(tmp, 'being written');
      expect(await run.clear()).toEqual([]);
      expect(await run.clear(out)).toEqual([]);
      expect(readFileSync(tmp, 'utf8')).toBe('being written');
      expect(record()).toEqual([tmp]);
      // The export stops without removing it, as when its own removal is refused.
    });
    expect(temporary(out)).toHaveLength(1);
    expect(await run.clear(out)).toEqual([]);
    expect(readdirSync(out)).toEqual([]);
    expect(record()).toEqual([]);
  });

  it('finds one in a folder moved since, and waits for a folder that is away', async () => {
    const parent = temp('drive');
    const out = join(parent, 'exports');
    mkdirSync(out);
    await killedExport(join(out, 'editable.zip'));
    const moved = join(parent, 'moved');
    renameSync(out, moved);
    const run = nextRun();
    expect(await run.clear()).toEqual([]);
    expect(await run.clear(temp('elsewhere'))).toEqual([]);
    expect(record()).toHaveLength(1);
    // An empty folder where a drive was mounted says nothing of what the drive holds.
    mkdirSync(out);
    expect(await run.clear()).toEqual([]);
    expect(record()).toHaveLength(1);
    expect(temporary(moved)).toHaveLength(1);
    expect(await run.clear(moved)).toEqual([]);
    expect(readdirSync(moved)).toEqual([]);
    expect(record()).toEqual([]);
  });

  it('never removes a folder under the name, nor a path the app would not have recorded', async () => {
    const out = temp('out');
    const folder = join(out, 'a.zip.0d2f6f0e-3b1c-4c55-9a3e-2f6b8f0f4a11.tmp');
    mkdirSync(folder);
    const own = join(out, 'notes.txt');
    writeFileSync(own, 'mine');
    writeFileSync(join(env.userData, 'zip-exports.json'), JSON.stringify([folder, own, 'a.zip', 7]));
    expect(await nextRun().clear()).toEqual([]);
    expect(existsSync(folder)).toBe(true);
    expect(readFileSync(own, 'utf8')).toBe('mine');
  });

  it('holds up no export while a drive that doesn’t answer is looked at', async () => {
    const out = temp('out');
    await killedExport(join(out, 'a.zip'));
    const [left] = record();
    const lstat = fsp.lstat.bind(fsp);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const asked = new Promise<void>((looking) => {
      vi.spyOn(fsp, 'lstat').mockImplementation((async (path: string, o?: object) => {
        if (path === left) {
          looking();
          await answered;
        }
        return lstat(path, o);
      }) as typeof fsp.lstat);
    });
    const run = nextRun();
    const starting = run.clear();
    await asked;
    const other = join(temp('other'), 'b.zip');
    let second = '';
    expect(await run.during(other, async (tmp) => ((second = tmp), 'exported'))).toBe('exported');
    answer();
    expect(await starting).toEqual([]);
    expect(existsSync(left)).toBe(false);
    // What was recorded while the drive was waited for stays.
    expect(record()).toEqual([second]);
    expect(await run.clear(join(other, '..'))).toEqual([]);
    expect(record()).toEqual([]);
  });
});
