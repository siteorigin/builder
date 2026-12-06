/**
 * Text typed in a field and not saved yet survives the editor stopping (#3838): a copy goes to the main process within a
 * couple of seconds of typing, and the editor loaded again puts it back in its own field, unsaved, while that field still
 * holds what typing began from at the same revision; otherwise it is offered to look at and never applied. A credential's
 * field, and one with no lasting place, keep nothing. The real DraftInput, store and failure screen run in a real
 * browser, on a clock the test moves; the page is loaded again as the native crash question's Reload Editor does.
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
const KEY = 'field:page:p1:node:a|text';

// A page's fields: one with a lasting place, one holding a credential, one inside fields that keep nothing, one password,
// one with no place, one whose save waits for the test (as a save queued behind another does), and one whose check
// refuses an exclamation mark that the test can take away, and one whose save the project holds back for the author (its
// field changed elsewhere meanwhile) until the test answers it. The notices show. Each other commit is written at once and moves the project's
// revision on, as a save does.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { DraftInput, NoDraftCopies, Toasts } from ${renderer('components/ui')};`,
  `import { trackApply } from ${renderer('lib/pending')};`,
  `import { RenderFailure } from ${renderer('components/RenderFailure')};`,
  `import { setState, useStore } from ${renderer('store')};`,
  `import { draftCopyCards } from ${renderer('lib/draft-copies')};`,
  'window.commits = [];',
  'window.cards = () => draftCopyCards().map((c) => ({ key: c.key, text: c.text, state: c.state }));',
  'window.snapshotNow = () => ({ workspaceKey: "/sites/bakery#1", revision: window.revision, aiBusy: false, state: { site: { themeId: "default" }, tokens: { overrides: {}, custom: [] }, pages: {} } });',
  'window.project = () => flushSync(() => setState({ snapshot: window.snapshotNow() }));',
  'function Boom() { if (window.broken) throw new Error("The editor broke"); return null; }',
  'function App() {',
  '  useStore((s) => s.snapshot);',
  '  const [, again] = useState(0);',
  '  const [checked, setChecked] = useState(true);',
  '  window.breakEditor = () => { window.broken = true; flushSync(() => again((n) => n + 1)); };',
  '  window.hideChecked = () => flushSync(() => setChecked(false));',
  '  window.showChecked = () => flushSync(() => setChecked(true));',
  '  const write = (name, v) => { window.values = { ...window.values, [name]: v }; window.revision++; queueMicrotask(window.project); };',
  '  const commit = (name) => (v) => { window.commits.push({ name, v }); write(name, v); };',
  '  window.answerHeld = () => setState({ heldEdits: [] });',
  '  const held = (v) => { window.commits.push({ name: "held", v }); trackApply(new Promise((done) => queueMicrotask(() => { setState({ heldEdits: [{ id: 1, key: "held", workspace: "/sites/bakery#1", operations: [], label: "Edit held", base: [], place: "Home", text: v, phase: "changed", seq: 1 }] }); done({ ok: false, message: "Changed elsewhere." }); }))); };',
  '  const slow = (v) => { window.commits.push({ name: "slow", v }); trackApply(new Promise((done) => (window.landSlow = () => { write("slow", v); done({ ok: true }); }))); };',
  "  const field = (name, props) => h(DraftInput, { className: 'input', ariaLabel: name, value: window.values[name], onCommit: commit(name), ...props });",
  "  const noBang = (v) => (v.includes('!') ? { message: 'No exclamation marks.' } : null);",
  "  return h('div', null, h(Boom), field('text', { recover: 'page:p1:node:a|text', multiline: true }), field('key', { recover: 'page:p1:node:a|key', noCopy: true }), h(NoDraftCopies, null, field('token', { recover: 'page:p1:node:a|token' })), field('pass', { recover: 'page:p1:node:a|pass', type: 'password' }), field('plain', {}), field('slow', { recover: 'page:p1:node:a|slow', onCommit: slow }), checked && field('checked', { recover: 'page:p1:node:a|checked', check: noBang }), field('held', { recover: 'page:p1:node:a|held', onCommit: held }), h('button', null, 'Elsewhere'), h(Toasts));",
  '}',
  'window.project();',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(RenderFailure, null, h(App))));"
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

const VALUES = { text: 'Hello', key: '', token: '', pass: '', plain: 'Plain', slow: 'Slow', checked: 'Hi', held: 'Held' };

describe.skipIf(!browserInstalled)('text typed and not saved yet survives the editor stopping', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  /** What the next load of the page is given: the copies kept, and the project's fields and revision. */
  let next: { kept: DraftCopy[]; values: Record<string, string>; revision: number };

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 600, height: 500 } });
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
    expect(errors.filter((e) => e !== 'The editor broke')).toEqual([]);
  });

  const field = (name: string) => page.getByRole('textbox', { name, exact: true });
  const commits = () => page.evaluate<Array<{ name: string; v: string }>>('window.commits');
  const lastWrite = () => page.evaluate<DraftCopy[] | null>('window.writes.length ? window.writes[window.writes.length - 1].copies : null');
  const cards = () => page.evaluate<Array<{ key: string; text: string; state: string }>>('window.cards()');
  /** Type into a field without leaving it, as the author was when the editor stopped. */
  const typeInto = async (name: string, text: string) => {
    await field(name).click();
    await field(name).press('End');
    await field(name).pressSequentially(text);
  };
  /** Load the editor again, as Reload Editor does after a crash, with the copies kept so far. */
  const reload = async (over: Partial<typeof next> = {}) => {
    next = {
      kept: (await lastWrite()) ?? [],
      values: await page.evaluate<Record<string, string>>('window.values'),
      revision: await page.evaluate<number>('window.revision'),
      ...over
    };
    await page.reload();
  };

  it('keeps what is typed within a couple of seconds, and puts it back in its own field after a crash, unsaved', async () => {
    await typeInto('text', ' there, a paragraph the author was writing');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([
      expect.objectContaining({ key: KEY, text: 'Hello there, a paragraph the author was writing', base: 'Hello', revision: 5 })
    ]);
    expect(await commits()).toEqual([]);

    await reload();
    await expect.poll(() => field('text').inputValue()).toBe('Hello there, a paragraph the author was writing');
    expect(await cards()).toEqual([{ key: KEY, text: 'Hello there, a paragraph the author was writing', state: 'back' }]);
    // Coming back to it and leaving it saves nothing: the author has not taken it up yet.
    await field('text').click();
    await page.getByRole('button', { name: 'Elsewhere' }).click();
    expect(await commits()).toEqual([]);
    // Typing in it makes it an ordinary draft again, saved as the field is left, and its copy goes.
    await typeInto('text', '.');
    await page.getByRole('button', { name: 'Elsewhere' }).click();
    expect(await commits()).toEqual([{ name: 'text', v: 'Hello there, a paragraph the author was writing.' }]);
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
    expect(await cards()).toEqual([]);
  });

  it('discards from its notice without saving, though typed on and still focused', async () => {
    await typeInto('text', ' there');
    await page.clock.runFor(2_000);
    await reload();
    await expect.poll(() => field('text').inputValue()).toBe('Hello there');
    await typeInto('text', ' again');
    await page.getByRole('region', { name: 'Text kept that is not saved yet' }).getByRole('button', { name: 'Discard' }).click();
    expect(await commits()).toEqual([]);
    await expect.poll(() => field('text').inputValue()).toBe('Hello');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
  });

  it('keeps the copy of text the project holds back for the author, until that is answered', async () => {
    await typeInto('held', ' text');
    await page.getByRole('button', { name: 'Elsewhere' }).click();
    expect(await commits()).toEqual([{ name: 'held', v: 'Held text' }]);
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: 'field:page:p1:node:a|held', text: 'Held text' })]);
    await page.evaluate('window.answerHeld()');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
  });

  it('keeps the copy when the editor fails, so the reload still has it', async () => {
    await typeInto('text', ' world');
    await page.clock.runFor(2_000);
    await page.evaluate('window.breakEditor()');
    await page.clock.runFor(3_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: 'Hello world' })]);
    await reload();
    await expect.poll(() => field('text').inputValue()).toBe('Hello world');
  });

  it('puts nothing back over a field that changed since, though at the same revision, and offers it to look at instead', async () => {
    await typeInto('text', ' there');
    await page.clock.runFor(2_000);
    await reload({ values: { ...VALUES, text: 'Hi' } });
    await expect.poll(cards).toEqual([{ key: KEY, text: 'Hello there', state: 'changed' }]);
    expect(await field('text').inputValue()).toBe('Hi');
    expect(await commits()).toEqual([]);
  });

  it('puts nothing back at another revision, though the field holds the same text', async () => {
    await typeInto('text', ' there');
    await page.clock.runFor(2_000);
    await reload({ revision: 9 });
    await expect.poll(cards).toEqual([{ key: KEY, text: 'Hello there', state: 'changed' }]);
    expect(await field('text').inputValue()).toBe('Hello');
  });

  it('lets a copy go that the field already holds (its save landed before the editor stopped)', async () => {
    await typeInto('text', ' there');
    await page.clock.runFor(2_000);
    await reload({ values: { ...VALUES, text: 'Hello there' } });
    await page.clock.runFor(2_000);
    expect(await cards()).toEqual([]);
    expect(await lastWrite()).toEqual([]);
  });

  it('discards text put back with Escape, and its copy with it', async () => {
    await typeInto('text', ' there');
    await page.clock.runFor(2_000);
    await reload();
    await expect.poll(() => field('text').inputValue()).toBe('Hello there');
    await field('text').click();
    await field('text').press('Escape');
    expect(await field('text').inputValue()).toBe('Hello');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
    expect(await commits()).toEqual([]);
  });

  it('never keeps a credential, a password, or a field with no lasting place', async () => {
    await typeInto('key', 'sk_live_secret');
    await page.clock.runFor(2_000);
    await typeInto('token', 'tok_inside_no_copies');
    await page.clock.runFor(2_000);
    await typeInto('pass', 'hunter2');
    await page.clock.runFor(2_000);
    await typeInto('plain', ' text');
    await page.clock.runFor(2_000);
    await typeInto('text', ' there');
    await page.clock.runFor(2_000);
    const written = JSON.stringify(await page.evaluate('window.writes'));
    expect(written).not.toContain('sk_live_secret');
    expect(written).not.toContain('tok_inside_no_copies');
    expect(written).not.toContain('hunter2');
    expect(written).not.toContain('Plain text');
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: KEY, text: 'Hello there' })]);
  });

  it('never keeps text that carries a credential, even in a field that keeps copies', async () => {
    await typeInto('text', ' https://ann:pw-secret@example.test/');
    await page.clock.runFor(2_000);
    expect(JSON.stringify(await page.evaluate('window.writes'))).not.toContain('pw-secret');
  });

  it('keeps the copy of a save still on its way until it lands', async () => {
    await typeInto('slow', ' and steady');
    await page.clock.runFor(2_000);
    await page.getByRole('button', { name: 'Elsewhere' }).click();
    expect(await commits()).toEqual([{ name: 'slow', v: 'Slow and steady' }]);
    await page.clock.runFor(2_000);
    // Sent, but only as far as this window: a crash now still finds it.
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: 'field:page:p1:node:a|slow', text: 'Slow and steady' })]);
    await page.evaluate('window.landSlow()');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([]);
  });

  it('keeps the copy of refused text when its field goes and offers it only to copy, for the field to take back after a crash', async () => {
    await typeInto('checked', ' there!');
    await page.getByRole('button', { name: 'Elsewhere' }).click();
    await page.clock.runFor(2_000);
    expect(await commits()).toEqual([]);
    await page.evaluate('window.hideChecked()');
    await page.clock.runFor(2_000);
    expect(await lastWrite()).toEqual([expect.objectContaining({ key: 'field:page:p1:node:a|checked', text: 'Hi there!' })]);
    expect(await cards()).toEqual([{ key: 'field:page:p1:node:a|checked', text: 'Hi there!', state: 'waiting' }]);
    // Shown again in the same session, the field takes it back, unsaved.
    await page.evaluate('window.showChecked()');
    await expect.poll(() => field('checked').inputValue()).toBe('Hi there!');
    expect(await cards()).toEqual([{ key: 'field:page:p1:node:a|checked', text: 'Hi there!', state: 'back' }]);
    await page.evaluate('window.hideChecked()');
    await page.clock.runFor(2_000);
    await reload();
    await expect.poll(() => field('checked').inputValue()).toBe('Hi there!');
    expect(await commits()).toEqual([]);
  });
});
