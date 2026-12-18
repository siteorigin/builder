/**
 * The Components tab (#3469), in a real browser with the editor's stylesheets: its four groups, search, each filter
 * (Code only in Developer mode), both empty states, and selecting a card, which selects nothing on the page but lists
 * where it is used, each a way there. Edit with AI on one of the author's own designs opens it in Component Studio with
 * the chat ready for the request (#3471). A live session's guest browses it read-only (#3472). Copy (#3473): from a
 * card's button, its menu and ⌘C, with the arrow keys and Enter, and Copy original or Copy your version.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { SavedComponent } from '@shared/api';
import type { OwnerRef, ProjectState } from '@shared/types';
import { findTheme, getTheme, listThemes, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { otherReleaseSections } from '../../src/renderer/src/lib/other-release-sections';
import { restorePacks } from './fixtures/packs';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://components-panel.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ComponentsPanel } from ${renderer('panels/ComponentsPanel')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const snapshot = { state: window.__project, revision: 1, workspaceKey: window.__key, conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], readOnly: window.__readOnly };',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot, pageId: window.__project.site.homePageId, leftTab: 'components', modal: null, selection: null, settings: { ...(useStore.getState().settings ?? {}), developerMode: window.__dev, ai: { enabled: true } } }));",
  'window.store = useStore;',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'side-panel', style: { width: '320px', height: '100vh', display: 'flex' } }, h(ComponentsPanel))));"
].join('\n');

/**
 * The preload bridge: every call answers nothing, as a function or a promise alike, except the personal library,
 * which answers what the test saved.
 */
const BRIDGE = `
  window.__copies = [];
  // Copy component (#3473) is held as the app holds it, and recorded.
  const copied = (definitionId) => {
    window.__copies.push(definitionId);
    const def = window.__project.components[definitionId];
    return { ok: true, copy: { kind: 'component', id: 'cp_' + window.__copies.length, projectId: window.__project.manifest.projectId, definitionId, label: def ? def.name : definitionId, role: 'section' } };
  };
  const answer = (path, args) => (path === 'project.savedComponents' ? window.__saved : path === 'project.copyComponent' ? copied(args[0]) : null);
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { const p = Promise.resolve(answer(path, args)); const r = () => undefined; r.then = p.then.bind(p); r.catch = p.catch.bind(p); r.finally = p.finally.bind(p); return r; }
  });
  window.builder = any('');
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
        name: 'components-panel',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the panel did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

const page$ = (id: string): OwnerRef => ({ kind: 'page', id });

/** A business site with a Promo design placed on Home, an AI-made Hero band placed nowhere, and a Badge code component. */
function withComponents(): ProjectState {
  const s0 = createStarterState('business', 'Acme', false);
  const home = page$(s0.site.homePageId);
  let r = applyOperations(s0, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: r.results[0].nodeId as string, name: 'Promo' }]);
  const promo = r.results[0].definitionId as string;
  r = applyOperations(r.state, [{ type: 'component.createCode', name: 'Badge', source: '<span class="badge">New</span>\n' }]);
  const s = structuredClone(r.state);
  s.components.pc_ai = {
    ...structuredClone(s.components[promo]),
    id: 'pc_ai',
    name: 'Hero band',
    description: 'A tall opening band',
    tags: ['banner'],
    provenance: { createdBy: 'ai' }
  };
  return s;
}

const SAVED: SavedComponent[] = [
  {
    id: 'sc_zebra0001',
    digest: 'a'.repeat(24),
    name: 'Zebra band',
    role: 'section',
    kind: 'managed',
    code: false,
    savedAt: '2026-11-01T00:00:00.000Z',
    from: 'Old site',
    category: 'commerce',
    tags: ['zebrine']
  }
];

describe.skipIf(!browserInstalled)('the Components tab (#3469)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /** `guest`: the host's project as a live session's guest is shown it, a viewer's read-only. */
  const load = async (
    state: ProjectState,
    { dev = false, saved = SAVED, guest }: { dev?: boolean; saved?: SavedComponent[]; guest?: 'viewer' | 'collaborator' } = {}
  ) => {
    page = await (await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__packs = ${json(listThemes())}; window.__saved = ${json(saved)}; window.__dev = ${json(dev)}; window.__key = ${json(guest ? 'remote:join-1' : 'w1')}; window.__readOnly = ${json(guest === 'viewer' ? { reason: 'The host has made you a viewer.' } : null)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    // A page that never draws the panel says why.
    await page
      .getByRole('heading', { name: 'Components', exact: true })
      .waitFor({ timeout: 15_000 })
      .catch((e: Error) => {
        throw new Error(`${e.message}\n${errors.join('\n')}`);
      });
  };

  // A group's name, without the count beside it.
  const groupNames = () => page.locator('.cmp-group h4 .cmp-group-label').allTextContents();
  const cards = (group: string) => page.getByRole('list', { name: group, exact: true }).locator('.cmp-card strong').allTextContents();
  // The Show menu, and choosing in it by its options' values (all, used, unused, ai, code, kind:…).
  const show = () => page.locator('.components-panel').getByRole('combobox', { name: 'Show', exact: true });
  const filter = (value: string) => show().selectOption(value);
  // The theme group's cards shown, across its parts (On this site, and each catalogue category open or narrowed).
  const themeCards = () => page.locator('.cmp-group[data-group="theme"] .cmp-card strong').allTextContents();
  const themeGroup = () => page.locator('.cmp-group[data-group="theme"]');
  const search = () => page.getByRole('searchbox', { name: 'Search components' });

  it('lists the four groups, each card with its reach and at most one badge', async () => {
    await load(withComponents());
    await expect.poll(groupNames).toEqual(['Your components', 'Header and footer', 'Saved across projects', 'Theme components']);
    expect(await cards('Your components')).toEqual(['Badge', 'Hero band', 'Promo']);
    expect(await cards('Header and footer')).toEqual(['Footer', 'Header']);
    expect((await themeCards()).length).toBeGreaterThan(5);
    expect(await cards('Saved across projects')).toEqual(['Zebra band']);
    const card = (name: string) => page.locator('.cmp-card', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
    await expect.poll(() => card('Promo').locator('.cmp-reach').textContent()).toBe('On 1 page');
    expect(await card('Promo').locator('.badge').count()).toBe(0);
    expect(await card('Hero band').locator('.badge').allTextContents()).toEqual(['Made with AI']);
    // That it is code is Developer mode's to say.
    expect(await card('Badge').locator('.badge').count()).toBe(0);
    expect(await card('Zebra band').locator('.cmp-reach').textContent()).toBe('From Old site');
    // Each group's heading counts its components.
    expect(await page.locator('.cmp-group[data-group="own"] .cmp-count').textContent()).toBe(', 3');
    // Every card has one badge at most.
    for (const n of await page.evaluate<number[]>(
      '[...document.querySelectorAll(".cmp-card")].map((c) => c.querySelectorAll(".badge").length)'
    ))
      expect(n).toBeLessThanOrEqual(1);
    // Pictures: a project component's thumbnail, the theme's preview (or its sketch) for the theme's.
    expect(await card('Promo').locator('.component-thumb[data-definition-id]').count()).toBe(1);
    expect(await themeGroup().locator('.component-thumb').count()).toBeGreaterThan(0);
  });

  it('searches names, descriptions, tags and categories, the personal library’s included', async () => {
    await load(withComponents());
    await search().fill('promo');
    // The theme's group shows only while something of its matches, so the project's own are compared here.
    const projectGroups = async () => (await groupNames()).filter((n) => n !== 'Theme components');
    await expect.poll(projectGroups).toEqual(['Your components']);
    expect(await cards('Your components')).toEqual(['Promo']);
    await search().fill('opening band');
    await expect.poll(projectGroups).toEqual(['Your components']);
    expect(await cards('Your components')).toEqual(['Hero band']);
    await search().fill('zebrine');
    await expect.poll(projectGroups).toEqual(['Saved across projects']);
    expect(await cards('Saved across projects')).toEqual(['Zebra band']);
    // Its category, by the word the editor shows for it (commerce is Shop).
    await search().fill('shop');
    await expect.poll(() => cards('Saved across projects')).toEqual(['Zebra band']);
    expect(await cards('Your components')).toEqual([]);
  });

  it('filters by In use, Unused and Made with AI on this site, and by kind, and offers Code only in Developer mode', async () => {
    await load(withComponents());
    expect(await show().locator(':scope > option').allTextContents()).toEqual([
      'All components',
      'In use on this site',
      'Unused on this site',
      'Made with AI'
    ]);
    await filter('used');
    await expect.poll(() => show().inputValue()).toBe('used');
    await expect.poll(() => cards('Your components')).toEqual(['Promo']);
    expect(await groupNames()).not.toContain('Saved across projects');
    // Unused on this site: the personal library is neither, so it goes too.
    await filter('unused');
    await expect.poll(() => cards('Your components')).toEqual(['Badge', 'Hero band']);
    expect(await groupNames()).not.toContain('Saved across projects');
    // By kind: the theme's categories, by the words the editor shows for them (commerce is Shop).
    expect(await show().locator('optgroup[label="By kind"] > option').allTextContents()).toContain('Shop');
    await filter('kind:commerce');
    await expect.poll(() => cards('Saved across projects')).toEqual(['Zebra band']);
    expect(await cards('Your components')).toEqual([]);
    await filter('ai');
    await expect.poll(groupNames).toEqual(['Your components']);
    expect(await cards('Your components')).toEqual(['Hero band']);
    await filter('all');
    await expect.poll(groupNames).toEqual(['Your components', 'Header and footer', 'Saved across projects', 'Theme components']);
    await page.context().close();

    await load(withComponents(), { dev: true });
    await filter('code');
    // Every code component, the theme's among them; nothing saved here is code.
    await expect.poll(() => cards('Your components')).toEqual(['Badge']);
    expect(await groupNames()).not.toContain('Saved across projects');
  });

  it('names the theme, lists what the site has from it, and the rest of its catalogue by category, each closed until opened', async () => {
    await load(withComponents());
    const theme = themeGroup();
    await expect.poll(() => theme.locator('.cmp-source strong').textContent()).toBe(findTheme(withComponents().site.themeId)!.name);
    expect(await theme.getByRole('button', { name: 'Manage themes' }).count()).toBe(1);
    const here = await cards('Theme components: On this site');
    expect(here.length).toBeGreaterThan(0);
    // The catalogue's categories, closed: none of its cards shown yet.
    expect(await theme.locator('.cmp-card[data-source="catalog"]').count()).toBe(0);
    const toggles = theme.locator('.cmp-section-toggle');
    expect(await toggles.count()).toBeGreaterThan(1);
    const first = toggles.first();
    expect(await first.getAttribute('aria-expanded')).toBe('false');
    await first.click();
    await expect.poll(() => first.getAttribute('aria-expanded')).toBe('true');
    expect(await theme.locator('.cmp-card[data-source="catalog"]').count()).toBeGreaterThan(0);
    // The keyboard: Left closes it, Right opens it, Right again goes to its first card, Left back to its row.
    await first.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => first.getAttribute('aria-expanded')).toBe('false');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => first.getAttribute('aria-expanded')).toBe('true');
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate('document.activeElement?.dataset.source')).toBe('catalog');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => page.evaluate('document.activeElement?.classList.contains("cmp-section-toggle")')).toBe(true);
    // Manage themes opens Settings at Themes.
    await theme.getByRole('button', { name: 'Manage themes' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'settings', tab: 'themes' });
  });

  it('keeps the theme’s whole name beside Manage themes in a narrow sidebar, wrapping rather than clipping it (#5241)', async () => {
    await load(withComponents());
    await themeGroup().locator('.cmp-source strong').waitFor();
    // Each part's box: whether it is clipped (its content wider than it), and where it sits.
    const measure = () =>
      page.evaluate(`(() => {
        const el = document.querySelector('.cmp-group[data-group="theme"] .cmp-source');
        const box = (sel) => {
          const node = el.querySelector(sel);
          const r = node.getBoundingClientRect();
          return { clipped: node.scrollWidth > node.clientWidth + 1, left: r.left, right: r.right, top: r.top };
        };
        const r = el.getBoundingClientRect();
        return { source: { left: r.left, right: r.right }, name: box('.cmp-source-name'), strong: box('strong'), act: box('.cmp-source-act') };
      })()`) as Promise<
        Record<'name' | 'strong' | 'act', { clipped: boolean; left: number; right: number; top: number }> & {
          source: { left: number; right: number };
        }
      >;
    // A roomy sidebar: one row, Manage themes at the end of it.
    const wide = await measure();
    expect(wide.strong.clipped).toBe(false);
    expect(Math.abs(wide.act.top - wide.name.top)).toBeLessThan(2);
    // The narrowest sidebar (200px at 1200x780): the name stays whole, and Manage themes moves under it, still whole.
    await page.evaluate("document.querySelector('.side-panel').style.width = '200px'");
    await expect
      .poll(async () => {
        const m = await measure();
        return m.source.right - m.source.left;
      })
      .toBeLessThan(200);
    const narrow = await measure();
    expect(narrow.name.clipped).toBe(false);
    expect(narrow.strong.clipped).toBe(false);
    expect(narrow.act.clipped).toBe(false);
    expect(narrow.act.left).toBeGreaterThanOrEqual(narrow.source.left);
    expect(narrow.act.right).toBeLessThanOrEqual(narrow.source.right);
    expect(narrow.act.top).toBeGreaterThanOrEqual(narrow.name.top + 8);
    // At the end of its own line, where it sat beside the name.
    expect(narrow.source.right - narrow.act.right).toBeLessThan(16);
    // The list keeps room for the taller heading, so the catalogue's jump lands under it rather than behind it.
    const head = (await page.evaluate(`document.querySelector('.cmp-group[data-group="theme"] .cmp-group-head').offsetHeight`)) as number;
    expect(head).toBeGreaterThan(64);
    await expect
      .poll(() => page.evaluate(`parseFloat(getComputedStyle(document.querySelector('.cmp-body')).scrollPaddingTop)`))
      .toBeGreaterThanOrEqual(head + 8);
  });

  it('shows each category’s matches under a plain heading while a search narrows the list, and finds by the theme’s name', async () => {
    await load(withComponents());
    const name = findTheme(withComponents().site.themeId)!.name;
    await search().fill(name);
    await expect.poll(() => themeGroup().locator('.cmp-card[data-source="catalog"]').count()).toBeGreaterThan(0);
    expect(await themeGroup().locator('.cmp-section-toggle').count()).toBe(0);
    expect(await themeGroup().locator('h5.cmp-section-head').count()).toBeGreaterThan(1);
    expect(await groupNames()).toEqual(['Theme components']);
    // The status line says what was found.
    await expect
      .poll(() => page.locator('.components-panel [role="status"]').first().textContent())
      .toMatch(new RegExp(`^\\d+ components match “${name}”\\.$`));
  });

  it('offers the theme’s updates as one row to review, and the card’s menu to review them too', async () => {
    const s = withComponents();
    const placed = Object.values(s.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;
    await load(s);
    await page.evaluate(
      `window.store.setState((st) => ({ snapshot: { ...st.snapshot, themeUpdates: { available: [{ id: ${JSON.stringify(placed.id)} }], kept: [] } } }))`
    );
    const row = page.locator('.cmp-updates');
    await expect.poll(() => row.textContent()).toBe('1 theme updateReview');
    await row.click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'health', section: 'updates' });
  });

  it('leads to Project health when a theme update left components without copy editing and no update is due (#4997)', async () => {
    const s = withComponents();
    // Foundation 9.0.0 installed in place of the release the project was made with, and nothing it can update to.
    const committed = getTheme('foundation');
    const newer: ThemePack = {
      ...committed,
      version: '9.0.0',
      components: committed.components.map((c) => ({ ...c, provenance: { ...c.provenance!, packVersion: '9.0.0' } }))
    };
    const none = { available: [], kept: [] };
    registerPacks([newer, ...(await restorePacks()).filter((p) => p.id !== 'foundation')]);
    let stranded: number;
    try {
      stranded = otherReleaseSections(s, none).held.length;
      await load(s);
    } finally {
      await restorePacks();
    }
    expect(stranded).toBeGreaterThan(1);
    const row = page.locator('.cmp-updates');
    await page.evaluate(`window.store.setState((st) => ({ snapshot: { ...st.snapshot, themeUpdates: ${JSON.stringify(none)} } }))`);
    await expect.poll(() => row.textContent()).toBe(`${stranded} components without copy editingReview`);
    expect(await row.getAttribute('aria-label')).toBe(`${stranded} components without copy editing or outlines: review`);
    await row.click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'health', section: 'updates' });
    // An update due is the row's to say first.
    await page.evaluate('window.store.setState({ modal: null })');
    const placed = Object.values(s.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;
    await page.evaluate(
      `window.store.setState((st) => ({ snapshot: { ...st.snapshot, themeUpdates: { available: [{ id: ${JSON.stringify(placed.id)} }], kept: [] } } }))`
    );
    await expect.poll(() => row.textContent()).toBe('1 theme updateReview');
  });

  it('opens the author’s own in Component Studio, and only chooses a saved card, leaving the page’s selection', async () => {
    await load(withComponents());
    // Something selected on the page stays selected when a saved card is chosen.
    const onPage = await page.evaluate<unknown>(
      '(() => { const s = window.store.getState(); const st = s.snapshot.state; const home = st.pages[st.site.homePageId]; const ref = { owner: { kind: "page", id: home.id }, instancePath: [], nodeId: home.rootIds[0] }; window.store.setState({ selection: ref }); return ref; })()'
    );
    const zebra = page.locator('.cmp-card[data-source="saved"]', { hasText: 'Zebra band' });
    await zebra.click();
    await expect.poll(() => zebra.getAttribute('aria-pressed')).toBe('true');
    expect(await page.evaluate('window.store.getState().selection')).toEqual(onPage);
    expect(await page.evaluate('window.store.getState().definitionMode')).toBeNull();
    // Promo opens in Component Studio, with the tab still beside it and its card the one chosen.
    const promo = page.locator('.cmp-card[data-source="own"]', { hasText: 'Promo' });
    await promo.click();
    await expect.poll(() => promo.getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('.cmp-card[aria-pressed="true"]').count()).toBe(1);
    expect(
      await page.evaluate(
        '(() => { const s = window.store.getState(); return [s.definitionMode?.definitionId === s.snapshot.state.components[Object.keys(s.snapshot.state.components).find((id) => s.snapshot.state.components[id].name === "Promo")].id, !!s.definitionMode?.studio, s.leftTab]; })()'
      )
    ).toEqual([true, true, 'components']);
    // Kept through a search that hides it, and there again after.
    await search().fill('zebra');
    await expect.poll(() => promo.count()).toBe(0);
    await search().fill('');
    await expect.poll(() => promo.getAttribute('aria-pressed')).toBe('true');
  });

  it('offers Edit with AI on the author’s own designs, which opens the studio with the chat ready and the draft kept (#3471)', async () => {
    await load(withComponents());
    const ai = () =>
      page.evaluate<string[]>(
        '[...document.querySelectorAll(".cmp-row")].filter((r) => r.querySelector(".cmp-ai")).map((r) => r.querySelector(".cmp-card strong").textContent)'
      );
    // Managed designs of the project's own only: never a code one outside Developer mode, the theme's or a saved one.
    await expect.poll(ai).toEqual(['Hero band', 'Promo']);
    const promo = page.getByRole('button', { name: 'Edit Promo with AI', exact: true });
    // Reachable by Tab from the list's one tab stop, the chosen card, though it shows only for the card pointed at or focused.
    await page.locator('.cmp-card', { hasText: 'Badge' }).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => page.locator('.cmp-card', { hasText: 'Promo' }).getAttribute('aria-pressed')).toBe('true');
    // Insert (#6828) first, then Edit with AI.
    await page.keyboard.press('Tab');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Insert Promo');
    await page.keyboard.press('Tab');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Edit Promo with AI');
    await expect.poll(() => page.evaluate('getComputedStyle(document.activeElement).opacity')).toBe('1');
    const def = await page.evaluate<string>(
      'Object.values(window.store.getState().snapshot.state.components).find((d) => d.name === "Promo").id'
    );
    // A draft already written, and the chat last left in Ask on the whole site.
    await page.evaluate(
      'window.store.setState({ chatDrafts: { c1: "Make it warmer" }, chatMode: "ask", chatTargetSite: "x", aiOpen: false })'
    );
    const before = Date.now();
    await promo.click();
    const s = await page.evaluate<Record<string, any>>(
      '(() => { const s = window.store.getState(); return { definitionMode: s.definitionMode, aiOpen: s.aiOpen, chatMode: s.chatMode, chatTargetSite: s.chatTargetSite, chatContextEnabled: s.chatContextEnabled, selection: s.selection, chatFocus: s.chatFocus, chatDrafts: s.chatDrafts, pageId: s.pageId }; })()'
    );
    expect(s.definitionMode).toMatchObject({ definitionId: def });
    expect(s.definitionMode.studio).toBeTruthy();
    expect(s).toMatchObject({
      aiOpen: true,
      chatMode: 'edit',
      chatTargetSite: null,
      chatContextEnabled: { page: true, scope: 'selection' },
      selection: null,
      chatDrafts: { c1: 'Make it warmer' }
    });
    expect(s.chatFocus).toMatchObject({ workspaceKey: 'w1', pageId: s.pageId });
    expect(s.chatFocus.at).toBeGreaterThanOrEqual(before);
    await page.context().close();

    // Code too, in Developer mode; and a read-only project offers it, unavailable.
    await load(withComponents(), { dev: true });
    await expect.poll(ai).toEqual(['Badge', 'Hero band', 'Promo']);
    await page.evaluate('window.store.setState({ snapshot: { ...window.store.getState().snapshot, readOnly: { reason: "test" } } })');
    await expect
      .poll(() => page.getByRole('button', { name: 'Edit Promo with AI', exact: true }).getAttribute('aria-disabled'))
      .toBe('true');
    await page.getByRole('button', { name: 'Edit Promo with AI', exact: true }).click({ force: true });
    expect(await page.evaluate('window.store.getState().definitionMode')).toBeNull();
    await page.context().close();

    // Not offered with AI features off.
    await load(withComponents());
    await page.evaluate('window.store.setState({ settings: { ...window.store.getState().settings, ai: { enabled: false } } })');
    await expect.poll(() => page.locator('.cmp-ai').count()).toBe(0);
  });

  it('offers New component and Build with AI when the site has none of its own', async () => {
    await load(createStarterState('business', 'Acme', false), { saved: [] });
    const empty = page.locator('.cmp-group[data-group="own"] .cmp-empty');
    await expect.poll(() => empty.isVisible()).toBe(true);
    // The empty personal library says how to keep a component for every project (#6828).
    expect(await groupNames()).toEqual(['Your components', 'Header and footer', 'Saved across projects', 'Theme components']);
    // Build with AI opens Create component to build one with the AI; New component opens it to start blank.
    await empty.getByRole('button', { name: 'Build with AI' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-component', build: true });
    await page.evaluate('window.store.setState({ modal: null })');
    await empty.getByRole('button', { name: 'Start blank' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-component' });
    // The header offers both, whatever the site has.
    await page.evaluate('window.store.setState({ modal: null })');
    const head = page.locator('.components-panel .panel-head');
    await head.getByRole('button', { name: 'Build a component with AI' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-component', build: true });
    await page.evaluate('window.store.setState({ modal: null })');
    await head.getByRole('button', { name: 'New component' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-component' });
  });

  it('says a section on the page can become one, with and without AI (#4160)', async () => {
    await load(createStarterState('business', 'Acme', false), { saved: [] });
    const empty = page.locator('.cmp-group[data-group="own"] .cmp-empty');
    const pointer = 'Right-click the section or group on the page or in Layers and choose Create component.';
    await expect.poll(() => empty.innerText()).toContain(pointer);
    await page.evaluate('window.store.setState({ settings: { ...window.store.getState().settings, ai: { enabled: false } } })');
    await expect.poll(() => empty.getByRole('button', { name: 'New component' }).count()).toBe(1);
    expect(await empty.innerText()).toContain(pointer);
    // Nothing is selected, so there is nothing to make one from.
    expect(await empty.getByRole('button', { name: 'Create from selection…' }).count()).toBe(0);
  });

  it('offers to create one from a selection that can become a component (#4160)', async () => {
    const start = createStarterState('business', 'Acme', false);
    const owner = page$(start.site.homePageId);
    // The starter's sections are the theme's configured ones, each of which can become a component.
    const [first, second, locked] = start.pages[owner.id].rootIds;
    const other = Object.keys(start.pages).find((id) => id !== owner.id && start.pages[id].rootIds.length)!;
    const r = applyOperations(start, [{ type: 'node.setLocked', owner, nodeId: locked, locked: true }]);
    await load(r.state, { saved: [] });
    const offer = page.locator('.cmp-empty').getByRole('button', { name: 'Create from selection…' });
    const ref = (nodeId: string) => ({ owner, instancePath: [] as string[], nodeId });
    const set = (patch: object) => page.evaluate(`window.store.setState(${json(patch)})`);

    await set({ selection: ref(first) });
    await offer.click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'create-component', ref: ref(first) });
    await set({ modal: null });
    // It follows the selection: the one selected now, not the first it was offered for.
    await set({ selection: ref(second) });
    await offer.click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'create-component', ref: ref(second) });
    await set({ modal: null });

    // Not for several layers together, a locked layer, a part inside a placement, or another page's.
    const refused = [
      { selection: ref(first), layerSet: { owner, ids: [first, second], anchor: first } },
      { selection: ref(locked) },
      { selection: { owner, instancePath: [first], nodeId: second } },
      // A section another page has, as eligible there as any.
      { selection: { owner: page$(other), instancePath: [], nodeId: start.pages[other].rootIds[0] } },
      // A theme component's preview covers the page the selection is on.
      { selection: ref(first), componentPreview: { opening: 'w1', id: 'hero.split' } }
    ];
    for (const patch of refused) {
      await set({ selection: ref(first), layerSet: null, componentPreview: null });
      await expect.poll(() => offer.count()).toBe(1);
      await set(patch);
      await expect.poll(() => offer.count()).toBe(0);
    }
  });

  it('points a read-only project at nothing it can’t do (#4160)', async () => {
    const start = createStarterState('business', 'Acme', false);
    const owner = page$(start.site.homePageId);
    const [nodeId] = start.pages[owner.id].rootIds;
    await load(start, { saved: [] });
    const empty = page.locator('.cmp-group[data-group="own"] .cmp-empty');
    await page.evaluate(`window.store.setState({ selection: ${json({ owner, instancePath: [], nodeId })} })`);
    await expect.poll(() => empty.getByRole('button', { name: 'Create from selection…' }).count()).toBe(1);
    expect(await empty.innerText()).toContain('Right-click');
    await page.evaluate("window.store.setState({ snapshot: { ...window.store.getState().snapshot, readOnly: { reason: 'Read-only.' } } })");
    await expect.poll(() => empty.getByRole('button', { name: 'Create from selection…' }).count()).toBe(0);
    expect(await empty.textContent()).not.toContain('Right-click');
  });

  /**
   * The business site with the Promo also in the Notes archive layout and needed by the Badge's code: places the host
   * opens and a guest can't.
   */
  function withLayout(): ProjectState {
    const s = withComponents();
    const promo = Object.values(s.components).find((d) => d.name === 'Promo')!.id;
    let r = applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'notes',
        name: 'Notes',
        kind: 'editorial',
        route: '/notes/',
        pages: { detail: true, archive: true }
      },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    ]);
    r = applyOperations(r.state, [{ type: 'node.insert', owner: { kind: 'archive', id: 'notes' }, parentId: null, definitionId: promo }]);
    const out = structuredClone(r.state);
    Object.values(out.components).find((d) => d.name === 'Badge')!.dependencies = [promo];
    return out;
  }
  const promoCard = () => page.locator('.cmp-card[data-source="own"]', { hasText: 'Promo' });
  const places = (name: string) => page.getByRole('group', { name: `Where ${name} is used`, exact: true });
  const LAYOUT = 'Collection layouts are the host’s to open in a live session.';

  it.each([
    ['the host', undefined],
    ['a collaborator', 'collaborator'],
    ['a viewer', 'viewer']
  ] as const)(
    'lists where the selected card is used for %s, and View on page goes there with the tab left open (#3472)',
    async (_who, guest) => {
      const state = withLayout();
      await load(state, { guest, saved: [] });
      // Nothing listed until a card is selected.
      expect(await page.locator('[data-cmp-places]').count()).toBe(0);
      await promoCard().click();
      const home = places('Promo').getByRole('button', { name: 'Home', exact: true });
      await home.waitFor();
      expect(await home.getAttribute('aria-description')).toBe('View on page');
      expect(await home.getAttribute('aria-disabled')).toBeNull();
      // The layout is the host's to open: a guest sees it listed, and why it can't go there.
      const layout = places('Promo').getByRole('button', { name: 'Notes archive layout', exact: true });
      expect(await layout.getAttribute('aria-description')).toBe(guest ? LAYOUT : 'Open the layout');
      expect(await layout.getAttribute('aria-disabled')).toBe(guest ? 'true' : null);
      // So is the component whose code places it, outside Developer mode by its name, shown in this list.
      const code = places('Promo').getByRole('button', { name: 'Used by Badge', exact: true });
      expect(await code.getAttribute('aria-description')).toBe('Show Badge in this list');
      expect(await code.getAttribute('aria-disabled')).toBeNull();
      // The selected card's row holds the card, Insert (#6828) for all but a viewer, the host's Edit with AI (#3471),
      // Copy and More (#3473), and its places: nothing else to act on.
      const row = page.locator('.cmp-row', { has: promoCard() });
      expect(await row.locator('.cmp-ai').count()).toBe(guest ? 0 : 1);
      expect(await row.locator('.cmp-insert').count()).toBe(guest === 'viewer' ? 0 : 1);
      expect(await row.getByRole('button').count()).toBe(
        (guest === 'viewer' ? 1 : guest ? 2 : 5) + (await places('Promo').getByRole('button').count())
      );
      expect(await places('Promo').getByRole('button').count()).toBe(3);
      if (guest) {
        // Still reached from the keyboard, to hear why.
        for (const [row, why] of [[layout, LAYOUT]] as const) {
          await row.focus();
          await page.keyboard.press('Enter');
          await expect.poll(() => page.evaluate('window.store.getState().toasts.at(-1)?.text')).toBe(why);
        }
        expect(await page.evaluate('window.store.getState().selection')).toBeNull();
        expect(await page.evaluate('window.store.getState().definitionMode')).toBeNull();
      }
      // View on page selects the placement on its page, and the tab stays open with its card selected.
      await page.evaluate('window.store.setState({ pageId: "elsewhere" })');
      await home.click();
      const homeId = state.site.homePageId;
      const placed = state.pages[homeId].rootIds.find(
        (id) =>
          state.pages[homeId].nodes[id].kind === 'instance' &&
          (state.pages[homeId].nodes[id] as { definitionId: string }).definitionId ===
            Object.values(state.components).find((d) => d.name === 'Promo')!.id
      );
      await expect.poll(() => page.evaluate('window.store.getState().pageId')).toBe(homeId);
      expect(await page.evaluate('window.store.getState().selection')).toEqual({
        owner: { kind: 'page', id: homeId },
        instancePath: [],
        nodeId: placed
      });
      expect(await page.evaluate('window.store.getState().leftTab')).toBe('components');
      expect(await promoCard().getAttribute('aria-pressed')).toBe('true');
      // Used by Badge chooses Badge, and puts the keyboard on it.
      await code.click();
      await expect
        .poll(() => page.evaluate('document.activeElement?.dataset.key'))
        .toBe(`def:${Object.values(state.components).find((d) => d.name === 'Badge')!.id}`);
      // A component placed nowhere lists nothing: its reach line already says so.
      await page.locator('.cmp-card[data-source="own"]', { hasText: 'Hero band' }).click();
      await expect.poll(() => page.locator('[data-cmp-places]').count()).toBe(0);
    }
  );

  it.each(['viewer', 'collaborator'] as const)(
    'lets a %s browse the site’s components read-only, each of its own sketched (#3472)',
    async (guest) => {
      await load(withComponents(), { guest, saved: [] });
      // The personal library is this computer's own, not the host's: the remote shell lists none.
      await expect.poll(groupNames).toEqual(['Your components', 'Header and footer', 'Theme components']);
      expect(await cards('Your components')).toEqual(['Badge', 'Hero band', 'Promo']);
      expect(await cards('Header and footer')).toEqual(['Footer', 'Header']);
      expect((await themeCards()).length).toBeGreaterThan(5);
      // Badges and reach as the host has them.
      const card = (name: string) => page.locator('.cmp-card', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) });
      await expect.poll(() => card('Promo').locator('.cmp-reach').textContent()).toBe('On 1 page');
      expect(await card('Hero band').locator('.badge').allTextContents()).toEqual(['Made with AI']);
      // The project's own are sketched, never asked of the host's preview; the theme's keep their pictures.
      for (const name of ['Badge', 'Hero band', 'Promo'])
        expect(await card(name).locator('.component-thumb').getAttribute('data-thumb')).toBe('sketch');
      expect(await themeGroup().locator('.component-thumb').count()).toBeGreaterThan(0);
      // Search and filters work as they do for the host.
      await filter('used');
      await expect.poll(() => cards('Your components')).toEqual(['Promo']);
      await filter('all');
      // Nothing that makes or changes a definition: not Edit with AI either, though AI is on here (#3471).
      expect(await page.locator('.cmp-ai').count()).toBe(0);
      expect(
        await page
          .locator('.components-panel')
          .getByRole('button', {
            name: /^(New component|Build with AI|Build a component with AI|Start blank|Manage themes|Copy|Copy component|Copy .+|More for .+|Edit with AI|Edit .+ with AI…?|Make an editable copy…?|Rename…?|Delete component…?|Duplicate…)$/
          })
          .count()
      ).toBe(0);
    }
  );

  it('tells a guest the site has none of its own, and offers nothing to make one (#3472)', async () => {
    await load(createStarterState('business', 'Acme', false), { guest: 'collaborator', saved: [] });
    const empty = page.locator('.cmp-group[data-group="own"] .cmp-empty');
    await expect.poll(() => empty.textContent()).toBe('This site has no components of its own yet.');
    expect(await empty.getByRole('button').count()).toBe(0);
    expect(
      await page
        .locator('.components-panel')
        .getByRole('button', { name: /New component|Build with AI|Build a component with AI|Start blank/ })
        .count()
    ).toBe(0);
  });

  it('starts a first code component from the Code filter, empty of the site’s own or empty altogether (#4120)', async () => {
    await load(createStarterState('blank', 'Acme', false), { dev: true, saved: [] });
    await filter('code');
    // The theme's code components fill the list, and the site's own group says it has none.
    const own = page.locator('.cmp-group[data-group="own"]');
    await expect.poll(() => own.textContent()).toContain('This site has no code components of its own.');
    expect(await page.getByRole('button', { name: 'New code component' }).count()).toBe(1);
    await own.getByRole('button', { name: 'New code component' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-code' });
    // Not while a search narrows the list to matches.
    await search().fill('hero');
    await expect.poll(() => page.getByRole('button', { name: 'New code component' }).count()).toBe(0);
    // Not over a read-only project, where the button is there to be seen but does nothing.
    await search().fill('');
    await page.evaluate(`window.store.setState((s) => ({ modal: null, snapshot: { ...s.snapshot, readOnly: { reason: 'Held.' } } }))`);
    await expect.poll(() => own.getByRole('button', { name: 'New code component' }).isDisabled()).toBe(true);
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, readOnly: undefined } }))');
    // A search the Code filter finds nothing for offers it too.
    await search().fill('nothing like this');
    const empty = page.locator('.cmp-empty[data-empty="search"]');
    await expect.poll(() => empty.textContent()).toContain('No code components match');
    await page.evaluate('window.store.setState({ modal: null })');
    await empty.getByRole('button', { name: 'New code component' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-code' });
    // Another filter's empty list offers no code.
    await filter('ai');
    await expect.poll(() => empty.textContent()).toContain('made with AI');
    expect(await page.getByRole('button', { name: 'New code component' }).count()).toBe(0);
  });

  it('counts a code header or footer of the site’s own as its code (#4120)', async () => {
    const state = createStarterState('blank', 'Acme', false);
    const header = Object.values(state.components).find((d) => d.kind === 'code' && d.category === 'shell')!;
    state.components.pc_shell = { ...structuredClone(header), id: 'pc_shell', name: 'My header', owner: 'project' };
    await load(state, { dev: true, saved: [] });
    await filter('code');
    await expect.poll(() => cards('Header and footer')).toContain('My header');
    expect(await page.getByRole('button', { name: 'New code component' }).count()).toBe(0);
  });

  it('says when a search finds nothing, offers to build it with the AI, and Clear search and Show all each undo their own', async () => {
    await load(withComponents());
    await filter('ai');
    await search().fill('nothing like this');
    const empty = page.locator('.cmp-empty[data-empty="search"]');
    await expect.poll(() => empty.textContent()).toContain('No components made with AI match “nothing like this”.');
    expect(await groupNames()).toEqual([]);
    // Build it with the AI, named as it was searched for.
    await empty.getByRole('button', { name: 'Build “nothing like this” with AI' }).click();
    expect(await page.evaluate('window.store.getState().modal')).toEqual({ kind: 'new-component', build: true, name: 'nothing like this' });
    await page.evaluate('window.store.setState({ modal: null })');
    // Clear search clears the words alone, and gives the keyboard back to the search.
    await empty.getByRole('button', { name: 'Clear search' }).click();
    await expect.poll(() => search().inputValue()).toBe('');
    expect(await show().inputValue()).toBe('ai');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Search components');
    await expect.poll(groupNames).toEqual(['Your components']);
    // Show all ends the filter, and gives the keyboard to Show.
    await filter('used');
    await search().fill('nothing like this');
    // With words searched for too, it says it clears the filter, not that it shows everything.
    await empty.getByRole('button', { name: 'Clear filter' }).click();
    await expect.poll(() => show().inputValue()).toBe('all');
    expect(await search().inputValue()).toBe('nothing like this');
    expect(await page.evaluate('document.activeElement?.tagName')).toBe('SELECT');
  });

  const card = (name: string) => page.locator('.cmp-row', { has: page.locator('.cmp-card strong', { hasText: new RegExp(`^${name}$`) }) });
  const copies = () => page.evaluate<string[]>('window.__copies');
  const idOf = (name: string) =>
    page.evaluate<string>(`Object.values(window.__project.components).find((d) => d.name === ${JSON.stringify(name)}).id`);
  const toasts = () => page.evaluate<string[]>('window.store.getState().toasts.map((t) => t.text)');

  it('copies a card’s component from its Copy button, and says what is copied at the tab’s foot', async () => {
    await load(withComponents());
    expect(await page.locator('.cmp-copied').count()).toBe(0);
    await card('Promo').hover();
    await card('Promo').getByRole('button', { name: 'Copy Promo' }).click();
    await expect.poll(copies).toEqual([await idOf('Promo')]);
    await expect.poll(() => page.locator('.cmp-copied-name').textContent()).toBe('Copied Promo');
    expect(await page.locator('.cmp-copied-hint').textContent()).toMatch(/^Paste on any page with /);
    await expect.poll(toasts).toContainEqual(expect.stringMatching(/^Copied Promo\. Paste it on any page/));
    // The card it was copied from is the one selected, and keeps the keyboard: the arrows go on from it.
    expect(await card('Promo').locator('.cmp-card').getAttribute('aria-pressed')).toBe('true');
    expect(await page.evaluate('document.activeElement?.dataset.key')).toBe(`def:${await idOf('Promo')}`);
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => card('Hero band').locator('.cmp-card').getAttribute('aria-pressed')).toBe('true');
    // The list's one tab stop follows the selection.
    expect(await card('Hero band').locator('.cmp-card').getAttribute('tabindex')).toBe('0');
    expect(await card('Promo').locator('.cmp-card').getAttribute('tabindex')).toBe('-1');
  });

  it('moves the selection with the arrow keys, copies the selected card with ⌘C and opens one of the author’s own with Enter', async () => {
    await load(withComponents());
    const own = page.getByRole('list', { name: 'Your components', exact: true }).locator('.cmp-card');
    // The list is one tab stop: the first card, until one is selected.
    expect(await page.evaluate<number>('[...document.querySelectorAll(".cmp-card")].filter((c) => c.tabIndex === 0).length')).toBe(1);
    await own.first().focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => card('Hero band').locator('.cmp-card').getAttribute('aria-pressed')).toBe('true');
    expect(await page.evaluate('document.activeElement?.querySelector("strong")?.textContent')).toBe('Hero band');
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(copies).toEqual(['pc_ai']);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => card('Promo').locator('.cmp-card').getAttribute('aria-pressed')).toBe('true');
    await page.keyboard.press('Enter');
    await expect.poll(() => page.evaluate('window.store.getState().definitionMode?.definitionId')).toBe(await idOf('Promo'));
    // A click opens one too (#3470); the card's menu, from Shift+F10, offers it with Copy.
    await page.evaluate('window.store.setState({ definitionMode: null })');
    await card('Hero band').locator('.cmp-card').click();
    await expect.poll(() => page.evaluate('window.store.getState().definitionMode?.definitionId')).toBe('pc_ai');
    await page.evaluate('window.store.setState({ definitionMode: null })');
    await card('Badge').locator('.cmp-card').focus();
    await page.keyboard.press('Shift+F10');
    // Each with its key: Enter opens, ⌘C copies (Badge is code, so no Edit with AI outside Developer mode).
    await expect.poll(() => page.getByRole('menu').count()).toBe(1);
    const items = await page.evaluate<string[]>(
      `[...document.querySelectorAll('[role="menu"] [role="menuitem"]')].map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.kbd').forEach((k) => k.remove()); return c.textContent.replace(/\\s+/g, ' ').trim(); })`
    );
    // Then what manages it: Rename, Save to the personal library, and Delete set apart last; no Duplicate, as a copy of
    // code is code to edit, Developer mode's.
    expect(items[0]).toBe('Open in Component Studio');
    expect(items).toContain('Copy');
    expect(items.some((i) => i.startsWith('Rename…'))).toBe(true);
    expect(items.some((i) => i.startsWith('Save to personal library'))).toBe(true);
    expect(items.some((i) => i.startsWith('Duplicate'))).toBe(false);
    expect(items.at(-1)).toMatch(/^Delete component/);
    expect(await page.getByRole('menu').locator('.kbd').count()).toBe(2);
    await page.getByRole('menu').getByRole('menuitem', { name: /^Copy/ }).click();
    await expect.poll(copies).toEqual(['pc_ai', await idOf('Badge')]);
  });

  it.each(['viewer', 'collaborator'] as const)(
    'gives a %s no Copy and no card menu: ⌘C, Enter, a click and the context menu copy and open nothing (#3472)',
    async (guest) => {
      await load(withComponents(), { guest, saved: [] });
      expect(await page.locator('.cmp-copy, .cmp-more, .cmp-ai').count()).toBe(0);
      // A collaborator still adds the site's own components to the page, as Insert let them (#6828); a viewer adds nothing.
      expect((await page.locator('.cmp-insert').count()) > 0).toBe(guest === 'collaborator');
      const promo = card('Promo').locator('.cmp-card');
      await promo.focus();
      await page.keyboard.press('ControlOrMeta+c');
      // ⌘C selects the card it was pressed on and copies nothing, the page's selection neither.
      await expect.poll(() => promo.getAttribute('aria-pressed')).toBe('true');
      await page.keyboard.press('Enter');
      await promo.click();
      await page.keyboard.press('Shift+F10');
      await promo.click({ button: 'right' });
      expect(await page.getByRole('menu').count()).toBe(0);
      expect(await copies()).toEqual([]);
      expect(await page.locator('.cmp-copied').count()).toBe(0);
      // Component Studio is the host's.
      expect(await page.evaluate('window.store.getState().definitionMode')).toBeNull();
      // The arrows still move the selection.
      await page.keyboard.press('ArrowUp');
      await expect.poll(() => card('Hero band').locator('.cmp-card').getAttribute('aria-pressed')).toBe('true');
    }
  );

  it('copies nothing from the header and footer, and says why, on the button, in the menu and from ⌘C', async () => {
    await load(withComponents());
    const header = card('Header');
    const copy = header.getByRole('button', { name: 'Copy Header' });
    await header.hover();
    expect(await copy.getAttribute('aria-disabled')).toBe('true');
    expect(await copy.getAttribute('aria-description')).toBe(
      'The header and footer are shared by every page that shows them, so they aren’t copied.'
    );
    await copy.click({ force: true });
    await header.locator('.cmp-card').focus();
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(toasts).toContain('The header and footer are shared by every page that shows them, so they aren’t copied.');
    await header.getByRole('button', { name: 'More for Header' }).click();
    const item = page.getByRole('menu').getByRole('menuitem', { name: /^Copy/ });
    expect(await item.getAttribute('aria-disabled')).toBe('true');
    expect(await item.textContent()).toContain('shared by every page');
    expect(await copies()).toEqual([]);
  });

  it('offers Copy original or Copy your version for a theme component the author has a version of', async () => {
    const s = withComponents();
    const theme = Object.values(s.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;
    s.components.pc_mine = {
      ...structuredClone(s.components.pc_ai),
      id: 'pc_mine',
      name: 'My version',
      description: '',
      tags: [],
      provenance: { forkedFrom: theme.id, createdBy: 'user' }
    };
    await load(s);
    const original = page.locator('.cmp-group[data-group="theme"] .cmp-row', {
      has: page.locator(`.cmp-card[data-key="def:${theme.id}"]`)
    });
    expect(await original.locator('[data-edited]').textContent()).toBe('Your edited copy: My version');
    await original.hover();
    await original.getByRole('button', { name: `Copy ${theme.name}` }).click();
    const menu = page.getByRole('menu');
    expect((await menu.getByRole('menuitem').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual([
      `Copy originalThe theme’s ${theme.name}`.replace(/\s+/g, ' '),
      'Copy your versionMy version'
    ]);
    await menu.getByRole('menuitem', { name: /^Copy your version/ }).click();
    await expect.poll(copies).toEqual(['pc_mine']);
    await original.locator('.cmp-card').focus();
    await page.keyboard.press('ControlOrMeta+c');
    await page
      .getByRole('menu')
      .getByRole('menuitem', { name: /^Copy original/ })
      .click();
    await expect.poll(copies).toEqual(['pc_mine', theme.id]);
  });
});
