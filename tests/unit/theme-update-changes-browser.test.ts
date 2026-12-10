/**
 * Project health's Updates in a real browser (#5358): each theme component's update says what it changes before it is
 * taken (a setting it adds, or that it changes how its sections look), for components from every theme the site uses,
 * and each can be taken on its own, at the version its row described, leaving the others offered. The edit goes
 * through the store to the preload bridge as the editor's does; the test answers it as main would, applying it to the
 * project and sending the snapshot that follows.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { findTheme, getTheme, registerPacks, type ThemePack } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { themeUpdates, type ThemeUpdates } from '@engine/theme-updates';
import { instancesOf } from '@engine/tree';
import { applyOperations } from '@pipeline/apply';
import { definitionHash } from '@shared/definition-hash';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { themeUpdateLines } from '../../src/renderer/src/lib/theme-update-description';
import { restorePacks } from './fixtures/packs';
import { SECOND_THEME, secondTheme } from './fixtures/second-bundled-theme';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://theme-update-changes.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const ACME_HERO = `${SECOND_THEME}.hero.split`;

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  'registerPacks(window.__packs);',
  // The snapshot main sends after an edit, as the bridge below hears it.
  'window.__store = useStore;',
  'const snapshot = { state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], themeUpdates: window.__updates };',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, keptSampleContent: [], heldEdits: [], packs: { ready: true, refused: [], userDir: '', devDirs: [] }, snapshot }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));"
].join('\n');

/**
 * The preload bridge: an edit is handed to the test (`__apply`, as main applies it) and answered, and the snapshot it
 * made reaches the store after that, when the test lets it (`__shown`); every other call answers nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  // Main answers an edit before the snapshot it made arrives (a separate channel): the snapshot follows when the test
  // lets it.
  const apply = async (batch, opts) => {
    const r = await window.__apply(batch, opts);
    void window.__shown().then(() => window.__store.setState((st) => ({ snapshot: { ...st.snapshot, ...r.snapshot } })));
    window.__replied = (window.__replied ?? 0) + 1;
    return r.result;
  };
  const project = new Proxy({}, {
    get: (_, key) => (key === 'snapshot' ? async () => null : key === 'apply' ? apply : any('project.' + String(key)))
  });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'theme-update-changes',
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

/**
 * A business site on Foundation with Acme's hero placed on Home, installed from Acme 7.3.0, before that hero had its
 * heading entrance. Acme 7.3.1 has it, under a name only Acme gives it, so what the row says can only have come from
 * Acme's release; Foundation 9.0.0 changes only the code of one of the site's sections and ships the rest as they are.
 * So two updates are offered: one that adds a setting, from the second theme, and one that changes only how a section
 * looks.
 */
async function mixed() {
  const committed = await restorePacks();
  const acme: ThemePack = { ...secondTheme(['hero.split']), version: '7.3.1' };
  const hero = acme.components.find((c) => c.id === ACME_HERO)!;
  (hero.properties.headingEntrance as { label: string }).label = 'Heading arrival';
  registerPacks([...committed.filter((p) => p.id !== acme.id), acme]);
  const older = structuredClone(hero);
  delete (older.properties as Record<string, unknown>).headingEntrance;
  const start = createStarterState('business', 'Test Studio', false);
  let project: ProjectState = { ...start, components: { ...start.components, [ACME_HERO]: older } };
  project = structuredClone(
    applyOperations(project, [
      { type: 'node.insert', owner: { kind: 'page', id: project.site.homePageId }, parentId: null, definitionId: ACME_HERO }
    ]).state
  );
  project.themeLock.components[ACME_HERO] = { componentId: 'hero.split', version: '7.3.0', hash: definitionHash(older) };
  const foundation = getTheme('foundation');
  const code = Object.values(project.components).find(
    (d) => d.kind === 'code' && d.owner === 'theme' && d.provenance?.pack === 'foundation' && instancesOf(project, d.id).length > 0
  )!;
  const newer: ThemePack = {
    ...foundation,
    version: '9.0.0',
    components: foundation.components.map((c) =>
      c.id === code.id
        ? { ...c, source: `${c.source}\n<!-- Foundation 9.0.0 -->\n`, provenance: { ...c.provenance!, packVersion: '9.0.0' } }
        : c
    )
  };
  const packs = [newer, acme, ...committed.filter((p) => p.id !== 'foundation' && p.id !== acme.id)];
  registerPacks(packs);
  return { project, packs, hero, code, newer: newer.components.find((c) => c.id === code.id)! };
}

describe.skipIf(!browserInstalled)('what each theme component update changes (#5358)', { timeout: 60_000 }, () => {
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
    await restorePacks();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    await restorePacks();
    expect(errors).toEqual([]);
  });

  /**
   * Project health over `project`, whose edits main applies here: each is recorded, waits for `held` (so a test can
   * look at the dialog while it is saving), and is answered, with the project as it then stands following once `show`
   * is called.
   */
  const open = async (project: ProjectState, packs: ThemePack[], updates: ThemeUpdates) => {
    let state = project;
    let revision = 1;
    const applied: Array<{ operations: EditOperation[]; label: string }> = [];
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let show!: () => void;
    const shown = new Promise<void>((r) => (show = r));
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.exposeFunction('__apply', async (batch: { operations: EditOperation[] }, opts: { label: string }) => {
      applied.push({ operations: batch.operations, label: opts.label });
      await held;
      const r = applyOperations(state, batch.operations);
      state = r.state;
      revision++;
      return { result: { ok: true, revision, results: r.results }, snapshot: { state, revision, themeUpdates: themeUpdates(state) } };
    });
    await page.exposeFunction('__shown', () => shown);
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${json(packs)}; window.__updates = ${json(updates)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('[data-group="updates"]').waitFor();
    return { applied, release, show, now: () => state };
  };

  const offerOf = (updates: ThemeUpdates, id: string) => updates.available.find((u) => u.id === id)!;
  const focused = () => page.evaluate<string | null>(`document.activeElement?.getAttribute('aria-label') ?? null`);

  it('says what each update changes, and takes one on its own while the other stays offered', async () => {
    const { project, packs, hero, code, newer } = await mixed();
    const updates = themeUpdates(project);
    expect(updates.available.map((u) => u.id).sort()).toEqual([ACME_HERO, code.id].sort());
    const { applied, release, show, now } = await open(project, packs, updates);
    const group = page.locator('[data-group="updates"]');
    const summary = group.locator('.health-row', { hasText: 'an update.' });
    const heroRow = group.locator(`[data-item="update:${ACME_HERO}"]`);
    const codeRow = group.locator(`[data-item="update:${code.id}"]`);
    const heroName = `${hero.name} (Acme)`;
    const codeName = `${code.name} (${getTheme('foundation').name})`;

    // The update from the second theme names the setting it adds, as Acme's release names it, with its choices.
    const entrance = hero.properties.headingEntrance as ComponentDefinition['properties'][string];
    const heroText = await heroRow.innerText();
    expect(heroText).toContain(heroName);
    expect(heroText).toContain('Adds the “Heading arrival” setting, with a choice of ');
    expect(heroText).toContain(themeUpdateLines(offerOf(updates, ACME_HERO).changes)[0]);
    // The one that changes only its code says it changes how it looks.
    const codeText = await codeRow.innerText();
    expect(codeText).toContain(codeName);
    expect(codeText).toContain('Changes how it looks, with nothing new to set.');
    expect(await summary.innerText()).toContain('2 theme components have an update.');
    await summary.getByRole('button', { name: 'Update 2 components', exact: true }).waitFor();
    expect(await group.innerText()).not.toMatch(/[·•|]/);

    await codeRow.getByRole('button', { name: `Update ${codeName}`, exact: true }).click();
    // While it saves, it says so on itself, and nothing else starts, pressed or not.
    await expect.poll(() => codeRow.locator('.btn.running').count()).toBe(1);
    expect(await heroRow.getByRole('button').getAttribute('aria-disabled')).toBe('true');
    // Held, not disabled: a press reaches each, as a keyboard or pointer press would, and is ignored.
    await heroRow.getByRole('button').click({ force: true });
    await codeRow.getByRole('button').click({ force: true });
    release();
    // Answered, but not yet shown: its row is still listed, so it is still held, and pressing it again sends nothing.
    await page.waitForFunction('window.__replied === 1');
    expect(await codeRow.locator('.btn.running').count()).toBe(1);
    expect(await heroRow.getByRole('button').getAttribute('aria-disabled')).toBe('true');
    await codeRow.getByRole('button').click({ force: true });
    show();

    // Only that update, once, at the versions its row described.
    await expect.poll(() => applied.length).toBe(1);
    const offer = offerOf(updates, code.id);
    expect(applied[0]).toEqual({
      operations: [{ type: 'theme.refresh', definitionIds: [code.id], expected: { [code.id]: { from: offer.from, to: offer.to } } }],
      label: `Update ${code.name}`
    });
    expect(definitionHash(now().components[code.id])).toBe(definitionHash(newer));
    expect(now().themeLock.components[code.id].version).toBe('9.0.0');
    expect(definitionHash(now().components[ACME_HERO])).not.toBe(definitionHash(hero));

    // Its row goes, the other stays offered with what it changes, and focus carries on to it.
    await codeRow.waitFor({ state: 'detached' });
    expect(await heroRow.innerText()).toContain(`Adds the “${entrance.label}” setting, with `);
    expect(await summary.innerText()).toContain('1 theme component has an update.');
    expect(await summary.getByRole('button').count()).toBe(0);
    await page.getByText(`${codeName} updated.`).waitFor();
    await expect.poll(focused).toBe(`Update ${heroName}`);
    expect(applied).toHaveLength(1);
  });

  it('takes every update at once, each at the version it was listed with', async () => {
    const { project, packs, code } = await mixed();
    const updates = themeUpdates(project);
    const { applied, release, show, now } = await open(project, packs, updates);
    release();
    const bulk = page.locator('[data-group="updates"]').getByRole('button', { name: 'Update 2 components', exact: true });
    await bulk.click();
    // Answered, and held until the editor shows it, whatever is pressed meanwhile.
    await page.waitForFunction('window.__replied === 1');
    expect(await bulk.getAttribute('class')).toContain('running');
    await bulk.click({ force: true });
    show();
    await expect.poll(() => applied.length).toBe(1);
    const ids = updates.available.map((u) => u.id);
    expect(applied[0]).toEqual({
      operations: [
        {
          type: 'theme.refresh',
          definitionIds: ids,
          expected: Object.fromEntries(updates.available.map((u) => [u.id, { from: u.from, to: u.to }]))
        }
      ],
      label: 'Update theme components'
    });
    expect(themeUpdates(now()).available).toEqual([]);
    // Each from its own theme's release.
    expect(now().themeLock.components[code.id].version).toBe('9.0.0');
    expect(now().themeLock.components[ACME_HERO]).toEqual({
      componentId: 'hero.split',
      version: '7.3.1',
      hash: definitionHash(findTheme(SECOND_THEME)!.components.find((c) => c.id === ACME_HERO)!)
    });
    await page.locator('[data-group="updates"]').waitFor({ state: 'detached' });
    await page.getByText('2 components updated.').waitFor();
    expect(applied).toHaveLength(1);
  });
});
