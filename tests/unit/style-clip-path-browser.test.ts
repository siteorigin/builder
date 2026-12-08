/**
 * The Clip shape editor in a real browser (#4523): the row names the shape, opens to presets, and its handles drag and
 * nudge the shape, showing each step on the canvas before one save as the drag ends; Escape calls a drag off and takes
 * what it showed away. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://clip-path.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  `import { StyleControls } from ${renderer('panels/StyleControls')};`,
  `import { useStore } from ${renderer('store')};`,
  "import { registerPacks } from '@catalogue/index';",
  'registerPacks([window.__theme]);',
  'const state = window.__project;',
  "useStore.setState({ snapshot: { workspaceKey: 'opening-1', revision: 1, state } });",
  'window.sets = [];',
  'window.previews = [];',
  'window.ends = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles);',
  '  const onSet = (prop, value) => {',
  '    window.sets.push([prop, value]);',
  '    const apply = () => setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  // A slow project takes a while to save, as a real one can.
  '    if (!window.slow) return apply();',
  '    return new Promise((done) => setTimeout(() => { apply(); done(undefined); }, window.slow));',
  '  };',
  '  const onPreview = (prop, value) => (value === null ? window.ends.push(prop) : window.previews.push([prop, value]));',
  "  return h(StyleControls, { styles, inherited: window.__inherited, allowed: ['clipPath'], tokens: window.__theme.tokens, onSet, onPreview });",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'clip-path',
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

/** The editor's own layout, which the test page has no stylesheet for: the sample and its handles placed as the app places them. */
const LAYOUT = `
  .style-clip-pad { position: relative; width: 300px; height: 225px; }
  .style-clip-sample { position: absolute; inset: 0; background: #88f; }
  .style-clip-handle { position: absolute; width: 12px; height: 12px; margin: -6px 0 0 -6px; padding: 0; touch-action: none; }
`;

describe.skipIf(!browserInstalled)('Clip shape editor (#4523)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Clips', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (styles: object, inherited?: object) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${LAYOUT}</style><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__styles = ${JSON.stringify(styles)}; window.__inherited = ${JSON.stringify(inherited ?? null) === 'null' ? 'undefined' : JSON.stringify(inherited)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await toggle().waitFor();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const previews = () => page.evaluate<[string, unknown][]>('window.previews');
  const ends = () => page.evaluate<string[]>('window.ends');
  const toggle = () => page.getByTestId('style-clip-toggle');
  const handle = (name: RegExp) => page.getByRole('group', { name: /handles$/ }).getByRole('button', { name });
  const pad = () => page.locator('.style-clip-pad');
  const sample = () =>
    page.locator('.style-clip-sample').evaluate((el) => (el as unknown as { style: { clipPath: string } }).style.clipPath);

  it('names the shape, and opens to presets that save their shape', async () => {
    await open({ base: { clipPath: 'ellipse(30% 20% at 50% 50%)' } });
    expect(await toggle().getAttribute('aria-label')).toBe('Clip shape: Ellipse');
    expect(await toggle().getAttribute('aria-expanded')).toBe('false');
    await toggle().click();
    const presets = page.getByRole('group', { name: 'Clip shape presets' });
    await presets.getByRole('button', { name: 'Arch' }).click();
    await expect.poll(() => sets()).toEqual([['clipPath', 'inset(0% 0% 0% 0% round 50% 50% 0% 0%)']]);
    await expect.poll(() => toggle().getAttribute('aria-label')).toBe('Clip shape: Inset, Arch');
    expect(await presets.getByRole('button', { name: 'Arch' }).getAttribute('aria-pressed')).toBe('true');
    // With nothing beneath it, None takes the shape away rather than saving one.
    await presets.getByRole('button', { name: 'None' }).click();
    await expect.poll(() => sets()).toContainEqual(['clipPath', null]);
  });

  it('turns off a shape showing through with None', async () => {
    await open({}, { base: { clipPath: 'circle(40% at 50% 50%)' } });
    await toggle().click();
    await page.getByRole('group', { name: 'Clip shape presets' }).getByRole('button', { name: 'None' }).click();
    await expect.poll(() => sets()).toEqual([['clipPath', 'none']]);
  });

  it('drags a handle, showing each step on the canvas, and saves once as it is let go', async () => {
    await open({ base: { clipPath: 'ellipse(30% 20% at 50% 50%)' } });
    await toggle().click();
    const box = (await pad().boundingBox())!;
    const center = (await handle(/^Center/).boundingBox())!;
    await page.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4, { steps: 5 });
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.75, { steps: 5 });
    await expect.poll(async () => (await previews()).length).toBeGreaterThan(0);
    expect(await sets()).toEqual([]);
    await page.mouse.up();
    await expect.poll(() => sets()).toHaveLength(1);
    const [[prop, value]] = await sets();
    expect(prop).toBe('clipPath');
    expect(value).toMatch(/^ellipse\(30% 20% at 2\d(\.\d)?% 7\d(\.\d)?%\)$/);
    expect((await previews()).every(([p, v]) => p === 'clipPath' && typeof v === 'string' && v.startsWith('ellipse('))).toBe(true);
    // Each step shown is where the pointer had taken it, not where it started.
    expect((await previews()).at(-1)?.[1]).not.toBe('ellipse(30% 20% at 50% 50%)');
    expect(await ends()).toEqual([]);
  });

  it('saves CSS left in its field rather than dragging from the shape before it', async () => {
    await open({ base: { clipPath: 'circle(40% at 50% 50%)' } });
    await toggle().click();
    await page.evaluate('window.slow = 600');
    await page.getByLabel('Clip shape CSS value', { exact: true }).fill('circle(25% at 30% 50%)');
    // Taking hold of a handle leaves the field, which saves what was typed: the drag does not start from the old shape
    // while that save is on its way.
    const box = (await pad().boundingBox())!;
    const center = (await handle(/^Center/).boundingBox())!;
    await page.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => sets()).toEqual([['clipPath', 'circle(25% at 30% 50%)']]);
    await expect.poll(() => sample()).toBe('circle(25% at 30% 50%)');
    expect(await previews()).toEqual([]);
    expect(await ends()).toEqual([]);
  });

  it('calls a drag off with Escape, saving nothing and taking its step off the canvas', async () => {
    await open({ base: { clipPath: 'ellipse(30% 20% at 50% 50%)' } });
    await toggle().click();
    const box = (await pad().boundingBox())!;
    const width = (await handle(/^Width/).boundingBox())!;
    await page.mouse.move(width.x + width.width / 2, width.y + width.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.95, box.y + box.height * 0.5, { steps: 5 });
    await expect.poll(async () => (await previews()).length).toBeGreaterThan(0);
    expect(await sample()).not.toBe('ellipse(30% 20% at 50% 50%)');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await ends()).toEqual(['clipPath']);
    expect(await sets()).toEqual([]);
    expect(await toggle().getAttribute('aria-label')).toBe('Clip shape: Ellipse');
    // The sample is back to the saved shape.
    expect(await sample()).toBe('ellipse(30% 20% at 50% 50%)');
    // The next drag shows its steps on the canvas again.
    const center = (await handle(/^Center/).boundingBox())!;
    await page.mouse.move(center.x + center.width / 2, center.y + center.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.3, { steps: 5 });
    const before = (await previews()).length;
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2, { steps: 5 });
    await expect.poll(async () => (await previews()).length).toBeGreaterThan(before);
    await page.mouse.up();
    await expect.poll(() => sets()).toHaveLength(1);
  });

  it('changes nothing when a handle is pressed and let go without moving', async () => {
    await open({ base: { clipPath: 'circle(closest-side at 50% 50%)' } });
    await toggle().click();
    await handle(/^Radius/).click();
    await handle(/^Center/).click();
    expect(await sets()).toEqual([]);
    expect(await previews()).toEqual([]);
  });

  it('nudges a handle with the arrow keys', async () => {
    await open({ base: { clipPath: 'inset(10% 10% 10% 10%)' } });
    await toggle().click();
    await handle(/^Top edge/).focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => sets()).toEqual([['clipPath', 'inset(11% 10% 10% 10%)']]);
    await page.keyboard.press('Shift+ArrowDown');
    await expect.poll(() => sets()).toContainEqual(['clipPath', 'inset(21% 10% 10% 10%)']);
  });

  it('adds and removes a polygon’s points, keeping three', async () => {
    await open({ base: { clipPath: 'polygon(50% 0%, 100% 100%, 0% 100%)' } });
    await toggle().click();
    expect(await page.getByRole('button', { name: /^Remove point/ }).isDisabled()).toBe(true);
    await handle(/^Point 1/).focus();
    await page.getByRole('button', { name: 'Add point' }).click();
    await expect.poll(() => sets()).toEqual([['clipPath', 'polygon(50% 0%, 75% 50%, 100% 100%, 0% 100%)']]);
    await handle(/^Point 2/).focus();
    await page.keyboard.press('Delete');
    await expect.poll(() => sets()).toContainEqual(['clipPath', 'polygon(50% 0%, 100% 100%, 0% 100%)']);
    await page.getByRole('button', { name: 'Add point' }).click();
    await expect.poll(() => sets()).toHaveLength(3);
    await page.getByRole('button', { name: /^Remove point/ }).click();
    await expect.poll(() => sets()).toHaveLength(4);
    expect((await sets()).at(-1)?.[1]).toMatch(/^polygon\((\S+ \S+, ){2}\S+ \S+\)$/);
  });

  it('refuses CSS outside the grammar, saving nothing, and saves what it takes as canonical', async () => {
    await open({ base: { clipPath: 'circle(40% at 50% 50%)' } });
    await toggle().click();
    const field = page.getByLabel('Clip shape CSS value', { exact: true });
    await field.fill('circle(50px)');
    await field.press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/percentage/);
    expect(await sets()).toEqual([]);
    await field.fill('circle(25%)');
    await field.press('Enter');
    await expect.poll(() => sets()).toEqual([['clipPath', 'circle(25% at 50% 50%)']]);
    // An emptied field takes the shape away.
    await field.fill('');
    await field.press('Enter');
    await expect.poll(() => sets()).toContainEqual(['clipPath', null]);
  });
});
