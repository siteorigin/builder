/**
 * Review editions (#1133): the selected pages of a review build (#1132), served as the website is, pictured at each
 * requested width and kept as a dated edition in the project's private reviews folder, with a manifest naming the
 * edition, when it was made, the pages and their titles in the build, the widths and a digest of what it holds. A
 * picture that could not be taken is recorded as unavailable at its width; nothing is kept when the capture is called
 * off. The pictures here are made up by a stand-in for the hidden window, which reads the page it is sent to.
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({
  userData: '',
  documents: '',
  builds: 0,
  duringBuild: null as null | ((signal?: AbortSignal) => Promise<void>),
  saveAs: null as null | string,
  saveDialogs: [] as Array<{ defaultPath?: string; filters?: unknown }>,
  revealed: [] as string[],
  dialogHold: null as null | Promise<void>
}));
vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === 'documents' ? env.documents || env.userData : env.userData),
    getVersion: () => '0.0.0',
    getAppPath: () => process.cwd()
  },
  BrowserWindow: class {},
  shell: { showItemInFolder: (p: string) => void env.revealed.push(p) },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async (_win: unknown, opts: { defaultPath?: string }) => {
      env.saveDialogs.push(opts);
      await env.dialogHold;
      return env.saveAs ? { canceled: false, filePath: env.saveAs } : { canceled: true };
    }
  },
  utilityProcess: { fork: () => undefined }
}));

/** Every file under `dir`, as forward-slash paths relative to it. */
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
        .sort()
    : [];

// The website build without SvelteKit, as in review-build.test.ts: each page module becomes the HTML file a static
// host serves at its address.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  // The project's website tools are set up, so the website is built (#1395).
  dependenciesReady: async () => true,
  buildProject: async (dir: string, signal?: AbortSignal) => {
    env.builds++;
    await env.duringBuild?.(signal);
    // Called off, the real worker is stopped and the build ends at once (runtime.test.ts).
    if (signal?.aborted) return { ok: false, cancelled: true, error: 'The build was called off.', logs: [], exited: true };
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      writeFileSync(html, readFileSync(join(dir, 'src/routes', f), 'utf8'));
    }
    return { ok: true, logs: [] };
  }
}));
vi.mock('../../src/main/runtime/stage', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/stage')>()),
  KeptTools: class {
    take = async () => ({ keep: async () => undefined });
  }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { withPublished } = await import('@shared/published');
const { REVIEWS_DIR, reviewDigestInput, reviewRoundWords, isReviewEditionId } = await import('@shared/review-edition');
const { listReviewEditions, removeReviewEdition, reviewSiteDigest, writeReviewEdition } = await import('../../src/main/review-edition');
const { writeReviewSheet } = await import('../../src/main/review-sheet');
const { StaticPreviews } = await import('../../src/main/static-preview');
type ReviewShot = import('../../src/main/review-shot').ReviewShot;
type Manifest = import('@shared/review-edition').ReviewEditionManifest;

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-edition-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.builds = 0;
  env.duringBuild = null;
  env.documents = '';
  env.saveAs = null;
  env.saveDialogs = [];
  env.revealed = [];
  env.dialogHold = null;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

/** A PNG header for a picture `width` × `height`, followed by what was pictured, so each picture's bytes differ. */
function fakePng(width: number, height: number, what: string): Buffer {
  const head = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(what)]);
}

/**
 * The hidden window's stand-in: reads the page it is sent to over HTTP and pictures what it served (a picture of the
 * page's own HTML), or reports the page unavailable at the widths `unavailable` names for its address.
 */
function fakeShooter(
  opts: {
    unavailable?: Record<string, number[]>;
    throws?: Record<string, number[]>;
    hold?: Promise<void>;
    holdAt?: number;
    mark?: string;
    words?: string;
    complete?: boolean;
  } = {}
) {
  const seen: Array<{ url: string; width: number; status: number; body: string }> = [];
  /** Every picture asked for, whether or not its page could be read. */
  const asked: string[] = [];
  const shoot = async (url: string, width: number): Promise<ReviewShot> => {
    asked.push(`${url} ${width}`);
    const res = await fetch(url, { redirect: 'manual' });
    const body = await res.text();
    seen.push({ url, width, status: res.status, body });
    if (opts.hold && seen.length === opts.holdAt) await opts.hold;
    const path = new URL(url).pathname;
    if (opts.unavailable?.[path]?.includes(width)) return { ok: false, reason: 'fonts', detail: 'Some fonts failed to load: Brand Sans.' };
    if (opts.throws?.[path]?.includes(width)) throw new Error('the window went away');
    // The page's words as read where it was pictured: its address as a heading, and a line of its own.
    const copy = {
      blocks: [
        { type: 'heading' as const, level: 1 as const, text: `Page ${decodeURI(path)}` },
        { type: 'text' as const, text: `${opts.words ?? 'Words'} at ${width}` }
      ],
      complete: opts.complete ?? true
    };
    return { ok: true, png: fakePng(width, 1000, `${width}:${body}${opts.mark ?? ''}`), height: 1000, copy };
  };
  return { shoot, seen, asked };
}

async function open(dir: string) {
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  // The opening's own write, the project's starting version (#1156), is in before the records are read.
  await c.startingVersion;
  // So is the sweep opening runs behind it, which records the documents as saved (#6376).
  await c.session!.collectGarbage();
  return c;
}

/** A bookshop exported once, published under /client on its public address, with a draft page kept back. */
async function bookshop(opts: { base?: string; aboutDraft?: boolean } = {}) {
  const dir = temp('project');
  let state = createStarterState('business', 'Bookshop', false);
  state.site.baseUrl = `https://books.example${opts.base ?? ''}`;
  state = applyOperations(state, [{ type: 'page.create', pageId: 'pg_draft', title: 'Secret plans' }]).state;
  state.pages.pg_draft.draft = true;
  // About kept back too: Home, the header and the footer link to it.
  if (opts.aboutDraft) Object.values(state.pages).find((p) => p.route === '/about/')!.draft = true;
  state.published = withPublished(undefined, state);
  const s = await ProjectSession.create(dir, state);
  await s.close();
  return { c: await open(dir), dir };
}

const hash = (file: string) => sha(readFileSync(file));
/** The project's canonical documents and private records (revision, versions, History), by their bytes' hash. */
const recordFiles = (dir: string): Record<string, string> => ({
  '.siteorigin/state.json': hash(join(dir, '.siteorigin/state.json')),
  ...Object.fromEntries(
    ['siteorigin', '.siteorigin/versions', '.siteorigin/history'].flatMap((root) =>
      filesIn(join(dir, root)).map((f) => [`${root}/${f}`, hash(join(dir, root, f))])
    )
  )
});

const stagingLeft = () =>
  existsSync(join(env.userData, 'build-staging'))
    ? readdirSync(join(env.userData, 'build-staging')).filter((n) => n.startsWith('export-'))
    : [];

describe('capturing a review edition', () => {
  it('pictures each page at the desktop and phone widths and keeps them with a manifest in the project’s reviews folder', async () => {
    const { c, dir } = await bookshop({ base: '/client' });
    const { shoot, seen } = fakeShooter();
    c.reviewShoot = shoot;
    const records = recordFiles(dir);
    const before = Date.now();
    const r = await c.captureReviewEdition({ routes: ['/', '/about/'] });
    expect(r).toMatchObject({ ok: true, message: 'Captured 4 pictures.' });
    if (!r.ok) return;
    const m = r.edition;
    // A dated edition of its own, in the project's private folder.
    expect(isReviewEditionId(m.editionId)).toBe(true);
    expect(r.path).toBe(join(dir, REVIEWS_DIR, m.editionId));
    expect(Date.parse(m.createdAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(m.editionId.slice(0, 19)).toBe(m.createdAt.slice(0, 19).replace(/:/g, '-'));
    // Named as the site was called when it was captured, for the offline sheet's title (#1134).
    expect(m.siteName).toBe('Bookshop');
    expect(m.routes).toEqual([
      { route: '/', title: 'Home' },
      { route: '/about/', title: 'About' }
    ]);
    expect(m.widths).toEqual([
      { label: 'Desktop', width: 1440 },
      { label: 'Phone', width: 390 }
    ]);
    expect(m.basePath).toBe('/client');
    expect(m.revision).toBe(c.snapshot()!.revision);
    // Each page was opened where the website serves it, under its base path, and answered with that page.
    expect(seen.map((s) => [new URL(s.url).pathname, s.width, s.status])).toEqual([
      ['/client/', 1440, 200],
      ['/client/', 390, 200],
      ['/client/about/', 1440, 200],
      ['/client/about/', 390, 200]
    ]);
    expect(seen[0].body).not.toBe(seen[2].body);
    // Every picture is in the folder, as the manifest names it and with the digest it gives.
    expect(m.captures.map((x) => [x.route, x.width, x.status])).toEqual([
      ['/', 1440, 'captured'],
      ['/', 390, 'captured'],
      ['/about/', 1440, 'captured'],
      ['/about/', 390, 'captured']
    ]);
    for (const x of m.captures) {
      if (x.status !== 'captured') continue;
      const bytes = readFileSync(join(r.path, x.file));
      expect(x.sha256).toBe(sha(bytes));
      expect(bytes.subarray(24).toString()).toBe(
        `${x.width}:${seen.find((s) => new URL(s.url).pathname === `/client${x.route}` && s.width === x.width)!.body}`
      );
    }
    expect(filesIn(r.path)).toEqual([
      'images/001-1440.png',
      'images/001-390.png',
      'images/002-1440.png',
      'images/002-390.png',
      'manifest.json',
      'text/001-1440.json',
      'text/001-390.json',
      'text/002-1440.json',
      'text/002-390.json'
    ]);
    // Each picture keeps the words its page showed at its width in a file of their own, with its digest (#1863).
    for (const x of m.captures) {
      if (x.status !== 'captured') continue;
      expect(x.copy?.file).toBe(x.file.replace(/^images\/(.*)\.png$/, 'text/$1.json'));
      const bytes = readFileSync(join(r.path, x.copy!.file));
      expect(x.copy!.sha256).toBe(sha(bytes));
      expect(JSON.parse(bytes.toString())).toEqual({
        blocks: [
          { type: 'heading', level: 1, text: `Page /client${x.route}` },
          { type: 'text', text: `Words at ${x.width}` }
        ],
        complete: true
      });
    }
    expect(JSON.parse(readFileSync(join(r.path, 'manifest.json'), 'utf8'))).toEqual(m);
    expect(m.contentDigest).toBe(sha(reviewDigestInput(m)));
    expect(m.siteDigest).toMatch(/^[0-9a-f]{64}$/);
    // Capturing is not publishing: the project's records are as they were, and the build is gone.
    expect(recordFiles(dir)).toEqual(records);
    expect(stagingLeft()).toEqual([]);
    expect(await c.reviewEditions()).toEqual([m]);
    // The edition is the project's private record: a later review build does not carry it.
    const next = join(temp('out'), 'review');
    expect((await c.stageReviewBuild(next)).ok).toBe(true);
    expect(filesIn(next).filter((f) => f.includes('reviews') || f.endsWith('.png'))).toEqual([]);
  });

  it('records a page that could not be pictured at a width as unavailable there and keeps the rest', async () => {
    const { c, dir } = await bookshop();
    c.reviewShoot = fakeShooter({ unavailable: { '/about/': [390] }, throws: { '/': [390] } }).shoot;
    const r = await c.captureReviewEdition({ routes: ['/', '/about/'] });
    expect(r).toMatchObject({ ok: true, message: 'Captured 2 of 4 pictures; 2 could not be taken.' });
    if (!r.ok) return;
    expect(r.edition.captures[1]).toEqual({
      route: '/',
      width: 390,
      status: 'unavailable',
      reason: 'failed',
      detail: 'The page could not be captured: the window went away'
    });
    expect(r.edition.captures[3]).toEqual({
      route: '/about/',
      width: 390,
      status: 'unavailable',
      reason: 'fonts',
      detail: 'Some fonts failed to load: Brand Sans.'
    });
    expect(filesIn(r.path)).toEqual([
      'images/001-1440.png',
      'images/002-1440.png',
      'manifest.json',
      'text/001-1440.json',
      'text/002-1440.json'
    ]);
    expect(r.edition.basePath).toBe('');
    expect(r.path.startsWith(join(dir, REVIEWS_DIR))).toBe(true);
  });

  it('captures nothing when another design was put on the canvas after Capture was pressed (#5406)', async () => {
    const { c } = await bookshop();
    const { shoot, seen } = fakeShooter();
    c.reviewShoot = shoot;
    const r = await c.captureReviewEdition({ routes: ['/'], designSeen: c.snapshot()!.designPuts! + 1 });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('Another design was put on the canvas') });
    expect(seen).toEqual([]);
  });

  it('captures the widths asked for, in their order, under their names', async () => {
    const { c } = await bookshop();
    const { shoot, seen } = fakeShooter();
    c.reviewShoot = shoot;
    const r = await c.captureReviewEdition({
      routes: ['/about/'],
      widths: [
        { label: 'Wide', width: 1920 },
        { label: ' Tablet ', width: 768 }
      ]
    });
    expect(r.ok && r.edition.widths).toEqual([
      { label: 'Wide', width: 1920 },
      { label: 'Tablet', width: 768 }
    ]);
    expect(seen.map((s) => s.width)).toEqual([1920, 768]);
  });

  it('names each page by its title in the build, whatever it was renamed to meanwhile', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    const about = Object.values(c.snapshot()!.state.pages).find((p) => p.route === '/about/')!.id;
    env.duringBuild = async () => {
      env.duringBuild = null;
      expect((await c.apply({ operations: [{ type: 'page.update', pageId: about, title: 'About us' }] })).ok).toBe(true);
    };
    const r = await c.captureReviewEdition({ routes: ['/about/'] });
    expect(c.snapshot()!.state.pages[about].title).toBe('About us');
    expect(r.ok && r.edition.routes).toEqual([{ route: '/about/', title: 'About' }]);
  });

  it('refuses pages the website does not have and widths it cannot capture, before building anything', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    expect(await c.captureReviewEdition({ routes: ['/secret-plans/'] })).toEqual({
      ok: false,
      message: 'The website has no page at /secret-plans/ to capture.'
    });
    expect(await c.captureReviewEdition({ routes: ['/nowhere/'] })).toEqual({
      ok: false,
      message: 'The website has no page at /nowhere/ to capture.'
    });
    expect(await c.captureReviewEdition({ routes: [] })).toEqual({ ok: false, message: 'Choose at least one page to capture.' });
    expect(await c.captureReviewEdition({ routes: ['/', '/'] })).toEqual({ ok: false, message: '/ is asked for twice.' });
    expect(await c.captureReviewEdition({ routes: ['/'], widths: [{ label: 'Tiny', width: 100 }] })).toEqual({
      ok: false,
      message: 'Each width must be a whole number of pixels from 320 to 2560.'
    });
    expect(await c.captureReviewEdition({ routes: ['/'], widths: [{ label: 'Huge', width: 2561 }] })).toEqual({
      ok: false,
      message: 'Each width must be a whole number of pixels from 320 to 2560.'
    });
    expect(await c.captureReviewEdition({ routes: ['/'], widths: [{ label: 'Half', width: 800.5 }] })).toEqual({
      ok: false,
      message: 'Each width must be a whole number of pixels from 320 to 2560.'
    });
    expect(
      await c.captureReviewEdition({ routes: ['/'], widths: Array.from({ length: 9 }, (_, i) => ({ label: `W${i}`, width: 400 + i })) })
    ).toEqual({ ok: false, message: 'Choose at most 8 widths to capture.' });
    expect(
      await c.captureReviewEdition({
        routes: ['/'],
        widths: [
          { label: 'A', width: 800 },
          { label: 'B', width: 800 }
        ]
      })
    ).toEqual({ ok: false, message: '800 px is asked for twice.' });
    expect(await c.captureReviewEdition({ routes: ['/'], widths: [{ label: '  ', width: 800 }] })).toEqual({
      ok: false,
      message: 'Each width needs a name of up to 64 characters.'
    });
    expect(env.builds).toBe(0);
    expect(await c.reviewEditions()).toEqual([]);
  });

  it('keeps nothing when the project closes while the pages are being pictured', async () => {
    const { c, dir } = await bookshop();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { shoot, seen, asked } = fakeShooter({ hold: held, holdAt: 2 });
    c.reviewShoot = shoot;
    const capturing = c.captureReviewEdition({ routes: ['/', '/about/'] });
    await vi.waitFor(() => expect(seen.length).toBe(2), { timeout: 10000 });
    const server = new URL(seen[0].url).origin;
    await c.closeProject();
    // The same folder opened again meanwhile is another opening: the first capture keeps nothing in it either.
    const again = await open(dir);
    release();
    expect(await capturing).toEqual({ ok: false, message: 'The project was closed before the review edition was captured.' });
    expect(await again.reviewEditions()).toEqual([]);
    // Nothing more was pictured, nothing kept, the review server stopped and the build removed.
    expect(asked.length).toBe(2);
    expect(await listReviewEditions(dir)).toEqual([]);
    expect(filesIn(join(dir, REVIEWS_DIR))).toEqual([]);
    await expect(fetch(server)).rejects.toThrow();
    expect(stagingLeft()).toEqual([]);
  });

  it('keeps nothing when the capture is called off because the editor closed', async () => {
    const { c, dir } = await bookshop();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { shoot, asked } = fakeShooter({ hold: held, holdAt: 1 });
    c.reviewShoot = shoot;
    const capturing = c.captureReviewEdition({ routes: ['/', '/about/'] });
    await vi.waitFor(() => expect(asked.length).toBe(1), { timeout: 10000 });
    c.cancelReviewCapture();
    release();
    expect((await capturing).ok).toBe(false);
    expect(asked.length).toBe(1);
    expect(await listReviewEditions(dir)).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('stops at the author’s word, keeping the editions captured before and nothing of the one stopped (#1413)', async () => {
    const { c, dir } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    const earlier = await c.captureReviewEdition({ routes: ['/'] });
    expect(earlier.ok).toBe(true);
    const kept = filesIn(join(dir, REVIEWS_DIR));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { shoot, asked } = fakeShooter({ hold: held, holdAt: 2 });
    c.reviewShoot = shoot;
    const sent: unknown[] = [];
    c.send = (channel: string, payload: unknown) => void (channel === 'review:progress' && sent.push(payload));
    const capturing = c.captureReviewEdition({ routes: ['/', '/about/'], id: 'capture-2' });
    await vi.waitFor(() => expect(asked.length).toBe(2), { timeout: 10000 });
    // A word to stop another capture (one an editor since reloaded asked for) leaves this one going.
    c.stopReviewCapture('capture-1');
    c.stopReviewCapture();
    expect(await c.captureReviewEdition({ routes: ['/'] })).toEqual({
      ok: false,
      message: 'A review edition is already being captured. Wait for it to finish.'
    });
    c.stopReviewCapture('capture-2');
    // Another capture waits for the stopped one to end, rather than build beside it.
    expect(await c.captureReviewEdition({ routes: ['/'] })).toEqual({
      ok: false,
      message: 'The review edition stopped a moment ago is still ending. Capture again in a moment.'
    });
    release();
    expect(await capturing).toEqual({
      ok: false,
      stopped: true,
      message: 'The capture was stopped. No edition was kept; the editions captured before are unchanged.'
    });
    // No more pictures, no more progress, the edition captured before exactly as it was, and the build removed.
    expect(asked.length).toBe(2);
    expect(sent.map((p) => (p as { phase: string }).phase)).toEqual(['build', 'capture', 'capture']);
    expect(filesIn(join(dir, REVIEWS_DIR))).toEqual(kept);
    expect((await c.reviewEditions()).map((m) => m.editionId)).toEqual([earlier.ok && earlier.edition.editionId]);
    expect(stagingLeft()).toEqual([]);
    // Stopping with nothing being captured does nothing, and the next capture is whole.
    c.stopReviewCapture('capture-2');
    c.reviewShoot = fakeShooter().shoot;
    expect(await c.captureReviewEdition({ routes: ['/'] })).toMatchObject({ ok: true, message: 'Captured 2 pictures.' });
    expect((await c.reviewEditions()).length).toBe(2);
  });

  it('captures for the AI request running only, through every export check but the wait for that request, and stops with it (#1984)', async () => {
    const { c, dir } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    let running: string | null = 'run_a';
    c.aiBusy = () => running !== null;
    c.aiRunId = () => running;
    // Asked by hand, or for another request, it waits for the AI as an export does.
    expect(await c.captureReviewEdition({ routes: ['/'] })).toEqual({ ok: false, message: 'Wait for the AI to finish before exporting.' });
    expect(await c.captureReviewEdition({ routes: ['/'] }, { runId: 'run_b', signal: new AbortController().signal })).toEqual({
      ok: false,
      message: 'The AI request that asked for the review edition has ended.'
    });
    expect(await c.stageReviewBuild(join(temp('out'), 'review'))).toMatchObject({
      ok: false,
      message: 'Wait for the AI to finish before exporting.'
    });
    // Nor does History move under it: a notification's Undo waits too.
    expect(await c.undoEntry('any', c.snapshot()!.workspaceKey)).toMatchObject({ ok: false, error: { code: 'BUSY' } });
    // For the request running, the build and its snapshot under the project's lock go ahead.
    const r = await c.captureReviewEdition({ routes: ['/', '/about/'] }, { runId: 'run_a', signal: new AbortController().signal });
    expect(r).toMatchObject({ ok: true, message: 'Captured 4 pictures.' });
    // A stopped request captures nothing, and Stop part way through keeps nothing of it.
    const stopped = new AbortController();
    stopped.abort();
    expect(await c.captureReviewEdition({ routes: ['/'] }, { runId: 'run_a', signal: stopped.signal })).toMatchObject({
      ok: false,
      stopped: true
    });
    let release!: () => void;
    const held = new Promise<void>((res) => (release = res));
    const { shoot, asked } = fakeShooter({ hold: held, holdAt: 1 });
    c.reviewShoot = shoot;
    const stop = new AbortController();
    const capturing = c.captureReviewEdition({ routes: ['/', '/about/'] }, { runId: 'run_a', signal: stop.signal });
    await vi.waitFor(() => expect(asked.length).toBe(1), { timeout: 10000 });
    stop.abort();
    release();
    expect(await capturing).toEqual({
      ok: false,
      stopped: true,
      message: 'The capture was stopped. No edition was kept; the editions captured before are unchanged.'
    });
    expect(asked.length).toBe(1);
    expect((await c.reviewEditions()).map((m) => m.editionId)).toEqual([r.ok && r.edition.editionId]);
    expect(filesIn(join(dir, REVIEWS_DIR)).filter((f) => f.endsWith('manifest.json'))).toHaveLength(1);
    // Once that request has ended, its word captures nothing more.
    running = null;
    c.aiBusy = () => true;
    expect(await c.captureReviewEdition({ routes: ['/'] }, { runId: 'run_a', signal: new AbortController().signal })).toEqual({
      ok: false,
      message: 'The AI request that asked for the review edition has ended.'
    });
  });

  it('builds nothing when stopped before the website build begins (#1413)', async () => {
    const { c, dir } = await bookshop();
    const { shoot, asked } = fakeShooter();
    c.reviewShoot = shoot;
    const capturing = c.captureReviewEdition({ routes: ['/'], id: 'early' });
    c.stopReviewCapture('early');
    expect(await capturing).toMatchObject({ ok: false, stopped: true });
    expect(env.builds).toBe(0);
    expect(asked).toEqual([]);
    expect(await listReviewEditions(dir)).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('launches no website build once stopped while the build is being prepared (#1413)', async () => {
    const { c, dir } = await bookshop();
    const { shoot, asked } = fakeShooter();
    c.reviewShoot = shoot;
    // Stopped as the build's tools are looked at, the last step before the build itself.
    const ready = partOf<{ toolsUnready: (s: unknown) => Promise<string | null> }>(c, 'tools').toolsUnready.bind(partOf(c, 'tools'));
    partOf<{ toolsUnready: (s: unknown) => Promise<string | null> }>(c, 'tools').toolsUnready = async (s) => {
      c.stopReviewCapture('late');
      return ready(s);
    };
    expect(await c.captureReviewEdition({ routes: ['/'], id: 'late' })).toMatchObject({ ok: false, stopped: true });
    expect(env.builds).toBe(0);
    expect(asked).toEqual([]);
    expect(await listReviewEditions(dir)).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('stops the website build under way when stopped while it builds, rather than waiting for it (#1891)', async () => {
    const { c, dir } = await bookshop();
    const { shoot, asked } = fakeShooter();
    c.reviewShoot = shoot;
    let stoppedWhileBuilding: boolean | undefined;
    // Stopped as the build runs; a build that is not stopped by it would run on to its end.
    env.duringBuild = async (signal) => {
      c.stopReviewCapture('building');
      stoppedWhileBuilding = signal?.aborted;
    };
    expect(await c.captureReviewEdition({ routes: ['/'], id: 'building' })).toMatchObject({ ok: false, stopped: true });
    expect(env.builds).toBe(1);
    expect(stoppedWhileBuilding).toBe(true);
    expect(asked).toEqual([]);
    expect(await listReviewEditions(dir)).toEqual([]);
    expect(stagingLeft()).toEqual([]);
  });

  it('says how far the capture has got: the build, each picture with those tried so far, then keeping it (#1413)', async () => {
    const { c, dir } = await bookshop();
    c.reviewShoot = fakeShooter({ unavailable: { '/': [390] } }).shoot;
    const sent: unknown[] = [];
    // Keeping it is said before the edition is in place.
    let keptWhenSaving: string[] | null = null;
    c.send = (channel: string, payload: unknown) => {
      if (channel !== 'review:progress') return;
      sent.push(payload);
      if ((payload as { phase: string }).phase === 'saving') keptWhenSaving = filesIn(join(dir, REVIEWS_DIR));
    };
    const r = await c.captureReviewEdition({ routes: ['/', '/about/'], id: 'capture-1' });
    expect(r.ok).toBe(true);
    const title = (route: string) => (r.ok ? r.edition.routes.find((p) => p.route === route)!.title : '');
    expect(sent).toEqual([
      { id: 'capture-1', phase: 'build' },
      // Each picture tried and not taken is named by its place in the capture (#5931): Home at Phone here.
      { id: 'capture-1', phase: 'capture', done: 0, total: 4, missed: [], route: '/', title: title('/'), label: 'Desktop' },
      { id: 'capture-1', phase: 'capture', done: 1, total: 4, missed: [], route: '/', title: title('/'), label: 'Phone' },
      { id: 'capture-1', phase: 'capture', done: 2, total: 4, missed: [1], route: '/about/', title: title('/about/'), label: 'Desktop' },
      { id: 'capture-1', phase: 'capture', done: 3, total: 4, missed: [1], route: '/about/', title: title('/about/'), label: 'Phone' },
      { id: 'capture-1', phase: 'saving', done: 4, total: 4, missed: [1] }
    ]);
    expect(keptWhenSaving).toEqual([]);
  });

  it('says why when the build cannot be staged, rather than failing', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    // The app's own folder cannot hold the staging folder (a file is in its place).
    writeFileSync(join(env.userData, 'build-staging'), 'not a folder');
    const r = await c.captureReviewEdition({ routes: ['/'] });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/^The review edition could not be saved: /);
    // Nothing is held up by it.
    rmSync(join(env.userData, 'build-staging'));
    expect((await c.captureReviewEdition({ routes: ['/'] })).ok).toBe(true);
  });

  it('captures one edition at a time', async () => {
    const { c } = await bookshop();
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { shoot, seen } = fakeShooter({ hold: held, holdAt: 1 });
    c.reviewShoot = shoot;
    const first = c.captureReviewEdition({ routes: ['/'] });
    await vi.waitFor(() => expect(seen.length).toBe(1), { timeout: 10000 });
    expect(await c.captureReviewEdition({ routes: ['/'] })).toEqual({
      ok: false,
      message: 'A review edition is already being captured. Wait for it to finish.'
    });
    release();
    expect((await first).ok).toBe(true);
    expect((await c.captureReviewEdition({ routes: ['/'] })).ok).toBe(true);
    expect((await c.reviewEditions()).length).toBe(2);
  });
});

describe('capturing a draft page (#1848)', () => {
  it('shows a draft the author chose in the review alone, labelled a draft, and leaves it a draft everywhere else', async () => {
    const { c, dir } = await bookshop({ base: '/client' });
    const { shoot, seen } = fakeShooter();
    c.reviewShoot = shoot;
    const records = recordFiles(dir);
    const r = await c.captureReviewEdition({ routes: ['/', '/secret-plans/'], drafts: ['pg_draft'] });
    expect(r).toMatchObject({ ok: true, message: 'Captured 4 pictures.' });
    if (!r.ok) return;
    // A draft is recorded by its page's ID, so a later round reuses that draft and no other (#5931).
    expect(r.edition.routes).toEqual([
      { route: '/', title: 'Home' },
      { route: '/secret-plans/', title: 'Secret plans', draft: true, pageId: 'pg_draft' }
    ]);
    // The draft was served as a page of its own, not the not-found page.
    expect(seen.map((x) => [new URL(x.url).pathname, x.status])).toEqual([
      ['/client/', 200],
      ['/client/', 200],
      ['/client/secret-plans/', 200],
      ['/client/secret-plans/', 200]
    ]);
    expect(seen[2].body).not.toBe(seen[0].body);
    // The label is part of what the edition holds: its digest covers it, and its manifest says it when read again.
    expect(r.edition.contentDigest).toBe(sha(reviewDigestInput(r.edition)));
    expect(sha(reviewDigestInput({ ...r.edition, routes: r.edition.routes.map(({ route, title }) => ({ route, title })) }))).not.toBe(
      r.edition.contentDigest
    );
    expect(await c.reviewEditions()).toEqual([r.edition]);
    // Capturing it published nothing: the page is still a draft, the records are as they were, and the website's build
    // (a review's without the draft chosen) has no page at its address.
    expect(c.snapshot()!.state.pages.pg_draft.draft).toBe(true);
    expect(recordFiles(dir)).toEqual(records);
    const next = join(temp('out'), 'review');
    const built = await c.stageReviewBuild(next);
    expect(built.ok && built.pages?.map((p) => p.route)).not.toContain('/secret-plans/');
    expect(existsSync(join(next, 'secret-plans/index.html'))).toBe(false);
    expect(readFileSync(join(next, 'sitemap.xml'), 'utf8')).not.toContain('secret-plans');
  });

  it('captures a draft only when asked for by its page, at its address', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    const changed = { ok: false, message: 'The pages to capture changed. Check them, then capture again.' };
    // Asked for by its address alone, a draft is not a page of the website.
    expect(await c.captureReviewEdition({ routes: ['/secret-plans/'] })).toEqual({
      ok: false,
      message: 'The website has no page at /secret-plans/ to capture.'
    });
    // A draft asked for is one of the pages asked for, and a page there is.
    expect(await c.captureReviewEdition({ routes: ['/'], drafts: ['pg_draft'] })).toEqual(changed);
    expect(await c.captureReviewEdition({ routes: ['/secret-plans/'], drafts: ['pg_gone'] })).toEqual(changed);
    expect(await c.captureReviewEdition({ routes: ['/secret-plans/'], drafts: [42] })).toEqual({
      ok: false,
      message: 'Each draft must be given by its page’s ID.'
    });
    expect(env.builds).toBe(0);
    // A draft published since it was chosen is captured as the published page it is.
    expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_draft', draft: false }] })).ok).toBe(true);
    const r = await c.captureReviewEdition({ routes: ['/secret-plans/'], drafts: ['pg_draft'] });
    expect(r.ok && r.edition.routes).toEqual([{ route: '/secret-plans/', title: 'Secret plans' }]);
  });

  it('refuses a draft published or kept back again while the build is prepared, rather than label it wrongly', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    // Published after the capture was asked for, before its snapshot is taken.
    const ctl = (c as unknown as { exports: { snapshotSource: (...args: unknown[]) => Promise<unknown> } }).exports;
    const sitting = ctl.snapshotSource.bind(ctl);
    let once = true;
    ctl.snapshotSource = async (...args: unknown[]) => {
      if (once) {
        once = false;
        expect((await c.apply({ operations: [{ type: 'page.update', pageId: 'pg_draft', draft: false }] })).ok).toBe(true);
      }
      return sitting(...args);
    };
    expect(await c.captureReviewEdition({ routes: ['/secret-plans/'], drafts: ['pg_draft'] })).toEqual({
      ok: false,
      message: 'The pages to capture changed. Check them, then capture again.'
    });
    expect(await c.reviewEditions()).toEqual([]);
  });

  it('refuses two drafts that swapped addresses while the build is prepared, rather than capture each under the other', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    expect(
      (
        await c.apply({
          operations: [
            { type: 'page.create', pageId: 'pg_other', title: 'Other plans' },
            { type: 'page.update', pageId: 'pg_other', draft: true }
          ]
        })
      ).ok
    ).toBe(true);
    const ctl = (c as unknown as { exports: { snapshotSource: (...args: unknown[]) => Promise<unknown> } }).exports;
    const sitting = ctl.snapshotSource.bind(ctl);
    let once = true;
    ctl.snapshotSource = async (...args: unknown[]) => {
      if (once) {
        once = false;
        const ops = [
          { type: 'page.update' as const, pageId: 'pg_draft', route: '/swap/' },
          { type: 'page.update' as const, pageId: 'pg_other', route: '/secret-plans/' },
          { type: 'page.update' as const, pageId: 'pg_draft', route: '/other-plans/' }
        ];
        for (const op of ops) expect((await c.apply({ operations: [op] })).ok).toBe(true);
      }
      return sitting(...args);
    };
    expect(await c.captureReviewEdition({ routes: ['/secret-plans/', '/other-plans/'], drafts: ['pg_draft', 'pg_other'] })).toEqual({
      ok: false,
      message: 'The pages to capture changed. Check them, then capture again.'
    });
    expect(await c.reviewEditions()).toEqual([]);
    // Asked for again where they are now, both are captured, each under its own title.
    const r = await c.captureReviewEdition({ routes: ['/secret-plans/', '/other-plans/'], drafts: ['pg_other', 'pg_draft'] });
    expect(r.ok && r.edition.routes).toEqual([
      { route: '/secret-plans/', title: 'Other plans', draft: true, pageId: 'pg_other' },
      { route: '/other-plans/', title: 'Secret plans', draft: true, pageId: 'pg_draft' }
    ]);
  });

  it('says the pages changed, not that a link leads to a draft, when a linked draft moves while the build is prepared', async () => {
    const { c } = await bookshop({ aboutDraft: true });
    c.reviewShoot = fakeShooter().shoot;
    const about = Object.values(c.snapshot()!.state.pages).find((p) => p.route === '/about/')!.id;
    const ctl = (c as unknown as { exports: { snapshotSource: (...args: unknown[]) => Promise<unknown> } }).exports;
    const sitting = ctl.snapshotSource.bind(ctl);
    let once = true;
    ctl.snapshotSource = async (...args: unknown[]) => {
      if (once) {
        once = false;
        expect((await c.apply({ operations: [{ type: 'page.update', pageId: about, route: '/about-us/' }] })).ok).toBe(true);
      }
      return sitting(...args);
    };
    expect(await c.captureReviewEdition({ routes: ['/', '/about/'], drafts: [about] })).toEqual({
      ok: false,
      message: 'The pages to capture changed. Check them, then capture again.'
    });
  });

  it('builds the review with the links to a chosen draft leading there, and stops over a link to a draft not chosen', async () => {
    const { c } = await bookshop({ aboutDraft: true });
    c.reviewShoot = fakeShooter().shoot;
    const about = Object.values(c.snapshot()!.state.pages).find((p) => p.route === '/about/')!.id;
    const stopped = await c.captureReviewEdition({ routes: ['/'] });
    expect(stopped.ok).toBe(false);
    expect(!stopped.ok && stopped.message).toMatch(/links on published pages go to About, a draft the website leaves out/);
    const r = await c.captureReviewEdition({ routes: ['/', '/about/'], drafts: [about] });
    expect(r.ok && r.edition.routes).toEqual([
      { route: '/', title: 'Home' },
      { route: '/about/', title: 'About', draft: true, pageId: about }
    ]);
  });
});

describe('capturing a draft collection entry (#2327)', () => {
  const changed = { ok: false, message: 'The pages to capture changed. Check them, then capture again.' };

  /** The bookshop with a published post whose text links to a draft one, as an import leaves it. */
  async function blog() {
    const made = await bookshop({ base: '/client' });
    const r = await made.c.apply({
      operations: [
        { type: 'collection.create', collectionId: 'posts' },
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_next',
          title: 'Summer hours',
          publishedAt: '2026-12-01',
          body: ['Soon.']
        },
        {
          type: 'entry.create',
          collectionId: 'posts',
          entryId: 'en_opening',
          title: 'Opening day',
          publishedAt: '2026-11-01',
          draft: false,
          body: ['See [summer hours](/blog/summer-hours/).']
        }
      ]
    });
    expect(r).toMatchObject({ ok: true });
    made.c.reviewShoot = fakeShooter().shoot;
    return made;
  }

  /** Make a change after the capture is asked for, before its snapshot is taken. */
  function beforeSnapshot(c: InstanceType<typeof Controller>, change: () => Promise<unknown>) {
    const ctl = (c as unknown as { exports: { snapshotSource: (...args: unknown[]) => Promise<unknown> } }).exports;
    const sitting = ctl.snapshotSource.bind(ctl);
    let once = true;
    ctl.snapshotSource = async (...args: unknown[]) => {
      if (once) {
        once = false;
        await change();
      }
      return sitting(...args);
    };
  }

  it('stops over a link to a draft entry left out, and shows a chosen one in the review alone, labelled a draft', async () => {
    const { c, dir } = await blog();
    const { shoot, seen } = fakeShooter();
    c.reviewShoot = shoot;
    const records = recordFiles(dir);
    const stopped = await c.captureReviewEdition({ routes: ['/blog/opening-day/'] });
    expect(!stopped.ok && stopped.message).toMatch(/A published entry links to Summer hours, which is a draft/);
    seen.length = 0;
    const r = await c.captureReviewEdition({ routes: ['/blog/opening-day/', '/blog/summer-hours/'], draftEntries: ['en_next'] });
    expect(r).toMatchObject({ ok: true, message: 'Captured 4 pictures.' });
    if (!r.ok) return;
    expect(r.edition.routes).toEqual([
      { route: '/blog/opening-day/', title: 'Opening day' },
      { route: '/blog/summer-hours/', title: 'Summer hours', draft: true, entryId: 'en_next' }
    ]);
    expect(seen.map((x) => [new URL(x.url).pathname, x.status])).toEqual([
      ['/client/blog/opening-day/', 200],
      ['/client/blog/opening-day/', 200],
      ['/client/blog/summer-hours/', 200],
      ['/client/blog/summer-hours/', 200]
    ]);
    // Nothing was published: the entry is a draft still, the records are as they were, and a build without it chosen
    // has no page of it.
    expect(c.snapshot()!.state.collections.posts.entries.en_next.draft).toBe(true);
    expect(recordFiles(dir)).toEqual(records);
    expect(
      (await c.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_opening', body: ['Open.'] }] })).ok
    ).toBe(true);
    const next = join(temp('out'), 'review');
    const built = await c.stageReviewBuild(next);
    expect(built).toMatchObject({ ok: true });
    expect(built.ok && built.pages?.map((p) => p.route)).not.toContain('/blog/summer-hours/');
    expect(existsSync(join(next, 'blog/summer-hours/index.html'))).toBe(false);
  });

  it('shows a draft page and several draft entries together, and none of them when one has moved before the snapshot', async () => {
    const { c } = await blog();
    expect(
      (
        await c.apply({
          operations: [
            { type: 'entry.create', collectionId: 'posts', entryId: 'en_later', title: 'Winter hours', publishedAt: '2026-12-02' }
          ]
        })
      ).ok
    ).toBe(true);
    const asked = {
      routes: ['/secret-plans/', '/blog/summer-hours/', '/blog/winter-hours/'],
      drafts: ['pg_draft'],
      draftEntries: ['en_next', 'en_later']
    };
    const r = await c.captureReviewEdition(asked);
    expect(r.ok && r.edition.routes.map((p) => [p.route, p.draft])).toEqual(asked.routes.map((route) => [route, true]));
    const builds = env.builds;
    beforeSnapshot(c, async () =>
      expect(
        (await c.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_later', slug: 'spring-hours' }] })).ok
      ).toBe(true)
    );
    expect(await c.captureReviewEdition(asked)).toEqual(changed);
    expect(env.builds).toBe(builds);
  });

  it('captures a draft entry published before it was asked for as the published page it is', async () => {
    const { c } = await blog();
    expect((await c.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_next', draft: false }] })).ok).toBe(
      true
    );
    const r = await c.captureReviewEdition({ routes: ['/blog/summer-hours/'], draftEntries: ['en_next'] });
    expect(r.ok && r.edition.routes).toEqual([{ route: '/blog/summer-hours/', title: 'Summer hours' }]);
  });

  it('captures a draft entry only when asked for by its ID, at its address', async () => {
    const { c } = await blog();
    expect(await c.captureReviewEdition({ routes: ['/blog/summer-hours/'] })).toEqual({
      ok: false,
      message: 'The website has no page at /blog/summer-hours/ to capture.'
    });
    expect(await c.captureReviewEdition({ routes: ['/'], draftEntries: ['en_next'] })).toEqual(changed);
    expect(await c.captureReviewEdition({ routes: ['/blog/summer-hours/'], draftEntries: ['en_gone'] })).toEqual(changed);
    // An entry's ID asked for as a page's is no page.
    expect(await c.captureReviewEdition({ routes: ['/blog/summer-hours/'], drafts: ['en_next'] })).toEqual(changed);
    expect(await c.captureReviewEdition({ routes: ['/blog/summer-hours/'], draftEntries: [42] })).toEqual({
      ok: false,
      message: 'Each draft entry must be given by its ID.'
    });
    expect(env.builds).toBe(0);
  });

  it.each([
    ['published', { draft: false }],
    ['moved', { slug: 'winter-hours' }]
  ])('refuses a draft entry %s while the build is prepared', async (_how, fields) => {
    const { c } = await blog();
    beforeSnapshot(c, async () =>
      expect((await c.apply({ operations: [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_next', ...fields }] })).ok).toBe(
        true
      )
    );
    expect(await c.captureReviewEdition({ routes: ['/blog/summer-hours/'], draftEntries: ['en_next'] })).toEqual(changed);
    expect(env.builds).toBe(0);
    expect(await c.reviewEditions()).toEqual([]);
  });
});

describe('writing a review edition', () => {
  /** A tiny website folder, served as the review server serves it. */
  async function site(pages: Record<string, string>) {
    const root = temp('site');
    for (const [rel, html] of Object.entries(pages)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), html);
    }
    const previews = new StaticPreviews();
    const server = await previews.serve(root, '');
    return { root, server, stop: () => previews.stopAll() };
  }

  const write = async (
    s: { root: string; server: string },
    project: string,
    at: Date,
    extra: Partial<Parameters<typeof writeReviewEdition>[0]> = {}
  ) =>
    writeReviewEdition({
      projectDir: project,
      site: s.root,
      server: s.server,
      siteName: 'Bookshop',
      basePath: '',
      revision: 3,
      pages: [
        { route: '/', title: 'Home' },
        { route: '/über/', title: 'Über uns' }
      ],
      widths: [{ label: 'Desktop', width: 1440 }],
      shoot: fakeShooter().shoot,
      work: temp('work'),
      now: () => at,
      ...extra
    });

  it('gives the same content digest to the same pictures of the same build, and another to any change', async () => {
    const s = await site({ 'index.html': '<h1>Home</h1>', 'über/index.html': '<h1>Über</h1>' });
    try {
      const project = temp('project');
      const a = await write(s, project, new Date('2026-11-27T10:00:00.000Z'));
      const b = await write(s, project, new Date('2026-11-27T11:00:00.000Z'));
      // Two editions, each of its own, saying the same: the address the server had is not part of what they hold.
      expect(a.manifest.editionId).not.toBe(b.manifest.editionId);
      expect(a.manifest.contentDigest).toBe(b.manifest.contentDigest);
      expect(a.manifest.siteDigest).toBe(await reviewSiteDigest(s.root));
      // A route of any characters is pictured under a plain file name, and was opened at its escaped address.
      expect(a.manifest.captures.map((c) => c.status === 'captured' && c.file)).toEqual(['images/001-1440.png', 'images/002-1440.png']);
      expect(readFileSync(join(a.dir, 'images/002-1440.png')).subarray(24).toString()).toBe('1440:<h1>Über</h1>');
      // Newest first.
      expect((await listReviewEditions(project)).map((m) => m.editionId)).toEqual([b.manifest.editionId, a.manifest.editionId]);
      // One byte of the website changed: another site, and another edition.
      writeFileSync(join(s.root, 'index.html'), '<h1>Home!</h1>');
      const c = await write(s, project, new Date('2026-11-27T12:00:00.000Z'));
      expect(c.manifest.siteDigest).not.toBe(a.manifest.siteDigest);
      expect(c.manifest.contentDigest).not.toBe(a.manifest.contentDigest);
      // The same build pictured differently: another edition of the same site.
      const e = await write(s, project, new Date('2026-11-27T12:30:00.000Z'), { shoot: fakeShooter({ mark: '!' }).shoot });
      expect(e.manifest.siteDigest).toBe(c.manifest.siteDigest);
      expect(e.manifest.contentDigest).not.toBe(c.manifest.contentDigest);
      // The same pictures with other words read from them (#1863): another edition.
      const w = await write(s, project, new Date('2026-11-27T12:45:00.000Z'), { shoot: fakeShooter({ words: 'Other words' }).shoot });
      expect(w.manifest.contentDigest).not.toBe(c.manifest.contentDigest);
      const cut = await write(s, project, new Date('2026-11-27T12:50:00.000Z'), { shoot: fakeShooter({ complete: false }).shoot });
      expect(cut.manifest.contentDigest).not.toBe(c.manifest.contentDigest);
      // A page whose text could not be read keeps its picture, with no text file.
      const unread = await write(s, project, new Date('2026-11-27T12:55:00.000Z'), {
        shoot: async (url, width) => ({ ...((await fakeShooter().shoot(url, width)) as Extract<ReviewShot, { ok: true }>), copy: null })
      });
      expect(unread.manifest.captures.map((x) => x.status === 'captured' && x.copy)).toEqual([null, null]);
      expect(filesIn(unread.dir)).toEqual(['images/001-1440.png', 'images/002-1440.png', 'manifest.json']);
      expect(unread.manifest.contentDigest).not.toBe(c.manifest.contentDigest);
      // A title changed, with the same pictures: another edition.
      const d = await write(s, project, new Date('2026-11-27T13:00:00.000Z'), {
        pages: [
          { route: '/', title: 'Start' },
          { route: '/über/', title: 'Über uns' }
        ]
      });
      expect(d.manifest.contentDigest).not.toBe(c.manifest.contentDigest);
    } finally {
      s.stop();
    }
  });

  it('puts nothing in place when it is called off at the last moment, and lists only whole editions', async () => {
    const s = await site({ 'index.html': '<h1>Home</h1>', 'über/index.html': '<h1>Über</h1>' });
    try {
      const project = temp('project');
      await expect(
        write(s, project, new Date(), {
          beforeCommit: () => {
            throw new Error('closed');
          }
        })
      ).rejects.toThrow('closed');
      expect(readdirSync(join(project, REVIEWS_DIR))).toEqual([]);
      // Folders that are not editions, and an edition folder without a manifest, are not listed.
      const kept = await write(s, project, new Date());
      const whole = readFileSync(join(kept.dir, 'manifest.json'), 'utf8');
      // A folder not named as an edition is not one, whatever it holds.
      mkdirSync(join(project, REVIEWS_DIR, 'notes'));
      writeFileSync(join(project, REVIEWS_DIR, 'notes', 'manifest.json'), whole.replace(kept.manifest.editionId, 'notes'));
      // Nor is a manifest that names its edition and says nothing else.
      const bare = '2026-11-27T10-00-00Z-0badc0de';
      mkdirSync(join(project, REVIEWS_DIR, bare));
      writeFileSync(join(project, REVIEWS_DIR, bare, 'manifest.json'), JSON.stringify({ editionId: bare }));
      // Nor a link to an edition kept elsewhere.
      const elsewhere = temp('elsewhere');
      const linked = '2026-11-27T09-00-00Z-1badc0de';
      writeFileSync(join(elsewhere, 'manifest.json'), whole.split(kept.manifest.editionId).join(linked));
      symlinkSync(elsewhere, join(project, REVIEWS_DIR, linked));
      // Nor a manifest missing one of its pages' pictures.
      const short = '2026-11-27T08-00-00Z-2badc0de';
      const m = JSON.parse(whole) as Manifest;
      mkdirSync(join(project, REVIEWS_DIR, short));
      writeFileSync(
        join(project, REVIEWS_DIR, short, 'manifest.json'),
        JSON.stringify({ ...m, editionId: short, captures: m.captures.slice(1) })
      );
      // An edition of a thousand pages and more names its later pictures with more digits, and is listed all the same.
      const many = '2026-11-27T07-00-00Z-3badc0de';
      mkdirSync(join(project, REVIEWS_DIR, many));
      writeFileSync(
        join(project, REVIEWS_DIR, many, 'manifest.json'),
        JSON.stringify({
          ...m,
          editionId: many,
          captures: m.captures.map((c, i) =>
            i === 1 && c.status === 'captured'
              ? { ...c, file: 'images/1000-1440.png', copy: c.copy && { ...c.copy, file: 'text/1000-1440.json' } }
              : c
          )
        })
      );
      expect((await listReviewEditions(project)).map((e: Manifest) => e.editionId)).toEqual([kept.manifest.editionId, many]);
    } finally {
      s.stop();
    }
  });
});

describe('saving a review edition as its offline sheet (#1134)', () => {
  /** The bookshop with one edition of its home and about pages, the about page unavailable on a phone. */
  async function captured() {
    const b = await bookshop();
    b.c.reviewShoot = fakeShooter({ unavailable: { '/about/': [390] } }).shoot;
    const r = await b.c.captureReviewEdition({ routes: ['/', '/about/'] });
    if (!r.ok) throw new Error(r.message);
    return { ...b, edition: r.edition, path: r.path };
  }

  it('writes one HTML file with every picture, title, width and the edition ID, where the chooser says, and can show it', async () => {
    const { c, dir, edition, path } = await captured();
    const out = temp('out');
    env.documents = out;
    env.saveAs = join(out, 'for the client.html');
    const records = recordFiles(dir);
    const r = await c.exportReviewSheet(edition.editionId);
    expect(r).toEqual({ ok: true, path: env.saveAs, message: 'Saved the review pages as one file.' });
    // Offered in Documents under the site's and the edition's names.
    expect(env.saveDialogs).toEqual([
      expect.objectContaining({
        defaultPath: join(out, `bookshop-review-${edition.editionId}.html`),
        filters: [{ name: 'Web page', extensions: ['html'] }]
      })
    ]);
    expect(readdirSync(out)).toEqual(['for the client.html']);
    const html = readFileSync(env.saveAs, 'utf8');
    expect(html).toContain(`<meta name="siteorigin-review-edition" content="${edition.editionId}">`);
    expect(html).toContain('<h1>Bookshop</h1>');
    for (const [i, title] of ['Home', 'About'].entries()) expect(html).toContain(`<h2 id="page-${i + 1}-title">${title}</h2>`);
    expect(html).toContain('<strong>Desktop</strong> <span>1440&#160;px wide</span>');
    expect(html).toContain('<strong>Phone</strong> <span>390&#160;px wide</span>');
    // Each captured picture's own bytes, and the one that could not be taken said as such.
    for (const cap of edition.captures.filter((x) => x.status === 'captured'))
      expect(html).toContain(`data:image/png;base64,${readFileSync(join(path, cap.file)).toString('base64')}`);
    expect(html.match(/data:image\/png;base64,/g)).toHaveLength(3);
    expect(html).toContain('Not pictured. A font did not load.');
    // Each page's words beside its pictures, as text (#1863).
    expect(html).toContain('<h3 id="copy-1">Text of Home</h3><p class="copy-from">As shown at Desktop (1440&#160;px)</p>');
    expect(html).toContain('<div class="copy-body"><h4>Page /</h4><p>Words at 1440</p>');
    expect(html).toContain('<h3 id="copy-2">Text of About</h3><p class="copy-from">As shown at Desktop (1440&#160;px)</p>');
    expect(html).toContain('<div class="copy-body"><h4>Page /about/</h4><p>Words at 1440</p>');
    expect(html).toContain('Links, menus and forms in the pictures work only in a live preview of the website.');
    // The project is only read.
    expect(recordFiles(dir)).toEqual(records);
    // The saved file can be shown in its folder, as an export's can.
    c.revealInFinder(env.saveAs);
    await vi.waitFor(() => expect(env.revealed).toEqual([realpathSync(env.saveAs!)]));
  });

  it('adds .html to a name typed without it, never replacing a file of that name the chooser did not ask about', async () => {
    const { c, edition } = await captured();
    const out = temp('out');
    writeFileSync(join(out, 'client.html'), 'kept');
    writeFileSync(join(out, 'client-2.html'), 'kept too');
    // A link to nothing is a name taken all the same.
    symlinkSync(join(out, 'nowhere'), join(out, 'client-3.html'));
    env.saveAs = join(out, 'client');
    const r = await c.exportReviewSheet(edition.editionId);
    expect(r).toMatchObject({ ok: true, path: join(out, 'client-4.html') });
    expect(readFileSync(join(out, 'client.html'), 'utf8')).toBe('kept');
    expect(readFileSync(join(out, 'client-2.html'), 'utf8')).toBe('kept too');
    expect(existsSync(join(out, 'nowhere'))).toBe(false);
    expect(readFileSync(join(out, 'client-4.html'), 'utf8')).toContain(edition.editionId);
    // The name ".html" was added to: typed with it, the chooser's own answer (it asked before replacing) is used as is.
    env.saveAs = join(out, 'client.html');
    expect(await c.exportReviewSheet(edition.editionId)).toMatchObject({ ok: true, path: join(out, 'client.html') });
    expect(readFileSync(join(out, 'client.html'), 'utf8')).toContain(edition.editionId);
  });

  it('never puts a sheet over a file that appeared under the name it chose, and puts nothing in place once the project is gone', async () => {
    const out = temp('out');
    const sheet = async function* () {
      yield '<!doctype html>';
    };
    writeFileSync(join(out, 'taken.html'), 'arrived meanwhile');
    expect(await writeReviewSheet(join(out, 'taken.html'), sheet(), { fresh: true, stillOpen: () => true })).toBe('taken');
    expect(readFileSync(join(out, 'taken.html'), 'utf8')).toBe('arrived meanwhile');
    writeFileSync(join(out, 'confirmed.html'), 'the earlier sheet');
    expect(await writeReviewSheet(join(out, 'confirmed.html'), sheet(), { fresh: false, stillOpen: () => false })).toBe('closed');
    expect(await writeReviewSheet(join(out, 'new.html'), sheet(), { fresh: true, stillOpen: () => false })).toBe('closed');
    expect(readFileSync(join(out, 'confirmed.html'), 'utf8')).toBe('the earlier sheet');
    expect(await writeReviewSheet(join(out, 'confirmed.html'), sheet(), { fresh: false, stillOpen: () => true })).toBe('written');
    expect(readFileSync(join(out, 'confirmed.html'), 'utf8')).toBe('<!doctype html>');
    // No temporary file is left behind.
    expect(readdirSync(out).sort()).toEqual(['confirmed.html', 'taken.html']);
    // A drive that gives no file a second name: the name, still free, is taken by moving the finished file there.
    const link = vi.spyOn(fsp, 'link').mockRejectedValueOnce(Object.assign(new Error('not permitted'), { code: 'EPERM' }));
    try {
      expect(await writeReviewSheet(join(out, 'usb.html'), sheet(), { fresh: true, stillOpen: () => true })).toBe('written');
      expect(link).toHaveBeenCalledTimes(1);
    } finally {
      link.mockRestore();
    }
    expect(readFileSync(join(out, 'usb.html'), 'utf8')).toBe('<!doctype html>');
    expect(readdirSync(out).sort()).toEqual(['confirmed.html', 'taken.html', 'usb.html']);
  });

  it('writes nothing when the chooser is closed, for an edition that is not there, or into the project', async () => {
    const { c, dir, edition } = await captured();
    expect(await c.exportReviewSheet(edition.editionId)).toEqual({ ok: false });
    expect(env.saveDialogs).toHaveLength(1);
    // Asked about before any chooser opens.
    for (const id of ['2026-11-27T10-00-00Z-0badc0de', '../reviews', 42])
      expect(await c.exportReviewSheet(id)).toEqual({ ok: false, message: 'That review edition is no longer in this project.' });
    expect(env.saveDialogs).toHaveLength(1);
    expect(await c.exportReviewSheet(edition.editionId, join(dir, 'sheet.html'))).toEqual({
      ok: false,
      message: 'Choose a location outside the project folder.'
    });
    expect(existsSync(join(dir, 'sheet.html'))).toBe(false);
  });

  it('refuses an edition whose picture changed, went missing or is a link, or whose manifest no longer adds up, and keeps the file it would have replaced', async () => {
    const { c, edition, path } = await captured();
    const out = temp('out');
    const dest = join(out, 'sheet.html');
    writeFileSync(dest, 'the earlier sheet');
    const changed = {
      ok: false,
      message: 'That review edition has changed or lost pictures since it was captured. Capture the pages again.'
    };
    const first = join(path, (edition.captures[0] as { file: string }).file);
    const png = readFileSync(first);
    // A picture with other bytes.
    writeFileSync(first, Buffer.concat([png, Buffer.from('x')]));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    // A picture that is gone.
    rmSync(first);
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    // A link to the right bytes, kept somewhere else.
    const elsewhere = join(temp('elsewhere'), 'picture.png');
    writeFileSync(elsewhere, png);
    symlinkSync(elsewhere, first);
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    rmSync(first);
    writeFileSync(first, png);
    // The images folder a link to a copy of itself.
    const copy = temp('images');
    cpSync(join(path, 'images'), copy, { recursive: true });
    rmSync(join(path, 'images'), { recursive: true });
    symlinkSync(copy, join(path, 'images'));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    rmSync(join(path, 'images'));
    cpSync(copy, join(path, 'images'), { recursive: true });
    // The last picture, with other bytes: every picture is checked, not only the first.
    const last = join(path, (edition.captures.filter((x) => x.status === 'captured').at(-1) as { file: string }).file);
    const lastPng = readFileSync(last);
    writeFileSync(last, Buffer.concat([lastPng, Buffer.from('x')]));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    writeFileSync(last, lastPng);
    // A manifest whose pages, or only the site's name, were changed without its digest.
    const manifest = join(path, 'manifest.json');
    const whole = readFileSync(manifest, 'utf8');
    writeFileSync(manifest, whole.replace('"title": "About"', '"title": "Abort"'));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    writeFileSync(manifest, whole.replace('"siteName": "Bookshop"', '"siteName": "Bookshop Ltd"'));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    writeFileSync(manifest, whole);
    // Only the words read from a page changed, or gone (#1863): the sheet would put other text beside the pictures.
    const words = join(path, (edition.captures.filter((x) => x.status === 'captured').at(-1) as { copy: { file: string } }).copy.file);
    const wordsBytes = readFileSync(words);
    writeFileSync(words, wordsBytes.toString().replace('Words at 1440', 'Other words at 1440'));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    rmSync(words);
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    writeFileSync(words, wordsBytes);
    // Two pictures given one file, with a digest made to match: not an edition at all.
    const m = JSON.parse(whole) as Manifest;
    const twice = {
      ...m,
      captures: m.captures.map((x) =>
        x.status === 'captured'
          ? { ...x, file: (m.captures[0] as { file: string }).file, sha256: (m.captures[0] as { sha256: string }).sha256 }
          : x
      )
    };
    writeFileSync(manifest, JSON.stringify({ ...twice, contentDigest: sha(reviewDigestInput(twice)) }));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual({
      ok: false,
      message: 'That review edition is no longer in this project.'
    });
    writeFileSync(manifest, whole);
    // A picture's text named as another picture's, with a digest made to match: not an edition at all.
    const swapped = {
      ...m,
      captures: m.captures.map((x) => (x.status === 'captured' && x.copy ? { ...x, copy: { ...x.copy, file: 'text/777-1234.json' } } : x))
    };
    writeFileSync(manifest, JSON.stringify({ ...swapped, contentDigest: sha(reviewDigestInput(swapped)) }));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual({
      ok: false,
      message: 'That review edition is no longer in this project.'
    });
    // Words of the right digest that are not text an edition keeps.
    const odd = {
      ...m,
      captures: m.captures.map((x) =>
        x.status === 'captured' && x.copy
          ? { ...x, copy: { ...x.copy, sha256: sha(Buffer.from('{"blocks":[{"type":"text","text":"x","extra":1}],"complete":true}')) } }
          : x
      )
    };
    const oddWords = join(path, (m.captures.find((x) => x.status === 'captured') as { copy: { file: string } }).copy.file);
    const oddBytes = readFileSync(oddWords);
    writeFileSync(oddWords, '{"blocks":[{"type":"text","text":"x","extra":1}],"complete":true}');
    writeFileSync(manifest, JSON.stringify({ ...odd, contentDigest: sha(reviewDigestInput(odd)) }));
    expect(await c.exportReviewSheet(edition.editionId, dest)).toEqual(changed);
    writeFileSync(oddWords, oddBytes);
    writeFileSync(manifest, whole);
    expect(readFileSync(dest, 'utf8')).toBe('the earlier sheet');
    // Put back as it was, it saves.
    expect(await c.exportReviewSheet(edition.editionId, dest)).toMatchObject({ ok: true, path: dest });
  });

  it('writes nothing once the project closes while the chooser is open', async () => {
    const { c, edition } = await captured();
    const out = temp('out');
    env.saveAs = join(out, 'sheet.html');
    let answer!: () => void;
    env.dialogHold = new Promise<void>((r) => (answer = r));
    const closing = c.exportReviewSheet(edition.editionId);
    await vi.waitFor(() => expect(env.saveDialogs).toHaveLength(1));
    await c.close();
    answer();
    expect(await closing).toEqual({ ok: false, message: 'The project was closed before the review pages were saved.' });
    expect(readdirSync(out)).toEqual([]);
  });
});

describe('review rounds and deleting editions (#2138)', () => {
  async function two() {
    const b = await bookshop();
    b.c.reviewShoot = fakeShooter().shoot;
    const capture = async (extra: { round?: unknown; note?: unknown } = {}) => {
      const r = await b.c.captureReviewEdition({ routes: ['/'], ...extra });
      if (!r.ok) throw new Error(r.message);
      return r;
    };
    const first = await capture({
      round: '  Round 1:\n Initial   concept ',
      note: ' Look at the header.  \r\n \r\n\t\r\n\r\nThen the footer. '
    });
    const second = await capture({ round: '   ', note: '' });
    return { ...b, first, second, opening: b.c.snapshot()!.workspaceKey };
  }
  const listed = async (c: InstanceType<typeof Controller>) => (await c.reviewEditions()).map((m) => m.editionId).sort();

  it('keeps the round and note tidied, in the digest, on the sheet and in the file name offered', async () => {
    const { c, first, second } = await two();
    expect(first.edition).toMatchObject({ round: 'Round 1: Initial concept', note: 'Look at the header.\n\nThen the footer.' });
    expect(second.edition).not.toHaveProperty('round');
    expect(second.edition).not.toHaveProperty('note');
    expect((await c.reviewEditions()).find((m) => m.editionId === first.edition.editionId)).toEqual(first.edition);
    // Other words are another edition of the same pictures.
    expect(first.edition.contentDigest).not.toBe(second.edition.contentDigest);
    const out = temp('out');
    env.documents = out;
    env.saveAs = join(out, 'client.html');
    expect(await c.exportReviewSheet(first.edition.editionId)).toMatchObject({ ok: true });
    expect(env.saveDialogs).toEqual([
      expect.objectContaining({ defaultPath: join(out, `bookshop-review-round-1-initial-concept-${first.edition.editionId}.html`) })
    ]);
    const html = readFileSync(env.saveAs, 'utf8');
    expect(html).toContain('Round 1: Initial concept</p>');
    expect(html).toContain('Look at the header.\n\nThen the footer.');
  });

  it.each([
    ['round', 'Initial concept', 'Final sign-off'],
    ['note', 'Look at the header.', 'Approve everything.']
  ])('refuses an edition whose %s was changed since it was captured', async (_what, was, now) => {
    const { c, first } = await two();
    const file = join(first.path, 'manifest.json');
    writeFileSync(file, readFileSync(file, 'utf8').replace(was, now));
    expect(await c.exportReviewSheet(first.edition.editionId, join(temp('out'), 'x.html'))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/changed or lost pictures/)
    });
  });

  it('refuses a round or note too long, or not text, before building anything', async () => {
    const { c } = await bookshop();
    c.reviewShoot = fakeShooter().shoot;
    for (const extra of [{ round: 'r'.repeat(81) }, { note: 'n'.repeat(601) }, { round: 2 }, { note: ['x'] }])
      expect(await c.captureReviewEdition({ routes: ['/'], ...extra })).toMatchObject({ ok: false });
    expect(env.builds).toBe(0);
    expect(await c.reviewEditions()).toEqual([]);
    expect(await c.captureReviewEdition({ routes: ['/'], round: 'r'.repeat(80), note: 'n'.repeat(600) })).toMatchObject({ ok: true });
  });

  it('deletes one edition and its pictures, and clears what an earlier delete could not remove', async () => {
    const { c, dir, first, second, opening } = await two();
    const left = join(dir, REVIEWS_DIR, `.2026-11-27T10-00-00Z-0badc0de.1234abcd.deleted`);
    mkdirSync(left);
    writeFileSync(join(left, 'x.png'), 'x');
    const records = recordFiles(dir);
    // Not a deleted edition's name, so never removed.
    mkdirSync(join(dir, REVIEWS_DIR, '.notes.deleted'));
    expect(await c.deleteReviewEdition(first.edition.editionId, opening)).toEqual({ ok: true, message: 'Deleted the review edition.' });
    expect(readdirSync(join(dir, REVIEWS_DIR)).sort()).toEqual(['.notes.deleted', second.edition.editionId]);
    expect(await listed(c)).toEqual([second.edition.editionId]);
    expect(recordFiles(dir)).toEqual(records);
    expect(await c.deleteReviewEdition(first.edition.editionId, opening)).toEqual({
      ok: false,
      message: 'That review edition is no longer in this project.'
    });
  });

  it('says when a deleted edition’s files cannot be removed yet, and removes them with the next delete', async () => {
    const { c, dir, first, second, opening } = await two();
    const rm = fsp.rm.bind(fsp);
    const held = vi.spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
      if (String(path).endsWith('.deleted')) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      return rm(path, options);
    });
    try {
      expect(await c.deleteReviewEdition(first.edition.editionId, opening)).toEqual({
        ok: true,
        message: `Deleted the review edition. Some of its files could not be removed from ${REVIEWS_DIR} yet.`
      });
    } finally {
      held.mockRestore();
    }
    expect(await listed(c)).toEqual([second.edition.editionId]);
    expect(readdirSync(join(dir, REVIEWS_DIR))).toHaveLength(2);
    expect(await c.deleteReviewEdition(second.edition.editionId, opening)).toEqual({ ok: true, message: 'Deleted the review edition.' });
    expect(readdirSync(join(dir, REVIEWS_DIR))).toEqual([]);
  });

  it('says so too when the reviews folder cannot be read to remove them', async () => {
    const { c, first, opening } = await two();
    const readdir = fsp.readdir.bind(fsp) as typeof fsp.readdir;
    const denied = vi.spyOn(fsp, 'readdir').mockImplementation((async (path: string, options?: never) => {
      if (String(path).endsWith('reviews')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
      return readdir(path, options);
    }) as never);
    try {
      expect(await c.deleteReviewEdition(first.edition.editionId, opening)).toMatchObject({
        ok: true,
        message: expect.stringContaining('could not be removed')
      });
    } finally {
      denied.mockRestore();
    }
  });

  it('removes nothing through a folder swapped for a link once the edition has been moved aside', async () => {
    const { dir, first } = await two();
    const siteorigin = join(dir, '.siteorigin');
    const elsewhere = temp('elsewhere');
    const rename = fsp.rename.bind(fsp);
    const moved = vi.spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      await rename(from, to);
      // The whole of .siteorigin, with the moved edition in it, is taken outside and linked back.
      await rename(siteorigin, join(elsewhere, 'kept'));
      symlinkSync(join(elsewhere, 'kept'), siteorigin);
    });
    try {
      expect(await removeReviewEdition(dir, first.edition.editionId)).toEqual({ held: true });
    } finally {
      moved.mockRestore();
    }
    expect(filesIn(join(elsewhere, 'kept', 'reviews')).filter((f) => f.includes('.deleted/')).length).toBeGreaterThan(0);
    rmSync(siteorigin);
    await rename(join(elsewhere, 'kept'), siteorigin);
  });

  it('reads a note of a very long run of spaces at once', () => {
    expect(reviewRoundWords(undefined, `a${' '.repeat(500_000)}b`)).toEqual({
      error: 'The note to the reviewer can be up to 600 characters.'
    });
  });

  it('moves nothing when the reviews folder is swapped for a link while Windows holds the edition', async () => {
    const { dir, first } = await two();
    const reviews = join(dir, REVIEWS_DIR);
    const elsewhere = temp('elsewhere');
    cpSync(reviews, elsewhere, { recursive: true });
    const kept = filesIn(elsewhere);
    const rename = fsp.rename.bind(fsp);
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const held = vi.spyOn(fsp, 'rename').mockImplementationOnce(async () => {
      await rename(reviews, `${reviews}-was`);
      symlinkSync(elsewhere, reviews);
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
    try {
      await expect(removeReviewEdition(dir, first.edition.editionId)).rejects.toThrow('is not a folder');
    } finally {
      Object.defineProperty(process, 'platform', platform);
      held.mockRestore();
    }
    expect(filesIn(elsewhere)).toEqual(kept);
  });

  it('deletes nothing for another opening, a name that is no edition, or a link in an edition’s place', async () => {
    const { c, dir, first, second, opening } = await two();
    const both = [first.edition.editionId, second.edition.editionId].sort();
    expect(await c.deleteReviewEdition(first.edition.editionId, `${opening}-earlier`)).toMatchObject({ ok: false });
    expect(await c.deleteReviewEdition(first.edition.editionId, undefined)).toMatchObject({ ok: false });
    for (const id of ['..', '../reviews', '', 42])
      expect(await c.deleteReviewEdition(id, opening)).toEqual({ ok: false, message: 'That review edition is no longer in this project.' });
    // A whole edition kept elsewhere, linked in under its own name: neither the link nor what it leads to goes.
    const elsewhere = temp('elsewhere');
    const linked = '2026-11-27T09-00-00Z-1badc0de';
    cpSync(first.path, elsewhere, { recursive: true });
    writeFileSync(
      join(elsewhere, 'manifest.json'),
      readFileSync(join(elsewhere, 'manifest.json'), 'utf8').split(first.edition.editionId).join(linked)
    );
    symlinkSync(elsewhere, join(dir, REVIEWS_DIR, linked));
    const kept = filesIn(elsewhere);
    expect(await c.deleteReviewEdition(linked, opening)).toMatchObject({ ok: false });
    expect(existsSync(join(dir, REVIEWS_DIR, linked))).toBe(true);
    expect(filesIn(elsewhere)).toEqual(kept);
    expect(await listed(c)).toEqual(both);
    await c.close();
    expect(await c.deleteReviewEdition(first.edition.editionId, opening)).toMatchObject({ ok: false });
    expect(existsSync(join(first.path, 'manifest.json'))).toBe(true);
  });
});
