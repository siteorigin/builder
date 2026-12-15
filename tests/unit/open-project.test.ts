/**
 * Opening a received project must always come back as a structured result: a truncated manifest names the file
 * and folder, leaves the folder untouched, and never rejects the call (which left the Open button disabled).
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  statSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => state.userData, isPackaged: false, getAppPath: () => process.cwd() },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: class {},
  shell: {}
}));

import { dialog, shell } from 'electron';
import { BAD_SOURCE_EXPORT_OPTIONS, Controller, readManifestSummary } from '../../src/main/controller';
import { NOT_A_PROJECT, WEBSITE_FOLDER } from '../../src/main/near-project';
import { isTrusted, loadSettings, trust, untrust, untrustWithin } from '../../src/main/settings';
import { NOT_A_PROJECT_ZIP, WEBSITE_ZIP } from '../../src/main/unzip';
import { zipDirectory } from '../../src/main/zip';
import { NEITHER_ZIP } from '../../src/main/wordpress-start';
import { siteFiles, wpress } from './fixtures/wpress';
import { linkedPage, NOTHING_FOUND_PARTIAL } from '../../src/main/controller/lifecycle';
import type { ProjectState } from '../../src/shared/types';

/** A character the preview refuses in a folder's path that this system lets a folder's name have: Windows allows no “?”. */
const ODD = process.platform === 'win32' ? '#' : '?';

/** A path inside the private folder a project is unpacked to: its files are being written. */
const INSIDE_PRIVATE = /\.siteorigin-open-[^/\\]+[/\\]/;

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
const fingerprint = (d: string) =>
  readdirSync(d)
    .filter((f) => statSync(join(d, f)).isFile())
    .sort()
    .map(
      (f) =>
        `${f}:${createHash('sha256')
          .update(readFileSync(join(d, f)))
          .digest('hex')}`
    )
    .join('|');

beforeEach(() => {
  state.userData = tmp('so-userdata-');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const truncated = '{"schemaVersion": 1, "projectId": "abc", "name": "Half a sit';

describe('opening a received project', () => {
  it('reports a truncated manifest by file and folder, for the chooser path and the recent path alike', async () => {
    const dir = tmp('so-truncated-');
    writeFileSync(join(dir, 'siteorigin.project.json'), truncated);
    const before = fingerprint(dir);
    const c = new Controller(() => null);
    const r = await c.open(dir);
    expect(r.ok).toBe(false);
    expect(r.needsTrust).toBeUndefined();
    expect(r.message).toContain('siteorigin.project.json');
    expect(r.message).toContain(dir);
    expect(fingerprint(dir)).toBe(before);
    // The same project reached again (the recent-project entry) behaves the same way, and a trust attempt is refused too.
    expect((await c.open(dir)).message).toBe(r.message);
    const t = await c.trustAndOpen(dir);
    expect(t.ok).toBe(false);
    expect(t.message).toContain(dir);
    expect(fingerprint(dir)).toBe(before);
  });

  it('answers a missing project folder with a normal message, not a rejection', async () => {
    const dir = tmp('so-empty-');
    const r = await new Controller(() => null).open(dir);
    expect(r).toEqual({ ok: false, message: expect.stringContaining(`The project in ${dir} was not found`) });
    const gone = join(dir, 'deleted');
    expect(await new Controller(() => null).open(gone)).toEqual({
      ok: false,
      message: expect.stringContaining(`The project folder ${gone} was not found`)
    });
  });

  // #809: a Recent projects card whose folder was moved. The author chose no folder, so nothing may say they chose wrong.
  it('says a project asked for by its folder was not found, never that a chosen folder is the wrong kind', async () => {
    const gone = join(tmp('so-moved-'), 'mill-road');
    const r = await new Controller(() => null).open(gone);
    expect(r).toEqual({ ok: false, message: `The project folder ${gone} was not found. It may have been moved, renamed or deleted.` });
    // The folder is still there, but the project has gone from it.
    const emptied = tmp('so-emptied-');
    const e = await new Controller(() => null).open(emptied);
    expect(e).toEqual({
      ok: false,
      message: `The project in ${emptied} was not found: its siteorigin.project.json is no longer there. It may have been moved, renamed or deleted.`
    });
    // A file now where the folder was: the folder was not found.
    const file = join(emptied, 'mill-road');
    writeFileSync(file, '');
    expect((await new Controller(() => null).open(file)).message).toBe(
      `The project folder ${file} was not found. It may have been moved, renamed or deleted.`
    );
    for (const m of [r.message, e.message]) expect(m).not.toMatch(/not a SiteOrigin Studio project|Choose a folder/);
  });

  // #4146: chosen from Open Recent, a listed folder that has gone is found with Find folder…, never said to be gone or
  // read as a ZIP file that now sits where it was.
  it('answers Open Recent’s folder that holds no project any more as missing, before anything is read or asked', async () => {
    const gone = join(tmp('so-recent-gone-'), 'mill-road');
    expect(await new Controller(() => null).open(gone, { recent: true })).toEqual({ ok: false, missing: true });
    const emptied = tmp('so-recent-emptied-');
    expect(await new Controller(() => null).open(emptied, { recent: true })).toEqual({ ok: false, missing: true });
    const zip = join(emptied, 'Studio.zip');
    // A ZIP file's signature, where the folder was: never unpacked for the entry.
    writeFileSync(zip, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0]));
    expect(await new Controller(() => null).open(zip, { recent: true })).toEqual({ ok: false, missing: true });
  });

  it('still says a folder the author chose is not a project', async () => {
    const dir = tmp('so-chosen-');
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [dir] });
    const r = await new Controller(() => ({}) as never).open(undefined, { folder: true });
    expect(r).toEqual({ ok: false, message: NOT_A_PROJECT });
  });

  // #1433: a folder inside a project names that project and offers it; the folder projects are kept in offers the
  // projects in it to choose from (#4563).
  it('offers the project beside a chosen folder that is not one', async () => {
    const holder = tmp('so-websites-');
    const dir = join(holder, 'fynbos-and-fern');
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Fynbos and Fern' }));
    const c = new Controller(() => ({}) as never);
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [join(dir, 'siteorigin')] });
    expect(await c.open(undefined, { folder: true })).toEqual({
      ok: false,
      message: expect.stringContaining('“Fynbos and Fern”'),
      nearby: { dir, name: 'Fynbos and Fern' }
    });
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [holder] });
    expect(await c.open(undefined, { folder: true })).toEqual({
      ok: false,
      sites: { folder: holder, found: [{ kind: 'project', dir, name: 'Fynbos and Fern' }], partial: false }
    });
    // Find folder… for a missing recent project is answered the same way.
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [holder] });
    expect((await c.open(undefined, { replaces: join(holder, 'gone') })).nearby).toEqual({ dir, name: 'Fynbos and Fern' });
    // Asked for by its folder (a Recent projects card), the folder above is still just not found.
    expect((await c.open(holder)).nearby).toBeUndefined();
    // The offer opens the project like any other: it asks for trust.
    expect((await c.open(dir)).needsTrust).toEqual({ dir, name: 'Fynbos and Fern', reason: 'new', summary: expect.any(Object) });
  });

  it('answers a folder or file dropped on Welcome as one chosen in the picker, offering the project it is in (#2406)', async () => {
    const holder = tmp('so-dropped-');
    const dir = join(holder, 'fynbos-and-fern');
    mkdirSync(join(dir, 'siteorigin'), { recursive: true });
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Fynbos and Fern' }));
    writeFileSync(join(dir, 'siteorigin', 'notes.txt'), 'x');
    const c = new Controller(() => null);
    const pickers = vi.mocked(dialog.showOpenDialog).mock.calls.length;
    // The folder it is kept in offers it to choose (#4563), however few it holds.
    expect(await c.open(holder, { dropped: true })).toEqual({
      ok: false,
      sites: { folder: holder, found: [{ kind: 'project', dir, name: 'Fynbos and Fern' }], partial: false }
    });
    for (const dropped of [join(dir, 'siteorigin'), join(dir, 'siteorigin', 'notes.txt')]) {
      expect(await c.open(dropped, { dropped: true }), dropped).toEqual({
        ok: false,
        message: expect.stringContaining('“Fynbos and Fern”'),
        nearby: { dir, name: 'Fynbos and Fern' }
      });
    }
    // Not dropped, the same path is a listed project's folder that has gone: nothing is offered.
    expect((await c.open(holder)).nearby).toBeUndefined();
    // The project's own folder, dropped, asks for trust as Open project… does.
    expect((await c.open(dir, { dropped: true })).needsTrust).toEqual({
      dir,
      name: 'Fynbos and Fern',
      reason: 'new',
      summary: { pages: 0, codeComponents: 0, endpoints: 0, converters: 0, headCode: 'none', packages: 0 }
    });
    // A drop names its path: no picker is shown for it.
    expect(vi.mocked(dialog.showOpenDialog).mock.calls.length).toBe(pickers);
  });

  it('still asks for trust on a healthy manifest, naming the project', async () => {
    const dir = tmp('so-healthy-');
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Cafe' }));
    const r = await new Controller(() => null).open(dir);
    expect(r.needsTrust).toEqual({ dir, name: 'Cafe', reason: 'new', summary: expect.any(Object) });
  });

  it('carries a siteorigin:// link’s page through the trust prompt, for Trust and open to show (#4578)', async () => {
    const dir = tmp('so-linked-');
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Cafe' }));
    const r = await new Controller(() => null).open(dir, { page: '/about/' });
    expect(r.needsTrust).toEqual({ dir, name: 'Cafe', reason: 'new', summary: expect.any(Object), page: '/about/' });
  });
});

describe('the page a siteorigin:// link asks for (#4578)', () => {
  const session = () => ({
    state: { pages: { home: { route: '/' }, about: { route: '/about/' } } } as unknown as ProjectState,
    openNotes: [] as string[]
  });

  it('is the page shown once the project opens, when the project has a page at that address', () => {
    const s = session();
    expect(linkedPage(s, { pageId: 'home', rightTab: 'inspect' }, '/about/')).toEqual({ pageId: 'about', rightTab: 'inspect' });
    expect(s.openNotes).toEqual([]);
  });

  it('leaves the saved page, and says why, when the project has none at that address', () => {
    const s = session();
    const saved = { pageId: 'home' };
    expect(linkedPage(s, saved, '/missing/')).toBe(saved);
    expect(s.openNotes).toEqual([expect.stringContaining('/missing/')]);
  });
});

describe('a trusted project with a truncated manifest', () => {
  it('names the file and folder and leaves the manifest as received, so another project can be opened', async () => {
    const dir = tmp('so-trusted-');
    const file = join(dir, 'siteorigin.project.json');
    writeFileSync(file, truncated);
    const c = new Controller(() => null);
    const t = await c.trustAndOpen(dir);
    expect(t.ok).toBe(false);
    expect(t.message).toContain('siteorigin.project.json');
    expect(t.message).toContain(dir);
    // Now trusted, the recent-project entry takes the trusted path and gets the same structured answer.
    const r = await c.open(dir);
    expect(r.ok).toBe(false);
    expect(r.message).toBe(t.message);
    expect(readFileSync(file, 'utf8')).toBe(truncated);
    expect(c.session).toBeNull();
  });
});

describe('readManifestSummary', () => {
  it.each([
    ['empty', ''],
    ['truncated', truncated],
    ['a JSON null', 'null'],
    ['an array', '[]']
  ])('rejects %s', async (_n, text) => {
    const dir = tmp('so-manifest-');
    writeFileSync(join(dir, 'siteorigin.project.json'), text);
    const r = await readManifestSummary(dir);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain(dir);
  });

  it('falls back to the folder name when the manifest has none', async () => {
    const dir = tmp('so-noname-');
    mkdirSync(join(dir, 'x'));
    writeFileSync(join(dir, 'siteorigin.project.json'), '{}');
    const r = await readManifestSummary(dir);
    expect(r.ok && r.name).toBe(basename(dir));
  });
});

describe('opening a project ZIP file (#263)', () => {
  /** An editable project exported as a ZIP file the way SiteOrigin Studio exports one: under one `cafe-source/` folder. */
  async function editableZip(name = 'Cafe') {
    const src = tmp('so-zip-src-');
    writeFileSync(join(src, 'siteorigin.project.json'), JSON.stringify({ schemaVersion: 1, projectId: 'p_abc', name }));
    mkdirSync(join(src, 'siteorigin', 'pages'), { recursive: true });
    writeFileSync(join(src, 'siteorigin', 'pages', 'home.json'), '{"title":"Home"}');
    mkdirSync(join(src, 'static', 'assets'), { recursive: true });
    writeFileSync(join(src, 'static', 'assets', 'photo-1234abcd.jpg'), Buffer.alloc(64 * 1024, 9));
    const zip = join(tmp('so-zip-'), 'cafe-source.zip');
    await zipDirectory(src, zip, 'cafe-source');
    return zip;
  }
  /** Every file under `dir` with its contents, to tell whether a copy was touched. */
  const tree = (dir: string, base = ''): string[] =>
    readdirSync(join(dir, base)).flatMap((n) =>
      statSync(join(dir, base, n)).isDirectory() ? tree(dir, join(base, n)) : [`${join(base, n)}:${hash(join(dir, base, n))}`]
    );
  const eventuallyTrue = async (check: () => boolean) => {
    for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
    expect(check()).toBe(true);
  };
  const chooseFolder = (dir: string) => vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: false, filePaths: [dir] });
  const hash = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

  beforeEach(() => vi.mocked(dialog.showOpenDialog).mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('unpacks an editable project ZIP into a new folder where the recipient chooses, then asks for trust', async () => {
    const zip = await editableZip();
    const before = hash(zip);
    const parent = tmp('so-recipient-');
    chooseFolder(parent);
    const c = new Controller(() => null);
    const r = await c.open(zip);
    // What it holds is said beside the trust prompt's warning (#2406), read from the unpacked copy before it is trusted.
    expect(r).toEqual({
      ok: false,
      needsTrust: {
        dir: join(parent, 'cafe'),
        name: 'Cafe',
        reason: 'unpacked',
        summary: { pages: 1, codeComponents: 0, endpoints: 0, converters: 0, headCode: 'none', packages: 0 }
      }
    });
    // The project is at the top of its folder, with its pages and media as exported, and nothing else is left beside it.
    expect(readdirSync(parent)).toEqual(['cafe']);
    expect(JSON.parse(readFileSync(join(parent, 'cafe', 'siteorigin.project.json'), 'utf8')).name).toBe('Cafe');
    expect(readFileSync(join(parent, 'cafe', 'siteorigin', 'pages', 'home.json'), 'utf8')).toBe('{"title":"Home"}');
    expect(readFileSync(join(parent, 'cafe', 'static', 'assets', 'photo-1234abcd.jpg'))).toEqual(Buffer.alloc(64 * 1024, 9));
    // Marked as handed over, so its first writable opening keeps it as it arrived (#2405).
    expect(existsSync(join(parent, 'cafe', '.siteorigin-handover'))).toBe(true);
    // Nothing opened or remembered before the recipient trusts it, and the ZIP file is as it was.
    expect(c.session).toBeNull();
    expect((await loadSettings()).recents.some((x) => x.dir.startsWith(parent))).toBe(false);
    expect(hash(zip)).toBe(before);
    // A setup file changed while the prompt is up is not trusted with the rest (#6371).
    writeFileSync(join(parent, 'cafe', 'vite.config.js'), 'export default {};');
    expect(await c.trustAndOpen(join(parent, 'cafe'))).toEqual({ ok: false, message: expect.stringContaining('setup files') });
    // Cancelling the trust prompt keeps the working copy; opening it later asks again.
    expect((await c.open(join(parent, 'cafe'))).needsTrust).toEqual({
      dir: join(parent, 'cafe'),
      name: 'Cafe',
      reason: 'new',
      summary: expect.any(Object)
    });
  });

  it('unpacks nothing into a folder whose path the preview cannot run under, saying which, and does into one it can (#1366)', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    const hashed = join(parent, 'Client #47');
    mkdirSync(hashed);
    const events: unknown[] = [];
    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => channel === 'projects:unpacking' && events.push(payload) }
    };
    const c = new Controller(() => win as never);
    chooseFolder(hashed);
    expect(await c.open(zip)).toEqual({
      ok: false,
      message:
        'The preview can’t run from a folder whose path contains “#”, and “Client #47” does. Choose a folder with no “#” or “?” anywhere in its path, or rename that folder.'
    });
    // One inside a folder with a “?”, and a link with a plain name that leads into the first.
    const asked = join(parent, `Client ${ODD}48`, 'zips');
    mkdirSync(asked, { recursive: true });
    symlinkSync(hashed, join(parent, 'linked'));
    for (const [where, folder, char] of [
      [asked, `Client ${ODD}48`, ODD],
      [join(parent, 'linked'), 'Client #47', '#']
    ] as const) {
      chooseFolder(where);
      expect((await c.open(zip)).message).toBe(
        `The preview can’t run from a folder whose path contains “${char}”, and “${folder}” does. Choose a folder with no “#” or “?” anywhere in its path, or rename that folder.`
      );
    }
    expect(readdirSync(hashed)).toEqual([]);
    expect(readdirSync(asked)).toEqual([]);
    expect(events).toEqual([]);
    // The same ZIP file into a folder with a “%” and spaces is unpacked and asks for trust.
    const percent = join(parent, 'Client 47% & %20');
    mkdirSync(percent);
    chooseFolder(percent);
    expect((await c.open(zip)).needsTrust?.dir).toBe(join(percent, 'cafe'));
    expect(JSON.parse(readFileSync(join(percent, 'cafe', 'siteorigin.project.json'), 'utf8')).name).toBe('Cafe');
  });

  it('opens the same ZIP file twice into two working copies, never overwriting the first', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    const c = new Controller(() => null);
    chooseFolder(parent);
    expect((await c.open(zip)).needsTrust?.dir).toBe(join(parent, 'cafe'));
    // The first copy is edited meanwhile.
    writeFileSync(join(parent, 'cafe', 'siteorigin', 'pages', 'home.json'), '{"title":"Edited"}');
    const first = tree(join(parent, 'cafe'));
    chooseFolder(parent);
    expect((await c.open(zip)).needsTrust?.dir).toBe(join(parent, 'cafe-2'));
    expect(tree(join(parent, 'cafe'))).toEqual(first);
    expect(readFileSync(join(parent, 'cafe-2', 'siteorigin', 'pages', 'home.json'), 'utf8')).toBe('{"title":"Home"}');
    expect(readdirSync(parent).sort()).toEqual(['cafe', 'cafe-2']);
  });

  it('opens two ZIP files asked for at once one after the other, the unpacking dialog describing one at a time', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    const events: unknown[] = [];
    const win = {
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => channel === 'projects:unpacking' && events.push(payload) }
    };
    const c = new Controller(() => win as never);
    chooseFolder(parent);
    chooseFolder(parent);
    const [a, b] = await Promise.all([c.open(zip), c.open(zip)]);
    expect([a.needsTrust?.dir, b.needsTrust?.dir].sort()).toEqual([join(parent, 'cafe'), join(parent, 'cafe-2')]);
    // Each one starts at none of its files written, and may count them as it goes, before it ends.
    const starts = events.filter((e) => e === null || (e as { done: number }).done === 0);
    // The second is told the folder it will get, the first's name being taken by then.
    const start = (folder: string) => ({ name: 'Cafe', dir: parent, folder, done: 0, total: expect.any(Number) });
    expect(starts).toEqual([start('cafe'), null, start('cafe-2'), null]);
  });

  it('takes a ZIP file chosen in the Open project picker, and the picker now offers ZIP files', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    chooseFolder(zip);
    chooseFolder(parent);
    const r = await new Controller(() => null).open();
    expect(r.needsTrust?.dir).toBe(join(parent, 'cafe'));
    const picker = (vi.mocked(dialog.showOpenDialog).mock.calls[0] as unknown[])[1] as {
      filters: Array<{ extensions: string[] }>;
      properties: string[];
    };
    expect(picker.filters[0].extensions).toEqual(['json', 'zip']);
    // macOS takes a folder or a file in one picker; Windows and Linux pickers take one or the other.
    expect(picker.properties).toEqual(process.platform === 'darwin' ? ['openDirectory', 'openFile'] : ['openFile']);
  });

  it('chooses a folder when asked to, on Windows and Linux too', async () => {
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await new Controller(() => null).open(undefined, { folder: true })).toEqual({ ok: false });
    const picker = (vi.mocked(dialog.showOpenDialog).mock.calls[0] as unknown[])[1] as { properties: string[] };
    expect(picker.properties).toContain('openDirectory');
    if (process.platform !== 'darwin') expect(picker.properties).not.toContain('openFile');
  });

  it('explains a website ZIP and any other ZIP file without asking where to save anything', async () => {
    const site = tmp('so-site-');
    writeFileSync(join(site, 'index.html'), '<h1>Cafe</h1>');
    mkdirSync(join(site, '_app'));
    writeFileSync(join(site, '_app', 'start.js'), '');
    const websiteZip = join(tmp('so-zip-'), 'cafe-site.zip');
    await zipDirectory(site, websiteZip);
    const c = new Controller(() => null);
    expect(await c.open(websiteZip)).toEqual({ ok: false, message: WEBSITE_ZIP });
    // It says what to ask for, in the words of the sender's Publish dialog: the toolbar has no Export button (#2754).
    expect(WEBSITE_ZIP).toMatch(/editable version/);
    expect(WEBSITE_ZIP).toMatch(/open the Publish dialog, choose Export files, set Save as to ZIP file and choose Editable project/);
    expect(WEBSITE_ZIP).not.toMatch(/choose Export(?! files)/);
    expect(BAD_SOURCE_EXPORT_OPTIONS).toMatch(/Close the Publish dialog and try again\.$/);
    const other = tmp('so-other-');
    writeFileSync(join(other, 'notes.txt'), 'hello');
    const otherZip = join(tmp('so-zip-'), 'notes.zip');
    await zipDirectory(other, otherZip);
    expect(await c.open(otherZip)).toEqual({ ok: false, message: NOT_A_PROJECT_ZIP });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it.each([
    ['truncated', truncated],
    ['null', 'null'],
    ['an array', '[]'],
    ['a number', '42']
  ])('refuses a project ZIP whose manifest is %s, before asking where to save it', async (_n, text) => {
    const src = tmp('so-zip-src-');
    writeFileSync(join(src, 'siteorigin.project.json'), text);
    const zip = join(tmp('so-zip-'), 'half.zip');
    await zipDirectory(src, zip, 'half-source');
    const r = await new Controller(() => null).open(zip);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/siteorigin\.project\.json in that ZIP file is incomplete or damaged/);
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('still opens a project folder whose name ends in .zip as a folder', async () => {
    const dir = join(tmp('so-parent-'), 'studio.zip');
    mkdirSync(dir);
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Studio' }));
    expect((await new Controller(() => null).open(dir)).needsTrust).toEqual({
      dir,
      name: 'Studio',
      reason: 'new',
      summary: expect.any(Object)
    });
  });

  it('leaves nothing behind when the recipient cancels choosing a folder', async () => {
    const zip = await editableZip();
    const mkdir = vi.spyOn(fsp, 'mkdir');
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await new Controller(() => null).open(zip)).toEqual({ ok: false });
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(1);
    expect(mkdir.mock.calls.filter(([p]) => String(p).includes('.siteorigin-open-'))).toEqual([]);
    expect(existsSync(join(state.userData, 'unpacking'))).toBe(false);
  });

  it('cancels only the ZIP file being unpacked, not one waiting its turn', async () => {
    // Two projects, so each result can be told apart. Which one takes its turn first is not the order they were asked
    // for: each waits on its own check that the file is there, and either check can finish first.
    const zips = { Cafe: await editableZip('Cafe'), Bistro: await editableZip('Bistro') };
    const parent = tmp('so-recipient-');
    let unpacking: string | undefined;
    const win = {
      isDestroyed: () => false,
      webContents: {
        send: (channel: string, payload: { name: string } | null) =>
          channel === 'projects:unpacking' && payload && (unpacking = payload.name)
      }
    };
    const c = new Controller(() => win as never);
    const mkdir = fsp.mkdir.bind(fsp);
    let cancelled: string | undefined;
    vi.spyOn(fsp, 'mkdir').mockImplementation(async (p, o) => {
      if (!cancelled && INSIDE_PRIVATE.test(String(p))) {
        cancelled = unpacking;
        c.cancelUnpacking();
      }
      return mkdir(p, o as never);
    });
    chooseFolder(parent);
    chooseFolder(parent);
    const [cafe, bistro] = await Promise.all([c.open(zips.Cafe), c.open(zips.Bistro)]);
    const results = { Cafe: cafe, Bistro: bistro };
    expect(cancelled === 'Cafe' || cancelled === 'Bistro').toBe(true);
    const waiting = cancelled === 'Cafe' ? 'Bistro' : 'Cafe';
    expect(results[cancelled as 'Cafe' | 'Bistro']).toEqual({ ok: false });
    expect(results[waiting].needsTrust?.dir).toBe(join(parent, waiting.toLowerCase()));
    expect(readdirSync(parent)).toEqual([waiting.toLowerCase()]);
  });

  it('saves a forgotten trust once a save that failed can be made, so it never comes back', async () => {
    const dir = join(tmp('so-recipient-'), 'cafe');
    await trust(dir, 'old-hash');
    const file = join(state.userData, 'settings.json');
    const saved = readFileSync(file, 'utf8');
    // The settings cannot be written: the removal fails, and the old record is still on disk.
    rmSync(file);
    mkdirSync(join(file, 'blocked'), { recursive: true });
    await expect(untrust(dir)).rejects.toThrow();
    rmSync(file, { recursive: true });
    writeFileSync(file, saved);
    await untrust(dir);
    expect(JSON.parse(readFileSync(file, 'utf8')).trusted[dir]).toBeUndefined();
  });

  it('forgets every trust given in a folder a repository is cloned into from a link, and nothing beside it (#4578)', async () => {
    const parent = tmp('so-clone-into-');
    const dir = join(parent, 'bakery');
    await trust(dir, 'h1');
    await trust(join(dir, 'sites', 'main'), 'h2');
    await trust(join(parent, 'bakery-2'), 'h3');
    await trust(join(parent, 'bakery2'), 'h4');
    await untrustWithin(dir);
    expect(await isTrusted(dir, 'h1')).toBe(false);
    expect(await isTrusted(join(dir, 'sites', 'main'), 'h2')).toBe(false);
    expect(await isTrusted(join(parent, 'bakery-2'), 'h3')).toBe(true);
    expect(await isTrusted(join(parent, 'bakery2'), 'h4')).toBe(true);
    // On disk too, the folder's own record and the one inside it alike.
    const saved = Object.keys(JSON.parse(readFileSync(join(state.userData, 'settings.json'), 'utf8')).trusted);
    expect(saved.filter((k) => k.startsWith(parent)).sort()).toEqual([join(parent, 'bakery-2'), join(parent, 'bakery2')]);
  });

  it('asks nothing when its window goes while the ZIP file is being read', async () => {
    const zip = await editableZip();
    const c = new Controller(() => null);
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      if (String(args[0]) === zip) c.cancelOpen();
      return open(...args);
    });
    expect(await c.open(zip)).toEqual({ ok: false });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('never unpacks into the open project, even through a link chosen as the folder', async () => {
    const zip = await editableZip();
    const projectDir = tmp('so-open-project-');
    mkdirSync(join(projectDir, 'src', 'routes'), { recursive: true });
    const link = join(tmp('so-links-'), 'routes-link');
    symlinkSync(join(projectDir, 'src', 'routes'), link);
    const c = new Controller(() => null);
    c.session = { dir: projectDir } as never;
    chooseFolder(link);
    const r = await c.open(zip);
    c.session = null;
    expect(r).toEqual({ ok: false, message: 'Choose a location outside the open project’s folder.' });
    expect(readdirSync(join(projectDir, 'src', 'routes'))).toEqual([]);
  });

  it('neither overwrites nor trusts settings it could not read at start', async () => {
    // A fresh start of the app whose settings file cannot be read.
    state.userData = tmp('so-userdata-unread-');
    mkdirSync(join(state.userData, 'settings.json', 'blocked'), { recursive: true });
    vi.resetModules();
    const fresh = await import('../../src/main/settings');
    await expect(fresh.untrust(join(state.userData, 'cafe'))).rejects.toThrow(/could not read its settings/);
    expect(statSync(join(state.userData, 'settings.json')).isDirectory()).toBe(true);
  });

  it('unpacks nothing when its window goes while the folder picker is up', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    const c = new Controller(() => null);
    vi.mocked(dialog.showOpenDialog).mockImplementationOnce(async () => {
      // The editor reloads (or its window closes) while the picker is open; then a folder is chosen anyway.
      c.cancelOpen();
      return { canceled: false, filePaths: [parent] };
    });
    expect(await c.open(zip)).toEqual({ ok: false });
    expect(readdirSync(parent)).toEqual([]);
  });

  it('leaves nothing behind when the unpacking is cancelled part way', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    const c = new Controller(() => null);
    const mkdir = fsp.mkdir.bind(fsp);
    let cancelled = false;
    vi.spyOn(fsp, 'mkdir').mockImplementation(async (p, o) => {
      // The first folder made inside the private unpacking folder: files are being written.
      if (!cancelled && INSIDE_PRIVATE.test(String(p))) {
        cancelled = true;
        // The unpacking dialog's Cancel.
        c.cancelUnpacking();
      }
      return mkdir(p, o as never);
    });
    chooseFolder(parent);
    expect(await c.open(zip)).toEqual({ ok: false });
    expect(cancelled).toBe(true);
    expect(readdirSync(parent)).toEqual([]);
    // A cancel with nothing being unpacked does nothing, and the next open works.
    c.cancelUnpacking();
    vi.restoreAllMocks();
    chooseFolder(parent);
    expect((await c.open(zip)).needsTrust?.dir).toBe(join(parent, 'cafe'));
  });

  it('says a cancel was too late once the project is moving into its folder, and keeps it there (#6450)', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    const c = new Controller(() => null);
    const rename = fsp.rename.bind(fsp);
    const answers: unknown[] = [];
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      // The private folder itself, not a file saved inside it.
      const move = /\.siteorigin-open-[^/\\]+$/.test(String(from));
      // The unpacking dialog's Cancel, while the finished copy moves into its folder (a slow disk): past calling off.
      if (move) answers.push(c.cancelUnpacking());
      await rename(from, to);
      // And again once it is there, before the open has heard.
      if (move) answers.push(c.cancelUnpacking());
    });
    chooseFolder(parent);
    const r = await c.open(zip);
    expect(answers).toEqual(['late', 'late']);
    // The copy is kept, and the trust prompt names where.
    expect(r.needsTrust?.dir).toBe(join(parent, 'cafe'));
    expect(r.needsTrust?.reason).toBe('unpacked');
    expect(readdirSync(parent)).toEqual(['cafe']);
    // Before the move, the same Cancel removes everything, and says so.
    vi.restoreAllMocks();
    const early = tmp('so-recipient-');
    const mkdir = fsp.mkdir.bind(fsp);
    let answer: unknown;
    vi.spyOn(fsp, 'mkdir').mockImplementation(async (p, o) => {
      if (answer === undefined && INSIDE_PRIVATE.test(String(p))) answer = c.cancelUnpacking();
      return mkdir(p, o as never);
    });
    chooseFolder(early);
    expect(await c.open(zip)).toEqual({ ok: false });
    expect(answer).toBe('cancelled');
    expect(readdirSync(early)).toEqual([]);
    // With nothing being unpacked, nothing is called off.
    expect(c.cancelUnpacking()).toBeNull();
  });

  it('says no copy was kept when a move it was too late to cancel fails after all (#6450)', async () => {
    const zip = await editableZip();
    const rename = fsp.rename.bind(fsp);
    for (const failure of ['collision', 'disk']) {
      const parent = tmp('so-recipient-');
      const c = new Controller(() => null);
      let moves = 0;
      vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
        if (!/\.siteorigin-open-[^/\\]+$/.test(String(from))) return rename(from, to);
        moves++;
        expect(c.cancelUnpacking()).toBe('late');
        if (failure === 'disk') throw Object.assign(new Error('EIO'), { code: 'EIO' });
        // Someone else's file is in the folder by now: the next name would be tried, but for the cancel.
        mkdirSync(String(to), { recursive: true });
        writeFileSync(join(String(to), 'theirs.txt'), 'mine');
        return rename(from, to);
      });
      chooseFolder(parent);
      const r = await c.open(zip);
      vi.restoreAllMocks();
      expect(r.needsTrust).toBeUndefined();
      expect(r.message).toMatch(/no copy of it was kept in .* and the ZIP file is unchanged/);
      expect(moves).toBe(1);
      expect(readdirSync(parent)).toEqual(failure === 'collision' ? ['cafe'] : []);
      if (failure === 'collision') expect(readdirSync(join(parent, 'cafe'))).toEqual(['theirs.txt']);
    }
  });

  it('accounts for what a restore stopped before its last step left, and gives a retry the name it had taken (#6451)', async () => {
    const zip = await editableZip();
    const before = fingerprint(join(zip, '..'));
    const parent = tmp('so-recipient-');
    // The app is stopped with the finished copy about to move into the empty folder made for it: that never happens.
    const rename = fsp.rename.bind(fsp);
    const stopped = new Promise<void>((stop) =>
      vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
        if (!/\.siteorigin-open-[^/\\]+$/.test(String(from))) return rename(from, to);
        stop();
        return new Promise(() => {});
      })
    );
    chooseFolder(parent);
    void new Controller(() => null).open(zip);
    await stopped;
    vi.restoreAllMocks();
    const [files] = readdirSync(parent).filter((n) => n.startsWith('.siteorigin-open-'));
    expect(readdirSync(parent).sort()).toEqual([files, 'cafe']);

    // The next run says what is there, and that neither is a project to use.
    const c = new Controller(() => null);
    const [left] = await c.interruptedUnpacks();
    expect(left).toMatchObject({ zip, files: join(parent, files), empty: join(parent, 'cafe') });
    expect(left.finished ?? left.copy).toBeUndefined();

    // Opened again, the copy gets the name, and what is left says which folder is the one to use.
    chooseFolder(parent);
    expect((await c.open(zip)).needsTrust?.dir).toBe(join(parent, 'cafe'));
    expect(await c.interruptedUnpacks()).toMatchObject([{ id: left.id, files: join(parent, files), copy: join(parent, 'cafe') }]);
    expect((await c.interruptedUnpacks())[0].empty).toBeUndefined();

    // Cleared, only the copy is left, whole.
    const trashItem = vi.fn(async (path: string) => rmSync(path, { recursive: true }));
    Object.assign(shell, { trashItem });
    expect(await c.clearUnpack(left.id)).toEqual({ ok: true });
    expect(trashItem.mock.calls).toEqual([[join(parent, files)]]);
    expect(readdirSync(parent)).toEqual(['cafe']);
    expect(existsSync(join(parent, 'cafe', 'siteorigin.project.json'))).toBe(true);
    expect(await c.interruptedUnpacks()).toEqual([]);
    expect(fingerprint(join(zip, '..'))).toBe(before);
  });

  it('never unpacks into a folder that appears while it unpacks, and never inherits an old folder’s trust', async () => {
    const zip = await editableZip();
    const parent = tmp('so-recipient-');
    // An earlier copy at cafe-2 was trusted, then deleted.
    await trust(join(parent, 'cafe-2'), 'old-hash');
    const mkdir = fsp.mkdir.bind(fsp);
    let appeared = false;
    vi.spyOn(fsp, 'mkdir').mockImplementation(async (p, o) => {
      if (!appeared && INSIDE_PRIVATE.test(String(p))) {
        appeared = true;
        // Something else makes the folder the copy would have taken.
        mkdirSync(join(parent, 'cafe'));
      }
      return mkdir(p, o as never);
    });
    chooseFolder(parent);
    const r = await new Controller(() => null).open(zip);
    expect(r.needsTrust?.dir).toBe(join(parent, 'cafe-2'));
    expect(readdirSync(join(parent, 'cafe'))).toEqual([]);
    expect((await loadSettings()).trusted[join(parent, 'cafe-2')]).toBeUndefined();
    // Forgotten on disk too, so it stays forgotten after a restart.
    await eventuallyTrue(
      () => !(join(parent, 'cafe-2') in JSON.parse(readFileSync(join(state.userData, 'settings.json'), 'utf8')).trusted)
    );
  });
});

describe('starting a new project from a WordPress site given to Welcome (#3698)', () => {
  const WXR = readFileSync(join(__dirname, 'fixtures', 'posts-import', 'wordpress', 'export.xml'));
  const answer = (paths: string[]) =>
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: paths.length === 0, filePaths: paths });
  beforeEach(() => vi.mocked(dialog.showOpenDialog).mockReset());
  afterEach(() => vi.restoreAllMocks());

  it('answers a WordPress export dropped on Welcome as one to start a project from, by what it holds, never its name', async () => {
    const dir = tmp('so-wp-');
    const c = new Controller(() => null);
    for (const name of ['export.xml', 'riverside.txt', 'riverside.zip']) {
      const file = join(dir, name);
      writeFileSync(file, WXR);
      expect(await c.open(file, { dropped: true }), name).toEqual({
        ok: false,
        wordpress: { path: file, file: name, siteName: 'Riverside Bakery' }
      });
    }
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
    // Opened by Open project… (or as a listed project), it is no project, as before.
    expect((await c.open(join(dir, 'export.xml'))).wordpress).toBeUndefined();
    expect((await c.open(join(dir, 'riverside.zip'))).wordpress).toBeUndefined();
  });

  it('still opens a project ZIP file dropped on Welcome as a project, asking where its copy goes', async () => {
    const src = tmp('so-zip-src-');
    writeFileSync(join(src, 'siteorigin.project.json'), JSON.stringify({ schemaVersion: 1, projectId: 'p_abc', name: 'Cafe' }));
    const zip = join(tmp('so-zip-'), 'cafe-source.zip');
    await zipDirectory(src, zip, 'cafe-source');
    const parent = tmp('so-recipient-');
    answer([parent]);
    const r = await new Controller(() => null).open(zip, { dropped: true });
    expect(r.needsTrust?.dir).toBe(join(parent, 'cafe'));
    expect(r.wordpress).toBeUndefined();
  });

  it('says which two kinds of file Welcome takes for a dropped ZIP file that is neither, and keeps Open project’s own message', async () => {
    const other = tmp('so-other-');
    writeFileSync(join(other, 'notes.txt'), 'hello');
    const zip = join(tmp('so-zip-'), 'photos.zip');
    await zipDirectory(other, zip);
    const c = new Controller(() => null);
    expect(await c.open(zip, { dropped: true })).toEqual({ ok: false, message: NEITHER_ZIP });
    expect(NEITHER_ZIP).toMatch(/SiteOrigin Studio project \(its folder or ZIP file\)/);
    expect(NEITHER_ZIP).toMatch(/new project from a WordPress export/);
    expect(await c.open(zip)).toEqual({ ok: false, message: NOT_A_PROJECT_ZIP });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('refuses a backup, dump or ZIP file cut short, chosen or dropped on Welcome, before a project is made for it (#4106)', async () => {
    const dir = tmp('so-wp-cut-');
    const backup = wpress(siteFiles({ '2019/03/loaf.jpg': Buffer.from('loaf') }));
    const zipped = join(tmp('so-wp-zip-'), 'export.zip');
    const holder = tmp('so-wp-export-');
    writeFileSync(join(holder, 'export.xml'), WXR);
    await zipDirectory(holder, zipped);
    const zip = readFileSync(zipped);
    const AGAIN = 'Download or copy it again, then try again.';
    const files: Record<string, [Buffer | string, RegExp]> = {
      'cut.wpress': [
        backup.subarray(0, backup.length - 100),
        /^“cut\.wpress” is an All-in-One WP Migration backup that is damaged or incomplete\./
      ],
      // Named as a ZIP file, a backup is still told by what it holds.
      'backup.zip': [backup.subarray(0, 5000), /^“backup\.zip” is an All-in-One WP Migration backup that is damaged or incomplete\./],
      'cut.sql': [
        "-- MySQL dump 10.13  Distrib 8.0.36\n\nINSERT INTO `wp_posts` VALUES (1,'Welcome to Riverside",
        /^“cut\.sql” is a database dump that is damaged or incomplete: it ends before .*INSERT into `wp_posts` on line 3 is finished\./
      ],
      'cut.zip': [zip.subarray(0, zip.length - 30), /^“cut\.zip” is a ZIP file that is damaged or incomplete\./]
    };
    const c = new Controller(() => ({}) as never);
    for (const [name, [bytes, said]] of Object.entries(files)) {
      const file = join(dir, name);
      writeFileSync(file, bytes);
      const dropped = await c.open(file, { dropped: true });
      expect(dropped, name).toEqual({ ok: false, message: expect.stringMatching(said) });
      expect(dropped.message!.endsWith(` ${AGAIN}`), name).toBe(true);
      answer([file]);
      const chosen = await c.chooseWordPress();
      expect(chosen, name).toEqual({ ok: false, message: expect.stringMatching(said) });
      // Only what to do with it: it is the right kind of file, so the kinds taken are not listed again (#5222).
      expect((chosen as { message: string }).message.endsWith(` ${AGAIN}`), name).toBe(true);
    }
    expect(dialog.showOpenDialog).toHaveBeenCalledTimes(Object.keys(files).length);
  });

  it('answers any other file dropped on Welcome as before', async () => {
    const dir = tmp('so-notes-');
    writeFileSync(join(dir, 'notes.txt'), 'hello');
    expect(await new Controller(() => null).open(join(dir, 'notes.txt'), { dropped: true })).toEqual({ ok: false, message: NOT_A_PROJECT });
  });

  it('chooses a WordPress site with Start from a WordPress site, and says what anything else is', async () => {
    const dir = tmp('so-wp-');
    writeFileSync(join(dir, 'export.xml'), WXR);
    writeFileSync(join(dir, 'notes.pdf'), '%PDF-1.7\n');
    const c = new Controller(() => ({}) as never);
    answer([join(dir, 'export.xml')]);
    expect(await c.chooseWordPress()).toEqual({
      ok: true,
      wordpress: { path: join(dir, 'export.xml'), file: 'export.xml', siteName: 'Riverside Bakery' }
    });
    const picker = (vi.mocked(dialog.showOpenDialog).mock.calls[0] as unknown[])[1] as {
      title: string;
      message: string;
      properties: string[];
      filters?: unknown;
    };
    expect(picker.title).toBe('Start from a WordPress site');
    // Unfiltered: what is chosen is told apart by what it holds.
    expect(picker.properties).toEqual(['openFile']);
    expect(picker.filters).toBeUndefined();
    // Told by what it holds: an export saved under another name is taken too.
    writeFileSync(join(dir, 'site-backup.txt'), WXR);
    answer([join(dir, 'site-backup.txt')]);
    expect(await c.chooseWordPress()).toEqual({
      ok: true,
      wordpress: { path: join(dir, 'site-backup.txt'), file: 'site-backup.txt', siteName: 'Riverside Bakery' }
    });
    answer([join(dir, 'notes.pdf')]);
    // Short enough for a notice to show whole (#5222): what was chosen and what is taken. Where to get one is the
    // chooser's own message.
    expect(await c.chooseWordPress()).toEqual({
      ok: false,
      message:
        '“notes.pdf” looks like a PDF document. Choose a WordPress export, a database dump (.sql or .sql.gz), or a Duplicator (.zip or .daf) or All-in-One WP Migration (.wpress) backup.'
    });
    expect(picker).toMatchObject({ message: expect.stringContaining('In WordPress: Tools → Export') });
    // A project in a ZIP file says only how to open it (#5222), named again first when renamed.
    const src = tmp('so-wp-project-');
    writeFileSync(join(src, 'siteorigin.project.json'), JSON.stringify({ schemaVersion: 1, projectId: 'p_abc', name: 'Cafe' }));
    await zipDirectory(src, join(dir, 'cafe.zip'), 'cafe');
    writeFileSync(join(dir, 'cafe.bak'), readFileSync(join(dir, 'cafe.zip')));
    answer([join(dir, 'cafe.zip')]);
    expect(await c.chooseWordPress()).toEqual({
      ok: false,
      message: '“cafe.zip” is a SiteOrigin Studio project ZIP file. To open it, choose File › Open Project….'
    });
    answer([join(dir, 'cafe.bak')]);
    expect(await c.chooseWordPress()).toEqual({
      ok: false,
      message:
        '“cafe.bak” is a SiteOrigin Studio project ZIP file. To open it, choose File › Open Project…. Rename it to end in .zip first.'
    });
    // Welcome has no Assets: Import's pointer there is left out of the refusal (#4201).
    answer([join(dir, 'notes.pdf')]);
    expect(((await c.chooseWordPress()) as { message: string }).message).not.toMatch(/Assets/);
    answer([join(dir, 'gone.xml')]);
    expect(await c.chooseWordPress()).toEqual({ ok: false, message: '“gone.xml” can’t be read: it is no longer there.' });
    answer([]);
    expect(await c.chooseWordPress()).toEqual({ ok: false });
  });
});

describe('starting a new project from a website folder given to Welcome (#4562)', () => {
  const answer = (paths: string[]) =>
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({ canceled: paths.length === 0, filePaths: paths });
  beforeEach(() => vi.mocked(dialog.showOpenDialog).mockReset());
  afterEach(() => vi.restoreAllMocks());
  /** A plain website: its home page, titled with the site's name, and a page beside it. */
  const website = () => {
    const dir = tmp('so-site-');
    writeFileSync(join(dir, 'index.html'), '<html><head><title>Riverside &amp; Sons\n Bakery</title></head><body><p>Hi</p></body></html>');
    writeFileSync(join(dir, 'about.html'), '<p>About</p>');
    return dir;
  };

  it('answers a website’s folder dropped on Welcome as one to start a project from, never one SiteOrigin Studio exported', async () => {
    const dir = website();
    const c = new Controller(() => null);
    expect(await c.open(dir, { dropped: true })).toEqual({
      ok: false,
      website: { path: dir, folder: basename(dir), siteName: 'Riverside & Sons Bakery' }
    });
    // Opened by Open project…, it is no project, as before.
    expect((await c.open(dir)).website).toBeUndefined();
    // A home page with no title suggests no name.
    const untitled = tmp('so-site-');
    writeFileSync(join(untitled, 'index.html'), '<html><body><p>Hi</p></body></html>');
    expect(await c.open(untitled, { dropped: true })).toEqual({
      ok: false,
      website: { path: untitled, folder: basename(untitled), siteName: null }
    });
    // A website SiteOrigin Studio exported is said to be one: its project is opened instead.
    mkdirSync(join(dir, '_app'));
    expect(await c.open(dir, { dropped: true })).toEqual({ ok: false, message: WEBSITE_FOLDER });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('offers the projects and websites a dropped folder holds further down, and says when it found none (#4563)', async () => {
    const holder = tmp('so-clients-');
    const bakery = join(holder, 'clients', 'bakery');
    mkdirSync(bakery, { recursive: true });
    writeFileSync(join(bakery, 'index.html'), '<html><head><title>Riverside Bakery</title></head><body>Hi</body></html>');
    const cafe = join(holder, 'cafe');
    mkdirSync(cafe);
    writeFileSync(join(cafe, 'siteorigin.project.json'), JSON.stringify({ name: 'Cafe' }));
    // A website SiteOrigin Studio exported is never offered.
    const exported = join(holder, 'build');
    mkdirSync(join(exported, '_app'), { recursive: true });
    writeFileSync(join(exported, 'index.html'), '<p>Built</p>');
    const c = new Controller(() => null);
    expect(await c.open(holder, { dropped: true })).toEqual({
      ok: false,
      sites: {
        folder: holder,
        found: [
          { kind: 'project', dir: cafe, name: 'Cafe' },
          { kind: 'website', dir: bakery, name: 'Riverside Bakery' }
        ],
        partial: false
      }
    });
    // Each offered is opened as a drop of its own folder.
    expect((await c.open(bakery, { dropped: true })).website).toEqual({ path: bakery, folder: 'bakery', siteName: 'Riverside Bakery' });
    expect((await c.open(cafe, { dropped: true })).needsTrust).toMatchObject({ dir: cafe, name: 'Cafe' });
    // Asked for by its folder (a Recent projects card), it is still just not found.
    expect((await c.open(holder)).sites).toBeUndefined();
    // A folder holding neither says so.
    const empty = tmp('so-empty-');
    mkdirSync(join(empty, 'notes'));
    expect(await c.open(empty, { dropped: true })).toEqual({ ok: false, message: NOT_A_PROJECT });
    // One too deep to look through whole says so too.
    mkdirSync(join(empty, 'a', 'b', 'c', 'd'), { recursive: true });
    expect(await c.open(empty, { dropped: true })).toEqual({ ok: false, message: NOTHING_FOUND_PARTIAL });
    expect(dialog.showOpenDialog).not.toHaveBeenCalled();
  });

  it('says what a dropped file that is no project looks like, and where it goes instead, inside a project too (#4563)', async () => {
    const dir = tmp('so-files-');
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Cafe' }));
    mkdirSync(join(dir, 'assets'));
    const picture = join(dir, 'assets', 'photo.png');
    writeFileSync(picture, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
    const r = await new Controller(() => null).open(picture, { dropped: true });
    expect(r).toEqual({ ok: false, message: expect.stringContaining('Pictures are added in Assets.') });
  });

  it('starts a project from a website’s folder chosen with Open project…, never offering its sections (#4563)', async () => {
    const dir = tmp('so-site-');
    writeFileSync(join(dir, 'index.html'), '<html><head><title>Riverside Bakery</title></head><body>Hi</body></html>');
    mkdirSync(join(dir, 'about'));
    writeFileSync(join(dir, 'about', 'index.html'), '<p>About</p>');
    answer([dir]);
    expect(await new Controller(() => ({}) as never).open(undefined, { folder: true })).toEqual({
      ok: false,
      website: { path: dir, folder: basename(dir), siteName: 'Riverside Bakery' }
    });
  });

  it('offers the project a folder chosen with Open project… is inside, though the folder looks like a website (#1433, #4563)', async () => {
    const dir = tmp('so-project-');
    writeFileSync(join(dir, 'siteorigin.project.json'), JSON.stringify({ name: 'Fynbos and Fern' }));
    const examples = join(dir, 'static', 'examples');
    mkdirSync(examples, { recursive: true });
    writeFileSync(join(examples, 'index.html'), '<html><head><title>Example</title></head><body>Hi</body></html>');
    answer([examples]);
    expect(await new Controller(() => ({}) as never).open(undefined, { folder: true })).toEqual({
      ok: false,
      message: expect.stringContaining('“Fynbos and Fern”'),
      nearby: { dir, name: 'Fynbos and Fern' }
    });
  });

  it('chooses a website’s folder with Start from a website folder, and says what anything else is', async () => {
    const dir = website();
    const c = new Controller(() => ({}) as never);
    answer([dir]);
    expect(await c.chooseWebsiteFolder()).toEqual({
      ok: true,
      website: { path: dir, folder: basename(dir), siteName: 'Riverside & Sons Bakery' }
    });
    const picker = (vi.mocked(dialog.showOpenDialog).mock.calls[0] as unknown[])[1] as { title: string; properties: string[] };
    expect(picker.title).toBe('Start from a website folder');
    expect(picker.properties).toEqual(['openDirectory']);
    // A folder of Markdown posts, or one with no home page, is not a website.
    const notes = tmp('so-notes-');
    writeFileSync(join(notes, 'hello.md'), '# Hi');
    answer([notes]);
    expect(await c.chooseWebsiteFolder()).toEqual({
      ok: false,
      message: expect.stringMatching(/isn’t a website’s folder: it has no index\.html/)
    });
    mkdirSync(join(dir, '_app'));
    answer([dir]);
    expect(await c.chooseWebsiteFolder()).toEqual({ ok: false, message: WEBSITE_FOLDER });
    answer([]);
    expect(await c.chooseWebsiteFolder()).toEqual({ ok: false });
  });
});
