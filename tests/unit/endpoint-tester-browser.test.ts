/**
 * The API endpoints panel's request tester and Add endpoint form, in a real browser with the app's stylesheets
 * (#3044): the Headers and Body fields are multi-line, choosing an endpoint picks a method it answers, switching
 * endpoints keeps what was typed for each one (and never wipes what is typed while the file loads), and Add endpoint
 * is busy until the new endpoint is made. The editor marks what the check finds in an endpoint as it is typed, and
 * checks it again once the variables it imports are declared (#3050).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
// Read through fs below; imported too, so a change to either selects this test (`vitest --changed`).
import '../../src/renderer/src/panels/EndpointsPanel.css?raw';
import '../../src/renderer/src/styles/primitives.css?raw';
import '../../src/renderer/src/panels/EndpointsPanel.tsx?raw';
import '../../src/renderer/src/panels/EndpointTools.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://endpoint-tester.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
/** The app's own stylesheets, in its cascade order. */
const CSS = [
  '@layer tokens, reset, base, primitives, layout, components;',
  ...[
    'styles/tokens.css',
    'styles/reset.css',
    'styles/primitives.css',
    'styles/layout.css',
    'panels/SiteStyles.css',
    'panels/SourceModal.css',
    'panels/EndpointsPanel.css'
  ].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
].join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { EndpointsPanel } from ${renderer('panels/EndpointsPanel')};`,
  `import { Section } from ${renderer('components/ui')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  "import { Fragment } from 'react';",
  "flushSync(() => useStore.setState({ runtime: { state: 'ready', url: 'http://127.0.0.1:1' }, snapshot: { dir: '/projects/site', state: { site: { name: 'Site', language: 'en', pageOrder: [], deployTarget: 'node' } }, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, h('aside', { className: 'dock', style: { width: 360, height: 1400 } }, h('div', { className: 'dock-panel' }, h('div', { className: 'panel-body ss' }, h(Section, { title: 'API endpoints' }, h(EndpointsPanel))))), h(ConfirmHost))));"
].join('\n');

/**
 * Two endpoints, one answering GET and one only POST. `window.__hold('read' | 'create')` makes the next such call wait
 * until `window.__release()`, as a slow disk or a preview still starting would.
 */
const BRIDGE = `
  window.__endpoints = [
    { file: 'src/routes/api/pricing-quote/+server.ts', route: '/api/pricing-quote', methods: ['GET'], language: 'ts' },
    { file: 'src/routes/api/book/+server.ts', route: '/api/book', methods: ['POST'], language: 'ts' }
  ];
  window.__holding = null;
  window.__hold = (kind) => { window.__holding = kind; };
  const held = (kind) => window.__holding === kind ? new Promise((done) => { window.__holding = null; window.__release = done; }) : Promise.resolve();
  window.__created = 0;
  window.__declared ??= [];
  window.__declarations ??= 'managed';
  window.__checked = [];
  window.__reads = [];
  window.__sent = [];
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => Promise.resolve(undefined)
  });
  const answers = {
    listEndpoints: async () => { const endpoints = window.__endpoints.map((e) => ({ ...e, methods: [...e.methods] })); await held('list'); return { ok: true, endpoints }; },
    readEndpoint: async (file) => (window.__reads.push(file), await held('read'), file === window.__unreadable ? { ok: false, message: file + ' could not be read.' } : { ok: true, text: '// ' + file + '\\n', hash: 'h-' + file }),
    createEndpoint: async (route, language) => {
      window.__created++;
      await held('create');
      const endpoint = { file: 'src/routes' + route + '/+server.' + language, route, methods: ['GET'], language };
      window.__endpoints = [...window.__endpoints, endpoint];
      return { ok: true, endpoint, text: '// new\\n', hash: 'h-new' };
    },
    deleteEndpoint: async (file) => ((window.__endpoints = window.__endpoints.filter((e) => e.file !== file)), { ok: true, removed: [] }),
    sendEndpointRequest: async (request) => (window.__sent.push(request), { ok: true, status: 200, statusText: 'OK', ms: 1, headers: [], body: '', truncated: false }),
    stopEndpointRequest: async () => undefined,
    endpointEnvironment: async () => {
      const environment = { variables: window.__declared.map((name) => ({ name, local: false, declared: true })), declarations: window.__declarations };
      if (window.__holdEnv) {
        window.__holdEnv = false;
        await new Promise((done) => { window.__releaseEnv = done; });
      }
      return { ok: true, environment };
    },
    changeEndpointVariable: async (change) => {
      if (change.declare) window.__declared = [...window.__declared, change.name];
      if (change.declare === false) window.__declared = window.__declared.filter((n) => n !== change.name);
      return { ok: true, environment: { variables: window.__declared.map((name) => ({ name, local: false, declared: true })), declarations: window.__declarations } };
    },
    // The main process's check (endpointDiagnostics), as far as these tests need it: BROKEN does not parse, and a name
    // imported from $app/env/private must be among those declared.
    checkEndpoint: async (text, language, declared) => {
      window.__checked.push({ language, declared });
      if (window.__holdCheck) {
        window.__holdCheck = false;
        await new Promise((done) => { window.__releaseCheck = done; });
      }
      const lines = text.split(String.fromCharCode(10));
      const diagnostics = [];
      lines.forEach((line, i) => {
        if (line.includes('BROKEN')) diagnostics.push({ message: 'Unexpected token', line: i + 1, column: line.indexOf('BROKEN'), severity: 'error' });
        const named = /^import [{] ([A-Z_]+) [}] from '[$]app[/]env[/]private'/.exec(line);
        if (named && declared && !declared.includes(named[1])) diagnostics.push({ message: named[1] + ' is not a declared environment variable', line: i + 1, column: 9, severity: 'error' });
      });
      return { diagnostics };
    }
  };
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any() });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'on' ? () => () => {} : key === 'platform' ? 'darwin' : key === 'then' ? undefined : any()) });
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
        name: 'endpoint-tester',
        enforce: 'pre',
        // The stylesheets go into the page in the app's order instead.
        resolveId: (id) => (id === '\0entry' ? id : id.endsWith('.css') ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the endpoints panel did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the API endpoint tester and Add endpoint (#3044)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  /** `before`: script run before the page's own, to set up the bridge. */
  async function openPanel(before?: string) {
    const context = await browser.newContext({ viewport: { width: 900, height: 1400 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    if (before) await page.addInitScript(before);
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.ep-list').waitFor();
  }

  const endpoint = (route: string) => page.getByRole('button', { name: new RegExp(route.replace(/\//g, '\\/')) });
  /** Open an endpoint from the list and wait until its file shows in the editor. */
  async function choose(route: string) {
    await endpoint(route).click();
    await page.locator('.ep-editor-file', { hasText: `src/routes${route}/+server.ts` }).waitFor();
  }
  const method = () => page.getByRole('combobox', { name: 'Method' });
  const path = () => page.getByRole('textbox', { name: 'Address and query' });
  const headers = () => page.locator('.ep-headers-text');
  const body = () => page.locator('.ep-body-text');

  it('gives Headers and Body room for several lines', async () => {
    await openPanel();
    await choose('/api/book');
    await method().selectOption('POST');
    await body().waitFor();
    for (const field of ['.ep-headers-text', '.ep-body-text']) {
      const style = (await page.evaluate(
        `(() => { const el = document.querySelector('${field}'); return { height: el.getBoundingClientRect().height, paddingTop: parseFloat(getComputedStyle(el).paddingTop) }; })()`
      )) as { height: number; paddingTop: number };
      // A single-line input is 30px with no padding above the text; a multi-line field is taller and padded.
      expect(style.height).toBeGreaterThanOrEqual(64);
      expect(style.paddingTop).toBeGreaterThan(0);
    }
    // Several lines of JSON grow the Body field rather than hiding behind a scrollbar.
    const before = (await body().boundingBox())!.height;
    await body().fill(JSON.stringify({ name: 'Ada', date: '2026-12-02', guests: 2, notes: 'window seat' }, null, 2));
    await expect.poll(async () => (await body().boundingBox())!.height).toBeGreaterThan(before);
  });

  it('switches Method to a handler the chosen endpoint exports', async () => {
    await openPanel();
    await choose('/api/book');
    expect(await method().inputValue()).toBe('POST');
    expect(await body().count()).toBe(1);
    await choose('/api/pricing-quote');
    expect(await method().inputValue()).toBe('GET');
    expect(await body().count()).toBe(0);
  });

  it('keeps an address typed while the chosen endpoint is still loading', async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    await page.evaluate("window.__hold('read')");
    await endpoint('/api/book').click();
    await expect.poll(() => page.evaluate('window.__reads.length')).toBe(2);
    // The tester moves to the endpoint chosen at once, while the editor still holds the one open.
    await expect.poll(() => path().inputValue()).toBe('/api/book');
    expect(await page.locator('.ep-editor-file').innerText()).toBe('src/routes/api/pricing-quote/+server.ts');
    expect(await page.locator('.ep-editor .code-frame').getAttribute('aria-busy')).toBe('true');
    await path().fill('/api/book?when=today');
    await method().selectOption('PATCH');
    await headers().fill('content-type: application/json\nx-guest: ada');
    await body().fill('{ "guests": 2 }');
    await page.evaluate('window.__release()');
    await page.locator('.ep-editor-file', { hasText: 'src/routes/api/book/+server.ts' }).waitFor();
    expect(await path().inputValue()).toBe('/api/book?when=today');
    expect(await method().inputValue()).toBe('PATCH');
    expect(await headers().inputValue()).toBe('content-type: application/json\nx-guest: ada');
    expect(await body().inputValue()).toBe('{ "guests": 2 }');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect
      .poll(() => page.evaluate('window.__sent'))
      .toEqual([
        {
          method: 'PATCH',
          path: '/api/book?when=today',
          headers: [
            ['content-type', 'application/json'],
            ['x-guest', 'ada']
          ],
          body: '{ "guests": 2 }'
        }
      ]);
  });

  it("keeps each endpoint's method, address, headers and body when switching between them", async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    await path().fill('/api/pricing-quote?q=chairs');
    await headers().fill('accept: text/plain');
    await choose('/api/book');
    expect(await path().inputValue()).toBe('/api/book');
    expect(await headers().inputValue()).toBe('content-type: application/json');
    await method().selectOption('PUT');
    await body().fill('{ "guests": 2 }');
    await choose('/api/pricing-quote');
    expect(await method().inputValue()).toBe('GET');
    expect(await path().inputValue()).toBe('/api/pricing-quote?q=chairs');
    expect(await headers().inputValue()).toBe('accept: text/plain');
    await choose('/api/book');
    // PUT is the author's own choice for it, kept though the endpoint exports no PUT handler.
    expect(await method().inputValue()).toBe('PUT');
    expect(await body().inputValue()).toBe('{ "guests": 2 }');
    expect(await headers().inputValue()).toBe('content-type: application/json');
  });

  it('goes back to the endpoint open when the one chosen cannot be read', async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    await path().fill('/api/pricing-quote?q=chairs');
    await page.evaluate("window.__unreadable = 'src/routes/api/book/+server.ts'; window.__hold('read')");
    await endpoint('/api/book').click();
    await expect.poll(() => path().inputValue()).toBe('/api/book');
    await body().fill('{ "guests": 2 }');
    await page.evaluate('window.__release()');
    await page.locator('[role=alert]', { hasText: 'could not be read' }).waitFor();
    expect(await path().inputValue()).toBe('/api/pricing-quote?q=chairs');
    expect(await method().inputValue()).toBe('GET');
    expect(await page.locator('.ep-editor-file').innerText()).toBe('src/routes/api/pricing-quote/+server.ts');
    // Tried again once it can be read: what was typed for it waited.
    await page.evaluate('window.__unreadable = null');
    await choose('/api/book');
    expect(await body().inputValue()).toBe('{ "guests": 2 }');
  });

  it('goes back to the endpoint open, not one still loading, when a later choice cannot be read', async () => {
    await openPanel();
    await page.evaluate(
      "window.__endpoints = [...window.__endpoints, { file: 'src/routes/api/stock/+server.ts', route: '/api/stock', methods: ['GET'], language: 'ts' }]"
    );
    await page.getByRole('button', { name: 'Refresh list' }).click();
    await choose('/api/pricing-quote');
    await page.evaluate("window.__unreadable = 'src/routes/api/stock/+server.ts'; window.__hold('read')");
    // Book is still loading when Stock is chosen, and Stock can't be read.
    await endpoint('/api/book').click();
    await expect.poll(() => path().inputValue()).toBe('/api/book');
    await endpoint('/api/stock').click();
    await page.locator('[role=alert]', { hasText: 'could not be read' }).waitFor();
    expect(await path().inputValue()).toBe('/api/pricing-quote');
    // Book's read, answered late, is dropped: the editor and the tester stay with the endpoint open.
    await page.evaluate('window.__release()');
    await page.getByRole('button', { name: 'Refresh list' }).click();
    expect(await page.locator('.ep-editor-file').innerText()).toBe('src/routes/api/pricing-quote/+server.ts');
    expect(await path().inputValue()).toBe('/api/pricing-quote');
  });

  it('moves the tester off an endpoint once it is deleted, before the list is read again', async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    await page.evaluate("window.__hold('list')");
    await page.getByRole('button', { name: 'Delete src/routes/api/pricing-quote/+server.ts' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete endpoint' }).click();
    await expect.poll(() => endpoint('/api/pricing-quote').count()).toBe(0);
    expect(await path().inputValue()).toBe('/api/book');
    expect(await method().inputValue()).toBe('POST');
    await page.evaluate('window.__release()');
  });

  it("checks the method again when the endpoint's handlers change, keeping what was typed", async () => {
    await openPanel();
    // Each handler its own badge: read as one line.
    const handlersOf = (route: string) =>
      endpoint(route)
        .locator('.ep-methods')
        .innerText()
        .then((t) => t.split(/\s+/).join(' '));
    const bookHandlers = () => handlersOf('/api/book');
    /** The endpoints' handlers changed on disk (as by a save), then the list read again. */
    const handlersNow = async (book: string[], quote: string[]) => {
      await page.evaluate(
        `window.__endpoints = window.__endpoints.map((e) => ({ ...e, methods: e.route === '/api/book' ? ${JSON.stringify(book)} : ${JSON.stringify(quote)} }))`
      );
      await page.getByRole('button', { name: 'Refresh list' }).click();
      // Pricing quote's row changes each time, so its text shows the list was read again.
      await expect.poll(() => handlersOf('/api/pricing-quote')).toBe(quote.join(' '));
    };
    await choose('/api/book');
    await path().fill('/api/book?when=today');
    expect(await method().inputValue()).toBe('POST');
    // The same handlers read again leave a method chosen without one as it is.
    await method().selectOption('OPTIONS');
    expect(await method().inputValue()).toBe('OPTIONS');
    await handlersNow(['POST'], ['GET', 'HEAD']);
    expect(await method().inputValue()).toBe('OPTIONS');
    // Its handler now PUT only: the tester follows.
    await handlersNow(['PUT'], ['GET']);
    expect(await bookHandlers()).toBe('PUT');
    expect(await method().inputValue()).toBe('PUT');
    expect(await path().inputValue()).toBe('/api/book?when=today');
    // GET added beside PUT: PUT still answers, so it stays, though nothing was typed since it was picked.
    await handlersNow(['GET', 'PUT'], ['GET', 'HEAD']);
    expect(await method().inputValue()).toBe('PUT');
    await body().fill('{ "guests": 2 }');
    // A fallback handler answers every method, so the one chosen stays.
    await method().selectOption('DELETE');
    expect(await method().inputValue()).toBe('DELETE');
    await handlersNow(['PUT', 'fallback'], ['GET']);
    expect(await bookHandlers()).toBe('PUT fallback');
    expect(await method().inputValue()).toBe('DELETE');
  });

  it('holds Add endpoint busy until the new endpoint is made and open', async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    await page.getByRole('button', { name: 'New endpoint' }).click();
    const route = page.locator('#ep-new-route');
    await route.fill('/api/contact');
    await page.evaluate("window.__hold('create')");
    // Submitted twice at once (a double Enter): only one is made.
    await page.evaluate("(() => { const f = document.querySelector('form.ep-new'); f.requestSubmit(); f.requestSubmit(); })()");
    const adding = page.getByRole('button', { name: 'Adding…' });
    await adding.waitFor();
    await expect.poll(() => page.evaluate('window.__created')).toBe(1);
    expect(await adding.isDisabled()).toBe(true);
    expect(await route.isDisabled()).toBe(true);
    expect(await page.getByRole('combobox', { name: 'Language' }).isDisabled()).toBe(true);
    expect(await page.locator('form.ep-new').getAttribute('aria-busy')).toBe('true');
    expect(await page.locator('.ep-saved').innerText()).toContain('Making /api/contact');
    // The list and the endpoint open wait for it.
    expect(await endpoint('/api/book').isDisabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Delete src/routes/api/pricing-quote/+server.ts' }).isDisabled()).toBe(true);
    expect(await page.locator('.ep-editor .code-frame').getAttribute('aria-busy')).toBe('true');
    // Submitting again while it is made sends nothing more.
    await page.evaluate("document.querySelector('form.ep-new').requestSubmit()");
    expect(await page.evaluate('window.__created')).toBe(1);
    // Made before the list is read again: it opens, and the tester moves to it, at once.
    await page.evaluate("window.__hold('list')");
    await page.evaluate('window.__release()');
    await page.locator('.ep-editor-file', { hasText: 'src/routes/api/contact/+server.ts' }).waitFor();
    expect(await path().inputValue()).toBe('/api/contact');
    // Made, the form closes, its work done, and focus goes on to the new endpoint's code.
    await expect.poll(() => page.evaluate("document.activeElement?.classList.contains('cm-content')")).toBe(true);
    expect(await page.locator('form.ep-new').count()).toBe(0);
    await page.evaluate('window.__release()');
    expect(await page.getByRole('button', { name: 'New endpoint' }).isDisabled()).toBe(false);
    expect(await page.evaluate('window.__created')).toBe(1);
  });

  it('makes an endpoint at an address with a parameter, and asks for a value in its place to test it (#3040)', async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    await page.getByRole('button', { name: 'New endpoint' }).click();
    await page.locator('#ep-new-route').fill('appointments/[id]');
    await page.getByRole('button', { name: 'Add endpoint' }).click();
    await page.locator('.ep-editor-file', { hasText: 'src/routes/api/appointments/[id]/+server.ts' }).waitFor();
    expect(await path().inputValue()).toBe('/api/appointments/[id]');
    const hint = page.locator('.ep-path-hint');
    expect(await hint.innerText()).toBe('Replace each part in brackets with a value to test, as /api/appointments/42.');
    expect(await path().getAttribute('aria-describedby')).toBe(await hint.getAttribute('id'));
    await path().fill('/api/appointments/42?full=[yes]');
    expect(await hint.count()).toBe(0);
    await page.getByRole('button', { name: 'Send' }).click();
    await expect.poll(() => page.evaluate('window.__sent.at(-1)?.path')).toBe('/api/appointments/42?full=[yes]');
    // Brackets that are not a parameter are refused before anything is made.
    await page.getByRole('button', { name: 'New endpoint' }).click();
    await page.locator('#ep-new-route').fill('/api/[id');
    await page.getByRole('button', { name: 'Add endpoint' }).click();
    expect(await page.locator('form.ep-new').innerText()).toContain('a parameter is a whole part in brackets');
    expect(await page.evaluate('window.__created')).toBe(1);
  });

  it('marks syntax errors and undeclared $app/env/private imports as the endpoint is typed, and clears them once fixed (#3050)', async () => {
    await openPanel();
    await choose('/api/pricing-quote');
    const editor = page.locator('.ep-editor .cm-content');
    const marks = page.locator('.ep-editor .cm-lintRange-error');
    const strip = page.locator('.ep-editor .code-status');
    await expect.poll(() => strip.innerText()).toContain('No problems');
    // Checked against the project's declared names, as a TypeScript endpoint.
    expect(await page.evaluate('window.__checked.at(-1)')).toEqual({ language: 'ts', declared: [] });

    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type('\nconst x = BROKEN');
    await expect.poll(() => marks.count()).toBe(1);
    // Underlined where the check says, on the token itself.
    expect(await marks.first().innerText()).toBe('BROKEN');
    await expect.poll(() => strip.innerText()).toMatch(/1 error[\s\S]*Line 3[\s\S]*Unexpected token/);
    expect(await page.locator('.ep-editor .cm-gutter-lint .cm-lint-marker-error').count()).toBe(1);
    // Fixed: the mark goes as soon as the check reports.
    for (let i = 0; i < 'BROKEN'.length; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('1;');
    await expect.poll(() => marks.count()).toBe(0);
    await expect.poll(() => strip.innerText()).toContain('No problems');

    // An import of a variable the project does not declare is marked, naming it.
    await page.keyboard.type("\nimport { SEARCH_KEY } from '$app/env/private';");
    await expect.poll(() => marks.count()).toBe(1);
    expect(await marks.first().innerText()).toBe('SEARCH_KEY');
    await expect.poll(() => strip.innerText()).toContain('SEARCH_KEY is not a declared environment variable');
    // Declaring it clears the mark without another keystroke in the editor.
    await page.getByRole('textbox', { name: 'Variable name' }).fill('SEARCH_KEY');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await expect.poll(() => marks.count()).toBe(0);
    await expect.poll(() => strip.innerText()).toContain('No problems');
    expect(await page.evaluate('window.__checked.at(-1)')).toEqual({ language: 'ts', declared: ['SEARCH_KEY'] });
  });

  it('keeps public variables apart from private ones, saying a public value goes to every visitor before it is saved (#3041)', async () => {
    await openPanel("window.__declared = ['SEARCH_KEY']");
    const note = page.getByTestId('ep-var-public-note');
    await page.getByRole('textbox', { name: 'Variable name' }).fill('PUBLIC_MAP_KEY');
    await note.waitFor();
    expect(await note.innerText()).toContain('PUBLIC_MAP_KEY is public: its value is sent to every visitor’s browser');
    // Read with the value it would be given, which a screen reader reaches next.
    const valueField = page.getByRole('textbox', { name: 'Value (optional)' });
    const noteId = await note.getAttribute('id');
    expect(noteId).toBeTruthy();
    expect(await valueField.getAttribute('aria-describedby')).toBe(noteId);
    // Not for a private name, nor for one a public variable can't take.
    for (const typed of ['MAP_KEY', 'public_map_key']) {
      await page.getByRole('textbox', { name: 'Variable name' }).fill(typed);
      expect(await note.count(), typed).toBe(0);
      expect(await valueField.getAttribute('aria-describedby'), typed).toBeNull();
    }
    await page.getByRole('textbox', { name: 'Variable name' }).fill('PUBLIC_MAP_KEY');
    await page.getByRole('button', { name: 'Add variable' }).click();
    const publicVars = page.getByRole('list', { name: 'Public environment variables' });
    await publicVars.locator('.ep-var-name', { hasText: 'PUBLIC_MAP_KEY' }).waitFor();
    const privateVars = page.getByRole('list', { name: 'Private environment variables' });
    expect(await privateVars.locator('.ep-var-name').allInnerTexts()).toEqual(['SEARCH_KEY']);
    expect(await publicVars.locator('.ep-var-name').allInnerTexts()).toEqual(['PUBLIC_MAP_KEY']);
    expect(await page.getByTestId('ep-vars-public').innerText()).toContain('sent to every visitor’s browser');
    // The intro says how each is read.
    const intro = await page.locator('.ep-env .ep-intro').innerText();
    expect(intro).toContain("from '$app/env/private'");
    expect(intro).toContain("from '$app/env/public'");
  });

  it('says a typed name is public only once the panel is known to declare it, never while who does is still read (#3041)', async () => {
    await openPanel("window.__declared = ['SEARCH_KEY']; window.__holdEnv = true");
    await expect.poll(() => page.evaluate('typeof window.__releaseEnv')).toBe('function');
    await page.getByRole('textbox', { name: 'Variable name' }).fill('PUBLIC_MAP_KEY');
    await page.waitForTimeout(100);
    const valueField = page.getByLabel('Value (optional)');
    expect(await page.getByTestId('ep-var-public-note').count()).toBe(0);
    expect(await valueField.getAttribute('aria-describedby')).toBeNull();
    await page.evaluate('window.__releaseEnv()');
    await page.getByTestId('ep-var-public-note').waitFor();
    expect(await valueField.getAttribute('aria-describedby')).toBe(await page.getByTestId('ep-var-public-note').getAttribute('id'));
  });

  it('lists a project’s own declarations as one, since its src/env.js says which are public, whatever their names (#3041)', async () => {
    await openPanel("window.__declared = ['SEARCH_KEY', 'PUBLIC_MAP_KEY']; window.__declarations = 'own'");
    const all = page.getByRole('list', { name: 'Variables environment variables' });
    await all.locator('.ep-var-name', { hasText: 'PUBLIC_MAP_KEY' }).waitFor();
    expect(await all.locator('.ep-var-name').allInnerTexts()).toEqual(['SEARCH_KEY', 'PUBLIC_MAP_KEY']);
    // Neither is promised to stay private, or said to be public, by its name alone.
    expect(await page.getByTestId('ep-vars-private').count()).toBe(0);
    expect(await page.getByTestId('ep-vars-public').count()).toBe(0);
    expect(await page.getByTestId('ep-vars-own').innerText()).toContain('your project’s declarations say which are public');
    expect(await page.locator('.ep-env .ep-note[role="note"]').first().innerText()).toContain(
      'has the values of those named PUBLIC_… built in'
    );
    await page.getByRole('textbox', { name: 'Variable name' }).fill('PUBLIC_FEED_URL');
    await page.waitForTimeout(100);
    expect(await page.getByTestId('ep-var-public-note').count()).toBe(0);
  });

  it('leaves imports to a project that declares its variables itself (#3050)', async () => {
    await openPanel("window.__declarations = 'own'");
    await choose('/api/pricing-quote');
    await expect.poll(() => page.evaluate('window.__checked.length')).toBeGreaterThan(0);
    expect(await page.evaluate('window.__checked.at(-1)')).toEqual({ language: 'ts', declared: null });
  });

  it('keeps the marks a newer check found when an older one reports late on the same text (#3050)', async () => {
    await openPanel("window.__declared = ['SEARCH_KEY']");
    await choose('/api/pricing-quote');
    const marks = page.locator('.ep-editor .cm-lintRange-error');
    const strip = page.locator('.ep-editor .code-status');
    await page.locator('.ep-editor .cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type("import { SEARCH_KEY } from '$app/env/private';");
    await expect.poll(() => strip.innerText()).toContain('No problems');
    // A check of the text as it stands is held, as a slow one would be, while the variable is removed.
    const before = (await page.evaluate('window.__checked.length')) as number;
    await page.evaluate('window.__holdCheck = true');
    await page.keyboard.type(' ');
    await expect.poll(() => page.evaluate('window.__checked.length')).toBe(before + 1);
    await page.getByRole('button', { name: 'Remove SEARCH_KEY' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    // The check for the names as they are now marks the import.
    await expect.poll(() => marks.count()).toBe(1);
    await expect.poll(() => strip.innerText()).toContain('SEARCH_KEY is not a declared environment variable');
    // The held check, for the names as they were, reports last: the mark stays.
    await page.evaluate('window.__releaseCheck()');
    await page.waitForTimeout(300);
    expect(await marks.count()).toBe(1);
    expect(await strip.innerText()).toContain('SEARCH_KEY is not a declared environment variable');
  });

  it('keeps a variable declared while the first read of the environment is still under way (#3050)', async () => {
    await openPanel('window.__holdEnv = true');
    await choose('/api/pricing-quote');
    const marks = page.locator('.ep-editor .cm-lintRange-error');
    await page.locator('.ep-editor .cm-content').click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type("import { SEARCH_KEY } from '$app/env/private';");
    await page.getByRole('textbox', { name: 'Variable name' }).fill('SEARCH_KEY');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await page.locator('.ep-var-name', { hasText: 'SEARCH_KEY' }).waitFor();
    // The first read answers last, with the names as they were before: it is dropped.
    await page.evaluate('window.__releaseEnv()');
    await page.waitForTimeout(800);
    expect(await page.locator('.ep-var-name', { hasText: 'SEARCH_KEY' }).count()).toBe(1);
    expect(await marks.count()).toBe(0);
  });

  it('reads the variables again when they were changed in the code workspace, and not for its own changes (#3056)', async () => {
    await openPanel();
    await page.locator('.ep-env').waitFor();
    // Declared from the code workspace's copy, which tells the others.
    await page.evaluate(
      `window.__declared = [...window.__declared, 'FROM_WORKSPACE']; window.dispatchEvent(new CustomEvent('siteorigin:endpoint-env-changed', { detail: 'another-copy' }))`
    );
    await page.locator('.ep-var-name', { hasText: 'FROM_WORKSPACE' }).waitFor();
  });
});
