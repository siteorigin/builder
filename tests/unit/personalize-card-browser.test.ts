/**
 * Personalize with AI's card (#4996), in a real browser with the real store: it is offered on a new starter's home page
 * only once the AI model bundled with the app is ready; the brief asks two questions and sends them, with the project
 * name's opening and revision, to that model alone (ai.personalize); the draft is written as one edit against that
 * revision, then said as drafted on this computer with Undo and Preview; a model that isn't ready, a failed draft and a
 * project that moved on keep the answers for a retry; and Close puts the card away for good.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { personalizeTarget, type PersonalizeRecord, type PersonalizeRequest, type PersonalizeResult } from '@shared/personalize';
import type { InstanceNode, ProjectState } from '@shared/types';
import { planSitePersonalization } from '@pipeline/personalize-site';
import { keptSampleKey, withoutKeptSamples } from '@pipeline/sample-content';
import type { Diagnostic } from '@shared/api';
import type { SiteDraft } from '@shared/personalize';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://personalize.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const NAME = 'Kestrel Coffee Roasters';
const THEME = JSON.stringify(findTheme(createStarterState('business', NAME, false).site.themeId)).replace(/</g, '\\u003c');
const DRAFT = {
  eyebrow: 'Small-batch coffee roasters',
  heading: 'Fresh coffee, roasted every week',
  lead: 'We roast single-origin beans for home brewers and local cafés.',
  primaryLabel: 'Get in touch'
};

const ENTRY = [
  "import { createElement as h } from 'react';",
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks([window.__theme]);',
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PersonalizeCard } from ${src('renderer/src/panels/PersonalizeCard')};`,
  `import { saveSettings, useStore } from ${src('renderer/src/store')};`,
  `import { personalizeReopenable, reopenPersonalize } from ${src('renderer/src/lib/personalize-reopen')};`,
  'window.reopen = reopenPersonalize;',
  'window.reopenable = () => personalizeReopenable(useStore.getState().snapshot.state);',
  'window.useStore = useStore;',
  'window.saveSettings = saveSettings;',
  "const snapshot = (state, revision) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'ready', url: 'http://preview.test' } });",
  'window.show = (state, record, local) => {',
  "  flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', snapshot: { ...snapshot(state, 1), localState: local ?? {} }, pageId: state.site.homePageId, personalize: record }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(PersonalizeCard)));",
  '};',
  // The project moving on, as main's next snapshot would say.
  'window.moveOn = () => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, revision: s.revision + 1 } }); };',
  'window.nextState = (state) => { const s = useStore.getState().snapshot; flushSync(() => useStore.setState({ snapshot: { ...s, state, revision: s.revision + 1 } })); };',
  // Main's snapshot after an apply or undo: its revision and History's entries.
  'window.publish = (revision, entries) => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, revision, history: { ...s.history, entries } } }); };'
].join('\n');

/** The app's bridge: the bundled model's status and drafts answered from the test, edits and the workspace recorded. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => Promise.resolve(undefined)
  });
  window.t = { status: { state: 'unavailable' }, listeners: {}, requests: [], cancels: [], answer: null, applied: [], saved: [], undone: [], applyLater: false, applyResults: [], settingsSaves: [], landApply: null, undoAnswer: { ok: true, revision: 3 } };
  // A cancel is only recorded: a reply that comes after it anyway is the test's to send.
  const ai = new Proxy({
    bundledModel: () => Promise.resolve(window.t.status),
    personalize: (request) => new Promise((resolve) => { window.t.requests.push(request); window.t.answer = resolve; }),
    cancelPersonalize: (id) => { window.t.cancels.push(id); return Promise.resolve(true); }
  }, { get: (o, key) => (key in o ? o[key] : any('ai.' + String(key))) });
  const project = new Proxy({
    apply: (batch, opts) => {
      window.t.applied.push({ batch, opts });
      const result = window.t.applyResults.shift() ?? { ok: true, revision: 2, entryId: 'e1', results: [] };
      if (!window.t.applyLater) return Promise.resolve(result);
      return new Promise((resolve) => { window.t.landApply = () => resolve(result); });
    },
    saveLocalState: (state, key) => { window.t.saved.push({ state, key }); return Promise.resolve(); },
    undoEntry: (id, key) => { window.t.undone.push({ id, key }); return Promise.resolve(window.t.undoAnswer); }
  }, { get: (o, key) => (key in o ? o[key] : any('project.' + String(key))) });
  const on = (channel, cb) => { (window.t.listeners[channel] ??= []).push(cb); return () => {}; };
  window.emit = (channel, payload) => { for (const cb of window.t.listeners[channel] ?? []) cb(payload); };
  // A settings change is saved when the test says: main's reply is the settings it holds then.
  const app = new Proxy({
    setSettings: (patch) => new Promise((resolve) => { window.t.settingsSaves.push({ patch, resolve }); })
  }, { get: (o, key) => (key in o ? o[key] : any('app.' + String(key))) });
  const root = any('');
  window.builder = new Proxy({}, { get: (_, key) => (key === 'ai' ? ai : key === 'project' ? project : key === 'app' ? app : key === 'on' ? on : root[key]) });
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
        name: 'personalize-card',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The card did not bundle');
  return chunk.code;
}

interface T {
  requests: PersonalizeRequest[];
  cancels: string[];
  applied: Array<{
    batch: { operations: Array<{ type: string; prop: string; value: unknown }>; expectedRevision?: number };
    opts: { label: string };
  }>;
  saved: Array<{ state: { personalize?: PersonalizeRecord }; key: string }>;
  undone: Array<{ id: string; key: string }>;
}

describe.skipIf(!browserInstalled)('Personalize with AI’s card (#4996)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  let state: ProjectState;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    state = createStarterState('business', NAME, false);
    // The home page's opening alone, as a starter whose parts aren't marked offers it; the whole site is below (#5507).
    delete state.manifest.starterParts;
    context = await browser.newContext({ viewport: { width: 900, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__theme = ${THEME};</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = (record: PersonalizeRecord | null = null, s: ProjectState = state, local: Record<string, unknown> = {}) =>
    page.evaluate(([s, r, l]) => (globalThis as unknown as { show(s: unknown, r: unknown, l: unknown): void }).show(s, r, l), [
      s as unknown,
      record,
      local
    ] as const);
  const model = (status: { state: string }) =>
    page.evaluate((s) => (globalThis as unknown as { emit(c: string, p: unknown): void }).emit('ai:bundledModel', s), status);
  const t = () => page.evaluate<T>('window.t');
  const answer = (r: PersonalizeResult) =>
    page.evaluate((r) => (globalThis as unknown as { t: { answer(r: unknown): void } }).t.answer(r), r);
  const offer = () => page.getByRole('group', { name: 'Personalize with AI' });
  const brief = () => page.getByRole('form', { name: 'Personalize with AI' });
  const fill = async () => {
    await page.getByRole('textbox', { name: 'What do you do, for whom, and where?' }).fill('We roast coffee for cafés and home brewers');
    await page.getByRole('textbox', { name: 'What should visitors do next?' }).fill('Order a bag of beans');
  };
  const draftButton = () => page.getByRole('button', { name: 'Draft my home page' });
  const ok = (): PersonalizeResult => ({ ok: true, draft: DRAFT, target: personalizeTarget(state, { eyebrow: true })!, revision: 1 });
  const publish = (revision: number, entries: Array<{ id: string; applied: boolean }>) =>
    page.evaluate(([r, e]) => (globalThis as unknown as { publish(r: number, e: unknown): void }).publish(r, e), [
      revision,
      entries
    ] as const);
  const set = (patch: Record<string, unknown>) =>
    page.evaluate((p) => (globalThis as unknown as { useStore: { setState(p: unknown): void } }).useStore.setState(p), patch);
  /** The card's own line of status (the live region says the same to a screen reader). */
  const line = (text: string | RegExp) => page.locator('.personalize-problem').filter({ hasText: text }).count();
  const drafted = () => page.locator('.personalize-done strong').filter({ hasText: 'Drafted on this computer' }).count();

  it('checks the whole site only when the offer needs it, once for the same project state', async () => {
    const publishState = (first = false) =>
      page.evaluate(
        ([s, first]) => {
          const w = globalThis as unknown as {
            show(state: ProjectState, record: null): void;
            nextState(state: ProjectState): void;
            markReads: number;
          };
          // Checking the starter mark reads every page, collection and style. The home hero alone needs none of the styles.
          const tokens = s.tokens;
          w.markReads = 0;
          Object.defineProperty(s, 'tokens', {
            get() {
              w.markReads++;
              return tokens;
            }
          });
          if (first) w.show(s, null);
          else w.nextState(s);
        },
        [state, first] as const
      );
    await publishState(true);
    expect(await page.evaluate('window.markReads')).toBe(0);
    await model({ state: 'ready' });
    await expect.poll(() => offer().count()).toBe(1);
    expect(await page.evaluate('window.markReads')).toBe(1);
    await page.evaluate('window.moveOn()');
    await set({ personalize: { closed: true } });
    await expect.poll(() => offer().count()).toBe(0);
    await set({ personalize: null });
    await expect.poll(() => offer().count()).toBe(1);
    expect(await page.evaluate('window.markReads')).toBe(1);

    // A new state has no cached answer. Only offering it again should compute one.
    await set({ personalize: { closed: true } });
    await expect.poll(() => offer().count()).toBe(0);
    await publishState();
    expect(await page.evaluate('window.markReads')).toBe(0);
    await set({ personalize: null });
    await expect.poll(() => offer().count()).toBe(1);
    expect(await page.evaluate('window.markReads')).toBe(1);
    await page.getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => brief().count()).toBe(1);
    await publishState();
    expect(await brief().count()).toBe(1);
    expect(await page.evaluate('window.markReads')).toBe(0);
  });

  it('is offered once the bundled model is ready, and writes the draft as one edit against the revision it was asked for', async () => {
    await show();
    // Unavailable (no bundled model on this computer yet): nothing is offered.
    await page.waitForTimeout(100);
    expect(await offer().count()).toBe(0);
    await model({ state: 'warming' });
    expect(await offer().count()).toBe(0);
    await model({ state: 'ready' });
    await expect.poll(() => offer().count()).toBe(1);
    expect(await offer().textContent()).toContain(`Write your home page’s opening for ${NAME}.`);
    await page.getByRole('button', { name: 'Start' }).click();
    await expect.poll(() => brief().count()).toBe(1);
    await fill();
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    const [sent] = (await t()).requests;
    expect(sent).toMatchObject({
      opening: 'w',
      revision: 1,
      doing: 'We roast coffee for cafés and home brewers',
      next: 'Order a bag of beans'
    });
    expect(await line('Drafting on this computer…')).toBe(1);
    // The answers are kept for a retry, in this project's workspace.
    expect((await t()).saved.at(-1)).toEqual({
      state: { personalize: { doing: 'We roast coffee for cafés and home brewers', next: 'Order a bag of beans' } },
      key: 'w'
    });
    await answer(ok());
    await expect.poll(async () => (await t()).applied.length).toBe(1);
    const [{ batch, opts }] = (await t()).applied;
    expect(opts.label).toBe('Personalize with AI');
    expect(batch.expectedRevision).toBe(1);
    expect(batch.operations.map((op) => [op.type, op.prop, op.value])).toEqual([
      ['instance.setProp', 'eyebrow', DRAFT.eyebrow],
      ['instance.setProp', 'heading', DRAFT.heading],
      ['instance.setProp', 'lead', DRAFT.lead],
      ['instance.setProp', 'primaryLabel', DRAFT.primaryLabel]
    ]);
    await expect.poll(drafted).toBe(1);
    // Drafted: not offered again on reopening, while the answers stay for Undo's brief.
    expect((await t()).saved.at(-1)?.state.personalize).toEqual({
      doing: 'We roast coffee for cafés and home brewers',
      next: 'Order a bag of beans',
      drafted: true
    });
    await publish(2, [{ id: 'e1', applied: true }]);
    expect(await page.getByRole('button', { name: 'Preview your site' }).count()).toBe(1);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await t()).undone).toEqual([{ id: 'e1', key: 'w' }]);
    // Asked, not yet undone: the card waits for History to say so.
    expect(await brief().count()).toBe(0);
    await publish(3, [{ id: 'e1', applied: false }]);
    // Undone: the brief is back with its answers, to try again, its first question focused.
    await expect.poll(() => brief().count()).toBe(1);
    expect(await page.getByRole('textbox', { name: 'What should visitors do next?' }).inputValue()).toBe('Order a bag of beans');
    await expect
      .poll(() => page.evaluate<string>("document.activeElement?.closest('label')?.textContent ?? ''"))
      .toContain('What do you do, for whom, and where?');
    expect((await t()).saved.at(-1)?.state.personalize).toEqual({
      doing: 'We roast coffee for cafés and home brewers',
      next: 'Order a bag of beans'
    });
    // Redone: the draft is back, and so is its notice.
    await publish(4, [{ id: 'e1', applied: true }]);
    await expect.poll(drafted).toBe(1);
    expect((await t()).saved.at(-1)?.state.personalize).toMatchObject({ drafted: true });
    // History dropping the entry as it grows is no Undo: the words are still on the page, and the card offers no
    // Undo it can no longer do.
    await publish(5, []);
    await expect.poll(() => page.getByRole('button', { name: 'Undo' }).count()).toBe(0);
    expect(await drafted()).toBe(1);
  });

  it('follows a Redo from History after a retry that came to nothing', async () => {
    await show();
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    await fill();
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await answer(ok());
    await expect.poll(drafted).toBe(1);
    await publish(2, [{ id: 'e1', applied: true }]);
    // Undone from History, then a second draft that fails.
    await publish(3, [{ id: 'e1', applied: false }]);
    await expect.poll(() => brief().count()).toBe(1);
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(2);
    await answer({ ok: false, reason: 'failed', message: 'The draft could not be read.' });
    await expect.poll(() => line(/could not be read/)).toBe(1);
    // Redone from History: the first draft is back, and so is its notice.
    await publish(4, [{ id: 'e1', applied: true }]);
    await expect.poll(drafted).toBe(1);
    expect((await t()).saved.at(-1)?.state.personalize).toMatchObject({ drafted: true });
  });

  it('says so when the model fails to open though it reports itself ready', async () => {
    await show();
    // A status main never sends is no model.
    await model({ state: 'yes' });
    await page.waitForTimeout(100);
    expect(await offer().count()).toBe(0);
    await model({ state: 'ready', model: 42 } as { state: string });
    await page.waitForTimeout(100);
    expect(await offer().count()).toBe(0);
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    await fill();
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await answer({ ok: false, reason: 'unavailable', message: 'The AI model on this computer isn’t ready, so nothing was sent.' });
    await expect.poll(() => line(/isn’t ready, so nothing was sent/)).toBe(1);
    // Ready heard just before the reply, with no render between: still said.
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(2);
    await model({ state: 'warming' });
    // Rendered warming first, so only the status heard can tell the reply the model is ready.
    await page.waitForTimeout(100);
    await page.evaluate(() => {
      const w = globalThis as unknown as { emit(c: string, p: unknown): void; t: { answer(r: unknown): void } };
      w.emit('ai:bundledModel', { state: 'ready' });
      w.t.answer({ ok: false, reason: 'unavailable', message: 'The AI model on this computer isn’t ready, so nothing was sent.' });
    });
    await expect.poll(() => line(/isn’t ready, so nothing was sent/)).toBe(1);
    await page.waitForTimeout(100);
    expect(await line(/isn’t ready, so nothing was sent/)).toBe(1);
  });

  it('follows a Redo from History while a retry is drafting, and stops the retry', async () => {
    await show();
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    await fill();
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await answer(ok());
    await expect.poll(drafted).toBe(1);
    await publish(2, [{ id: 'e1', applied: true }]);
    await publish(3, [{ id: 'e1', applied: false }]);
    await expect.poll(() => brief().count()).toBe(1);
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(2);
    const retry = (await t()).requests[1].requestId;
    await publish(4, [{ id: 'e1', applied: true }]);
    await expect.poll(drafted).toBe(1);
    expect((await t()).cancels).toEqual([retry]);
    // Its reply, if it comes, writes nothing.
    await answer(ok());
    await page.waitForTimeout(100);
    expect((await t()).applied).toHaveLength(1);
    expect(await drafted()).toBe(1);
  });

  it('keeps its Undo when History refuses it, and offers Preview your site', async () => {
    await show();
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    await fill();
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await answer(ok());
    await expect.poll(drafted).toBe(1);
    await publish(4, [{ id: 'e1', applied: true }]);
    await page.evaluate(() => {
      (globalThis as unknown as { t: { undoAnswer: unknown } }).t.undoAnswer = {
        ok: false,
        error: { code: 'CONFLICT', message: 'A later edit is in the way.' }
      };
    });
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await t()).undone.length).toBe(1);
    await expect.poll(() => page.getByRole('button', { name: 'Undo' }).getAttribute('aria-disabled')).toBe(null);
    expect(await drafted()).toBe(1);
    await page.getByRole('button', { name: 'Preview your site' }).click();
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as { useStore: { getState(): { mode: string } } }).useStore.getState().mode))
      .toBe('preview');
    expect((await t()).saved.at(-1)?.state).toEqual({ personalize: { closed: true } });
  });

  it('keeps the answers when the model isn’t ready or the draft fails, and writes nothing over a project that moved on', async () => {
    await show({ doing: 'We roast coffee', next: 'Order beans' });
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    // The answers kept from before are there.
    expect(await page.getByRole('textbox', { name: 'What do you do, for whom, and where?' }).inputValue()).toBe('We roast coffee');
    // The model warms up again: the brief stays, says so, and sends nothing.
    await model({ state: 'warming' });
    await expect.poll(() => line(/getting ready/)).toBe(1);
    expect(await draftButton().getAttribute('aria-disabled')).toBe('true');
    // aria-disabled keeps it in the tab order, so a press still reaches it: it sends nothing.
    await draftButton().click({ force: true });
    expect((await t()).requests).toHaveLength(0);
    await model({ state: 'ready' });
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await model({ state: 'warming' });
    await answer({ ok: false, reason: 'unavailable', message: 'The AI model on this computer stopped before it finished.' });
    await expect.poll(() => line(/stopped before it finished/)).toBe(1);
    expect(await page.getByRole('textbox', { name: 'What should visitors do next?' }).inputValue()).toBe('Order beans');
    // Ready again: a wait that was only for the model is no longer said.
    await draftButton().click({ force: true });
    await expect.poll(() => line(/getting ready/)).toBe(1);
    await model({ state: 'ready' });
    await expect.poll(() => line(/getting ready/)).toBe(0);
    // A draft that comes back after the project moved on is not written.
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(2);
    await page.evaluate('window.moveOn()');
    await answer(ok());
    await expect.poll(() => line(/home page changed while the draft was written/)).toBe(1);
    expect((await t()).applied).toHaveLength(0);
  });

  it('cancels a draft under way, whose reply then writes nothing, and closes for good', async () => {
    await show();
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    await fill();
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await page.getByRole('button', { name: 'Cancel' }).click();
    const id = (await t()).requests[0].requestId;
    await expect.poll(async () => (await t()).cancels).toEqual([id]);
    // The reply comes anyway: it is dropped.
    await answer(ok());
    await page.waitForTimeout(100);
    expect((await t()).applied).toHaveLength(0);
    expect(await brief().count()).toBe(1);
    // Closed while a second draft is under way: that one is stopped too, and its reply writes nothing.
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(2);
    const second = (await t()).requests[1].requestId;
    await page.getByRole('button', { name: 'Close Personalize with AI' }).click();
    await expect.poll(() => brief().count()).toBe(0);
    await expect.poll(async () => (await t()).cancels).toEqual([id, second]);
    await answer(ok());
    await page.waitForTimeout(100);
    expect((await t()).applied).toHaveLength(0);
    expect((await t()).saved.at(-1)?.state).toEqual({ personalize: { closed: true } });
  });

  it('can’t be cancelled once the draft is on its way to the project', async () => {
    await show();
    await model({ state: 'ready' });
    await page.getByRole('button', { name: 'Start' }).click();
    await fill();
    await page.evaluate(() => {
      (globalThis as unknown as { t: { applyLater: boolean } }).t.applyLater = true;
    });
    await draftButton().click();
    await expect.poll(async () => (await t()).requests.length).toBe(1);
    await answer(ok());
    await expect.poll(async () => (await t()).applied.length).toBe(1);
    // The bridge records the apply before React has necessarily painted the saving state. Hold the reply until it has.
    await expect.poll(() => line('Writing the draft into your home page…')).toBe(1);
    expect(await page.getByRole('button', { name: 'Cancel' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Close Personalize with AI' }).count()).toBe(0);
    await page.evaluate(() => (globalThis as unknown as { t: { landApply(): void } }).t.landApply());
    await expect.poll(drafted).toBe(1);
  });

  it('offers answers kept from an earlier opening again, though the site has changed, unless they were drafted with', async () => {
    const edited = structuredClone(state);
    edited.site.name = 'Renamed';
    await show({ doing: 'We roast coffee', next: 'Order beans' }, edited);
    await model({ state: 'ready' });
    await expect.poll(() => offer().count()).toBe(1);
    await set({ personalize: { doing: 'We roast coffee', next: 'Order beans', drafted: true } });
    await expect.poll(() => offer().count()).toBe(0);
  });

  // #5341: a project made from a startup chat recommendation keeps what the author told it.
  describe('with the startup brief', () => {
    const startupBrief = { purpose: 'A coffee roaster in Kestrelmouth', audience: 'Home brewers', visitorGoal: 'Order a bag of beans' };
    const doingBox = () => page.getByRole('textbox', { name: 'What do you do, for whom, and where?' });
    const nextBox = () => page.getByRole('textbox', { name: 'What should visitors do next?' });

    it('opens on its questions answered from the brief, once the model is ready, and sends nothing until Draft', async () => {
      await show(null, state, { startupBrief });
      // No bundled model: nothing is shown, and editing goes on.
      await page.waitForTimeout(100);
      expect(await brief().count()).toBe(0);
      expect(await offer().count()).toBe(0);
      await model({ state: 'ready' });
      await expect.poll(() => brief().count()).toBe(1);
      expect(await offer().count()).toBe(0);
      expect(await doingBox().inputValue()).toBe('A coffee roaster in Kestrelmouth\nAudience: Home brewers');
      expect(await nextBox().inputValue()).toBe('Order a bag of beans');
      // Nothing is asked of the model, and nothing written, until the author says so.
      await page.waitForTimeout(100);
      expect((await t()).requests).toEqual([]);
      expect((await t()).saved).toEqual([]);
      // Reviewed and changed by the author: what they leave is what goes.
      await nextBox().fill('Order beans online');
      await draftButton().click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      expect((await t()).requests[0]).toMatchObject({
        doing: 'A coffee roaster in Kestrelmouth\nAudience: Home brewers',
        next: 'Order beans online'
      });
    });

    it('keeps answers the author changed, and none they only passed through, and stays while they write', async () => {
      await show(null, state, { startupBrief });
      await model({ state: 'ready' });
      await expect.poll(() => brief().count()).toBe(1);
      // Tabbed through as the brief gave them: nothing is kept, so a later opening offers nothing on their account.
      await doingBox().focus();
      await nextBox().focus();
      await draftButton().focus();
      await page.waitForTimeout(50);
      expect((await t()).saved).toEqual([]);
      // Changed: the author's own, kept as they leave the field, and the card stays though the site changes meanwhile.
      await nextBox().fill('Order beans online');
      const edited = structuredClone(state);
      edited.site.name = 'Renamed meanwhile';
      await page.evaluate(
        (s) => {
          const store = (globalThis as unknown as { useStore: { getState(): { snapshot: object }; setState(p: unknown): void } }).useStore;
          store.setState({ snapshot: { ...store.getState().snapshot, state: s } });
        },
        edited as unknown as ProjectState
      );
      await page.waitForTimeout(100);
      expect(await brief().count()).toBe(1);
      await doingBox().focus();
      await expect
        .poll(async () => (await t()).saved.at(-1)?.state.personalize)
        .toEqual({ doing: 'A coffee roaster in Kestrelmouth\nAudience: Home brewers', next: 'Order beans online' });
      // Put back as the brief gave it: what was kept of the change goes.
      await nextBox().fill('Order a bag of beans');
      await doingBox().focus();
      await expect.poll(async () => (await t()).saved.at(-1)?.state.personalize).toEqual({});
    });

    it('says the model isn’t ready when it stops before a draft is asked for', async () => {
      await show(null, state, { startupBrief });
      await model({ state: 'ready' });
      await expect.poll(() => brief().count()).toBe(1);
      await model({ state: 'unavailable' });
      await expect.poll(() => line(/getting ready/)).toBe(1);
    });

    it('leaves a goal it doesn’t give for the author to answer', async () => {
      await show(null, state, { startupBrief: { purpose: 'A coffee roaster' } });
      await model({ state: 'ready' });
      await expect.poll(() => brief().count()).toBe(1);
      expect(await doingBox().inputValue()).toBe('A coffee roaster');
      expect(await nextBox().inputValue()).toBe('');
    });

    it('gives way to answers of the author’s own, and offers nothing more on a site that has changed', async () => {
      await show({ doing: 'We roast to order', next: '' }, state, { startupBrief });
      await model({ state: 'ready' });
      // Answers kept from before: the card offers them, as without a brief.
      await expect.poll(() => offer().count()).toBe(1);
      await page.getByRole('button', { name: 'Start' }).click();
      await expect.poll(() => brief().count()).toBe(1);
      expect(await doingBox().inputValue()).toBe('We roast to order');
      expect(await nextBox().inputValue()).toBe('');
    });

    it('is not shown for a site already changed, brief or not', async () => {
      const edited = structuredClone(state);
      edited.site.name = 'Renamed';
      await show(null, edited, { startupBrief });
      await model({ state: 'ready' });
      await page.waitForTimeout(150);
      expect(await brief().count()).toBe(0);
      expect(await offer().count()).toBe(0);
    });
  });

  it('is not offered once closed, on a site whose hero was changed, or away from the home page', async () => {
    await show({ closed: true });
    await model({ state: 'ready' });
    await page.waitForTimeout(100);
    expect(await offer().count()).toBe(0);
    await set({ personalize: null });
    await expect.poll(() => offer().count()).toBe(1);
    // Another of the starter's pages shown: the card waits for the home page.
    const other = state.site.pageOrder.find((id) => id !== state.site.homePageId)!;
    await set({ pageId: other });
    await expect.poll(() => offer().count()).toBe(0);
    // A site whose hero the author has already changed is not offered it.
    const edited = structuredClone(state);
    const home = edited.pages[edited.site.homePageId];
    (home.nodes[home.rootIds[0]] as { props: Record<string, unknown> }).props.lead = 'Our own words.';
    await page.evaluate(
      (s) =>
        (globalThis as unknown as { useStore: { getState(): { snapshot: object }; setState(p: unknown): void } }).useStore.setState({
          pageId: s.site.homePageId,
          snapshot: {
            ...(globalThis as unknown as { useStore: { getState(): { snapshot: object } } }).useStore.getState().snapshot,
            state: s
          }
        }),
      edited as unknown as ProjectState
    );
    await page.waitForTimeout(100);
    expect(await offer().count()).toBe(0);
  });

  describe('the whole site (#5507)', () => {
    let site: ProjectState;
    beforeEach(() => {
      site = createStarterState('business', NAME, false);
    });
    /** A draft of every part the site's kit made: each section's first piece, and each page's search description. */
    const siteDraft = (): SiteDraft => {
      const plan = planSitePersonalization(site);
      return {
        name: site.site.name,
        sections: plan.jobs.map((j) => ({
          part: j.part,
          nodeId: j.nodeId,
          fields: [
            {
              prop: j.fields[0].prop,
              ...(j.fields[0].itemId ? { itemId: j.fields[0].itemId, field: j.fields[0].field } : {}),
              value: 'Kestrel words'
            }
          ]
        })),
        seo: plan.seo.map((j) => ({ pageId: j.pageId, description: `Kestrel’s ${j.title} page.` })),
        skipped: plan.skipped
      };
    };
    const progress = (done: number, total: number) =>
      page.evaluate(
        ([d, n]) => {
          const g = globalThis as unknown as { t: { requests: Array<{ requestId: string }> }; emit(c: string, p: unknown): void };
          g.emit('ai:personalizeProgress', { requestId: g.t.requests.at(-1)!.requestId, done: d, total: n });
        },
        [done, total] as const
      );

    it('drafts every part still as the kit made it, says how far it has got, and writes it as one edit with a summary', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await expect.poll(() => offer().count()).toBe(1);
      expect(await offer().textContent()).toContain(`Write your site’s words for ${NAME}.`);
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByText('Contact details (optional)').click();
      await page.getByRole('textbox', { name: 'Email' }).fill('hello@kestrel.coffee');
      await page.getByRole('button', { name: 'Personalize my site' }).click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      expect((await t()).requests[0]).toMatchObject({ scope: 'site', revision: 1, next: 'Order a bag of beans' });
      // The contact details are kept for a retry, never sent with the request.
      expect(JSON.stringify((await t()).requests[0])).not.toContain('kestrel.coffee');
      expect((await t()).saved.at(-1)?.state.personalize).toMatchObject({ email: 'hello@kestrel.coffee' });
      await page.waitForFunction('window.t.listeners["ai:personalizeProgress"]?.length > 0');
      await progress(2, 14);
      await expect.poll(() => line('Drafting your site on this computer, 3 of 14…')).toBe(1);
      await page.evaluate('window.emit("ai:personalizeProgress", { requestId: "earlier", done: 10, total: 14 })');
      expect(await line('Drafting your site on this computer, 3 of 14…')).toBe(1);
      const draft = siteDraft();
      await answer({ ok: true, site: draft, revision: 1 });
      await expect.poll(async () => (await t()).applied.length).toBe(1);
      const [{ batch, opts }] = (await t()).applied;
      expect(opts.label).toBe('Personalize with AI: whole site');
      expect(batch.expectedRevision).toBe(1);
      const types = batch.operations.map((op) => op.type);
      expect(types.filter((x) => x === 'instance.setProp')).toHaveLength(draft.sections.length);
      expect(types.filter((x) => x === 'page.update')).toHaveLength(draft.seo.length);
      expect(batch.operations.at(-1)).toEqual({ type: 'site.update', identity: { email: 'hello@kestrel.coffee' } });
      await expect.poll(drafted).toBe(1);
      const said = await page.locator('.personalize-done').textContent();
      expect(said).toContain('Rewrote');
      expect(said).toContain('the header and footer');
      expect(said).toContain('Your contact details are set in Site details.');
      expect(said).toContain('5 sections that need your own details');
      expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(1);
    });

    // #6982: what is left of the starter's samples is reached from the result, Get started hidden or not.
    describe('with sample content left after the draft', () => {
      const price: Diagnostic = {
        severity: 'warning',
        code: 'SAMPLE_PRICE',
        message: 'Services page: a price is still the starter’s sample.',
        owner: { kind: 'page', id: 'services' }
      };
      const review = () => page.getByRole('button', { name: 'Review sample content' });
      /** Main's snapshot at a revision: the findings Project health has for it, History still holding the draft. */
      const findings = (revision: number, diagnostics: Diagnostic[]) =>
        page.evaluate(
          ([revision, diagnostics]) => {
            const store = (globalThis as unknown as { useStore: { getState(): { snapshot: object }; setState(p: unknown): void } })
              .useStore;
            const history = { canUndo: true, canRedo: false, entries: [{ id: 'e1', applied: true }] };
            store.setState({ snapshot: { ...store.getState().snapshot, revision, diagnostics, history } });
          },
          [revision, diagnostics] as const
        );
      const draftSite = async () => {
        await show(null, site);
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await fill();
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        await set({ firstSteps: { hidden: true } });
        await answer({ ok: true, site: siteDraft(), revision: 1 });
        await expect.poll(drafted).toBe(1);
      };
      const stillOffered = async () => {
        expect(await page.getByRole('button', { name: 'Undo' }).count()).toBe(1);
        expect(await page.getByRole('button', { name: 'Preview your site' }).count()).toBe(1);
      };

      it('leads to the one sample still unreviewed, keeping Undo and Preview', async () => {
        await draftSite();
        // What was listed before the draft landed says nothing of what it left.
        await findings(1, [price]);
        await page.waitForTimeout(100);
        expect(await review().count()).toBe(0);
        await findings(2, [price]);
        await expect.poll(() => review().count()).toBe(1);
        // Later edits move the project on, and the sample is still there to review.
        await findings(3, [price]);
        await review().click();
        expect(await page.evaluate('window.useStore.getState().modal')).toEqual({ kind: 'health', section: 'samples' });
        expect(await drafted()).toBe(1);
        await stillOffered();
      });

      it('offers no review once the last sample is kept', async () => {
        const copy: Diagnostic = { ...price, code: 'SAMPLE_STARTER_COPY', message: 'Services page: the starter’s words.' };
        await draftSite();
        await findings(2, [copy]);
        await expect.poll(() => review().count()).toBe(1);
        await review().focus();
        // Kept in Project health: main lists it no more, at the same revision.
        await findings(2, withoutKeptSamples([copy], new Set([keptSampleKey(copy)]), new Set()));
        await expect.poll(() => review().count()).toBe(0);
        await stillOffered();
        // Focus was on the control that went: it moves to the card's next step, never lost.
        await expect.poll(() => page.evaluate<string>("document.activeElement?.textContent?.trim() ?? ''")).toBe('Preview your site');
      });

      it('takes the author to the brief after an Undo that brings a sample back, wherever focus was', async () => {
        await draftSite();
        await findings(2, []);
        // Pressed with focus nowhere and without the button taking it, as assistive technology may.
        await page.evaluate('document.activeElement?.blur()');
        await page.getByRole('button', { name: 'Undo' }).dispatchEvent('click');
        await page.evaluate(
          (diagnostics) => {
            const store = (globalThis as unknown as { useStore: { getState(): { snapshot: object }; setState(p: unknown): void } })
              .useStore;
            const history = { canUndo: false, canRedo: true, entries: [{ id: 'e1', applied: false }] };
            store.setState({ snapshot: { ...store.getState().snapshot, revision: 3, diagnostics, history } });
          },
          [price]
        );
        await expect.poll(() => brief().count()).toBe(1);
        await expect
          .poll(() => page.evaluate<string>("document.activeElement?.closest('label')?.textContent ?? ''"))
          .toContain('What do you do, for whom, and where?');
      });

      it('offers no review on a site with none left', async () => {
        await draftSite();
        await findings(2, []);
        await page.waitForTimeout(100);
        expect(await review().count()).toBe(0);
        await stillOffered();
      });
    });

    it('leaves a section the author changed while it drafted, and says so', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByRole('button', { name: 'Personalize my site' }).click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      const draft = siteDraft();
      // The author edits the About page's story meanwhile, and the project moves on.
      const edited = structuredClone(site);
      const about = Object.values(edited.pages).find((p) => p.title === 'About')!;
      const story = about.rootIds.map((id) => about.nodes[id] as InstanceNode).find((n) => n.definitionId.endsWith('content.media'))!;
      story.props.heading = 'Our own story';
      await page.evaluate(
        (s) => {
          const store = (
            globalThis as unknown as { useStore: { getState(): { snapshot: { revision: number } }; setState(p: unknown): void } }
          ).useStore;
          const snap = store.getState().snapshot;
          store.setState({ snapshot: { ...snap, state: s, revision: snap.revision + 1 } });
        },
        edited as unknown as ProjectState
      );
      await answer({ ok: true, site: draft, revision: 1 });
      await expect.poll(async () => (await t()).applied.length).toBe(1);
      const [{ batch }] = (await t()).applied;
      // Written against the project as it is now, leaving the section the author changed.
      expect(batch.expectedRevision).toBe(2);
      expect(batch.operations.some((op) => (op as unknown as { nodeId?: string }).nodeId === story.id)).toBe(false);
      expect(batch.operations.filter((op) => op.type === 'instance.setProp')).toHaveLength(draft.sections.length - 1);
      await expect.poll(drafted).toBe(1);
      expect(await page.locator('.personalize-done').textContent()).toContain('1 part you had already changed');
      // A part left to its author is not itself sample content (#6982): Project health lists none here.
      expect(await page.getByRole('button', { name: 'Review sample content' }).count()).toBe(0);
    });

    it('waits for a settings change saving as the draft arrives, and writes nothing if it turned AI features off', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByRole('button', { name: 'Personalize my site' }).click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      // AI features turned off, and on again, saved together: main may answer both with AI features on.
      await page.evaluate(() => {
        const g = globalThis as unknown as { saveSettings(p: unknown): Promise<unknown> };
        void g.saveSettings({ ai: { enabled: false } });
        void g.saveSettings({ ai: { enabled: true } });
      });
      await answer({ ok: true, site: siteDraft(), revision: 1 });
      await new Promise((r) => setTimeout(r, 200));
      expect((await t()).applied).toHaveLength(0);
      await page.evaluate(() => {
        const g = globalThis as unknown as { t: { settingsSaves: Array<{ resolve(v: unknown): void }> } };
        for (const save of g.t.settingsSaves) save.resolve({ ai: { enabled: true } });
      });
      await expect.poll(() => line('AI features were turned off as the draft arrived')).toBe(1);
      expect((await t()).applied).toHaveLength(0);
    });

    it('writes the draft once a settings change that left AI features on is saved', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByRole('button', { name: 'Personalize my site' }).click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      await set({ settingsSaving: 1 });
      await answer({ ok: true, site: siteDraft(), revision: 1 });
      await new Promise((r) => setTimeout(r, 200));
      expect((await t()).applied).toHaveLength(0);
      await set({ settingsSaving: 0 });
      await expect.poll(async () => (await t()).applied.length).toBe(1);
      await expect.poll(drafted).toBe(1);
    });

    it('plans a write the project refused as stale again only once the editor has the revision it was refused at', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByRole('button', { name: 'Personalize my site' }).click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      await page.evaluate(() => {
        (globalThis as unknown as { t: { applyResults: unknown[] } }).t.applyResults.push({
          ok: false,
          revision: 3,
          error: { code: 'STALE_REVISION', message: 'moved' }
        });
      });
      await answer({ ok: true, site: siteDraft(), revision: 1 });
      await expect.poll(async () => (await t()).applied.length).toBe(1);
      // Revision 2 is not yet the project the refusal named: no second write against it.
      await page.evaluate('window.moveOn()');
      await new Promise((r) => setTimeout(r, 200));
      expect((await t()).applied).toHaveLength(1);
      // The editor may hear of a later revision first: that is the project now, and it is planned against.
      await page.evaluate(() => {
        const store = (
          globalThis as unknown as { useStore: { getState(): { snapshot: { revision: number } }; setState(p: unknown): void } }
        ).useStore;
        const snap = store.getState().snapshot;
        store.setState({ snapshot: { ...snap, revision: 4 } });
      });
      await expect.poll(async () => (await t()).applied.length).toBe(2);
      expect((await t()).applied[1].batch.expectedRevision).toBe(4);
      await expect.poll(drafted).toBe(1);
    });

    it('says a contact detail Site details won’t take before asking the model anything', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByText('Contact details (optional)').click();
      await page.getByRole('textbox', { name: 'Email' }).fill('hello@office');
      await page.getByRole('button', { name: 'Personalize my site' }).click();
      await expect.poll(() => line('is not an email address')).toBe(1);
      expect((await t()).requests).toHaveLength(0);
      // Cleared, the field stays open to be typed into again.
      await page.getByRole('textbox', { name: 'Email' }).fill('');
      expect(await page.getByRole('textbox', { name: 'Email' }).isVisible()).toBe(true);
    });

    describe('contact details changed in Site details since they were given (#6974)', () => {
      /** The site with Site details' email set to `email`, or cleared. */
      const withEmail = (email: string | null, from: ProjectState = site) => {
        const s = structuredClone(from);
        const identity = { ...s.site.identity };
        if (email === null) delete identity.email;
        else identity.email = email;
        s.site.identity = identity;
        return s;
      };
      const nextState = (s: ProjectState) =>
        page.evaluate((x) => (globalThis as unknown as { nextState(s: unknown): void }).nextState(x), s as unknown);
      const contactOps = async (n: number) =>
        (await t()).applied[n].batch.operations.filter((op) => op.type === 'site.update') as unknown as Array<{ identity: object }>;
      const newer = () => page.locator('.personalize-newer');
      const reopen = () => page.evaluate(() => (globalThis as unknown as { reopen(): void }).reopen());
      const contact = async () => {
        await page.getByText('Contact details (optional)').click();
        await page.getByRole('textbox', { name: 'Email' }).fill('hello@kestrel.coffee');
        await page.getByRole('textbox', { name: 'Phone' }).fill('0113 496 0000');
      };

      it('keeps an email changed there after it was given and folded away, through Undo and a retry, setting the phone each time', async () => {
        await show(null, site);
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await fill();
        await contact();
        await page.getByText('Contact details (optional)').click();
        expect(await page.getByRole('textbox', { name: 'Email' }).isVisible()).toBe(false);
        // The author changes the email in Site details, then asks for the draft: what Site details held then is no guide.
        await nextState(withEmail('orders@kestrel.coffee'));
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        expect((await t()).saved.at(-1)?.state.personalize?.contactBase?.email).toBeNull();
        await answer({ ok: true, site: siteDraft(), revision: 2 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        expect(await contactOps(0)).toEqual([{ type: 'site.update', identity: { telephone: '0113 496 0000' } }]);
        await expect.poll(drafted).toBe(1);
        expect(await page.locator('.personalize-done').textContent()).toContain('Kept the email you changed in Site details.');
        expect((await t()).saved.at(-1)?.state.personalize).toMatchObject({ drafted: true, contactBase: { email: null } });
        // Undone: the brief comes back saying so, and a retry still keeps the newer email.
        await publish(2, [{ id: 'e1', applied: true }]);
        await page.getByRole('button', { name: 'Undo' }).click();
        await publish(3, [{ id: 'e1', applied: false }]);
        await expect.poll(() => brief().count()).toBe(1);
        await page.getByText('Contact details (optional)').click();
        await expect.poll(() => newer().count()).toBe(1);
        expect(await newer().textContent()).toContain('The draft keeps the email Site details has now: orders@kestrel.coffee');
        expect(await page.getByRole('textbox', { name: 'Email' }).getAttribute('aria-describedby')).toBeTruthy();
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(2);
        await answer({ ok: true, site: siteDraft(), revision: 3 });
        await expect.poll(async () => (await t()).applied.length).toBe(2);
        expect(await contactOps(1)).toEqual([{ type: 'site.update', identity: { telephone: '0113 496 0000' } }]);
      });

      it('keeps an email changed there and changed back while the draft was written', async () => {
        await show(null, site);
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await fill();
        await contact();
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        // Set in Site details and then put back as it was, by hand or by Undo: the author's own choice either way.
        await nextState(withEmail('orders@kestrel.coffee'));
        await nextState(structuredClone(site));
        await answer({ ok: true, site: siteDraft(), revision: 3 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        expect(await contactOps(0)).toEqual([{ type: 'site.update', identity: { telephone: '0113 496 0000' } }]);
        await expect.poll(drafted).toBe(1);
        expect(await page.locator('.personalize-done').textContent()).toContain('Kept the email you changed in Site details.');
        // Kept so after reopening too: the record says the email changed since it was given.
        expect((await t()).saved.at(-1)?.state.personalize).toMatchObject({ drafted: true, contactBase: { email: null, phone: '' } });
      });

      it('takes the draft’s own change to Site details, and its Undo, as its own, and the author’s clear after as theirs', async () => {
        /** Main's snapshot after a step: the project, at the next revision, with History's entries. */
        const step = (s: ProjectState, entries: Array<{ id: string; label: string; applied: boolean }>) =>
          page.evaluate(
            ([x, e]) => {
              const store = (
                globalThis as unknown as {
                  useStore: { getState(): { snapshot: { revision: number; history: object } }; setState(p: unknown): void };
                }
              ).useStore;
              const snap = store.getState().snapshot;
              store.setState({ snapshot: { ...snap, state: x, revision: snap.revision + 1, history: { ...snap.history, entries: e } } });
            },
            [s as unknown, entries] as const
          );
        const own = (applied: boolean) => ({ id: 'e1', label: 'Personalize with AI: whole site', applied });
        await show(null, site);
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await fill();
        await contact();
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        await page.evaluate(() => {
          (globalThis as unknown as { t: { applyLater: boolean } }).t.applyLater = true;
        });
        await answer({ ok: true, site: siteDraft(), revision: 1 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        // Main's snapshot of the draft lands before its reply: the email it set is the card's own.
        const written = structuredClone(site);
        written.site.identity = { ...written.site.identity, email: 'hello@kestrel.coffee', telephone: '0113 496 0000' };
        await step(written, [own(true)]);
        await page.evaluate(() => (globalThis as unknown as { t: { landApply(): void } }).t.landApply());
        await expect.poll(drafted).toBe(1);
        // Undone from the card: Site details goes back with it, and the brief offers both details again.
        await page.getByRole('button', { name: 'Undo' }).click();
        await step(structuredClone(site), [own(false)]);
        await expect.poll(() => brief().count()).toBe(1);
        expect(await newer().count()).toBe(0);
        expect((await t()).saved.at(-1)?.state.personalize?.contactBase).toEqual({ email: '', phone: '' });
        // Set and cleared by hand meanwhile, History's own entry as it was: the author's clear.
        await step(withEmail('orders@kestrel.coffee'), [own(false), { id: 'e2', label: 'Site details', applied: true }]);
        await step(structuredClone(site), [own(false), { id: 'e2', label: 'Site details', applied: false }]);
        await expect.poll(() => newer().count()).toBe(1);
        expect(await newer().textContent()).toContain('The email was cleared in Site details, so the draft leaves it empty.');
        expect((await t()).saved.at(-1)?.state.personalize?.contactBase).toEqual({ email: null, phone: '' });
        await page.evaluate(() => {
          (globalThis as unknown as { t: { applyLater: boolean } }).t.applyLater = false;
        });
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(2);
        await answer({ ok: true, site: siteDraft(), revision: 5 });
        await expect.poll(async () => (await t()).applied.length).toBe(2);
        expect(await contactOps(1)).toEqual([{ type: 'site.update', identity: { telephone: '0113 496 0000' } }]);
      });

      it('says so for answers kept from an earlier opening, and sets the brief’s email once the author chooses it', async () => {
        const changed = withEmail('orders@kestrel.coffee');
        await show(
          {
            doing: 'We roast coffee for cafés and home brewers',
            next: 'Order a bag of beans',
            email: 'hello@kestrel.coffee',
            phone: '0113 496 0000',
            contactBase: { email: '', phone: '' }
          },
          changed
        );
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await expect.poll(() => newer().count()).toBe(1);
        expect(await newer().textContent()).toContain('orders@kestrel.coffee');
        await page.getByRole('button', { name: 'Use this email' }).click();
        await expect.poll(() => newer().count()).toBe(0);
        expect(await page.evaluate('document.activeElement?.getAttribute("type")')).toBe('email');
        expect((await t()).saved.at(-1)?.state.personalize?.contactBase).toEqual({ email: 'orders@kestrel.coffee', phone: '' });
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        await answer({ ok: true, site: siteDraft(), revision: 1 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        expect(await contactOps(0)).toEqual([
          { type: 'site.update', identity: { email: 'hello@kestrel.coffee', telephone: '0113 496 0000' } }
        ]);
      });

      it('asks the model with a kept email Site details wouldn’t take, setting the phone alone', async () => {
        await show(null, site);
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await fill();
        await page.getByText('Contact details (optional)').click();
        await page.getByRole('textbox', { name: 'Email' }).fill('hello@office');
        await page.getByRole('textbox', { name: 'Phone' }).fill('0113 496 0000');
        await nextState(withEmail('orders@kestrel.coffee'));
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        await answer({ ok: true, site: siteDraft(), revision: 2 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        expect(await contactOps(0)).toEqual([{ type: 'site.update', identity: { telephone: '0113 496 0000' } }]);
      });

      it('says a clear made there, and sets an email entered afresh', async () => {
        const base = withEmail('old@kestrel.coffee');
        await show(null, base);
        await model({ state: 'ready' });
        await reopen();
        await expect.poll(() => brief().count()).toBe(1);
        await fill();
        await contact();
        await nextState(withEmail(null, base));
        await expect.poll(() => newer().count()).toBe(1);
        expect(await newer().textContent()).toContain('The email was cleared in Site details, so the draft leaves it empty.');
        await page.getByRole('textbox', { name: 'Email' }).fill('new@kestrel.coffee');
        await expect.poll(() => newer().count()).toBe(0);
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        await answer({ ok: true, site: siteDraft(), revision: 2 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        expect(await contactOps(0)).toEqual([
          { type: 'site.update', identity: { email: 'new@kestrel.coffee', telephone: '0113 496 0000' } }
        ]);
      });
    });

    describe('opened again from the command menu (#6816)', () => {
      const reopen = () => page.evaluate(() => (globalThis as unknown as { reopen(): void }).reopen());
      const reopenable = () => page.evaluate(() => (globalThis as unknown as { reopenable(): boolean }).reopenable());
      /** The site with its home page's heading rewritten by the author, as Get started asks. */
      const headingRewritten = () => {
        const edited = structuredClone(site);
        const target = personalizeTarget(edited)!;
        (edited.pages[target.pageId].nodes[target.nodeId] as InstanceNode).props.heading = 'We repair taps in Sydenham';
        return { edited, heroId: target.nodeId };
      };

      it('opens the brief on a site whose heading was rewritten, and drafts only what is still the starter’s', async () => {
        const { edited, heroId } = headingRewritten();
        await show(null, edited);
        await model({ state: 'ready' });
        await page.waitForTimeout(150);
        // The offer has given way to the edit, and nothing comes back on its own.
        expect(await offer().count()).toBe(0);
        expect(await brief().count()).toBe(0);
        expect(await reopenable()).toBe(true);
        // Asked for from another page: the brief opens on the home page.
        await set({ pageId: site.site.pageOrder.find((id) => id !== site.site.homePageId)! });
        await reopen();
        await expect.poll(() => brief().count()).toBe(1);
        expect(await page.evaluate('window.useStore.getState().pageId')).toBe(site.site.homePageId);
        await expect
          .poll(() => page.evaluate('document.activeElement?.closest("label")?.textContent ?? ""'))
          .toContain('What do you do, for whom, and where?');
        // The opening is the author's now: it is never offered on its own.
        expect(await page.getByRole('button', { name: 'Home page opening only' }).count()).toBe(0);
        expect((await t()).requests).toHaveLength(0);
        await fill();
        expect((await t()).requests).toHaveLength(0);
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        expect((await t()).requests[0].scope).toBe('site');
        // The model drafts every part it was asked for; the rewritten opening is left as the author wrote it.
        await answer({ ok: true, site: siteDraft(), revision: 1 });
        await expect.poll(async () => (await t()).applied.length).toBe(1);
        const ops = (await t()).applied[0].batch.operations as unknown as Array<{
          type: string;
          nodeId?: string;
          owner?: { kind: string };
        }>;
        expect(ops.some((op) => op.nodeId === heroId)).toBe(false);
        // Every other section the draft wrote is still written, the home page's other sections among them.
        const others = siteDraft().sections.filter((d) => d.part.kind === 'section' && d.nodeId !== heroId);
        expect(ops.filter((op) => op.type === 'instance.setProp' && op.owner?.kind === 'page')).toHaveLength(others.length);
        const home = site.pages[site.site.homePageId];
        expect(ops.some((op) => !!op.nodeId && op.nodeId !== heroId && Object.hasOwn(home.nodes, op.nodeId))).toBe(true);
        await expect.poll(drafted).toBe(1);
      });

      it('drafts with the offline editor once it is started, and waits for the AI to finish editing (#6993)', async () => {
        const { edited } = headingRewritten();
        const editor = (active: string | null, sequence: number) =>
          page.evaluate((s) => (globalThis as unknown as { emit(c: string, p: unknown): void }).emit('app:editorModels', s), {
            sequence,
            platform: 'darwin-arm64',
            downloads: true,
            memory: { total: 8, available: 4 },
            recommended: null,
            active,
            models: [{ target: 'local-2b', version: '1', bytes: 1, received: 1, phase: active ? 'ready' : 'installed' }]
          });
        const aiBusy = (busy: boolean) =>
          page.evaluate((b) => {
            const { useStore } = globalThis as unknown as { useStore: { getState(): { snapshot: object }; setState(p: unknown): void } };
            useStore.setState({ snapshot: { ...useStore.getState().snapshot, aiBusy: b } });
          }, busy);
        await show(null, edited);
        await editor('local-2b', 1);
        await reopen();
        await expect.poll(() => brief().count()).toBe(1);
        await fill();
        await aiBusy(true);
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(() => line('The AI is editing your site.')).toBe(1);
        expect((await t()).requests).toHaveLength(0);
        await aiBusy(false);
        await expect.poll(() => line('The AI is editing your site.')).toBe(0);
        // Stopped before the draft: the brief says where to start it, until it is started again.
        await editor(null, 2);
        await expect.poll(() => line('Start Studio One in App settings, under Downloads, to draft.')).toBe(1);
        await editor('local-2b', 3);
        await expect.poll(() => line('Start Studio One')).toBe(0);
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
      });

      it('opens the brief again after a Close made while a draft was under way, which stopped it', async () => {
        await show(null, site);
        await model({ state: 'ready' });
        await page.getByRole('button', { name: 'Start' }).click();
        await fill();
        await page.getByRole('button', { name: 'Personalize my site' }).click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        await page.getByRole('button', { name: 'Close Personalize with AI' }).click();
        await expect.poll(() => brief().count()).toBe(0);
        expect((await t()).cancels).toHaveLength(1);
        await reopen();
        await expect.poll(() => brief().count()).toBe(1);
        // Not still drafting: the questions can be answered again, and nothing is under way.
        expect(await page.getByRole('button', { name: 'Cancel' }).count()).toBe(0);
        expect(await page.getByRole('textbox', { name: 'What do you do, for whom, and where?' }).getAttribute('readonly')).toBeNull();
        expect((await t()).requests).toHaveLength(1);
      });

      it('opens the brief again after a Close, empty, and takes the Close back', async () => {
        await show({ closed: true, doing: 'Old answer', next: 'Old next' }, site);
        await model({ state: 'ready' });
        await page.waitForTimeout(150);
        expect(await offer().count()).toBe(0);
        await reopen();
        await expect.poll(() => brief().count()).toBe(1);
        expect(await page.getByRole('textbox', { name: 'What do you do, for whom, and where?' }).inputValue()).toBe('');
        expect(await page.getByRole('textbox', { name: 'What should visitors do next?' }).inputValue()).toBe('');
        expect((await t()).saved.at(-1)?.state.personalize).toEqual({});
        expect((await t()).requests).toHaveLength(0);
      });

      it('opens on the home page’s opening alone when only it is left of the starter’s words', async () => {
        const edited = structuredClone(site);
        const target = personalizeTarget(edited)!;
        const heroKey = `section:${target.pageId}:${target.nodeId}`;
        // Every other part changed since, and the opening names sample clients, which a whole-site draft leaves alone.
        edited.manifest.starterParts = Object.fromEntries(
          Object.entries(site.manifest.starterParts!).map(([k, v]) => [k, k === heroKey ? v : 'sha256:changed'])
        );
        const heroDef = edited.components[(edited.pages[target.pageId].nodes[target.nodeId] as InstanceNode).definitionId];
        heroDef.properties.clients = {
          type: 'list',
          label: 'Clients',
          itemLabel: 'Client',
          fields: { name: { type: 'string', label: 'Name', default: '' } },
          default: [{ id: 'c1', name: 'Sample Client' }]
        } as (typeof heroDef.properties)[string];
        await show(null, edited);
        await model({ state: 'ready' });
        expect(await reopenable()).toBe(true);
        await reopen();
        await expect.poll(() => brief().count()).toBe(1);
        await expect.poll(() => line('Only your home page’s opening still has the starter’s words.')).toBe(1);
        // Contact details are set by a whole-site draft alone: not asked for here.
        expect(await page.getByText('Contact details (optional)').count()).toBe(0);
        expect(await page.getByRole('button', { name: 'Personalize my site' }).count()).toBe(0);
        await fill();
        await draftButton().click();
        await expect.poll(async () => (await t()).requests.length).toBe(1);
        expect((await t()).requests[0].scope).toBeUndefined();
      });

      it('is not offered for a site with nothing of the starter’s left, and drafts nothing if asked anyway', async () => {
        const edited = structuredClone(site);
        // Every part the kit made has been changed since.
        edited.manifest.starterParts = Object.fromEntries(Object.keys(site.manifest.starterParts!).map((k) => [k, 'sha256:changed']));
        await show(null, edited);
        await model({ state: 'ready' });
        expect(await reopenable()).toBe(false);
        await set({ personalizeAsked: 'w' });
        await expect.poll(() => brief().count()).toBe(1);
        await expect.poll(() => line('Everything the AI could rewrite on your site has your own words now.')).toBe(1);
        await fill();
        const draftSite = page.getByRole('button', { name: 'Personalize my site' });
        expect(await draftSite.getAttribute('aria-disabled')).toBe('true');
        await draftSite.click({ force: true });
        await page.waitForTimeout(100);
        expect((await t()).requests).toHaveLength(0);
        expect(await line('Everything the AI could rewrite on your site has your own words now.')).toBe(1);
      });
    });

    it('still offers the home page’s opening alone', async () => {
      await show(null, site);
      await model({ state: 'ready' });
      await page.getByRole('button', { name: 'Start' }).click();
      await fill();
      await page.getByRole('button', { name: 'Home page opening only' }).click();
      await expect.poll(async () => (await t()).requests.length).toBe(1);
      expect((await t()).requests[0].scope).toBeUndefined();
      await answer({ ok: true, draft: DRAFT, target: personalizeTarget(site, { eyebrow: true })!, revision: 1 });
      await expect.poll(async () => (await t()).applied.length).toBe(1);
      expect((await t()).applied[0].opts.label).toBe('Personalize with AI');
      await expect.poll(drafted).toBe(1);
    });
  });
});
