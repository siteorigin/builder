/**
 * A theme section's picture and button parts offer what they show where a click on them lands (#3761): the Split
 * hero's Image its picture, with Change, Remove and its description, and its Primary button its label and link, in a
 * Content section above Style. The real Inspector and store run in a real browser, over the Business starter the
 * engine made; the bridge records the edits the Inspector sends.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ElementRef, ImageValue, InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://code-part-content.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing, and each batch of edits sent to the project is recorded. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') window.sent.push(args[0]);
      return any('');
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'code-part-content',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

/** The Business starter, whose Home opens with a Split hero. */
function project() {
  const state: ProjectState = createStarterState('business', 'Hero Content', false);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  const hero = Object.values(state.pages[owner.id].nodes).find((n): n is InstanceNode => n.kind === 'instance' && state.components[n.definitionId]?.name === 'Split hero')!;
  const part = (partId: string): ElementRef => ({ owner, instancePath: [hero.id], nodeId: partId, partId });
  return { state, owner, hero, part };
}

describe.skipIf(!browserInstalled)('a theme section’s picture and button offer their content (#3761)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const { state, owner, hero, part } = project();

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 800, height: 1200 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = async (selection: ElementRef) => {
    await page.evaluate(([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel }), [state, selection] as const);
    await page.locator('[data-section="part-style"]').waitFor();
  };
  /** The Inspector's sections, top to bottom. */
  const sections = () => page.locator('[data-section]').evaluateAll((els) => els.map((el) => el.getAttribute('data-section')));
  const sent = async () => {
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    return (await page.evaluate(() => (globalThis as unknown as { sent: Array<{ operations: unknown[] }> }).sent)).flatMap((b) => b.operations);
  };

  it('offers the hero picture, its description and its removal above Style', async () => {
    await show(part('media'));
    const order = await sections();
    expect(order.indexOf('part-content')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('part-content')).toBeLessThan(order.indexOf('part-style'));
    const content = page.locator('[data-section="part-content"]');
    const image = hero.props.image as ImageValue;
    expect(await content.locator('[data-field="image"]').count()).toBe(1);
    expect(await content.getByRole('button', { name: /^(Change…|Choose image…)$/ }).count()).toBe(1);
    const description = content.getByLabel('Image description', { exact: true });
    expect(await description.inputValue()).toBe(image.alt);
    await description.fill('A bright studio with oak shelves');
    await description.blur();
    const ops = await sent();
    expect(ops).toEqual([{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'image', value: expect.objectContaining({ alt: 'A bright studio with oak shelves' }) }]);
  });

  it('offers the primary button’s label and link above Style', async () => {
    await show(part('action'));
    const order = await sections();
    expect(order.indexOf('part-content')).toBeLessThan(order.indexOf('part-style'));
    const content = page.locator('[data-section="part-content"]');
    // The label first, then where it goes; the secondary button's are its own part's.
    expect(await content.locator('[data-field]').evaluateAll((els) => els.map((el) => el.getAttribute('data-field')))).toEqual(['primaryLabel', 'primaryLink']);
    expect(await content.getByLabel('Primary button label', { exact: true }).inputValue()).toBe(hero.props.primaryLabel);
    const kind = content.locator('[data-field="primaryLink"] select').first();
    await kind.selectOption('url');
    const address = content.getByLabel('Primary button web address', { exact: true });
    await address.fill('https://example.com/start');
    await address.press('Enter');
    const ops = await sent();
    expect(ops).toEqual([{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'primaryLink', value: expect.objectContaining({ type: 'url', target: 'https://example.com/start' }) }]);
  });

  it('keeps the Text section for a part that shows only text', async () => {
    await show(part('heading'));
    const order = await sections();
    expect(order).toContain('part-text');
    expect(order).not.toContain('part-content');
  });
});
