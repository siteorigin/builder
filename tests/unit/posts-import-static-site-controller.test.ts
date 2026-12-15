/**
 * A plain static website's folder imported through the controller (#4562): Import in Pages' options reviews its pages,
 * a collection's Import says where they go instead, and importing brings the pages, the pictures they show, and the
 * site's own files into Assets (its stylesheets as one ZIP file, the fonts and pictures they use), saying what could not
 * come. The folder itself never changes. New project's destination check refuses a project inside the folder.
 */
import {
  chmodSync,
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
  // A website extracted from its ZIP file is read with what it is known by (#5391), as the reader's request carries it.
  const read = async (kind: string, file: string, pages: never, _k?: unknown, _w?: unknown, _t?: unknown, opts?: { site?: never }) => {
    if (kind !== 'static-site') throw new Error(`Not a website: ${kind}`);
    return structuredClone(await readStaticSite(file, pages, undefined, opts?.site));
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
const { zipEntries } = await import('../../src/main/zip');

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
  partOf(c, 'runtime').startRuntime = async () => undefined;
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
    // Said with the site's Import, which the dialog offers to open with the folder (#5458).
    expect(refused).toMatchObject({ ok: false, elsewhere: { to: 'site', path: site } });
    expect((refused as { message: string }).message).toMatch(
      /looks like a website’s folder\. Its pages are imported into the site as its pages\./
    );

    const r = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: site });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(r.preview.kind).toBe('static-site');
    expect(r.preview.pages?.map((p) => p.title).sort()).toEqual(['About', 'Fresh bread']);
    // Home is empty, so its home page fills it from the start (#6261), and can still be a page of its own.
    expect(r.preview.frontPage?.into).toBe(true);
    const own = await c.refreshPostImport(r.preview.id, key(), [], undefined, false);
    if (!own.ok) throw new Error(own.message);
    expect(own.preview.frontPage?.into).toBe(false);
    const again = await c.refreshPostImport(own.preview.id, key(), [], undefined, true);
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
    const about = Object.values(state.pages).find((p) => p.title === 'About');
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

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'checks the folder of the project’s name itself when it is already there, and never passes one it can’t look inside',
    async () => {
      const { c } = await open();
      const parent = temp('parent');
      const dir = join(parent, 'harbour-lane-studio');
      mkdirSync(dir);
      try {
        // An empty folder of the project's name is where Create writes: one that can't be written fails as Create
        // would, however writable the folder it is in.
        chmodSync(dir, 0o555);
        expect(await c.checkCreateDestination('Harbour Lane Studio', parent)).toMatchObject({
          about: 'location',
          message: 'SiteOrigin Studio can’t save here. Choose a folder you can write to.'
        });
        // One that can't be looked inside can't be shown to be empty: the check fails rather than passing it.
        chmodSync(dir, 0o000);
        expect(await c.checkCreateDestination('Harbour Lane Studio', parent)).toMatchObject({
          about: 'location',
          message: `SiteOrigin Studio can’t look inside ${dir}. Choose another name or folder.`
        });
        // Once it can be written again, it passes.
        chmodSync(dir, 0o755);
        expect(await c.checkCreateDestination('Harbour Lane Studio', parent)).toBeNull();
      } finally {
        chmodSync(dir, 0o755);
      }
    }
  );

  it('refuses to make a project inside the folder it starts from, writing nothing there', async () => {
    const site = await bakery();
    const before = snapshot(site);
    const { c } = await open();
    const r = await c.create({ name: 'Riverside', parentDir: join(site, '..foo'), starter: 'blank', sampleImages: false, source: site });
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/^The project can’t be made inside /) });
    expect(snapshot(site)).toEqual(before);
  });
});

/** A one-page website whose stylesheet declares its colors and fonts (#5513), with one broken declaration beside them. */
function brandedSite(): string {
  const root = temp('branded');
  write(
    root,
    'index.html',
    '<!DOCTYPE html><html><head><title>Riverside Bakery</title><link rel="stylesheet" href="site.css"></head><body><main><h1>Fresh bread</h1><p>Baked daily.</p></main></body></html>'
  );
  write(
    root,
    'site.css',
    ':root { --brand: #C0392B; --ink: #222222; }\nbody { color: var(--ink); background-color: #fffaf0; font-family: "Georgia", serif; }\nh1 { font-family: Arial, sans-serif; color: ; }\n.x { color: red'
  );
  return root;
}

describe('a website’s declared colors and fonts at its import (#5513)', { timeout: 60_000 }, () => {
  const review = async () => {
    const site = brandedSite();
    const { c } = await open();
    const key = c.snapshot()!.workspaceKey;
    const r = await c.reviewContentImport(key, { collectionId: null, pages: true }, { path: site });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    return { c, key, preview: r.preview };
  };

  it('offers them in the review, and leaves the site’s styles alone unless they are chosen', async () => {
    const { c, key, preview } = await review();
    expect(preview.brandTokens).toEqual([
      { label: 'Primary text', group: 'color', value: '#222222', theme: true },
      { label: 'Background', group: 'color', value: '#fffaf0', theme: true },
      { label: 'Body font', group: 'font', value: expect.stringContaining('Georgia'), theme: true },
      { label: 'Display font', group: 'font', value: expect.stringContaining('Arial'), theme: true },
      { label: 'Brand', group: 'color', value: '#c0392b', theme: true }
    ]);
    const before = structuredClone(c.snapshot()!.state.tokens);
    const done = await c.commitPostImport(preview.id, key, false);
    expect(done).toMatchObject({ ok: true });
    expect(c.snapshot()!.state.tokens).toEqual(before);
  });

  it('applies them with the import when chosen, and one Undo takes the styles and the pages back', async () => {
    const { c, key, preview } = await review();
    const before = structuredClone(c.snapshot()!.state.tokens);
    const done = await c.commitPostImport(preview.id, key, false, 'skip', { brandTokens: true });
    expect(done).toMatchObject({ ok: true });
    const state = c.snapshot()!.state;
    expect(state.tokens.overrides).toMatchObject({
      'color.brand': '#c0392b',
      'color.text': '#222222',
      'color.background': '#fffaf0'
    });
    expect(state.tokens.overrides['font.body']).toContain('Georgia');
    expect(state.tokens.overrides['font.display']).toContain('Arial');
    // The import's pages came with it, and one Undo takes the styles and the pages back together.
    expect(Object.values(state.pages).map((p) => p.title)).toContain('Fresh bread');
    expect((await c.session!.undo()).ok).toBe(true);
    expect(c.snapshot()!.state.tokens).toEqual(before);
    expect(Object.values(c.snapshot()!.state.pages).map((p) => p.title)).not.toContain('Fresh bread');
  });
});

/** The folders website ZIP files were extracted into for reviews (#5391), in the reviews' folder under the app's data. */
const extractedFolders = () => {
  try {
    return readdirSync(join(env.userData, 'post-reviews')).filter((n) => n.startsWith('site-'));
  } catch {
    return [];
  }
};

/**
 * A Webflow code export of a small bakery's site (#5391), as Webflow's Export code saves it: its pages at the ZIP file's
 * top beside css, js, images and fonts folders, each page linking Webflow's three stylesheets, its script and jQuery
 * from a CDN; a linked PDF menu, and a picture a stylesheet uses.
 */
async function webflowZip(name = 'riverside-bakery.webflow.zip'): Promise<string> {
  const picture = (red: number) =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: { r: red, g: 80, b: 60 } } })
      .jpeg()
      .toBuffer();
  const head = (title: string) =>
    `<head><meta charset="utf-8"><title>${title}</title><meta content="width=device-width, initial-scale=1" name="viewport"><meta content="Webflow" name="generator"><link href="css/normalize.css" rel="stylesheet" type="text/css"><link href="css/webflow.css" rel="stylesheet" type="text/css"><link href="css/riverside-bakery.webflow.css" rel="stylesheet" type="text/css"><link href="images/favicon.png" rel="shortcut icon" type="image/x-icon"></head>`;
  const scripts =
    '<script src="https://d3e54v103j8qbb.cloudfront.net/js/jquery-3.5.1.min.dc5e7f18c8.js" type="text/javascript"></script><script src="js/webflow.js" type="text/javascript"></script>';
  const files = [
    {
      name: 'index.html',
      data: Buffer.from(
        `<!DOCTYPE html><!-- This site was created in Webflow. https://webflow.com --><html data-wf-page="1" data-wf-site="2">${head('Riverside Bakery')}<body><div class="navbar w-nav"><a href="index.html" aria-current="page" class="w-nav-brand w--current">Home</a><a href="about.html" class="nav-link w-nav-link">About</a></div><section class="hero"><h1 class="heading">Fresh bread</h1><p class="paragraph">Read <a href="about.html">about us</a>, or see <a href="documents/menu.pdf">the menu</a>.</p><img src="images/loaf.jpg" loading="lazy" alt="A loaf"></section>${scripts}</body></html>`
      )
    },
    {
      name: 'about.html',
      data: Buffer.from(
        `<!DOCTYPE html><html data-wf-page="3" data-wf-site="2">${head('About us')}<body><div class="navbar w-nav"><a href="index.html" class="w-nav-brand">Home</a></div><section><h1>About</h1><p>Since 1990.</p><img src="images/hero.jpg" alt="The shop"></section>${scripts}</body></html>`
      )
    },
    { name: 'css/normalize.css', data: Buffer.from('html{font-family:sans-serif}') },
    { name: 'css/webflow.css', data: Buffer.from('.w-nav{position:relative}') },
    {
      name: 'css/riverside-bakery.webflow.css',
      data: Buffer.from(
        `@font-face { font-family: Fixture Sans; src: url("../fonts/fixture-sans-bold.ttf") format("truetype"); }\n.hero { background-image: url("../images/band.jpg"); }`
      )
    },
    { name: 'js/webflow.js', data: Buffer.from('/*! Webflow */') },
    { name: 'fonts/fixture-sans-bold.ttf', data: readFileSync(join(__dirname, 'fixtures', 'fonts', 'fixture-sans-bold.ttf')) },
    { name: 'images/loaf.jpg', data: await picture(120) },
    { name: 'images/hero.jpg', data: await picture(200) },
    { name: 'images/band.jpg', data: await picture(40) },
    {
      name: 'images/favicon.png',
      data: await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
        .png()
        .toBuffer()
    },
    { name: 'documents/menu.pdf', data: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') }
  ];
  const at = join(temp('webflow'), name);
  writeFileSync(at, await zipEntries(files));
  return at;
}

describe('importing a Webflow code export’s ZIP file through Pages (#5391)', { timeout: 60_000 }, () => {
  it('extracts it for the review, imports its pages, pictures and files, and removes what it extracted', async () => {
    const zip = await webflowZip();
    const before = readFileSync(zip);
    const { c } = await open();
    const key = () => c.snapshot()!.workspaceKey;
    // A collection takes no website: its pages are the site's.
    const refused = await c.reviewContentImport(key(), { collectionId: null }, { path: zip });
    expect(refused).toMatchObject({ ok: false, elsewhere: { to: 'site', path: zip } });
    expect((refused as { message: string }).message).toMatch(
      /looks like a website’s ZIP file\. Its pages are imported into the site as its pages\./
    );
    expect(extractedFolders()).toEqual([]);

    const r = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(r.preview.kind).toBe('static-site');
    expect(r.preview.pages?.map((p) => p.title).sort()).toEqual(['About', 'Fresh bread']);
    // Extracted once, into the reviews' own folder, while the review is open.
    expect(extractedFolders()).toHaveLength(1);
    // Read again for Home, from what was extracted: never extracted again.
    const again = await c.refreshPostImport(r.preview.id, key(), [], undefined, true);
    if (!again.ok) throw new Error(again.message);
    expect(again.preview.frontPage?.into).toBe(true);
    expect(extractedFolders()).toHaveLength(1);

    const done = await c.commitPostImport(again.preview.id, key(), false);
    expect(done).toMatchObject({ ok: true, importedPages: 2 });
    const state = c.snapshot()!.state;
    const names = Object.values(state.assets.assets).map((a) => a.originalName ?? a.name);
    // The pictures the pages show and the stylesheet uses, the PDF a page links, the font and the stylesheets' ZIP file.
    expect(names).toEqual(
      expect.arrayContaining(['loaf.jpg', 'hero.jpg', 'band.jpg', 'menu.pdf', 'fixture-sans-bold.ttf', 'Website stylesheets.zip'])
    );
    const about = Object.values(state.pages).find((p) => p.title === 'About');
    expect(about?.route).toBe('/about/');
    expect(redirectRecords(state).map((x) => x.from)).toContain('/about.html');
    // What it extracted is gone once the import has read it, and the ZIP file is as it was.
    await partOf<{ settleReviews(): Promise<void> }>(c, 'posts').settleReviews();
    expect(extractedFolders()).toEqual([]);
    expect(readFileSync(zip).equals(before)).toBe(true);
  });

  it('knows the pages it brought when the same ZIP file is imported again, wherever it was extracted', async () => {
    const zip = await webflowZip();
    const { c } = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const first = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    if (!first.ok || first.kind !== 'posts') throw new Error(JSON.stringify(first));
    expect(await c.commitPostImport(first.preview.id, key(), false)).toMatchObject({ ok: true, importedPages: 2 });
    const pages = Object.keys(c.snapshot()!.state.pages).length;

    // Imported again: extracted into another folder, its pages are the ones already here, skipped or updated.
    const second = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    if (!second.ok || second.kind !== 'posts') throw new Error(JSON.stringify(second));
    expect(second.preview.pages?.every((p) => p.existing)).toBe(true);
    const skipped = await c.commitPostImport(second.preview.id, key(), false);
    expect(skipped).toMatchObject({ ok: true, importedPages: 0 });
    expect(Object.keys(c.snapshot()!.state.pages)).toHaveLength(pages);
    // Known by the ZIP file, not its name or what it holds: the same export saved somewhere else is another site.
    const elsewhere = join(temp('elsewhere'), 'riverside-bakery.webflow.zip');
    copyFileSync(zip, elsewhere);
    const other = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: elsewhere });
    if (!other.ok || other.kind !== 'posts') throw new Error(JSON.stringify(other));
    expect(other.preview.pages?.some((p) => p.existing)).toBe(false);
    c.cancelPostImport(other.preview.id);
    await partOf<{ settleReviews(): Promise<void> }>(c, 'posts').settleReviews();
    expect(extractedFolders()).toEqual([]);
  });

  it('removes what it extracted when the extraction or the review is cancelled, or the project closes', async () => {
    const zip = await webflowZip();
    const { c } = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const posts = partOf<{ settleReviews(): Promise<void> }>(c, 'posts');
    // Cancelled partway through extracting it, once a file has been written.
    const events: Array<{ requestId: string; progress: { phase: string; done: number } | null }> = [];
    c.send = (channel: string, payload: unknown) => {
      if (channel !== 'posts:readProgress') return;
      const e = payload as (typeof events)[number];
      events.push(e);
      if (e.requestId === 'cancel-me' && e.progress?.phase === 'archive' && e.progress.done >= 1) c.stopPostRead('cancel-me');
    };
    const stopped = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip }, 'cancel-me');
    expect(stopped).toEqual({ ok: false });
    expect(events.some((e) => e.progress?.phase === 'archive' && e.progress.done >= 1)).toBe(true);
    await posts.settleReviews();
    expect(extractedFolders()).toEqual([]);

    // A review cancelled: what it extracted goes with it.
    const r = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(extractedFolders()).toHaveLength(1);
    c.cancelPostImport(r.preview.id);
    await posts.settleReviews();
    expect(extractedFolders()).toEqual([]);

    // A review replaced by another: the first's goes, the second's stays while it is open.
    const a = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    const b = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    expect(a.ok && b.ok).toBe(true);
    await posts.settleReviews();
    expect(extractedFolders()).toHaveLength(1);

    // The project closing takes the review open, and what it extracted, with it.
    await c.close();
    expect(extractedFolders()).toEqual([]);
  });

  it('lets go of a ZIP file’s review, and what it extracted, once nobody is left to import it', async () => {
    const zip = await webflowZip();
    const { c } = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const r = await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    if (!r.ok || r.kind !== 'posts') throw new Error(JSON.stringify(r));
    expect(extractedFolders()).toHaveLength(1);
    // The editor's window closed, or its page gone.
    c.dropBackupPasswords();
    await partOf<{ settleReviews(): Promise<void> }>(c, 'posts').settleReviews();
    expect(extractedFolders()).toEqual([]);
    expect(await c.commitPostImport(r.preview.id, key(), false)).toMatchObject({ ok: false });
    // One still being looked at as the window goes is never extracted.
    const looking = c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip });
    c.dropBackupPasswords();
    expect(await looking).toEqual({ ok: false });
    await partOf<{ settleReviews(): Promise<void> }>(c, 'posts').settleReviews();
    expect(extractedFolders()).toEqual([]);
    // One being extracted then stops.
    c.send = (channel: string, payload: unknown) => {
      const e = payload as { progress: { phase: string; done: number } | null };
      if (channel === 'posts:readProgress' && e.progress?.phase === 'archive' && e.progress.done >= 1) c.dropBackupPasswords();
    };
    expect(await c.reviewContentImport(key(), { collectionId: null, pages: true }, { path: zip }, 'gone')).toEqual({ ok: false });
    await partOf<{ settleReviews(): Promise<void> }>(c, 'posts').settleReviews();
    expect(extractedFolders()).toEqual([]);
  });

  it('refuses a ZIP file changed since Import looked at it, extracting nothing', async () => {
    const zip = await webflowZip();
    const { c } = await open();
    const key = () => c.snapshot()!.workspaceKey;
    const posts = partOf<{ readForReview(...a: unknown[]): Promise<{ ok: boolean; message?: string }> }>(c, 'posts');
    const r = await posts.readForReview(
      'static-site',
      key(),
      { collectionId: null, pages: true },
      zip,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      { root: '', stamp: 'not-this-file' }
    );
    expect(r).toEqual({ ok: false, message: 'riverside-bakery.webflow.zip changed after Import looked at it. Choose Import… again.' });
    expect(extractedFolders()).toEqual([]);
  });
});
