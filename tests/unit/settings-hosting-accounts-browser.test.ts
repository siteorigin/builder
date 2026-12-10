/**
 * App settings › Hosting (#4186): every hosting account connected on this computer, grouped by host, with no project
 * open, and Disconnect for each with Publish's question and effect. A Cloudflare connection names every account it
 * reaches. The real Settings dialog and question run in a real browser over a fake preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://settings-hosting-accounts.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};`,
  `import { transport, useStore } from ${src('renderer/src/store')};`,
  'window.store = useStore;',
  // `project`: the project open behind Settings, as the editor holds it, or none (Welcome).
  'window.mount = (guest, project) => {',
  "  const settings = { appearance: 'system', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider: 'openai', models: { openai: 'm', anthropic: 'm', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: false } };",
  // A guest in a live session: the shown project is another computer's, which answers nothing about hosting.
  '  if (guest) transport.use({});',
  "  if (project) flushSync(() => useStore.setState({ screen: 'editor', snapshot: { revision: 1, conflicts: [], diagnostics: [], ...project, state: { manifest: {}, site: {}, pages: [] } } }));",
  "  flushSync(() => useStore.setState({ settings, providers: [], modal: { kind: 'settings', tab: 'hosting' } }));",
  "  const root = createRoot(document.getElementById('root'));",
  '  window.unmount = () => flushSync(() => root.render(h(ConfirmHost)));',
  "  flushSync(() => root.render(h('div', null, h(SettingsModal), h(ConfirmHost))));",
  '};'
].join('\n');

type Account = { id: string; name: string; method: 'token' | 'oauth' };
type Setup = {
  accounts: Partial<Record<'cloudflare' | 'netlify' | 'vercel', Account[]>>;
  reach?: Record<string, string[]>;
  statusProblem?: string;
  disconnect?: Record<string, unknown>;
  holdDisconnect?: boolean;
  holdUsers?: boolean;
  ends?: string;
  holdReach?: boolean;
  guest?: boolean;
  project?: { workspaceKey: string; readOnly?: { reason: string } };
};

/** The preload bridge: what is connected, as main would say it, and Disconnect forgetting from it. */
const bridge = (setup: Setup) => `
  window.bridge = { calls: [], setup: ${JSON.stringify(setup)} };
  const b = window.bridge;
  const connection = (provider) => ({ provider, available: true, connected: !!(b.setup.accounts[provider] || []).length, accounts: b.setup.accounts[provider] || [], capabilities: {} });
  b.held = [];
  const reached = (id) => (b.setup.reach || {})[id]
    ? { ok: true, connectionId: id, sites: [], accounts: b.setup.reach[id].map((name, i) => ({ id: 'a' + i, name })) }
    : { ok: false, code: 'failed', message: 'Offline.' };
  const answers = {
    'project.hostingStatus': () => b.setup.statusProblem
      ? { ok: false, code: 'failed', message: b.setup.statusProblem }
      : { ok: true, connections: ['cloudflare', 'netlify', 'vercel', 'web-server'].map(connection) },
    'project.hostingListSites': (_, id) => b.setup.ends === id
      ? (b.setup.accounts.cloudflare = b.setup.accounts.cloudflare.filter((a) => a.id !== id), { ok: false, code: 'refused', message: 'Cloudflare ended that sign-in.' })
      : b.setup.holdReach
      ? new Promise((done) => b.held.push(() => done(reached(id))))
      : reached(id),
    'project.hostingConnectionUsers': () => b.setup.holdUsers
      ? new Promise((done) => (b.release = () => done(['Corner Bakery'])))
      : ['Corner Bakery'],
    'ai.providers': () => [],
    'project.hostingDisconnect': (provider, id) => {
      if (b.setup.disconnect && !b.setup.disconnect.ok) return b.setup.disconnect;
      const forget = () => {
        b.setup.accounts[provider] = b.setup.accounts[provider].filter((a) => a.id !== id);
        return { ok: true, connection: connection(provider), accounts: [], ...(b.setup.disconnect || {}) };
      };
      return b.setup.holdDisconnect ? new Promise((done) => (b.release = () => done(forget()))) : forget();
    }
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
        name: 'settings-hosting-accounts',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The settings dialog did not bundle');
  return chunk.code;
}

type Bridge = { calls: Array<[string, ...unknown[]]> };

const ACCOUNTS: Setup['accounts'] = {
  cloudflare: [{ id: 'hc_cf', name: 'Studio', method: 'token' }],
  netlify: [{ id: 'hc_nl', name: 'Corner Client', method: 'oauth' }],
  vercel: [
    { id: 'hc_v1', name: 'Sam', method: 'token' },
    { id: 'hc_v2', name: 'Sam', method: 'token' }
  ]
};

describe.skipIf(!browserInstalled)('connected hosting accounts in App settings (#4186)', { timeout: 30_000 }, () => {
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

  const mount = async (setup: Setup) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${bridge(setup)}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([g, p]) => (globalThis as unknown as { mount(g: boolean, p: Setup['project'] | null): void }).mount(g, p), [
      !!setup.guest,
      setup.project ?? null
    ] as const);
  };
  const calls = (path: string) =>
    page.evaluate((p) => (globalThis as unknown as { bridge: Bridge }).bridge.calls.filter((c) => c[0] === p).map((c) => c.slice(1)), path);
  const rows = () => page.locator('[data-testid="settings-hosting-account"] .settings-row-label');
  const question = () => page.getByRole('dialog', { name: /^(Disconnect|Sign out of) / });

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('lists every account by host, a Cloudflare connection by every account it reaches', async () => {
    await mount({ accounts: ACCOUNTS, reach: { hc_cf: ['Studio', 'Agency Client'] } });
    await expect.poll(() => rows().allTextContents()).toEqual(['Studio and Agency Client', 'Corner Client', 'Sam (1)', 'Sam (2)']);
    expect(await page.locator('[data-testid="settings-hosting"] h3').allTextContents()).toEqual([
      expect.stringContaining('Cloudflare'),
      expect.stringContaining('Netlify'),
      expect.stringContaining('Vercel')
    ]);
  });

  it('keeps the saved name, and says so, when Cloudflare cannot be asked', async () => {
    await mount({ accounts: { cloudflare: ACCOUNTS.cloudflare } });
    await page.getByText('Only the account it was saved under is named.').waitFor();
    expect(await rows().allTextContents()).toEqual(['Studio']);
  });

  it('asks as Publish does, naming every account reached, and forgets only that connection', async () => {
    await mount({ accounts: { ...ACCOUNTS }, reach: { hc_cf: ['Studio', 'Agency Client'] } });
    const button = page.getByRole('button', { name: 'Disconnect Studio and Agency Client at Cloudflare' });
    await button.click();
    await question().waitFor();
    expect(await question().textContent()).toContain('Disconnect Studio and Agency Client?');
    expect(await question().textContent()).toContain('Projects that publish with these accounts');
    expect(await question().textContent()).toContain('Corner Bakery');
    await question().getByRole('button', { name: 'Cancel' }).click();
    expect(await calls('project.hostingDisconnect')).toEqual([]);

    await button.click();
    await question().getByRole('button', { name: 'Disconnect' }).click();
    await expect.poll(() => rows().allTextContents()).toEqual(['Corner Client', 'Sam (1)', 'Sam (2)']);
    expect(await calls('project.hostingDisconnect')).toEqual([['cloudflare', 'hc_cf']]);
  });

  it('says what a sign-out left at the host, with its page, once the last account is gone', async () => {
    await mount({
      accounts: { netlify: ACCOUNTS.netlify },
      disconnect: { ok: true, warning: 'The access is still live at Netlify.', revokeUrl: 'https://app.netlify.com/apps' }
    });
    await page.getByRole('button', { name: 'Sign out of Corner Client at Netlify' }).click();
    await question().getByRole('button', { name: 'Sign out' }).click();
    await page.getByTestId('settings-hosting-none').waitFor();
    expect(await page.getByTestId('settings-hosting-left-netlify').textContent()).toContain(
      'Corner Client: The access is still live at Netlify.'
    );
    await page.getByRole('button', { name: 'Open authorized applications in Netlify' }).click();
    expect(await calls('app.openExternal')).toEqual([['https://app.netlify.com/apps']]);
  });

  it('keeps the account and says why when it cannot be disconnected', async () => {
    await mount({
      accounts: { netlify: ACCOUNTS.netlify },
      disconnect: { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then disconnect.' }
    });
    await page.getByRole('button', { name: 'Sign out of Corner Client at Netlify' }).click();
    await question().getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('alert').getByText('Wait for the publish under way').waitFor();
    expect(await page.getByText('is no longer connected').count()).toBe(0);
    expect(await rows().allTextContents()).toEqual(['Corner Client']);
  });

  it('with nothing connected, says where accounts are connected', async () => {
    await mount({ accounts: {} });
    expect(await page.getByTestId('settings-hosting-none').textContent()).toBe(
      'No hosting accounts are connected. To connect one, open a project and choose Publish.'
    );
  });

  it('with nothing connected and a project open, hands over to that project’s Publish (#5249)', async () => {
    await mount({ accounts: {}, project: { workspaceKey: 'w1' } });
    expect(await page.getByTestId('settings-hosting-none').textContent()).toBe(
      'No hosting accounts are connected. Connect one in this project’s Publish dialog.'
    );
    await page.getByRole('button', { name: 'Open Publish…' }).click();
    const modal = () =>
      page.evaluate(() => (globalThis as unknown as { store: { getState(): { modal: unknown } } }).store.getState().modal);
    await expect.poll(modal).toMatchObject({ kind: 'export', tab: 'publish' });
    expect(await page.getByTestId('settings-hosting').count()).toBe(0);
  });

  for (const [what, project] of [
    ['open read-only', { workspaceKey: 'w1', readOnly: { reason: 'Open in another window.' } }],
    ['another computer’s, shown to a guest', { workspaceKey: 'remote:j1' }]
  ] as const)
    it(`offers no Publish to open for a project ${what} (#5249)`, async () => {
      await mount({ accounts: {}, project });
      expect(await page.getByTestId('settings-hosting-none').textContent()).toBe(
        'No hosting accounts are connected. To connect one, open a project and choose Publish.'
      );
      expect(await page.getByRole('button', { name: 'Open Publish…' }).count()).toBe(0);
    });

  it('says why the accounts cannot be read, rather than that there are none', async () => {
    await mount({ accounts: {}, statusProblem: 'Saved sign-ins are locked.' });
    await page.getByRole('alert').getByText('Saved sign-ins are locked.').waitFor();
    expect(await page.getByTestId('settings-hosting-none').count()).toBe(0);
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(async () => (await calls('project.hostingStatus')).length).toBe(2);
  });

  it('is this computer’s own accounts while another computer’s project is shown', async () => {
    await mount({ accounts: { netlify: ACCOUNTS.netlify }, guest: true });
    await expect.poll(() => rows().allTextContents()).toEqual(['Corner Client']);
    await page.getByRole('button', { name: 'Sign out of Corner Client at Netlify' }).click();
    expect(await question().textContent()).toContain('Corner Bakery');
    await question().getByRole('button', { name: 'Sign out' }).click();
    await page.getByTestId('settings-hosting-none').waitFor();
  });

  it('forgets nothing when Settings closes under the question', async () => {
    await mount({ accounts: { netlify: ACCOUNTS.netlify } });
    await page.getByRole('button', { name: 'Sign out of Corner Client at Netlify' }).click();
    await question().waitFor();
    await page.evaluate(() => (globalThis as unknown as { unmount(): void }).unmount());
    await question().getByRole('button', { name: 'Sign out' }).click();
    await question().waitFor({ state: 'detached' });
    expect(await calls('project.hostingDisconnect')).toEqual([]);
  });

  const release = () => page.evaluate(() => (globalThis as unknown as { bridge: { release(): void } }).bridge.release());

  it('reads again once a disconnect left under way lands, after the tab is left and opened again', async () => {
    await mount({ accounts: { netlify: ACCOUNTS.netlify }, holdDisconnect: true });
    await page.getByRole('button', { name: 'Sign out of Corner Client at Netlify' }).click();
    await question().getByRole('button', { name: 'Sign out' }).click();
    await expect.poll(async () => (await calls('project.hostingDisconnect')).length).toBe(1);
    await page.getByRole('tab', { name: 'General' }).click();
    await page.getByRole('tab', { name: 'Hosting' }).click();
    await expect.poll(() => rows().allTextContents()).toEqual(['Corner Client']);
    await release();
    await page.getByTestId('settings-hosting-none').waitFor();
  });

  it('asks nothing once the tab is left while the projects are still looked for', async () => {
    await mount({ accounts: { netlify: ACCOUNTS.netlify }, holdUsers: true });
    await page.getByRole('button', { name: 'Sign out of Corner Client at Netlify' }).click();
    await expect.poll(async () => (await calls('project.hostingConnectionUsers')).length).toBe(1);
    await page.getByRole('tab', { name: 'General' }).click();
    await release();
    await page.waitForTimeout(300);
    expect(await question().count()).toBe(0);
  });

  it('warns that more may go with it when Cloudflare cannot say what it reaches', async () => {
    await mount({ accounts: { cloudflare: ACCOUNTS.cloudflare }, guest: true });
    await page.getByRole('button', { name: 'Disconnect Studio at Cloudflare' }).click();
    expect(await question().textContent()).toContain('Any others it reaches are disconnected with it.');
    expect(await calls('project.hostingListSites')).toHaveLength(1);
  });

  it('tells two connections reaching the same accounts apart', async () => {
    await mount({
      accounts: {
        cloudflare: [
          { id: 'hc_1', name: 'Studio', method: 'token' },
          { id: 'hc_2', name: 'Studio', method: 'token' }
        ]
      },
      reach: { hc_1: ['Studio', 'Agency'], hc_2: ['Studio', 'Agency'] }
    });
    await expect.poll(() => rows().allTextContents()).toEqual(['Studio and Agency (1)', 'Studio and Agency (2)']);
    await page.getByRole('button', { name: 'Disconnect Studio and Agency (2) at Cloudflare' }).click();
    expect(await question().textContent()).toContain('Disconnect Studio and Agency (2)?');
    await question().getByRole('button', { name: 'Disconnect' }).click();
    await expect.poll(() => calls('project.hostingDisconnect')).toEqual([['cloudflare', 'hc_2']]);
  });

  it('drops a sign-in Cloudflare ends as its accounts are asked for, and says why', async () => {
    await mount({ accounts: { cloudflare: ACCOUNTS.cloudflare }, ends: 'hc_cf' });
    await page.getByTestId('settings-hosting-none').waitFor();
    await page.getByText('Cloudflare ended that sign-in.').waitFor();
  });

  const TWO: Setup['accounts'] = {
    cloudflare: [
      { id: 'hc_1', name: 'Studio', method: 'token' },
      { id: 'hc_2', name: 'Studio', method: 'token' }
    ]
  };

  it('numbers the question as the rows are, for one asked before Cloudflare has answered', async () => {
    await mount({ accounts: TWO, reach: { hc_1: ['Studio', 'Agency'], hc_2: ['Studio', 'Agency'] }, holdReach: true });
    await page.getByRole('button', { name: 'Disconnect Studio (2) at Cloudflare' }).click();
    await page.evaluate(() => (globalThis as unknown as { bridge: { held: (() => void)[] } }).bridge.held.forEach((answer) => answer()));
    await question().waitFor();
    expect(await question().textContent()).toContain('Disconnect Studio and Agency (2)?');
  });

  it('still says why a sign-in ended when another connection’s read fails too', async () => {
    await mount({ accounts: TWO, ends: 'hc_1' });
    await expect.poll(() => rows().count()).toBe(1);
    await page.getByText('Cloudflare ended that sign-in.').waitFor();
  });

  it('puts each connection’s own saved account first, so two reaching the same ones differ', async () => {
    await mount({
      accounts: {
        cloudflare: [
          { id: 'hc_1', name: 'Studio', method: 'token' },
          { id: 'hc_2', name: 'Agency', method: 'token' }
        ]
      },
      reach: { hc_1: ['Studio', 'Agency'], hc_2: ['Studio', 'Agency'] }
    });
    await expect.poll(() => rows().allTextContents()).toEqual(['Studio and Agency', 'Agency and Studio']);
  });
});
