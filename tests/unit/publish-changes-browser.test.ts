/**
 * Publish changes in the toolbar (#2650), in a real browser with the real toolbar and store: once the project
 * publishes to a host, the main action publishes there in one click, with its stages, Cancel publish and the result in
 * a popover under it; a failure leads to the Publish dialog, as does anything in the way. Without a host it is Publish,
 * opening the dialog as before.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { hoverTip } from './app-tip';
import { installComponent, makeInstance } from '@engine/install';
import { unexportedChanges, websitePrint } from '../../src/main/later-edits';
import type { ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://publish-changes.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { publishStopsNow, worthChecking } from ${renderer('lib/publish-readiness')};`,
  `import { keepOutcome, keptOutcome } from ${renderer('lib/hosting-run')};`,
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, keptSamples: [], snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [], history: { canUndo: false, canRedo: false }, publishStatus: window.__status }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(Toolbar), h('input', { 'aria-label': 'Elsewhere' }))));",
  'window.__store = useStore;',
  'window.set = (patch) => flushSync(() => useStore.setState(patch));',
  // What the dialog would list as worth checking on the bound host, in its order.
  "window.__kept = () => keptOutcome('w1')?.kind ?? null;",
  "window.__unkeep = () => keepOutcome('w1', null);",
  'window.__worth = () => worthChecking(publishStopsNow(useStore.getState(), useStore.getState().snapshot.publishStatus?.hostTarget?.provider)).map((s) => s.at);'
].join('\n');

/** The preload bridge: the host's calls answered as window.__host has them, a publish held until the test settles it. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  const listeners = new Map();
  window.__emit = (channel, payload) => (listeners.get(channel) ?? []).forEach((cb) => cb(payload));
  window.__publishes = [];
  window.__calls = [];
  window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0123456789abcdef01234567', provider: 'netlify', accountId: 'acc-1', kind: 'site', siteId: 'site-1', siteName: 'test-studio', mode: 'static', receipt: null };
  const project = new Proxy({}, { get: (_, key) =>
    key === 'hostingStatus' ? async () => ({ ok: true, connections: [{ provider: 'netlify', available: true, connected: true, accounts: [{ id: 'hc_0123456789abcdef01234567', name: 'Studio', method: 'token' }], capabilities: { targets: { site: { modes: ['static'], env: false, domains: false } } } }] })
    : key === 'hostingBinding' ? async () => ({ ok: true, binding: window.__binding })
    : key === 'staticExportEndpoints' ? async () => ({ ok: true, routes: [], complete: true })
    : key === 'publicEnv' ? async () => ({ ok: true, variables: [] })
    : key === 'hostingProductionUrl' ? async () => ({ ok: true, url: 'https://test-studio.netlify.app/' })
    : key === 'hostingPublish' ? (request) => new Promise((resolve) => { window.__publishes.push(request); window.__settle = resolve; })
    : key === 'hostingCancel'
      ? async (id) => {
          window.__calls.push(['cancel', id]);
          // Held: answered when the test says, in any order.
          if (window.__cancelHeld) return new Promise((answer) => window.__cancelHeld.push(answer));
          return window.__cancelAnswer ?? 'requested';
        }
    : any('project.' + String(key)) });
  const app = new Proxy({}, { get: (_, key) => (key === 'openExternal' ? async (url) => void window.__calls.push(['open', url]) : any('app.' + String(key))) });
  const on = (channel, cb) => {
    listeners.set(channel, [...(listeners.get(channel) ?? []), cb]);
    return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((f) => f !== cb));
  };
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'on' ? on : key === 'platform' ? 'darwin' : key === 'then' ? undefined : any(String(key))) });
`;

const TARGET = {
  bindingId: 'hb_0123456789abcdef01234567',
  host: 'Netlify',
  site: 'test-studio.netlify.app',
  provider: 'netlify',
  state: 'changes',
  publishedAt: '2026-11-30T09:00:00.000Z'
};
const BOUND = {
  state: 'changes',
  by: 'host',
  host: 'Netlify',
  site: 'test-studio.netlify.app',
  address: 'https://test-studio.netlify.app/',
  hostTarget: TARGET,
  publishedAt: '2026-11-30T09:00:00.000Z'
};
const RECEIPT = {
  url: 'https://test-studio.netlify.app/',
  revision: 8,
  publishedAt: '2026-12-01T09:00:00.000Z',
  deployId: 'dep-8',
  kind: 'site',
  mode: 'static'
};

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
        name: 'publish-changes',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Publish changes in the toolbar (#2650)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const starter = createStarterState('blank', 'Test Studio', false);
  // Its Public URL is the site's address, as the dialog sets it on the first publish (#2641).
  starter.site.baseUrl = 'https://test-studio.netlify.app';
  const project = JSON.stringify(starter).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  const load = async (status: object | null = BOUND, made: string = project) => {
    page = await (await browser.newContext({ viewport: { width: 1440, height: 800 } })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${made}; window.__status = ${JSON.stringify(status)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.locator('.toolbar-page').waitFor();
  };
  beforeEach(() => void (errors = []));
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const button = () => page.getByTestId('publish-button');
  const popover = () => page.getByTestId('publish-popover');
  const modal = () => page.evaluate('window.__store.getState().modal');
  const lastId = () => page.evaluate<string>('window.__publishes.at(-1).id');

  it('is Publish, opening the dialog, while the project has no host to publish to', async () => {
    await load(null);
    expect((await button().innerText()).trim()).toBe('Publish');
    expect(await button().getAttribute('aria-haspopup')).toBeNull();
    expect(await button().getAttribute('title')).toBeNull();
    expect(await hoverTip(page, button())).toEqual({ name: null, keys: ['⌘E'], state: 'Publish your website' });
    await button().click();
    expect(await modal()).toEqual({ kind: 'export' });
    expect(await popover().count()).toBe(0);
  });

  it('publishes in one click, says each stage, and shows the live address to open', async () => {
    await load();
    expect((await button().innerText()).trim()).toBe('Publish changes');
    expect(await button().getAttribute('aria-haspopup')).toBe('dialog');
    expect(await button().getAttribute('title')).toBeNull();
    expect(await hoverTip(page, button())).toEqual({
      name: null,
      keys: ['⇧⌘E'],
      state: 'Publish every saved change to test-studio.netlify.app.\n⌘E opens the Publish dialog'
    });
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect(await page.evaluate('window.__publishes[0].bindingId')).toBe('hb_0123456789abcdef01234567');
    expect((await button().innerText()).trim()).toBe('Publishing…');
    expect(await button().getAttribute('aria-expanded')).toBe('true');
    // Its popover is open, so the tooltip stays away; the button still says what it does.
    expect(await button().getAttribute('title')).toBeNull();
    expect(await button().getAttribute('aria-description')).toBe('Show the publish under way');
    await page.mouse.move(2, 2, { steps: 4 });
    const box = (await button().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
    await page.waitForTimeout(800);
    expect(await page.locator('.tip').count()).toBe(0);
    expect(await popover().getAttribute('aria-labelledby')).toBeTruthy();
    expect(await popover().getByRole('heading').innerText()).toBe('Publishing to test-studio.netlify.app');
    // Publish settings is there while it runs, too; closing the popover never calls the publish off.
    expect(await popover().getByTestId('publish-settings').count()).toBe(1);
    // Focus is in the popover, so Escape and Cancel publish are a key away.
    expect(await page.evaluate(`document.activeElement?.dataset.testid`)).toBe('publish-popover');
    await page.evaluate(`window.__emit('hosting:progress', { id: ${JSON.stringify(await lastId())}, stage: 'upload', done: 3, total: 9 })`);
    await expect.poll(() => page.getByTestId('publish-popover-stage').innerText()).toContain('Uploading files…');
    expect(await page.getByTestId('publish-popover-stage').innerText()).toContain('3 of 9 files sent');
    expect(await modal()).toBeNull();
    await page.evaluate(`window.__settle({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, warnings: [], notes: [], firstPublish: false })`);
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('live');
    expect(await popover().getByRole('heading').innerText()).toBe('Your changes are live');
    expect(await page.getByTestId('publish-toolbar-status').innerText()).toBe('Your changes are live on Netlify (Studio).');
    expect(await popover().innerText()).toMatch(/Published (a moment ago|today at .+|on \w+ \d+ at .+) on Netlify/);
    expect((await button().innerText()).trim()).toBe('Publish changes');
    await popover().getByRole('button', { name: 'Open live site' }).click();
    expect(await page.evaluate('window.__calls')).toEqual([['open', RECEIPT.url]]);
    // Escape puts it away, back on the button, and the next click publishes again.
    await page.keyboard.press('Escape');
    expect(await popover().count()).toBe(0);
    await expect.poll(() => page.evaluate(`document.activeElement?.dataset.testid`)).toBe('publish-button');
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
  });

  it('never says a publish visitors were asked to sign in for is live, and says why (#2815)', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const message =
      'The new version went to Netlify, but visitors can’t see it: Netlify asks them to sign in instead of showing the website.';
    await page.evaluate(
      `window.__settle({ ok: false, code: 'smoke-failed', message: ${JSON.stringify(message)}, receipt: ${JSON.stringify({ ...RECEIPT, smoke: { status: 'failed', checks: [{ kind: 'page', result: 'failed', path: '/', answer: 'a sign-in to the host' }] } })}, receiptSaved: true, warnings: [], notes: [], firstPublish: false })`
    );
    await expect.poll(() => page.getByTestId('publish-unverified').count()).toBe(1);
    expect(await popover().getByRole('heading').innerText()).toBe('Published, but a check found a problem');
    expect(await popover().getByRole('heading').innerText()).not.toMatch(/\blive\b/i);
    // Said as needing the author, whether or not the popover is in view.
    expect(await page.getByTestId('publish-toolbar-alert').innerText()).toContain('Netlify asks them to sign in');
    expect(await popover().innerText()).not.toContain('Your changes are live');
    expect(await page.getByTestId('publish-unverified').innerText()).toContain('Netlify asks them to sign in');
  });

  it('calls a publish off from the popover, by its ID', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await popover().getByRole('button', { name: 'Cancel publish' }).click();
    await expect.poll(() => page.evaluate('window.__calls')).toEqual([['cancel', await lastId()]]);
    expect(await popover().getByRole('button', { name: 'Canceling…' }).isDisabled()).toBe(true);
    await page.evaluate(
      `window.__settle({ ok: false, code: 'cancelled', message: 'Publishing was canceled before the new version went live. The site at the host is unchanged.', warnings: [] })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('cancelled');
    expect(await popover().innerText()).toContain('The site at the host is unchanged.');
    // Focus that was on Cancel publish, gone with it, stays in the popover.
    await expect.poll(() => page.evaluate(`document.activeElement?.dataset.testid`)).toBe('publish-popover');
  });

  it('stops the scripts after publishing at Cancel publish, and says one that failed beside the live site (#4560)', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const id = JSON.stringify(await lastId());
    // Once the host has it, nothing is called off (asked just as it got there: too late); its own scripts run after
    // publishing still are.
    await page.evaluate(`window.__cancelAnswer = 'too-late'`);
    await popover().getByRole('button', { name: 'Cancel publish' }).click();
    await expect.poll(() => popover().getByRole('button', { name: 'Cancel publish' }).isDisabled()).toBe(true);
    await page.evaluate(`window.__cancelAnswer = 'requested'`);
    await page.evaluate(`window.__emit('hosting:progress', { id: ${id}, stage: 'smoke' })`);
    await page.evaluate(`window.__emit('hosting:progress', { id: ${id}, stage: 'after-scripts', done: 0, total: 2 })`);
    await expect.poll(() => page.getByTestId('publish-popover-stage').innerText()).toContain('Running the scripts for after publishing…');
    expect(await page.getByTestId('publish-popover-stage').innerText()).toContain(
      'Canceling stops these scripts, and the site stays published.'
    );
    await popover().getByRole('button', { name: 'Cancel publish' }).click();
    await expect
      .poll(() => page.evaluate('window.__calls'))
      .toEqual([
        ['cancel', await lastId()],
        ['cancel', await lastId()]
      ]);
    const issue = 'The site was published, but the purge script, run after publishing, was stopped. The script after it was not run.';
    await page.evaluate(
      `window.__settle({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, warnings: [], notes: [], firstPublish: false, afterPublishIssue: ${JSON.stringify(issue)} })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('live');
    expect(await popover().getByRole('heading').innerText()).toBe('Published, but a script after it failed');
    expect(await page.getByTestId('publish-scripts-failed').innerText()).toBe(issue);
    expect(await page.getByTestId('publish-toolbar-alert').innerText()).toBe(issue);
  });

  it('never lets the late answer to a cancel asked before the scripts after publishing undo one asked of them (#4560)', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    const id = JSON.stringify(await lastId());
    await page.evaluate(`window.__cancelHeld = []`);
    await popover().getByRole('button', { name: 'Cancel publish' }).click();
    await page.evaluate(`window.__emit('hosting:progress', { id: ${id}, stage: 'after-scripts', done: 0, total: 1 })`);
    await expect.poll(() => popover().getByRole('button', { name: 'Cancel publish' }).isDisabled()).toBe(false);
    await popover().getByRole('button', { name: 'Cancel publish' }).click();
    await expect.poll(() => page.evaluate('window.__cancelHeld.length')).toBe(2);
    // The first is answered last, as too late: the second, asked of the scripts, still stands.
    await page.evaluate(`window.__cancelHeld[1]('requested')`);
    await page.evaluate(`window.__cancelHeld[0]('too-late')`);
    await page.waitForTimeout(200);
    expect(await popover().getByRole('button', { name: 'Canceling…' }).isDisabled()).toBe(true);
    expect(await page.evaluate('window.__calls.length')).toBe(2);
  });

  it('says a failure, with View details leading to the dialog at it', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settle({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [], details: 'HTTP 500' })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('failed');
    expect(await popover().getByRole('heading').innerText()).toBe('Publishing failed');
    // Announced from the toolbar's always-mounted alert, and shown in the popover's note.
    expect(await page.getByTestId('publish-toolbar-alert').innerText()).toContain('Netlify refused the upload.');
    expect(await popover().innerText()).toContain('Netlify refused the upload.');
    await popover().getByRole('button', { name: 'View details' }).click();
    expect(await modal()).toEqual({ kind: 'export', focus: 'outcome' });
    expect(await popover().count()).toBe(0);
  });

  it('shows the result of a publish put away while it ran, without taking focus', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    // Clicking elsewhere puts it away; the publish goes on.
    await page.getByLabel('Elsewhere').click();
    expect(await popover().count()).toBe(0);
    expect((await button().innerText()).trim()).toBe('Publishing…');
    await page.evaluate(`window.__settle({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [] })`);
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('failed');
    expect(await page.evaluate('document.activeElement?.getAttribute("aria-label")')).toBe('Elsewhere');
    // A dialog opened over it (⌘E) puts it away: nothing of it stays in reach above the dialog.
    await page.evaluate("window.set({ modal: { kind: 'export' } })");
    expect(await popover().count()).toBe(0);
  });

  it('keeps a result that came while another dialog was open, shown once it closes', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.getByLabel('Elsewhere').click();
    await page.evaluate("window.set({ modal: { kind: 'settings' } })");
    await page.evaluate(
      `window.__settle({ ok: false, code: 'outcome-unknown', message: 'The host may or may not have it.', warnings: [] })`
    );
    await page.evaluate('new Promise((r) => setTimeout(r, 50))');
    expect(await popover().count()).toBe(0);
    await page.evaluate('window.set({ modal: null })');
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('outcome-unknown');
    expect(await popover().getByRole('heading').innerText()).toBe('We couldn’t confirm your changes are live');
  });

  it('never replaces a live site this project did not put there, leaving that to the dialog (#2656)', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect(await page.evaluate('"replaceLive" in window.__publishes[0]')).toBe(false);
    const live = { deployId: 'dpl_rollback', url: 'https://test-studio.netlify.app/', deployedAt: '2026-11-21T08:05:00.000Z' };
    await page.evaluate(
      `window.__settle({ ok: false, code: 'live-changed', message: 'test-studio has changed at the host since this project last published it.', warnings: [], siteName: 'test-studio', live: ${JSON.stringify(live)} })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('replace');
    expect(await popover().getByRole('heading').innerText()).toBe('Not published yet');
    // A question, said politely: it waits for the author in the dialog.
    expect(await page.getByTestId('publish-toolbar-status').innerText()).toContain('test-studio has changed at the host');
    expect(await popover().innerText()).toContain('test-studio has changed at the host');
    expect(
      await popover()
        .getByRole('button', { name: /Replace/ })
        .count()
    ).toBe(0);
    await popover().getByRole('button', { name: 'Review live site' }).click();
    expect(await modal()).toEqual({ kind: 'export', focus: 'outcome' });
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
  });

  it('asks for a test inquiry from the forms new or changed in the publish, with View details (#2657)', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(
      `window.__settle({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, warnings: [], notes: [], firstPublish: false, formTests: [{ page: 'Home (/)', form: 'signup' }, { page: 'Contact (/contact/)', form: 'contact' }] })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('live');
    expect(await popover().getByTestId('publish-form-tests').innerText()).toBe(
      'Send a test inquiry from Contact (/contact/) and a test signup from Home (/) on the live site, and check that each reaches you.'
    );
    await popover().getByRole('button', { name: 'View details' }).click();
    expect(await modal()).toEqual({ kind: 'export', focus: 'outcome' });
  });

  it('says the live site is already up to date when nothing was sent, with View details leading to Publish anyway (#2651)', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect(await page.evaluate('"force" in window.__publishes[0]')).toBe(false);
    await page.evaluate(
      `window.__settle({ ok: true, upToDate: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, warnings: [], notes: [], firstPublish: false, formTests: [] })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('up-to-date');
    expect(await popover().getByRole('heading').innerText()).toBe('Already up to date');
    expect(await popover().getByTestId('publish-up-to-date').innerText()).toBe(
      'Nothing was sent: the website builds the same as what Netlify (Studio) serves.'
    );
    await popover().getByRole('button', { name: 'View details' }).click();
    expect(await modal()).toEqual({ kind: 'export', focus: 'outcome' });
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
  });

  it('opens the dialog at what is in the way instead of publishing', async () => {
    await load();
    await page.evaluate("window.set({ runStatus: 'thinking' })");
    await button().click();
    expect(await modal()).toEqual({ kind: 'export', focus: 'ai' });
    expect(await popover().count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
  });

  /** The business starter, its sample details worth checking, with a contact form on its home page: one no service
   * sends (another thing worth checking), or Netlify's. Nothing in it stops a publish (#2898). */
  const withForm = (form: Record<string, unknown>): string => {
    const made: ProjectState = createStarterState('business', 'Test Studio', false);
    made.site = { ...made.site, baseUrl: 'https://test-studio.netlify.app' };
    const home = made.pages[made.site.homePageId];
    const node = makeInstance(made.components[installComponent(made, 'contact.form')], form);
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
    return JSON.stringify(made).replace(/</g, '\\u003c');
  };
  const worth = withForm({});

  it('publishes past what is only worth checking, counting it under the result with Review (#2898)', async () => {
    await load(BOUND, worth);
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect(await modal()).toBeNull();
    // Nothing counted while it runs.
    expect(await page.getByTestId('publish-worth-checking').count()).toBe(0);
    await page.evaluate(`window.__settle({ ok: true, receipt: ${JSON.stringify(RECEIPT)}, warnings: [], notes: [], firstPublish: false })`);
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('live');
    const row = page.getByTestId('publish-worth-checking');
    // Its form no service sends, and the starter's sample details: two kinds, the form first, as the dialog lists them.
    expect(await page.evaluate('window.__worth()')).toEqual(['forms', 'samples']);
    // The whole row is the one control.
    expect(await row.innerText()).toMatch(/^2 things worth checking\s*Review$/);
    await row.click();
    expect(await modal()).toEqual({ kind: 'export', focus: 'forms' });
    expect(await popover().count()).toBe(0);
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
  });

  it('opens the popover from the state beside the button without publishing, and Publish settings opens the dialog (#2898)', async () => {
    await load();
    const state = page.getByTestId('publish-state');
    expect(await state.getAttribute('aria-haspopup')).toBe('dialog');
    await state.click();
    await popover().waitFor();
    expect(await popover().getAttribute('data-view')).toBe('site');
    expect(await state.getAttribute('aria-expanded')).toBe('true');
    expect(await popover().getByRole('heading').innerText()).toBe('You have edits that aren’t live yet');
    expect(await page.getByTestId('publish-popover-site').innerText()).toMatch(/Last published to Netlify (today at .+|on .+)/);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    // The blank starter has nothing worth checking: no line at all.
    expect(await page.getByTestId('publish-worth-checking').count()).toBe(0);
    // The state again puts it away, once; Escape puts it away back on the state.
    await state.click();
    expect(await popover().count()).toBe(0);
    await state.click();
    await popover().waitFor();
    await page.keyboard.press('Escape');
    expect(await popover().count()).toBe(0);
    await expect.poll(() => page.evaluate(`document.activeElement?.dataset.testid`)).toBe('publish-state');
    // The popover doesn't repeat the toolbar's Publish changes: that button, with it open, publishes, the popover
    // following the publish.
    await state.click();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect(await popover().getAttribute('data-view')).toBe('running');
    await page.evaluate(`window.__settle({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [] })`);
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('failed');
    await page.getByTestId('publish-settings').click();
    expect(await modal()).toEqual({ kind: 'export' });
    expect(await popover().count()).toBe(0);
  });

  it('lists what changed since the last publish from the state, each page a click away, without publishing (#5310)', async () => {
    const made = createStarterState('business', 'Test Studio', false);
    const about = made.site.pageOrder.find((id) => id !== made.site.homePageId)!;
    const title = made.pages[about].title;
    const changes = {
      pages: [
        { id: about, title },
        { id: 'gone', title: 'Old offer', removed: true }
      ],
      entries: [],
      shared: [{ kind: 'header' }]
    };
    await load({ ...BOUND, hostTarget: { ...TARGET, changes } }, JSON.stringify(made).replace(/</g, '\\u003c'));
    await page.getByTestId('publish-state').click();
    const list = page.getByTestId('published-changes');
    await list.waitFor();
    expect(await list.getByRole('heading').innerText()).toBe('Changed since the last publish 3');
    // A removed page is said, and leads nowhere; the header is said, as what the pages share.
    expect(await list.getByRole('button', { name: 'Old offer' }).count()).toBe(0);
    expect(await list.locator('li[data-key="page:gone"]').innerText()).toMatch(/Old offer\s*Page\s*Removed/);
    expect(await list.locator('li[data-key="header"]').innerText()).toMatch(/Header/);
    await list.getByRole('button', { name: title }).click();
    expect(await popover().count()).toBe(0);
    await expect.poll(() => page.evaluate('window.__store.getState().pageId')).toBe(about);
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    // Up to date, there is nothing to list, whatever an older status still carried.
    await page.evaluate(
      `window.set({ snapshot: { ...window.__store.getState().snapshot, publishStatus: { ...window.__status, state: 'live', hostTarget: { ...window.__status.hostTarget, state: 'live' } } } })`
    );
    await page.getByTestId('publish-state').click();
    await popover().waitFor();
    expect(await list.count()).toBe(0);
  });

  it('says what leaves the live site before the rest of the list is shown, drafts apart from deletions (#6976)', async () => {
    const before = JSON.parse(project) as ProjectState;
    const home = before.pages[before.site.homePageId];
    const added = (id: string, title: string, draft?: true) => {
      before.pages[id] = { ...home, id, title, route: `/${id}/`, ...(draft ? { draft } : {}) };
      before.site.pageOrder.push(id);
    };
    const edited = Array.from({ length: 6 }, (_, i) => `edited-${i}`);
    for (const id of edited) added(id, id);
    added('gone', 'Old offer');
    added('pulled', 'Pulled');
    // Never live: deleted since, it is nothing the live site loses.
    added('never', 'Never live', true);
    const post = { id: 'later', title: 'Later', slug: 'later', draft: false, date: '2026-01-01', fields: {}, body: [] };
    const posts = { settings: { id: 'blog', name: 'Blog' }, entries: { later: post } };
    before.collections = { blog: posts } as unknown as ProjectState['collections'];

    const now = structuredClone(before);
    for (const id of edited) now.pages[id].title += ' again';
    for (const id of ['gone', 'never']) delete now.pages[id];
    now.site.pageOrder = now.site.pageOrder.filter((id) => id in now.pages);
    now.pages['pulled'].draft = true;
    now.collections.blog.entries.later.publishAt = '2999-01-01T00:00:00.000Z';

    const changes = unexportedChanges(websitePrint(before), websitePrint(now));
    await load({ ...BOUND, hostTarget: { ...TARGET, changes } }, JSON.stringify(now).replace(/</g, '\\u003c'));
    await page.getByTestId('publish-state').click();
    const list = page.getByTestId('published-changes');
    await list.waitFor();
    expect(await list.locator('li').count()).toBe(6);
    const said = 'Publishing removes from the live site: 1 draft page, 1 scheduled post and 1 deleted page.';
    expect(await list.getByTestId('published-removals').innerText()).toBe(said);
    await list.getByRole('button', { name: /^Show \d+ more$/ }).click();
    expect(await list.getByTestId('published-removals').innerText()).toBe(said);
    expect(await list.getByRole('button', { name: 'Pulled' }).count()).toBe(1);
    expect(await list.locator('li[data-key="entry:later"]').innerText()).toMatch(/Later\s*Post\s*Scheduled/);
    expect(await list.getByRole('button', { name: 'Later' }).count()).toBe(1);
    expect((await button().innerText()).trim()).toBe('Publish changes');
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
  });

  it('lists Production first, then each named destination with its own state, address and Publish (#4559)', async () => {
    await load({
      ...BOUND,
      destinations: [
        {
          id: 'hd_aaaaaaaaaaaaaaaaaaaaaaaa',
          name: 'Staging',
          host: 'Netlify',
          site: 'test-studio',
          state: 'live',
          url: 'https://staging--test-studio.netlify.app/',
          publishedAt: '2026-11-30T09:00:00.000Z'
        },
        { id: 'hd_bbbbbbbbbbbbbbbbbbbbbbbb', name: 'Client Review', host: 'Netlify', site: 'review', state: 'never' }
      ]
    });
    await page.getByTestId('publish-state').click();
    await popover().waitFor();
    const headings = await popover().getByRole('heading', { level: 3 }).allInnerTexts();
    expect(headings).toEqual(['Production', 'Destinations']);
    const rows = popover().getByTestId('publish-popover-destination');
    expect(await rows.count()).toBe(2);
    expect(await rows.nth(0).innerText()).toMatch(/Staging[\s\S]*Up to date, published[\s\S]*staging--test-studio\.netlify\.app/);
    expect(await rows.nth(0).getAttribute('data-state')).toBe('live');
    expect(await rows.nth(1).innerText()).toMatch(/Client Review[\s\S]*Not published yet, publishes to review on Netlify/);
    // Publishing to one asks for that destination alone, never Production.
    await rows.nth(1).getByRole('button', { name: 'Publish to Client Review' }).click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    expect(await page.evaluate('window.__publishes[0].intent')).toEqual({
      kind: 'destination',
      destinationId: 'hd_bbbbbbbbbbbbbbbbbbbbbbbb'
    });
    expect(await page.evaluate('window.__publishes[0].bindingId')).toBeUndefined();
    await expect.poll(() => rows.nth(1).innerText()).toMatch(/Publishing…/);
    // The popover still says Production’s own state: nothing of the destination’s publish is said of the live site.
    const production = async () => ({
      view: await popover().getAttribute('data-view'),
      title: await popover().getByRole('heading', { level: 2 }).innerText(),
      site: await page.getByTestId('publish-popover-site').innerText(),
      state: await page.getByTestId('publish-state').getAttribute('data-state')
    });
    const before = await production();
    expect(before).toMatchObject({ view: 'site', title: 'You have edits that aren’t live yet', state: 'changes' });
    // Production can't start while it runs: nothing more is asked of the main process.
    await button().click();
    expect(await page.evaluate('window.__publishes.length')).toBe(1);
    expect(await page.evaluate('window.__store.getState().hostingRun')).toBeNull();
    if (!(await popover().count())) await page.getByTestId('publish-state').click();
    await popover().waitFor();
    const digest = 'a'.repeat(64);
    await page.evaluate(
      `window.__settle({ ok: true, destination: { id: 'hd_bbbbbbbbbbbbbbbbbbbbbbbb', name: 'Client Review', mode: 'static', target: { via: 'site', replaces: null, connectionId: 'hc_0123456789abcdef01234567', provider: 'netlify', accountId: 'acc-1', kind: 'site', siteId: 'site-2', siteName: 'review' }, receipt: { url: 'https://review.netlify.app/', deployId: 'd', digest: '${digest}', revision: 1, publishedAt: '2026-12-01T00:00:00.000Z' } }, receiptSaved: true, warnings: [], notes: [] })`
    );
    await expect.poll(() => rows.nth(1).innerText()).toMatch(/Published just now[\s\S]*review\.netlify\.app/);
    expect(await rows.nth(1).getByRole('button', { name: 'Open Client Review' }).count()).toBe(1);
    expect(await rows.getByRole('button', { name: 'Open live site' }).count()).toBe(0);
    expect(await production()).toEqual(before);
  });

  it('has no button once nothing is left to send, the state opening the popover without publishing until the next edit (#2898)', async () => {
    await load({ ...BOUND, state: 'live', hostTarget: { ...TARGET, state: 'live' } });
    // Up to date: the state alone, a drawn control with its chevron; nothing to send, so no button beside it.
    expect(await button().count()).toBe(0);
    const state = page.getByTestId('publish-state');
    expect(await state.getAttribute('data-state')).toBe('live');
    expect(await state.getAttribute('aria-haspopup')).toBe('dialog');
    await state.click();
    await popover().waitFor();
    expect(await popover().getAttribute('data-view')).toBe('site');
    expect(await popover().getByRole('heading').innerText()).toBe('Your website is up to date');
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    await state.click();
    expect(await popover().count()).toBe(0);
    // An edit: Publish changes again, which publishes.
    await page.evaluate(
      "window.set({ snapshot: { ...window.__store.getState().snapshot, publishStatus: { ...window.__status, state: 'changes', hostTarget: { ...window.__status.hostTarget, state: 'changes' } } } })"
    );
    expect((await button().innerText()).trim()).toBe('Publish changes');
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    // Never published to the host yet: Publish, which publishes there in one click too.
    await load({ ...BOUND, state: 'never', publishedAt: undefined, hostTarget: { ...TARGET, state: 'never', publishedAt: undefined } });
    expect(await page.getByTestId('publish-state').getAttribute('data-state')).toBe('never');
    expect((await button().innerText()).trim()).toBe('Publish');
    expect(await button().getAttribute('data-one-click')).toBe('true');
    // A Git repository published to since, live: the host's own state still says it has changes.
    await load({ ...BOUND, state: 'live', by: 'git', host: 'Git', hostTarget: TARGET });
    expect((await button().innerText()).trim()).toBe('Publish changes');
  });

  it('counts a form that can’t send on the bound host before any publish names it (#2898)', async () => {
    // Netlify's form, on a site bound to Cloudflare: its messages reach no one there.
    await load(
      { ...BOUND, host: 'Cloudflare', hostTarget: { ...TARGET, host: 'Cloudflare', provider: 'cloudflare' } },
      withForm({ provider: 'netlify', formName: 'enquiries' })
    );
    await page.getByTestId('publish-state').click();
    await popover().waitFor();
    expect(await page.evaluate('window.__worth()')).toEqual(['forms', 'samples']);
    expect(await page.getByTestId('publish-worth-checking').innerText()).toContain('2 things worth checking');
  });

  it('counts that form as soon as the site is bound to another host, and stops once it is back on Netlify (#2989)', async () => {
    await load(BOUND, withForm({ provider: 'netlify', formName: 'enquiries' }));
    await page.getByTestId('publish-state').click();
    await popover().waitFor();
    expect(await page.evaluate('window.__worth()')).toEqual(['samples']);
    // The binding moves to Cloudflare, as the main process broadcasts it: no publish, and the dialog never opened.
    const bind = (target: object) =>
      page.evaluate(
        `window.set({ snapshot: { ...window.__store.getState().snapshot, publishStatus: { ...window.__status, hostTarget: ${JSON.stringify(target)} } } })`
      );
    await bind({ ...TARGET, host: 'Cloudflare', provider: 'cloudflare' });
    await expect.poll(() => page.evaluate('window.__worth()')).toEqual(['forms', 'samples']);
    await expect.poll(() => page.getByTestId('publish-worth-checking').innerText()).toContain('2 things worth checking');
    await bind(TARGET);
    await expect.poll(() => page.evaluate('window.__worth()')).toEqual(['samples']);
    await expect.poll(() => page.getByTestId('publish-worth-checking').innerText()).not.toContain('2 things worth checking');
    expect(await page.evaluate('window.__publishes.length')).toBe(0);
    expect(await modal()).toBeNull();
  });

  it('opens Publish settings while a publish runs, the publish going on, and keeps a result still to check for the dialog', async () => {
    await load();
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.getByTestId('publish-settings').click();
    expect(await modal()).toEqual({ kind: 'export' });
    expect(await page.evaluate('window.__store.getState().hostingRun.busy')).toBe(true);
    expect(await page.evaluate('window.__calls')).toEqual([]);
    // Closed, a result whose outcome is unknown is kept for the dialog that Publish settings opens.
    await page.evaluate("window.set({ modal: null, publishOpen: 'focus' })");
    await page.evaluate(
      `window.__settle({ ok: false, code: 'outcome-unknown', message: 'The host may or may not have it.', warnings: [] })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('outcome-unknown');
    await page.getByTestId('publish-settings').click();
    expect(await modal()).toEqual({ kind: 'export' });
    expect(await page.evaluate('window.__store.getState().hostingRun')).toBeNull();
    expect(await page.evaluate('window.__kept()')).toBe('failed');
    // A receipt stays behind View details: Publish settings leaves it out, so edits saved since never read as live.
    await page.evaluate('window.set({ modal: null, publishOpen: false })');
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(2);
    await page.evaluate(
      `window.__settle({ ok: true, upToDate: true, receipt: ${JSON.stringify(RECEIPT)}, receiptSaved: true, warnings: [], notes: [], firstPublish: false, formTests: [] })`
    );
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('up-to-date');
    // As the dialog would have taken it once opened.
    await page.evaluate('window.__unkeep()');
    await page.getByTestId('publish-settings').click();
    expect(await modal()).toEqual({ kind: 'export' });
    expect(await page.evaluate('window.__store.getState().hostingRun')).toBeNull();
    expect(await page.evaluate('window.__kept()')).toBeNull();
  });

  it('puts the site as it stands away for good when a dialog opens over it, and a result closed from its button stays closed (#2898)', async () => {
    await load();
    await page.getByTestId('publish-state').click();
    await popover().waitFor();
    // ⌘E: the dialog opens over it; closed, the popover doesn't come back.
    await page.evaluate("window.set({ modal: { kind: 'export' } })");
    expect(await page.evaluate('window.__store.getState().publishOpen')).toBe(false);
    await page.evaluate('window.set({ modal: null })');
    expect(await popover().count()).toBe(0);
    // A result put away from the state beside the button: the next opening shows the site, not the old result.
    await button().click();
    await expect.poll(() => page.evaluate('window.__publishes.length')).toBe(1);
    await page.evaluate(`window.__settle({ ok: false, code: 'failed', message: 'Netlify refused the upload.', warnings: [] })`);
    await expect.poll(() => popover().getAttribute('data-outcome')).toBe('failed');
    await page.getByTestId('publish-state').click();
    expect(await popover().count()).toBe(0);
    await page.getByTestId('publish-state').click();
    await popover().waitFor();
    expect(await popover().getAttribute('data-view')).toBe('site');
    // Publish changes on the toolbar from there: focus follows into the publish, so Escape puts it away.
    await button().click();
    await expect.poll(() => popover().getAttribute('data-view')).toBe('running');
    await expect.poll(() => page.evaluate(`document.activeElement?.dataset.testid`)).toBe('publish-popover');
    await page.keyboard.press('Escape');
    expect(await popover().count()).toBe(0);
  });
});
