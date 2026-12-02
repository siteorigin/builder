/**
 * One credential for an external source and the site's endpoints (#3045), in a real browser: Connect external source
 * offers the endpoint variables a secret can share the value of, says which one it shares and why it cannot sign in
 * with it, asks before a value saved for it is forgotten, and keeps a new value write-only; the Endpoints panel gives a
 * variable a source secret's value without it being typed, says which secrets share each variable, and warns before
 * clearing or removing one a source signs in with. No value is ever in the page.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';
// Read through fs below; imported too, so a change to either selects this test (`vitest --changed`).
import '../../src/renderer/src/panels/EndpointsPanel.css?raw';
import '../../src/renderer/src/panels/SourceDialog.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://credential-bridge.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
/** The app's own stylesheets, in its cascade order. */
const CSS = ['@layer tokens, reset, base, primitives, layout, components;', ...['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/SiteStyles.css', 'panels/SourceModal.css', 'panels/SourceDialog.css', 'panels/EndpointsPanel.css'].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))].join('\n');

/** `window.__mount` is 'source' for Connect external source, with a draft naming the secret cms-token, or 'endpoints'. */
const ENTRY = [
  "import { createElement as h, Fragment } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { EndpointsPanel } from ${renderer('panels/EndpointsPanel')};`,
  `import { Section } from ${renderer('components/ui')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', runtime: { state: 'ready', url: 'http://127.0.0.1:1' }, snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "const draft = { sourceId: 'team', name: 'Team API', adapter: 'rest', collectionId: 'team', config: { url: 'https://api.example/team', headers: { Authorization: 'Bearer ${secret:cms-token}' } } };",
  "const shown = window.__mount === 'source' ? h(SourceDialog, { collectionId: 'team', draft, onClose: () => undefined }) : h('aside', { className: 'dock', style: { width: 360, height: 1400 } }, h('div', { className: 'dock-panel' }, h('div', { className: 'panel-body ss' }, h(Section, { title: 'API endpoints' }, h(EndpointsPanel)))));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Fragment, null, shown, h(ConfirmHost))));"
].join('\n');

/**
 * The preload bridge: the secrets saved (`__names`), the links and the variables they may share (`__links`), and the
 * endpoints' environment (`__env`), each changed as the main process would; every call that changes one is kept in
 * `__calls`. Every other call answers nothing.
 */
const BRIDGE = `
  window.__calls = [];
  window.__names ??= [];
  window.__links ??= { links: [], variables: null };
  const any = () => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any()),
    apply: () => Promise.resolve(undefined)
  });
  const answers = {
    sourceSecretNames: async () => window.__names,
    sourceSecretLinks: async () => window.__links,
    setSourceSecret: async (...args) => (window.__calls.push(['setSourceSecret', ...args]), { ok: true }),
    linkSourceSecret: async (name, env, opening) => {
      window.__calls.push(['linkSourceSecret', name, env, opening]);
      const others = window.__links.links.filter((l) => l.name !== name);
      window.__links = { ...window.__links, links: env === null ? others : [...others, { name, env, problem: null }] };
      window.__names = [...new Set([...window.__names, name])];
      return { ok: true };
    },
    listEndpoints: async () => ({ ok: true, endpoints: [] }),
    endpointEnvironment: async () => ({ ok: true, environment: window.__env }),
    changeEndpointVariable: async (change) => (window.__calls.push(['changeEndpointVariable', change]), { ok: true, environment: window.__env })
  };
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any() });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'on' ? () => () => {} : key === 'platform' ? 'darwin' : key === 'then' ? undefined : any()) });
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'credential-bridge',
        enforce: 'pre',
        // The stylesheets go into the page in the app's order instead.
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the panels did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('one credential for a source and the endpoints (#3045)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const state = run(createStarterState('blank', 'Test Studio', false), { type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured' });
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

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

  /** Show `mount` with the bridge's starting answers. */
  async function open(mount: 'source' | 'endpoints', start: { names?: string[]; links?: unknown; env?: unknown }) {
    const context = await browser.newContext({ viewport: { width: 900, height: 1400 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const before = `window.__mount=${json(mount)};window.__project=${json(state)};window.__names=${json(start.names ?? [])};window.__links=${json(start.links ?? { links: [], variables: null })};window.__env=${json(start.env ?? null)};`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body><div id="root"></div><script>${before}${BRIDGE}</script><script src="/app.js"></script></body>` })
    );
    await page.goto(`${SITE}/`);
  }
  const calls = () => page.evaluate(() => (globalThis as unknown as { __calls: unknown[] }).__calls);
  const secret = () => page.locator('.sd-secret');
  /** The question asked before a change, by its title. */
  const confirm = (title: string) => page.getByRole('dialog', { name: title });

  it('shares an endpoint variable’s value with a secret, and changes or keeps it apart from there, never showing a value', async () => {
    await open('source', { links: { links: [], variables: ['OTHER_KEY', 'CMS_TOKEN'] } });
    await secret().waitFor();
    expect(await secret().locator('.badge').textContent()).toBe('Not saved yet');
    // The variable named as the secret is when the sources sync outside the app is offered first.
    const picker = page.getByLabel('Or share the value of the endpoint variable');
    expect(await picker.inputValue()).toBe('CMS_TOKEN');
    // Nothing saved for it to forget: linked at once.
    await secret().getByRole('button', { name: 'Use its value' }).click();
    await expect.poll(() => secret().locator('.badge').textContent()).toBe('Shares CMS_TOKEN’s value');
    expect(await calls()).toEqual([['linkSourceSecret', 'cms-token', 'CMS_TOKEN', 'w1']]);
    const value = page.getByLabel('Value of the secret cms-token');
    expect(await value.getAttribute('type')).toBe('password');
    expect(await value.getAttribute('placeholder')).toBe('A new value changes CMS_TOKEN for the endpoints too');
    expect(await picker.count()).toBe(0);
    // A new value is the variable's: sent once, and gone from the page once it is kept.
    await value.fill('tok-rotated-value');
    await secret().getByRole('button', { name: 'Change shared value' }).click();
    await expect.poll(() => value.inputValue()).toBe('');
    expect((await calls())[1]).toEqual(['setSourceSecret', 'cms-token', 'tok-rotated-value', 'w1']);
    expect(await page.content()).not.toContain('tok-rotated-value');
    await secret().getByRole('button', { name: 'Keep a separate copy' }).click();
    await expect.poll(() => secret().locator('.badge').textContent()).toBe('Saved for this folder');
    expect((await calls())[2]).toEqual(['linkSourceSecret', 'cms-token', null, 'w1']);
  });

  it('asks before a value saved for a secret is forgotten for a variable’s', async () => {
    await open('source', { names: ['cms-token'], links: { links: [], variables: ['CMS_TOKEN'] } });
    await secret().waitFor();
    const asked = confirm('Use CMS_TOKEN for cms-token?');
    await secret().getByRole('button', { name: 'Use its value' }).click();
    await asked.waitFor();
    expect(await asked.textContent()).toContain('the value saved for it here is forgotten');
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => asked.count()).toBe(0);
    expect(await calls()).toEqual([]);
    await secret().getByRole('button', { name: 'Use its value' }).click();
    await asked.getByRole('button', { name: 'Use CMS_TOKEN' }).click();
    await expect.poll(() => secret().locator('.badge').textContent()).toBe('Shares CMS_TOKEN’s value');
    expect(await calls()).toEqual([['linkSourceSecret', 'cms-token', 'CMS_TOKEN', 'w1']]);
  });

  it('says why a shared variable cannot be signed in with, and leaves its value to the Endpoints panel without Developer mode', async () => {
    const problem = 'The secret "cms-token" takes its value from the endpoint variable CMS_TOKEN, which has no value on this computer. Set it in the Endpoints panel.';
    await open('source', { links: { links: [{ name: 'cms-token', env: 'CMS_TOKEN', problem }], variables: null } });
    await secret().waitFor();
    expect(await secret().locator('.badge').textContent()).toBe('CMS_TOKEN can’t be used');
    expect(await secret().getByRole('note').textContent()).toBe(problem);
    expect(await page.getByLabel('Value of the secret cms-token').isDisabled()).toBe(true);
    expect(await secret().textContent()).toContain('CMS_TOKEN’s value is changed in the Endpoints panel, with Developer mode on.');
    // Kept apart, it no longer depends on the variable: allowed without Developer mode.
    expect(await secret().getByRole('button', { name: 'Keep a separate copy' }).isEnabled()).toBe(true);
  });

  it('gives a variable a source secret’s value, and says which secrets each variable signs in', async () => {
    await open('endpoints', {
      env: {
        variables: [{ name: 'SEARCH_KEY', local: true, declared: true }],
        declarations: 'managed',
        sourceSecrets: {
          own: ['cms-token'],
          linked: [
            { name: 'api-key', env: 'SEARCH_KEY' },
            { name: 'old-key', env: 'OLD_TOKEN' }
          ]
        }
      }
    });
    const row = page.locator('.ep-var', { hasText: 'SEARCH_KEY' });
    await row.waitFor();
    expect(await row.textContent()).toContain('Shared with source secret api-key');
    // A link to a variable no longer here is said, not left to fail the next sync.
    expect(await page.getByRole('note').filter({ hasText: 'old-key' }).textContent()).toContain('shares the value of OLD_TOKEN, which this project no longer has');
    // Added with a saved secret's value: named for it unless named otherwise, with no value typed.
    await page.getByLabel('Where its value comes from').selectOption('cms-token');
    expect(await page.getByLabel('Value on this computer (optional)').count()).toBe(0);
    expect(await page.getByLabel('Variable name').getAttribute('placeholder')).toBe('CMS_TOKEN');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await expect.poll(calls).toEqual([['changeEndpointVariable', { name: 'CMS_TOKEN', declare: true, fromSourceSecret: 'cms-token' }]]);
    // An existing variable's value from a saved secret.
    await row.getByRole('button', { name: 'Change value' }).click();
    expect(await row.textContent()).toContain('api-key signs in with this value too');
    await row.getByLabel('Where SEARCH_KEY’s value comes from').selectOption('cms-token');
    expect(await row.getByLabel('Value of SEARCH_KEY').count()).toBe(0);
    await row.getByRole('button', { name: 'Save value' }).click();
    await expect.poll(async () => (await calls()).length).toBe(2);
    expect((await calls())[1]).toEqual(['changeEndpointVariable', { name: 'SEARCH_KEY', fromSourceSecret: 'cms-token' }]);
    // Clearing a value a source signs in with is asked first, naming it.
    const clearing = confirm('Clear SEARCH_KEY’s value?');
    await row.getByRole('button', { name: 'Clear value' }).click();
    await clearing.waitFor();
    expect(await clearing.textContent()).toContain('The source secret api-key signs in with its value: its source can’t sync until SEARCH_KEY has a value again.');
    await clearing.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => clearing.count()).toBe(0);
    expect(await calls()).toHaveLength(2);
    const removing = confirm('Remove SEARCH_KEY?');
    await row.getByRole('button', { name: 'Remove SEARCH_KEY' }).click();
    expect(await removing.textContent()).toContain('The source secret api-key signs in with its value');
    await removing.getByRole('button', { name: 'Remove' }).click();
    await expect.poll(async () => (await calls()).length).toBe(3);
    expect((await calls())[2]).toEqual(['changeEndpointVariable', { name: 'SEARCH_KEY', declare: false, value: null }]);
  });
});
