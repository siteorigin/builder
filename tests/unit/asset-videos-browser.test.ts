/**
 * Videos in Assets (#4642): each row shows the clip's first frame and its pixel size, and an open row plays it, until
 * the row closes, another kind of asset is chosen or the sidebar shows something else. The real panel runs in a real
 * browser, over a real clip.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { findTheme } from '@catalogue/index';
import type { AssetRecord, ProjectState } from '@shared/types';
import { CLIP } from './webm-clip';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-videos.test';
const DEV = 'http://preview.asset-videos.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/AssetsPanel.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const THEME = JSON.stringify(findTheme(createStarterState('blank', 'Videos', false).site.themeId)).replace(/</g, '\\u003c');

/** The same clip two rows taller (32 × 20, still two macroblocks high), in its track and in every key frame. */
const TALLER = Buffer.from(CLIP.toString('hex').replaceAll('ba8112', 'ba8114').replaceAll('9d012a20001200', '9d012a20001400'), 'hex');

/** A tenth of a second of silence in a WebM with no picture track, so a video element reads it with no size. */
const SOUND_ONLY = Buffer.from(
  'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAIFEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggE8TbuMU6uEHFO7a1OsggHv7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiEBbAAAAAAAAFlSua/GuAQAAAAAAAGjXgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhkFfT1BVU1aqg2MuoFa7hATEtACDgQIj44OEATEtAOGRn4EBtYhAv0AAAAAAAGJkgRBV7oEAY6KTT3B1c0hlYWQBATgBQB8AAAAAABJUw2fRc3POY8CLY8WIAAAAAAAAAAFnyJlFo4dFTkNPREVSRIeMTGF2YyBsaWJvcHVzZ8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMC4xMDgwMDAwMDAAH0O2ddjngQCji4EAAIAIC+S5oLyEo4qBABWACAfGsw7Go4qBACmACAfGsw7Go4qBAD2ACAfGsw7Go4qBAFGACAfGsw7GoJahioEAZQAIB8azDsabgQd1ooQAzf5gHFO7a5G7j7OBALeK94EB8YIBkvCBAw==',
  'base64'
);

const ENTRY = [
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { Modal } from ${src('renderer/src/components/ui')};`,
  `import { Hideable } from ${src('renderer/src/lib/hideable')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'let revision = 1;',
  'let root;',
  'let url;',
  "const runtime = () => (url ? { state: 'ready', url } : { state: 'starting' });",
  "const snapshot = (state, missing) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: window.usage ?? {}, missingAssets: missing, conflicts: [], localState: {}, recentExports: [], runtime: runtime() });",
  'const draw = (hidden, dialog) => flushSync(() => root.render(h(Fragment, null, h(Hideable, { hidden }, h(AssetsPanel, { narrow: false })), dialog ? h(Modal, { title: "A dialog", onClose: () => {} }, "Words") : null)));',
  'window.so = {',
  '  mount: (state, missing, devUrl) => {',
  '    url = devUrl;',
  "    flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, missing), pageId: state.site.homePageId, leftTab: 'assets', runtime: runtime() }));",
  "    root = createRoot(document.getElementById('root'));",
  '    draw(false);',
  '  },',
  '  receive: (state) => { revision++; flushSync(() => useStore.setState({ snapshot: snapshot(state, []) })); },',
  '  hide: (hidden) => draw(hidden),',
  '  dialog: (open) => draw(false, open),',
  // Focus writing, entered for an article in the writer: the sidebar goes out of sight while its view stays chosen.
  "  focus: (on) => flushSync(() => { const post = { collectionId: 'notes', entryId: 'n1' }; useStore.setState({ post, postView: 'write', mode: 'edit', workspace: 'posts', focusWriting: on ? { opening: 'w', post } : null }); }),",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    // A held chooser never answers.
    apply: () => (path === 'on' ? () => {} : window.held && path === 'project.locateAsset' ? new Promise(() => {}) : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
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
        name: 'asset-videos',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

const video = (id: string, name: string, file = `static/assets/${id}.webm`): AssetRecord => ({
  id,
  name,
  file,
  mime: 'video/webm',
  bytes: CLIP.length,
  hash: `hash of ${file}`,
  kind: 'video',
  createdAt: '2026-01-01T00:00:00.000Z'
});

function library(...videos: AssetRecord[]): ProjectState {
  const state = createStarterState('blank', 'Videos', false);
  for (const a of videos) state.assets.assets[a.id] = a;
  return state;
}

interface Media {
  paused: boolean;
  muted: boolean;
  autoplay: boolean;
  controls: boolean;
  readyState: number;
  play(): Promise<void>;
  getAttribute(name: string): string | null;
}
type So = {
  mount(state: unknown, missing: unknown[], url: string | null): void;
  receive(state: unknown): void;
  hide(hidden: boolean): void;
  dialog(open: boolean): void;
  focus(on: boolean): void;
};
const so = <K extends keyof So>(page: Page, name: K, ...args: unknown[]) =>
  page.evaluate(
    ([n, a]) => (globalThis as unknown as { so: Record<string, (...a: unknown[]) => void> }).so[n as string](...(a as unknown[])),
    [name, args] as const
  );

describe.skipIf(!browserInstalled)('videos in Assets (#4642)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  async function open(state: ProjectState, { missing = [] as unknown[], url = DEV as string | null } = {}) {
    /** The paths the preview server was asked for. */
    const asked: string[] = [];
    const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(10_000);
    const page = await context.newPage();
    await page.route(`${DEV}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      // `flaky` is unreadable the first time it is asked for, and fine after.
      const first = !asked.includes(path);
      asked.push(path);
      if (path.includes('broken') || (path.includes('flaky') && first))
        return route.fulfill({ contentType: 'video/webm', body: 'not a video' });
      if (path.includes('sound')) return route.fulfill({ contentType: 'video/webm', body: SOUND_ONLY });
      return route.fulfill({ contentType: 'video/webm', body: path.includes('taller') ? TALLER : CLIP });
    });
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="side-panel" style="width: 280px; height: 700px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await so(page, 'mount', state, missing, url);
    await page.locator('#asset-section-tab-videos').click();
    await page.locator('.doc-item').first().waitFor();
    return { page, asked, close: () => context.close() };
  }

  const row = (page: Page, id: string) => page.locator(`[data-document="${id}"]`);
  const facts = (page: Page, id: string) => row(page, id).locator('.doc-meta');
  const media = <T>(page: Page, selector: string, read: (v: Media) => T) =>
    // oxlint-disable-next-line eslint/no-eval -- the page runs this text as written
    page.locator(selector).evaluate((el, f) => (0, eval)(`(${f})`)(el), read.toString()) as Promise<T>;

  /** Opens the row and starts its player, handing back a handle that outlives the element's removal. */
  async function playing(page: Page, id: string) {
    const toggle = row(page, id).locator('.doc-toggle');
    if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
    const player = (await row(page, id).locator('video.doc-video').elementHandle())!;
    await player.evaluate(async (v) => {
      const m = v as unknown as Media & { muted: boolean; loop: boolean };
      m.muted = true;
      m.loop = true;
      await m.play();
    });
    const paused = () => player.evaluate((v) => (v as unknown as Media).paused);
    expect(await paused()).toBe(false);
    return paused;
  }

  it('shows each first frame, still and silent, and the size beside the format', async () => {
    const { page, close } = await open(library(video('kiln', 'Kiln')));
    try {
      const thumb = '[data-document="kiln"] .doc-thumb video';
      await page.locator(`${thumb}.ready`).waitFor();
      expect(
        await media(page, thumb, (v) => ({
          src: v.getAttribute('src'),
          preload: v.getAttribute('preload'),
          muted: v.muted,
          paused: v.paused,
          autoplay: v.autoplay,
          controls: v.controls
        }))
      ).toEqual({
        src: `${DEV}/assets/kiln.webm#t=0.1`,
        preload: 'metadata',
        muted: true,
        paused: true,
        autoplay: false,
        controls: false
      });
      expect(await row(page, 'kiln').locator('.doc-thumb svg').count()).toBe(0);
      // oxlint-disable-next-line eslint/no-eval -- the page runs this text as written
      await expect.poll(() => page.locator(thumb).evaluate((el) => (0, eval)('getComputedStyle')(el).opacity)).toBe('1');
      // Its length leads its size (#6872), and each fact stays whole on a narrow row.
      expect(await facts(page, 'kiln').textContent()).toMatch(/^WebM\u00a0video, 0:04, 32\u00a0×\u00a018, /);
    } finally {
      await close();
    }
  });

  it('keeps the video glyph for a file that is missing, will not read or has no picture, and without a preview', async () => {
    const state = library(video('fine', 'Fine'), video('gone', 'Gone'), video('broken', 'Broken'), video('sound', 'Sound'));
    const { page, asked, close } = await open(state, { missing: [{ assetId: 'gone', original: true, variants: [] }] });
    try {
      // The others have been asked for and one has its frame, so what shows no picture has been tried.
      await row(page, 'fine').locator('.doc-thumb video.ready').waitFor();
      await expect.poll(() => asked).toEqual(expect.arrayContaining(['/assets/broken.webm', '/assets/sound.webm']));
      for (const id of ['gone', 'broken', 'sound']) {
        await expect.poll(() => row(page, id).locator('.doc-thumb video').count()).toBe(0);
        expect(await row(page, id).locator('.doc-thumb svg').count()).toBe(1);
        expect(await facts(page, id).textContent()).not.toContain('×');
      }
      expect(asked).not.toContain('/assets/gone.webm');
      await row(page, 'gone').locator('.doc-toggle').click();
      expect(await row(page, 'gone').locator('video.doc-video').count()).toBe(0);
      await row(page, 'broken').locator('.doc-toggle').click();
      await row(page, 'broken').getByText('The editor can’t play this video.').waitFor();
      expect(await row(page, 'broken').locator('video.doc-video').count()).toBe(0);
    } finally {
      await close();
    }
    const stopped = await open(library(video('kiln', 'Kiln')), { url: null });
    try {
      await row(stopped.page, 'kiln').locator('.doc-toggle').click();
      expect(await stopped.page.locator('video').count()).toBe(0);
      expect(await row(stopped.page, 'kiln').locator('.doc-thumb svg').count()).toBe(1);
    } finally {
      await stopped.close();
    }
  });

  it('plays an open row, and stops when the player goes or can no longer be seen', async () => {
    const state = library(video('kiln', 'Kiln'));
    state.collections.notes = {
      settings: { schemaVersion: 1, id: 'notes', name: 'Notes', fields: {} },
      entries: {
        n1: {
          schemaVersion: 1,
          id: 'n1',
          slug: 'n1',
          title: 'Note',
          publishedAt: '2026-01-01',
          draft: false,
          terms: {},
          values: {},
          body: []
        }
      }
    } as unknown as ProjectState['collections'][string];
    const { page, close } = await open(state);
    try {
      let paused = await playing(page, 'kiln');
      const player = '[data-document="kiln"] video.doc-video';
      expect(await media(page, player, (v) => [v.controls, v.getAttribute('playsinline'), v.getAttribute('preload'), v.autoplay])).toEqual([
        true,
        '',
        'metadata',
        false
      ]);
      // The editor refuses full screen and downloads, so the player offers neither, nor a floating copy.
      expect(await media(page, player, (v) => [v.getAttribute('controlslist'), v.getAttribute('disablepictureinpicture')])).toEqual([
        'nodownload nofullscreen noremoteplayback',
        ''
      ]);
      const closed = (await page.locator(player).elementHandle())!;
      await row(page, 'kiln').locator('.doc-toggle').click();
      await expect.poll(paused).toBe(true);
      // And its file is let go, so a removed player goes on loading nothing.
      expect(await closed.evaluate((v) => (v as unknown as Media).getAttribute('src'))).toBeNull();

      paused = await playing(page, 'kiln');
      await page.locator('#asset-section-tab-audio').click();
      await expect.poll(paused).toBe(true);

      await page.locator('#asset-section-tab-videos').click();
      paused = await playing(page, 'kiln');
      await so(page, 'hide', true);
      await expect.poll(paused).toBe(true);
      await so(page, 'hide', false);

      paused = await playing(page, 'kiln');
      await so(page, 'dialog', true);
      await expect.poll(paused).toBe(true);
      await so(page, 'dialog', false);

      paused = await playing(page, 'kiln');
      await so(page, 'focus', true);
      await expect.poll(paused).toBe(true);
      await so(page, 'focus', false);

      // The window goes out of sight. A change that leaves it in sight does not stop it.
      paused = await playing(page, 'kiln');
      // oxlint-disable-next-line eslint/no-eval -- the page runs this text as written
      await page.evaluate(() => (0, eval)("document.dispatchEvent(new Event('visibilitychange'))"));
      expect(await paused()).toBe(false);
      await page.evaluate(() => {
        const doc = (globalThis as unknown as { document: object & { dispatchEvent(e: unknown): void } }).document;
        Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'hidden' });
        doc.dispatchEvent(new Event('visibilitychange'));
      });
      await expect.poll(paused).toBe(true);
      // oxlint-disable-next-line eslint/no-eval -- the page runs this text as written
      await page.evaluate(() => (0, eval)('delete document.visibilityState'));

      // The file chooser for a new version stays open over it.
      await page.evaluate(() => {
        (globalThis as unknown as { held: boolean }).held = true;
      });
      paused = await playing(page, 'kiln');
      await row(page, 'kiln').getByRole('button', { name: 'Replace file…' }).click();
      await expect.poll(paused).toBe(true);
    } finally {
      await close();
    }
  });

  it('reads the size again when the file is replaced', async () => {
    const { page, asked, close } = await open(library(video('kiln', 'Kiln')));
    try {
      await expect.poll(() => facts(page, 'kiln').textContent()).toContain('32\u00a0×\u00a018');
      await so(page, 'receive', library(video('kiln', 'Kiln', 'static/assets/taller.webm')));
      await expect.poll(() => facts(page, 'kiln').textContent()).toContain('32\u00a0×\u00a020');
      await so(page, 'receive', library(video('kiln', 'Kiln', 'static/assets/broken.webm')));
      await expect.poll(() => asked).toContain('/assets/broken.webm');
      await expect.poll(() => facts(page, 'kiln').textContent()).not.toContain('×');
    } finally {
      await close();
    }
  });

  it('tells a link from a player before a video is replaced (#5986)', async () => {
    const state = library(video('kiln', 'Kiln'), video('tour', 'Tour'));
    const home = state.pages[state.site.homePageId];
    const add = (componentId: string, props: Record<string, unknown>) =>
      ({ type: 'node.insert', owner: { kind: 'page' as const, id: home.id }, componentId, props }) as const;
    const used = applyOperations(state, [add('block.video', { title: 'Tour', url: { assetId: 'kiln' } })]).state;
    const linked = applyOperations(used, [add('content.text', { body: '[Download the clip](document:kiln)' })]).state;
    const { page, close } = await open(library(video('kiln', 'Kiln'), video('tour', 'Tour')));
    try {
      // oxlint-disable-next-line eslint/no-eval -- the page runs this text as written
      await page.evaluate(() => (0, eval)('window.usage = { kiln: 2 }'));
      await so(page, 'receive', linked);
      const kiln = row(page, 'kiln');
      await expect.poll(() => kiln.locator('.doc-state').textContent()).toBe('Used in 1\u00a0player and 1\u00a0link');
      await kiln.locator('.doc-toggle').click();
      const text = () => kiln.locator('.doc-body').innerText();
      await expect.poll(text).toContain('A new file from your computer takes this one’s place in its player and link.');
      expect(await text()).toContain('Switch to another video…');
      expect(await text()).toContain('Choose another video in Assets for the player and link. This one stays.');
      expect(await kiln.locator('.doc-places .times').allTextContents()).toEqual(expect.arrayContaining(['Player', 'Link']));
      if (process.env.ASSET_SHOT) await page.locator('.side-panel').screenshot({ path: process.env.ASSET_SHOT });
    } finally {
      await close();
    }
  });

  it('holds a video element only for the rows in view', async () => {
    const many = Array.from({ length: 40 }, (_, i) => video(`v${i}`, `Clip ${String(i).padStart(2, '0')}`));
    many[1] = video('v1', 'Clip 01', 'static/assets/flaky.webm');
    const { page, close } = await open(library(...many));
    try {
      await page.locator('[data-document="v0"] .doc-thumb video.ready').waitFor();
      expect(await page.locator('.doc-thumb video').count()).toBeLessThan(25);
      expect(await row(page, 'v39').locator('.doc-thumb video').count()).toBe(0);
      await row(page, 'v39').scrollIntoViewIfNeeded();
      await row(page, 'v39').locator('.doc-thumb video.ready').waitFor();
      await expect.poll(() => row(page, 'v0').locator('.doc-thumb video').count()).toBe(0);
      // Back in view, the frame is there again, and a file that would not read the first time is tried again.
      await row(page, 'v0').scrollIntoViewIfNeeded();
      await row(page, 'v0').locator('.doc-thumb video.ready').waitFor();
      await row(page, 'v1').locator('.doc-thumb video.ready').waitFor();
    } finally {
      await close();
    }
  });
});
