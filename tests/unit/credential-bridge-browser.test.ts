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
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://credential-bridge.test';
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
    'panels/SourceDialog.css',
    'panels/EndpointsPanel.css'
  ].map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
].join('\n');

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
    sourceSecretLinks: async () => (window.__failLinks > 0 && (window.__failLinks--, (() => { throw new Error('userData/source-secrets.json is damaged.'); })()), window.__holdLinks && (window.__holdLinks = false, await new Promise((done) => { window.__releaseLinks = done; })), window.__links),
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
    changeEndpointVariable: async (change, opening) => (window.__calls.push(['changeEndpointVariable', change, opening]), { ok: true, environment: window.__env })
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
        name: 'credential-bridge',
        enforce: 'pre',
        // The stylesheets go into the page in the app's order instead.
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
  const state = run(createStarterState('blank', 'Test Studio', false), {
    type: 'collection.create',
    collectionId: 'team',
    name: 'Team',
    kind: 'structured'
  });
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
  async function open(
    mount: 'source' | 'endpoints',
    start: { names?: string[]; links?: unknown; env?: unknown; holdLinks?: boolean; failLinks?: number }
  ) {
    const context = await browser.newContext({ viewport: { width: 900, height: 1400 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const before = `window.__mount=${json(mount)};window.__project=${json(state)};window.__names=${json(start.names ?? [])};window.__links=${json(start.links ?? { links: [], variables: null })};window.__env=${json(start.env ?? null)};window.__holdLinks=${json(!!start.holdLinks)};window.__failLinks=${json(start.failLinks ?? 0)};`;
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body><div id="root"></div><script>${before}${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
  }
  const calls = () => page.evaluate(() => (globalThis as unknown as { __calls: unknown[] }).__calls);
  const secret = () => page.locator('.sd-secret');
  /** The question asked before a change, by its title. */
  const confirm = (title: string) => page.getByRole('dialog', { name: title });

  it('shares an endpoint variable’s value with a secret, and changes or keeps it apart from there, never showing a value', async () => {
    // Another secret is saved, this one is not: nothing of this one's is forgotten, so nothing is asked.
    await open('source', { names: ['other'], links: { links: [], variables: ['OTHER_KEY', 'CMS_TOKEN'] }, holdLinks: true });
    await secret().waitFor();
    expect(await secret().locator('.badge').textContent()).toBe('Not saved yet');
    // Until what it shares is known, nothing can be typed or sent: a new value for a shared secret is the variable's.
    expect(await page.getByLabel('Value of the secret cms-token').isDisabled()).toBe(true);
    await page.evaluate(() => (globalThis as unknown as { __releaseLinks: () => void }).__releaseLinks());
    await expect.poll(() => page.getByLabel('Value of the secret cms-token').isEnabled()).toBe(true);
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

  it('changes no secret while what it shares cannot be read, and reads it again when asked', async () => {
    await open('source', {
      links: { links: [{ name: 'cms-token', env: 'CMS_TOKEN', problem: null }], variables: ['CMS_TOKEN'] },
      failLinks: 2
    });
    await secret().waitFor();
    const failed = page.getByRole('alert').filter({ hasText: 'The saved secrets could not be read' });
    await failed.waitFor();
    expect(await failed.textContent()).toContain('userData/source-secrets.json is damaged.');
    expect(await page.getByLabel('Value of the secret cms-token').isDisabled()).toBe(true);
    expect(await secret().getByRole('button', { name: 'Keep on this computer' }).isDisabled()).toBe(true);
    // Failing again keeps it so; a read that succeeds shows the link and lets the shared value be changed.
    await failed.getByRole('button', { name: 'Read them again' }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __failLinks: number }).__failLinks)).toBe(0);
    expect(await page.getByLabel('Value of the secret cms-token').isDisabled()).toBe(true);
    await failed.getByRole('button', { name: 'Read them again' }).click();
    await expect.poll(() => failed.count()).toBe(0);
    await expect.poll(() => page.getByLabel('Value of the secret cms-token').isEnabled()).toBe(true);
    expect(await secret().locator('.badge').textContent()).toBe('Shares CMS_TOKEN’s value');
    expect(await calls()).toEqual([]);
  });

  it('asks before a value saved for a secret is forgotten for a variable’s', async () => {
    await open('source', { names: ['cms-token'], links: { links: [], variables: ['CMS_TOKEN', 'OTHER_KEY'] } });
    await secret().waitFor();
    // The one picked, not the one offered first.
    await page.getByLabel('Or share the value of the endpoint variable').selectOption('OTHER_KEY');
    const asked = confirm('Use OTHER_KEY for cms-token?');
    await secret().getByRole('button', { name: 'Use its value' }).click();
    await asked.waitFor();
    expect(await asked.textContent()).toContain('the value saved for it here is forgotten');
    expect(await asked.textContent()).toContain('Changing OTHER_KEY in the Endpoints panel changes what this source signs in with too.');
    await asked.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => asked.count()).toBe(0);
    expect(await calls()).toEqual([]);
    await secret().getByRole('button', { name: 'Use its value' }).click();
    await asked.getByRole('button', { name: 'Use OTHER_KEY' }).click();
    await expect.poll(() => secret().locator('.badge').textContent()).toBe('Shares OTHER_KEY’s value');
    expect(await calls()).toEqual([['linkSourceSecret', 'cms-token', 'OTHER_KEY', 'w1']]);
  });

  it('says why a shared variable cannot be signed in with, and leaves its value to the Endpoints panel without Developer mode', async () => {
    const problem =
      'The secret "cms-token" takes its value from the endpoint variable CMS_TOKEN, which has no value on this computer. Set it in the Endpoints panel.';
    await open('source', { links: { links: [{ name: 'cms-token', env: 'CMS_TOKEN', problem }], variables: null } });
    await secret().waitFor();
    expect(await secret().locator('.badge').textContent()).toBe('CMS_TOKEN can’t be used');
    expect(await secret().getByRole('note').textContent()).toBe(problem);
    expect(await page.getByLabel('Value of the secret cms-token').isDisabled()).toBe(true);
    expect(await secret().textContent()).toContain('CMS_TOKEN’s value is changed in the Endpoints panel, with Developer mode on.');
    // The footer's way to fix it leads to what can be done here: keeping it apart, allowed without Developer mode.
    await page.getByRole('button', { name: 'Give the secret cms-token a value it can sign in with' }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (globalThis as unknown as { document: { activeElement: { textContent: string } | null } }).document.activeElement?.textContent
        )
      )
      .toBe('Keep a separate copy');
    await secret().getByRole('button', { name: 'Keep a separate copy' }).click();
    await expect.poll(calls).toEqual([['linkSourceSecret', 'cms-token', null, 'w1']]);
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
    expect(await page.getByRole('note').filter({ hasText: 'old-key' }).textContent()).toContain(
      'shares the value of OLD_TOKEN, which this project no longer has'
    );
    // Added with a saved secret's value: named for it unless named otherwise, with no value typed.
    await page.getByLabel('Where its value comes from').selectOption('cms-token');
    expect(await page.getByLabel('Value (optional)').count()).toBe(0);
    expect(await page.getByLabel('Variable name').getAttribute('placeholder')).toBe('CMS_TOKEN');
    await page.getByRole('button', { name: 'Add variable' }).click();
    await expect
      .poll(calls)
      .toEqual([['changeEndpointVariable', { name: 'CMS_TOKEN', declare: true, fromSourceSecret: 'cms-token' }, 'w1']]);
    // Never by adding a variable that is already here: its value would be replaced unasked.
    await page.getByLabel('Where its value comes from').selectOption('cms-token');
    await page.getByLabel('Variable name').fill('SEARCH_KEY');
    await page.getByRole('button', { name: 'Add variable' }).click();
    expect(await page.locator('.ep-env .ep-error').textContent()).toBe(
      'SEARCH_KEY is already a variable here: give it cms-token’s value with its Change value instead.'
    );
    expect(await calls()).toHaveLength(1);
    await page.getByLabel('Variable name').fill('');
    // An existing variable's value from a saved secret.
    await row.getByRole('button', { name: 'Change value' }).click();
    expect(await row.textContent()).toContain('api-key signs in with this value too');
    await row.getByLabel('Where SEARCH_KEY’s value comes from').selectOption('cms-token');
    // Its whole label: Clear's, "Clear value of SEARCH_KEY", holds it too.
    expect(await row.getByLabel('Value of SEARCH_KEY', { exact: true }).count()).toBe(0);
    await row.getByRole('button', { name: 'Save value' }).click();
    await expect.poll(async () => (await calls()).length).toBe(2);
    expect((await calls())[1]).toEqual(['changeEndpointVariable', { name: 'SEARCH_KEY', fromSourceSecret: 'cms-token' }, 'w1']);
    // Clearing a value a source signs in with is asked first, naming it.
    const clearing = confirm('Clear SEARCH_KEY’s value?');
    await row.getByRole('button', { name: 'Clear value' }).click();
    await clearing.waitFor();
    expect(await clearing.textContent()).toContain(
      'The source secret api-key signs in with its value: its source can’t sync until SEARCH_KEY has a value again.'
    );
    await clearing.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => clearing.count()).toBe(0);
    expect(await calls()).toHaveLength(2);
    await row.getByRole('button', { name: 'Clear value' }).click();
    await clearing.getByRole('button', { name: 'Clear value' }).click();
    await expect.poll(async () => (await calls()).length).toBe(3);
    expect((await calls())[2]).toEqual(['changeEndpointVariable', { name: 'SEARCH_KEY', value: null }, 'w1']);
    const removing = confirm('Remove SEARCH_KEY?');
    await row.getByRole('button', { name: 'Remove SEARCH_KEY' }).click();
    expect(await removing.textContent()).toContain('The source secret api-key signs in with its value');
    await removing.getByRole('button', { name: 'Remove' }).click();
    await expect.poll(async () => (await calls()).length).toBe(4);
    expect((await calls())[3]).toEqual(['changeEndpointVariable', { name: 'SEARCH_KEY', declare: false, value: null }, 'w1']);
  });

  it('draws each button and field of a row at one height (#3389)', async () => {
    await open('endpoints', {
      env: {
        variables: [{ name: 'SEARCH_KEY', local: true, declared: true }],
        declarations: 'managed',
        sourceSecrets: { own: ['cms-token'], linked: [] }
      }
    });
    const row = page.locator('.ep-var', { hasText: 'SEARCH_KEY' });
    await row.waitFor();
    // Name, where the value comes from, the value, Add variable.
    expect(await controlHeights(page.locator('.ep-var-add'))).toEqual([30, 30, 30, 30]);
    await row.getByRole('button', { name: 'Change value' }).click();
    // Where the value comes from, the value, Save value and Cancel.
    expect(await controlHeights(row.locator('.ep-var-edit'))).toEqual([30, 30, 30, 30]);
    // The address, its language and Add endpoint (no endpoints yet, so the form is open with no Cancel).
    expect(await controlHeights(page.locator('.ep-new-row'))).toEqual([30, 30, 30]);

    await page.context().close();
    await open('source', { links: { links: [], variables: ['CMS_TOKEN'] } });
    await secret().waitFor();
    await expect.poll(() => secret().locator('.sd-secret-link select').isEnabled()).toBe(true);
    // Polled, since the dialog scales in.
    await expect.poll(() => controlHeights(secret().locator('.sd-secret-link'))).toEqual([30, 30]);
    // A header's name, its value and Remove.
    expect(await controlHeights(page.locator('.sd-pair:not(.sd-pair-cols)').first())).toEqual([30, 30, 30]);
  });
});
