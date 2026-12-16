/**
 * Comparing the site's own pages before and after a newer release of its theme (#6335), opened from the release's offer
 * in Project health: the page in front first, both sides at a desktop's or a phone's width, and the update taken from
 * there only once both pages of the site and the release as they are now are on screen. The real dialog, store and styles
 * in a real browser; the main process and the preview server are stand-ins.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import type { ThemeReleaseUpdate, ThemeUpdates } from '@engine/theme-updates';
// The dialog is bundled from a string below, which Vitest's import graph can't see: these let a change pick this test.
import '../../src/renderer/src/panels/health/HealthModal.tsx?raw';
import '../../src/renderer/src/panels/health/ThemeReleaseCompare.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://theme-release-compare.test';
const DEV = 'http://preview.theme-release-compare.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  'registerPacks(window.__packs);',
  'const snapshot = (over) => ({ state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], themeUpdates: window.__updates, history: { entries: [], canUndo: false, canRedo: false }, ...over });',
  'window.__show = (over) => flushSync(() => useStore.setState({ snapshot: snapshot(over) }));',
  'window.__set = (over) => flushSync(() => useStore.setState(over));',
  "window.__install = () => (registerPacks(window.__packs), window.__set({ packs: { ready: true, refused: [], userDir: '', devDirs: [] } }));",
  `flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health', section: 'updates' }, pageId: window.__page, viewport: 1280, runtime: { state: 'ready', url: ${JSON.stringify(DEV)} }, keptSampleContent: [], heldEdits: [], packs: { ready: true, refused: [], userDir: '', devDirs: [] }, snapshot: snapshot({}) }));`,
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));"
].join('\n');

/** The main process: each pair prepared under keys of its own, and every call recorded. */
const BRIDGE = `
  window.calls = [];
  window.answer = null;
  let made = 0;
  const pages = [{ id: 'p_home', title: 'Home', route: '/' }, { id: 'p_about', title: 'About', route: '/about/' }];
  const side = (name) => {
    const key = name + String(++made).padStart(20, '0');
    return { key, path: '/__siteorigin/component/' + key + '/' };
  };
  const project = {
    prepareThemeReleasePages: async (request, opening) => {
      window.calls.push(['prepare', request, opening]);
      if (window.hold) await new Promise((r) => (window.letGo = r));
      if (window.answer) return window.answer;
      return { ok: true, before: side('before'), after: side(window.breaks ? 'broken' : window.slow ? 'slow' : 'after'), pageId: request.pageId === 'p_about' ? 'p_about' : 'p_home', pages };
    },
    releaseComponentPreview: async (key) => void window.calls.push(['release', key]),
    apply: async (batch) => {
      window.calls.push(['apply', batch]);
      await new Promise((r) => (window.applied = r));
      return { ok: true, revision: 2, results: [], changed: [] };
    },
    snapshot: async () => null
  };
  const heard = [];
  window.tell = (event, payload) => heard.forEach(([name, cb]) => name === event && cb(payload));
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) =>
      key === 'then' || typeof key === 'symbol' ? undefined : path === 'project' && key in project ? project[key] : any(path ? path + '.' + key : key),
    apply: (_, self, args) => (path === 'on' ? (heard.push(args), () => void heard.splice(heard.indexOf(args), 1)) : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/** A prepared page on the preview server: ready as the bridge says it, scrolled as it is told, and saying where it is. */
const FRAME = `<!doctype html><meta charset="utf-8"><style>body { margin: 0; height: 4000px } html.after body { height: 1800px }</style><h1>Our page</h1><script>
  const key = location.pathname.split('/')[3];
  if (key.startsWith('after')) document.documentElement.className = 'after';
  const say = (type, payload) => parent.postMessage({ protocolVersion: 1, sessionId: window.name, type, navigationId: 'doc.0', revision: 0, payload }, '*');
  let followed = null;
  addEventListener('message', (e) => {
    if (e.data && e.data.type === 'mode') document.body.dataset.mode = e.data.payload.mode;
    if (e.data && e.data.type === 'syncScroll') { scrollTo(0, e.data.payload.y); followed = scrollY; }
  });
  addEventListener('scroll', () => say('rects', { viewport: { scrollY, ...(scrollY === followed && { followed: true }) } }));
  const ready = () => say('ready', { path: location.pathname, preview: key.startsWith('broken') ? { key, mounted: false, error: 'It broke.' } : { key, mounted: true } });
  // One held says it is ready only once it is told to.
  if (key.startsWith('slow')) window.ready = ready;
  else ready();
</script>`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'theme-release-compare',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const release: ThemeReleaseUpdate = {
  name: 'Studio',
  from: '1.0.0',
  fromDigest: 'a'.repeat(64),
  version: '1.1.0',
  digest: 'b'.repeat(64),
  styling: { stylesheet: true, tokens: [], fonts: { added: ['Inter'], removed: ['Lora'] }, motion: false },
  available: [],
  kept: [],
  blocked: []
};
const updates: ThemeUpdates = { available: [], kept: [], release };

interface Win {
  calls: Array<[string, ...unknown[]]>;
  answer: unknown;
  hold: boolean;
  breaks: boolean;
  slow: boolean;
  letGo(): void;
  applied(): void;
  __show(over: object): void;
  __set(over: object): void;
  __install(): void;
  tell(event: string, payload: object): void;
}

describe.skipIf(!browserInstalled)('comparing pages before and after a theme release (#6335)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => void (await browser?.close()), 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const win = <T>(fn: (w: Win) => T) => page.evaluate(`(${fn.toString()})(window)`) as Promise<T>;
  const calls = async (name: string) => (await win((w) => w.calls)).filter((c) => c[0] === name);
  const dialog = () => page.getByRole('dialog', { name: 'Compare your pages' });
  const update = () => dialog().getByRole('button', { name: 'Update to Studio 1.1.0' });
  const held = () => update().getAttribute('aria-disabled');
  const frame = (side: 'before' | 'after') => dialog().locator(`[data-side="${side}"] iframe`);
  const body = (side: 'before' | 'after') => dialog().frameLocator(`[data-side="${side}"] iframe`).locator('body');
  const scrollOf = (side: 'before' | 'after') => body(side).evaluate('window.scrollY');

  /** Project health open on the offer, with page `at` on the canvas. */
  const open = async (at = 'p_about') => {
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: FRAME }));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(createStarterState('business', 'Harbour', false))}; window.__packs = ${json(listThemes())}; window.__updates = ${json(updates)}; window.__page = ${json(at)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('[data-item="release"]').waitFor();
  };
  const compare = () => page.getByRole('button', { name: 'Compare your pages' }).click();
  const ready = () => expect.poll(() => dialog().locator('.release-compare').getAttribute('data-state')).toBe('ready');

  it('shows the page in front before and after, at each width, scrolled together, and lets go of both as it closes', async () => {
    await open();
    expect(await calls('prepare')).toEqual([]);
    await compare();
    await ready();
    const [[, request, opening]] = await calls('prepare');
    expect(opening).toBe('w1');
    expect(request).toEqual({
      operation: {
        type: 'theme.refresh',
        release: { from: { version: '1.0.0', digest: release.fromDigest }, to: { version: '1.1.0', digest: release.digest } },
        expected: {}
      },
      revision: 1,
      pageId: 'p_about'
    });
    expect(await dialog().getByRole('combobox').inputValue()).toBe('p_about');
    expect(await dialog().innerText()).not.toMatch(/[·•|]/);
    const widths = () => Promise.all((['before', 'after'] as const).map((s) => body(s).evaluate('window.innerWidth')));
    expect(await widths()).toEqual([1280, 1280]);
    expect(await body('after').getAttribute('data-mode')).toBe('preview');

    // Scrolled together, whichever leads.
    await body('before').evaluate('window.scrollTo(0, 600)');
    await expect.poll(() => scrollOf('after')).toBe(600);
    await body('after').evaluate('window.scrollTo(0, 200)');
    await expect.poll(() => scrollOf('before')).toBe(200);

    // Past the end of the shorter page, the longer one stays where it was scrolled to.
    await body('before').evaluate('window.scrollTo(0, 2500)');
    await expect.poll(async () => Number(await scrollOf('after')) > 200).toBe(true);
    await page.evaluate('new Promise((done) => setTimeout(done, 200))');
    expect(await scrollOf('before')).toBe(2500);

    // The same two pages at a phone's width: nothing is prepared again.
    const sources = await Promise.all([frame('before').getAttribute('src'), frame('after').getAttribute('src')]);
    await dialog().getByRole('radio', { name: 'Phone' }).click();
    await expect.poll(widths).toEqual([390, 390]);
    expect(await Promise.all([frame('before').getAttribute('src'), frame('after').getAttribute('src')])).toEqual(sources);
    expect(await calls('prepare')).toHaveLength(1);

    // Another page is prepared in their place.
    await dialog().getByRole('combobox').selectOption('p_home');
    await expect.poll(async () => (await calls('prepare')).length).toBe(2);
    await ready();
    expect(await frame('after').getAttribute('title')).toBe('“Home” after the update, in Studio 1.1.0, 390 px wide');
    expect((await calls('release')).map((c) => c[1])).toHaveLength(2);

    await dialog().getByRole('button', { name: 'Close', exact: true }).last().click();
    await dialog().waitFor({ state: 'detached' });
    await expect.poll(async () => new Set((await calls('release')).map((c) => c[1])).size).toBe(4);
    expect(await calls('apply')).toEqual([]);
    await expect.poll(() => page.evaluate('document.activeElement?.textContent')).toBe('Compare your pages');
  });

  it('takes the update once both pages show the site and the release as they are now, and not before', async () => {
    await open();
    await win((w) => void (w.hold = true));
    await compare();
    await expect.poll(async () => (await calls('prepare')).length).toBe(1);
    expect(await held()).toBe('true');
    await update().click({ force: true });
    expect(await calls('apply')).toEqual([]);

    // The site changes while they are prepared: that pair is let go of as it arrives, and another is asked for.
    await win((w) => w.__show({ revision: 5 }));
    await win((w) => {
      w.hold = false;
      w.letGo();
    });
    await expect.poll(async () => (await calls('prepare')).map((c) => (c[1] as { revision: number }).revision)).toEqual([1, 5]);
    await ready();
    expect((await calls('release')).map((c) => String(c[1]).slice(0, 5)).sort()).toEqual(['after', 'befor']);
    expect(await held()).toBeNull();

    // Another release offered at the same revision: what is on screen is not it.
    const digest = 'c'.repeat(64);
    await page.evaluate((next) => (globalThis as unknown as Win).__show({ revision: 5, themeUpdates: next }), {
      ...updates,
      release: { ...release, digest }
    });
    expect(await held()).toBe('true');
    await ready();

    await update().click();
    await expect.poll(async () => (await calls('apply')).length).toBe(1);
    const [[, batch]] = await calls('apply');
    expect(batch).toMatchObject({ expectedRevision: 5, operations: [{ type: 'theme.refresh', release: { to: { digest } } }] });
    // Taken once, with the dialog held until the site shows it, then said in Project health.
    await update().click({ force: true });
    expect(await calls('apply')).toHaveLength(1);
    await win((w) => {
      w.applied();
      w.__show({ revision: 6, themeUpdates: { available: [], kept: [] } });
    });
    await dialog().waitFor({ state: 'detached' });
    await page.getByText('The site uses Studio 1.1.0 now.').waitFor();
    // An Undo offers the release again, and the comparison stays closed until it is asked for.
    await page.evaluate((u) => (globalThis as unknown as Win).__show({ revision: 7, themeUpdates: u }), updates);
    await page.locator('[data-item="release"]').waitFor();
    expect(await dialog().count()).toBe(0);
  });

  it('waits for both pages, and holds the update when it breaks a part of the page that works now', async () => {
    await open();
    await win((w) => void (w.slow = true));
    await compare();
    await frame('before').waitFor({ state: 'attached' });
    await expect.poll(() => body('before').getAttribute('data-mode')).toBe('preview');
    expect(await held()).toBe('true');
    await body('after').evaluate('window.ready()');
    await ready();
    expect(await held()).toBeNull();

    const fails = (side: 'before' | 'after', message = 'No hours given.') =>
      body(side).evaluate(`say('runtimeError', { message: ${JSON.stringify(message)}, revision: 0 })`);
    await fails('after');
    await dialog().getByText('Something on this page couldn’t be shown or run: No hours given.').waitFor();
    await dialog().getByText('Part of this page doesn’t work after the update.').waitFor();
    expect(await held()).toBe('true');
    // Another part failing on the page as it is now says nothing of this one; the same part failing there does.
    await fails('before', 'No map given.');
    await dialog().getByText('Something on this page couldn’t be shown or run: No map given.').waitFor();
    expect(await held()).toBe('true');
    await fails('before');
    await expect.poll(held).toBeNull();

    // A page that stopped loading stays so, whatever it says on its way out.
    const session = (await frame('before').getAttribute('name'))!;
    await page.evaluate((frame) => (globalThis as unknown as Win).tell('preview:load-failed', { frame }), session);
    await dialog().getByRole('alert').getByText('The page did not load.').waitFor();
    await fails('before', 'Left early.');
    await page.evaluate('new Promise((done) => setTimeout(done, 200))');
    expect(await held()).toBe('true');
    expect(await dialog().getByRole('alert').getByText('The page did not load.').count()).toBe(1);

    // Another theme installed makes main's pages out of date: they are prepared again by themselves.
    const asked = (await calls('prepare')).length;
    await win((w) => void (w.slow = false));
    await win((w) => w.__install());
    await expect.poll(async () => (await calls('prepare')).length).toBe(asked + 1);
    await ready();
  });

  it('says what failed, changes nothing, and tries again or shows another page', async () => {
    await open();
    await win((w) => {
      w.answer = {
        ok: false,
        reason: 'failed',
        message: 'The page could not be prepared: The disk is full.',
        pageId: 'p_about',
        pages: [
          { id: 'p_home', title: 'Home', route: '/' },
          { id: 'p_about', title: 'About', route: '/about/' }
        ]
      };
    });
    await compare();
    await dialog().getByRole('alert').getByText('The disk is full.').waitFor();
    expect(await held()).toBe('true');
    expect(await dialog().getByRole('combobox').isEnabled()).toBe(true);
    await dialog().getByText('Your site has not changed.').waitFor();

    // A side that can't be shown is no comparison either, and both are let go of as it is tried again.
    await win((w) => {
      w.answer = null;
      w.breaks = true;
    });
    await dialog().getByRole('button', { name: 'Try again' }).click();
    await dialog().getByRole('alert').getByText('The page could not be shown: It broke.').waitFor();
    expect(await held()).toBe('true');
    await win((w) => void (w.breaks = false));
    await dialog().getByRole('button', { name: 'Try again' }).click();
    await ready();
    expect(await held()).toBeNull();
    expect(await calls('release')).toHaveLength(2);
    expect(await calls('apply')).toEqual([]);

    // A file changed in two places holds the update, not the pages.
    await win((w) => w.__show({ conflicts: [{ path: 'siteorigin/site.json', kind: 'canonical' }] }));
    await dialog().getByText('Updating waits until each file changed in two places is settled.').waitFor();
    expect(await held()).toBe('true');
    expect(await dialog().locator('.release-compare').getAttribute('data-state')).toBe('ready');

    // The preview stopping takes the pages with it, and says why.
    await win((w) => w.__set({ runtime: { state: 'error', message: 'It stopped.' } }));
    await dialog().getByRole('alert').getByText('The pages can’t be compared while the preview isn’t running: It stopped.').waitFor();
    expect(await dialog().locator('iframe').count()).toBe(0);
  });
});
