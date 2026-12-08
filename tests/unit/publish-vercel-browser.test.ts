/**
 * Vercel's card on Publish to web (#2501) in a real browser, with the app's own styles: its mark in both appearances,
 * connecting a token, choosing a team and a project or making one, disconnecting, and Publish held back while the
 * target is being changed.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { HOST_MARK_PATHS } from '@shared/host-marks';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://publish-vercel.test';
const TOKEN = 'vercel-test-token-0123456789';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ExportModal } from ${renderer('panels/ExportModal')};`,
  `import { ConfirmHost } from ${renderer('components/ConfirmDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'export' }, keptSamples: [], snapshot: { state: window.__handover ? { ...window.__project, handover: window.__handover } : window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  'let root;',
  "const show = () => flushSync(() => (root = createRoot(document.getElementById('root'))).render(h('div', null, h(ExportModal), h(ConfirmHost))));",
  'show();',
  "window.__setVisibility = (v) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state: { ...s.snapshot.state, site: { ...s.snapshot.state.site, visibility: v === 'public' ? undefined : v } } } })));",
  // The dialog closed and opened again.
  'window.__reopen = () => (flushSync(() => root.unmount()), show());'
].join('\n');

/**
 * The preload bridge with Vercel's calls answered as the main process answers them, each recorded on window.__calls. A
 * call named in window.__hold waits until the test calls window.__release(name).
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__connected = [];
  window.__binding = null;
  window.__hold = [];
  const held = {};
  window.__release = (name) => (held[name] ?? []).splice(0).forEach((resolve) => resolve());
  const answer = async (name, args, f) => {
    window.__calls.push([name, ...args]);
    if (window.__hold.includes(name)) await new Promise((resolve) => (held[name] ??= []).push(resolve));
    const result = f();
    window.__done.push(name);
    return result;
  };
  window.__accounts = [{ id: 'user-1', name: 'ada' }, { id: 'team_harbour', name: 'Harbour Team' }];
  window.__sites = [
    { id: 'prj_notes', name: 'ada-notes', accountId: 'user-1', kind: 'site', url: null },
    { id: 'prj_docs', name: 'harbour-docs', accountId: 'team_harbour', kind: 'site', url: null },
    { id: 'prj_harbour', name: 'harbour-lane', accountId: 'team_harbour', kind: 'site', url: 'https://harbour-lane.vercel.app/' }
  ];
  window.__done = [];
  const connections = () => ['cloudflare', 'netlify', 'vercel'].map((provider) => ({ provider, available: true, connected: window.__connected.includes(provider), accounts: window.__connected.includes(provider) ? (window.__hostAccounts ?? [{ id: 'hc_0e0123456789abcdef012345', name: 'ada', method: 'token' }]) : [], capabilities: { targets: provider === 'cloudflare' ? { pages: { modes: ['static'], env: false, domains: false } } : { site: { modes: ['static'], env: false, domains: false } } } }));
  let bindings = 0;
  const calls = {
    hostingStatus: () => answer('status', [], () => ({ ok: true, connections: connections() })),
    hostingBinding: async () => ({ ok: true, binding: window.__binding }),
    // Named destinations (#4559): none here.
    hostingDestinations: async () => ({ ok: true, destinations: [] }),
    // Several accounts (#2653): window.__hostAccounts, each connection's listing in window.__listings by its ID, and the
    // account a token connects in window.__nextAccount.
    hostingConnect: (...a) => answer('connect', a, () => window.__connectFails ?? (window.__connected.push('vercel'), window.__nextAccount && window.__hostAccounts.push(window.__nextAccount), { ok: true, connection: connections().find((c) => c.provider === 'vercel'), connectionId: window.__nextAccount?.id ?? 'hc_0e0123456789abcdef012345', accounts: window.__accounts })),
    hostingDisconnect: (...a) => answer('disconnect', a, () => {
      if (window.__hostAccounts) window.__hostAccounts = window.__hostAccounts.filter((x) => x.id !== a[1]);
      if (!window.__hostAccounts?.length) window.__connected = window.__connected.filter((p) => p !== a[0]);
      return { ok: true, connection: connections().find((c) => c.provider === 'vercel'), connectionId: a[1], accounts: [] };
    }),
    hostingListSites: (...a) => answer('list', a, () => window.__listFails ?? window.__listings?.[a[1]] ?? { ok: true, connectionId: 'hc_0e0123456789abcdef012345', accounts: window.__accounts, sites: window.__sites }),
    // As main/controller.ts answers: the new site is in the account it was asked for.
    hostingCreateSite: (provider, accountId, name, kind) => answer('create', [provider, accountId, name, kind], () => window.__createFails ?? { ok: true, connectionId: 'hc_0e0123456789abcdef012345', site: { id: 'prj_new', name, accountId, kind: 'site', url: null } }),
    // An answer a test queues in window.__bindAnswers first (a site serving something else, #2656), then the target saved.
    hostingSetBinding: (...a) => answer('bind', a, () => window.__bindAnswers?.shift() ?? ({ ok: true, binding: (window.__binding = { ...a[0], id: 'hb_00000000000000000000000' + ++bindings, receipt: null }) })),
    // The link files in the project (#4561): none unless a test puts them in window.__links.
    hostingDetectLinks: (...a) => answer('detect', a, () => window.__links ? { ...window.__links, links: window.__links.links.filter((l) => !a[1] || l.hint.provider === a[1]) } : { ok: true, links: [] }),
    hostingPublish: (...a) => answer('publish', a, () => window.__published ?? ({ ok: false, code: 'failed', message: 'Not now.', warnings: [] })),
    hostingProductionUrl: async () => ({ ok: true, url: 'https://harbour-lane.vercel.app/' }),
    staticExportEndpoints: async () => ({ ok: true, routes: [] }),
    publicEnv: async () => ({ ok: true, variables: [] }),
    reviewEditions: async () => [],
    // Git, the destination beside the hosts, reads its connection and author as the dialog opens: none here.
    gitRemoteStatus: async () => ({ ok: true, remote: null }),
    gitPublicationAuthor: async () => ({ ok: true, saved: null, suggested: {} })
  };
  const project = new Proxy({}, { get: (_, key) => calls[key] ?? any('project.' + String(key)) });
  const app = new Proxy({}, { get: (_, key) => (key === 'openExternal' ? async (url) => void window.__calls.push(['open', url]) : any('app.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'on' ? () => () => {} : key === 'then' ? undefined : any(String(key))) });
`;

async function bundle(): Promise<{ script: string; styles: string }> {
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
        name: 'publish-vercel',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Publish dialog did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('Vercel on Publish to web (#2501)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const project = JSON.stringify(createStarterState('blank', 'Harbour Lane Studio', false)).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /**
   * `choose`: show Vercel's card, by its option under Where to publish or, for a project that already publishes there, by Change on the target
   * (where the destinations fold once one is chosen); false leaves the host the dialog shows by itself.
   */
  const open = async (setup = '', choose = true) => {
    page = await (await browser.newContext({ viewport: { width: 1100, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}${setup}window.__project = ${project}; if (window.__protect) Object.assign(window.__project.site, { visibility: 'password', baseUrl: 'https://harbour-lane.vercel.app' }); if (window.__address) window.__project.site.baseUrl = window.__address;</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    // Not chosen: the card may be folded away behind the target's Change, with Publish on the target (#2866).
    await (choose ? showVercel(setup.includes('window.__binding = {')) : card().waitFor({ state: 'attached' }));
  };
  const card = () => page.getByTestId('vercel-host');
  /**
   * Vercel shows by itself only where the project publishes there, or it is the first host connected: chosen here. A
   * target that can be published to folds the destinations behind its Change, which opens them on its own host.
   */
  const showVercel = async (bound = false) => {
    if (bound) await change();
    else await chooseDestination('Vercel');
    await card().waitFor();
  };
  /** Change where it publishes, the target card's last line once a destination is settled (#2866). */
  const change = () => page.getByTestId('publish-target').getByRole('button', { name: 'Change where it publishes', exact: true }).click();
  /** Where to publish: a select-only combobox whose options are the destinations (#2866). */
  const destinations = () => page.getByTestId('publish-destination').getByRole('combobox');
  /** A destination's option, read whether or not the list is open: its list is in the body (#3774). */
  const destination = (name: string) =>
    page.getByTestId('publish-destination-list').getByRole('option', { name, exact: true, includeHidden: true });
  const chooseDestination = async (name: string) => {
    if ((await destinations().getAttribute('aria-expanded')) !== 'true') await destinations().click();
    await page.getByTestId('publish-destination-list').getByRole('option', { name, exact: true }).click();
  };
  /** A destination can be chosen: the select is free and the option itself isn't unavailable. */
  const choosable = async (name: string) =>
    !(await destinations().isDisabled()) && (await destination(name).getAttribute('aria-disabled')) !== 'true';
  /** The projects listed, by name, and the one this project publishes to: read whether or not their fold is open (#2866). */
  const projects = () => card().getByTestId('vercel-projects');
  const projectNames = () => projects().locator('li strong').allTextContents();
  const inUse = async () => (await projects().locator('li.is-bound strong').textContent()) ?? '';
  const account = () => page.getByTestId('vercel-account').innerText();
  const button = (name: string) => card().getByRole('button', { name, exact: true });
  /**
   * A listed project's own button, Use this site (one published to before) or Replace this site…, named with its project
   * (#2866 design pass): the list is folded
   * under Use a site already on Vercel, since making a new site leads (#2866). Counted whether or not the fold is open.
   */
  const useButton = (name: string) =>
    projects()
      .locator('li', { has: page.locator('strong', { hasText: new RegExp(`^${name}$`) }) })
      .getByRole('button', { name: new RegExp(`^(Use this site|Replace this site…) ${name}$`), includeHidden: true });
  /** Opens the fold of the projects already on Vercel, if it is closed. */
  const openProjects = async () => {
    const fold = card().getByTestId('vercel-projects-fold');
    if ((await fold.getAttribute('open')) === null) await fold.locator('summary').click();
  };
  const useProject = async (name: string) => (await openProjects(), await useButton(name).click());
  /** Reads the projects again: Check again, at the foot of the fold. */
  const checkAgain = async () => (await openProjects(), await button('Check again').click());
  const calls = (name: string) => page.evaluate<unknown[][]>(`window.__calls.filter((c) => c[0] === '${name}').map((c) => c.slice(1))`);
  const done = (name: string) => page.evaluate<number>(`window.__done.filter((n) => n === '${name}').length`);
  const focused = () => page.evaluate('document.activeElement?.labels?.[0]?.textContent ?? document.activeElement?.textContent');
  /** Publish, Publish again or Publishing…: not Change where it publishes, the card's last line (#2866). */
  const publish = () => page.getByTestId('publish-target').getByRole('button', { name: /^Publish/ });
  const CONNECTED = "window.__connected = ['vercel'];";
  const BOUND =
    "window.__binding = { id: 'hb_0123456789abcdef01234567', connectionId: 'hc_0e0123456789abcdef012345', provider: 'vercel', accountId: 'team_harbour', kind: 'site', siteId: 'prj_harbour', siteName: 'harbour-lane', mode: 'static', receipt: null };";

  it('draws the Vercel mark in the text’s colour, light and dark, beside its name', async () => {
    // The destination select draws the chosen host's mark beside its name; the card's head under it no longer draws it
    // again (#2866), only naming the region for readers of it alone.
    await open(CONNECTED);
    const chosen = destinations();
    const mark = chosen.locator('svg[data-host-mark="vercel"]');
    expect(await chosen.locator('.option-select-name').innerText()).toBe('Vercel');
    expect(await mark.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(await mark.getAttribute('aria-hidden')).toBe('true');
    expect(await page.getByRole('group', { name: 'Vercel' }).count()).toBe(1);
    expect(await mark.locator('path').getAttribute('d')).toBe(HOST_MARK_PATHS.vercel);
    const colours: string[] = [];
    for (const scheme of ['light', 'dark']) {
      await page.evaluate(`void (document.documentElement.dataset.appearance = '${scheme}')`);
      const [fill, text] = await page.evaluate<string[]>(
        `[getComputedStyle(document.querySelector('[data-testid="publish-destination"] [role="combobox"] svg[data-host-mark="vercel"] path')).fill, getComputedStyle(document.querySelector('[data-testid="publish-destination"] [role="combobox"] .option-select-name')).color]`
      );
      expect(fill).toBe(text);
      colours.push(fill);
      const box = (await mark.boundingBox())!;
      // The select's size for every destination's mark.
      expect([box.width, box.height]).toEqual([16, 16]);
    }
    expect(colours[0]).not.toBe(colours[1]);
  });

  describe('a Vercel link already in the project (#4561)', () => {
    const target = (siteId: string, siteName: string, accountId: string, accountName: string) => ({
      provider: 'vercel',
      accountId,
      accountName,
      kind: 'site',
      siteId,
      siteName,
      mode: 'static',
      connectionId: 'hc_0e0123456789abcdef012345'
    });
    const HARBOUR = target('prj_harbour', 'harbour-lane', 'team_harbour', 'Harbour Team');
    const links = (state: string, targets: unknown[], hint: Record<string, unknown> = { projectName: 'harbour-lane' }) =>
      `window.__links = ${JSON.stringify({
        ok: true,
        links: [
          {
            hint: {
              provider: 'vercel',
              file: '.vercel/project.json',
              kind: 'site',
              siteId: 'prj_harbour',
              siteName: hint.projectName,
              ...hint
            },
            state,
            targets
          }
        ]
      })};`;
    const offer = () => page.getByTestId('publish-link');

    it('offers the project it names with one click, choosing it as a listed project is, and none once there is a target', async () => {
      await open(`${CONNECTED}${links('ready', [HARBOUR])}`, false);
      await offer().waitFor();
      expect(await offer().innerText()).toContain(
        '.vercel/project.json links this project to the Vercel project harbour-lane, in Harbour Team.'
      );
      // Each host asked on its own, so one slow to answer never holds up another's offer.
      expect(await calls('detect')).toEqual([
        ['static', 'cloudflare'],
        ['static', 'netlify'],
        ['static', 'vercel']
      ]);
      // Offered, never chosen on its own.
      expect(await calls('bind')).toEqual([]);
      await offer().getByRole('button', { name: 'Use this site', exact: true }).click();
      await expect.poll(() => calls('bind')).toEqual([[HARBOUR, { onlyUnboundIn: 'w1' }]]);
      // Chosen: the saved target comes first, and the offer goes.
      await page.getByTestId('publish-links').waitFor({ state: 'detached' });
    });

    it('asks which project when more than one account has it, and confirms one the file names no team for', async () => {
      const other = target('prj_harbour', 'harbour-lane', 'user-1', 'ada');
      await open(`${CONNECTED}${links('confirm', [HARBOUR, other])}`, false);
      await offer().waitFor();
      expect(await offer().innerText()).toContain('which more than one connected account can publish to. Choose which one to use.');
      const choose = offer().getByRole('button', { name: 'Use this site', exact: true });
      // Nothing is chosen until the author says which.
      expect(await choose.isDisabled()).toBe(true);
      await offer().getByRole('radio', { name: 'harbour-lane in ada' }).check();
      await choose.click();
      await expect.poll(() => calls('bind')).toEqual([[other, { onlyUnboundIn: 'w1' }]]);
    });

    it('says to connect Vercel when no account is connected, and shows its controls from another host', async () => {
      await open(links('not-connected', [], { projectName: undefined }));
      await chooseDestination('Netlify');
      await card().waitFor({ state: 'detached' });
      await offer().waitFor();
      expect(await offer().innerText()).toContain(
        '.vercel/project.json links this project to the Vercel project prj_harbour. Connect Vercel below to publish there.'
      );
      expect(await offer().getByRole('button', { name: 'Use this site' }).count()).toBe(0);
      await offer().getByRole('button', { name: 'Show Vercel', exact: true }).click();
      await card().waitFor();
      expect(await calls('bind')).toEqual([]);
    });

    it('confirms the one project found when the file names no team, nothing chosen until the author says so', async () => {
      await open(`${CONNECTED}${links('confirm', [HARBOUR], { projectName: 'harbour-lane', accountId: undefined })}`, false);
      await offer().waitFor();
      expect(await offer().innerText()).toContain('The file doesn’t say which account it is in, so check that this is the one.');
      const radio = offer().getByRole('radio', { name: 'harbour-lane in Harbour Team' });
      const choose = offer().getByRole('button', { name: 'Use this site', exact: true });
      expect(await radio.isChecked()).toBe(false);
      expect(await choose.isDisabled()).toBe(true);
      await radio.check();
      await choose.click();
      await expect.poll(() => calls('bind')).toEqual([[HARBOUR, { onlyUnboundIn: 'w1' }]]);
    });

    it('asks before replacing what the project serves, from its host, and keeps the import’s guard as the author agrees', async () => {
      const live = { deployId: 'dpl_theirs', deployedAt: '2026-11-20T09:30:00.000Z', url: 'https://harbour-lane.vercel.app/' };
      const asked = { ok: false, code: 'live-elsewhere', message: 'harbour-lane already has a live site.', siteName: 'harbour-lane', live };
      await open(
        `window.__connected = ['vercel', 'netlify']; window.__bindAnswers = [${JSON.stringify(asked)}];${links('ready', [HARBOUR])}`
      );
      // Another host shown: importing shows the project's own, where what it serves is asked about.
      await chooseDestination('Netlify');
      await card().waitFor({ state: 'detached' });
      await offer().getByRole('button', { name: 'Use this site', exact: true }).click();
      const prompt = page.getByTestId('publish-replace-target');
      await prompt.waitFor();
      await card().waitFor();
      // A second import waits on the answer.
      expect(await offer().getByRole('button', { name: 'Use this site', exact: true }).isDisabled()).toBe(true);
      await prompt.getByRole('button', { name: 'Replace on next publish', exact: true }).click();
      await expect
        .poll(() => calls('bind'))
        .toEqual([
          [HARBOUR, { onlyUnboundIn: 'w1' }],
          [HARBOUR, { replaceLive: 'dpl_theirs', onlyUnboundIn: 'w1' }]
        ]);
      await page.getByTestId('publish-links').waitFor({ state: 'detached' });
    });
  });

  it('connects a token with Enter, links to Vercel’s token settings, and says who is connected', async () => {
    await open();
    expect(await account()).toBe('Not connected');
    await button('Create an access token in Vercel').click();
    expect(await calls('open')).toEqual([['https://vercel.com/account/tokens']]);
    // Nothing to test yet: the button says so instead of answering with an error (#3778).
    expect(await button('Test and connect').getAttribute('aria-disabled')).toBe('true');
    expect(await card().getByRole('alert').count()).toBe(0);
    expect(await calls('connect')).toEqual([]);
    const token = card().getByLabel('Access token', { exact: true });
    expect(await token.getAttribute('type')).toBe('password');
    await token.press('Enter');
    expect(await card().getByRole('alert').count()).toBe(0);
    expect(await calls('connect')).toEqual([]);
    await token.fill(TOKEN);
    await token.press('Enter');
    await expect.poll(account).toBe('Connected as ada');
    expect(await calls('connect')).toEqual([['vercel', TOKEN]]);
    // The token field is gone, and the focus is on the account to publish for.
    await expect.poll(focused).toBe('Account or team');
    expect(await page.locator('body').innerHTML()).not.toContain(TOKEN);
  });

  it('shows the project the handover names first, marked, in the account that holds it (#2655)', async () => {
    await open(
      `${CONNECTED}window.__handover = { schemaVersion: 1, note: '', published: { provider: 'vercel', kind: 'site', siteName: 'harbour-lane', accountName: 'Harbour Team' } };`
    );
    const scope = card().getByLabel('Account or team');
    await scope.waitFor();
    // Not the first account the token reaches: the team that holds the project the handover names.
    expect(await scope.inputValue()).toBe('team_harbour');
    // First, marked, and ready to use: nothing is chosen until it is.
    await expect.poll(projectNames).toEqual(['harbour-lane', 'harbour-docs']);
    expect(await projects().locator('li').first().getByTestId('vercel-was-published').innerText()).toBe('Published here before');
    expect(await projects().getByTestId('vercel-was-published').count()).toBe(1);
    expect(await useButton('harbour-lane').count()).toBe(1);
    expect(await calls('bind')).toEqual([]);
    expect(await card().getByTestId('vercel-published-missing').count()).toBe(0);
    // Its Use this site leads the card, not Create site, whose name is left for the author to give (#3070).
    expect(await useButton('harbour-lane').innerText()).toBe('Use this site');
    expect(await card().locator('.btn-primary').allInnerTexts()).toEqual(['Use this site']);
    expect(await card().getByLabel('Your website’s address').inputValue()).toBe('');
    expect(await useButton('harbour-docs').innerText()).toBe('Replace this site…');
    // Another account shown: making a site leads there again, under the website's own name.
    await scope.selectOption('user-1');
    await expect.poll(() => card().locator('.btn-primary').allInnerTexts()).toEqual(['Create site']);
    expect(await card().getByLabel('Your website’s address').inputValue()).toBe('harbour-lane-studio');
    await scope.selectOption('team_harbour');
    await expect.poll(() => card().locator('.btn-primary').allInnerTexts()).toEqual(['Use this site']);
    // Chosen at once: main finds it is the site the note names, so nothing is asked.
    await useButton('harbour-lane').click();
    await expect.poll(() => calls('bind')).toHaveLength(1);
    expect((await calls('bind'))[0]).toEqual([
      expect.objectContaining({ provider: 'vercel', accountId: 'team_harbour', siteId: 'prj_harbour', siteName: 'harbour-lane' })
    ]);
  });

  it('says a project the handover names may need an invitation when the token does not list it (#2655)', async () => {
    await open(
      `${CONNECTED}window.__handover = { schemaVersion: 1, note: 'Hi', published: { provider: 'vercel', kind: 'site', siteName: 'old-shop', accountName: 'Harbour Team' } };`
    );
    await card().getByLabel('Account or team').waitFor();
    const missing = card().getByTestId('vercel-published-missing');
    expect(await missing.innerText()).toContain('old-shop');
    expect(await missing.innerText()).toContain('invited to the account that holds it');
    await expect.poll(projectNames).toEqual(['ada-notes']);
    expect(await projects().getByTestId('vercel-was-published').count()).toBe(0);
    // Not listed: making a site leads, under the website's own name, as for any website (#3070).
    expect(await card().locator('.btn-primary').allInnerTexts()).toEqual(['Create site']);
    expect(await card().getByLabel('Your website’s address').inputValue()).toBe('harbour-lane-studio');
  });

  it('marks nothing and says nothing without a handover (#2655)', async () => {
    await open(CONNECTED);
    await card().getByLabel('Account or team').waitFor();
    expect(await card().getByTestId('vercel-published-missing').count()).toBe(0);
    await expect.poll(projectNames).toEqual(['ada-notes']);
    expect(await projects().getByTestId('vercel-was-published').count()).toBe(0);
  });

  it('empties the field as a refused token is sent, says why, and puts the focus back in it', async () => {
    await open(
      "window.__connectFails = { ok: false, code: 'auth-rejected', message: 'Vercel refused the token: it may have expired or been revoked.' };"
    );
    await card().getByLabel('Access token', { exact: true }).fill(TOKEN);
    await button('Test and connect').click();
    await expect.poll(() => card().getByRole('alert').innerText()).toContain('Vercel refused the token');
    // Never kept once sent (#2866), whatever Vercel answers: the field is empty, and has the focus for another.
    expect(await card().getByLabel('Access token', { exact: true }).inputValue()).toBe('');
    await expect
      .poll(() => page.evaluate('document.activeElement?.id'))
      .toBe(await card().getByLabel('Access token', { exact: true }).getAttribute('id'));
    expect(await card().getByLabel('Access token', { exact: true }).getAttribute('aria-invalid')).toBe('true');
    expect(await account()).toBe('Not connected');
  });

  it('lists each account’s own projects, and publishes to the one chosen', async () => {
    await open(CONNECTED);
    const scope = card().getByLabel('Account or team');
    await scope.waitFor();
    await expect.poll(projectNames).toEqual(['ada-notes']);
    await scope.selectOption('team_harbour');
    await expect.poll(projectNames).toEqual(['harbour-docs', 'harbour-lane']);
    // Listing them chooses nothing.
    expect(await calls('bind')).toEqual([]);
    await useProject('harbour-lane');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to harbour-lane on Vercel (ada)');
    // With the connection the projects were listed with.
    expect(await calls('bind')).toEqual([
      [
        {
          provider: 'vercel',
          accountId: 'team_harbour',
          kind: 'site',
          siteId: 'prj_harbour',
          siteName: 'harbour-lane',
          mode: 'static',
          accountName: 'Harbour Team',
          connectionId: 'hc_0e0123456789abcdef012345'
        }
      ]
    ]);
    // The destinations fold once it is chosen; opened again, the project in use is marked and offers no Use.
    await change();
    await expect.poll(inUse).toBe('harbour-lane');
    expect(await projects().locator('li.is-bound').textContent()).toContain('Publishing here');
    expect(await useButton('harbour-lane').count()).toBe(0);
  });

  const CLIENT_ID = 'hc_0c0123456789abcdef012345';
  /** Two Vercel accounts connected (#2653): Ada's own, and Client Co's, which reaches a team and project of its own. */
  const TWO = `window.__connected = ['vercel']; window.__hostAccounts = [{ id: 'hc_0e0123456789abcdef012345', name: 'ada', method: 'token' }, { id: '${CLIENT_ID}', name: 'Client Co', method: 'token' }]; window.__listings = { '${CLIENT_ID}': { ok: true, connectionId: '${CLIENT_ID}', accounts: [{ id: 'team_client', name: 'Client team' }], sites: [{ id: 'prj_client', name: 'client-site', accountId: 'team_client', kind: 'site', url: null }] } };`;
  const accountPicker = () => card().getByLabel('Connected account');

  it('lists each connected account, opens on the one the project publishes with, and chooses a site with another', async () => {
    await open(TWO + BOUND);
    await expect
      .poll(() => accountPicker().locator('option').allInnerTexts())
      .toEqual(['ada (this website publishes with it)', 'Client Co']);
    expect(await accountPicker().inputValue()).toBe('hc_0e0123456789abcdef012345');
    await expect.poll(account).toBe('Connected as ada');
    // The card names the account and the site it publishes to.
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to harbour-lane on Vercel (ada)');
    await expect.poll(inUse).toBe('harbour-lane');

    // The client's account: its own projects, listed with its connection; nothing of Ada's is shown or chosen.
    await accountPicker().selectOption(CLIENT_ID);
    await expect.poll(projectNames).toEqual(['client-site']);
    expect((await calls('list')).at(-1)).toEqual(['vercel', CLIENT_ID]);
    expect(await page.getByTestId('vercel-missing').count()).toBe(0);
    expect(await projects().locator('li.is-bound').count()).toBe(0);
    await useProject('client-site');
    expect((await calls('bind')).at(-1)).toEqual([
      {
        provider: 'vercel',
        accountId: 'team_client',
        kind: 'site',
        siteId: 'prj_client',
        siteName: 'client-site',
        mode: 'static',
        accountName: 'Client team',
        connectionId: CLIENT_ID
      }
    ]);
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to client-site on Vercel (Client Co)');
    expect(await publish().getAttribute('aria-disabled')).toBeNull();
  });

  it('disconnects the account shown alone, and asks for a connected account for a project bound to it', async () => {
    await open(
      TWO +
        BOUND.replace('hc_0e0123456789abcdef012345', CLIENT_ID)
          .replace("'team_harbour'", "'team_client'")
          .replace("'prj_harbour'", "'prj_client'")
          .replace("'harbour-lane'", "'client-site'")
    );
    await expect.poll(() => accountPicker().inputValue()).toBe(CLIENT_ID);
    await expect.poll(inUse).toBe('client-site');
    await button('Disconnect').click();
    await page
      .getByRole('dialog', { name: /^Disconnect / })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click();
    expect(await calls('disconnect')).toEqual([['vercel', CLIENT_ID]]);
    // Ada's account stays connected, and is shown next with its own projects.
    await expect.poll(account).toBe('Connected as ada');
    expect(await accountPicker().count()).toBe(0);
    await expect.poll(() => card().getByLabel('Account or team').inputValue()).toBe('user-1');
    expect((await calls('list')).at(-1)).toEqual(['vercel', 'hc_0e0123456789abcdef012345']);
    // The project keeps its site, and asks for an account in place of publishing with another.
    const target = page.getByTestId('publish-target');
    await expect
      .poll(() => target.innerText())
      .toContain(
        'The Vercel account this website published with is no longer connected. Choose a connected account below, then choose the site again.'
      );
    expect(await target.innerText()).toContain('Publishes to client-site on Vercel');
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
    await publish().click({ force: true });
    await page.waitForTimeout(300);
    expect(await calls('publish')).toEqual([]);
  });

  it('connects another account beside the first, and says a browser sign-in would use the account signed in there', async () => {
    await open(
      CONNECTED +
        "window.__hostAccounts = [{ id: 'hc_0e0123456789abcdef012345', name: 'ada', method: 'oauth' }]; window.__nextAccount = { id: '" +
        CLIENT_ID +
        "', name: 'Client Co', method: 'token' };"
    );
    await card().getByLabel('Account or team').waitFor();
    expect(await card().getByLabel('Access token', { exact: true }).count()).toBe(0);
    await button('Add another account').click();
    expect(await card().getByTestId('host-account-signin').innerText()).toBe(
      'Signing in through the browser uses the account the browser is already signed in to at Vercel. To connect another account, sign out of Vercel in the browser first, or paste a token for it.'
    );
    // One heading, the token made before it is pasted, and Cancel beside Test and connect (#3082).
    expect(await card().locator('.host-accounts-heading').innerText()).toBe('Add another Vercel account');
    expect(await card().innerText()).not.toMatch(/the other account|stays connected/i);
    const steps = card().getByRole('list', { name: 'Add another Vercel account', exact: true }).locator(':scope > li');
    expect(await steps.count()).toBe(2);
    expect(
      await steps
        .nth(0)
        .getByRole('button', { name: /Create an access token in Vercel/ })
        .count()
    ).toBe(1);
    expect(await steps.nth(1).getByLabel('Access token', { exact: true }).count()).toBe(1);
    expect(await card().locator('.host-panel-row > button').allInnerTexts()).toEqual(['Test and connect', 'Cancel']);
    // Cancelled: closed, with nothing typed kept or said of it, and focus back on what opened it.
    expect(await button('Test and connect').getAttribute('aria-disabled')).toBe('true');
    await card().getByLabel('Access token', { exact: true }).fill('typed-then-cancelled');
    expect(await button('Test and connect').getAttribute('aria-disabled')).toBeNull();
    await card().locator('.host-panel-row').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => card().getByLabel('Access token', { exact: true }).count()).toBe(0);
    await expect.poll(() => page.evaluate('document.activeElement?.dataset.testid')).toBe('host-account-add');
    expect(await card().getByRole('alert').count()).toBe(0);
    await button('Add another account').click();
    expect(await card().getByLabel('Access token', { exact: true }).inputValue()).toBe('');
    await card().getByLabel('Access token', { exact: true }).fill(TOKEN);
    await card().getByLabel('Access token', { exact: true }).press('Enter');
    // Another account, never in place of the first: no connection is named to be replaced.
    expect(await calls('connect')).toEqual([['vercel', TOKEN]]);
    await expect.poll(() => accountPicker().locator('option').allInnerTexts()).toEqual(['ada', 'Client Co']);
    expect(await accountPicker().inputValue()).toBe(CLIENT_ID);
    expect(await card().getByLabel('Access token', { exact: true }).count()).toBe(0);
  });

  it('opens on the account of the project in use, and says when the token no longer reaches it', async () => {
    await open(CONNECTED + BOUND);
    await expect.poll(() => card().getByLabel('Account or team').inputValue()).toBe('team_harbour');
    await expect.poll(inUse).toBe('harbour-lane');
    expect(await page.getByTestId('vercel-missing').count()).toBe(0);
    await page.context().close();
    await open(CONNECTED + BOUND + 'window.__sites = window.__sites.slice(0, 1);');
    await expect.poll(() => page.getByTestId('vercel-missing').innerText()).toContain('harbour-lane');
  });

  /** Publish to the project bound, stopped before building with `answer`. The site's address is set, so none is asked for. */
  const publishStopped = async (answer: object) => {
    await page.evaluate(`window.__published = ${JSON.stringify({ warnings: [], ...answer, ok: false })}`);
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    await publish().click();
    await expect.poll(async () => (await calls('publish')).length).toBe(1);
  };
  const ADDRESS = "window.__address = 'https://harbour-lane.vercel.app';";
  const REFUSED = { code: 'auth-rejected', message: 'Vercel refused the token: it may have expired or been revoked.' };

  it('says a refused token once, in the account row with Replace token and Check again, never as connected (#3073)', async () => {
    await open(CONNECTED + BOUND + ADDRESS, false);
    await publishStopped(REFUSED);
    await expect.poll(account).toBe('Vercel refused the saved token for ada');
    expect(await card().locator('.host-panel-state.is-connected').count()).toBe(0);
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('refused');
    expect(await card().innerText()).not.toContain('revoked');
    expect(await button('Check again').count()).toBe(1);
    // Replace token leads: the one filled button on the card.
    expect(await card().locator('.btn-primary').allInnerTexts()).toEqual(['Replace token']);
    // A new token takes the refused one's place, for the same account: nothing of the refusal is left.
    await button('Replace token').click();
    // Two steps (#3082): the token is made, then pasted; no other account is added meanwhile.
    expect(
      await card()
        .locator('.host-steps > li')
        .nth(0)
        .getByRole('button', { name: /Create an access token in Vercel/ })
        .count()
    ).toBe(1);
    expect(await card().locator('.host-steps > li').nth(1).getByLabel('Access token', { exact: true }).count()).toBe(1);
    expect(await card().locator('.host-steps > li').count()).toBe(2);
    expect(await card().getByTestId('host-account-add').count()).toBe(0);
    await card().getByLabel('Access token', { exact: true }).fill(TOKEN);
    await button('Test and connect').click();
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    expect((await calls('connect')).at(-1)).toEqual(['vercel', TOKEN, 'hc_0e0123456789abcdef012345']);
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    expect(await page.locator('.publish-panel').innerText()).not.toMatch(/refused|revoked/);
  });

  it('leaves no word of a refused token once Check again finds it works again (#3073)', async () => {
    await open(CONNECTED + BOUND + ADDRESS, false);
    await publishStopped(REFUSED);
    await expect.poll(account).toBe('Vercel refused the saved token for ada');
    await page.evaluate(`window.__listFails = ${JSON.stringify({ ok: false, ...REFUSED })}`);
    await button('Check again').click();
    // Still refused: said, so a check that changed nothing is not silent, and the token is still to be replaced.
    await expect.poll(() => card().getByRole('status').innerText()).toBe('Checked again: Vercel still refuses the saved token.');
    expect(await account()).toBe('Vercel refused the saved token for ada');
    expect(await button('Replace token').count()).toBe(1);
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
    await page.evaluate('window.__listFails = undefined');
    await button('Check again').click();
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    expect(await page.locator('.publish-panel').innerText()).not.toMatch(/refused|revoked/);
  });

  it('publishes again once the refused account is disconnected and connected again, which keeps its connection (#4428)', async () => {
    await open(CONNECTED + BOUND + ADDRESS, false);
    await publishStopped(REFUSED);
    await expect.poll(account).toBe('Vercel refused the saved token for ada');
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
    await button('Disconnect').click();
    await page
      .getByRole('dialog', { name: /^Disconnect / })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click();
    await card().getByLabel('Access token', { exact: true }).waitFor();
    // Connected again as a new account, not in place of one: the main process gives it the connection the target names.
    await card().getByLabel('Access token', { exact: true }).fill(TOKEN);
    await button('Test and connect').click();
    expect((await calls('connect')).at(-1)).toEqual(['vercel', TOKEN]);
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    await expect.poll(account).toBe('Connected as ada');
    expect(await page.locator('.publish-panel').innerText()).not.toMatch(/refused|revoked/);
  });

  it('drops a project Vercel deleted from the list and from Publish, opening the projects to choose another (#3073)', async () => {
    await open(CONNECTED + BOUND + ADDRESS, false);
    await page.evaluate("window.__sites = window.__sites.filter((s) => s.id !== 'prj_harbour')");
    await publishStopped({
      code: 'not-found',
      message:
        'Vercel no longer has harbour-lane, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.'
    });
    await expect
      .poll(() => page.getByTestId('publish-target').innerText())
      .toContain('harbour-lane was deleted on Vercel. Choose another site or create one.');
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
    expect(await page.getByTestId('publish-outcome').count()).toBe(0);
    // Said once: not again in the card below.
    expect(await page.getByTestId('vercel-missing').count()).toBe(0);
    await expect.poll(projectNames).toEqual(['harbour-docs']);
    expect(await projects().locator('li.is-bound').count()).toBe(0);
    expect(await card().getByTestId('vercel-projects-fold').getAttribute('open')).not.toBeNull();
    await useButton('harbour-docs').click();
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to harbour-docs');
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-target').innerText()).not.toContain('deleted');
  });

  it('makes a project named from the website and publishes to it', async () => {
    await open(CONNECTED);
    const name = card().getByLabel('Your website’s address', { exact: true });
    expect(await name.inputValue()).toBe('harbour-lane-studio');
    await name.press('Enter');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Publishes to harbour-lane-studio on Vercel (ada)');
    expect(await calls('create')).toEqual([['vercel', 'user-1', 'harbour-lane-studio', 'site']]);
    // Listed, and the one in use.
    await change();
    await expect.poll(inUse).toBe('harbour-lane-studio');
  });

  it('says when a project’s name is taken, choosing nothing', async () => {
    await open(
      CONNECTED +
        "window.__createFails = { ok: false, code: 'invalid', message: 'This Vercel team already has a project named harbour-lane-studio.' };"
    );
    await button('Create site').click();
    await expect.poll(() => card().getByRole('alert').innerText()).toContain('already has a project named');
    expect(await calls('bind')).toEqual([]);
  });

  it('says why the projects could not be listed, and checks again', async () => {
    await open(
      CONNECTED +
        "window.__listFails = { ok: false, code: 'failed', message: 'Vercel could not list the projects (error 503). Try again in a few minutes.' };"
    );
    await expect.poll(() => card().getByRole('alert').innerText()).toContain('could not list the projects');
    expect(await button('Disconnect').count()).toBe(1);
    // Not a refusal: the token is not offered for replacing, and the head still says who is connected.
    expect(await button('Replace token').count()).toBe(0);
    expect(await account()).toBe('Connected as ada');
    await page.evaluate('window.__listFails = undefined');
    await button('Check again').click();
    await card().getByLabel('Account or team').waitFor();
    expect(await card().getByRole('alert').count()).toBe(0);
    expect(await calls('list')).toEqual([
      ['vercel', 'hc_0e0123456789abcdef012345'],
      ['vercel', 'hc_0e0123456789abcdef012345']
    ]);
  });

  it('says a token a read of the projects found refused as refused, with Replace token beside Check again', async () => {
    await open(CONNECTED + "window.__listFails = { ok: false, code: 'auth-rejected', message: 'Vercel did not let this token do that.' };");
    await expect.poll(account).toBe('Vercel refused the saved token for ada');
    expect(await card().getByRole('alert').innerText()).toBe(
      'The token may have been deleted or have expired at Vercel. Replace it to keep publishing.'
    );
    expect(await card().locator('.btn-primary').allInnerTexts()).toEqual(['Replace token']);
    expect(await button('Check again').count()).toBe(1);
    await page.evaluate('window.__listFails = undefined');
    await button('Check again').click();
    await card().getByLabel('Account or team').waitFor();
    await expect.poll(account).toBe('Connected as ada');
    expect(await card().getByRole('alert').count()).toBe(0);
  });

  it('reads the projects again when asked, for one made at Vercel meanwhile', async () => {
    await open(CONNECTED);
    await projects().waitFor({ state: 'attached' });
    await page.evaluate(
      "window.__sites = [...window.__sites, { id: 'prj_late', name: 'made-meanwhile', accountId: 'user-1', kind: 'site', url: null }]"
    );
    await checkAgain();
    await expect.poll(projectNames).toContain('made-meanwhile');
  });

  it('leaves the focus where the author moved it while the projects are read', async () => {
    await open("window.__hold = ['list'];");
    await card().getByLabel('Access token', { exact: true }).fill(TOKEN);
    await card().getByLabel('Access token', { exact: true }).press('Enter');
    // The head names the account connected as soon as it is, without waiting on the projects.
    await expect.poll(account).toBe('Connected as ada');
    await button('Disconnect').focus();
    await page.evaluate("window.__release('list')");
    await card().getByLabel('Account or team').waitFor();
    expect(await focused()).toBe('Disconnect');
  });

  it('holds a Password protected site’s Publish until Vercel’s protection is confirmed, for the site chosen (#2620)', async () => {
    // The target's Publish, not the destinations: while another is being chosen, Publish waits behind Cancel (#2866).
    await open(CONNECTED + BOUND + 'window.__protect = true;', false);
    const block = page.getByTestId('publish-host-password');
    const confirm = block.getByRole('checkbox', { name: 'Vercel’s protection is turned on for harbour-lane, including its live address' });
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBe('true');
    expect(await block.innerText()).toContain('Standard Protection leaves the production address open');
    await publish().click({ force: true });
    await page.waitForTimeout(500);
    expect(await calls('publish')).toEqual([]);
    await confirm.check();
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    await publish().click();
    await expect.poll(async () => (await calls('publish')).length).toBe(1);
    expect((await calls('publish'))[0][0]).toMatchObject({ hostProtected: true });
    // That one put nothing live, so what was confirmed still stands.
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    expect(await confirm.isChecked()).toBe(true);
    // Once one went live, the next is confirmed afresh.
    await page.evaluate(
      `window.__published = { ok: true, receipt: { url: 'https://harbour-lane.vercel.app/', revision: 1, publishedAt: '2026-12-01T09:00:00.000Z', deployId: 'dpl_1', kind: 'site', mode: 'static', forms: {} }, receiptSaved: true, firstPublish: false, formTests: [], warnings: [], notes: [] }`
    );
    await publish().click();
    await page.getByTestId('publish-outcome').waitFor();
    await expect.poll(() => confirm.isChecked()).toBe(false);
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
    // Nor does it carry past the site being made Public and protected again.
    await confirm.check();
    const visibility = (v: string) => page.evaluate(`window.__setVisibility(${JSON.stringify(v)})`);
    await visibility('public');
    await expect.poll(() => block.count()).toBe(0);
    await visibility('password');
    await expect.poll(() => confirm.isChecked()).toBe(false);
    // A fresh dialog asks again.
    await confirm.check();
    await page.evaluate('window.__reopen()');
    // On the target, above the destinations folded behind Change.
    await confirm.waitFor();
    expect(await confirm.isChecked()).toBe(false);
  });

  it('holds Publish back while the project is being chosen', async () => {
    await open(CONNECTED + BOUND + "window.__hold = ['create'];", false);
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    await change();
    await card().waitFor();
    // While another site is being chosen, Cancel stands in Publish's place on the target (#2866).
    expect(await publish().count()).toBe(0);
    await card().getByLabel('Your website’s address', { exact: true }).fill('harbour-two');
    await button('Create site').click();
    await expect.poll(() => calls('create').then((c) => c.length)).toBe(1);
    // Called off while the project is still being made: Publish is back on the target, and held.
    await page.getByTestId('publish-target').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBe('true');
    await publish().click({ force: true });
    // Longer than a publish takes to save its edits and ask the main process.
    await page.waitForTimeout(500);
    expect(await calls('publish')).toEqual([]);
    await page.evaluate("window.__release('create')");
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBeNull();
    expect(await page.getByTestId('publish-target').innerText()).toContain('harbour-two');
  });

  it('shows a connection that finishes after the dialog is closed and opened again', async () => {
    await open("window.__hold = ['connect'];");
    await card().getByLabel('Access token', { exact: true }).fill(TOKEN);
    await button('Test and connect').click();
    await page.evaluate('window.__reopen()');
    // No second token is sent while the first is still being checked: the dialog opened again holds every destination,
    // Vercel's among them, until it lands.
    await expect.poll(() => choosable('Vercel')).toBe(false);
    await destinations().click({ force: true });
    expect(await calls('connect')).toHaveLength(1);
    await page.evaluate("window.__release('connect')");
    // Then shown by itself, as the host connected.
    await card().waitFor();
    await expect.poll(account).toBe('Connected as ada');
    expect(await calls('connect')).toHaveLength(1);
  });

  it('holds Publish in a dialog opened again while a disconnect is still under way', async () => {
    await open(CONNECTED + BOUND + "window.__hold = ['disconnect'];");
    await button('Disconnect').click();
    await page
      .getByRole('dialog', { name: /^Disconnect / })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click();
    await page.evaluate('window.__reopen()');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('harbour-lane');
    await expect.poll(() => publish().getAttribute('aria-disabled')).toBe('true');
    await publish().click({ force: true });
    await page.waitForTimeout(500);
    expect(await calls('publish')).toEqual([]);
    await page.evaluate("window.__release('disconnect')");
    await expect.poll(account).toBe('Not connected');
  });

  it('keeps a project made while the projects were being read again', async () => {
    await open(CONNECTED);
    await projects().waitFor({ state: 'attached' });
    await page.evaluate("window.__hold = ['list']");
    await checkAgain();
    await button('Create site').click();
    await expect.poll(() => done('bind')).toBe(1);
    await page.evaluate("window.__release('list')");
    await page.waitForTimeout(100);
    await change();
    expect(await inUse()).toBe('harbour-lane-studio');
  });

  it('takes no second change, and shows no other host, while a choice is still being saved', async () => {
    await open(CONNECTED + BOUND + "window.__hold = ['bind'];");
    // Already publishing to a site here: the address starts empty rather than a name that is taken.
    const address = card().getByLabel('Your website’s address', { exact: true });
    expect(await address.inputValue()).toBe('');
    await address.fill('harbour-lane-studio');
    await button('Create site').click();
    await expect.poll(() => calls('bind').then((c) => c.length)).toBe(1);
    // No other destination can be shown meanwhile, so the card is never shown again with the choice still on its way.
    expect(await choosable('Netlify')).toBe(false);
    expect(await destination('Vercel').getAttribute('aria-selected')).toBe('true');
    await expect.poll(() => button('Disconnect').getAttribute('aria-disabled')).toBe('true');
    await button('Disconnect').click({ force: true });
    expect(await calls('disconnect')).toEqual([]);
    await page.evaluate("window.__release('bind')");
    // Chosen: the destinations fold, and open again on Vercel with its controls free.
    await change();
    await expect.poll(() => button('Disconnect').getAttribute('aria-disabled')).toBeNull();
    expect(await choosable('Netlify')).toBe(true);
  });

  it('shows no other host while a project is being made, and chooses nothing once its card is gone', async () => {
    await open(CONNECTED + "window.__hold = ['create'];");
    await button('Create site').click();
    await expect.poll(() => calls('create').then((c) => c.length)).toBe(1);
    expect(await choosable('Netlify')).toBe(false);
    // The card goes with the dialog, closed and opened again.
    const gone = await card().elementHandle();
    await page.evaluate('window.__reopen()');
    await expect.poll(() => gone!.evaluate((el) => (el as { isConnected?: boolean }).isConnected)).toBe(false);
    await page.evaluate("window.__release('create')");
    await expect.poll(() => done('create')).toBe(1);
    await page.waitForTimeout(100);
    expect(await calls('bind')).toEqual([]);
  });

  it('disconnects, holding Publish until the shell shows it, and drops a listing still on its way', async () => {
    await open(CONNECTED + BOUND);
    await card().getByLabel('Account or team').waitFor();
    await page.evaluate("window.__hold = ['list', 'status']");
    await checkAgain();
    await button('Disconnect').click();
    await page
      .getByRole('dialog', { name: /^Disconnect / })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click();
    await expect.poll(() => done('disconnect')).toBe(1);
    // The token is gone, and the shell has not heard yet: nothing is published meanwhile. The target still reads as
    // ready, so Cancel stands in Publish's place while the destinations are open (#2866): there is no Publish to press.
    expect(await publish().count()).toBe(0);
    expect(await page.getByTestId('publish-target').getByRole('button', { name: 'Cancel', exact: true }).count()).toBe(1);
    expect(await calls('publish')).toEqual([]);
    await page.evaluate("window.__release('list')");
    await page.waitForTimeout(100);
    expect(await card().getByLabel('Account or team').count()).toBe(0);
    await page.evaluate("window.__release('status')");
    await expect.poll(account).toBe('Not connected');
    expect(await calls('disconnect')).toEqual([['vercel', 'hc_0e0123456789abcdef012345']]);
    // The step to do next: making a token, as none is left to paste.
    await expect.poll(async () => String(await focused()).trim()).toBe('Create an access token in Vercel');
    await expect.poll(() => page.getByTestId('publish-target').innerText()).toContain('Connect Vercel below');
    expect(await publish().getAttribute('aria-disabled')).toBe('true');
  });

  it('keeps Vercel shown once disconnected, though shown only for being connected', async () => {
    await open(CONNECTED, false);
    await button('Disconnect').click();
    await page
      .getByRole('dialog', { name: /^Disconnect / })
      .getByRole('button', { name: 'Disconnect', exact: true })
      .click();
    await expect.poll(account).toBe('Not connected');
    expect(await page.getByTestId('publish-host').getAttribute('data-host')).toBe('vercel');
  });
});
