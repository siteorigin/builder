/**
 * A website export opens each built page in a browser before it delivers anything (#1534). A code component whose
 * `$effect` writes the state it reads builds and prerenders like any other, and only in a browser does SvelteKit put
 * the site's error page in place of the page: the export stops there, naming the page, what the browser said and the
 * component, and delivers nothing. The check is the app's (src/main/page-check.ts), run here in a headless Chromium
 * through the controller's `pageCheck`, on a stand-in build whose pages start in the browser as SvelteKit's do.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  cpSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { chromium, type Browser } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => undefined }
}));

const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'))
        .sort()
    : [];

/** What SvelteKit adds once it has hydrated a page and run its first navigation callbacks. */
const STARTED = `const a = document.createElement('div'); a.id = 'svelte-announcer'; document.body.append(a);`;
/** A page whose code component writes what its `$effect` reads: SvelteKit's error hook logs it, then shows the error page. */
const LOOPS = `console.error(new Error('https://svelte.dev/e/effect_update_depth_exceeded')); document.title = 'Error 500'; document.querySelector('main#main').innerHTML = '<section class="so-error"><div class="so-container"><h1>Error 500</h1><p>Internal Error</p></div></section>';`;

// The website build without SvelteKit, as in review-build.test.ts: each page module becomes the HTML file a static host
// serves at its address, its source kept in the page as text. A page that imports a project code component with an
// `$effect` in it fails once its script runs; every other one starts.
vi.mock('../../src/main/runtime/manager', async (original) => ({
  ...(await original<typeof import('../../src/main/runtime/manager')>()),
  // The website tools are set up: the stand-in build needs none.
  dependenciesReady: async () => true,
  buildProject: async (dir: string) => {
    const out = join(dir, 'build');
    if (existsSync(join(dir, 'static'))) cpSync(join(dir, 'static'), out, { recursive: true });
    for (const f of filesIn(join(dir, 'src/routes')).filter((f) => f.endsWith('+page.svelte'))) {
      const html = dirname(f).endsWith('.html') ? join(out, dirname(f)) : join(out, dirname(f), 'index.html');
      mkdirSync(dirname(html), { recursive: true });
      const at = join(dir, 'src/routes', dirname(f));
      const source = readFileSync(join(dir, 'src/routes', f), 'utf8');
      const shown = [...source.matchAll(/^\s*import NotFound from '(\.[^']+\/NotFound\.svelte)';$/gm)].map((m) =>
        readFileSync(join(at, m[1]), 'utf8')
      );
      const code = [...source.matchAll(/from "(\.[^"]*\/lib\/siteorigin\/custom\/[^"]+\.svelte)"/g)].map((m) =>
        readFileSync(resolve(at, m[1]), 'utf8')
      );
      const loops = code.some((c) => c.includes('$effect('));
      const text = [source, ...shown].join('\n').replace(/&/g, '&amp;').replace(/</g, '&lt;');
      writeFileSync(
        html,
        `<!doctype html><html><head><meta charset="utf-8"></head><body><pre hidden>${text}</pre><main id="main"><section><p>Built</p></section></main><script>__sveltekit_1x2y3z = {};</script><script type="module">await new Promise((r) => setTimeout(r, 10)); ${loops ? LOOPS : ''} ${STARTED}</script></body></html>`
      );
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
const { checkBuiltPage } = await import('../../src/main/page-check');
const { reviewPages } = await import('@shared/review-edition');
const { generateProject } = await import('@generator/index');
const { defFile } = await import('@shared/component-paths');
const { publishedState } = await import('@engine/published-state');
const { brokenPagesStop, checkedPage, errorPageDetail, routeCodeComponents, sizesWriters } = await import('../../src/main/export');
type PageCheck = import('../../src/main/page-check').PageCheck;

const LOOP_SOURCE = `<script>\n\tlet { class: className = '' } = $props();\n\tlet count = $state(0);\n\t$effect(() => { count = count + 1; });\n</script>\n\n<section class={className}><p>Loop count {count}</p></section>\n`;
const FIXED_SOURCE = `<script>\n\tlet { class: className = '' } = $props();\n\tlet count = $state(0);\n</script>\n\n<section class={className}><p>Loop count {count}</p></section>\n`;

const browserInstalled = existsSync(chromium.executablePath());
let browser: Browser;
beforeAll(async () => {
  if (browserInstalled) browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

/** The app's check, in a fresh headless page of its own for each, as the app opens a hidden window for each. */
async function inChromium(url: string, signal: AbortSignal): Promise<PageCheck> {
  const context = await browser.newContext();
  try {
    const s = await context.newCDPSession(await context.newPage());
    const listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
    for (const name of [
      'Network.requestWillBeSent',
      'Network.responseReceived',
      'Network.loadingFinished',
      'Network.loadingFailed',
      'Page.loadEventFired',
      'Runtime.consoleAPICalled',
      'Runtime.exceptionThrown'
    ] as const)
      s.on(name, (params: unknown) => listeners.forEach((l) => l(name, params as Record<string, unknown>)));
    return await checkBuiltPage(
      {
        send: (m, p) => s.send(m as never, p as never) as Promise<unknown>,
        listen: (l) => (listeners.add(l), () => void listeners.delete(l))
      },
      url,
      { signal }
    );
  } finally {
    await context.close();
  }
}

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-page-check-${name}-`)));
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

/** A business site with the issue's code component on its Home page, open in a controller whose pages are checked by `check`. */
async function siteWithLoop(
  check: (url: string, signal: AbortSignal) => Promise<PageCheck>,
  opts: { base?: string; source?: string; pages?: string[] } = {}
) {
  const dir = temp('project');
  let state = createStarterState('business', 'Harbour Lane', false);
  if (opts.base) state.site.baseUrl = `https://harbour.example${opts.base}`;
  state = applyOperations(state, [
    { type: 'component.createCode', name: 'Visit counter', source: opts.source ?? LOOP_SOURCE, properties: {} }
  ]).state;
  const defId = Object.values(state.components).find((d) => d.name === 'Visit counter')!.id;
  state = applyOperations(state, [{ type: 'node.insert', owner: { kind: 'page', id: state.site.homePageId }, definitionId: defId }]).state;
  for (const [i, title] of (opts.pages ?? []).entries())
    state = applyOperations(state, [{ type: 'page.create', pageId: `pg_extra${i}`, title }]).state;
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'lifecycle').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()).not.toBeNull());
  const asked: string[] = [];
  c.pageCheck = (url, signal) => (asked.push(url), check(url, signal));
  return { c, dir, defId, asked };
}

describe.skipIf(!browserInstalled)('a website export opens its pages in a browser', () => {
  it('stops for a page that shows the site’s error page once it starts, naming it, the browser’s error and its code component, and delivers nothing', async () => {
    const { c, defId, asked } = await siteWithLoop(inChromium);
    const file = c.snapshot()!.state.components[defId].sourcePath!;
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r.ok).toBe(false);
    expect(r.message).toBe(
      '“Home” (/) shows “Error 500” in place of its content once it opens in a browser, so visitors would see an error page. Fix it, then export again.'
    );
    expect(r.warnings[0]).toBe('The browser reported: Error: https://svelte.dev/e/effect_update_depth_exceeded');
    expect(r.warnings[1]).toBe(
      `It shows one code component, the “Visit counter” component (${file}). Look there first: code that runs only in the browser, such as an $effect, does not run while the site is built.`
    );
    expect(r.details).toContain(`Code components: Visit counter (${file})`);
    expect(r.details).toContain('Browser errors:');
    expect(r.details).toContain('effect_update_depth_exceeded');
    // Nothing was delivered or listed, and the build's own server is gone.
    expect(existsSync(dest)).toBe(false);
    expect(c.snapshot()!.recentExports).toEqual([]);
    expect(asked[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    await expect(fetch(asked[0])).rejects.toThrow();
  });

  it('stops a ZIP export the same way, before the file is written', async () => {
    const { c } = await siteWithLoop(inChromium);
    const dest = join(temp('out'), 'site.zip');
    const r = await c.buildStaticTo(dest, 'zip');
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('“Home” (/) shows “Error 500”') });
    expect(existsSync(dest)).toBe(false);
  });

  it('delivers the website once the component is fixed, having opened every page under the site’s base path', async () => {
    const { c, asked } = await siteWithLoop(inChromium, { base: '/harbour', source: FIXED_SOURCE });
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r).toMatchObject({ ok: true });
    expect(r.warnings.join('\n')).not.toMatch(/browser/);
    const routes = reviewPages(publishedState(c.snapshot()!.state)).map((p) => p.route);
    expect(routes).toEqual(expect.arrayContaining(['/', '/contact/']));
    expect(asked.map((u) => new URL(u).pathname).sort()).toEqual(routes.map((r) => `/harbour${r}`).sort());
    expect(existsSync(join(dest, 'index.html'))).toBe(true);
    await expect(fetch(asked[0])).rejects.toThrow();
  });
});

describe('how a website export opens its pages', () => {
  it('builds a review without opening its pages', async () => {
    const { c, asked } = await siteWithLoop(async () => ({ status: 'working' }));
    expect((await c.stageReviewBuild(join(temp('out'), 'review'))).ok).toBe(true);
    expect(asked).toEqual([]);
  });

  it('begins no page once one has failed, and calls off those under way', async () => {
    const called: string[] = [];
    const { c, asked } = await siteWithLoop(
      (url, signal) =>
        new URL(url).pathname === '/'
          ? Promise.resolve({ status: 'error-page', heading: 'Error 500', cause: 'Error: broken', logged: ['Error: broken'] })
          : new Promise<PageCheck>((resolve) =>
              signal.addEventListener(
                'abort',
                () => (called.push(url), resolve({ status: 'unchecked', detail: 'The check was stopped.' })),
                { once: true }
              )
            ),
      { pages: ['Services', 'Team', 'Prices'] }
    );
    expect(reviewPages(publishedState(c.snapshot()!.state)).length).toBeGreaterThan(3);
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('“Home” (/) shows “Error 500”') });
    // Only the first few were begun, and those still under way were called off rather than waited for.
    expect(asked).toHaveLength(3);
    expect(called).toHaveLength(2);
  });

  it('stops waiting once its time is up, even for a check that never ends, and lists every page it could not open (#1890)', async () => {
    const { c, asked } = await siteWithLoop(() => new Promise<PageCheck>(() => undefined), { pages: ['Services', 'Team', 'Prices'] });
    c.pageChecksMs = 200;
    const pages = reviewPages(publishedState(c.snapshot()!.state));
    expect(pages.length).toBeGreaterThan(3);
    const dest = join(temp('out'), 'site');
    const r = await c.buildStaticTo(dest);
    expect(r.ok).toBe(true);
    expect(existsSync(join(dest, 'index.html'))).toBe(true);
    expect(asked).toHaveLength(3);
    // Every page, those under way and those never begun, in the website's order: not one example in a note.
    expect(r.browserCheck).toEqual({
      id: expect.any(String),
      total: pages.length,
      basePath: '',
      unchecked: pages.map((p) => ({ route: p.route, title: p.title, detail: 'the export ran out of time to open it' })),
      failed: []
    });
    expect(r.warnings.join('\n')).not.toMatch(/browser/);
    expect(c.snapshot()!.recentExports[0].browserCheck).toEqual(r.browserCheck);
    await expect(fetch(asked[0])).rejects.toThrow();
  });
});

describe('a website export whose pages could not all be opened', () => {
  it('delivers the website listing the page that could not be checked, and why', async () => {
    const { c } = await siteWithLoop(async (url) =>
      new URL(url).pathname === '/' ? { status: 'unchecked', detail: 'The page did not finish starting in time.' } : { status: 'working' }
    );
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    expect(r.browserCheck?.unchecked).toEqual([{ route: '/', title: 'Home', detail: 'the page did not finish starting in time' }]);
  });

  it('says nothing of the browser check when every page was opened', async () => {
    const { c } = await siteWithLoop(async () => ({ status: 'working' }));
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    expect(r.browserCheck).toBeUndefined();
    expect(c.snapshot()!.recentExports[0].browserCheck).toBeUndefined();
  });

  it('delivers nothing when the project closes while its pages are being opened', async () => {
    let started!: () => void;
    const opening = new Promise<void>((r) => (started = r));
    const { c } = await siteWithLoop(
      (_url, signal) =>
        new Promise<PageCheck>((resolve) => {
          started();
          signal.addEventListener('abort', () => resolve({ status: 'unchecked', detail: 'The check was stopped.' }), { once: true });
        })
    );
    const dest = join(temp('out'), 'site');
    const exporting = c.buildStaticTo(dest);
    await opening;
    await c.close();
    const r = await exporting;
    expect(r).toMatchObject({ ok: false, message: 'The project was closed before the export finished.' });
    expect(existsSync(dest)).toBe(false);
  });
});

describe('checking a delivered website’s unchecked pages again (#1890)', () => {
  /** A site whose first export leaves every page but Home unchecked; later checks answer as `next` says, by path. */
  async function partlyChecked(opts: { base?: string } = {}) {
    let next: (path: string, signal: AbortSignal) => Promise<PageCheck> = async (path) =>
      path.endsWith('/') && path.split('/').filter(Boolean).length <= (opts.base ? 1 : 0)
        ? { status: 'working' }
        : { status: 'unchecked', detail: 'The page did not finish starting in time.' };
    const site = await siteWithLoop((url, signal) => next(new URL(url).pathname, signal), {
      ...opts,
      pages: ['Services', 'Team', 'Prices']
    });
    const dest = join(temp('out'), 'site');
    const r = await site.c.buildStaticTo(dest);
    expect(r.ok).toBe(true);
    return { ...site, dest, r, answer: (f: typeof next) => void (next = f) };
  }

  it('opens only the unchecked pages, from the preview of the very folder delivered, and keeps what is still left', async () => {
    const { c, r, asked, answer } = await partlyChecked({ base: '/harbour' });
    const first = r.browserCheck!;
    expect(first.basePath).toBe('/harbour');
    expect(first.unchecked.length).toBeGreaterThan(3);
    const [works, broken, ...slow] = first.unchecked.map((p) => p.route);
    const previewUrl = c.snapshot()!.recentExports[0].previewUrl!;
    expect(previewUrl).toMatch(/\/harbour\/$/);
    // The project changes after the export: what is checked is still the folder delivered.
    asked.length = 0;
    c.pageChecksMs = 300;
    answer(async (path, signal) =>
      path === `/harbour${works}`
        ? { status: 'working' }
        : path === `/harbour${broken}`
          ? { status: 'error-page', heading: 'Error 500', cause: 'Error: broken', logged: ['Error: broken'] }
          : new Promise<PageCheck>((resolve) =>
              signal.addEventListener('abort', () => resolve({ status: 'unchecked', detail: 'The check was stopped.' }), { once: true })
            )
    );
    const again = await c.recheckExportPages(first.id);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.passed).toBe(1);
    expect(asked.every((u) => u.startsWith(previewUrl))).toBe(true);
    expect(asked.map((u) => new URL(u).pathname)).toEqual(first.unchecked.slice(0, 3).map((p) => `/harbour${p.route}`));
    expect(again.check).toEqual({
      ...first,
      unchecked: slow.map((route) => ({
        ...first.unchecked.find((p) => p.route === route)!,
        detail: expect.stringMatching(/ran out of time|stopped/)
      })),
      failed: [{ ...first.unchecked[1], detail: 'it shows “Error 500” in place of its content. The browser reported: Error: broken' }],
      next: expect.any(Number)
    });
    // The same export, where it was in the list, with its preview still serving.
    const listed = c.snapshot()!.recentExports;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ previewUrl, browserCheck: again.check });
    expect((await fetch(previewUrl)).ok).toBe(true);
  });

  it('clears the list once every page opens', async () => {
    const { c, r, answer } = await partlyChecked();
    answer(async () => ({ status: 'working' }));
    const again = await c.recheckExportPages(r.browserCheck!.id);
    expect(again).toEqual({
      ok: true,
      passed: r.browserCheck!.unchecked.length,
      check: { ...r.browserCheck!, unchecked: [], failed: [], next: 0 }
    });
  });

  it('checks one export at a time, and is called off when its project closes', async () => {
    const { c, r, answer } = await partlyChecked();
    let started!: () => void;
    const opening = new Promise<void>((resolve) => (started = resolve));
    answer(
      (_path, signal) => (
        started(),
        new Promise<PageCheck>((resolve) =>
          signal.addEventListener('abort', () => resolve({ status: 'unchecked', detail: 'The check was stopped.' }), { once: true })
        )
      )
    );
    const running = c.recheckExportPages(r.browserCheck!.id);
    await opening;
    expect(await c.recheckExportPages(r.browserCheck!.id)).toEqual({
      ok: false,
      message: 'Pages are already being checked. Try again once that check finishes.'
    });
    await c.close();
    expect(await running).toMatchObject({ ok: false });
  });

  it('is called off when another export replaces it in the same folder', async () => {
    const { c, r, dest, answer } = await partlyChecked();
    let started!: () => void;
    const opening = new Promise<void>((resolve) => (started = resolve));
    let held = true;
    answer((_path, signal) =>
      held
        ? (started(),
          new Promise<PageCheck>((resolve) =>
            signal.addEventListener('abort', () => resolve({ status: 'unchecked', detail: 'The check was stopped.' }), { once: true })
          ))
        : Promise.resolve({ status: 'working' })
    );
    const running = c.recheckExportPages(r.browserCheck!.id);
    await opening;
    held = false;
    rmSync(dest, { recursive: true, force: true });
    const second = await c.buildStaticTo(dest);
    expect(second.ok).toBe(true);
    expect(await running).toMatchObject({ ok: false });
    expect(c.snapshot()!.recentExports).toHaveLength(1);
    expect(c.snapshot()!.recentExports[0].browserCheck).toBeUndefined();
  });

  it('begins the next check where the last ran out of time, so pages that never finish keep no other from its turn', async () => {
    const { c, r, asked, answer } = await partlyChecked();
    const routes = r.browserCheck!.unchecked.map((p) => p.route);
    expect(routes.length).toBeGreaterThan(3);
    c.pageChecksMs = 150;
    answer(
      (_path, signal) =>
        new Promise<PageCheck>((resolve) =>
          signal.addEventListener('abort', () => resolve({ status: 'unchecked', detail: 'The check was stopped.' }), { once: true })
        )
    );
    asked.length = 0;
    const first = await c.recheckExportPages(r.browserCheck!.id);
    expect(asked.map((u) => new URL(u).pathname)).toEqual(routes.slice(0, 3));
    // Still listed in the website's order.
    expect(first.ok && first.check.unchecked.map((p) => p.route)).toEqual(routes);
    asked.length = 0;
    await c.recheckExportPages(r.browserCheck!.id);
    expect(new URL(asked[0]).pathname).toBe(routes[3]);
  });

  it('leaves the pages to check by hand once the delivered folder is moved, putting its preview away', async () => {
    const { c, r, dest, asked } = await partlyChecked();
    const previewUrl = c.snapshot()!.recentExports[0].previewUrl!;
    renameSync(dest, `${dest}-moved`);
    asked.length = 0;
    expect(await c.recheckExportPages(r.browserCheck!.id)).toEqual({
      ok: false,
      message:
        'The exported folder was moved or deleted, so its preview can’t open these pages. Check them by hand where the folder is now.'
    });
    expect(asked).toEqual([]);
    expect(c.snapshot()!.recentExports[0]).toMatchObject({ browserCheck: r.browserCheck });
    expect(c.snapshot()!.recentExports[0].previewUrl).toBeUndefined();
    await expect(fetch(previewUrl)).rejects.toThrow();
  });

  it('keeps the preview of a folder that is still there, even when its home page is missing', async () => {
    const { c, r, dest, answer } = await partlyChecked();
    const previewUrl = c.snapshot()!.recentExports[0].previewUrl!;
    rmSync(join(dest, 'index.html'));
    answer(async () => ({ status: 'working' }));
    expect(await c.recheckExportPages(r.browserCheck!.id)).toMatchObject({ ok: true, passed: r.browserCheck!.unchecked.length });
    expect(c.snapshot()!.recentExports[0].previewUrl).toBe(previewUrl);
  });

  it('offers no check from here for a ZIP file, which has no preview, or an export no longer listed', async () => {
    const { c } = await siteWithLoop(async (url) =>
      new URL(url).pathname === '/' ? { status: 'unchecked', detail: 'The page did not finish starting in time.' } : { status: 'working' }
    );
    const r = await c.buildStaticTo(join(temp('out'), 'site.zip'), 'zip');
    expect(r.browserCheck?.unchecked).toHaveLength(1);
    expect(c.snapshot()!.recentExports[0].browserCheck).toEqual(r.browserCheck);
    expect(await c.recheckExportPages(r.browserCheck!.id)).toEqual({
      ok: false,
      message: 'Only a website exported as a folder, while its preview runs, can be checked from here.'
    });
    expect(await c.recheckExportPages('gone')).toMatchObject({ ok: false });
  });
});

describe('what a website export measures of its pages (#1488)', () => {
  const sample: NonNullable<Extract<PageCheck, { status: 'working' }>['sample']> = {
    complete: true,
    resources: [
      { url: '/', kind: 'html', bytes: 4000, preloaded: false, own: true },
      { url: '/_app/immutable/entry/start.js', kind: 'js', bytes: 400 * 1024, preloaded: false, own: true }
    ],
    images: [],
    lcp: { kind: 'text' }
  };
  /** Home measured; every other page works but says nothing of its visit, as a check that ran out of time to measure. */
  const measured = async (url: string): Promise<PageCheck> =>
    new URL(url).pathname === '/' ? { status: 'working', sample } : { status: 'working' };

  it('keeps a report of every page once the website is delivered, which the export’s own record of its addresses leaves current', async () => {
    const { c } = await siteWithLoop(measured, { source: FIXED_SOURCE });
    expect(c.snapshot()!.performance).toBeNull();
    const built = c.snapshot()!.revision;
    const r = await c.buildStaticTo(join(temp('out'), 'site'));
    expect(r.ok).toBe(true);
    // The export recorded the addresses it delivered, which moved the revision on.
    expect(c.snapshot()!.revision).toBeGreaterThan(built);
    const status = c.snapshot()!.performance!;
    expect(status.stale).toBe(false);
    expect(status.report).toMatchObject({
      revision: built,
      viewport: { width: 1280, deviceScaleFactor: 1 },
      cache: { host: 'cloudflare', status: 'none' },
      findings: [{ code: 'PERF_CACHE_NO_RULE' }]
    });
    const routes = reviewPages(publishedState(c.snapshot()!.state)).map((p) => p.route);
    expect(status.report.pages.map((p) => p.route)).toEqual(routes);
    expect(status.report.pages[0]).toMatchObject({
      route: '/',
      status: 'measured',
      totals: { js: 400 * 1024 },
      findings: [{ code: 'PERF_OVER_BUDGET', kind: 'js' }]
    });
    expect(status.report.pages[1]).toMatchObject({ status: 'unmeasured', detail: expect.stringMatching(/^the export did not measure it/) });
    // Any change since makes it out of date, and says so.
    expect((await c.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'Rename site' })).ok).toBe(true);
    expect(c.snapshot()!.performance).toMatchObject({ stale: true, report: { revision: built } });
  });

  // Issue #2341: a picture's sizes is said to be the author's only when a code component of theirs on the page writes it.
  it('names the project’s code component that writes a picture’s sizes, and says nothing of the sizes a theme’s section writes', async () => {
    const source = `<script>\n\timport SoImage from '../runtime/Image.svelte';\n\tlet { class: className = '' } = $props();\n</script>\n\n<section class={className}><SoImage image={null} sizes="300px" /></section>\n`;
    const picture = (url: string, sizes: string, slotWidth: number) => ({
      url,
      renderedWidth: 900,
      renderedHeight: 600,
      neededWidth: 900,
      fileWidth: 320,
      slotWidth,
      sizes,
      copyWidths: [320, 960, 1440],
      inView: false,
      loading: 'lazy' as const
    });
    const pictured = {
      ...sample,
      resources: sample.resources.slice(0, 1),
      images: [picture('/assets/own-320.jpg', '300px', 300), picture('/assets/hero-320.jpg', '(min-width: 1024px) 54vw, 100vw', 300)]
    };
    const { c } = await siteWithLoop(
      async (url) => (new URL(url).pathname === '/' ? { status: 'working', sample: pictured } : { status: 'working' }),
      { source }
    );
    expect((await c.buildStaticTo(join(temp('out'), 'site'))).ok).toBe(true);
    const home = c.snapshot()!.performance!.report.pages[0];
    expect(home.findings.filter((f) => f.code === 'PERF_SIZES_MISMATCH').map((f) => f.message)).toEqual([
      expect.stringContaining('the code component “Visit counter” writes for it (300px)')
    ]);
    // The theme section’s picture is judged by the copy a fitting sizes would choose (960px), which is near enough.
    expect(home.findings.filter((f) => f.url === '/assets/hero-320.jpg')).toEqual([]);
  });

  it('is out of date at once when the project changed while the website was being built', async () => {
    let c!: InstanceType<typeof Controller>;
    let edited = false;
    ({ c } = await siteWithLoop(
      async (url) => {
        // An edit lands while the pages are being opened: after the snapshot the website was built from.
        if (!edited) {
          edited = true;
          expect((await c.apply({ operations: [{ type: 'site.update', name: 'Changed meanwhile' }] }, { label: 'Rename site' })).ok).toBe(
            true
          );
        }
        return measured(url);
      },
      { source: FIXED_SOURCE }
    ));
    expect((await c.buildStaticTo(join(temp('out'), 'site'))).ok).toBe(true);
    expect(c.snapshot()!.performance?.stale).toBe(true);
  });

  it('keeps the last report when an export fails, and makes none for a review', async () => {
    let fail = false;
    const { c } = await siteWithLoop(
      async (url) =>
        fail && new URL(url).pathname === '/' ? { status: 'error-page', heading: 'Error 500', cause: null, logged: [] } : measured(url),
      { source: FIXED_SOURCE }
    );
    expect((await c.stageReviewBuild(join(temp('out'), 'review'))).ok).toBe(true);
    expect(c.snapshot()!.performance).toBeNull();
    expect((await c.buildStaticTo(join(temp('out'), 'site'))).ok).toBe(true);
    const kept = c.snapshot()!.performance!.report;
    fail = true;
    expect((await c.buildStaticTo(join(temp('out'), 'again'))).ok).toBe(false);
    expect(c.snapshot()!.performance!.report).toBe(kept);
  });
});

describe('what the export says of a page that fails in a browser', () => {
  const state = () => {
    let s = createStarterState('business', 'Harbour Lane', false);
    s = applyOperations(s, [
      { type: 'component.createCode', name: 'Visit counter', source: LOOP_SOURCE, properties: {} },
      { type: 'component.createCode', name: 'Opening hours', source: '<section class="hours"><p>Open</p></section>\n', properties: {} }
    ]).state;
    const id = (name: string) => Object.values(s.components).find((d) => d.name === name)!.id;
    const home = s.site.homePageId;
    s = applyOperations(s, [
      { type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: id('Visit counter') },
      { type: 'node.insert', owner: { kind: 'page', id: home }, definitionId: id('Opening hours') }
    ]).state;
    return publishedState(s);
  };
  const failure = (cause: string | null) => ({ status: 'error-page' as const, heading: 'Error 500', cause, logged: cause ? [cause] : [] });

  it('lists the code components a page shows, by name, with their files; none for a page with none', () => {
    const live = state();
    expect(routeCodeComponents(live, '/').map((c) => c.name)).toEqual(['Opening hours', 'Visit counter']);
    expect(routeCodeComponents(live, '/').every((c) => c.file.startsWith('src/lib/siteorigin/custom/'))).toBe(true);
    expect(routeCodeComponents(live, '/contact/')).toEqual([]);
  });

  it('names every code component of the page, the first line of the browser’s error, and the other pages found failing', () => {
    const live = state();
    const stop = brokenPagesStop(live, [
      {
        page: { route: '/', title: 'Home' },
        check: failure(
          'Error: https://svelte.dev/e/effect_update_depth_exceeded\n    at Be (http://127.0.0.1:1/_app/immutable/chunks/a.js:1:2)'
        )
      },
      { page: { route: '/about/', title: 'About' }, check: failure(null) }
    ]);
    expect(stop.warnings[0]).toBe('The browser reported: Error: https://svelte.dev/e/effect_update_depth_exceeded');
    expect(stop.warnings[1]).toMatch(
      /^It shows 2 code components\. .*the “Opening hours” component \(src\/lib\/siteorigin\/custom\/[^)]+\), the “Visit counter” component/
    );
    expect(stop.warnings[2]).toBe('“About” (/about/) shows it too.');
    expect(stop.details).toContain('Page: “About” (/about/)\nShown: Error 500\nCode components: none\nBrowser errors: none');
    expect(stop.details).toMatch(
      /Page: “Home” \(\/\)\nShown: Error 500\nCode components: Opening hours \(src\/lib\/siteorigin\/custom\/[^)]+\), Visit counter \(/
    );
  });

  it('says so when the browser was told of no error, and when the page shows no code component', () => {
    const stop = brokenPagesStop(state(), [{ page: { route: '/contact/', title: 'Contact' }, check: failure(null) }]);
    expect(stop.warnings).toEqual([
      'The browser was not told what went wrong.',
      'It shows no code component of the project’s, so a file of the project’s own may be the cause.'
    ]);
  });

  it('leads a post’s failure to its collection’s layout on that post, and a page’s to no layout (#1852)', () => {
    let s = createStarterState('business', 'Harbour Lane', false);
    s.site.baseUrl = 'https://example.com/studio';
    s = applyOperations(s, [
      { type: 'collection.create', collectionId: 'posts', route: '/studio/blog/', archiveTemplate: 'start' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_first', title: 'First', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_second', title: 'Second', draft: false }
    ]).state;
    const live = publishedState(s);
    const post = reviewPages(live).find((p) => p.title === 'Second')!;
    // The review page's route is the project's own, which here starts with the public address path: never stripped.
    expect(post.route.startsWith('/studio/blog/')).toBe(true);
    expect(brokenPagesStop(live, [{ page: post, check: failure(null) }]).layout).toEqual({ collectionId: 'posts', entryId: 'en_second' });
    expect(brokenPagesStop(live, [{ page: { route: '/studio/blog/', title: 'Posts' }, check: failure(null) }]).layout).toEqual({
      collectionId: 'posts',
      archive: true
    });
    expect(brokenPagesStop(live, [{ page: { route: '/contact/', title: 'Contact' }, check: failure(null) }]).layout).toBeUndefined();
  });

  it('lists a page that could not be checked with why, in the result’s words', () => {
    expect(checkedPage({ route: '/about/', title: 'About' }, ' The window to check the page in did not open. ')).toEqual({
      route: '/about/',
      title: 'About',
      detail: 'the window to check the page in did not open'
    });
    expect(checkedPage({ route: '/', title: 'Home' }, 'The page could not be opened (net::ERR_CONNECTION_REFUSED).').detail).toBe(
      'the page could not be opened (net::ERR_CONNECTION_REFUSED)'
    );
  });

  it('names an error page found later by the first line of what the browser said, never its whole stack', () => {
    expect(
      errorPageDetail({
        status: 'error-page',
        heading: 'Error 500',
        cause: '\nError: broken\n    at a (app.js:1:1)\n    at b (app.js:2:2)',
        logged: []
      })
    ).toBe('it shows “Error 500” in place of its content. The browser reported: Error: broken');
    expect(errorPageDetail({ status: 'error-page', heading: 'Error 500', cause: null, logged: [] })).toBe(
      'it shows “Error 500” in place of its content'
    );
  });
});

// Issue #2341: a picture whose sizes the website's own markup writes is not the author's to change, so only the project's
// own code components on its page are named for one, and only for a value their code alone writes.
describe('who wrote a picture’s sizes, as the export’s performance report says it', () => {
  const helper = (name: string, body: string, props = 'image') =>
    `<script>\n\timport ${name} from '../runtime/Image.svelte';\n\tlet { ${props} } = $props();\n</script>\n\n${body}\n`;
  const PROMO = helper(
    'SoImage',
    `<SoImage {image} sizes="(min-width: 1024px) 50vw, 100vw" />\n<img src="/a.jpg" srcset="/a-480.jpg 480w, /a.jpg 960w" alt="" />`
  );
  const BADGE = helper('Picture', `<Picture {image} class="badge" />`);
  const STRIP = helper('SoImage', `<SoImage {image} sizes={hint} />\n<p>{caption}</p>`, 'image, hint, caption');
  const imageProp = { image: { type: 'image', label: 'Image' } };
  const placed = (extra: Array<{ name: string; source: string; route: string }> = []) => {
    let s = createStarterState('business', 'Harbour Lane', false);
    const all = [
      { name: 'Promo card', source: PROMO, route: '/' },
      { name: 'Badge', source: BADGE, route: '/' },
      { name: 'Photo strip', source: STRIP, route: '/about/' },
      ...extra
    ];
    s = applyOperations(
      s,
      all.map((c) => ({
        type: 'component.createCode' as const,
        name: c.name,
        source: c.source,
        properties:
          c.name === 'Photo strip'
            ? {
                ...imageProp,
                hint: { type: 'string', label: 'Sizes', default: '' },
                caption: { type: 'string', label: 'Caption', default: '' }
              }
            : imageProp
      }))
    ).state;
    const id = (name: string) => Object.values(s.components).find((d) => d.name === name)!.id;
    const page = (route: string) => ({ kind: 'page' as const, id: s.site.pageOrder.find((p) => s.pages[p].route === route)! });
    let r = applyOperations(
      s,
      all.map((c) => ({ type: 'node.insert' as const, owner: page(c.route), definitionId: id(c.name) }))
    );
    r = applyOperations(r.state, [
      {
        type: 'instance.setProp',
        owner: page('/about/'),
        nodeId: r.results[2].nodeId as string,
        prop: 'hint',
        value: '(min-width: 768px) 33vw, 100vw'
      },
      {
        type: 'instance.setProp',
        owner: page('/about/'),
        nodeId: r.results[2].nodeId as string,
        prop: 'caption',
        value: '(min-width: 600px) 20vw, 100vw'
      }
    ]);
    return r.state;
  };
  const writersAt = (s: ProjectState, route: string) => (sizes: string | null, assetId?: string, external?: boolean) =>
    sizesWriters(publishedState(s))(route)(sizes, assetId, external);

  it('names the project’s code components on the page whose code writes the sizes a picture carries', () => {
    const s = placed();
    const home = writersAt(s, '/');
    // A value its source writes whole.
    expect(home('(min-width: 1024px) 50vw, 100vw')).toEqual(['Promo card']);
    // No sizes at all, from the one that writes a srcset without one.
    expect(home(null)).toEqual(['Promo card']);
    // The picture helper’s 100vw, from the one that shows a picture through it without a sizes, whatever it calls it.
    expect(home('100vw')).toEqual(['Badge']);
    // A value a placement of its own is given, on the page that places it.
    expect(writersAt(s, '/about/')('(min-width: 768px) 33vw, 100vw')).toEqual(['Photo strip']);
    expect(home('(min-width: 768px) 33vw, 100vw')).toEqual([]);
    // Not what it gives a property its sizes does not read.
    expect(writersAt(s, '/about/')('(min-width: 600px) 20vw, 100vw')).toEqual([]);
  });

  it('names nobody for the sizes the website’s own markup writes, or on a page with no code of the project’s', () => {
    const s = placed();
    const home = writersAt(s, '/');
    // The Business starter’s split hero and gallery, Foundation’s sections, on the same page as the project’s code.
    expect(home('(min-width: 1280px) 690px, (min-width: 1024px) 58vw, 100vw')).toEqual([]);
    expect(home('(min-width: 1024px) 400px, (min-width: 768px) 50vw, 100vw')).toEqual([]);
    // Only a whole value is the component’s, not one its own sizes contains.
    expect(home('50vw')).toEqual([]);
    expect(writersAt(s, '/contact/')('100vw')).toEqual([]);
    expect(writersAt(s, '/contact/')(null)).toEqual([]);
    // A component on another page writes nothing here.
    expect(writersAt(s, '/about/')('100vw')).toEqual([]);
  });

  it('names nobody for a value the website’s own markup could have written too', () => {
    // A copy of a theme section’s code that keeps its sizes: the picture may be the theme section’s.
    const copy = placed([
      {
        name: 'Hero copy',
        source: helper('SoImage', '<SoImage {image} sizes="(min-width: 1280px) 690px, (min-width: 1024px) 58vw, 100vw" />'),
        route: '/'
      }
    ]);
    expect(writersAt(copy, '/')('(min-width: 1280px) 690px, (min-width: 1024px) 58vw, 100vw')).toEqual([]);
    // A library picture straight on a page, whose sizes the helper writes as 100vw: the Badge’s may be that picture’s.
    let s = placed();
    const owner = { kind: 'page' as const, id: s.site.pageOrder.find((p) => s.pages[p].route === '/about/')! };
    const photo: AssetRecord = {
      id: 'a_photo',
      name: 'Photo',
      file: 'static/assets/photo-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 10,
      width: 2400,
      height: 1600,
      hash: 'h',
      kind: 'image',
      createdAt: 'now',
      variants: [480, 960].map((w) => ({ width: w, file: `static/assets/photo-1a2b3c4d-${w}w.jpg` }))
    };
    let r = applyOperations(s, [
      { type: 'asset.add', asset: photo },
      { type: 'node.insert', owner, primitive: 'image' }
    ]);
    // Its alternative text, inside the generated markup’s braces, neither ends its tag nor gives it a sizes.
    r = applyOperations(r.state, [
      {
        type: 'node.setContent',
        owner,
        nodeId: r.results[1].nodeId as string,
        field: 'image',
        value: { assetId: 'a_photo', alt: 'Before > after, sizes="10px"' }
      }
    ]);
    s = r.state;
    expect(generateProject(publishedState(s)).get('src/routes/about/+page.svelte')).toMatch(
      /<SoImage image=\{[^\n]*photo-1a2b3c4d(?![^\n]*sizes=)/
    );
    expect(writersAt(s, '/')('100vw')).toEqual([]);
    expect(writersAt(s, '/')('(min-width: 1024px) 50vw, 100vw')).toEqual(['Promo card']);
    expect(writersAt(s, '/')('10px')).toEqual([]);
    // An article’s pictures, which the website’s own rich text writes.
    const article = placed([
      { name: 'Article card', source: helper('SoImage', '<SoImage {image} sizes="(min-width: 48rem) 42rem, 100vw" />'), route: '/' }
    ]);
    expect(writersAt(article, '/')('(min-width: 48rem) 42rem, 100vw')).toEqual([]);
    // And when the website’s markup can’t be read, nothing is said to be the author’s.
    expect(
      sizesWriters(publishedState(s), () => {
        throw new Error('no');
      })('/')('(min-width: 1024px) 50vw, 100vw')
    ).toEqual([]);
  });

  it('names nobody for a single width a theme’s section works out as it runs, for a picture it is given', () => {
    const s = placed([
      {
        name: 'Wide card',
        source: helper('SoImage', '<SoImage {image} sizes="160px" />\n<!-- <img src="/x.jpg" srcset="/x-480.jpg 480w" sizes="333px"> -->'),
        route: '/'
      }
    ]);
    expect(writersAt(s, '/')('160px', 'a_logo')).toEqual(['Wide card']);
    // The header works its logo’s sizes out from the picture’s shape: given that picture, the 160px may be its.
    const header = Object.values(s.site.shell.header.nodes).find((n) => n.kind === 'instance')!;
    (header as { props: Record<string, unknown> }).props.logo = { assetId: 'a_logo', alt: 'Harbour Lane' };
    expect(writersAt(s, '/')('160px', 'a_logo')).toEqual([]);
    expect(writersAt(s, '/')('160px', 'a_photo')).toEqual(['Wide card']);
    // A file of the website's own the library does not know can't be a library logo; one another host serves can.
    expect(writersAt(s, '/')('160px')).toEqual(['Wide card']);
    expect(writersAt(s, '/')('160px', undefined, true)).toEqual([]);
    (header as { props: Record<string, unknown> }).props.logo = { src: 'https://cdn.example/logo.png', alt: 'Harbour Lane' };
    expect(writersAt(s, '/')('160px')).toEqual([]);
    expect(writersAt(s, '/')('160px', 'a_photo')).toEqual(['Wide card']);
    // A sizes it works out with more than one width is still the author’s.
    expect(writersAt(s, '/')('(min-width: 1024px) 50vw, 100vw', 'a_logo')).toEqual(['Promo card']);
    // What a comment holds shows nothing, even beside a sizes worked out from a variable.
    expect(writersAt(s, '/')('333px', 'a_photo')).toEqual([]);
    const commented = placed([
      {
        name: 'Hinted card',
        source: helper(
          'SoImage',
          '<SoImage {image} sizes={hint} />\n<!-- <img src="/x.jpg" srcset="/x-480.jpg 480w" sizes="333px"> -->',
          'image, hint'
        ),
        route: '/'
      }
    ]);
    expect(writersAt(commented, '/')('333px', 'a_photo')).toEqual([]);
    // Code that shows the header itself passes it whatever it likes: any single width on its page may be the header’s.
    const headerDef = Object.values(s.components).find((d) => d.componentId === 'shell.header')!;
    const brand = helper('SoImage', `<SoImage {image} sizes="160px" />`).replace(
      '\timport SoImage',
      `\timport Header from '../generated/${defFile(headerDef).split('/').pop()}';\n\timport SoImage`
    );
    const coded = placed([{ name: 'Brand bar', source: brand, route: '/contact/' }]);
    expect(writersAt(coded, '/contact/')('160px', 'a_photo')).toEqual([]);
    expect(writersAt(coded, '/')('160px', 'a_photo')).toEqual([]);
    expect(writersAt(coded, '/contact/')('(min-width: 1024px) 50vw, 100vw')).toEqual([]);
  });

  it('names only a component whose own <img> leaves its sizes out for a picture with none', () => {
    const sized = helper('SoImage', '<img src="/b.jpg" srcset="/b-480.jpg 480w, /b.jpg 960w" sizes="100vw" alt="" />');
    const s = placed([{ name: 'Sized strip', source: sized, route: '/' }]);
    expect(writersAt(s, '/')(null)).toEqual(['Promo card']);
    expect(writersAt(s, '/')('100vw')).toEqual(['Badge', 'Sized strip']);
    // A <source> of its own <picture> without one, a > in an expression on the way, and a sizes written with HTML’s escapes.
    const picture = helper(
      'SoImage',
      '<picture><source type="image/webp" srcset="/c-480.webp 480w, /c.webp 960w" /><img alt={wide > 2 ? \'Wide\' : \'Tall\'} src="/c.jpg" sizes="(width &gt; 768px) 90vw, 50vw" srcset="/c-480.jpg 480w, /c.jpg 960w" /></picture>'
    );
    const t = placed([{ name: 'Picture card', source: picture, route: '/contact/' }]);
    expect(writersAt(t, '/contact/')(null)).toEqual(['Picture card']);
    expect(writersAt(t, '/contact/')('(width > 768px) 90vw, 50vw')).toEqual(['Picture card']);
  });
});
