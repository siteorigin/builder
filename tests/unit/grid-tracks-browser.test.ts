/**
 * A grid's track sizes in a real browser (#4598): the track editor's chips, Add, Duplicate, moving and removing them up
 * to 12, each track's Default and Min/Max popover with arrow-key steps in its own unit, Auto-fit and why it cannot be
 * turned on, an auto track set back to auto, and custom text left as it is. The editor's bridge is faked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://grid-tracks.test';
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
  'function Host() {',
  '  const [styles, setStyles] = useState(window.__styles);',
  '  const onSet = (prop, value) => {',
  '    window.sets.push([prop, value]);',
  '    if (window.refuse) return false;',
  '    if (window.late) return new Promise((r) => { window.refuseNow = () => r(false); });',
  '    setStyles((s) => { const base = { ...(s.base ?? {}) }; if (value === null) delete base[prop]; else base[prop] = value; return { base }; });',
  '  };',
  "  return h(StyleControls, { styles, inherited: undefined, allowed: ['layout', 'columns', 'gridTemplate', 'gridTemplateRows', 'gridAutoRows', 'gridAutoColumns'], tokens: window.__theme.tokens, onSet });",
  '}',
  "createRoot(document.getElementById('root')).render(h(Host));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.calls = [];
  let held = null;
  window.hold = () => { let r; held = new Promise((x) => (r = x)); window.release = r; };
  const project = {
    addLibraryFont: async (ref, opening) => {
      window.calls.push([ref, opening]);
      if (held) await held;
      return { ok: true, family: 'Library ' + ref.id, stack: "'Library " + ref.id + "', system-ui, sans-serif", assetIds: ['a_lib'] };
    },
    fontLibraryPreview: async () => ({ ok: false, message: 'offline' })
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? new Proxy(project, { get: (t, k) => (k in t ? t[k] : any('project.' + String(k))) }) : any(String(key))) });
  // Escape the editor itself would read, as leaving the selection.
  window.escapes = 0;
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.escapes++; });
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
        name: 'grid-tracks',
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

describe.skipIf(!browserInstalled)('The grid track editor (#4598)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Tracks', false);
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
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${theme}; window.__project = ${project}; window.__styles = ${JSON.stringify(styles)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const sets = () => page.evaluate<[string, unknown][]>('window.sets');
  const group = (name: string) => page.getByRole('group', { name, exact: true });
  const columns = () => group('Column sizes');
  const chip = (name: RegExp) => page.getByRole('button', { name });
  const popover = (name: string) => page.getByRole('dialog', { name });
  const fitSwitch = () => columns().getByRole('switch', { name: 'Auto-fit' });

  it('adds, sizes, duplicates, moves and removes columns', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 2fr' } });
    expect(await columns().textContent()).toContain('2 columns');
    await columns().getByRole('button', { name: 'Add column' }).click();
    // A new column copies the last, and its popover opens.
    await expect.poll(() => sets()).toEqual([['gridTemplate', '1fr 2fr 2fr']]);
    await expect.poll(() => popover('Column 3').isVisible()).toBe(true);
    await page.keyboard.press('Escape');
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByRole('radio', { name: 'Min/Max' }).click();
    // Min starts at 0px, not a bare 0, so the column can shrink past its content.
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', 'minmax(0px, 1fr) 2fr 2fr']);
    const max = popover('Column 1').getByLabel('Max', { exact: true });
    await max.press('ArrowUp');
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', 'minmax(0px, 1.1fr) 2fr 2fr']);
    await popover('Column 1').getByLabel('Min', { exact: true }).press('Shift+ArrowUp');
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', 'minmax(10px, 1.1fr) 2fr 2fr']);
    await popover('Column 1').getByRole('button', { name: 'Move later' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', '2fr minmax(10px, 1.1fr) 2fr']);
    // The popover follows the column it moved.
    await expect.poll(() => popover('Column 2').isVisible()).toBe(true);
    await popover('Column 2').getByRole('button', { name: 'Duplicate' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', '2fr minmax(10px, 1.1fr) minmax(10px, 1.1fr) 2fr']);
    await popover('Column 3').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', '2fr minmax(10px, 1.1fr) 2fr']);
    await popover('Column 3').waitFor({ state: 'detached' });
    // Back to Default keeps the maximum.
    await chip(/^Column 2:/).click();
    await popover('Column 2').getByRole('radio', { name: 'Default' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', '2fr 1.1fr 2fr']);
  });

  it('takes one size per field, closes on Escape after Enter, and moves a column earlier', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 4fr' } });
    await chip(/^Column 2:/).click();
    const size = popover('Column 2').getByLabel('Size', { exact: true });
    // A list belongs in Edit as CSS: typed into one size, it would add a column.
    await size.fill('2fr 3fr');
    await size.press('Enter');
    await expect.poll(() => size.getAttribute('aria-invalid')).toBe('true');
    expect(await popover('Column 2').textContent()).toContain('is not one size');
    // Refused, the text keeps focus: Escape puts the saved size back rather than closing the popover over it.
    const sizeId = await size.getAttribute('id');
    await expect.poll(() => page.evaluate<string | null>('document.activeElement?.id ?? null')).toBe(sizeId);
    await page.keyboard.press('Escape');
    await expect.poll(() => size.inputValue()).toBe('4fr');
    expect(await popover('Column 2').count()).toBe(1);
    await size.fill('3fr');
    await size.press('Enter');
    await expect.poll(() => sets()).toEqual([['gridTemplate', '1fr 3fr']]);
    // Enter lets go of the field: Escape still closes the popover, and focus goes back to the column.
    await page.keyboard.press('Escape');
    await popover('Column 2').waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate<string | null>("document.activeElement?.getAttribute('data-track') ?? null")).toBe('1');
    await chip(/^Column 2:/).click();
    await popover('Column 2').getByRole('button', { name: 'Move earlier' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', '3fr 1fr']);
  });

  it('commits a typed size when a press outside closes the popover', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 1fr' } });
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByLabel('Size', { exact: true }).fill('12rem');
    await page.mouse.click(5, 5);
    await expect.poll(() => sets()).toEqual([['gridTemplate', '12rem 1fr']]);
    await popover('Column 1').waitFor({ state: 'detached' });
  });

  it('commits a typed size when a press in the page preview takes focus', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 1fr' } });
    await page.evaluate(`(() => {
      const f = document.createElement('iframe');
      f.srcdoc = '<p>Preview</p>';
      f.style.cssText = 'position:fixed;right:0;bottom:0;width:200px;height:120px';
      document.body.append(f);
    })()`);
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByLabel('Size', { exact: true }).fill('12rem');
    await page.locator('iframe').contentFrame().locator('p').click();
    await expect.poll(() => sets()).toEqual([['gridTemplate', '12rem 1fr']]);
    await popover('Column 1').waitFor({ state: 'detached' });
  });

  it('closes a popover opened after a save that is refused late, once its track is another', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 2fr' } });
    await page.evaluate('window.late = true');
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByRole('button', { name: 'Move later' }).click();
    await page.keyboard.press('Escape');
    // Column 1 shows the moved 2fr until the save answers; refused, it is 1fr again, and the popover goes.
    await chip(/^Column 1: 2fr/).click();
    await page.evaluate('window.refuseNow()');
    await popover('Column 1').waitFor({ state: 'detached' });
    await expect.poll(() => chip(/^Column 1:/).getAttribute('aria-label')).toBe('Column 1: 1fr');
  });

  it('closes a popover opened after a refused Duplicate, even on an equal track', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 1fr 2fr' } });
    await page.evaluate('window.late = true');
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByRole('button', { name: 'Duplicate' }).click();
    await popover('Column 2').waitFor();
    await page.evaluate('window.refuseNow()');
    await popover('Column 2').waitFor({ state: 'detached' });
    await expect.poll(() => columns().textContent()).toContain('3 columns');
  });

  it('leaves a newer popover open when a size typed before it is refused', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 2fr' } });
    await page.evaluate('window.late = true');
    await chip(/^Column 1:/).click();
    const size = popover('Column 1').getByLabel('Size', { exact: true });
    await size.fill('5fr');
    await size.press('Enter');
    await page.keyboard.press('Escape');
    await popover('Column 1').waitFor({ state: 'detached' });
    await chip(/^Column 1: 5fr/).click();
    await page.evaluate('window.refuseNow()');
    await expect.poll(() => chip(/^Column 1:/).getAttribute('aria-label')).toBe('Column 1: 1fr');
    expect(await popover('Column 1').count()).toBe(1);
  });

  it('keeps open the popover a refused size was typed in', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 2fr' } });
    await page.evaluate('window.late = true');
    await chip(/^Column 1:/).click();
    const size = popover('Column 1').getByLabel('Size', { exact: true });
    await size.fill('5fr');
    await size.press('Enter');
    await expect.poll(() => sets()).toEqual([['gridTemplate', '5fr 2fr']]);
    await page.evaluate('window.refuseNow()');
    await expect.poll(() => chip(/^Column 1:/).getAttribute('aria-label')).toBe('Column 1: 1fr');
    expect(await popover('Column 1').count()).toBe(1);
  });

  it('writes nothing when two equal columns swap', async () => {
    await open({ base: { layout: 'grid', gridTemplate: 'repeat(2, 1fr)' } });
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByRole('button', { name: 'Move later' }).click();
    expect(await sets()).toEqual([]);
  });

  it('clears Row heights chosen back to auto from Presets or as CSS too', async () => {
    await open({ base: { layout: 'grid', gridAutoRows: '240px' } });
    const rows = group('Row heights');
    await rows.getByLabel('Row heights preset').selectOption('auto');
    await expect.poll(() => sets()).toEqual([['gridAutoRows', null]]);
  });

  it('stops at 12 tracks, saying why', async () => {
    await open({ base: { layout: 'grid', gridTemplate: 'repeat(12, 1fr)' } });
    expect(await columns().textContent()).toContain('12 columns');
    const add = columns().getByRole('button', { name: 'Add column' });
    expect(await add.getAttribute('aria-disabled')).toBe('true');
    await add.click({ force: true });
    await chip(/^Column 1:/).click();
    const duplicate = popover('Column 1').getByRole('button', { name: 'Duplicate' });
    expect(await duplicate.getAttribute('aria-disabled')).toBe('true');
    await duplicate.click({ force: true });
    expect(await sets()).toEqual([]);
  });

  it('wraps one column in Auto-fit and switches its sizes without nesting repeat() in minmax()', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '16rem' } });
    await fitSwitch().click();
    await expect.poll(() => sets()).toEqual([['gridTemplate', 'repeat(auto-fit, 16rem)']]);
    expect(await fitSwitch().getAttribute('aria-checked')).toBe('true');
    // One column repeats: there is nothing to add while it does.
    expect(await columns().getByRole('button', { name: 'Add column' }).getAttribute('aria-disabled')).toBe('true');
    await chip(/^Column 1:/).click();
    await popover('Column 1').getByRole('radio', { name: 'Min/Max' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', 'repeat(auto-fit, minmax(16rem, 1fr))']);
    // A minimum of 0 cannot fit: it stays in its field, unsaved.
    const min = popover('Column 1').getByLabel('Min', { exact: true });
    await min.fill('0px');
    await min.press('Enter');
    await expect.poll(() => min.getAttribute('aria-invalid')).toBe('true');
    expect((await sets()).length).toBe(2);
    await min.press('Escape');
    await popover('Column 1').getByRole('radio', { name: 'Default' }).click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', 'repeat(auto-fit, 16rem)']);
    await page.keyboard.press('Escape');
    await fitSwitch().click();
    await expect.poll(() => sets()).toContainEqual(['gridTemplate', '16rem']);
  });

  it('keeps Auto-fit off, with the reason, for more than one column or one with no length to fit by', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 1fr' } });
    expect(await fitSwitch().getAttribute('aria-disabled')).toBe('true');
    expect(await columns().textContent()).toContain('Remove the other tracks first');
    await fitSwitch().click({ force: true });
    await chip(/^Column 2:/).click();
    await popover('Column 2').getByRole('button', { name: 'Remove', exact: true }).click();
    await expect.poll(() => sets()).toEqual([['gridTemplate', '1fr']]);
    await expect.poll(() => columns().textContent()).toContain('length above 0');
    await fitSwitch().click({ force: true });
    expect(await sets()).toEqual([['gridTemplate', '1fr']]);
  });

  it('clears Row heights set back to auto, and steps a size in its own unit', async () => {
    await open({ base: { layout: 'grid', gridAutoRows: '240px' } });
    const rows = group('Row heights');
    await rows.getByRole('button', { name: /^Row height 1:/ }).click();
    const size = popover('Row height 1').getByLabel('Size', { exact: true });
    await size.press('ArrowUp');
    await expect.poll(() => sets()).toEqual([['gridAutoRows', '241px']]);
    await size.press('Shift+ArrowDown');
    await expect.poll(() => sets()).toContainEqual(['gridAutoRows', '231px']);
    await size.fill('auto');
    await size.press('Enter');
    // Nothing else shows through, so auto is the rule taken away.
    await expect.poll(() => sets()).toContainEqual(['gridAutoRows', null]);
  });

  it('leaves a value the tracks cannot show as text, writing nothing until it is changed', async () => {
    await open({ base: { layout: 'grid', gridTemplate: 'repeat(auto-fill, minmax(18rem, 1fr))' } });
    const text = columns().getByLabel('Column sizes CSS value');
    expect(await text.inputValue()).toBe('repeat(auto-fill, minmax(18rem, 1fr))');
    expect(
      await columns()
        .getByRole('button', { name: /^Column 1:/ })
        .count()
    ).toBe(0);
    await text.focus();
    await text.blur();
    expect(await sets()).toEqual([]);
    await text.fill('repeat(auto-fill, minmax(20rem, 1fr))');
    await text.press('Enter');
    await expect.poll(() => sets()).toEqual([['gridTemplate', 'repeat(auto-fill, minmax(20rem, 1fr))']]);
  });

  it('matches the site grid from Presets, saying so, and leaves it for columns of its own (#4902)', async () => {
    await open({ base: { layout: 'grid', columns: 3 } });
    await columns().getByLabel('Column sizes preset').selectOption('site');
    await expect.poll(() => sets()).toEqual([['gridTemplate', 'site']]);
    await expect.poll(() => columns().locator('[data-site-grid]').count()).toBe(1);
    expect(await columns().textContent()).toContain('Site grid');
    expect(await columns().getByLabel('Column sizes preset').inputValue()).toBe('site');
    // No tracks of its own to show, or to add to.
    expect(
      await columns()
        .getByRole('button', { name: /^Column 1:/ })
        .count()
    ).toBe(0);
    expect(await columns().getByRole('button', { name: 'Add column' }).count()).toBe(0);
    await columns().getByLabel('Column sizes preset').selectOption('1fr 2fr');
    await expect
      .poll(() => sets())
      .toEqual([
        ['gridTemplate', 'site'],
        ['gridTemplate', '1fr 2fr']
      ]);
    await expect.poll(() => columns().locator('[data-site-grid]').count()).toBe(0);
  });

  it('shows the equal columns Columns makes, and saves sizes of its own on the first change', async () => {
    await open({ base: { layout: 'grid', columns: 3 } });
    expect(await columns().textContent()).toContain('3 columns');
    expect(await columns().textContent()).toContain('Showing the equal columns Columns makes');
    await chip(/^Column 2:/).click();
    expect(await sets()).toEqual([]);
    await popover('Column 2').getByLabel('Size', { exact: true }).press('ArrowUp');
    await expect.poll(() => sets()).toEqual([['gridTemplate', '1fr 1.1fr 1fr']]);
  });

  it('puts a refused save back, keeping the saved tracks', async () => {
    await open({ base: { layout: 'grid', gridTemplate: '1fr 1fr' } });
    await page.evaluate('window.refuse = true');
    await columns().getByRole('button', { name: 'Add column' }).click();
    await expect.poll(() => sets()).toEqual([['gridTemplate', '1fr 1fr 1fr']]);
    await expect.poll(() => columns().textContent()).toContain('2 columns');
    // The popover the refused Add opened goes with it.
    await expect.poll(() => popover('Column 3').count()).toBe(0);
  });
});
