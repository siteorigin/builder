/**
 * An image's description typed and still focused when the author turns on Decorative image, or removes the image, is
 * kept (#1393): the field saves on leaving it, and the switch's write right after must build on that save rather than on
 * the value the editor last drew, which still has the old description until the edit comes back from the project.
 * The real editor runs in a real browser, under a parent that applies each change a moment later, as the project does.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { sampleAssetId } from '@engine/theme-content';
import type { AssetRecord, ImageValue, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://image-decorative.test';
const DEV = 'http://preview.image-decorative.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/Inspector.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

/** The site's theme, registered in the page as the app registers its themes at launch: its sample pictures among them. */
const THEME = JSON.stringify(findTheme(createStarterState('blank', 'Decorative', false).site.themeId)).replace(/</g, '\\u003c');

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks([window.__theme]);',
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ImageEditor } from ${src('renderer/src/panels/PropEditors')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { FieldHome } from ${src('renderer/src/components/ui')};`,
  `import { readCarriedAlts } from ${src('renderer/src/lib/carried-alts')};`,
  "const snapshot = (state) => ({ workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } });',
  'window.writes = [];',
  'window.store = useStore;',
  // The project: each change is applied a while after it is made, as an edit comes back from the main process. Until
  // then the editor is drawn again at once with the value as it was (a copy, as another snapshot would bring it).
  'function Host({ state, start }) {',
  '  const [value, setValue] = useState(start);',
  // Props the field's placement gives the editor, changed while it is open (the header's name shown or not, #4081).
  '  const [given, setGiven] = useState({});',
  '  window.give = setGiven;',
  '  window.value = () => value;',
  // Another window's change, heard while the author types.
  '  window.replace = setValue;',
  '  const editor = h(ImageEditor, { value, state, title: "Image", ...given, onChange: (v) => { window.writes.push(v); setValue((was) => ({ ...was })); setTimeout(() => setValue(v), 150); } });',
  // A field in a placement, as the Inspector gives one: its place is what an unchecked description is kept by (#6482).
  '  return window.home ? h(FieldHome, { root: window.home }, editor) : editor;',
  '}',
  // `local`: the workspace state the opening starts with, its kept checks read as opening a project reads them.
  'window.image = (state, start, local = {}) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: { ...snapshot(state), localState: local }, carriedAlts: readCarriedAlts(state, local.carriedAlts), runtime: { state: 'ready', url: " +
    JSON.stringify(DEV) +
    ' } }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Host, { state, start })));",
  '};'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      // The workspace state the editor saves, as main would keep it for the next opening.
      if (path === 'project.saveLocalState') window.saves.push(args[0]);
      return path === 'on' ? () => {} : Promise.resolve(undefined);
    }
  });
  window.saves = [];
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
        name: 'image-decorative',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The image editor did not bundle');
  return chunk.code;
}

function project(): ProjectState {
  const state = createStarterState('business', 'Decorative', false);
  for (const id of Object.keys(state.assets.assets)) delete state.assets.assets[id];
  state.assets.assets.hero = {
    id: 'hero',
    name: 'Hero',
    file: 'static/assets/hero.png',
    mime: 'image/png',
    bytes: 2000,
    width: 96,
    height: 72,
    hash: 'hero',
    kind: 'image',
    createdAt: new Date(Date.UTC(2026, 0, 1)).toISOString()
  } as AssetRecord;
  return state;
}

describe.skipIf(!browserInstalled)(
  'An image description still being typed survives the Decorative switch (#1393)',
  { timeout: 30_000 },
  () => {
    let browser: Browser;
    let script: string;
    let context: BrowserContext;
    let page: Page;
    let errors: string[];

    beforeAll(async () => {
      [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);

    beforeEach(async () => {
      context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
      context.setDefaultTimeout(5_000);
      page = await context.newPage();
      errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
            })
      );
      await page.goto(`${SITE}/`);
      await page.evaluate(([s, v]) => (globalThis as unknown as { image(s: unknown, v: unknown): void }).image(s, v), [
        project() as unknown,
        { assetId: 'hero', alt: 'Old description' } satisfies ImageValue
      ] as const);
    });
    afterEach(async () => {
      await context?.close();
      expect(errors).toEqual([]);
    });

    const writes = () => page.evaluate<ImageValue[]>('window.writes');
    const settled = () => page.evaluate<ImageValue>('window.value()');
    const description = () => page.getByRole('textbox', { name: 'Alt text' });
    const decorative = () => page.getByRole('switch', { name: 'Decorative image' });

    it('keeps the new description when Decorative is clicked straight from the field, and shows it again when cleared', async () => {
      await description().fill('A new description');
      await decorative().click();
      await expect.poll(settled).toEqual({ assetId: 'hero', alt: 'A new description', decorative: true });
      // Both writes carry the description just typed: the save on leaving the field, then the switch.
      expect((await writes()).map((w) => w.alt)).toEqual(['A new description', 'A new description']);
      await decorative().click();
      await expect.poll(settled).toEqual({ assetId: 'hero', alt: 'A new description', decorative: false });
      expect(await description().inputValue()).toBe('A new description');
    });

    it('builds the switch on an image another window put there while the description was typed, not on the typing', async () => {
      await description().fill('Red barn');
      await page.evaluate("window.replace({ assetId: 'hero', alt: 'City skyline' })");
      await decorative().click();
      // The description's save is still made, for the project to check against where typing began (and hold); the
      // switch builds on the image shown, not on that save.
      expect(await writes()).toEqual([
        { assetId: 'hero', alt: 'Red barn' },
        { assetId: 'hero', alt: 'City skyline', decorative: true }
      ]);
    });

    it('builds on what the project shows once the description came back, an Undo of it included', async () => {
      await description().fill('A new description');
      await description().blur();
      await expect.poll(settled).toEqual({ assetId: 'hero', alt: 'A new description' });
      await page.evaluate("window.replace({ assetId: 'hero', alt: 'Old description' })");
      await decorative().click();
      expect((await writes()).at(-1)).toEqual({ assetId: 'hero', alt: 'Old description', decorative: true });
    });

    it('says why a picture needs no description in place of it and the switch, and keeps both for when it does (#4081)', async () => {
      const why = 'Beside the site name, it needs no description.';
      await page.evaluate(`window.give({ undescribed: ${JSON.stringify(why)} })`);
      await expect.poll(() => page.getByText(why).count()).toBe(1);
      expect(await description().count()).toBe(0);
      expect(await decorative().count()).toBe(0);
      // The picture can still be changed or removed.
      expect(await page.getByRole('button', { name: 'Remove image' }).count()).toBe(1);
      await page.evaluate('window.give({})');
      expect(await description().inputValue()).toBe('Old description');
      expect(await decorative().isChecked()).toBe(false);
      expect(await page.getByText(why).count()).toBe(0);
      expect(await writes()).toEqual([]);
    });

    it('keeps the new description when the image is removed straight from the field', async () => {
      await description().fill('A new description');
      await page.getByRole('button', { name: 'Remove image' }).click();
      await expect.poll(settled).toMatchObject({ assetId: null, alt: 'A new description' });
      expect((await writes()).at(-1)).toMatchObject({ assetId: null, alt: 'A new description' });
    });
  }
);

/**
 * Replacing a picture keeps a description written for its use, and drops one that came with the old picture: its
 * suggestion, or a bundled sample photo's, which would describe someone else's living room on the author's photo (#2288).
 */
describe.skipIf(!browserInstalled)(
  'A picture chosen in place of a sample photo leaves its description behind (#2288)',
  { timeout: 30_000 },
  () => {
    const SAMPLE = 'A bright living room with oak furniture and linen curtains';
    /** Foundation's sample photo with that description, under the ID a project gives it. */
    const HERO = sampleAssetId('foundation', 'hero');
    let browser: Browser;
    let script: string;
    let context: BrowserContext;
    let page: Page;
    let errors: string[];

    /** The Business starter's hero photo, as a new project has it, and a photo of the author's with no suggestion. */
    function library(): ProjectState {
      const state = project();
      state.assets.assets[HERO] = {
        ...state.assets.assets.hero,
        id: HERO,
        name: 'Hero interior',
        hash: HERO,
        altSuggestion: SAMPLE
      } as AssetRecord;
      state.assets.assets.own = {
        ...state.assets.assets.hero,
        id: 'own',
        name: 'Our clinic',
        hash: 'own',
        originalName: 'clinic.jpg'
      } as AssetRecord;
      delete state.assets.assets.hero;
      return state;
    }

    beforeAll(async () => {
      [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    }, 120_000);
    afterAll(async () => {
      await browser?.close();
    }, 60_000);

    beforeEach(async () => {
      context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
      context.setDefaultTimeout(5_000);
      page = await context.newPage();
      errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
      await page.route(`${SITE}/**`, (route) =>
        new URL(route.request().url()).pathname === '/app.js'
          ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
            })
      );
      await page.goto(`${SITE}/`);
    });
    afterEach(async () => {
      await context?.close();
      expect(errors).toEqual([]);
    });

    const mount = (start: ImageValue, state = library()) =>
      page.evaluate(([s, v]) => (globalThis as unknown as { image(s: unknown, v: unknown): void }).image(s, v), [
        state as unknown,
        start
      ] as const);
    const settled = () => page.evaluate<ImageValue>('window.value()');
    // The note under the description, not the announcement read out with it.
    const kept = () => page.locator('.insp-check');
    const replaceWithOwn = async (start: ImageValue, state?: ProjectState) => {
      await mount(start, state);
      await page.getByRole('button', { name: start.assetId ? 'Change…' : 'Choose image…', exact: true }).click();
      await page
        .locator('.insp-image-pop [role="option"]', { hasText: 'Our clinic' })
        .or(page.getByRole('option', { name: /^Our clinic/ }))
        .first()
        .click();
      await expect.poll(settled).toMatchObject({ assetId: 'own' });
    };

    it('drops the sample photo’s description, and says nothing was kept', async () => {
      await replaceWithOwn({ assetId: HERO, alt: SAMPLE });
      expect((await settled()).alt).toBe('');
      expect(await kept().count()).toBe(0);
    });

    it('drops it from a starter made without its photos, whose picture has the words and no file', async () => {
      await replaceWithOwn({ assetId: null, alt: SAMPLE });
      expect((await settled()).alt).toBe('');
    });

    it('drops it from the sample photo when the library no longer suggests those words for it', async () => {
      const state = library();
      delete state.assets.assets[HERO].altSuggestion;
      await replaceWithOwn({ assetId: HERO, alt: SAMPLE }, state);
      expect((await settled()).alt).toBe('');
    });

    it('asks nothing of a kept description while the new picture needs none, and flags it once it does (#4081)', async () => {
      // A logo removed beside the site name keeps its description, shown while there is no picture.
      await mount({ assetId: null, alt: 'Our waiting room' });
      const why = 'Beside the site name, it needs no description.';
      await page.evaluate(`window.give({ undescribed: ${JSON.stringify(why)} })`);
      expect(await page.getByRole('textbox', { name: 'Alt text' }).inputValue()).toBe('Our waiting room');
      await page.getByRole('button', { name: 'Choose image…', exact: true }).click();
      await page
        .locator('.insp-image-pop [role="option"]', { hasText: 'Our clinic' })
        .or(page.getByRole('option', { name: /^Our clinic/ }))
        .first()
        .click();
      await expect.poll(settled).toEqual({ assetId: 'own', alt: 'Our waiting room' });
      await expect.poll(() => page.getByText(why).count()).toBe(1);
      expect(await kept().count()).toBe(0);
      expect(await page.getByText(/kept from the previous image/).count()).toBe(0);
      // Shown alone, it needs its description, and the one kept is flagged to be checked.
      await page.evaluate('window.give({})');
      await expect.poll(() => kept().count()).toBeGreaterThan(0);
    });

    it('keeps a description the author wrote, flagged to be checked', async () => {
      await replaceWithOwn({ assetId: HERO, alt: 'Our waiting room' });
      expect((await settled()).alt).toBe('Our waiting room');
      await expect.poll(() => kept().count()).toBeGreaterThan(0);
    });
  }
);

/**
 * A picture chosen in place of another keeps the description written for that one, and the Inspector asks whether it
 * still fits until it is checked or changed (#6482). Left unanswered, the question is kept with the project's
 * workspace by the field's place, so a restart asks it again; once checked, it is never asked again.
 */
describe.skipIf(!browserInstalled)('An unchecked kept description is asked again after a restart (#6482)', { timeout: 30_000 }, () => {
  const HOME = 'page:home:n_hero:image';
  const WORDS = 'A laminated bun torn open between slices of sourdough';
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  function library(): ProjectState {
    const state = project();
    state.assets.assets.landscape = { ...state.assets.assets.hero, id: 'landscape', name: 'Landscape', hash: 'landscape' } as AssetRecord;
    return state;
  }

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${DEV}/**`, (route) => route.fulfill({ contentType: 'image/png', body: PNG }));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><aside class="dock" style="width: 340px; height: 760px; overflow: auto"><div id="dock-panel-inspect"><div id="root"></div></div></aside><script>${BRIDGE}window.home = ${JSON.stringify(HOME)};window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /** Start the app afresh (a restart: nothing of the last run is left in the page) and open the project. */
  const launch = async (start: ImageValue, local: Record<string, unknown> = {}) => {
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, v, l]) => (globalThis as unknown as { image(s: unknown, v: unknown, l: unknown): void }).image(s, v, l), [
      library() as unknown,
      start,
      local
    ] as const);
  };
  const settled = () => page.evaluate<ImageValue>('window.value()');
  const lastSave = () => page.evaluate<Record<string, unknown>>("window.saves.filter((s) => 'carriedAlts' in s).at(-1)");
  const stillFits = () => page.getByRole('button', { name: 'It still fits' });
  const replaced: ImageValue = { assetId: 'landscape', alt: WORDS };

  /** Replace the photo with the landscape, which has no description of its own, and leave the question unanswered. */
  async function replaceAndQuit() {
    await launch({ assetId: 'hero', alt: WORDS });
    await page.getByRole('button', { name: 'Change…', exact: true }).click();
    await page
      .locator('.insp-image-pop [role="option"]', { hasText: 'Landscape' })
      .or(page.getByRole('option', { name: /^Landscape/ }))
      .first()
      .click();
    await expect.poll(settled).toEqual(replaced);
    await expect.poll(() => stillFits().count()).toBe(1);
    const saved = await lastSave();
    expect(saved).toEqual({ carriedAlts: [{ field: HOME, ...replaced }] });
    return saved;
  }

  it('asks again after a restart, and not once the kept words are confirmed', async () => {
    const saved = await replaceAndQuit();
    await launch(replaced, saved);
    await expect.poll(() => stillFits().count()).toBe(1);
    expect(await page.locator('.insp-check').count()).toBeGreaterThan(0);
    await stillFits().click();
    await expect.poll(() => stillFits().count()).toBe(0);
    const checked = await lastSave();
    expect(checked).toEqual({ carriedAlts: [] });
    await launch(replaced, checked);
    expect(await page.getByRole('textbox', { name: 'Alt text' }).inputValue()).toBe(WORDS);
    expect(await stillFits().count()).toBe(0);
  });

  it('lets the question go when the words are edited after a restart', async () => {
    const saved = await replaceAndQuit();
    await launch(replaced, saved);
    await expect.poll(() => stillFits().count()).toBe(1);
    await page.getByRole('textbox', { name: 'Alt text' }).fill('A green valley under morning mist');
    await page.getByRole('textbox', { name: 'Alt text' }).blur();
    await expect.poll(() => stillFits().count()).toBe(0);
    // The kept words are let go, not left to come back with an Undo of the edit after another restart.
    expect(await lastSave()).toEqual({ carriedAlts: [] });
    await launch({ ...replaced, alt: 'A green valley under morning mist' }, await lastSave());
    expect(await stillFits().count()).toBe(0);
  });

  it('keeps the question when an edit of the words is held while the AI works', async () => {
    const saved = await replaceAndQuit();
    await launch(replaced, saved);
    await expect.poll(() => stillFits().count()).toBe(1);
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, aiBusy: true } }))');
    await page.getByRole('textbox', { name: 'Alt text' }).fill('A green valley under morning mist');
    await page.getByRole('textbox', { name: 'Alt text' }).blur();
    // Held, the edit may yet be discarded: the kept words are still to check.
    expect(await page.evaluate('window.store.getState().carriedAlts')).toEqual([{ field: HOME, ...replaced }]);
    expect(await page.evaluate("window.saves.filter((s) => 'carriedAlts' in s).length")).toBe(0);
  });

  it('asks nothing of the picture an Undo of the replacement put back', async () => {
    const saved = await replaceAndQuit();
    await launch({ assetId: 'hero', alt: WORDS }, saved);
    expect(await page.getByRole('textbox', { name: 'Alt text' }).inputValue()).toBe(WORDS);
    expect(await stillFits().count()).toBe(0);
    expect(await page.locator('.insp-check').count()).toBe(0);
  });
});
