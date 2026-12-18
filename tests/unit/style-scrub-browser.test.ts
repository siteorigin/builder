/**
 * Numeric style fields dragged sideways in a real browser (#5204): a drag past a few pixels changes the value, shown on
 * the canvas as it goes and saved once, as a step of its own, where it is let go; Escape puts it back; a plain click
 * still focuses the field for typing. Shift moves ten steps at a time and Alt a tenth of one, inside the property's
 * bounds. A row's name drags its field too, and so does a transform axis's text, past its slider's end. The editor's
 * bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Locator, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://scrub.test';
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
  '  window.setFromElsewhere = (prop, value) => setStyles((s) => ({ base: { ...(s.base ?? {}), [prop]: value } }));',
  '  const onSet = (prop, value, revision, inState, opts) => {',
  '    window.sets.push([prop, value, opts ?? null]);',
  '    const apply = () => setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  // A slow project takes a while to save, as a real one can.
  '    if (!window.slow) return apply();',
  '    return new Promise((done) => setTimeout(() => { apply(); done(undefined); }, window.slow));',
  '  };',
  '  const onPreview = (prop, value) => (value === null ? window.ends.push(prop) : window.previews.push([prop, value]));',
  '  return h(StyleControls, { styles, inherited: undefined, allowed: window.__allowed, tokens: window.__theme.tokens, onSet, onPreview });',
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
        name: 'scrub',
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

const ALLOWED = [
  'opacity',
  'fontSize',
  'lineHeight',
  'letterSpacing',
  'paddingBlock',
  'transform',
  'position',
  'top',
  'right',
  'bottom',
  'left'
];
const OWN = { ownStep: true };

describe.skipIf(!browserInstalled)('Numeric style fields dragged sideways (#5204)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Scrub', false);
  const project = JSON.stringify(state).replace(/</g, '\\u003c');
  const theme = JSON.stringify(findTheme(state.site.themeId)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (styles: object) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__allowed = ${JSON.stringify(ALLOWED)}; window.__theme = ${theme}; window.__project = ${project}; window.__styles = ${JSON.stringify(styles)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('[data-prop="opacity"]').waitFor({ state: 'attached' });
    // Every group open, with the rows kept behind each.
    const closed = page.locator(':is(.style-group-toggle, .style-group-more)[aria-expanded="false"]');
    while (await closed.count()) await closed.first().click();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown, unknown][]>('window.sets');
  const previews = () => page.evaluate<[string, unknown][]>('window.previews');
  const ends = () => page.evaluate<string[]>('window.ends');
  const field = (prop: string) => page.locator(`[data-prop="${prop}"] input`).first();
  /** Whether focus is on `el`: the element focused carries its accessible name. */
  const focused = async (el: Locator) =>
    (await page.evaluate<string | null>("document.activeElement && document.activeElement.getAttribute('aria-label')")) ===
    (await el.getAttribute('aria-label'));
  const scrubbing = () => page.evaluate<boolean>("document.body.classList.contains('is-scrubbing')");
  /** Pressed on `el`, moved past the threshold, then `by` pixels more in steps, with `keys` held. Not let go. */
  const press = async (el: Locator, by: number, keys: string[] = []) => {
    const box = (await el.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Exactly the threshold: the drag starts there, and moves from there.
    await page.mouse.move(x + Math.sign(by || 1) * 3, y);
    for (const k of keys) await page.keyboard.down(k);
    await page.mouse.move(x + Math.sign(by || 1) * 3 + by, y, { steps: 4 });
    // A frame for the value to show.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => r(undefined)))');
    return async () => {
      await page.mouse.up();
      for (const k of keys) await page.keyboard.up(k);
    };
  };

  it('previews the value as it is dragged and saves it once, as a step of its own, where it is let go', async () => {
    await open({ base: { opacity: 0.5 } });
    const opacity = field('opacity');
    const letGo = await press(opacity, 10);
    expect(await scrubbing()).toBe(true);
    // Five steps of 0.05: shown in the field and on the canvas, not saved yet.
    expect(await opacity.inputValue()).toBe('0.75');
    expect((await previews()).at(-1)).toEqual(['opacity', 0.75]);
    expect(await sets()).toEqual([]);
    await letGo();
    expect(await sets()).toEqual([['opacity', 0.75, OWN]]);
    expect(await scrubbing()).toBe(false);
    // A drag never leaves the field focused for typing.
    expect(await focused(opacity)).toBe(false);
    await expect.poll(() => opacity.inputValue()).toBe('0.75');
  });

  it('puts the value back on Escape, saving nothing', async () => {
    await open({ base: { opacity: 0.5 } });
    const opacity = field('opacity');
    const letGo = await press(opacity, -10);
    expect(await opacity.inputValue()).toBe('0.25');
    await page.keyboard.press('Escape');
    expect(await ends()).toEqual(['opacity']);
    await expect.poll(() => opacity.inputValue()).toBe('0.5');
    expect(await scrubbing()).toBe(false);
    await letGo();
    expect(await sets()).toEqual([]);
  });

  it('focuses the field for typing on a plain click, whose typed value saves as before', async () => {
    await open({ base: { opacity: 0.5 } });
    const opacity = field('opacity');
    const box = (await opacity.boundingBox())!;
    // Within the threshold: a click.
    await page.mouse.move(box.x + 10, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 12, box.y + box.height / 2);
    await page.mouse.up();
    expect(await focused(opacity)).toBe(true);
    await page.keyboard.type('0.3');
    await page.keyboard.press('Enter');
    await expect.poll(sets).toEqual([['opacity', 0.3, null]]);
    expect(await previews()).toEqual([]);
  });

  it('stops at the property’s bounds', async () => {
    await open({ base: { opacity: 0.9 } });
    const opacity = field('opacity');
    let letGo = await press(opacity, 60);
    expect(await opacity.inputValue()).toBe('1');
    await letGo();
    await expect.poll(sets).toEqual([['opacity', 1, OWN]]);
    letGo = await press(opacity, -200);
    expect(await opacity.inputValue()).toBe('0');
    await letGo();
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['opacity', 0, OWN]);
  });

  it('moves ten steps at a time with Shift and a tenth of one with Alt, keeping the unit', async () => {
    await open({ base: { fontSize: '16px', lineHeight: '1.5' } });
    const size = field('fontSize');
    let letGo = await press(size, 4, ['Shift']);
    // Two steps of ten pixels.
    expect(await size.inputValue()).toBe('36px');
    await letGo();
    await expect.poll(sets).toEqual([['fontSize', '36px', OWN]]);
    const height = field('lineHeight');
    letGo = await press(height, 4, ['Alt']);
    // A bare line height steps by 0.05; with Alt, by 0.005.
    expect(await height.inputValue()).toBe('1.51');
    await letGo();
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['lineHeight', '1.51', OWN]);
  });

  it('drags the field from its row’s name', async () => {
    await open({ base: { letterSpacing: '1px' } });
    const name = page.locator('[data-prop="letterSpacing"] .style-label span').first();
    const letGo = await press(name, 6);
    expect(await field('letterSpacing').inputValue()).toBe('4px');
    await letGo();
    expect(await sets()).toEqual([['letterSpacing', '4px', OWN]]);
    expect(await focused(field('letterSpacing'))).toBe(false);
  });

  it('drags a custom length beside its menu, stopping at zero where the property takes nothing less', async () => {
    await open({ base: { paddingBlock: '3px' } });
    const padding = page.locator('[data-prop="paddingBlock"] .style-custom input').first();
    expect(await padding.inputValue()).toBe('3px');
    const letGo = await press(padding, -40);
    expect(await padding.inputValue()).toBe('0px');
    await letGo();
    expect(await sets()).toEqual([['paddingBlock', '0px', OWN]]);
  });

  it('leaves math to typing', async () => {
    await open({ base: { letterSpacing: 'calc(1px + 0.1em)' } });
    const spacing = field('letterSpacing');
    const letGo = await press(spacing, 20);
    expect(await scrubbing()).toBe(false);
    await letGo();
    expect(await sets()).toEqual([]);
    expect(await spacing.inputValue()).toBe('calc(1px + 0.1em)');
  });

  it('calls a drag off when the value changes elsewhere meanwhile', async () => {
    await open({ base: { opacity: 0.5 } });
    const opacity = field('opacity');
    const letGo = await press(opacity, 10);
    await page.evaluate("window.setFromElsewhere('opacity', 0.2)");
    await expect.poll(() => opacity.inputValue()).toBe('0.2');
    expect(await scrubbing()).toBe(false);
    await letGo();
    expect(await sets()).toEqual([]);
    expect(await ends()).toEqual(['opacity']);
  });

  it('calls a drag of an offset off, preview and all, when the box is set to another position meanwhile', async () => {
    await open({ base: { position: 'relative', top: '10px' } });
    const top = field('top');
    const letGo = await press(top, 4);
    await expect.poll(() => previews()).toContainEqual(['top', '12px']);
    // Normal arrives (chosen just before the drag, its save landing now).
    await page.evaluate("window.setFromElsewhere('position', 'static')");
    await expect.poll(() => ends()).toContain('top');
    expect(await scrubbing()).toBe(false);
    await letGo();
    expect(await sets()).toEqual([]);
  });

  it('saves the value shown where it is let go, though a key was let go first', async () => {
    await open({ base: { fontSize: '16px' } });
    const size = field('fontSize');
    const letGo = await press(size, 2, ['Alt']);
    expect(await size.inputValue()).toBe('16.1px');
    await page.keyboard.up('Alt');
    await page.mouse.up();
    expect(await sets()).toEqual([['fontSize', '16.1px', OWN]]);
    await letGo();
  });

  it('calls a press off when the value changes before it moves', async () => {
    await open({ base: { opacity: 0.5 } });
    const opacity = field('opacity');
    const box = (await opacity.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 10, y);
    await page.mouse.down();
    await page.evaluate("window.setFromElsewhere('opacity', 0.2)");
    await expect.poll(() => opacity.inputValue()).toBe('0.2');
    await page.mouse.move(box.x + 30, y, { steps: 4 });
    await page.mouse.up();
    expect(await scrubbing()).toBe(false);
    expect(await sets()).toEqual([]);
    expect(await previews()).toEqual([]);
  });

  it('drags a transform axis again only once the stack’s save is answered', async () => {
    await open({ base: { transform: { transforms: [], perspective: '500px' } } });
    await page.evaluate('window.slow = 1500');
    const distance = page.getByRole('textbox', { name: 'Transforms perspective' });
    let letGo = await press(distance, 4);
    await letGo();
    expect(await sets()).toHaveLength(1);
    // Its save still on its way: a second drag starts from nothing the project holds yet, and is not one.
    letGo = await press(distance, 10);
    expect(await scrubbing()).toBe(false);
    await letGo();
    expect(await sets()).toHaveLength(1);
    // Off the field (nothing typed in it), the saved stack shows.
    await page.mouse.click(1, 1);
    await expect.poll(() => distance.inputValue(), { timeout: 5000 }).toBe('520px');
  });

  it('drags a transform axis past the end of its slider, saving the stack once as a step of its own', async () => {
    await open({ base: { transform: { transforms: [], perspective: '2500px' } } });
    const distance = page.getByRole('textbox', { name: 'Transforms perspective' });
    expect(await distance.inputValue()).toBe('2500px');
    const letGo = await press(distance, 4);
    // Two of its slider's steps of 10px.
    expect(await distance.inputValue()).toBe('2520px');
    await letGo();
    expect(await sets()).toEqual([['transform', { transforms: [], perspective: '2520px' }, OWN]]);
  });
});
