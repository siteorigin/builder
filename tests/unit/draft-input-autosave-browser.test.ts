/**
 * A post's fields save what is typed as the author pauses, the caret still in them, as the post's text does (#2223): a
 * crash or a quit with the caret in a field loses nothing typed before the pause. The real DraftInput and store run in
 * a real browser, on a clock the test moves, against a project whose saves the test lets through.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://draft-autosave.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// Two fields that save as the author pauses (the second refuses an empty value before it is left, as a title does, and
// counts against a limit), and one that does not ask to. The project trims what it keeps, as the post writer does.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AutosaveFields, DraftInput } from ${renderer('components/ui')};`,
  `import { applyOps } from ${renderer('store')};`,
  'window.savedCalls = 0;',
  'const fields = { saved: () => window.savedCalls++ };',
  'function App() {',
  "  const [values, setValues] = useState({ excerpt: 'Spring', title: 'Hours', plain: 'Plain' });",
  '  window.setSaved = (name, v) => flushSync(() => setValues((was) => ({ ...was, [name]: v })));',
  "  const field = (name, props) => h(DraftInput, { className: 'input', ariaLabel: name, value: values[name], onCommit: (v) => applyOps([{ type: 'token.set', tokenId: name, value: v.trim() }], 'Change ' + name), ...props });",
  "  return h(AutosaveFields, { value: fields }, field('excerpt', { autosave: true, multiline: true }), field('title', { autosave: (v) => !!v.trim(), limit: 20 }), field('plain', {}));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/** The preload bridge: every call answers nothing, except a save, which waits for the test to land it. */
const BRIDGE = `
  window.saves = [];
  let revision = 0;
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.apply') return any('');
      return new Promise((resolve) => window.saves.push({ batch: args[0], opts: args[1], resolve }));
    }
  });
  window.builder = any('');
  /** Let the oldest save through: the project's copy changes first, then the save is answered. */
  window.land = () => {
    const s = window.saves.shift();
    const op = s.batch.operations[0];
    window.setSaved(op.tokenId, op.value);
    s.resolve({ ok: true, revision: ++revision, results: [{}] });
  };
  window.sent = () => window.saves.map((s) => ({ value: s.batch.operations[0].value, key: s.opts?.coalesceKey }));
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'draft-autosave',
        enforce: 'pre',
        // Stylesheets are left out (the page loads the shared ones); a module merely named *.css.ts is code.
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The field did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('a post field saves as the author pauses', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 600, height: 400 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.install();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const field = (name: string) => page.getByRole('textbox', { name });
  const sent = () => page.evaluate<Array<{ value: string; key?: string }>>('window.sent()');
  const land = () => page.evaluate('window.land()');
  const typeInto = async (name: string, text: string) => {
    await field(name).click();
    await field(name).press('ControlOrMeta+a');
    await page.keyboard.type(text);
  };

  it('saves after a pause with the caret still in the field, keeps the text as typed, and sends nothing more as it is left', async () => {
    await typeInto('excerpt', 'Winter ');
    await page.clock.runFor(590);
    expect(await sent()).toEqual([]);
    await page.clock.runFor(20);
    expect((await sent()).map((s) => s.value)).toEqual(['Winter']);
    await land();
    await page.clock.runFor(1_000);
    // Still focused, the space at its end still there for the next word, and nothing left unsaved.
    expect(await field('excerpt').evaluate((el) => el === document.activeElement)).toBe(true);
    expect(await field('excerpt').inputValue()).toBe('Winter ');
    expect(await page.evaluate<number>('window.savedCalls')).toBe(1);
    await page.keyboard.press('Tab');
    await page.clock.runFor(1_000);
    expect(await sent()).toEqual([]);
    expect(await field('excerpt').inputValue()).toBe('Winter');
  });

  it('saves text typed on without a pause, and its later saves in the same visit join it as one undo step', async () => {
    await field('excerpt').click();
    await page.keyboard.press('End');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.type('a');
      await page.clock.runFor(400);
    }
    // 3 seconds after the first keystroke, though no pause came.
    const first = await sent();
    expect(first.map((s) => s.value)).toEqual(['Springaaaaaaaa']);
    await land();
    await page.keyboard.type(' hours');
    await page.clock.runFor(700);
    const second = await sent();
    expect(second.map((s) => s.value)).toEqual(['Springaaaaaaaa hours']);
    expect(second[0].key).toBeTruthy();
    expect(second[0].key).toBe(first[0].key);
    await land();
    await page.keyboard.press('Tab');
    await page.clock.runFor(1_000);
    expect(await sent()).toEqual([]);
  });

  it('typing on while a save is on its way is saved too, checked from the saved text', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await page.keyboard.type(' hours');
    await land();
    await page.clock.runFor(700);
    expect((await sent()).map((s) => s.value)).toEqual(['Winter hours']);
    await land();
    await page.clock.runFor(1_000);
    expect(await field('excerpt').inputValue()).toBe('Winter hours');
  });

  it('waits for the field to be left with text it would refuse: emptied, or over its limit', async () => {
    await field('title').click();
    await field('title').press('ControlOrMeta+a');
    await field('title').press('Backspace');
    await page.clock.runFor(4_000);
    expect(await sent()).toEqual([]);
    await page.keyboard.type('x'.repeat(25));
    await page.clock.runFor(4_000);
    expect(await sent()).toEqual([]);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Opening hours');
    await page.clock.runFor(700);
    expect((await sent()).map((s) => s.value)).toEqual(['Opening hours']);
  });

  it('a field that does not ask to save as the author pauses still saves only as it is left', async () => {
    await typeInto('plain', 'Changed');
    await page.clock.runFor(5_000);
    expect(await sent()).toEqual([]);
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await sent()).map((s) => s.value)).toEqual(['Changed']);
  });

  it('Escape after a save puts back the saved text and sends nothing', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await land();
    await page.keyboard.type(' draft');
    await page.keyboard.press('Escape');
    await page.clock.runFor(5_000);
    expect(await sent()).toEqual([]);
    expect(await field('excerpt').inputValue()).toBe('Winter');
  });
});
