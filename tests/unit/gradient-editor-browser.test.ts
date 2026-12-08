/**
 * The colour picker's Gradient mode (#4520), on a background stack's gradient layer in the panel, in a real browser with the
 * app's own stylesheet: a gradient opens populated, a stop dragged along the bar shows on the thumbnail at every step
 * and saves once as it is let go (with the site colour it follows and the picture's settings kept), a press on the bar
 * adds a stop, Delete removes one down to two, Escape calls a drag off, and the kind, centre, size and angle each save.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, BackgroundImageLayer, BackgroundImageValue, ElementNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { effectiveTokens } from '@engine/effective-tokens';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://gradient.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

function studio(): ProjectState {
  const s = createStarterState('blank', 'Gradients', false);
  const asset: AssetRecord = {
    id: 'a_hero',
    name: 'hero',
    file: 'static/assets/hero.png',
    mime: 'image/png',
    bytes: 200,
    width: 8,
    height: 8,
    hash: 'a_hero',
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z'
  };
  s.assets.assets = { a_hero: asset };
  // A background colour no default has, so the panel's paint of it is told from any other.
  s.tokens.overrides['color.background'] = '#336699';
  const page = s.pages[s.site.homePageId];
  page.nodes.n_band = { id: 'n_band', kind: 'element', tag: 'div', children: [] } as ElementNode;
  page.rootIds.push('n_band');
  return s;
}

/** The layer order the app's page declares ahead of every stylesheet (src/renderer/index.html). */
const LAYERS = /<style>(@layer [^<]*)<\/style>/.exec(readFileSync(resolve('src/renderer/index.html'), 'utf8'))?.[1] ?? '';

const ENTRY = [
  `import ${renderer('panels/StyleControls.css')};`,
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { BackgroundImageControl } from ${renderer('panels/BackgroundImageControl')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], missingAssets: [] } }));",
  'window.__saved = [];',
  'function Host() {',
  '  const [value, setValue] = useState(window.__start);',
  '  window.__set = (v) => flushSync(() => setValue(v));',
  "  return h('div', { className: 'style-controls', style: { width: 300, padding: 12 } }, h('div', { className: 'style-row' }, h('div', { className: 'style-control' }, h(BackgroundImageControl, { label: 'Background image', value, tokens: window.__tokens, underText: '', scope: 'base', size: 'desktop', previewed: false, onSet: (v) => { window.__saved.push(v); return new Promise((done) => setTimeout(() => { setValue(v ?? undefined); done({ ok: true, revision: 1 }); }, 0)); } }))));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Host)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'gradient-panel',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the background image control did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/** What a test says about the stack: the picture's settings and its gradient over it (the first layer). */
interface Overlay extends Omit<BackgroundImageLayer, 'type'> {
  scrim: string;
}
const toStack = ({ scrim, ...picture }: Overlay): BackgroundImageValue => ({
  layers: [
    { type: 'gradient', gradient: scrim },
    { type: 'image', ...picture }
  ]
});
const fromStack = (v: BackgroundImageValue | undefined): Overlay | undefined => {
  const [top, pic] = v?.layers ?? [];
  if (top?.type !== 'gradient' || pic?.type !== 'image') return undefined;
  const { type: _type, ...rest } = pic;
  return { ...rest, scrim: top.gradient };
};

const FOLLOWING = 'linear-gradient(var(--so-color-background) 0%, rgba(0, 0, 0, 0.8) 100%)';

describe.skipIf(!browserInstalled)('the gradient editor in the colour picker (#4520)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let bundled: { script: string; styles: string };
  const project = JSON.stringify(studio()).replace(/</g, '\\u003c');
  const tokens = JSON.stringify(effectiveTokens(studio())).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [bundled, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  /** The panel with an overlay already custom, its picker open. */
  async function open(start: Overlay): Promise<{ page: Page; errors: string[] }> {
    const page = await (await browser.newContext({ viewport: { width: 420, height: 1100 } })).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundled.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: bundled.styles });
      if (path.endsWith('.png')) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><style>${LAYERS}</style><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__tokens = ${tokens}; window.__start = ${JSON.stringify(toStack(start))};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByRole('button', { name: /^Background image: Gradient, / }).click();
    await page.getByRole('dialog').waitFor();
    return { page, errors };
  }

  const saved = (page: Page) => page.evaluate<BackgroundImageValue[]>('window.__saved');
  const last = async (page: Page) => fromStack((await saved(page)).at(-1));
  const stops = (page: Page) => page.getByRole('dialog').getByRole('slider', { name: /^Stop \d+ of \d+/ });
  /** The overlay the thumbnail paints. */
  const thumb = (page: Page) =>
    page.evaluate<string>("getComputedStyle(document.querySelector('.style-layer .style-layer-thumb')).backgroundImage");
  const centre = async (page: Page, selector: string) => {
    const box = (await page.locator(selector).boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };

  it('opens a gradient populated, and saves a stop dragged along the bar once, as it is let go', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', position: '30% 20%', scrim: FOLLOWING });
    const picker = page.getByRole('dialog');
    expect(await picker.getByRole('radio', { name: 'Gradient', exact: true }).getAttribute('aria-checked')).toBe('true');
    expect(await picker.getByRole('radio', { name: 'Linear', exact: true }).getAttribute('aria-checked')).toBe('true');
    expect(await stops(page).count()).toBe(2);
    expect(await stops(page).nth(0).getAttribute('aria-valuenow')).toBe('0');
    expect(await stops(page).nth(1).getAttribute('aria-valuenow')).toBe('100');
    // The stop that follows a site colour says so.
    await stops(page).nth(0).focus();
    await picker.getByText('Same as').waitFor();
    const before = await thumb(page);

    // Dragged through several steps: the thumbnail follows each, and nothing is saved until it is let go.
    const from = await centre(page, '.gradient-stop[data-stop="1"]');
    const bar = (await page.locator('.gradient-bar').boundingBox())!;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    const seen = new Set<string>();
    for (const at of [0.9, 0.8, 0.7, 0.6]) {
      await page.mouse.move(bar.x + 7 + (bar.width - 14) * at, from.y);
      await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
      seen.add(await thumb(page));
    }
    expect(seen.size).toBeGreaterThan(1);
    expect(seen.has(before)).toBe(false);
    expect(await saved(page)).toEqual([]);
    await page.mouse.up();
    await expect.poll(() => saved(page)).toHaveLength(1);
    // The site colour is kept as its variable, untouched, and so is the picture's focus.
    expect(await last(page)).toEqual({
      assetId: 'a_hero',
      position: '30% 20%',
      scrim: 'linear-gradient(var(--so-color-background) 0%, rgba(0, 0, 0, 0.8) 60%)'
    });
    await page.waitForTimeout(100);
    expect(await saved(page)).toHaveLength(1);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('calls a drag off with Escape: nothing is saved and the thumbnail shows the saved overlay again', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: FOLLOWING });
    const before = await thumb(page);
    const from = await centre(page, '.gradient-stop[data-stop="1"]');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x - 80, from.y, { steps: 4 });
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await thumb(page)).not.toBe(before);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await page.waitForTimeout(100);
    expect(await saved(page)).toEqual([]);
    expect(await thumb(page)).toBe(before);
    // Escape went to the drag, not the picker: it is still open.
    expect(await page.getByRole('dialog').isVisible()).toBe(true);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('adds a stop where the bar is pressed, and removes stops with Delete down to two', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#000000, #ffffff)' });
    // Focus elsewhere in the picker as the bar is pressed: it still goes to the stop added, wherever that sorts to.
    await page.getByRole('dialog').getByRole('slider', { name: 'Angle' }).focus();
    const bar = (await page.locator('.gradient-bar').boundingBox())!;
    await page.mouse.click(bar.x + 7 + (bar.width - 14) * 0.5, bar.y + bar.height / 2);
    await expect.poll(async () => (await last(page))?.scrim).toBe('linear-gradient(#000000, #808080 50%, #ffffff)');
    expect(await saved(page)).toHaveLength(1);
    expect(await stops(page).count()).toBe(3);
    // The new stop is chosen and focused: Delete takes it away again.
    await expect.poll(() => page.evaluate<string | null>('document.activeElement?.getAttribute("aria-valuenow")')).toBe('50');
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await saved(page)).length).toBe(2);
    expect((await last(page))?.scrim).toBe('linear-gradient(#000000, #ffffff)');
    expect(await stops(page).count()).toBe(2);
    // Two is the least a gradient keeps.
    await page.keyboard.press('Delete');
    await page.waitForTimeout(100);
    expect(await saved(page)).toHaveLength(2);
    expect(await page.getByRole('button', { name: 'Remove this stop' }).isDisabled()).toBe(true);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('nudges a stop with the arrow keys and saves it once as the key is let go', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#000000, #ffffff)' });
    await stops(page).nth(1).focus();
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await last(page))?.scrim).toBe('linear-gradient(#000000, #ffffff 90%)');
    expect(await saved(page)).toHaveLength(1);
    // The place typed in percent.
    const place = page.getByRole('textbox', { name: 'Stop 2 place, 0 to 100%' });
    await place.fill('75');
    await place.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('linear-gradient(#000000, #ffffff 75%)');
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('makes it radial with a centre and a size, conic with a start angle, and repeating', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#000000, #ffffff)' });
    const picker = page.getByRole('dialog');
    await picker.getByRole('radio', { name: 'Radial', exact: true }).click();
    await expect.poll(async () => (await last(page))?.scrim).toBe('radial-gradient(#000000, #ffffff)');
    await picker.getByRole('radio', { name: 'Top left', exact: true }).click();
    await expect.poll(async () => (await last(page))?.scrim).toBe('radial-gradient(at 0% 0%, #000000, #ffffff)');
    await picker.getByLabel('Size').selectOption('closest-side');
    await expect.poll(async () => (await last(page))?.scrim).toBe('radial-gradient(closest-side at 0% 0%, #000000, #ffffff)');
    await picker.getByRole('radio', { name: 'Conic', exact: true }).click();
    await expect.poll(async () => (await last(page))?.scrim).toBe('conic-gradient(at 0% 0%, #000000, #ffffff)');
    const angle = picker.getByRole('textbox', { name: 'Start angle in degrees' });
    await angle.fill('45');
    await angle.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('conic-gradient(from 45deg at 0% 0%, #000000, #ffffff)');
    await picker.getByRole('checkbox', { name: 'Repeating' }).check();
    await expect.poll(async () => (await last(page))?.scrim).toBe('repeating-conic-gradient(from 45deg at 0% 0%, #000000, #ffffff)');
    // Every step is one save.
    expect(await saved(page)).toHaveLength(6);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('lets a stop follow a site colour once one is chosen for it, and turns the angle with the keyboard', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(rgba(0, 0, 0, 0.5) 0%, transparent 100%)' });
    const picker = page.getByRole('dialog');
    await stops(page).nth(1).focus();
    await picker
      .getByRole('toolbar', { name: 'Use a site color for this stop' })
      .getByRole('button')
      .filter({ hasText: /background/i })
      .first()
      .click();
    await expect
      .poll(async () => (await last(page))?.scrim)
      .toBe('linear-gradient(rgba(0, 0, 0, 0.5) 0%, var(--so-color-background) 100%)');
    // The angle dial, turned from the keyboard, saves once as the key is let go.
    const dial = picker.getByRole('slider', { name: 'Angle' });
    await dial.focus();
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.up('Shift');
    await expect
      .poll(async () => (await last(page))?.scrim)
      .toBe('linear-gradient(195deg, rgba(0, 0, 0, 0.5) 0%, var(--so-color-background) 100%)');
    expect(await saved(page)).toHaveLength(2);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('calls a stop colour drag off with Escape or a pointer the browser takes back, and saves nothing as it is let go', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#000000, #ffffff)' });
    const area = (await page.locator('.gradient-stop-color .color-pop-area').boundingBox())!;
    // Escape mid-drag, then the pointer moved on and let go: the colour area still follows it, but nothing counts.
    await page.mouse.move(area.x + area.width * 0.2, area.y + area.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.3, { steps: 3 });
    await page.keyboard.press('Escape');
    await page.mouse.move(area.x + area.width * 0.8, area.y + area.height * 0.5, { steps: 3 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    expect(await saved(page)).toEqual([]);
    // A pointer the browser takes back (a touch turned into a scroll) is called off too.
    await page.mouse.move(area.x + area.width * 0.3, area.y + area.height * 0.3);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.7, area.y + area.height * 0.4, { steps: 3 });
    await page.evaluate(
      "document.querySelector('.gradient-stop-color .color-pop-area').dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true }))"
    );
    await page.mouse.up();
    await page.waitForTimeout(100);
    expect(await saved(page)).toEqual([]);
    // A fresh drag after both saves as usual.
    await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.9, area.y + area.height * 0.1, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => (await saved(page)).length).toBe(1);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('saves a hue drag once at release, even with Shift let go while the pointer is held', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#ff0000, #ffffff)' });
    const hue = (await page.locator('.gradient-stop-color .color-pop-track.hue').boundingBox())!;
    await page.mouse.move(hue.x + hue.width * 0.1, hue.y + hue.height / 2);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    await page.mouse.move(hue.x + hue.width * 0.3, hue.y + hue.height / 2, { steps: 3 });
    await page.keyboard.up('Shift');
    await page.waitForTimeout(50);
    expect(await saved(page)).toEqual([]);
    await page.mouse.move(hue.x + hue.width * 0.5, hue.y + hue.height / 2, { steps: 3 });
    await page.mouse.up();
    await expect.poll(async () => (await saved(page)).length).toBe(1);
    await page.waitForTimeout(100);
    expect(await saved(page)).toHaveLength(1);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('puts the hue back where it was when a hue drag is called off, so the next key steps from the saved colour', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#ff0000, #ffffff)' });
    await stops(page).nth(0).focus();
    const hue = (await page.locator('.gradient-stop-color .color-pop-track.hue').boundingBox())!;
    await page.mouse.move(hue.x + 2, hue.y + hue.height / 2);
    await page.mouse.down();
    await page.mouse.move(hue.x + hue.width * 0.66, hue.y + hue.height / 2, { steps: 4 });
    await page.keyboard.press('Escape');
    await page.mouse.move(hue.x + hue.width * 0.7, hue.y + hue.height / 2, { steps: 2 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    expect(await saved(page)).toEqual([]);
    // One step up from red is still red, not from the blue the drag reached.
    await page.getByRole('dialog').getByRole('slider', { name: 'Hue' }).press('ArrowRight');
    await expect.poll(async () => (await last(page))?.scrim).toMatch(/^linear-gradient\(#ff0[0-9a-f]00, #ffffff\)$/);
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('refuses a stop colour typed with a direction in it', async () => {
    const { page, errors } = await open({ assetId: 'a_hero', scrim: 'linear-gradient(#000000, #ffffff)' });
    const field = page.getByRole('textbox', { name: 'Stop 1 color' });
    await field.fill('90deg, #ff0000');
    await field.press('Enter');
    await page.getByRole('dialog').getByRole('alert').waitFor();
    await page.waitForTimeout(100);
    expect(await saved(page)).toEqual([]);
    // Nor a colour function a browser would drop, with the whole gradient.
    await field.fill('rgb(junk)');
    await field.press('Enter');
    await page.waitForTimeout(100);
    expect(await saved(page)).toEqual([]);
    await field.fill('#ff0000');
    await field.press('Enter');
    await expect.poll(async () => (await last(page))?.scrim).toBe('linear-gradient(#ff0000, #ffffff)');
    expect(errors).toEqual([]);
    await page.context().close();
  });

  it('shows the saved overlay on the thumbnail after an Undo back to it, not the edit undone', async () => {
    const A = 'linear-gradient(#000000, #ffffff)';
    const { page, errors } = await open({ assetId: 'a_hero', scrim: A });
    const before = await thumb(page);
    await stops(page).nth(1).focus();
    await page.keyboard.down('Shift');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.up('Shift');
    await expect.poll(async () => (await last(page))?.scrim).toBe('linear-gradient(#000000, #ffffff 90%)');
    await expect.poll(() => thumb(page)).not.toBe(before);
    // Undo: the saved overlay goes back to A.
    await page.evaluate(`window.__set(${JSON.stringify(toStack({ assetId: 'a_hero', scrim: A }))})`);
    await expect.poll(() => thumb(page)).toBe(before);
    expect(errors).toEqual([]);
    await page.context().close();
  });
});
