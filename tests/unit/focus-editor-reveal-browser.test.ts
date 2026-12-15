/**
 * The crop editor brings itself into view only when an author starts a crop (#6468), in a real browser with the real
 * FocusEditor inside a scrolling panel: a box measured after the picture is selected, or after a replacement picture
 * is chosen, leaves the panel where it was, so the replacement actions above stay in sight. Choosing a ratio or a fit
 * that starts a crop still scrolls the full picture into view.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://focus-reveal.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// A landscape picture whose library size is known, so its shape is there from the first render.
const picture = (fill: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="${fill}"/></svg>`)}`;
const FIRST = picture('teal');
const SECOND = picture('orange');

// The panel scrolls; the picture's replacement action sits above the editor and a tall spacer pushes the editor
// toward the panel's bottom edge, so growing into the full picture would cross it. `window.update` rerenders with
// new props, as the Inspector does when the selection, its measured box or its styles change.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { FocusEditor } from ${renderer('panels/FocusEditor')};`,
  `import { Hideable } from ${renderer('lib/hideable')};`,
  'function App() {',
  '  const [props, setProps] = useState(window.initial);',
  '  window.update = (patch) => flushSync(() => setProps((p) => ({ ...p, ...patch })));',
  '  const { hidden = false, ...editor } = props;',
  "  return h('div', { id: 'panel', style: { height: '400px', width: '320px', overflow: 'auto' } },",
  "    h('button', { id: 'change' }, 'Change'),",
  "    h('div', { style: { height: '300px' } }),",
  "    h(Hideable, { hidden }, h(FocusEditor, { ...editor, label: 'Focus point', under: undefined, previewed: true, onSet: () => Promise.resolve(null) })),",
  "    h('div', { style: { height: '40px' } }));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.builder = any('');
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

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
        name: 'focus-reveal',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The focus editor did not bundle');
  return chunk.code;
}

type Props = Record<string, unknown>;
const image = (src: string) => ({ src, width: 400, height: 300, below: [] });

describe.skipIf(!browserInstalled)('the crop editor coming into view', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const open = async (initial: Props) => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}; window.initial = ${JSON.stringify(initial)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await settle();
  };
  beforeEach(() => void (page = undefined as unknown as Page));
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  const settle = () => page.evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  const update = async (patch: Props) => {
    await page.evaluate(`window.update(${JSON.stringify(patch)})`);
    await settle();
  };
  const scrolled = () => page.evaluate<number>(`document.getElementById('panel').scrollTop`);
  // Whether the Change button is inside the panel's visible area.
  const changeInSight = () =>
    page.evaluate<boolean>(`(() => {
      const panel = document.getElementById('panel').getBoundingClientRect();
      const button = document.getElementById('change').getBoundingClientRect();
      return button.top >= panel.top && button.bottom <= panel.bottom;
    })()`);
  const cropping = () => page.locator('.focus-pad.is-cropped').count();

  // A theme-shaped box: no ratio is set here, so the crop's shape is the box the canvas measures once it has drawn.
  // The reveal key is what the author controls, which that measurement leaves alone.
  const selected = (src: string): Props => ({
    scope: 'base',
    size: 'desktop',
    value: undefined,
    ratio: null,
    fit: undefined,
    revealKey: 'as saved',
    image: image(src)
  });

  it('stays put when the selected picture’s box is measured after it is selected', async () => {
    await open(selected(FIRST));
    expect(await scrolled()).toBe(0);
    // The canvas measures a wide box a frame later: a crop starts with no change from the author.
    await update({ ratio: 3 });
    expect(await cropping()).toBe(1);
    expect(await scrolled()).toBe(0);
    expect(await changeInSight()).toBe(true);
  });

  it('stays put when a replacement picture is chosen and its box is measured after', async () => {
    await open({ ...selected(FIRST), ratio: 1 });
    await update({ image: image(SECOND), ratio: null });
    await update({ ratio: 3 });
    expect(await cropping()).toBe(1);
    expect(await scrolled()).toBe(0);
    expect(await changeInSight()).toBe(true);
  });

  it('brings the full picture into view when the author sets a ratio that starts a crop', async () => {
    await open(selected(FIRST));
    await update({ ratio: 3, revealKey: 'ratio 3' });
    expect(await cropping()).toBe(1);
    expect(await scrolled()).toBeGreaterThan(0);
  });

  it('brings the full picture into view when the author sets a fit that starts a crop', async () => {
    await open({ ...selected(FIRST), ratio: 3, fit: 'contain' });
    expect(await cropping()).toBe(0);
    await update({ fit: 'cover', revealKey: 'cover' });
    expect(await scrolled()).toBeGreaterThan(0);
  });

  it('brings it into view when the box a new height gives is measured just after the change', async () => {
    await open(selected(FIRST));
    await update({ revealKey: 'height set' });
    expect(await scrolled()).toBe(0);
    await update({ ratio: 3 });
    expect(await scrolled()).toBeGreaterThan(0);
  });

  it('brings it into view when the save lands just after the canvas showed the new height', async () => {
    await open(selected(FIRST));
    // The canvas shows the height being typed before it is saved: its box is measured first.
    await update({ ratio: 3 });
    expect(await scrolled()).toBe(0);
    await update({ revealKey: 'height saved' });
    expect(await scrolled()).toBeGreaterThan(0);
  });

  it('stays put when the panel shows again with a crop started while it was hidden', async () => {
    await open(selected(FIRST));
    await update({ hidden: true });
    await update({ ratio: 3, revealKey: 'resized on the canvas' });
    await update({ hidden: false });
    expect(await cropping()).toBe(1);
    expect(await scrolled()).toBe(0);
    expect(await changeInSight()).toBe(true);
  });

  it('lets a change go once the moment has passed', async () => {
    await open(selected(FIRST));
    await update({ revealKey: 'padding set' });
    await page.waitForTimeout(1200);
    await update({ ratio: 3 });
    expect(await cropping()).toBe(1);
    expect(await scrolled()).toBe(0);
  });

  it('brings it into view on a ratio change when no reveal key is given', async () => {
    await open({ ...selected(FIRST), revealKey: undefined });
    await update({ ratio: 3 });
    expect(await scrolled()).toBeGreaterThan(0);
  });
});
