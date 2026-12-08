/**
 * A plain static website's folder imported through the controller (#4562): Import in Pages' options reviews its pages,
 * a collection's Import says where they go instead, and importing brings the pages, the pictures they show, and the
 * site's own files into Assets (its stylesheets as one ZIP file, the fonts and pictures they use), saying what could not
 * come. The folder itself never changes. New project's destination check refuses a project inside the folder.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
// The media worker, which checks fonts and SVGs (#4282), runs here in this process.
vi.mock('electron', async () => {
  const { InlineMediaWorker } = await import('./inline-media-worker');
  return {
    app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
    BrowserWindow: class {},
    shell: { showItemInFolder: () => undefined },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
    dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
    utilityProcess: { fork: (path: string) => (/media-worker/.test(path) ? new InlineMediaWorker() : undefined) }
  };
});
// The import reader, read here rather than in its own process, as its process reads a website's folder (worker.ts).
vi.mock('../../src/main/posts-import/process', async () => {
  const { readStaticSite } = await import('../../src/main/posts-import/static-site');
  const read = async (kind: string, file: string, pages: never) => {
    if (kind !== 'static-site') throw new Error(`Not a website: ${kind}`);
    return structuredClone(await readStaticSite(file, pages));
  };
  // An archive's pictures, opened here rather than in the import reader's process (#4283).
  const archivePictures = {
    open: async (...a: Parameters<typeof import('../../src/main/posts-import/pictures').openPictures>) =>
      (await import('../../src/main/posts-import/pictures')).openPictures(...a),
    stop: () => undefined
  };
  return { postReader: { read, stop: () => undefined }, archivePictures, stopPostReads: () => undefined };
});

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const sharp = (await import('sharp')).default;
const { redirectRecords } = await import('@shared/redirects');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-site-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function write(root: string, rel: string, data: string | Buffer) {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), data);
}

/** A small bakery's website: two pages, a stylesheet with a font and a picture, a picture each page shows. */
async function bakery(): Promise<string> {
  const root = temp('bakery');
  const picture = (red: number) =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();
  write(
    root,
    'index.html',
    `<!DOCTYPE html><html><head><title>Riverside Bakery</title><link rel="stylesheet" href="css/site.css"></head>
<body><main><h1>Fresh bread</h1><p>Read <a href="about.html">about us</a>.</p><img src="images/loaf.jpg" alt="A loaf"></main></body></html>`
  );
  write(
    root,
    'about.html',
    `<html><head><title>About us</title><link rel="stylesheet" href="css/site.css"></head><body><h1>About</h1><p>Since 1990.</p><img src="images/hero.jpg" alt="The shop"></body></html>`
  );
  write(
    root,
    'css/site.css',
    `@font-face { font-family: Fixture Sans; src: url("../fonts/fixture-sans-bold.ttf"); }\n@font-face { font-family: Broken; src: url("../fonts/broken.woff2"); }\nbody { background: url(../images/hero.jpg); }\n.band { background: url(../images/band.jpg); }`
  );
  mkdirSync(join(root, 'fonts'), { recursive: true });
  copyFileSync(join(__dirname, 'fixtures', 'fonts', 'fixture-sans-bold.ttf'), join(root, 'fonts', 'fixture-sans-bold.ttf'));
  write(root, 'fonts/broken.woff2', 'not a font');
  write(root, 'images/loaf.jpg', await picture(120));
  write(root, 'images/hero.jpg', await picture(200));
  write(root, 'images/band.jpg', await picture(40));
  return root;
}

/** Every file of a folder, with its bytes and when it was last changed. */
const snapshot = (root: string) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const p = join(e.parentPath, e.name);
      return [p, readFileSync(p).toString('base64'), statSync(p).mtimeMs];
    })
    .sort();

async function open() {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('blank', 'Riverside Bakery', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  return { c, dir };
}

describe('importing a plain website’s folder through the controller (#4562)', { timeout: 60_000 }, () => {
  it('reviews it from Pages, and imports its pages, pictures and own files into Assets, leaving the folder as it was', async () => {
    const site = await bakery();
    const before = snapshot(site);
    const { c } = await open();
    const key = () => c.snapshot()!.workspaceKey;
    // A collection takes no website: its pages are the site's.
    const refused = await c.reviewContentImport(key(), { collectionId: null }, { path: site });
    expect(refused).toMatchObject({ ok: false });
    expect((refused as { message: string }).message).toMatch(/looks like a website’s folder.*Import… in Pages’ options/);

    const r = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: site });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(r.preview.kind).toBe('static-site');
    expect(r.preview.pages?.map((p) => p.title).sort()).toEqual(['About us', 'Riverside Bakery']);
    // Its home page is offered for Home, and read again into it.
    const again = await c.refreshPostImport(r.preview.id, key(), [], undefined, true);
    if (!again.ok) throw new Error(again.message);
    expect(again.preview.frontPage?.into).toBe(true);

    const done = await c.commitPostImport(again.preview.id, key(), false);
    // Home, filled with the home page, and About.
    expect(done).toMatchObject({ ok: true, importedPages: 2 });
    const state = c.snapshot()!.state;
    const assets = Object.values(state.assets.assets);
    const names = assets.map((a) => a.originalName ?? a.name);
    // Two pictures the pages show, the one only the stylesheet uses, its font and the stylesheets' ZIP file.
    expect(names).toEqual(expect.arrayContaining(['loaf.jpg', 'hero.jpg', 'band.jpg', 'fixture-sans-bold.ttf', 'Website stylesheets.zip']));
    // The picture both a page and the stylesheet use is one asset.
    expect(names.filter((n) => n === 'hero.jpg')).toHaveLength(1);
    const zip = assets.find((a) => a.originalName === 'Website stylesheets.zip')!;
    expect(zip.kind).toBe('document');
    expect(assets.find((a) => a.originalName === 'fixture-sans-bold.ttf')?.kind).toBe('font');
    // A ZIP file names each file it holds as it is written.
    const bytes = readFileSync(join(c.snapshot()!.dir, zip.file));
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(bytes.includes(Buffer.from('css/site.css'))).toBe(true);
    // What could not come is said, with why.
    // Named as Assets shows them; the picture a page shows too came with the pages.
    expect(done.siteFiles?.added).toEqual(['Website stylesheets', 'band', 'fixture sans bold']);
    expect(done.siteFiles?.failed).toEqual([{ file: 'fonts/broken.woff2', reason: expect.any(String) }]);
    // The pages: Home filled with the home page, About at its own address with the old one sent on to it.
    const about = Object.values(state.pages).find((p) => p.title === 'About us');
    expect(about?.route).toBe('/about/');
    expect(redirectRecords(state).map((x) => x.from)).toContain('/about.html');
    // Nothing in the folder changed.
    expect(snapshot(site)).toEqual(before);
  });

  it('checks a new project’s destination as New project is filled in, never inside the folder it starts from', async () => {
    const site = await bakery();
    const { c } = await open();
    const parent = temp('parent');
    expect(await c.checkCreateDestination('Riverside', parent, site)).toBeNull();
    expect(await c.checkCreateDestination('Riverside', site, site)).toMatchObject({
      about: 'location',
      message: expect.stringMatching(/inside/)
    });
    expect(await c.checkCreateDestination('Riverside', join(site, 'css'), site)).toMatchObject({ about: 'location' });
    write(parent, 'riverside/x.txt', 'taken');
    expect(await c.checkCreateDestination('Riverside', parent, site)).toMatchObject({
      about: 'name',
      message: `${join(parent, 'riverside')} already exists and is not empty. Choose another name or folder.`
    });
    // A folder not made yet is made by Create where the nearest folder up is: as the projects folder is, the first time.
    expect(await c.checkCreateDestination('Riverside Bakery', join(parent, 'not', 'made', 'yet'))).toBeNull();
    // A link that leads nowhere is there, and no folder: Create could not make the folder through it.
    symlinkSync(join(parent, 'gone'), join(parent, 'dangling'));
    expect(await c.checkCreateDestination('Riverside Bakery', join(parent, 'dangling', 'sub'))).toMatchObject({ about: 'location' });
    // A file where the folder would be is no folder.
    write(parent, 'notes.txt', 'hi');
    expect(await c.checkCreateDestination('Riverside Bakery', join(parent, 'notes.txt', 'sub'))).toMatchObject({ about: 'location' });
    // Inside the source, however its folder is named (`..foo` is a folder in it), and the source itself.
    expect(await c.checkCreateDestination('Riverside', join(site, '..foo'), site)).toMatchObject({ about: 'location' });
    expect(await c.checkCreateDestination('css', site, site)).toMatchObject({ about: 'location' });
    // Beside it, never inside it: a folder whose name begins with the source's is another folder.
    expect(await c.checkCreateDestination('Riverside', `${site}-copy`, site)).toBeNull();
    expect(await c.checkCreateDestination('', parent)).toBeNull();
  });

  it('refuses to make a project inside the folder it starts from, writing nothing there', async () => {
    const site = await bakery();
    const before = snapshot(site);
    const { c } = await open();
    const r = await c.create({ name: 'Riverside', parentDir: join(site, '..foo'), starter: 'blank', sampleImages: false, source: site });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^The project can’t be made inside /) });
    expect(snapshot(site)).toEqual(before);
  });
});
