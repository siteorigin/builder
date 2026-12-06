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
// counts against a limit), and one that does not ask to. Each is a site style of a project the store holds, so a typed
// save is checked against the project as the post writer's are. The project trims what it keeps, and a commit never
// skips text that looks unchanged, as the writer's do.
const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AutosaveFields, DraftInput } from ${renderer('components/ui')};`,
  `import { applyOps, getState, setState, useStore } from ${renderer('store')};`,
  'window.savedCalls = 0;',
  'const fields = { saved: () => window.savedCalls++ };',
  "window.values = { excerpt: 'Spring', title: 'Hours', plain: 'Plain' };",
  'window.revision = 0;',
  '/** The project as this window holds it: the fields at a revision. */',
  '/** The project as main holds it now. */',
  'window.snapshotNow = () => ({ workspaceKey: "w", revision: window.revision, aiBusy: false, state: { site: { themeId: "default" }, tokens: { overrides: {}, custom: Object.entries(window.values).map(([id, value]) => ({ id, label: id, value })) } } });',
  'window.project = () => flushSync(() => setState({ snapshot: window.snapshotNow() }));',
  'window.toastCount = () => getState().toasts.length;',
  'window.heldCount = () => getState().heldEdits.length;',
  'window.project();',
  'function App() {',
  '  const snap = useStore((s) => s.snapshot);',
  '  const value = (name) => snap.state.tokens.custom.find((t) => t.id === name).value;',
  "  const field = (name, props) => h(DraftInput, { className: 'input', ariaLabel: name, value: value(name), onCommit: (v) => (name === 'title' && !v.trim() ? false : applyOps([{ type: 'token.set', tokenId: name, value: v.trim() }], 'Change ' + name)), ...props });",
  "  return h(AutosaveFields, { value: fields }, field('excerpt', { autosave: true, multiline: true }), field('title', { autosave: (v) => !!v.trim(), limit: 20 }), field('plain', {}));",
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/**
 * The preload bridge: every call answers nothing, except a save, which waits for the test to land or refuse it, and a
 * read of the project. A save built on a revision the project has moved past is refused as stale, as main refuses it.
 */
const BRIDGE = `
  window.saves = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.snapshot') return Promise.resolve(window.snapshotNow());
      if (path !== 'project.apply') return any('');
      return new Promise((resolve) => window.saves.push({ batch: args[0], opts: args[1], resolve }));
    }
  });
  window.builder = any('');
  /** Let the oldest save through: the project's copy changes first, then the save is answered. */
  window.land = () => {
    const s = window.saves.shift();
    if (s.batch.expectedRevision !== undefined && s.batch.expectedRevision !== window.revision) return s.resolve({ ok: false, error: { code: 'STALE_REVISION', message: 'Stale.' } });
    const op = s.batch.operations[0];
    window.values = { ...window.values, [op.tokenId]: op.value };
    window.revision++;
    window.project();
    s.resolve({ ok: true, revision: window.revision, results: [{}] });
  };
  /** Let the oldest save through with its answer ahead of the project's copy (a feed catching up): \`deliver\` sends it. */
  window.answerFirst = () => {
    const s = window.saves.shift();
    const op = s.batch.operations[0];
    window.values = { ...window.values, [op.tokenId]: op.value };
    window.revision++;
    window.deliver = () => window.project();
    s.resolve({ ok: true, revision: window.revision, results: [{}] });
  };
  /** Let the oldest save through, the project's copy here at once and its answer only with \`answer\`. */
  window.projectFirst = () => {
    const s = window.saves.shift();
    const op = s.batch.operations[0];
    window.values = { ...window.values, [op.tokenId]: op.value };
    window.revision++;
    window.project();
    const revision = window.revision;
    window.answer = () => s.resolve({ ok: true, revision, results: [{}] });
  };
  window.refuse = () => window.saves.shift().resolve({ ok: false, error: { code: 'INVALID', message: 'That cannot be saved.' } });
  /** A change made somewhere else: the project's copy changes with no save of this window's. */
  window.elsewhere = (name, value) => {
    window.values = { ...window.values, [name]: value };
    window.revision++;
    window.project();
  };
  window.sent = () => window.saves.map((s) => ({ value: s.batch.operations[0].value, key: s.opts?.coalesceKey }));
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
        name: 'draft-autosave',
        enforce: 'pre',
        // Stylesheets are left out (the page loads the shared ones); a module merely named *.css.ts is code.
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    // Time moves only as the test moves it.
    await page.clock.pauseAt((await page.evaluate<number>('Date.now()')) + 1_000);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const field = (name: string) => page.getByRole('textbox', { name });
  const sent = () => page.evaluate<Array<{ value: string; key?: string }>>('window.sent()');
  const land = () => page.evaluate('window.land()');
  /** Land every save on its way, and any each one sends again (a stale one, checked and sent once more). */
  const landAll = async () => {
    for (let i = 0; i < 10 && (await sent()).length; i++) {
      await land();
      await page.clock.runFor(50);
    }
  };
  const saved = (name: string) => page.evaluate<string>(`window.values[${JSON.stringify(name)}]`);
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
    expect(await page.evaluate<string | undefined>('document.activeElement?.getAttribute("aria-label")')).toBe('excerpt');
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

  it('typing back what was saved before, and leaving while the save of the change is on its way, saves what was typed back', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    expect((await sent()).map((s) => s.value)).toEqual(['Winter']);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Spring');
    await page.keyboard.press('Tab');
    await landAll();
    expect(await saved('excerpt')).toBe('Spring');
    await page.clock.runFor(1_000);
    expect(await field('excerpt').inputValue()).toBe('Spring');
  });

  it('a field saved as the author paused, with nothing typed since, follows a change made elsewhere and never writes over it', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await land();
    await page.evaluate(`window.elsewhere('excerpt', 'Archive')`);
    expect(await field('excerpt').inputValue()).toBe('Archive');
    await page.keyboard.press('End');
    await page.keyboard.type(' notes');
    await page.clock.runFor(700);
    expect((await sent()).map((s) => s.value)).toEqual(['Archive notes']);
    await landAll();
    expect(await saved('excerpt')).toBe('Archive notes');
  });

  it('a save made as the author paused that the project refuses says nothing and holds nothing, and is sent again as the field is left', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await page.evaluate('window.refuse()');
    await page.clock.runFor(2_000);
    expect(await sent()).toEqual([]);
    expect(await page.evaluate<number>('window.toastCount()')).toBe(0);
    expect(await field('excerpt').inputValue()).toBe('Winter');
    expect(await page.evaluate<number>('window.savedCalls')).toBe(0);
    await page.keyboard.press('Tab');
    await expect.poll(async () => (await sent()).map((s) => s.value)).toEqual(['Winter']);
  });

  it('a field changed elsewhere while it is typed in is never saved over, nor held, as the author pauses: that waits for it to be left', async () => {
    await typeInto('excerpt', 'Winter');
    await page.evaluate(`window.elsewhere('excerpt', 'Archive')`);
    await page.clock.runFor(4_000);
    await landAll();
    expect(await page.evaluate<number>('window.heldCount()')).toBe(0);
    expect(await page.evaluate<number>('window.toastCount()')).toBe(0);
    expect(await saved('excerpt')).toBe('Archive');
    expect(await field('excerpt').inputValue()).toBe('Winter');
  });

  it('an over-limit title shortened after it was refused saves as the author pauses', async () => {
    await typeInto('title', 'x'.repeat(25));
    await page.keyboard.press('Tab');
    await page.clock.runFor(1_000);
    expect(await sent()).toEqual([]);
    await field('title').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Opening hours');
    await page.clock.runFor(700);
    expect((await sent()).map((s) => s.value)).toEqual(['Opening hours']);
    await land();
    await page.clock.runFor(100);
    expect(await field('title').getAttribute('aria-invalid')).toBeNull();
  });

  it('typing back what was saved before is saved even when the answer to the save of the change comes ahead of the project it made', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Spring');
    await page.keyboard.press('Tab');
    await page.evaluate('window.answerFirst()');
    await page.clock.runFor(500);
    await page.evaluate('window.deliver()');
    await page.clock.runFor(100);
    await landAll();
    expect(await saved('excerpt')).toBe('Spring');
  });

  it('text the project already holds as typed (a space it trims) counts as saved, and the field follows a change made after it', async () => {
    await field('excerpt').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.clock.runFor(700);
    expect((await sent()).map((s) => s.value)).toEqual(['Spring']);
    await land();
    expect(await field('excerpt').inputValue()).toBe('Spring ');
    expect(await page.evaluate<number>('window.savedCalls')).toBe(1);
    await page.evaluate(`window.elsewhere('excerpt', 'Archive')`);
    expect(await field('excerpt').inputValue()).toBe('Archive');
  });

  it('a title emptied while the save of its last text is on its way is refused as it is left, never sent', async () => {
    await typeInto('title', 'Opening');
    await page.clock.runFor(700);
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await landAll();
    await page.clock.runFor(1_000);
    expect(await saved('title')).toBe('Opening');
    expect(await sent()).toEqual([]);
  });

  it('left with the text a save made as the author paused is sending, a refusal of that save loses nothing: leaving sent it again', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await page.keyboard.press('Tab');
    // The leave's own save waits its turn behind the one on its way (typed saves go one at a time).
    expect((await sent()).map((s) => s.value)).toEqual(['Winter']);
    await page.evaluate('window.refuse()');
    await page.clock.runFor(100);
    expect((await sent()).map((s) => s.value)).toEqual(['Winter']);
    expect(await page.evaluate<number>('window.toastCount()')).toBe(0);
    await landAll();
    expect(await saved('excerpt')).toBe('Winter');
  });

  it('each visit to the field is its own undo step', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    const [first] = await sent();
    await land();
    await page.keyboard.press('Tab');
    await field('excerpt').click();
    await page.keyboard.press('End');
    await page.keyboard.type(' hours');
    await page.clock.runFor(700);
    const [second] = await sent();
    expect(second.value).toBe('Winter hours');
    expect(second.key).toBeTruthy();
    expect(second.key).not.toBe(first.key);
  });

  it('left with the text a save made as the author paused is still sending, the field sends it again itself, so saving waits for that and hears its answer', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await page.keyboard.press('Tab');
    // The leave's own save waits its turn behind the one on its way, and is sent once that one lands.
    expect((await sent()).map((s) => s.value)).toEqual(['Winter']);
    await land();
    await page.clock.runFor(50);
    expect((await sent()).map((s) => s.value)).toEqual(['Winter']);
    await landAll();
    expect(await saved('excerpt')).toBe('Winter');
    expect(await page.evaluate<number>('window.heldCount()')).toBe(0);
  });

  it('left as it was last saved after a change made elsewhere, the field shows that change at once', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await land();
    await page.keyboard.type('x');
    await page.evaluate(`window.elsewhere('excerpt', 'Archive')`);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    expect(await field('excerpt').inputValue()).toBe('Archive');
    await field('excerpt').click();
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Tab');
    await landAll();
    expect(await saved('excerpt')).toBe('Archive!');
  });

  it('text typed on while the save made as the author paused is shown but not answered yet is saved as the field is left, not held', async () => {
    await typeInto('excerpt', 'Winter');
    await page.clock.runFor(700);
    await page.keyboard.type(' notes');
    // The project as that save left it is here; its answer is still to come.
    await page.evaluate('window.projectFirst()');
    await page.keyboard.press('Tab');
    await page.clock.runFor(100);
    expect(await page.evaluate<number>('window.heldCount()')).toBe(0);
    await page.evaluate('window.answer()');
    await page.clock.runFor(100);
    await landAll();
    expect(await page.evaluate<number>('window.heldCount()')).toBe(0);
    expect(await saved('excerpt')).toBe('Winter notes');
  });
});
