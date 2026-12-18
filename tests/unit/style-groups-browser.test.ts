/**
 * A style group's one control in a real browser (#7024): a group that shows some rows offers the rest under them, a
 * group that shows none opens from its header, and no header counts anything. The editor's bridge is faked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { styleSetFor } from '@shared/styles';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://style-groups.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/StyleControls.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state: window.__project } });",
  'window.focusStyle = (prop) => useStore.setState({ styleFocus: { prop, at: Date.now() } });',
  'function Host() {',
  '  const [styles, setStyles] = useState({ base: window.__styles });',
  '  const onSet = (prop, value) =>',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  return h(StyleControls, { styles, allowed: window.__allowed, variables: window.__variables, layoutActions: window.__actions, tokens: window.__theme.tokens, onSet });',
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    // What the project is asked for (the font library) never arrives.
    apply: () => (path && path.startsWith('project.') ? new Promise(() => {}) : any(''))
  });
  window.builder = new Proxy({}, { get: (_, key) => any(String(key)) });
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
        name: 'style-groups',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('StyleControls did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Style groups (#7024)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Groups', false);
  const json = (value: unknown) => JSON.stringify(value ?? null).replace(/</g, '\\u003c');
  // A button is a link with a button's look.
  const BUTTON = styleSetFor({ kind: 'link' })!;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (set: { styles?: object; allowed?: string[]; variables?: unknown; actions?: unknown } = {}) => {
    page = await (await browser.newContext({ viewport: { width: 280, height: 700 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>@layer tokens, reset, base, primitives, layout, components;\n${CSS}</style><body><div id="list" style="height: 500px; overflow-y: auto; padding: 0 12px"><div id="root" style="display: contents"></div></div><script>${BRIDGE}window.__allowed = ${json(set.allowed ?? BUTTON)}; window.__styles = ${json(set.styles ?? {})}; window.__variables = ${json(set.variables)} ?? undefined; window.__actions = ${json(set.actions)} ?? undefined; window.__theme = ${json(findTheme(state.site.themeId))}; window.__project = ${json(state)};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.style-group').first().waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const group = (g: string) => page.locator(`.style-group[data-group="${g}"]`);
  const header = (g: string) => group(g).locator('.style-group-toggle');
  const more = (g: string) => group(g).locator('.style-group-more');
  const rows = (g: string) => group(g).locator('[data-prop]');
  const props = (g: string) =>
    page.evaluate<string[]>(`[...document.querySelectorAll('[data-group="${g}"] [data-prop]')].map((el) => el.getAttribute('data-prop'))`);
  /** The row holding focus. */
  const focusedRow = () => page.evaluate("document.activeElement?.closest('[data-prop]')?.getAttribute('data-prop') ?? null");
  /** The first row in `after` that was not in `before`. */
  const firstNew = (before: (string | null)[], after: (string | null)[]) => after.find((id) => !before.includes(id));

  it('offers the rest under the rows of a group that shows some, and a name and a chevron for one that shows none', async () => {
    await open();
    expect(await more('size').textContent()).toBe('Show 1 more');
    expect(await more('spacing').textContent()).toBe('Show 6 more');
    for (const g of ['size', 'spacing']) {
      expect(await header(g).count()).toBe(0);
      expect(await group(g).locator('.style-group-title').textContent()).toBe((await group(g).getAttribute('aria-label'))!);
      const last = (await rows(g).last().boundingBox())!;
      const line = (await more(g).boundingBox())!;
      expect(line.y - (last.y + last.height)).toBeCloseTo(8, 0);
      const label = (await rows(g).last().locator('.style-label').boundingBox())!;
      expect((await more(g).locator('svg').boundingBox())!.x).toBeCloseTo(label.x, 0);
    }
    for (const g of ['typography', 'appearance', 'layout', 'position', 'motion', 'custom']) {
      expect(await rows(g).count()).toBe(0);
      expect(await more(g).count()).toBe(0);
      expect(await header(g).textContent()).toBe(await group(g).getAttribute('aria-label'));
      expect(await header(g).getAttribute('aria-expanded')).toBe('false');
      expect(await header(g).locator('svg').count()).toBe(1);
      expect(await header(g).getAttribute('aria-controls')).toBe(await group(g).locator('.style-group-body').getAttribute('id'));
    }
  });

  it('shows the rest in place, focuses the first row it reveals, and tucks them again', async () => {
    await open();
    const rest = await props('spacing');
    await more('spacing').focus();
    await page.keyboard.press('Enter');
    const all = await props('spacing');
    expect(all.length).toBe(rest.length + 6);
    expect(await more('spacing').textContent()).toBe('Show fewer');
    expect(await more('spacing').getAttribute('aria-expanded')).toBe('true');
    expect(await page.locator(`[id="${await more('spacing').getAttribute('aria-controls')}"] [data-prop]`).count()).toBe(all.length);
    expect(await focusedRow()).toBe(firstNew(rest, all));
    await more('spacing').click();
    expect(await props('spacing')).toEqual(rest);
    expect(await more('spacing').textContent()).toBe('Show 6 more');
    expect(await more('spacing').getAttribute('aria-expanded')).toBe('false');
  });

  it('focuses the first row revealed from the pointer too', async () => {
    await open();
    const rest = await props('size');
    await more('size').click();
    expect(await focusedRow()).toBe(firstNew(rest, await props('size')));
  });

  it('opens and closes a whole group from its header, without a second control', async () => {
    await open();
    await header('typography').click();
    expect(await header('typography').getAttribute('aria-expanded')).toBe('true');
    expect(await rows('typography').count()).toBeGreaterThan(5);
    expect(await more('typography').count()).toBe(0);
    await header('typography').click();
    expect(await rows('typography').count()).toBe(0);
  });

  it('keeps a row with a value in view, and leaves focus on the group when its last one is reset', async () => {
    await open({ styles: { opacity: '0.5' } });
    expect(await props('appearance')).toEqual(['opacity']);
    expect(await header('appearance').count()).toBe(0);
    expect(await more('appearance').textContent()).toMatch(/^Show \d+ more$/);
    await group('appearance')
      .getByRole('button', { name: /^Reset Opacity/ })
      .click();
    await expect.poll(() => header('appearance').count()).toBe(1);
    expect(await page.evaluate("document.activeElement.matches('[data-group=appearance] .style-group-toggle')")).toBe(true);
  });

  it('leaves sides and corners reached from their shorthand out of the count', async () => {
    await open({ styles: { border: '1px solid red' } });
    const n = Number(/\d+/.exec((await more('appearance').textContent())!)![0]);
    const before = await props('appearance');
    await more('appearance').click();
    expect((await props('appearance')).length - before.length).toBe(n);
  });

  it('opens a tucked row a provenance jump focuses', async () => {
    await open();
    const rest = await props('spacing');
    await page.evaluate("window.focusStyle('marginInlineStart')");
    await expect.poll(focusedRow).toBe('marginInlineStart');
    expect(rest).not.toContain('marginInlineStart');
    expect(await more('spacing').textContent()).toBe('Show fewer');
  });

  it('turns the header of an open group into a plain heading, with the rest still listed, once a row in it is set', async () => {
    await open();
    await header('appearance').click();
    const all = await props('appearance');
    await group('appearance').locator('[data-prop="mixBlendMode"] select').first().selectOption('multiply');
    await expect.poll(() => more('appearance').count()).toBe(1);
    expect(await more('appearance').textContent()).toBe('Show fewer');
    expect(await header('appearance').count()).toBe(0);
    expect(await props('appearance')).toEqual(all);
    await more('appearance').click();
    expect(await props('appearance')).toEqual(['mixBlendMode']);
  });

  /** Scrolls the list so the line under Spacing sits `y` from the window's top. */
  const placeLine = (y: number) =>
    page.evaluate(`(() => {
      const list = document.querySelector('#list');
      list.scrollTop += document.querySelector('[data-group="spacing"] .style-group-more').getBoundingClientRect().top - ${y};
    })()`);
  const lineY = async () => (await more('spacing').boundingBox())!.y;

  it('keeps the line under the pointer as rows open and close above it', async () => {
    await open();
    // Room above for the rows it adds, and the list scrolled past where its shorter self can be.
    await page.evaluate("document.querySelector('#root').insertAdjacentHTML('beforebegin', '<div style=\"height: 400px\"></div>')");
    await placeLine(440);
    const before = await lineY();
    expect(before).toBeCloseTo(440, 0);
    await more('spacing').click();
    await expect.poll(focusedRow).toBe('marginInlineStart');
    expect(Math.abs((await lineY()) - before)).toBeLessThan(2);
    await more('spacing').click();
    await expect.poll(() => more('spacing').textContent()).toBe('Show 6 more');
    expect(Math.abs((await lineY()) - before)).toBeLessThan(2);
  });

  it('stays under the pointer when closing leaves the list shorter than where it was scrolled', async () => {
    await open();
    await placeLine(216);
    const before = await lineY();
    await more('spacing').click();
    const scrolled = await page.evaluate<number>("document.querySelector('#list').scrollTop");
    const line = await lineY();
    await more('spacing').click();
    await expect.poll(() => more('spacing').textContent()).toBe('Show 6 more');
    // The list could not stay scrolled that far.
    expect(scrolled).toBeGreaterThan(
      await page.evaluate<number>("(() => { const l = document.querySelector('#list'); return l.scrollHeight - l.clientHeight; })()")
    );
    expect(Math.abs((await lineY()) - line)).toBeLessThan(2);
    expect(before).toBeGreaterThan(0);
  });

  it('scrolls only as far as shows the first row it reveals, under the pinned sizes', async () => {
    await open();
    await placeLine(150);
    await more('spacing').click();
    await expect.poll(focusedRow).toBe('marginInlineStart');
    const row = (await group('spacing').locator('[data-prop="marginInlineStart"]').boundingBox())!;
    const pinned = (await page.locator('.style-scope').boundingBox())!;
    expect(row.y - (pinned.y + pinned.height)).toBeCloseTo(8, 0);
  });

  it('leaves focus on the line when a row reset goes back behind it', async () => {
    await open({ styles: { marginInlineStart: '10px' } });
    expect(await props('spacing')).toContain('marginInlineStart');
    await group('spacing').locator('[data-prop="marginInlineStart"] .reset-dot').click();
    await expect.poll(() => props('spacing')).not.toContain('marginInlineStart');
    await expect.poll(() => page.evaluate("document.activeElement.matches('[data-group=spacing] .style-group-more')")).toBe(true);
  });

  it("counts a code part's own variables as rows shown, beside the Layout actions button", async () => {
    await open({
      variables: [['var:gutter', { css: '--gutter', kind: 'number', label: 'Gutter', min: 0, max: 12, step: 1, default: 4 }]],
      actions: [{ label: 'Make it a Row' }]
    });
    expect(await rows('layout').count()).toBe(0);
    expect(await header('layout').count()).toBe(0);
    expect(await group('layout').locator('.style-variable').count()).toBe(1);
    expect(await header('typography').count()).toBe(1);
    expect(await group('layout').locator('.style-group-head .style-group-title').count()).toBe(1);
    expect(await group('layout').getByRole('button', { name: 'Layout actions' }).count()).toBe(1);
    expect(await more('layout').textContent()).toMatch(/^Show \d+ more$/);
    await more('layout').click();
    expect(await rows('layout').count()).toBeGreaterThan(0);
    expect(await group('layout').locator('.style-variable').count()).toBe(1);
  });
});
