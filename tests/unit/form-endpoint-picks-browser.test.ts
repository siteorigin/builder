/**
 * A contact form's endpoint on a Node.js server offers the site's own API endpoints that answer a POST, a click away
 * (#1879), in Developer mode; a static website and Developer mode off offer none. The real Inspector and store run in
 * a real browser, over a project the engine made, with the endpoint listing answered here.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EndpointFile } from '@shared/endpoints';
import { formEndpointRoutes } from '@shared/form-contract';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://form-endpoint-picks.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', state }, pageId: state.site.homePageId, selection: null, leftTab: null, postView: 'write', mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};',
  'window.setRemote = (phase) => flushSync(() => useStore.setState({ remote: { ...useStore.getState().remote, phase } }));',
  "window.bindHost = (provider) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, publishStatus: provider ? { state: 'never', by: 'host', host: provider, site: 'test-studio', address: 'test-studio', hostTarget: { bindingId: 'b1', host: provider, site: 'test-studio', provider, state: 'never' } } : undefined } }));"
].join('\n');

/**
 * The preload bridge: the endpoint listing answers with `window.endpoints`; every other call answers nothing. Each
 * call is kept, so an edit the Inspector sends to the project is seen.
 */
const BRIDGE = `
  window.listed = [];
  window.calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      window.calls.push({ path, args: JSON.stringify(args) });
      if (path === 'project.listEndpoints') {
        window.listed.push(args[0]);
        const reply = () => ({ ok: true, endpoints: window.endpoints ?? [] });
        // A held listing waits until the test lets it go.
        if (window.holdListing) return new Promise((resolve) => (window.release = () => resolve(reply())));
        return Promise.resolve(reply());
      }
      return any('');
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
        name: 'form-endpoint-picks',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The Inspector did not bundle');
  return chunk.code;
}

const endpoint = (route: string, methods: string[]): EndpointFile => ({
  file: `src/routes${route}/+server.ts`,
  route,
  language: 'ts',
  methods
});
const ENDPOINTS = [
  endpoint('/api/search', ['GET']),
  endpoint('/api/newsletter', ['POST']),
  endpoint('/api/contact', ['GET', 'POST']),
  endpoint('/api/posts/[id]', ['POST']),
  endpoint('/api/any', ['fallback'])
];

/** The business starter with a contact form on top of the home page, on a Node.js server unless named otherwise. */
function project(deployTarget: 'node' | 'static' = 'node', props: Record<string, unknown> = { provider: 'endpoint', endpoint: '' }) {
  const s: ProjectState = createStarterState('business', 'Test Studio', false);
  if (deployTarget === 'node') s.site.deployTarget = 'node';
  const def = s.components[installComponent(s, 'contact.form')];
  const node = makeInstance(def, props) as InstanceNode;
  const home = s.pages[s.site.homePageId];
  home.nodes[node.id] = node;
  home.rootIds.unshift(node.id);
  return { s, node };
}

describe('the site’s own endpoints a form can send to (#1879)', () => {
  it('are those under /api/ that answer a POST, without parameters, once each', () => {
    expect(formEndpointRoutes([...ENDPOINTS, endpoint('/api/contact', ['POST'])])).toEqual(['/api/any', '/api/contact', '/api/newsletter']);
    expect(formEndpointRoutes([endpoint('/contact', ['POST']), endpoint('/', ['POST'])])).toEqual([]);
  });
});

describe.skipIf(!browserInstalled)('picking one of the site’s endpoints for a form (#1879)', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 800, height: 1200 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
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
    await page.evaluate((list) => ((globalThis as unknown as { endpoints: unknown }).endpoints = list), ENDPOINTS as unknown);
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = async (state: ProjectState, nodeId: string, developerMode = true, readOnly = false) => {
    const selection = { owner: { kind: 'page', id: state.site.homePageId }, instancePath: [], nodeId };
    await page.evaluate(
      ([st, sel, dev, ro]) =>
        (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, {
          selection: sel,
          settings: { developerMode: dev },
          ...(ro ? { snapshot: { workspaceKey: 'w', state: st, readOnly: true } } : {})
        }),
      [state, selection, developerMode, readOnly] as const
    );
    await page.getByText('Form service', { exact: true }).first().waitFor();
  };
  const picks = () => page.locator('.form-endpoint-picks button');

  const listed = () => page.evaluate(() => (globalThis as unknown as { listed: string[] }).listed);
  const choose = () => page.getByRole('button', { name: 'Choose one of your site’s endpoints' });

  it('lists them under the endpoint when asked, and a click sends the form to one', async () => {
    const { s, node } = project();
    await show(s, node.id);
    // Nothing is asked of the project until the author opens the list.
    await choose().waitFor();
    // The picks sit in their own block under the setup sentence, never run on from it (#3061).
    expect(await page.locator('.field-hint > .form-endpoint-picks.field-hint-note').count()).toBe(1);
    expect(await listed()).toEqual([]);
    await choose().click();
    await expect.poll(() => picks().allInnerTexts()).toEqual(['/api/any', '/api/contact', '/api/newsletter', 'Close']);
    expect(await listed()).toEqual(['w']);
    expect(await page.getByRole('button', { name: '/api/contact' }).getAttribute('aria-pressed')).toBe('false');
    await page.getByRole('button', { name: '/api/contact' }).click();
    const sent = () =>
      page.evaluate(() =>
        (globalThis as unknown as { calls: Array<{ path: string; args: string }> }).calls
          .filter((c) => c.args.includes('instance.setProp'))
          .map((c) => JSON.parse(c.args))
      );
    await expect.poll(async () => JSON.stringify(await sent())).toContain('"value":"/api/contact"');
    expect(JSON.stringify(await sent())).toContain(`"nodeId":"${node.id}"`);
    expect(JSON.stringify(await sent())).toContain('"prop":"endpoint"');
    // Picking closes the list; opening it again asks again, and marks the endpoint the form sends to.
    await choose().waitFor();
    const picked = structuredClone(s);
    (picked.pages[picked.site.homePageId].nodes[node.id] as InstanceNode).props.endpoint = '/api/contact';
    await show(picked, node.id);
    await choose().click();
    await expect.poll(() => page.getByRole('button', { name: '/api/contact' }).getAttribute('aria-pressed')).toBe('true');
    expect(await listed()).toEqual(['w', 'w']);
  });

  it('lists them again when the author comes back to the app with the list open, and keeps keyboard focus on it', async () => {
    const { s, node } = project();
    await show(s, node.id);
    await choose().focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => picks().allInnerTexts()).toEqual(['/api/any', '/api/contact', '/api/newsletter', 'Close']);
    expect(await page.evaluate<string>('document.activeElement?.textContent')).toBe('Close');
    // The contact endpoint was removed in another editor.
    await page.evaluate((list) => ((globalThis as unknown as { endpoints: unknown }).endpoints = list), [ENDPOINTS[1]] as unknown);
    await page.evaluate("window.holdListing = true; window.dispatchEvent(new Event('focus'))");
    // Until the fresh list comes, the routes shown may be gone, and none can be picked.
    await expect.poll(() => page.getByRole('button', { name: '/api/contact' }).isDisabled()).toBe(true);
    await page.evaluate('window.holdListing = false; window.release()');
    await expect.poll(() => picks().allInnerTexts()).toEqual(['/api/newsletter', 'Close']);
    expect(await page.getByRole('button', { name: '/api/newsletter' }).isEnabled()).toBe(true);
    expect(await listed()).toEqual(['w', 'w']);
    await page.keyboard.press('Enter');
    await choose().waitFor();
    expect(await page.evaluate<string>('document.activeElement?.textContent')).toBe('Choose one of your site’s endpoints');
    // Closed, coming back asks nothing.
    await page.evaluate("window.dispatchEvent(new Event('focus'))");
    await page.waitForTimeout(100);
    expect(await listed()).toEqual(['w', 'w']);
  });

  it('says when none answers a POST', async () => {
    await page.evaluate(() => ((globalThis as unknown as { endpoints: unknown }).endpoints = []));
    const { s, node } = project();
    await show(s, node.id);
    await choose().click();
    await page.getByText(/None of your site’s endpoints answers a POST yet/).waitFor();
  });

  it('offers no new tab for the page a form goes to after sending, which always opens in the same tab (#1914)', async () => {
    const { s, node } = project();
    (s.pages[s.site.homePageId].nodes[node.id] as InstanceNode).props.redirect = { type: 'page', target: s.site.pageOrder[1] };
    await show(s, node.id);
    const redirect = page.getByRole('group', { name: 'After sending, go to' });
    await redirect.waitFor();
    expect(await redirect.locator('select').count()).toBeGreaterThan(0);
    expect(await redirect.getByText('Open in a new tab').count()).toBe(0);
    // Only somewhere a visitor can be taken: a page, a collection index, a document or a web address.
    const kinds = await redirect.locator('select').first().locator('option').allInnerTexts();
    expect(kinds).toEqual(expect.arrayContaining(['No link', 'Page', 'Document', 'Web address']));
    expect(kinds).not.toEqual(expect.arrayContaining(['Section on this page']));
    expect(kinds.filter((k) => k === 'Email' || k === 'Phone')).toEqual([]);
    // The same field of a design that is not a form keeps it.
    const other = structuredClone(s);
    const def = other.components[(other.pages[other.site.homePageId].nodes[node.id] as InstanceNode).definitionId];
    def.componentId = 'test.redirecting';
    def.provenance = undefined;
    await show(other, node.id);
    await page.getByRole('group', { name: 'After sending, go to' }).getByText('Open in a new tab').waitFor();
  });

  it('says a value too long for the Turnstile site key may be the secret key, rather than to shorten it, and saves nothing (#3683)', async () => {
    const secret = `0x4AAAAAAA${'Bq7_k-'.repeat(8)}xy`;
    expect(secret).toHaveLength(60);
    const { s, node } = project('static', {
      provider: 'endpoint',
      endpoint: 'https://formspree.io/f/mknqwzrb',
      turnstileSiteKey: '0x4AAAAAAADnPIDROrmt1Wwj'
    });
    await show(s, node.id);
    const field = page.getByLabel('Cloudflare Turnstile site key', { exact: true });
    await field.click();
    await field.press('ControlOrMeta+a');
    await page.keyboard.insertText(secret);
    await field.press('Enter');
    const note = page.locator('.field-count.field-error');
    await note.waitFor();
    expect(await note.innerText()).toBe(
      'Not saved: This is too long for a site key. If it is the secret key, take it out: it belongs only in the form service’s settings.'
    );
    expect(await field.inputValue()).toBe(secret);
    expect(await field.getAttribute('aria-invalid')).toBe('true');
    // Nothing went to the project for the key: not the secret, nor any part of it.
    const calls = await page.evaluate(() => (globalThis as unknown as { calls: Array<{ path: string; args: string }> }).calls);
    expect(calls.filter((c) => c.args.includes('turnstileSiteKey') || c.args.includes(secret.slice(0, 20)))).toEqual([]);
  });

  it('says nothing to search engines about a web address a form goes to after sending, which no link leads to (#2326)', async () => {
    const { s, node } = project();
    (s.pages[s.site.homePageId].nodes[node.id] as InstanceNode).props.redirect = {
      type: 'url',
      target: 'https://example.com/thanks',
      rel: ['nofollow']
    };
    await show(s, node.id);
    const redirect = page.getByRole('group', { name: 'After sending, go to' });
    await redirect.getByRole('textbox', { name: /web address/i }).waitFor();
    expect(await redirect.getByText('Search engines', { exact: true }).count()).toBe(0);
    expect(await redirect.getByText('Open in a new tab').count()).toBe(0);
    // The same field of a design that is not a form keeps both.
    const other = structuredClone(s);
    const def = other.components[(other.pages[other.site.homePageId].nodes[node.id] as InstanceNode).definitionId];
    def.componentId = 'test.redirecting';
    def.provenance = undefined;
    await show(other, node.id);
    const plain = page.getByRole('group', { name: 'After sending, go to' });
    await plain.getByText('Search engines', { exact: true }).waitFor();
    await plain.getByText('Open in a new tab').waitFor();
  });

  it('offers none on a static website, with Developer mode off, or when the project cannot be changed', async () => {
    const node = project('static');
    await show(node.s, node.node.id);
    await page.getByText(/a form service receives each message for you/).waitFor();
    expect(await picks().count()).toBe(0);
    const n = project();
    await show(n.s, n.node.id, false);
    await page.getByText(/Its POST handler reads the answers/).waitFor();
    expect(await picks().count()).toBe(0);
    await show(n.s, n.node.id, true, true);
    await page.getByText(/Its POST handler reads the answers/).waitFor();
    expect(await picks().count()).toBe(0);
    // A guest in another computer's live session is never offered that project's files.
    await show(n.s, n.node.id);
    await choose().waitFor();
    await page.evaluate(() => (globalThis as unknown as { setRemote: (phase: string) => void }).setRemote('admitted'));
    await expect.poll(() => picks().count()).toBe(0);
    expect(await listed()).toEqual([]);
  });

  it('warns under Form service when the site publishes where Netlify Forms can’t take messages, as the host changes (#2989)', async () => {
    const { s, node } = project('static', { provider: 'netlify', formName: 'enquiries' });
    await show(s, node.id, false);
    const bind = (provider: string | null) =>
      page.evaluate((p) => (globalThis as unknown as { bindHost: (p: string | null) => void }).bindHost(p), provider);
    const warning = () => page.locator('.field-warning', { hasText: 'This site publishes to' });
    // Said under the menu, as its description.
    const said = async () =>
      (
        await Promise.all(
          ((await page.getByLabel('Form service').getAttribute('aria-describedby')) ?? '')
            .split(' ')
            .filter(Boolean)
            .map((id) => page.locator(`[id="${id}"]`).innerText())
        )
      ).join(' ');
    // Still a choice, saying where it works.
    expect(await page.getByLabel('Form service').innerText()).toContain('Netlify Forms (Netlify hosting only)');
    // No host chosen yet: nothing is said of one.
    expect(await warning().count()).toBe(0);
    await bind('cloudflare');
    await expect
      .poll(() => warning().allInnerTexts())
      .toEqual([
        'This site publishes to Cloudflare. Netlify Forms can’t receive messages here, so visitors’ messages won’t reach you. Choose another form service.'
      ]);
    expect(await said()).toContain('This site publishes to Cloudflare.');
    await bind('netlify');
    await expect.poll(() => warning().count()).toBe(0);
    await bind('web-server');
    await expect.poll(() => warning().allInnerTexts()).toEqual([expect.stringContaining('This site publishes to your web server.')]);
    await bind('vercel');
    await expect.poll(() => warning().allInnerTexts()).toEqual([expect.stringContaining('This site publishes to Vercel.')]);
    // Another service on the same host: nothing to warn of.
    const other = project('static');
    await show(other.s, other.node.id, false);
    await bind('vercel');
    await page.getByText(/a form service receives each message for you/).waitFor();
    expect(await warning().count()).toBe(0);
  });
});
