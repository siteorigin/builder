/**
 * Site styles' style variations in a real browser (#4064): the look the site's values match is marked as Font pairings
 * mark theirs, the theme's own look is offered beside the variations, and a variation's own values are not counted as
 * the author's changes.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-variations.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  `import { setTokenPreviewSink } from ${src('renderer/src/lib/token-preview')};`,
  'registerPacks(window.__packs);',
  // What the canvas is told of the looks pointed at and chosen (#4594): each message, with the brand colour it shows.
  'window.told = [];',
  "const brand = (rules) => rules.flatMap((r) => r.decls).find(([n]) => n === '--so-color-brand')?.[1] ?? null;",
  // Each choice shows under an id of its own: told here by the kind of look alone, its number apart.
  "const look = (id) => id.replace(/^(variation:chosen):\\d+$/, '$1');",
  "setTokenPreviewSink({ show: (id, seq, rules, pointed) => (window.told.push(['show', look(id), seq, brand(rules), !!pointed]), true), handoff: (id, seq, revision) => window.told.push(['handoff', look(id), seq, revision]), clear: (id, seq) => window.told.push(['clear', look(id), seq]) });",
  'let revision = 0;',
  'window.palette = (previewScheme) => flushSync(() => useStore.setState({ previewScheme }));',
  "window.show = (state, readOnly) => flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: ++revision, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], readOnly } }));",
  'window.libraryChanged = (list) => { window.library = list; flushSync(() => useStore.setState((s) => ({ libraryVersion: s.libraryVersion + 1 }))); };',
  'window.busy = () => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, aiBusy: true } })));',
  // Site styles open at Basics, the section these tests are about, as the panel remembers it (#6719).
  "window.mount = (state) => { localStorage.setItem('site-styles:section', 'tok-basics'); window.show(state); flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'panel-body', style: { height: '860px', overflow: 'auto' } }, h(SiteStyles)))); };"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      // Saves are recorded, and answered as window.answer says (nothing, by default).
      if (path === 'project.apply') return (window.applied.push(args[0]), Promise.resolve(window.answer));
      // The personal style library (#5601): what window.library holds.
      if (path === 'project.savedStyles') return Promise.resolve(window.library);
      return Promise.resolve(undefined);
    }
  });
  window.builder = any('');
  window.applied = [];
  window.library = [];
`;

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
        name: 'site-variations',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/** A new site as New project makes it, with the variation chosen there. */
const created = (variation?: string): ProjectState => createStarterState('blank', 'Test Studio', false, 'foundation', variation);
const edit = (state: ProjectState, ops: EditOperation[]) => applyOperations(state, ops).state;

describe.skipIf(!browserInstalled)('Site styles’ style variations (#4064)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 400, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const call = (fn: 'mount' | 'show', state: ProjectState) => page.evaluate(`window.${fn}(${JSON.stringify(state)})`);
  const group = () => page.getByRole('group', { name: 'Style variations' });
  const tile = (name: string) => group().getByRole('button', { name: new RegExp(`^${name}`) });
  /** The tiles marked as in use, by name. */
  const pressed = () => group().locator('button[aria-pressed="true"] .ss-variation-name').allTextContents();
  /** The theme card's Review, which names how many styles have changed. */
  const changes = () => page.locator('.ss-changes-toggle');

  it('marks the variation chosen in New project as in use, with nothing counted as changed', async () => {
    await call('mount', created('terracotta'));
    await expect.poll(pressed).toEqual(['Terracotta']);
    expect(await tile('Terracotta').locator('.ss-variation-mark svg').isVisible()).toBe(true);
    expect(await group().locator('.ss-variation-mark').count()).toBe(1);
    expect(await tile('Night').getAttribute('aria-pressed')).toBe('false');
    expect(await changes().count()).toBe(0);
  });

  it('offers the theme’s own look first, in use on a site that starts from it', async () => {
    await call('mount', created());
    await expect.poll(() => group().locator('.ss-variation-name').first().textContent()).toBe('Foundation default');
    expect(await pressed()).toEqual(['Foundation default']);
  });

  it('says a variation changed since rather than in use, and counts only the author’s change', async () => {
    const state = edit(created('terracotta'), [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }]);
    // The tiles' height before the change, which the change keeps.
    await call('mount', created('terracotta'));
    await expect.poll(pressed).toEqual(['Terracotta']);
    const tileHeights = () =>
      group()
        .locator('.ss-variation')
        .evaluateAll((tiles) =>
          tiles.map((t) => Math.round((t as unknown as { getBoundingClientRect(): { height: number } }).getBoundingClientRect().height))
        );
    const before = await tileHeights();
    await call('show', state);
    await expect.poll(pressed).toEqual([]);
    // It is named by what choosing it does, and described as changed since; its badge says Changed at rest.
    const changed = group().getByRole('button', { name: 'Restore Terracotta', description: /^Changed since your site started from it\./ });
    expect(await changed.locator('.ss-variation-badge-said').textContent()).toBe('Changed');
    expect(await changed.locator('.ss-variation-badge-act').textContent()).toBe('Restore');
    // The badge is under the name, not on the samples' line, so a changed look's colours keep the shape an unchanged one's have.
    const sample = async (name: string | RegExp) =>
      (await group().getByRole('button', { name }).locator('.ss-variation-dots > span').first().boundingBox())!.width;
    expect(await sample('Restore Terracotta')).toBeCloseTo(await sample(/^Night/), 0);
    // The badge has a line of its own under the name, which every tile keeps: the tiles stay one height, changed or
    // not, and each name keeps its one line, never broken inside a word.
    const heights = await tileHeights();
    expect(new Set(heights).size).toBe(1);
    expect(heights).toEqual(before);
    const lines = await group()
      .locator('.ss-variation-name')
      .evaluateAll((names) =>
        names.map((n) => Math.round((n as unknown as { getBoundingClientRect(): { height: number } }).getBoundingClientRect().height))
      );
    expect(new Set(lines)).toEqual(new Set([18]));
    expect(await changes().textContent()).toBe('Review 1 change from Terracotta');
    await changes().click();
    const brand = page.locator('.ss-review li', { has: page.getByRole('button', { name: /^Brand/ }) });
    await expect.poll(() => brand.locator('.ss-review-was').textContent()).toMatch(/^ instead of Terracotta’s /);
    expect(await brand.locator('.reset-dot').getAttribute('aria-label')).toMatch(/^Set Brand.* back to Terracotta's #9a4521$/i);
  });

  it('counts a variation’s style put back to the theme’s since as a change', async () => {
    // As the assistant's reset of a style does: the theme's value, not the variation's.
    await call('mount', edit(created('terracotta'), [{ type: 'token.set', tokenId: 'color.brand', value: null }]));
    await expect.poll(() => changes().textContent()).toMatch(/^Review 1 change from /);
    expect(await pressed()).toEqual([]);
  });

  it('marks the theme’s own look again once the site is back to it, and the next variation once applied', async () => {
    const terracotta = created('terracotta');
    await call('mount', terracotta);
    await expect.poll(pressed).toEqual(['Terracotta']);
    await call('show', edit(terracotta, [{ type: 'theme.applyVariation', variationId: null }]));
    await expect.poll(pressed).toEqual(['Foundation default']);
    await call('show', edit(terracotta, [{ type: 'theme.applyVariation', variationId: 'night' }]));
    await expect.poll(pressed).toEqual(['Night']);
  });

  describe('pointed at or chosen, shown on the canvas before its save (#4594)', () => {
    type Told = [string, string, number, ...unknown[]];
    const told = () => page.evaluate<Told[]>('window.told');
    const applied = () => page.evaluate<number>('window.applied.length');
    /** The look the canvas shows now, by the brand colour of the last message of each kind. */
    const showing = async () => {
      const shown = new Map<string, Told>();
      for (const m of await told()) {
        const key = `${m[1]}#${m[2]}`;
        // A look pointed at is shown in place of the last one under its id, as the page does.
        if (m[0] === 'show' && m[4] === true) for (const k of shown.keys()) if (k.startsWith(`${m[1]}#`)) shown.delete(k);
        if (m[0] === 'show') shown.set(key, m);
        else if (m[0] === 'clear') shown.delete(key);
      }
      return [...shown.values()].map((m) => [m[1], m[3]]);
    };
    const brandOf = (variation: string) =>
      listThemes()
        .find((t) => t.id === 'foundation')!
        .styleVariations!.find((v) => v.id === variation)!.tokens['color.brand'];

    it('shows a tile’s look while the pointer is on it, and takes it off as it leaves, saving nothing', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      await tile('Night').hover();
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('night')]]);
      expect((await told())[0][4]).toBe(true);
      await tile('Terracotta').hover();
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('terracotta')]]);
      await page.mouse.move(390, 890);
      await expect.poll(showing).toEqual([]);
      // The look the site has shows nothing.
      await tile('Foundation default').hover();
      await page.waitForTimeout(100);
      expect(await showing()).toEqual([]);
      expect(await applied()).toBe(0);
    });

    it('shows the tile the keys move to, and Escape puts the page back while focus stays', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      await tile('Foundation default').focus();
      await page.keyboard.press('Tab');
      await expect.poll(() => page.evaluate<string | null>('document.activeElement?.textContent ?? null')).toMatch(/^Night/);
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('night')]]);
      // The first Escape is the one that puts it back, a tooltip open over the tile or not.
      await page.keyboard.press('Escape');
      await expect.poll(showing).toEqual([]);
      await page.keyboard.press('Tab');
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('terracotta')]]);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Shift+Tab');
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('terracotta')]]);
      expect(await applied()).toBe(0);
    });

    it('puts the page back on Escape wherever focus is, and keeps it back as the pointer leaves another tile', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      // The pointer on a tile, focus elsewhere and no tooltip open yet: the first Escape still puts the page back.
      await tile('Night').hover();
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('night')]]);
      await page.evaluate(`document.activeElement?.blur()`);
      await page.keyboard.press('Escape');
      await expect.poll(showing).toEqual([]);
      // Focus on one tile, the pointer on another: Escape, then the pointer leaving, brings neither back.
      await tile('Foundation default').focus();
      await page.keyboard.press('Tab');
      await tile('Terracotta').hover();
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('terracotta')]]);
      await page.keyboard.press('Escape');
      await expect.poll(showing).toEqual([]);
      await page.mouse.move(390, 890);
      await page.waitForTimeout(100);
      expect(await showing()).toEqual([]);
      expect(await applied()).toBe(0);
    });

    it('lets Escape go on to a field holding focus outside the tiles, putting the page back all the same', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      await page.evaluate(
        `(() => { const f = document.createElement('input'); f.id = 'elsewhere'; document.body.append(f); window.heard = 0; f.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.heard++; }); })()`
      );
      // Focus first, so Escape comes well inside the tooltip's delay: an open tooltip would take the key (as it does).
      await page.focus('#elsewhere');
      await tile('Night').hover();
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('night')]]);
      await page.keyboard.press('Escape');
      await expect.poll(showing).toEqual([]);
      expect(await page.evaluate<number>('window.heard')).toBe(1);
    });

    it('keeps the look chosen on the canvas, shown before the one pointed at comes off, and hands it to its save', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      await page.evaluate(`window.answer = ${JSON.stringify({ ok: true, revision: 41, workspaceKey: 'w1' })}`);
      await tile('Night').hover();
      await expect.poll(showing).toEqual([['variation:pointed', brandOf('night')]]);
      await tile('Night').click();
      await expect.poll(applied).toBe(1);
      const after = (await told()).slice(1);
      // Chosen shown first, then the look pointed at off: the page never shows the old look between them.
      expect(after.slice(0, 2).map((m) => [m[0], m[1]])).toEqual([
        ['show', 'variation:chosen'],
        ['clear', 'variation:pointed']
      ]);
      expect(after[0][3]).toBe(brandOf('night'));
      await expect.poll(async () => (await told()).at(-1)).toEqual(['handoff', 'variation:chosen', after[0][2], 41]);
      // The pointer still on the tile shows nothing more until it moves.
      await tile('Night').hover({ position: { x: 5, y: 5 } });
      await page.waitForTimeout(100);
      expect(await showing()).toEqual([['variation:chosen', brandOf('night')]]);
    });

    it('takes a look chosen off when its save is refused', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      await page.evaluate(`window.answer = ${JSON.stringify({ ok: false, revision: 1, errors: ['Refused'] })}`);
      await tile('Night').click();
      await expect.poll(applied).toBe(1);
      await expect.poll(async () => (await told()).at(-1)?.slice(0, 2)).toEqual(['clear', 'variation:chosen']);
      await page.mouse.move(390, 890);
      await expect.poll(showing).toEqual([]);
    });

    it('shows nothing while the assistant is changing the project', async () => {
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      await page.evaluate('window.busy()');
      await tile('Night').hover();
      await page.waitForTimeout(100);
      expect(await told()).toEqual([]);
    });
  });
  describe('the author’s own color schemes (#5601)', () => {
    const theme = listThemes().find((t) => t.id === 'foundation')!;
    /** A color scheme as the library lists it: Foundation's colors with `brand`. */
    const scheme = (name: string, brand: string, id = 'ss_0123456789abcdef') => ({
      id,
      name,
      savedAt: '2026-12-12T00:00:00.000Z',
      theme: { id: 'foundation', name: 'Foundation' },
      kind: 'scheme',
      colors: {
        ...Object.fromEntries(theme.tokens.filter((t) => t.group === 'color').map((t) => [t.id, t.value])),
        'color.brand': brand
      }
    });
    const withLibrary = (list: unknown[]) => page.evaluate(`window.library = ${JSON.stringify(list)}`);
    const ops = () => page.evaluate<{ operations: EditOperation[] }[]>('window.applied');

    it('lists the theme’s schemes after its variations, then the add card, and leaves out saved styles and other themes’', async () => {
      await withLibrary([
        scheme('Coast', '#0a7a8f'),
        { ...scheme('Elsewhere', '#000000', 'ss_aaaaaaaaaaaaaaaa'), theme: { id: 'other', name: 'Other' } },
        {
          id: 'ss_bbbbbbbbbbbbbbbb',
          name: 'Whole site',
          savedAt: '2026-12-12T00:00:00.000Z',
          theme: { id: 'foundation', name: 'Foundation' },
          styles: { overrides: {}, themeTokens: {}, custom: [] }
        }
      ]);
      await call('mount', created());
      await expect
        .poll(() => group().locator('.ss-variation-name').allTextContents())
        .toEqual(['Foundation default', ...theme.styleVariations!.map((v) => v.name), 'Coast', 'Add scheme']);
      // Its samples are its colors, as a variation's are; it keeps the tiles' one height.
      const dots = await tile('Coast')
        .locator('.ss-variation-dots > span')
        .evaluateAll((spans) => spans.map((d) => (d as unknown as { style: { background: string } }).style.background));
      expect(dots).toContain('rgb(10, 122, 143)');
      const heights = await group()
        .locator('.ss-variation')
        .evaluateAll((tiles) =>
          tiles.map((t) => Math.round((t as unknown as { getBoundingClientRect(): { height: number } }).getBoundingClientRect().height))
        );
      expect(new Set(heights).size).toBe(1);
      expect(await group().getByRole('button', { name: 'Manage Coast' }).getAttribute('aria-haspopup')).toBe('menu');
      // The add card asks for a name, showing the site's colors it keeps.
      await group().locator('[data-variation-add]').click();
      await page.locator('[data-testid="color-scheme-dialog"] [data-scheme-name]').waitFor();
      expect(await page.locator('[data-testid="color-scheme-dialog"] .ss-scheme-colors > span').count()).toBe(4);
    });

    it('marks a scheme in use over the theme’s own look when they differ only in a color no variation sets', async () => {
      const outline = scheme('Outline', theme.tokens.find((t) => t.id === 'color.brand')!.value as string);
      (outline.colors as Record<string, unknown>)['color.button-secondary'] = '#123456';
      await withLibrary([outline]);
      await call('mount', edit(created(), [{ type: 'token.set', tokenId: 'color.button-secondary', value: '#123456' }]));
      await expect.poll(pressed).toEqual(['Outline']);
      // A scheme with every color of the theme's own look leaves the ring on the theme's card.
      await withLibrary([scheme('Same', theme.tokens.find((t) => t.id === 'color.brand')!.value as string)]);
      await call('mount', created());
      await expect.poll(async () => (await group().locator('[data-own-scheme]').count()) === 1).toBe(true);
      expect(await pressed()).toEqual(['Foundation default']);
      // And on a variation's: a scheme with all of Night's colors leaves the ring on Night.
      const night = theme.styleVariations!.find((v) => v.id === 'night')!;
      const nightly = scheme('Nightly', night.tokens['color.brand'] as string);
      for (const [id, value] of Object.entries(night.tokens))
        if (id.startsWith('color.')) (nightly.colors as Record<string, unknown>)[id] = value;
      await withLibrary([nightly]);
      await call('mount', created('night'));
      await expect.poll(async () => (await group().locator('[data-own-scheme]').count()) === 1).toBe(true);
      expect(await pressed()).toEqual(['Night']);
    });

    it('chooses a scheme as one change, marks it in use once the site has its colors, and Changed once one is edited', async () => {
      const coast = scheme('Coast', '#0a7a8f');
      await withLibrary([coast]);
      await call('mount', created('night'));
      await expect.poll(pressed).toEqual(['Night']);
      await page.evaluate(`window.answer = ${JSON.stringify({ ok: true, revision: 9, workspaceKey: 'w1' })}`);
      await tile('Coast').click();
      await expect.poll(async () => (await ops()).length).toBe(1);
      expect((await ops())[0].operations).toEqual([
        { type: 'token.applyColorScheme', schemeId: coast.id, name: 'Coast', colors: coast.colors }
      ]);
      const onCoast = edit(created('night'), (await ops())[0].operations);
      await call('show', onCoast);
      await expect.poll(pressed).toEqual(['Coast']);
      expect(await tile('Coast').locator('.ss-variation-mark svg').isVisible()).toBe(true);
      await call('show', edit(onCoast, [{ type: 'token.set', tokenId: 'color.brand', value: '#123456' }]));
      await expect.poll(pressed).toEqual([]);
      const changed = group().getByRole('button', { name: 'Restore Coast' });
      expect(await changed.locator('.ss-variation-badge-said').textContent()).toBe('Changed');
      await changed.click();
      await expect.poll(async () => (await ops()).length).toBe(2);
      expect((await ops())[1].operations[0]).toMatchObject({ type: 'token.applyColorScheme', schemeId: coast.id });
      // In use and recorded, choosing it again changes nothing; once the library has new colors or a new name for it,
      // choosing it records them.
      await call('show', onCoast);
      await expect.poll(pressed).toEqual(['Coast']);
      await tile('Coast').click();
      await page.waitForTimeout(100);
      expect(await ops()).toHaveLength(2);
      await page.evaluate(`window.libraryChanged(${JSON.stringify([{ ...coast, name: 'Coastline' }])})`);
      await expect.poll(pressed).toEqual(['Coastline']);
      await tile('Coastline').click();
      await expect.poll(async () => (await ops()).length).toBe(3);
      expect((await ops())[2].operations[0]).toMatchObject({ type: 'token.applyColorScheme', name: 'Coastline' });
    });

    it('shows a scheme on the canvas while it is pointed at, saving nothing, and its new colors once it is updated', async () => {
      await withLibrary([scheme('Coast', '#0a7a8f')]);
      await call('mount', created());
      await expect.poll(pressed).toEqual(['Foundation default']);
      const shown = () => page.evaluate<(string | null)[]>("window.told.filter((m) => m[0] === 'show' && m[4]).map((m) => m[3])");
      await tile('Coast').hover();
      await expect.poll(async () => (await shown()).at(-1)).toBe('#0a7a8f');
      await page.evaluate(`window.libraryChanged(${JSON.stringify([scheme('Coast', '#1f4e79')])})`);
      await expect.poll(async () => (await shown()).at(-1)).toBe('#1f4e79');
      expect(await ops()).toEqual([]);
    });

    it('says why schemes can’t be added or changed in a project open read-only, rather than showing dead buttons', async () => {
      await withLibrary([scheme('Coast', '#0a7a8f')]);
      await call('mount', created());
      await expect.poll(() => group().locator('[data-variation-add]').count()).toBe(1);
      await page.evaluate(`window.show(${JSON.stringify(created())}, { reason: 'This project is open in another window.' })`);
      await expect.poll(() => group().locator('[data-variation-add]').count()).toBe(0);
      expect(await group().getByRole('button', { name: 'Manage Coast' }).count()).toBe(0);
      expect(await tile('Coast').isDisabled()).toBe(true);
      expect(await group().locator('.ss-variation-held').textContent()).toBe('This project is open in another window.');
    });

    it('closes a scheme dialog left open when the project turns read-only', async () => {
      await withLibrary([scheme('Coast', '#0a7a8f')]);
      await call('mount', created());
      await group().getByRole('button', { name: 'Manage Coast' }).click();
      await page.getByRole('menuitem', { name: /^Remove/ }).click();
      await page.locator('[data-testid="color-scheme-dialog"]').waitFor();
      await page.evaluate(`window.show(${JSON.stringify(created())}, { reason: 'This project is open in another window.' })`);
      await page.locator('[data-testid="color-scheme-dialog"]').waitFor({ state: 'detached' });
    });
  });
});
