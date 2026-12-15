/**
 * What a ZIP restore leaves when the app is stopped part way (#6451): told from the record kept of it, wherever the stop
 * came, and cleared only while nothing but what was unpacked is there. A stop is an unpacking that never goes on, with
 * the next run reading the same records.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnpackRecords } from '../../src/main/unpack-records';
import { filesWritten, readProjectZip, unpackProject } from '../../src/main/unzip';
import { zipDirectory } from '../../src/main/zip';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-unpack-records-')));
  dirs.push(d);
  return d;
};
let userData: string;
let parent: string;
let zip: string;
/** The app's next run: the records as they are on the disk, and nothing under way. */
const nextRun = () => new UnpackRecords(() => join(userData, 'unpacking'));
const recordFiles = () => (existsSync(join(userData, 'unpacking')) ? readdirSync(join(userData, 'unpacking')) : []);
/** The Trash of these tests: somewhere else on the disk. */
let trashed: string[];
const trash = async (path: string) => {
  trashed.push(path);
  renameSync(path, join(userData, `trashed-${trashed.length}`));
};

const BRIEF = 'The owner’s private notes. '.repeat(400);
beforeEach(async () => {
  [userData, parent] = [temp(), temp()];
  trashed = [];
  const src = temp();
  for (const [path, text] of Object.entries({
    'siteorigin.project.json': '{"name":"Fynbos"}',
    'siteorigin/pages/home.json': '{"title":"Home"}',
    'siteorigin/posts/draft.json': '{"draft":true}',
    'zz-brief.md': BRIEF
  })) {
    mkdirSync(join(src, path, '..'), { recursive: true });
    writeFileSync(join(src, path), text);
  }
  zip = join(temp(), 'fynbos.zip');
  await zipDirectory(src, zip, 'fynbos-source');
});
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type Where = 'record' | 'files' | 'final' | 'claimed' | 'moved' | 'ended';
/**
 * Unpack the ZIP file and stop: as the hidden folder is about to be made (`record`), with every file written (`files`),
 * as the empty folder is about to be recorded as made (`final`) or once it is (`claimed`), or with the project in place
 * but nobody told (`moved`). `ended` never stops.
 */
async function unpack(where: Where, records = nextRun(), name = 'fynbos') {
  const project = await readProjectZip(zip);
  if (project.kind !== 'project') throw new Error('not a project');
  const log = records.start({ name: 'Fynbos', zip, parent, root: project.root, unpacked: filesWritten(project.entries, project.root) });
  let stopped = () => undefined as void;
  const stop = new Promise<void>((r) => (stopped = r));
  const hang = () => (stopped(), new Promise<never>(() => {}));
  const run = unpackProject(zip, project, parent, name, {
    handover: true,
    log: {
      making: async (kind, dir) => {
        await log.making(kind, dir);
        if (where === 'record' && kind === 'files') await hang();
        if (where === 'files' && kind === 'final') await hang();
      },
      made: async (kind, dir) => {
        if (where === 'final' && kind === 'final') await hang();
        await log.made(kind, dir);
      }
    },
    beforePublish: async () => (where === 'claimed' ? hang() : undefined)
  }).then(async (dir) => {
    if (where !== 'ended') return stopped();
    await log.end(dir);
    stopped();
  });
  await Promise.race([stop, run]);
}
const hidden = () => readdirSync(parent).find((n) => n.startsWith('.siteorigin-open-'));
const hiddenPath = () => join(parent, hidden()!);

describe('what a stopped unpacking left', () => {
  it('is told wherever the stop came, and nothing is when it ended', async () => {
    await unpack('record');
    expect(recordFiles()).toHaveLength(1);
    expect(await nextRun().list()).toEqual([]);
    // Nothing had been made yet, so its record goes too.
    expect(recordFiles()).toEqual([]);

    await unpack('files');
    expect(await nextRun().list()).toMatchObject([{ name: 'Fynbos', zip, files: hiddenPath() }]);
    expect((await nextRun().list())[0]).not.toHaveProperty('empty');
    expect(await nextRun().clear((await nextRun().list())[0].id, trash)).toEqual({ ok: true });

    await unpack('claimed');
    const [left] = await nextRun().list();
    expect(left).toMatchObject({ files: hiddenPath(), empty: join(parent, 'fynbos') });
    expect(left).not.toHaveProperty('finished');
    expect(await nextRun().clear(left.id, trash)).toEqual({ ok: true });
    expect(readdirSync(parent)).toEqual([]);

    // An empty folder it never recorded as made may be anyone's by now: not told of, and never removed.
    await unpack('final');
    const [unsure] = await nextRun().list();
    expect(unsure).toMatchObject({ files: hiddenPath() });
    expect(unsure).not.toHaveProperty('empty');
    await nextRun().freeName(parent, 'fynbos');
    expect(await nextRun().clear(unsure.id, trash)).toEqual({ ok: true });
    expect(readdirSync(parent)).toEqual(['fynbos']);
    rmdirSync(join(parent, 'fynbos'));

    await unpack('ended');
    expect(readdirSync(parent)).toEqual(['fynbos']);
    expect(recordFiles()).toEqual([]);
  });

  it('is never told of an unpacking still under way', async () => {
    const records = nextRun();
    await unpack('claimed', records);
    expect(await records.list()).toEqual([]);
    const id = recordFiles()[0].replace('.json', '');
    expect(await records.clear(id, trash)).toEqual({ ok: true });
    await records.dismiss(id);
    await records.freeName(parent, 'fynbos');
    expect(trashed).toEqual([]);
    expect(recordFiles()).toHaveLength(1);
    expect(readdirSync(parent)).toHaveLength(2);
  });

  it('is a finished copy when the project was in place before the stop, until it is first opened', async () => {
    await unpack('moved');
    const copy = join(parent, 'fynbos');
    const [left] = await nextRun().list();
    expect(left).toMatchObject({ finished: copy });
    expect(left).not.toHaveProperty('files');
    expect(left).not.toHaveProperty('empty');
    // Clearing never touches it.
    const before = readFileSync(join(copy, 'zz-brief.md'), 'utf8');
    expect(await nextRun().clear(left.id, trash)).toEqual({ ok: true });
    expect(readFileSync(join(copy, 'zz-brief.md'), 'utf8')).toBe(before);
    expect(trashed).toEqual([]);

    rmSync(copy, { recursive: true });
    await unpack('moved');
    rmSync(join(copy, '.siteorigin-handover'));
    expect(await nextRun().list()).toEqual([]);
    expect(recordFiles()).toEqual([]);
  });

  it('is kept for later while its disk is away, or another is where it was', async () => {
    await unpack('claimed');
    const away = `${parent}-away`;
    dirs.push(away);
    renameSync(parent, away);
    expect(await nextRun().list()).toEqual([]);
    mkdirSync(parent);
    expect(await nextRun().list()).toEqual([]);
    expect(recordFiles()).toHaveLength(1);
    rmdirSync(parent);
    renameSync(away, parent);
    expect(await nextRun().list()).toHaveLength(1);
  });

  it('says where the working copy unpacked since is', async () => {
    await unpack('claimed');
    const records = nextRun();
    await unpack('ended', records);
    expect(await records.list()).toMatchObject([{ empty: join(parent, 'fynbos'), copy: join(parent, 'fynbos-2') }]);
    // Another folder there since is not that copy.
    renameSync(join(parent, 'fynbos-2'), join(parent, 'moved'));
    mkdirSync(join(parent, 'fynbos-2'));
    expect((await nextRun().list())[0]).not.toHaveProperty('copy');
  });

  it('never names a copy of other files as the one to use, though the project has the same name', async () => {
    await unpack('claimed');
    const other = temp();
    writeFileSync(join(other, 'siteorigin.project.json'), '{"name":"Fynbos"}');
    zip = join(temp(), 'fynbos.zip');
    await zipDirectory(other, zip, 'fynbos-source');
    const records = nextRun();
    await unpack('ended', records);
    expect(readdirSync(parent)).toContain('fynbos-2');
    expect((await records.list())[0]).not.toHaveProperty('copy');
  });

  it('is not told of a record changed by hand to lead elsewhere', async () => {
    await unpack('claimed');
    const file = join(userData, 'unpacking', recordFiles()[0]);
    const r = JSON.parse(readFileSync(file, 'utf8'));
    for (const change of [{ files: { folder: '../elsewhere', id: null } }, { final: { folder: '..', id: null } }, { parent: 'relative' }]) {
      writeFileSync(file, JSON.stringify({ ...r, ...change }));
      expect(await nextRun().list()).toEqual([]);
    }
    expect(await nextRun().clear('../../settings', trash)).toEqual({ ok: true });
    expect(trashed).toEqual([]);
  });

  it('never stops an unpacking whose record can’t be written', async () => {
    writeFileSync(join(userData, 'unpacking'), 'a file where the records go');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await unpack('ended');
    expect(readdirSync(parent)).toEqual(['fynbos']);
  });
});

describe('clearing what a stopped unpacking left', () => {
  const left = async () => (await nextRun().list())[0];

  it('moves the hidden folder to the Trash and removes the empty one, and nothing else', async () => {
    mkdirSync(join(parent, 'unrelated'));
    await unpack('claimed');
    const files = hiddenPath();
    // What a system leaves in a folder that was looked at is nobody's work.
    writeFileSync(join(files, 'siteorigin', '.DS_Store'), 'x');
    writeFileSync(join(parent, 'fynbos', '.DS_Store'), 'x');
    expect(await nextRun().clear((await left()).id, trash)).toEqual({ ok: true });
    expect(trashed).toEqual([files]);
    expect(readdirSync(parent)).toEqual(['unrelated']);
    expect(recordFiles()).toEqual([]);
  });

  it('takes a file the stop cut short for what it is, and not one shortened since', async () => {
    await unpack('files');
    const { id } = await left();
    const last = join(hiddenPath(), 'zz-brief.md');
    rmSync(join(hiddenPath(), '.siteorigin-handover'));
    // Shortened to something the ZIP file doesn't start with: someone's work.
    writeFileSync(last, 'A note of my own.');
    expect(await nextRun().clear(id, trash)).toMatchObject({ ok: false, message: expect.stringContaining('added or changed') });
    // Without the ZIP file that can't be told, so it stays.
    writeFileSync(last, BRIEF);
    truncateSync(last, 100);
    renameSync(zip, `${zip}.moved`);
    expect(await nextRun().clear(id, trash)).toMatchObject({ ok: false, message: expect.stringContaining(zip) });
    renameSync(`${zip}.moved`, zip);
    expect(trashed).toEqual([]);
    expect(await nextRun().clear(id, trash)).toEqual({ ok: true });
    expect(trashed).toHaveLength(1);
  });

  it.each<[string, (files: string) => void]>([
    ['a file was added', (f) => writeFileSync(join(f, 'siteorigin', 'my-notes.txt'), 'mine')],
    ['a file was changed at the same length', (f) => writeFileSync(join(f, 'siteorigin', 'pages', 'home.json'), '{"title":"Mine"}')],
    ['a file before the last was cut short', (f) => truncateSync(join(f, 'siteorigin', 'pages', 'home.json'), 3)],
    ['a link was added', (f) => symlinkSync(parent, join(f, 'elsewhere'), 'junction')],
    ['the project was opened there', (f) => (mkdirSync(join(f, '.siteorigin')), writeFileSync(join(f, '.siteorigin', 'notes.json'), '{}'))]
  ])('touches nothing when %s', async (_what, change) => {
    await unpack('claimed');
    change(hiddenPath());
    const { id } = await left();
    // Told for what it is: a link is refused, never followed into what it leads to.
    expect(await nextRun().clear(id, trash)).toMatchObject({ ok: false, message: expect.stringContaining('added or changed') });
    expect(trashed).toEqual([]);
    expect(readdirSync(parent)).toHaveLength(2);
    expect(await nextRun().list()).toHaveLength(1);
    // Left as it is, it is listed no more and stays where it is.
    await nextRun().dismiss(id);
    expect(await nextRun().list()).toEqual([]);
    expect(readdirSync(parent)).toHaveLength(2);
  });

  it('does not read the files inside a linked folder while checking what was left', async () => {
    await unpack('claimed');
    const { id } = await left();
    const outside = temp();
    writeFileSync(join(outside, 'other.txt'), 'not in the project');
    const link = join(hiddenPath(), 'elsewhere');
    symlinkSync(outside, link, 'junction');
    const looked = vi.spyOn(fsp, 'lstat');
    expect(await nextRun().clear(id, trash)).toMatchObject({ ok: false, message: expect.stringContaining('added or changed') });
    expect(looked).not.toHaveBeenCalledWith(join(link, 'other.txt'));
    expect(trashed).toEqual([]);
  });

  it('keeps the folder of the project’s name once something is in it', async () => {
    await unpack('claimed');
    const { id } = await left();
    // Named as a system names its own, but someone's.
    writeFileSync(join(parent, 'fynbos', '._notes'), 'mine');
    expect(await left()).not.toHaveProperty('empty');
    await nextRun().freeName(parent, 'fynbos');
    expect(await nextRun().clear(id, trash)).toEqual({ ok: true });
    expect(readdirSync(parent)).toEqual(['fynbos']);
    expect(readdirSync(join(parent, 'fynbos'))).toEqual(['._notes']);
  });

  it.each([
    ['arrives', 'arrived.md'],
    ['is changed', 'pages/home.json']
  ])('touches nothing when a file %s while it checks', async (_what, name) => {
    await unpack('claimed');
    const { id } = await left();
    const files = hiddenPath();
    const lstat = fsp.lstat.bind(fsp);
    let last = 0;
    vi.spyOn(fsp, 'lstat').mockImplementation((async (p: string, o: never) => {
      // Looked at once as the check begins and again as it goes through: it has been passed by then.
      if (p === join(files, 'zz-brief.md') && ++last === 2) writeFileSync(join(files, 'siteorigin', name), 'mine');
      return lstat(p, o);
    }) as never);
    expect(await nextRun().clear(id, trash)).toMatchObject({ ok: false, message: expect.stringContaining('added or changed') });
    expect(last).toBeGreaterThanOrEqual(2);
    expect(trashed).toEqual([]);
  });

  it('says so when the Trash refuses it, and keeps it listed', async () => {
    await unpack('claimed');
    const { id } = await left();
    const refuse = async () => Promise.reject(new Error('Disk unavailable.'));
    const destination = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
    expect(await nextRun().clear(id, refuse)).toEqual({
      ok: false,
      message: `The unfinished files couldn’t be moved to the ${destination}: Disk unavailable.`
    });
    expect(await left()).toMatchObject({ files: hiddenPath(), empty: join(parent, 'fynbos') });
  });
});

describe('the name a stopped unpacking took', () => {
  it('is free again for the next copy, and what else was left is still listed', async () => {
    await unpack('claimed');
    await nextRun().freeName(parent, 'fynbos');
    expect(readdirSync(parent)).toEqual([hidden()]);
    const [left] = await nextRun().list();
    expect(left).toMatchObject({ files: hiddenPath() });
    expect(left).not.toHaveProperty('empty');
  });

  it('stays taken by another folder, one with something in it, or one of another name', async () => {
    const taken = join(parent, 'fynbos');
    await unpack('claimed');
    await nextRun().freeName(parent, 'fyn');
    await nextRun().freeName(temp(), 'fynbos');
    expect(existsSync(taken)).toBe(true);
    writeFileSync(join(taken, 'mine.txt'), 'mine');
    await nextRun().freeName(parent, 'fynbos');
    expect(readdirSync(taken)).toEqual(['mine.txt']);
    // An empty folder of that name, but not the one the unpacking made.
    renameSync(taken, join(parent, 'moved'));
    mkdirSync(taken);
    await nextRun().freeName(parent, 'fynbos');
    expect(existsSync(taken)).toBe(true);
  });
});

it('a folder that was there already is never recorded as one the unpacking made', async () => {
  mkdirSync(join(parent, 'fynbos'));
  await unpack('claimed');
  expect((await nextRun().list())[0]).toMatchObject({ empty: join(parent, 'fynbos-2') });
  await nextRun().clear((await nextRun().list())[0].id, trash);
  expect(readdirSync(parent)).toEqual(['fynbos']);
});

it('waits a moment at most for a disk that has stopped answering', async () => {
  await unpack('claimed');
  const [{ id }] = await nextRun().list();
  const lstat = fsp.lstat.bind(fsp);
  vi.spyOn(fsp, 'lstat').mockImplementation(((p: string, o: never) => (p === parent ? new Promise(() => {}) : lstat(p, o))) as never);
  expect(await nextRun().list()).toEqual([]);
  expect(await nextRun().clear(id, trash)).toMatchObject({ ok: false, message: expect.stringContaining('can’t be read now') });
  expect(trashed).toEqual([]);
  expect(recordFiles()).toHaveLength(1);
});
