/**
 * The transform stack and origin pad in a real browser (#4600): layers are added, reordered, hidden and removed, each
 * axis's slider keeps the unit its text has and is off for an expression whose text stays editable, a linked scale moves
 * X and Y in one save, a self perspective of zero is taken out, and the origin pad clears at the middle. The editor's
 * bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://transforms.test';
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
  'window.revisions = [];',
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles);',
  '  const onSet = (prop, value, revision) => {',
  '    window.sets.push([prop, value]);',
  '    window.revisions.push(revision ?? null);',
  '    const apply = () => setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  // A slow project takes a while to save, as a real one can.
  '    if (!window.slow) return apply();',
  '    return new Promise((done) => setTimeout(() => { apply(); done(undefined); }, window.slow));',
  '  };',
  '  const onPreview = (prop, value) => (value === null ? window.ends.push(prop) : window.previews.push([prop, value]));',
  '  return h(StyleControls, { styles, inherited: window.__inherited, allowed: window.__allowed, tokens: window.__theme.tokens, onSet, onPreview });',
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
        name: 'transforms',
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

const ALLOWED = ['transform', 'transformOrigin', 'backfaceVisibility', 'perspective', 'perspectiveOrigin'];
const tilt = { kind: 'rotate', x: '0deg', y: '30deg', z: '0deg' };

describe.skipIf(!browserInstalled)('Transform stack and origin pad (#4600)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Transforms', false);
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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__allowed = ${JSON.stringify(ALLOWED)}; window.__theme = ${theme}; window.__project = ${project}; window.__styles = ${JSON.stringify(styles)}; window.__inherited = ${inherited ? JSON.stringify(inherited) : 'undefined'};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('[data-group="motion"]').waitFor();
    // Every row of the group, the ones kept behind it included.
    const more = page.locator('[data-group="motion"] :is(.style-group-toggle, .style-group-more)');
    if ((await more.count()) && (await more.getAttribute('aria-expanded')) === 'false') await more.click();
  };
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const last = async () => (await sets()).at(-1);
  const previews = () => page.evaluate<[string, unknown][]>('window.previews');
  const slow = (ms: number) => page.evaluate(`window.slow = ${ms}`);
  const stack = () => page.getByRole('group', { name: 'Transforms layers' });
  const nudge = async (slider: string, key = 'ArrowRight') => {
    await page.getByRole('slider', { name: slider }).focus();
    await page.keyboard.press(key);
  };

  it('adds, reorders, hides and removes layers, saving the whole stack each time', async () => {
    await open({ base: { transform: { transforms: [tilt] } } });
    await stack().getByRole('combobox', { name: 'Add to transforms' }).selectOption('skew');
    await expect.poll(last).toEqual(['transform', { transforms: [tilt, { kind: 'skew', x: '10deg', y: '0deg' }] }]);
    await stack().getByRole('button', { name: 'Move Skew up' }).click();
    await expect.poll(last).toEqual(['transform', { transforms: [{ kind: 'skew', x: '10deg', y: '0deg' }, tilt] }]);
    await stack().getByRole('button', { name: 'Hide Rotate' }).click();
    await expect.poll(last).toEqual([
      'transform',
      {
        transforms: [
          { kind: 'skew', x: '10deg', y: '0deg' },
          { ...tilt, hidden: true }
        ]
      }
    ]);
    expect(await stack().getByRole('button', { name: 'Hide Rotate' }).getAttribute('aria-pressed')).toBe('true');
    await stack().getByRole('button', { name: 'Remove Skew' }).click();
    await expect.poll(last).toEqual(['transform', { transforms: [{ ...tilt, hidden: true }] }]);
    // The last layer gone, with nothing beneath it, the rule goes too.
    await stack().getByRole('button', { name: 'Remove Rotate' }).click();
    await expect.poll(last).toEqual(['transform', null]);
  });

  it('moves a slider in the unit its text has, previewing the step and saving once', async () => {
    await open({ base: { transform: { transforms: [{ kind: 'move', x: '2rem', y: '0px', z: '0px' }] } } });
    await nudge('Move X slider');
    await expect.poll(last).toEqual(['transform', { transforms: [{ kind: 'move', x: '2.05rem', y: '0px', z: '0px' }] }]);
    expect(await sets()).toHaveLength(1);
    expect((await previews()).at(-1)).toEqual(['transform', { transforms: [{ kind: 'move', x: '2.05rem', y: '0px', z: '0px' }] }]);
    await expect.poll(() => page.getByRole('textbox', { name: 'Move X' }).inputValue()).toBe('2.05rem');
  });

  it('turns a slider off for an expression, whose text can still be changed', async () => {
    await open({ base: { transform: { transforms: [{ kind: 'move', x: 'calc(1rem + 2px)', y: '0px', z: '0px' }] } } });
    expect(await page.getByRole('slider', { name: 'Move X slider' }).isDisabled()).toBe(true);
    expect(await page.getByRole('slider', { name: 'Move Y slider' }).isDisabled()).toBe(false);
    const x = page.getByRole('textbox', { name: 'Move X' });
    await x.fill('none');
    await x.press('Enter');
    // A word is not a length: nothing is saved, and no unit is added to it.
    expect(await sets()).toEqual([]);
    await x.fill('3');
    await x.press('Enter');
    await expect.poll(last).toEqual(['transform', { transforms: [{ kind: 'move', x: '3px', y: '0px', z: '0px' }] }]);
    await expect.poll(() => page.getByRole('slider', { name: 'Move X slider' }).isDisabled()).toBe(false);
  });

  it("moves a linked scale's X and Y together in one save, and apart once unlinked", async () => {
    await open({ base: { transform: { transforms: [{ kind: 'scale', x: '1.1', y: '1.1', z: '1' }] } } });
    const link = page.getByRole('button', { name: 'Link Scale X and Y' });
    expect(await link.getAttribute('aria-pressed')).toBe('true');
    await nudge('Scale X slider');
    await expect.poll(last).toEqual(['transform', { transforms: [{ kind: 'scale', x: '1.11', y: '1.11', z: '1' }] }]);
    expect(await sets()).toHaveLength(1);
    const linked = (await previews()).at(-1)?.[1] as { transforms: Array<{ x: string; y: string }> };
    expect(linked.transforms[0].x).toBe(linked.transforms[0].y);
    await link.click();
    expect(await link.getAttribute('aria-pressed')).toBe('false');
    await nudge('Scale Y slider');
    await expect.poll(last).toEqual(['transform', { transforms: [{ kind: 'scale', x: '1.11', y: '1.12', z: '1' }] }]);
  });

  it('shows a hidden layer again', async () => {
    await open({ base: { transform: { transforms: [{ ...tilt, hidden: true }] } } });
    const hide = stack().getByRole('button', { name: 'Hide Rotate' });
    expect(await hide.getAttribute('aria-pressed')).toBe('true');
    await hide.click();
    await expect.poll(last).toEqual(['transform', { transforms: [tilt] }]);
    await expect.poll(() => hide.getAttribute('aria-pressed')).toBe('false');
  });

  it("writes a value typed in a linked scale's X to its Y too", async () => {
    await open({ base: { transform: { transforms: [{ kind: 'scale', x: '1', y: '1', z: '1' }] } } });
    const x = page.getByRole('textbox', { name: 'Scale X' });
    await x.fill('1.3');
    await x.press('Enter');
    await expect.poll(last).toEqual(['transform', { transforms: [{ kind: 'scale', x: '1.3', y: '1.3', z: '1' }] }]);
  });

  it('drags a slider with the pointer, saving once where it is let go, even off the slider', async () => {
    await open({ base: { transform: { transforms: [{ kind: 'scale', x: '1', y: '1', z: '1' }] } } });
    const box = (await page.getByRole('slider', { name: 'Scale X slider' }).boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, y, { steps: 4 });
    // Let go well below the slider.
    await page.mouse.move(box.x + box.width * 0.75, y + 200);
    await page.mouse.up();
    await expect.poll(sets).toHaveLength(1);
    const [prop, value] = (await last())!;
    expect(prop).toBe('transform');
    const [layer] = (value as { transforms: Array<{ x: string; y: string }> }).transforms;
    expect(Number(layer.x)).toBeGreaterThan(1);
    expect(layer.y).toBe(layer.x);
    // It was saved against the project as it was when the drag began.
    expect(await page.evaluate('window.revisions')).toEqual([1]);
  });

  it('calls a nudge off with Escape: nothing is saved, and its preview goes', async () => {
    await open({ base: { transform: { transforms: [{ kind: 'move', x: '0px', y: '0px', z: '0px' }] } } });
    await page.getByRole('slider', { name: 'Move X slider' }).focus();
    await page.keyboard.down('ArrowRight');
    await expect.poll(async () => (await previews()).length).toBe(1);
    await page.keyboard.press('Escape');
    await page.keyboard.up('ArrowRight');
    expect(await sets()).toEqual([]);
    expect(await page.evaluate('window.ends')).toEqual(['transform']);
    await expect.poll(() => page.getByRole('textbox', { name: 'Move X' }).inputValue()).toBe('0px');
    expect(await sets()).toEqual([]);
  });

  it('keeps every quick nudge while the saves before it are on their way', async () => {
    await open({ base: { transform: { transforms: [{ kind: 'move', x: '0px', y: '0px', z: '0px' }] } } });
    await slow(300);
    await nudge('Move X slider');
    await page.keyboard.press('ArrowRight');
    await expect.poll(sets).toHaveLength(2);
    expect((await last())?.[1]).toEqual({ transforms: [{ kind: 'move', x: '2px', y: '0px', z: '0px' }] });
    // The first is made against the project as it is; the second goes on from the first, not against a revision the
    // first has moved on.
    expect(await page.evaluate('window.revisions')).toEqual([1, null]);
    await expect.poll(() => page.getByRole('textbox', { name: 'Move X' }).inputValue()).toBe('2px');
  });

  it('writes a self perspective, and takes it out at zero', async () => {
    await open({ base: { transform: { transforms: [tilt] } } });
    const distance = page.getByRole('textbox', { name: 'Transforms perspective' });
    expect(await distance.getAttribute('placeholder')).toBe('None');
    await distance.fill('800');
    await distance.press('Enter');
    await expect.poll(last).toEqual(['transform', { transforms: [tilt], perspective: '800px' }]);
    await distance.fill('0');
    await distance.press('Enter');
    await expect.poll(last).toEqual(['transform', { transforms: [tilt] }]);
  });

  it('chooses an origin on the pad or by its Left and Top, clearing it at the middle', async () => {
    await open({ base: { transform: { transforms: [tilt] } } });
    const pad = page.getByRole('group', { name: 'Transform origin' });
    expect(await pad.getByRole('button', { name: 'Transform origin: Center' }).getAttribute('aria-pressed')).toBe('true');
    await pad.getByRole('button', { name: 'Transform origin: Top left' }).click();
    await expect.poll(last).toEqual(['transformOrigin', '0% 0%']);
    await expect.poll(() => pad.getByRole('button', { name: 'Transform origin: Top left' }).getAttribute('aria-pressed')).toBe('true');
    const left = pad.getByRole('textbox', { name: 'Transform origin left, percent' });
    await left.fill('25');
    await left.press('Enter');
    await expect.poll(last).toEqual(['transformOrigin', '25% 0%']);
    const top = pad.getByRole('textbox', { name: 'Transform origin top, percent' });
    await top.fill('75');
    await top.press('Enter');
    await expect.poll(last).toEqual(['transformOrigin', '25% 75%']);
    await expect.poll(() => pad.getByRole('button', { name: 'Transform origin: Bottom left' }).getAttribute('aria-pressed')).toBe('false');
    await pad.getByRole('button', { name: 'Transform origin: Center' }).click();
    await expect.poll(last).toEqual(['transformOrigin', null]);
  });

  it('keeps Left and Top typed one after the other before the first is saved', async () => {
    await open({ base: { transform: { transforms: [tilt] } } });
    await slow(300);
    const pad = page.getByRole('group', { name: 'Transform origin' });
    const left = pad.getByRole('textbox', { name: 'Transform origin left, percent' });
    const top = pad.getByRole('textbox', { name: 'Transform origin top, percent' });
    await left.fill('25');
    await left.press('Enter');
    await top.fill('75');
    await top.press('Enter');
    await expect.poll(sets).toEqual([
      ['transformOrigin', '25% 50%'],
      ['transformOrigin', '25% 75%']
    ]);
  });

  it('keeps the middle as a point of its own where something under it sets another', async () => {
    await open({ base: { transform: { transforms: [tilt] } } }, { base: { transformOrigin: '100% 100%' } });
    const pad = page.getByRole('group', { name: 'Transform origin' });
    // What shows through is what the pad shows until one is chosen here.
    expect(await pad.getByRole('button', { name: 'Transform origin: Bottom right' }).getAttribute('aria-pressed')).toBe('true');
    await pad.getByRole('button', { name: 'Transform origin: Center' }).click();
    await expect.poll(last).toEqual(['transformOrigin', '50% 50%']);
  });

  it('says a back face is visible until one is chosen', async () => {
    await open({ base: { transform: { transforms: [tilt] } } });
    const face = page.getByRole('combobox', { name: 'Back face' });
    expect(await face.locator('option:checked').textContent()).toBe('Visible');
    await face.selectOption('hidden');
    await expect.poll(last).toEqual(['backfaceVisibility', 'hidden']);
  });
});
