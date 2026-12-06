/**
 * Whole site, chosen in the composer while a collection layout is open (#1961): the page's own Whole site never carries
 * into the layout, which stays the default; choosing Whole site there sends the request about the layout with the whole
 * site; and opening the collection's other layout lets the choice go. The real Chat panel and store run in a real
 * browser over a fake preload bridge that records what it is asked.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-target-site.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { setState, useStore } from ${src('renderer/src/store')};`,
  "const provider = { id: 'openai', label: 'OpenAI', configured: true, source: 'stored', storage: 'local-file', models: [{ id: 'gpt-a', label: 'GPT A' }] };",
  'window.mount = (state) => {',
  "  const settings = { ai: { provider: 'openai', models: { openai: 'gpt-a', anthropic: '', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true }, developerMode: false };",
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = [provider];',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId, selection: null,",
  "    settings, providers: [provider], conversation: { id: 'c_1', title: 'Team', createdAt: '2026-11-28T00:00:00.000Z', messages: [] },",
  // The author chose Whole site on the page before opening the layout.
  "    chatMode: 'edit', aiOpen: true, mode: 'edit', chatContextEnabled: { page: true, scope: 'site' }, templateMode: { collectionId: 'team', entryId: 'en_ana' }",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  'window.so = {',
  "  index: () => flushSync(() => setState({ templateMode: { collectionId: 'team', entryId: null, archive: true } })),",
  "  entry: () => flushSync(() => setState({ templateMode: { collectionId: 'team', entryId: 'en_ana' } })),",
  "  openEntry: (collectionId, entryId) => flushSync(() => useStore.setState({ leftTab: 'posts', postView: 'write', templateMode: null, post: { collectionId, entryId } })),",
  '  setState: (patch) => flushSync(() => useStore.setState(patch)),',
  // Edit with AI about something sets the composer's own choice, which names its own reach.
  "  handoff: () => flushSync(() => setState({ chatContextEnabled: { page: true, scope: 'selection' } })),",
  '  idle: () => flushSync(() => useStore.setState({ runStatus: null, activeRunId: null, runConversationId: null, runMode: null })),',
  '};'
].join('\n');

/** The preload bridge: answers and sends are recorded; anything else answers a promise of nothing. */
const BRIDGE = `
  window.bridge = { calls: [] };
  const b = window.bridge;
  const answers = {
    'app.getSettings': () => b.settings,
    'ai.providers': () => b.providers,
    // Held while the test holds it (b.hold), refused while b.refuse is set.
    'ai.answer': () => (b.refuse ? false : b.hold ? new Promise((done) => (b.release = () => done(true))) : true),
    'ai.send': () => ({ ok: true, runId: 'run_next' })
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      b.calls.push([path, ...args]);
      return Promise.resolve(answers[path] ? answers[path](...args) : undefined);
    }
  });
  window.builder = any('');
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
        name: 'chat-target-site',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The chat panel did not bundle');
  return chunk.code;
}

type Call = [string, ...unknown[]];

describe.skipIf(!browserInstalled)('Whole site chosen with a collection layout open (#1961)', { timeout: 30_000 }, () => {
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
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const state = () =>
    applyOperations(createStarterState('blank', 'Site', false), [
      { type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured', route: '/team/', archiveTemplate: 'start' },
      { type: 'entry.create', collectionId: 'team', entryId: 'en_ana', title: 'Ana Ruiz', draft: false }
    ]).state;
  const mount = async () => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), state() as unknown);
  };
  const calls = (path: string) =>
    page.evaluate(
      (p) => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === p).map((c) => c.slice(1)),
      path
    );
  const chip = () => page.locator('.composer .scope-chip');
  const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
  const sendNext = async (text: string) => {
    const before = (await calls('ai.send')).length;
    await box().fill(text);
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(before + 1);
    await page.evaluate('so.idle()');
    return (await calls('ai.send')).at(-1)![1] as { scope?: string; template?: { collectionId: string; archive?: true } };
  };

  it('keeps to the layout by default, sends the whole site once chosen, and lets it go on the other layout', async () => {
    await mount();
    // The page's Whole site stays on the page: the layout is what an edit changes.
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/^What the AI may change: Team layout/);
    const first = await sendNext('Show the role under the name');
    expect(first.template).toMatchObject({ collectionId: 'team' });
    expect(first).not.toHaveProperty('scope');
    // Chosen from the chip's menu, which offers both.
    await chip().click();
    await page.getByRole('menuitemradio', { name: /^Only the Team layout/ }).waitFor();
    await page.getByRole('menuitemradio', { name: /^Whole site/ }).click();
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/^What the AI may change: Whole site · from the Team layout/);
    expect(await chip().getAttribute('class')).toMatch(/\bsite\b/);
    const wide = await sendNext('Add a Client field and show it here');
    expect(wide).toMatchObject({ scope: 'site', template: { collectionId: 'team' } });
    // It stays for the next message on the same layout, until something names its own reach.
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/Whole site/);
    await page.evaluate('so.handoff()');
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/^What the AI may change: Team layout/);
    await chip().click();
    await page.getByRole('menuitemradio', { name: /^Whole site/ }).click();
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/Whole site/);
    // The collection's index layout is another target: it starts from itself, and coming back does too.
    await page.evaluate('so.index()');
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/^What the AI may change: Team index layout/);
    expect(await sendNext('Tighten the cards')).not.toHaveProperty('scope');
    await page.evaluate('so.entry()');
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/^What the AI may change: Team layout/);
    // Back to the layout from the menu narrows again.
    await chip().click();
    await page.getByRole('menuitemradio', { name: /^Whole site/ }).click();
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/Whole site/);
    await chip().click();
    await page.getByRole('menuitemradio', { name: /^Only the Team layout/ }).click();
    await expect.poll(async () => chip().getAttribute('aria-label')).toMatch(/^What the AI may change: Team layout/);
    expect(await sendNext('Tighten it')).not.toHaveProperty('scope');
  });

  it('names non-blog entry badges, Whole site origins, and widened run strips with the collection’s singular noun (#2840)', async () => {
    const start = applyOperations(createStarterState('blank', 'Site', false), [
      {
        type: 'collection.create',
        collectionId: 'projects',
        name: 'Projects',
        kind: 'structured',
        singularName: 'Project',
        route: '/projects/'
      },
      { type: 'entry.create', collectionId: 'projects', entryId: 'en_river', title: 'River book', draft: false },
      { type: 'collection.create', collectionId: 'rd', name: 'R&D', kind: 'structured', singularName: 'R&D Project', route: '/rd/' },
      { type: 'entry.create', collectionId: 'rd', entryId: 'en_lab', title: 'North poster', draft: false }
    ]).state;
    const home = start.site.homePageId;

    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((s) => (globalThis as unknown as { mount(s: unknown): void }).mount(s), start as unknown);
    await page.evaluate("so.openEntry('projects', 'en_river')");

    // Composer chip uses the singular noun and sends the captured noun in ChatContext.post.
    await expect.poll(async () => chip().getAttribute('aria-label')).toBe('What the AI may change: River book · this project');
    await expect.poll(async () => chip().locator('.scope-where').textContent()).toBe('this project');
    const narrow = (await sendNext('Tighten the summary')) as {
      post?: { collectionId: string; entryId: string; title: string; noun?: string };
      scope?: string;
    };
    expect(narrow.post).toEqual({ collectionId: 'projects', entryId: 'en_river', title: 'River book', noun: 'Project' });
    expect(narrow.scope).toBeUndefined();

    // Explicit Whole site from the entry names the project in the chip menu and sends scope: 'site'.
    await chip().click();
    await page.getByRole('menuitemradio', { name: 'Whole site · from the project “River book”' }).click();
    await expect
      .poll(async () => chip().getAttribute('aria-label'))
      .toBe('What the AI may change: Whole site · from the project “River book”');
    const wide = (await sendNext('Show credit on shared project pages')) as {
      post?: { collectionId: string; entryId: string; title: string; noun?: string };
      scope?: string;
    };
    expect(wide.scope).toBe('site');
    expect(wide.post).toEqual({ collectionId: 'projects', entryId: 'en_river', title: 'River book', noun: 'Project' });

    // Rendered transcript captions and widened run strip work both for legacy contexts without `noun` (via live state)
    // and for deleted collections via captured `noun`, and a damaged `post: null` never renders as Whole site.
    const deleted = structuredClone(start);
    delete deleted.collections.rd;
    await page.evaluate(
      ({ st, homeId }) => {
        (globalThis as unknown as { so: { setState(p: unknown): void } }).so.setState({
          snapshot: {
            workspaceKey: 'w',
            dir: '/project',
            state: st,
            revision: 2,
            history: { canUndo: false, canRedo: false, entries: [] }
          },
          activeRunId: 'run_1',
          runConversationId: 'c_1',
          runStatus: 'running',
          runMode: 'edit',
          conversation: {
            id: 'c_1',
            title: 'Projects',
            createdAt: '2026-12-01T00:00:00.000Z',
            messages: [
              // Legacy context with no saved `noun`: resolves `Project` from live state for both caption and widened strip.
              {
                id: 'u1',
                role: 'user',
                text: 'Tighten summary',
                time: '12:00',
                context: {
                  pageId: homeId,
                  pageTitle: 'Home',
                  selection: null,
                  selectionLabel: null,
                  viewport: 1000,
                  post: { collectionId: 'projects', entryId: 'en_river', title: 'River book' }
                }
              },
              {
                id: 'a1',
                role: 'assistant',
                runId: 'run_1',
                text: '',
                time: '12:00',
                questions: [
                  {
                    id: 'q1',
                    text: 'Allow wider changes?',
                    choices: ['Yes, allow changes across the whole site', 'No, only change the project “River book”'],
                    widen: true
                  }
                ]
              },
              {
                id: 'u2',
                role: 'user',
                text: 'Legacy wide from live project',
                time: '12:01',
                context: {
                  pageId: homeId,
                  pageTitle: 'Home',
                  selection: null,
                  selectionLabel: null,
                  viewport: 1000,
                  scope: 'site',
                  post: { collectionId: 'projects', entryId: 'en_river', title: 'River book' }
                }
              },
              {
                id: 'u3',
                role: 'user',
                text: 'Update shared layout',
                time: '12:02',
                context: {
                  pageId: homeId,
                  pageTitle: 'Home',
                  selection: null,
                  selectionLabel: null,
                  viewport: 1000,
                  scope: 'site',
                  post: { collectionId: 'rd', entryId: 'en_lab', title: 'North poster', noun: 'R&D Project' }
                }
              },
              {
                id: 'u4',
                role: 'user',
                text: 'Check deleted collection badge',
                time: '12:03',
                context: {
                  pageId: homeId,
                  pageTitle: 'Home',
                  selection: null,
                  selectionLabel: null,
                  viewport: 1000,
                  post: { collectionId: 'rd', entryId: 'en_lab', title: 'North poster', noun: 'R&D Project' }
                }
              },
              {
                id: 'u5',
                role: 'user',
                text: 'Damaged null post',
                time: '12:04',
                context: { pageId: homeId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1000, post: null }
              }
            ]
          }
        });
      },
      { st: deleted as unknown, homeId: home }
    );

    const targets = await page.locator('.msg-user .ctx').allTextContents();
    expect(targets).toEqual([
      'Project · River book',
      'Whole site · from the project “River book”',
      'Whole site · from the R&D project “North poster”',
      'R&D Project · North poster',
      'Entry'
    ]);
    await expect.poll(async () => page.locator('.run-strip .run-target').textContent()).toBe('Project · River book');

    // Renaming the collection before widening is approved still keeps the origin frozen from when the run started.
    const renamedMidRun = applyOperations(deleted, [
      { type: 'collection.update', collectionId: 'projects', singularName: 'Case Study' }
    ]).state;
    await page.evaluate(
      ({ st, homeId }) => {
        (globalThis as unknown as { so: { setState(p: unknown): void } }).so.setState({
          snapshot: {
            workspaceKey: 'w',
            dir: '/project',
            state: st,
            revision: 3,
            history: { canUndo: false, canRedo: false, entries: [] }
          },
          conversation: {
            id: 'c_1',
            title: 'Projects',
            createdAt: '2026-12-01T00:00:00.000Z',
            messages: [
              {
                id: 'u1',
                role: 'user',
                text: 'Tighten summary',
                time: '12:00',
                context: {
                  pageId: homeId,
                  pageTitle: 'Home',
                  selection: null,
                  selectionLabel: null,
                  viewport: 1000,
                  post: { collectionId: 'projects', entryId: 'en_river', title: 'River book' }
                }
              },
              {
                id: 'a1',
                role: 'assistant',
                runId: 'run_1',
                text: '',
                time: '12:00',
                questions: [
                  {
                    id: 'q1',
                    text: 'Allow wider changes?',
                    choices: ['Yes, allow changes across the whole site', 'No, only change the project “River book”'],
                    widen: true,
                    answered: 'Yes, allow changes across the whole site'
                  }
                ]
              }
            ]
          }
        });
      },
      { st: renamedMidRun as unknown, homeId: home }
    );
    await expect.poll(async () => page.locator('.run-strip .run-target').textContent()).toBe('Whole site · from the project “River book”');
  });
});
