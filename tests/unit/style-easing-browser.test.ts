/**
 * The Easing editor in a real browser (#4524): the row names the easing and opens a popover of preset curves beside a
 * graph whose two control points drag and nudge the curve, saving once as a drag ends; Escape calls a drag off, and a
 * dot runs with the curve until paused. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://easing.test';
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
  'window.revs = [];',
  'window.previews = [];',
  'window.ends = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles);',
  '  window.restyle = setStyles;',
  '  const onSet = (prop, value, rev) => {',
  '    window.sets.push([prop, value]);',
  '    window.revs.push(rev);',
  '    const apply = () => setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  // A slow project takes a while to save, as a real one can.
  '    if (!window.slow) return apply();',
  '    window.saving = (window.saving ?? 0) + 1;',
  '    return new Promise((done) => setTimeout(() => { apply(); done(undefined); window.saving--; }, window.slow));',
  '  };',
  '  const onPreview = (prop, value) => (value === null ? window.ends.push(prop) : window.previews.push([prop, value]));',
  "  return h(StyleControls, { styles, inherited: window.__inherited, allowed: ['transitionEasing', 'transitionDuration'], tokens: window.__theme.tokens, onSet, onPreview });",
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
        name: 'easing',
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

/** The editor's own layout, which the test page has no stylesheet for: the graph and its handles placed as the app places them. */
const LAYOUT = `
  .style-easing-pop { position: fixed; width: 400px; }
  .easing-graph { position: relative; width: 200px; height: 200px; }
  .easing-graph > svg { position: absolute; inset: 0; width: 100%; height: 100%; }
  .easing-handle { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; padding: 0; touch-action: none; }
  .easing-track { position: relative; display: block; width: 200px; height: 14px; }
  .easing-runner { position: absolute; inset: 0; display: block; }
`;

describe.skipIf(!browserInstalled)('Easing editor (#4524)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Easings', false);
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
  const toggle = () => page.getByTestId('style-easing-toggle');
  const focusedIs = (testId: string) => page.evaluate<boolean>(`document.activeElement?.dataset.testid === '${testId}'`);
  const dialog = () => page.getByRole('dialog', { name: 'Easing' });
  const presets = () => page.getByRole('group', { name: 'Easing presets' });
  const point = (which: 'First' | 'Second') =>
    page.getByRole('group', { name: 'Easing curve' }).getByRole('button', { name: new RegExp(`^${which}`) });
  const graph = () => page.locator('.easing-graph');
  const centre = async (which: 'First' | 'Second') => {
    const b = (await point(which).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };

  it('names the easing, and opens a popover of preset curves that save their easing', async () => {
    await open({ base: { transitionEasing: 'ease-out' } });
    expect(await toggle().getAttribute('aria-label')).toBe('Easing: Ease out');
    await toggle().click();
    await dialog().waitFor();
    for (const family of ['Default', 'Ease in', 'Ease out', 'Ease in and out'])
      expect(await presets().getByRole('group', { name: family, exact: true }).count(), family).toBe(1);
    expect(await presets().getByRole('button', { name: 'Ease out', exact: true }).getAttribute('aria-pressed')).toBe('true');
    await presets().getByRole('button', { name: 'Expo out' }).click();
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'cubic-bezier(0.16, 1, 0.3, 1)']]);
    await expect.poll(() => toggle().getAttribute('aria-label')).toBe('Easing: Expo out');
    expect(await presets().getByRole('button', { name: 'Expo out' }).getAttribute('aria-pressed')).toBe('true');
    // Default takes this size's easing away, so what shows through (or CSS's own ease) is in effect.
    await presets().getByRole('button', { name: 'Default' }).click();
    await expect.poll(() => sets()).toContainEqual(['transitionEasing', null]);
    await expect.poll(() => toggle().getAttribute('aria-label')).toBe('Easing: Default');
  });

  it('drags a control point, saving once as it is let go, its time kept inside 0 to 1', async () => {
    await open({ base: { transitionEasing: 'linear' } });
    await toggle().click();
    const box = (await graph().boundingBox())!;
    const from = await centre('Second');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    // Past the graph's right edge and over its top: the time stops at 1, the progress at the top of the range drawn.
    await page.mouse.move(box.x + box.width * 1.4, box.y - 40, { steps: 6 });
    expect(await sets()).toEqual([]);
    expect(await point('Second').getAttribute('aria-label')).toBe('Second control point, time 1, progress 1.15');
    await page.mouse.up();
    await expect.poll(() => sets()).toHaveLength(1);
    const [[prop, value]] = await sets();
    expect(prop).toBe('transitionEasing');
    expect(value).toBe('cubic-bezier(0, 0, 1, 1.15)');
    await expect.poll(() => toggle().getAttribute('aria-label')).toBe(`Easing: ${value}`);
  });

  it('calls a drag off with Escape, then closes with a second Escape back to its row', async () => {
    await open({ base: { transitionEasing: 'ease' } });
    await toggle().click();
    const box = (await graph().boundingBox())!;
    const from = await centre('First');
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8, { steps: 5 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await sets()).toEqual([]);
    expect(await dialog().count()).toBe(1);
    expect(await point('First').getAttribute('aria-label')).toBe('First control point, time 0.25, progress 0.1');
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog().count()).toBe(0);
    expect(await focusedIs('style-easing-toggle')).toBe(true);
  });

  it('nudges a control point with the arrow keys, Shift for bigger steps', async () => {
    await open({ base: { transitionEasing: 'linear' } });
    await toggle().click();
    await point('First').focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'cubic-bezier(0, 0.01, 1, 1)']]);
    await page.keyboard.press('Shift+ArrowRight');
    await expect.poll(() => sets()).toContainEqual(['transitionEasing', 'cubic-bezier(0.1, 0.01, 1, 1)']);
    // A time never goes below 0.
    await point('First').focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(async () => (await sets()).at(-1)).toEqual(['transitionEasing', 'cubic-bezier(0, 0.01, 1, 1)']);
  });

  it('moves a point down with ArrowDown, and saves a repair to a curve stored outside the grammar', async () => {
    await open({ base: { transitionEasing: 'cubic-bezier(1.2, 0.5, 0.5, 1)' } });
    await toggle().click();
    const field = page.getByLabel('Easing CSS value', { exact: true });
    // What the row draws for it (its time brought inside 1) saves, though the stored text clamps to the same curve.
    await field.fill('cubic-bezier(1, 0.5, 0.5, 1)');
    await field.press('Enter');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'cubic-bezier(1, 0.5, 0.5, 1)']]);
    await point('First').focus();
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => sets()).toContainEqual(['transitionEasing', 'cubic-bezier(1, 0.49, 0.5, 1)']);
  });

  it('saves CSS typed and left by a press outside, and drops refused CSS as it closes', async () => {
    await open({});
    await toggle().click();
    const field = page.getByLabel('Easing CSS value', { exact: true });
    await field.fill('cubic-bezier(0.2, 0.4, 0.6, 0.8)');
    await page.mouse.click(5, 5);
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'cubic-bezier(0.2, 0.4, 0.6, 0.8)']]);
    await expect.poll(() => dialog().count()).toBe(0);
    await toggle().click();
    await field.fill('bounce');
    await page.mouse.click(5, 5);
    await expect.poll(() => dialog().count()).toBe(0);
    expect(await sets()).toHaveLength(1);
  });

  it('saves a preset matching CSS typed and still on its way, rather than taking that save as done', async () => {
    await open({});
    await page.evaluate('window.slow = 1500');
    await toggle().click();
    await page.getByLabel('Easing CSS value', { exact: true }).fill('linear');
    await presets().getByRole('button', { name: 'Linear', exact: true }).click();
    await expect
      .poll(() => sets())
      .toEqual([
        ['transitionEasing', 'linear'],
        ['transitionEasing', 'linear']
      ]);
  });

  it('saves CSS typed and left with Tab as it closes, back to its row', async () => {
    await open({});
    await toggle().click();
    await page.getByLabel('Easing CSS value', { exact: true }).fill('cubic-bezier(0.3, 0, 0.7, 1)');
    await page.keyboard.press('Tab');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'cubic-bezier(0.3, 0, 0.7, 1)']]);
    await expect.poll(() => dialog().count()).toBe(0);
    expect(await focusedIs('style-easing-toggle')).toBe(true);
  });

  it('saves nothing once the Inspector stands aside, as when another person takes the element', async () => {
    await open({ base: { transitionEasing: 'ease' } });
    await toggle().click();
    await page.evaluate("document.getElementById('root').inert = true");
    await presets().getByRole('button', { name: 'Linear' }).click();
    // The next placement closes it, with its row.
    await page.evaluate('window.dispatchEvent(new Event("resize"))');
    await expect.poll(() => dialog().count()).toBe(0);
    expect(await sets()).toEqual([]);
  });

  it('closes when Tab leaves its last field, back to its row', async () => {
    await open({});
    await toggle().click();
    await page.getByLabel('Easing CSS value', { exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect.poll(() => dialog().count()).toBe(0);
    expect(await focusedIs('style-easing-toggle')).toBe(true);
  });

  it('saves a typed curve with its times clamped, and refuses what is not an easing', async () => {
    await open({});
    await toggle().click();
    const field = page.getByLabel('Easing CSS value', { exact: true });
    await field.fill('cubic-bezier(1.5, 0.2, -1, 1.4)');
    await field.press('Enter');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'cubic-bezier(1, 0.2, 0, 1.4)']]);
    await field.fill('steps(3)');
    await field.press('Enter');
    await expect.poll(() => page.getByRole('alert').textContent()).toMatch(/not an easing/);
    expect(await sets()).toHaveLength(1);
  });

  it('runs a dot with the curve at the transition’s duration, and pauses it', async () => {
    await open({ base: { transitionEasing: 'overshoot', transitionDuration: 400 } });
    await toggle().click();
    const runner = page.locator('.easing-runner');
    const run = () =>
      page.evaluate<{ state?: string; duration?: number; easing?: string; path: [number, string][] }>(`(() => {
        const [a] = document.querySelector('.easing-runner').getAnimations();
        const frames = a ? a.effect.getKeyframes() : [];
        return {
          state: a?.playState,
          duration: a?.effect.getComputedTiming().duration,
          easing: frames[0]?.easing,
          path: frames.map((f) => [f.computedOffset, f.transform])
        };
      })()`);
    // The dot arrives after the transition's own 400 ms, then rests for the remaining 700 ms.
    expect(await run()).toEqual({
      state: 'running',
      duration: 1100,
      easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
      path: [
        [0, 'translateX(0%)'],
        [400 / 1100, 'translateX(100%)'],
        [1, 'translateX(100%)']
      ]
    });
    expect(await page.locator('.easing-duration').textContent()).toBe('400 ms');
    const play = page.getByTestId('easing-play');
    expect(await play.getAttribute('aria-label')).toBe('Pause the Easing preview');
    await play.click();
    await expect.poll(async () => (await run()).state).toBe('paused');
    expect(await play.getAttribute('aria-label')).toBe('Play the Easing preview');
    // Closing the popover takes the animation with it.
    await page.keyboard.press('Escape');
    await expect.poll(() => runner.count()).toBe(0);
  });

  it('draws a spring through its samples and animates the preview with its linear() easing', async () => {
    await open({ base: { transitionEasing: 'spring-bouncy', transitionDuration: 400 } });
    expect(((await toggle().locator('.easing-glyph path').getAttribute('d')) ?? '').split('L').length).toBeGreaterThan(30);
    await toggle().click();
    expect(((await page.locator('.easing-graph .easing-curve').getAttribute('d')) ?? '').split('L').length).toBeGreaterThan(30);
    expect(await page.locator('.easing-handle').count()).toBe(0);
    const easing = await page.evaluate<string>(
      `document.querySelector('.easing-runner').getAnimations()[0].effect.getKeyframes()[0].easing`
    );
    expect(easing).toMatch(/^linear\((?:[^,]+,){30,}/);
    await page.getByRole('button', { name: 'Snappy spring' }).click();
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'spring-snappy']]);
  });

  it('tunes a spring with Damping and Frequency, redrawing it live and saving once let go (#5374)', async () => {
    await open({ base: { transitionEasing: 'spring-bouncy', transitionDuration: 400 } });
    await toggle().click();
    const damping = page.getByRole('slider', { name: 'Easing spring damping' });
    const frequency = page.getByRole('slider', { name: 'Easing spring frequency' });
    expect(await damping.inputValue()).toBe('0.3');
    expect(await frequency.inputValue()).toBe('17');
    const curve = () => page.locator('.easing-graph .easing-curve').getAttribute('d');
    const keyframe = () =>
      page.evaluate<string>(`document.querySelector('.easing-runner').getAnimations()[0].effect.getKeyframes()[0].easing`);
    const before = await curve();
    // Held down, the curve and the preview change at once, and nothing is saved yet.
    await damping.focus();
    await page.keyboard.down('ArrowRight');
    await expect.poll(curve).not.toBe(before);
    expect(await keyframe()).toMatch(/^linear\(/);
    expect(await sets()).toEqual([]);
    // Let go, it is saved once, as the spring it now is.
    await page.keyboard.up('ArrowRight');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'spring(0.31, 17)']]);
    await expect.poll(() => toggle().getAttribute('aria-label')).toBe('Easing: spring(0.31, 17)');
    // Frequency dragged with a pointer: saved once, as the pointer is released.
    const box = (await frequency.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2, { steps: 4 });
    expect((await sets()).length).toBe(1);
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 4);
    await page.mouse.up();
    await expect.poll(() => sets().then((s) => s.length)).toBe(2);
    expect((await sets())[1][1]).toMatch(/^spring\(0\.31, (3\d|40)(\.\d+)?\)$/);
  });

  it('calls a spring change off with Escape while a key holds it, and ends a change only when the moving key is let go (#5374)', async () => {
    await open({ base: { transitionEasing: 'spring(0.4, 14)', transitionDuration: 400 } });
    await toggle().click();
    const damping = page.getByRole('slider', { name: 'Easing spring damping' });
    await damping.focus();
    // Escape while the key is held: the change goes, the popover stays, and the key let go saves nothing.
    await page.keyboard.down('ArrowRight');
    await expect.poll(() => damping.inputValue()).toBe('0.41');
    await page.keyboard.press('Escape');
    await expect.poll(() => damping.inputValue()).toBe('0.4');
    // The key still held repeats: the change called off stays off.
    await page.keyboard.down('ArrowRight');
    expect(await damping.inputValue()).toBe('0.4');
    await page.keyboard.up('ArrowRight');
    expect(await dialog().count()).toBe(1);
    expect(await sets()).toEqual([]);
    // A modifier let go first does not end it; the arrow let go does, saved against the revision it started from.
    await page.keyboard.down('Shift');
    await page.keyboard.down('ArrowRight');
    await page.keyboard.up('Shift');
    expect(await sets()).toEqual([]);
    await page.keyboard.up('ArrowRight');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'spring(0.41, 14)']]);
    expect(await page.evaluate<unknown[]>('window.revs')).toEqual([1]);
  });

  it('calls off a spring change held while another window saves the easing, so it never saves over it (#5374)', async () => {
    await open({ base: { transitionEasing: 'spring(0.4, 14)', transitionDuration: 400 } });
    await toggle().click();
    const damping = page.getByRole('slider', { name: 'Easing spring damping' });
    await damping.focus();
    await page.keyboard.down('ArrowRight');
    await expect.poll(() => damping.inputValue()).toBe('0.41');
    await page.evaluate(`window.restyle({ base: { transitionEasing: 'spring(0.6, 20)', transitionDuration: 400 } })`);
    await expect.poll(() => damping.inputValue()).toBe('0.6');
    await page.keyboard.down('ArrowRight');
    expect(await damping.inputValue()).toBe('0.6');
    await page.keyboard.up('ArrowRight');
    expect(await sets()).toEqual([]);
    // A new press starts a new change, from the spring now saved.
    await damping.press('ArrowRight');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'spring(0.61, 20)']]);
  });

  it('starts no spring change while its last save is on its way, and gives way to CSS typed (#5374)', async () => {
    await open({ base: { transitionEasing: 'spring(0.4, 14)', transitionDuration: 400 } });
    await page.evaluate('window.slow = 600');
    await toggle().click();
    const damping = page.getByRole('slider', { name: 'Easing spring damping' });
    const frequency = page.getByRole('slider', { name: 'Easing spring frequency' });
    await damping.press('ArrowRight');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'spring(0.41, 14)']]);
    // The save is still on its way: Frequency stays where it is, and nothing more is sent.
    await frequency.press('ArrowRight');
    expect(await frequency.inputValue()).toBe('14');
    await expect.poll(() => page.evaluate<number>('window.saving'), { timeout: 3000 }).toBe(0);
    await frequency.press('ArrowRight');
    await expect
      .poll(() => sets())
      .toEqual([
        ['transitionEasing', 'spring(0.41, 14)'],
        ['transitionEasing', 'spring(0.41, 14.1)']
      ]);
    await expect.poll(() => page.evaluate<number>('window.saving'), { timeout: 3000 }).toBe(0);
    // A spring that would not settle, then CSS typed: the CSS is saved, and the spring's problem goes with its draft.
    await page.evaluate('window.slow = 0');
    await frequency.press('Home');
    const problem = page.getByRole('status').filter({ hasText: 'still moving' });
    await expect.poll(() => problem.count()).toBe(1);
    const css = page.getByLabel('Easing CSS value', { exact: true });
    await css.fill('spring(0.5, 12)');
    await css.press('Enter');
    await expect.poll(() => problem.count()).toBe(0);
    await expect.poll(() => frequency.inputValue()).toBe('12');
    expect((await sets()).at(-1)).toEqual(['transitionEasing', 'spring(0.5, 12)']);
    expect((await sets()).length).toBe(3);
  });

  it('draws a spring that would not settle without saving it, until it is moved back or Escape puts it back (#5374)', async () => {
    await open({ base: { transitionDuration: 400 } }, { base: { transitionEasing: 'spring(0.4, 14)' } });
    expect(await toggle().getAttribute('aria-label')).toMatch(/^Easing: spring\(0\.4, 14\)/);
    await toggle().click();
    // Shown through from the style under it, tuned like one of its own.
    const frequency = page.getByRole('slider', { name: 'Easing spring frequency' });
    expect(await frequency.inputValue()).toBe('14');
    await frequency.focus();
    await page.keyboard.press('Home');
    const problem = page.getByRole('status').filter({ hasText: 'still moving' });
    await expect.poll(() => problem.count()).toBe(1);
    expect(await problem.textContent()).toContain('spring(0.4, 4)');
    expect(await frequency.getAttribute('aria-invalid')).toBe('true');
    expect(await sets()).toEqual([]);
    // Escape puts the spring shown back, and leaves the popover open.
    await page.keyboard.press('Escape');
    await expect.poll(() => problem.count()).toBe(0);
    expect(await frequency.inputValue()).toBe('14');
    expect(await dialog().count()).toBe(1);
    expect(await sets()).toEqual([]);
    // Moved to one that settles, it is saved here.
    await page.keyboard.press('Home');
    await expect.poll(() => problem.count()).toBe(1);
    await page.keyboard.press('End');
    await expect.poll(() => sets()).toEqual([['transitionEasing', 'spring(0.4, 40)']]);
  });
});
