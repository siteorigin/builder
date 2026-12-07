/**
 * A code editor's unsaved text survives the editor stopping (#3838): a copy goes to the main process as it is edited, and
 * the editor loaded again puts it back as the unsaved edit while the code still holds what editing began from at the
 * same revision; otherwise the editor offers it (Use my changes, Copy, Discard) and never applies it on its own. The real
 * hook, offer and store run in a real browser around a plain text box standing in for the code editor.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DraftCopy } from '@shared/draft-copies';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://draft-recovery.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const KEY = 'code:file:src/lib/format.ts';

// A code editor of one file: the text box shows the unsaved edit, or what the file holds; Save writes the edit. It can be
// hidden (another mode of its dialog open) and closed keeping its edit for its next opening, as the source dialog keeps its form.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RecoveredCodeOffer, useCodeCopy } from ${renderer('components/RecoveredCode')};`,
  `import { setState } from ${renderer('store')};`,
  `import { draftCopyCards } from ${renderer('lib/draft-copies')};`,
  'window.cards = () => draftCopyCards().map((c) => ({ key: c.key, text: c.text, state: c.state }));',
  'window.snapshotNow = () => ({ workspaceKey: "/sites/bakery#1", revision: window.revision, aiBusy: false, state: { site: { themeId: "default" }, tokens: { overrides: {}, custom: [] }, pages: {} } });',
  'window.project = () => flushSync(() => setState({ snapshot: window.snapshotNow() }));',
  'function Editor() {',
  '  const [edit, setEdit] = useState(window.keptEdit ?? null);',
  "  const [shown, setShown] = useState(window.values.hidden !== 'yes');",
  '  window.hide = () => flushSync(() => setShown(false));',
  '  window.show = () => flushSync(() => setShown(true));',
  '  const change = (v) => { window.keptEdit = v; setEdit(v); };',
  '  const [saved, setSaved] = useState(null);',
  '  window.read = () => flushSync(() => setSaved(window.values.file));',
  "  const kept = useCodeCopy({ key: 'code:file:src/lib/format.ts', label: 'Edit src/lib/format.ts', saved, edit, restore: change, revert: () => change(null), shown, keepOnClose: () => !!window.keepForms });",
  '  const save = () => { window.values = { file: edit }; window.revision++; window.project(); setSaved(edit); setEdit(null); };',
  "  return h('div', null, h('textarea', { 'aria-label': 'Code', value: edit ?? saved ?? '', onChange: (e) => change(e.target.value) }), h('button', { onClick: save }, 'Save'), kept.offer && h(RecoveredCodeOffer, { offer: kept.offer, onUse: kept.use, onDiscard: kept.discard }));",
  '}',
  'function App() {',
  '  const [open, setOpen] = useState(true);',
  '  window.close = () => flushSync(() => setOpen(false));',
  '  window.reopen = () => { flushSync(() => setOpen(true)); window.read(); };',
  '  return open ? h(Editor) : null;',
  '}',
  'window.project();',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));",
  // The file is read a moment after the editor opens, as the workspace reads it.
  'window.read();'
].join('\n');

/** The preload bridge: the copies kept for the project are read back as given, and every set written is recorded. */
const bridge = (kept: DraftCopy[], values: Record<string, string>, revision: number) => `
  window.writes = [];
  window.values = ${JSON.stringify(values)};
  window.revision = ${revision};
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.draftCopies') return Promise.resolve({ token: 'token-' + Math.random(), copies: ${JSON.stringify(kept)} });
      if (path === 'project.keepDraftCopies') { window.writes.push({ seq: args[2], copies: args[3] }); return Promise.resolve(true); }
      if (path === 'project.snapshot') return Promise.resolve(window.snapshotNow());
      return any('');
    }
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
        name: 'draft-recovery',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The fields did not bundle');
  return chunk.code;
}

const VALUES = { file: 'export const a = 1;\n' };

describe.skipIf(!browserInstalled)("a code editor's unsaved text survives the editor stopping", { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let next: { kept: DraftCopy[]; values: Record<string, string>; revision: number };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 700, height: 500 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    next = { kept: [], values: VALUES, revision: 5 };
    page.on('pageerror', (e) => errors.push(e.message));
    await page.clock.install();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${bridge(next.kept, next.values, next.revision)}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const code = () => page.getByRole('textbox', { name: 'Code' });
  const lastWrite = () => page.evaluate<DraftCopy[] | null>('window.writes.length ? window.writes[window.writes.length - 1].copies : null');
  const cards = () => page.evaluate<Array<{ key: string; text: string; state: string }>>('window.cards()');
  const offer = () => page.getByRole('group', { name: 'Changes kept from before the editor stopped' });
  const reload = async (over: Partial<typeof next> = {}) => {
    next = {
      kept: (await lastWrite()) ?? [],
      values: await page.evaluate<Record<string, string>>('window.values'),
      revision: await page.evaluate<number>('window.revision'),
      ...over
    };
    await page.reload();
  };
  const edit = async () => {
    await code().click();
    await code().press('ControlOrMeta+End');
    await code().pressSequentially('export const b = 2;');
    await page.clock.runFor(2_000);
  };
  const EDITED = 'export const a = 1;\nexport const b = 2;';

  it('keeps the unsaved edit, puts it back after a crash, and lets it go once saved', async () => {
    await edit();
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: EDITED, base: VALUES.file, revision: 5 })]);
    await reload();
    await expect.poll(() => code().inputValue()).toBe(EDITED);
    expect(await cards()).toEqual([{ key: KEY, text: EDITED, state: 'back' }]);
    expect(await offer().count()).toBe(0);
    await page.getByRole('button', { name: 'Save' }).click();
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
    expect(await cards()).toEqual([]);
  });

  it('offers the edit, never applying it, when the file changed since; Use my changes puts it back unsaved', async () => {
    await edit();
    // The same revision: the file's own text is what tells.
    await reload({ values: { file: 'export const a = 3;\n' } });
    await offer().waitFor();
    expect(await code().inputValue()).toBe('export const a = 3;\n');
    await offer().getByRole('button', { name: 'Use my changes' }).click();
    expect(await code().inputValue()).toBe(EDITED);
    expect(await offer().count()).toBe(0);
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: EDITED, base: 'export const a = 3;\n', revision: 5 })]);
  });

  it('offers the edit at another revision, and Discard lets it go', async () => {
    await edit();
    await reload({ revision: 7 });
    await offer().waitFor();
    expect(await code().inputValue()).toBe(VALUES.file);
    await offer().getByRole('button', { name: 'Discard' }).click();
    expect(await offer().count()).toBe(0);
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
  });

  it("keeps a hidden editor's edit, and takes nothing back into it until it shows", async () => {
    await edit();
    await page.evaluate('window.hide()');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: EDITED })]);
    await reload({ values: { file: VALUES.file, hidden: 'yes' } });
    await expect.poll(cards).toEqual([{ key: KEY, text: EDITED, state: 'waiting' }]);
    expect(await code().inputValue()).toBe(VALUES.file);
    await page.evaluate('window.show()');
    await expect.poll(() => code().inputValue()).toBe(EDITED);
    expect(await cards()).toEqual([{ key: KEY, text: EDITED, state: 'back' }]);
  });

  it('keeps an edit closed for its next opening at the revision it began, reopened after the project moved on', async () => {
    await page.evaluate('window.keepForms = true');
    await edit();
    await page.evaluate('window.close()');
    await page.evaluate('window.revision++; window.project()');
    await page.evaluate('window.reopen()');
    await expect.poll(() => code().inputValue()).toBe(EDITED);
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: EDITED, revision: 5 })]);
  });

  it('keeps an offered edit beside new changes typed while it is unanswered, and still offers it', async () => {
    await edit();
    await reload({ values: { file: 'export const a = 3;\n' } });
    await offer().waitFor();
    await code().click();
    await code().press('ControlOrMeta+End');
    await code().pressSequentially('// new');
    await page.clock.runFor(2_000);
    const kept = (await lastWrite()) ?? [];
    expect(Object.fromEntries(kept.map((c) => [c.key, c.text]))).toEqual({ [KEY]: 'export const a = 3;\n// new', [`${KEY}~`]: EDITED });
    await offer().waitFor();
    await offer().getByRole('button', { name: 'Use my changes' }).click();
    expect(await code().inputValue()).toBe(EDITED);
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: EDITED })]);
  });
});
