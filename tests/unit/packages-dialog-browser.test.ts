/**
 * Packages (#4631) in a real browser: the project's packages and the website's tools, filtered by name, each with
 * what its own files say and the warnings found in them; the registry asked nothing until the author allows it for
 * the project; a search's matches with their cautions, an answer to a search since replaced never shown, a failed
 * lookup tried again; and a match added at the exact version shown.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { PackageAdvisoriesCheck, PackageRegistryDetails, PackageSpot, PackageUpdatesCheck, ProjectPackage } from '@shared/api';
// Bundled through vite below; imported too, so a change to it selects this test (`vitest --changed`).
import '../../src/renderer/src/panels/PackagesDialog.tsx?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://packages.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PackagesDialog } from ${renderer('panels/PackagesDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'packages' }, runtime: { state: 'ready' }, settings: { developerMode: true, ai: {} }, providers: [], snapshot: { dir: '/projects/site', workspaceKey: 'w1', revision: 1, conflicts: [], diagnostics: [], readOnly: window.__readOnly ?? null } }));",
  'window.__modal = () => useStore.getState().modal;',
  "const root = createRoot(document.getElementById('root'));",
  'window.__unmount = () => root.unmount();',
  'flushSync(() => root.render(h(PackagesDialog)));'
].join('\n');

/**
 * The preload bridge: the packages as `window.__packages` holds them, the registry as `window.__registry` answers
 * (each search held while `window.__hold` names it), every call recorded in `window.__calls`.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  window.__held = {};
  const reviewed = {};
  let reviews = 0;
  const listeners = {};
  window.__emit = (channel, payload) => (listeners[channel] || []).forEach((cb) => cb(payload));
  const on = (channel, cb) => {
    (listeners[channel] = listeners[channel] || []).push(cb);
    return () => (listeners[channel] = listeners[channel].filter((f) => f !== cb));
  };
  const answers = {
    packages: async () => {
      if (window.__listFails && window.__listFails-- > 0) throw new Error('EACCES: permission denied');
      return {
        packages: window.__packages,
        locked: null,
        registryAllowed: window.__allowed,
        ownRegistry: false,
        advisoriesAllowed: !!window.__advisoriesAllowed,
        updates: window.__allowed ? window.__updates ?? null : null,
        advisories: window.__advisoriesAllowed ? window.__advisories ?? null : null
      };
    },
    checkPackageUpdates: async (opening) => {
      window.__calls.push(['checkUpdates', opening]);
      if (window.__holdCheck) await new Promise((r) => (window.__releaseCheck = r));
      if (window.__checkFails) return { ok: false, message: 'The npm registry couldn’t be reached.', retry: true };
      window.__updates = window.__nextUpdates;
      return { ok: true, value: window.__updates };
    },
    checkPackageAdvisories: async (opening) => {
      window.__calls.push(['checkAdvisories', opening]);
      window.__advisories = window.__nextAdvisories;
      return { ok: true, value: window.__advisories };
    },
    setPackageAdvisoryConsent: async (opening, allowed) => {
      window.__calls.push(['advisoryConsent', opening, allowed]);
      if (window.__holdConsent) await new Promise((r) => (window.__releaseConsent = r));
      window.__advisoriesAllowed = allowed;
      return { ok: true, allowed };
    },
    cancelPackageChecks: async (opening) => void window.__calls.push(['cancelChecks', opening]),
    reviewPackageChange: async (change, opening, id) => {
      window.__calls.push(['review', change, opening]);
      window.__work = id;
      const refused = window.__review && window.__review(change);
      if (refused) return refused;
      const token = 't' + ++reviews;
      reviewed[token] = change;
      return { ok: true, review: { token, title: 'Change the packages', diff: window.__diff ?? [] } };
    },
    applyPackageChange: async (opening, token, id) => {
      window.__calls.push(['change', reviewed[token], opening]);
      window.__work = id;
      if (window.__holdApply) await new Promise((r) => (window.__releaseApply = r));
      if (window.__change) return window.__change(reviewed[token]);
      return { ok: true, message: 'Added it.' };
    },
    rollbackPackageChange: async (opening, undo, id) => {
      window.__calls.push(['rollback', undo, opening]);
      return { ok: true, message: 'Rolled the change back: the package files are as they were.', rolledBack: true };
    },
    cancelPackageChange: async (opening, id) => void window.__calls.push(['cancelChange', opening, id ?? null]),
    cancelPackageLookups: async (opening) => void window.__calls.push(['cancel', opening]),
    setPackageRegistryConsent: async (opening, allowed) => {
      window.__calls.push(['consent', opening, allowed]);
      if (window.__holdConsent) await new Promise((r) => (window.__releaseConsent = r));
      if (window.__consentFails) return { ok: false, allowed: window.__allowed, message: 'The setting couldn’t be saved.' };
      window.__allowed = allowed;
      return { ok: true, allowed };
    },
    searchPackages: async (opening, query) => {
      window.__calls.push(['search', opening, query]);
      if (window.__hold === query) await new Promise((r) => (window.__held[query] = r));
      return window.__registry.search(query);
    },
    packageDetails: async (opening, name, version) => {
      window.__calls.push(['details', opening, name, version]);
      return window.__registry.details(name, version);
    },
    openInEditor: async (opening, target) => {
      window.__calls.push(['editor', opening, target]);
      return window.__editorRefuses ? { ok: false, message: 'No code editor is set up.' } : { ok: true };
    },
    packageUsage: async (opening, name) => {
      window.__calls.push(['usage', opening, name]);
      return (window.__usage ?? {})[name] ?? { ok: true, usage: { name, spots: [], complete: true } };
    }
  };
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any('project.' + String(key)) });
  const app = new Proxy({}, { get: (_, key) => (key === 'openExternal' ? async (url) => void window.__calls.push(['open', url]) : any('app.' + String(key))) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? app : key === 'on' ? on : key === 'platform' ? 'darwin' : key === 'then' ? undefined : any(String(key))) });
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
        name: 'packages-dialog',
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
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Packages did not bundle');
  return chunk.code;
}

const pkg = (p: Partial<ProjectPackage> & { name: string }): ProjectPackage => ({
  wanted: '1.0.0',
  section: 'dependencies',
  installed: '1.0.0',
  tool: false,
  description: null,
  license: null,
  homepage: null,
  repository: null,
  installScripts: false,
  warnings: [],
  ...p
});
const PACKAGES: ProjectPackage[] = [
  pkg({
    name: 'svelte-charts',
    wanted: '^1.0.0',
    installed: '1.2.0',
    description: 'Charts for Svelte.',
    license: 'MIT',
    homepage: 'https://charts.example/',
    repository: 'https://github.com/a/charts',
    warnings: [
      { kind: 'peer', peer: 'svelte', wants: '^4.0.0', installed: '5.59.1' },
      { kind: 'engines', wants: '>=99', node: '24.11.0' }
    ]
  }),
  pkg({ name: 'zod', wanted: '4.1.0', installed: '4.1.0', description: 'Schema validation', license: 'MIT' }),
  pkg({ name: 'svelte', wanted: '5.59.1', installed: '5.59.1', tool: true }),
  pkg({ name: 'vite', wanted: '8.3.8', installed: '8.3.8', tool: true })
];
const details = (d: Partial<PackageRegistryDetails> & { name: string }): PackageRegistryDetails => ({
  version: '1.0.0',
  description: null,
  license: 'MIT',
  homepage: null,
  repository: null,
  deprecated: null,
  created: '2020-01-01T00:00:00.000Z',
  weeklyDownloads: 100_000,
  installScripts: false,
  cautions: [],
  missing: {},
  ...d
});

/** A check for updates (#4632) that found zod's next major version and a minor update of svelte-charts. */
const UPDATES: PackageUpdatesCheck = {
  checkedAt: Date.parse('2026-12-07T09:30:00Z'),
  updates: [
    { name: 'zod', installed: '4.1.0', latest: '5.0.0', kind: 'major', releases: 'https://github.com/colinhacks/zod/releases' },
    {
      name: 'svelte-charts',
      installed: '1.2.0',
      latest: '1.4.0',
      kind: 'minor',
      releases: 'https://www.npmjs.com/package/svelte-charts?activeTab=versions'
    }
  ],
  current: 0,
  failed: [{ name: 'left-pad', message: 'The npm registry is busy (error 503). Try again in a moment.' }],
  skipped: 0,
  timedOut: false
};
/** A security check (#4632) that found a high advisory for the zod set up, and one in a package it depends on. */
const ADVISORIES: PackageAdvisoriesCheck = {
  checkedAt: Date.parse('2026-12-07T09:31:00Z'),
  advisories: [
    {
      name: 'zod',
      versions: ['4.1.0'],
      severity: 'high',
      title: 'Denial of service in string parsing',
      url: 'https://github.com/advisories/GHSA-zod',
      range: '<4.1.1',
      id: '1'
    },
    { name: 'cookie', versions: ['0.6.0'], severity: 'low', title: 'Out of bounds characters', url: null, range: '<0.7.0', id: '2' }
  ],
  checked: 140,
  skipped: { private: 2, local: 0, git: 1, workspace: 0, unverified: 0 },
  over: 0,
  unreadable: 0
};

/** A registry that describes every package alike, for a dialog where looking packages up is on. */
const ANY_DETAILS = `{ search: () => ({ ok: true, value: [] }), details: (name) => ({ ok: true, value: { ...${JSON.stringify(details({ name: 'x' }))}, name } }) }`;
const WITH_UPDATES = `window.__updates = ${JSON.stringify(UPDATES)};`;

describe.skipIf(!browserInstalled)('Packages (#4631)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const calls = async () => (await page.evaluate('window.__calls')) as unknown[][];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  /** Packages open, with the registry answering as `registry` (a script) says. */
  const open = async ({
    allowed = false,
    registry = '{}',
    usage = {},
    extra = ''
  }: { allowed?: boolean; registry?: string; usage?: object; extra?: string } = {}) => {
    page = await (await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const globals = `window.__packages = ${JSON.stringify(PACKAGES)}; window.__allowed = ${allowed}; window.__registry = ${registry}; window.__usage = ${JSON.stringify(usage)}; ${extra}`;
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}${globals}</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByRole('dialog', { name: 'Packages' }).waitFor();
    await page.getByRole('list', { name: 'Project packages' }).waitFor();
  };

  it('lists the project’s packages and the website’s tools, filters them, and shows what each says offline', async () => {
    await open();
    const own = page.getByRole('list', { name: 'Project packages' });
    const tools = page.getByRole('list', { name: 'Website tools' });
    expect(await own.getByRole('button').allTextContents()).toEqual(['svelte-charts1.2.0 2 warnings', 'zod4.1.0']);
    expect(await tools.getByRole('button').allTextContents()).toEqual(['svelte5.59.1', 'vite8.3.8']);
    // The package with warnings is shown first, with what is wrong in words, and asks the registry nothing.
    const shown = page.locator('.packages-details');
    expect(await shown.getByRole('heading', { level: 3 }).textContent()).toBe('svelte-charts');
    expect(await shown.getByRole('list', { name: 'Warnings' }).getByRole('listitem').allTextContents()).toEqual([
      'It needs “svelte” ^4.0.0 alongside it, and 5.59.1 is set up.',
      'It asks for Node.js >=99, and the website tools run on Node.js 24.11.0.'
    ]);
    expect(await shown.locator('.packages-facts').textContent()).toBe('Asked for^1.0.0Set up1.2.0LicenseMIT');
    await shown.getByRole('button', { name: 'Source' }).click();
    await shown.getByRole('button', { name: 'npm' }).click();
    expect((await calls()).filter((c) => c[0] === 'open')).toEqual([
      ['open', 'https://github.com/a/charts'],
      ['open', 'https://www.npmjs.com/package/svelte-charts']
    ]);
    // Filtered by name or description.
    await page.getByRole('searchbox', { name: 'Filter packages' }).fill('schema');
    expect(await own.getByRole('button').allTextContents()).toEqual(['zod4.1.0']);
    expect(await page.locator('.packages-column').textContent()).toContain('No website tools match.');
    await page.getByRole('searchbox', { name: 'Filter packages' }).fill('VITE');
    expect(await tools.getByRole('button').allTextContents()).toEqual(['vite8.3.8']);
    // A website tool is shown, never offered to update or remove.
    await tools.getByRole('button', { name: /vite/ }).click();
    expect(await shown.getByRole('heading', { level: 3 }).textContent()).toBe('vite');
    expect(await shown.getByRole('button', { name: /Update|Remove/ }).count()).toBe(0);
    expect((await calls()).some((c) => c[0] === 'details' || c[0] === 'search')).toBe(false);
  });

  it('says where the project uses a package, each spot opening the code workspace there, and never that one is unused (#4633)', async () => {
    const spot = (s: Partial<PackageSpot> & { file: string; line: number; column: number }): PackageSpot => ({
      name: 'zod',
      subpath: null,
      spec: 'zod',
      kind: 'import',
      ...s
    });
    await open({
      usage: {
        zod: {
          ok: true,
          usage: {
            name: 'zod',
            complete: true,
            spots: [
              spot({ file: 'src/lib/siteorigin/custom/Schema.svelte', line: 2, column: 21, component: { id: 'c-schema', name: 'Schema' } }),
              spot({ file: 'src/routes/api/orders/+server.ts', line: 4, column: 20, spec: 'zod/mini', subpath: 'mini' }),
              spot({ file: 'package.json', line: 6, column: 15, kind: 'script', script: 'schema', spec: 'zod' }),
              spot({ file: 'src/lib/Chart.tsx', line: 1, column: 19 })
            ]
          }
        },
        'svelte-charts': { ok: true, usage: { name: 'svelte-charts', complete: false, spots: [] } }
      }
    });
    const shown = page.locator('.packages-details');
    // A scan that stopped short says no use was found, and why that doesn't mean none.
    await shown.getByText('No direct use found.').waitFor();
    expect(await shown.locator('.packages-uses-note').textContent()).toBe(
      'No direct use found. Not all of the project’s code could be read here, so a use may be in a file or script that wasn’t read.'
    );
    await page.getByRole('list', { name: 'Project packages' }).getByRole('button', { name: /zod/ }).click();
    const uses = shown.getByRole('list', { name: 'Where the project uses zod' });
    await uses.waitFor();
    expect(await uses.getByRole('listitem').allTextContents()).toEqual([
      'Schemaline 2zod',
      'src/routes/api/orders/+server.tsline 4zod/mini',
      'package.json, the “schema” scriptline 6zod',
      'src/lib/Chart.tsxline 1zod'
    ]);
    // A script's package.json goes to the developer's own code editor; a file the workspace doesn't open is where it is.
    await uses.getByRole('button', { name: /^Open package\.json in your code editor, line 6, where the “schema” script runs zod/ }).click();
    expect((await calls()).filter((c) => c[0] === 'editor')).toEqual([['editor', 'w1', { kind: 'manifest' }]]);
    await page.evaluate('window.__editorRefuses = true');
    await uses.getByRole('button', { name: /^Open package\.json/ }).click();
    await shown.getByRole('alert').filter({ hasText: 'No code editor is set up.' }).waitFor();
    expect(await uses.locator('[data-spot^="src/lib/Chart.tsx"]').getByRole('button').count()).toBe(0);
    await uses.getByRole('button', { name: /^Open src\/routes\/api\/orders\/\+server\.ts at line 4, column 20/ }).click();
    expect(await page.evaluate('window.__modal()')).toEqual({
      kind: 'code-workspace',
      file: 'src/routes/api/orders/+server.ts',
      line: 4,
      column: 20
    });
    expect((await calls()).filter((c) => c[0] === 'usage')).toEqual([
      ['usage', 'w1', 'svelte-charts'],
      ['usage', 'w1', 'zod']
    ]);
  });

  it('opens a code component at its spot in its own editor (#4633)', async () => {
    await open({
      usage: {
        'svelte-charts': {
          ok: true,
          usage: {
            name: 'svelte-charts',
            complete: true,
            spots: [
              {
                name: 'svelte-charts',
                subpath: null,
                spec: 'svelte-charts',
                kind: 'import',
                file: 'src/lib/siteorigin/custom/Chart.svelte',
                line: 3,
                column: 9,
                component: { id: 'c-chart', name: 'Chart' }
              }
            ]
          }
        }
      }
    });
    await page.getByRole('button', { name: /^Open Chart at line 3/ }).click();
    expect(await page.evaluate('window.__modal()')).toEqual({ kind: 'code-workspace', component: 'c-chart', line: 3, column: 9 });
  });

  it('sends along every place in the file a use is opened in, to be stepped through (#4630)', async () => {
    const spot = (file: string, line: number, column = 9, component?: { id: string; name: string }) => ({
      name: 'svelte-charts',
      subpath: null,
      spec: 'svelte-charts',
      kind: 'import',
      file,
      line,
      column,
      ...(component ? { component } : {})
    });
    const chart = { id: 'c-chart', name: 'Chart' };
    await open({
      usage: {
        'svelte-charts': {
          ok: true,
          usage: {
            name: 'svelte-charts',
            complete: true,
            spots: [
              spot('src/lib/a.js', 7),
              spot('src/lib/b.js', 1),
              spot('src/lib/a.js', 2),
              spot('src/lib/a.js', 7),
              spot('src/lib/a.js', 7, 30),
              spot('src/lib/a.js', 3, 9, chart),
              spot('src/lib/Other.svelte', 4, 9, { id: 'c-other', name: 'Other' })
            ]
          }
        }
      }
    });
    await page
      .getByRole('button', { name: /^Open src\/lib\/a\.js at line 7/ })
      .first()
      .click();
    expect(await page.evaluate('window.__modal()')).toEqual({
      kind: 'code-workspace',
      file: 'src/lib/a.js',
      line: 7,
      column: 9,
      spots: [
        { line: 2, column: 9 },
        { line: 7, column: 9 },
        { line: 7, column: 30 }
      ]
    });
  });

  it('asks the registry nothing until it is allowed for the project, then searches it and adds a match at the version shown', async () => {
    const registry = `{
      search: (q) => ({ ok: true, value: [
        { name: 'date-fns', version: '4.1.0', description: 'Dates' },
        { name: 'datez', version: '0.0.1', description: 'New' }
      ] }),
      details: (name, version) => name === 'datez'
        ? { ok: true, value: ${JSON.stringify(details({ name: 'datez', version: '0.0.1', created: '2026-12-01T00:00:00.000Z', weeklyDownloads: 3, installScripts: true, deprecated: 'Use date-fns', cautions: ['deprecated', 'very-new', 'few-downloads', 'install-scripts'] }))} }
        : { ok: true, value: ${JSON.stringify(details({ name: 'date-fns', version: '4.1.0', weeklyDownloads: 25_000_000 }))} }
    }`;
    await open({ registry });
    await page.getByRole('button', { name: 'Add package' }).click();
    // No search box until the author allows it; adding by name stays.
    expect(await page.getByRole('searchbox', { name: 'Search npm' }).count()).toBe(0);
    await page.getByLabel('Add by name').waitFor();
    await page.getByRole('button', { name: 'Allow searching npm for this project' }).click();
    await page.getByRole('searchbox', { name: 'Search npm' }).fill('date');
    const results = page.getByRole('list', { name: 'Packages on npm' });
    await results.locator('[data-result="datez"] .packages-cautions').waitFor();
    expect(
      await results.locator('[data-result="datez"]').getByRole('list', { name: 'Cautions' }).getByRole('listitem').allTextContents()
    ).toEqual([
      'Deprecated. Use date-fns',
      'Very new. First published less than 14 days ago.',
      'Few downloads. Downloaded fewer than 500 times last week.',
      'Runs install scripts. It asks npm to run scripts as it installs. SiteOrigin Builder blocks install scripts by default, so it may not work as it expects.'
    ]);
    await results.locator('[data-result="date-fns"]').getByText('25,000,000 last week').waitFor();
    expect(await results.locator('[data-result="date-fns"] .packages-cautions').count()).toBe(0);
    // Cautions never stop a package being added: it is added at the version shown.
    await results.getByRole('button', { name: 'Add datez 0.0.1' }).click();
    // Shown as npm worked it out first; made once applied.
    await page.getByRole('button', { name: 'Apply change' }).click();
    await page.locator('.packages-result-line', { hasText: 'Added it.' }).waitFor();
    const made = await calls();
    expect(made.filter((c) => c[0] === 'consent')).toEqual([['consent', 'w1', true]]);
    expect(made.filter((c) => c[0] === 'search')).toEqual([['search', 'w1', 'date']]);
    expect(made.filter((c) => c[0] === 'change')).toEqual([['change', { add: 'datez@0.0.1' }, 'w1']]);
    // Each match looked up at the version shown.
    expect(made.filter((c) => c[0] === 'details' && String(c[2]).startsWith('date')).map((c) => c.slice(2))).toEqual([
      ['date-fns', '4.1.0'],
      ['datez', '0.0.1']
    ]);
  });

  it('never shows the answer to a search since replaced, and tries a failed one again', async () => {
    const registry = `{
      failed: 0,
      search(q) {
        if (q === 'offline' && !this.failed++) return { ok: false, message: 'The npm registry couldn’t be reached. Check the internet connection, then try again.', retry: true };
        return { ok: true, value: [{ name: q + '-pkg', version: '1.0.0', description: null }] };
      },
      details: (name) => ({ ok: true, value: ${JSON.stringify(details({ name: 'x' }))} })
    }`;
    await open({ allowed: true, registry });
    await page.getByRole('button', { name: 'Add package' }).click();
    const box = page.getByRole('searchbox', { name: 'Search npm' });
    await page.evaluate("window.__hold = 'slow'");
    await box.fill('slow');
    await page.waitForFunction('!!window.__held.slow');
    await box.fill('fast');
    const results = page.getByRole('list', { name: 'Packages on npm' });
    await results.locator('[data-result="fast-pkg"]').waitFor();
    await page.evaluate('window.__held.slow()');
    await page.waitForTimeout(100);
    expect(await results.locator('[data-result="slow-pkg"]').count()).toBe(0);
    expect(await results.locator('[data-result]').count()).toBe(1);
    // Offline: said so, and tried again on asking.
    await box.fill('offline');
    await page
      .getByRole('alert')
      .getByText(/couldn’t be reached/)
      .waitFor();
    await page.getByRole('button', { name: 'Try again' }).click();
    await results.locator('[data-result="offline-pkg"]').waitFor();
    // Taken back: the search goes, and the registry is asked nothing more.
    await page.getByRole('button', { name: 'Stop looking packages up on npm' }).click();
    await page.getByRole('button', { name: 'Allow searching npm for this project' }).waitFor();
    expect((await calls()).filter((c) => c[0] === 'consent')).toEqual([['consent', 'w1', false]]);
  });

  it('looks the package set up up on the registry once allowed, with its downloads', async () => {
    const registry = `{
      search: () => ({ ok: true, value: [] }),
      details: (name, version) => ({ ok: true, value: { ...${JSON.stringify(details({ name: 'svelte-charts', version: '1.2.0', weeklyDownloads: 420 }))}, cautions: ['few-downloads'] } })
    }`;
    await open({ allowed: true, registry });
    const shown = page.locator('.packages-details');
    await shown.getByText('420 last week').waitFor();
    expect(await shown.getByRole('list', { name: 'Cautions' }).textContent()).toContain('Few downloads.');
    expect((await calls()).filter((c) => c[0] === 'details')).toEqual([['details', 'w1', 'svelte-charts', '1.2.0']]);
  });

  it('takes the registry away at the click: a search still on its way is never shown, and what was asked is stopped', async () => {
    const registry = `{
      search: (q) => ({ ok: true, value: [{ name: q + '-pkg', version: '1.0.0', description: null }] }),
      details: () => ({ ok: true, value: ${JSON.stringify(details({ name: 'x' }))} })
    }`;
    await open({ allowed: true, registry });
    await page.getByRole('button', { name: 'Add package' }).click();
    await page.evaluate("window.__hold = 'slow'");
    await page.getByRole('searchbox', { name: 'Search npm' }).fill('slow');
    await page.waitForFunction('!!window.__held.slow');
    await page.getByRole('button', { name: 'Stop looking packages up on npm' }).click();
    // The consent prompt is back at once, before the change is saved.
    await page.getByRole('button', { name: 'Allow searching npm for this project' }).waitFor();
    await page.evaluate('window.__held.slow()');
    await page.waitForTimeout(100);
    expect(await page.locator('[data-result]').count()).toBe(0);
    const made = await calls();
    expect(made.filter((c) => c[0] === 'cancel').length).toBeGreaterThan(0);
    expect(made.filter((c) => c[0] === 'search')).toEqual([['search', 'w1', 'slow']]);
    // The package shown before Add was looked up; no match of the search ever was.
    expect(made.filter((c) => c[0] === 'details').map((c) => c[2])).toEqual(['svelte-charts']);
  });

  it('keeps a refused name to correct, moves focus to the filter when a removed package’s row goes, and reads a list that failed again', async () => {
    await open();
    await page.evaluate(`window.__review = (c) => c.add === 'zod@nope' ? { ok: false, message: '“zod” has no version that matches “nope”.' } : null;
      window.__change = (c) => (window.__packages = window.__packages.filter((p) => p.name !== c.remove), { ok: true, message: 'Removed “' + c.remove + '”.' })`);
    await page.getByRole('button', { name: 'Add package' }).click();
    const typed = page.getByLabel('Add by name');
    await typed.fill('zod@nope');
    await typed.press('Enter');
    await page.locator('.packages-result-line.failed', { hasText: 'has no version' }).waitFor();
    expect(await typed.inputValue()).toBe('zod@nope');
    // Removing the package shown: its row and its Remove go, and focus lands on the filter, never nowhere.
    await page.getByRole('list', { name: 'Project packages' }).getByRole('button', { name: /^zod/ }).click();
    await page.locator('.packages-details').getByRole('button', { name: 'Remove' }).click();
    await page.getByRole('button', { name: 'Apply change' }).click();
    await page.locator('.packages-result-line', { hasText: 'Removed “zod”.' }).waitFor();
    await page.waitForFunction("document.activeElement?.getAttribute('aria-label') === 'Filter packages'");
    expect(await page.getByRole('list', { name: 'Project packages' }).getByRole('button').allTextContents()).toEqual([
      'svelte-charts1.2.0 2 warnings'
    ]);
    // A list that can't be read is said so, never shown as no packages, and read again on asking.
    await page.context().close();
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__packages = ${JSON.stringify(PACKAGES)}; window.__allowed = false; window.__listFails = 1;</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page
      .getByRole('alert')
      .getByText(/couldn’t be read: EACCES/)
      .waitFor();
    expect(await page.locator('.packages-column').textContent()).not.toMatch(/No packages yet|None\./);
    await page.getByRole('button', { name: 'Read them again' }).click();
    await page.getByRole('list', { name: 'Project packages' }).waitFor();
    expect(await page.getByRole('alert').count()).toBe(0);
  });

  it('shows a change as npm worked it out before it is made, follows it step by step with a stop and its log, and rolls it back', async () => {
    await open({ allowed: true, registry: ANY_DETAILS, extra: WITH_UPDATES });
    await page.evaluate(
      `window.__diff = ${JSON.stringify([
        {
          name: 'zod',
          change: 'changed',
          section: 'dependencies',
          wantedBefore: '4.1.0',
          wantedAfter: '5.0.0',
          resolvedBefore: '4.1.0',
          resolvedAfter: '5.0.0',
          major: true
        },
        {
          name: 'svelte-charts',
          change: 'changed',
          section: 'dependencies',
          wantedBefore: '^1.0.0',
          wantedAfter: '^1.0.0',
          resolvedBefore: '1.2.0',
          resolvedAfter: '1.4.0',
          major: false
        }
      ])}; window.__holdApply = true;`
    );
    await page.getByRole('button', { name: 'Updates and security', exact: true }).click();
    // The updates chosen are asked for as one change; dismissing its review makes nothing.
    await page.getByTestId('updates-result').getByRole('button', { name: 'Review updates' }).click();
    const picker = page.getByTestId('update-picker');
    await picker.getByRole('checkbox', { name: /zod/ }).check();
    await picker.getByRole('button', { name: 'Update 2 packages' }).click();
    const review = page.getByTestId('package-review');
    await review.waitFor();
    expect(await review.getByRole('table', { name: 'Version changes' }).getByRole('row').allTextContents()).toEqual([
      'PackageNowAfter',
      'zodMajor update4.1.05.0.0',
      'svelte-charts^1.0.0Locked at 1.2.0^1.0.0Locked at 1.4.0'
    ]);
    expect(await review.textContent()).toContain('A major update can change how a package works.');
    await review.getByRole('button', { name: 'Cancel' }).click();
    await page.locator('.packages-result-line', { hasText: 'The change wasn’t applied.' }).waitFor();
    let made = await calls();
    expect(made.filter((c) => c[0] === 'review')).toEqual([['review', { update: ['zod@5.0.0', 'svelte-charts@1.4.0'] }, 'w1']]);
    expect(made.filter((c) => c[0] === 'change')).toEqual([]);
    expect(made.filter((c) => c[0] === 'cancelChange')).toEqual([['cancelChange', 'w1', null]]);
    // Applied: each step as the main process says, npm's output to show, and a stop.
    await page.getByRole('list', { name: 'Project packages' }).getByRole('button', { name: /^zod/ }).click();
    await page.locator('.packages-details').getByRole('button', { name: 'Review updates' }).click();
    await page.getByTestId('update-picker').getByRole('checkbox', { name: /zod/ }).check();
    await page
      .getByTestId('update-picker')
      .getByRole('checkbox', { name: /svelte-charts/ })
      .uncheck();
    await page.getByTestId('update-picker').getByRole('button', { name: 'Update 1 package' }).click();
    // Reviewed first: nothing is made until Apply, and then once.
    await page.getByTestId('package-review').waitFor();
    expect((await calls()).filter((c) => c[0] === 'change')).toEqual([]);
    // While it waits, the other packages' controls are held, so the pane it came from stays.
    await page
      .getByRole('list', { name: 'Project packages' })
      .getByRole('button', { name: /^svelte-charts/ })
      .click({ force: true });
    await page.getByTestId('package-review').waitFor();
    await page.getByRole('button', { name: 'Apply change' }).click();
    expect((await calls()).filter((c) => c[0] === 'change')).toEqual([['change', { update: ['zod@5.0.0'] }, 'w1']]);
    const progress = page.getByTestId('package-progress');
    await progress.waitFor();
    // Another work's progress is never shown.
    await page.evaluate(
      `window.__emit('packages:progress', { opening: 'w1', id: 'not-this', phase: 'verifying', step: 3, total: 3, log: 'other', trimmed: false, cancellable: true })`
    );
    await page.evaluate(
      `window.__emit('packages:progress', { opening: 'w9', id: window.__work, phase: 'verifying', step: 3, total: 3, log: 'other', trimmed: false, cancellable: true })`
    );
    expect(await progress.locator('[data-step="resolving"][aria-current="step"]').count()).toBe(0);
    expect(await progress.locator('[data-step="verifying"][aria-current="step"]').count()).toBe(0);
    await page.evaluate(
      `window.__emit('packages:progress', { opening: 'w1', id: window.__work, phase: 'installing', step: 2, total: 3, log: 'npm warn deprecated old@1.0.0\\nadded 3 packages', trimmed: true, cancellable: true })`
    );
    await progress.locator('[data-step="installing"][aria-current="step"]').waitFor();
    expect(await progress.locator('.packages-step.done').allTextContents()).toEqual(['Done: Resolving']);
    expect(await progress.locator('progress').getAttribute('value')).toBe('1');
    await progress.getByRole('button', { name: 'Show log' }).click();
    expect(await progress.getByLabel('npm output').textContent()).toBe('npm warn deprecated old@1.0.0\nadded 3 packages');
    expect(await progress.textContent()).toContain('Older output isn’t shown.');
    await progress.getByRole('button', { name: 'Cancel' }).click();
    await progress.getByRole('button', { name: 'Canceling…' }).waitFor();
    made = await calls();
    expect(made.filter((c) => c[0] === 'cancelChange').at(-1)).toEqual(['cancelChange', 'w1', await page.evaluate('window.__work')]);
    // Putting the files back takes no stop.
    await page.evaluate(
      `window.__emit('packages:progress', { opening: 'w1', id: window.__work, phase: 'restoring', step: 3, total: 3, log: '', trimmed: false, cancellable: false })`
    );
    await progress.locator('[data-step="restoring"][aria-current="step"]').waitFor();
    expect(await progress.textContent()).toContain('can’t be stopped');
    const cancels = (await calls()).filter((c) => c[0] === 'cancelChange').length;
    await progress.getByRole('button', { name: 'Canceling…' }).click({ force: true });
    expect((await calls()).filter((c) => c[0] === 'cancelChange')).toHaveLength(cancels);
    // It ends checked, with a rollback offered.
    await page.evaluate(`window.__change = () => ({ ok: true, message: 'Updated “zod” 5.0.0.', undo: 'u1' }); window.__releaseApply()`);
    const done = page.locator('.packages-result-line', { hasText: 'Updated “zod” 5.0.0.' });
    await done.waitFor();
    await done.getByRole('button', { name: 'Rollback' }).click();
    await page.locator('.packages-result-line', { hasText: 'Rolled the change back' }).waitFor();
    expect((await calls()).filter((c) => c[0] === 'rollback')).toEqual([['rollback', 'u1', 'w1']]);
  });

  it('lists what the check after a change found, when the change was put back', async () => {
    await open({ allowed: true, registry: ANY_DETAILS, extra: WITH_UPDATES });
    await page.evaluate(
      `window.__change = () => ({ ok: false, rolledBack: true, problems: ['“Schema” imports “zod/v4”, which the project’s packages don’t have now.'], message: 'The code components’ imports were checked against the change, and some no longer work. The package files were put back as they were.' })`
    );
    await page
      .getByRole('list', { name: 'Project packages' })
      .getByRole('button', { name: /^svelte-charts/ })
      .click();
    await page.locator('.packages-details').getByRole('button', { name: 'Review updates' }).click();
    await page.getByTestId('update-picker').getByRole('button', { name: 'Update 1 package' }).click();
    await page.getByRole('button', { name: 'Apply change' }).click();
    const failed = page.locator('.packages-result-line.failed');
    await failed.waitFor();
    expect(await failed.getByRole('list', { name: 'Problems found' }).getByRole('listitem').allTextContents()).toEqual([
      '“Schema” imports “zod/v4”, which the project’s packages don’t have now.'
    ]);
    expect(await failed.getByRole('button', { name: 'Rollback' }).count()).toBe(0);
  });

  it('tries one match’s lookup again, and says what the registry couldn’t say', async () => {
    const registry = `{
      tries: 0,
      search: () => ({ ok: true, value: [{ name: 'flaky', version: '1.0.0', description: null }, { name: 'big', version: '2.0.0', description: null }] }),
      details(name) {
        if (name === 'big') return { ok: true, value: { ...${JSON.stringify(details({ name: 'big', version: '2.0.0', created: null }))}, missing: { record: 'The npm registry’s record of “big” is larger than Packages reads, so when it was first published is unknown.' } } };
        if (name !== 'flaky') return { ok: true, value: ${JSON.stringify(details({ name: 'other' }))} };
        return this.tries++ ? { ok: true, value: ${JSON.stringify(details({ name: 'flaky', weeklyDownloads: 7, cautions: ['few-downloads'] }))} } : { ok: false, message: 'The npm registry took too long to send record of “flaky”. Try again.', retry: true };
      }
    }`;
    await open({ allowed: true, registry });
    await page.getByRole('button', { name: 'Add package' }).click();
    await page.getByRole('searchbox', { name: 'Search npm' }).fill('f');
    const flaky = page.locator('[data-result="flaky"]');
    await flaky.getByText(/took too long/).waitFor();
    await flaky.getByRole('button', { name: 'Try again' }).click();
    await flaky.getByText('Few downloads.', { exact: false }).waitFor();
    expect(await page.locator('[data-result="big"] .packages-missing').textContent()).toContain('larger than Packages reads');
  });

  it('never asks again by itself when turning the registry off fails', async () => {
    const registry = `{
      search: (q) => ({ ok: true, value: [{ name: q + '-pkg', version: '1.0.0', description: null }] }),
      details: () => ({ ok: true, value: ${JSON.stringify(details({ name: 'x' }))} })
    }`;
    await open({ allowed: true, registry });
    await page.getByRole('button', { name: 'Add package' }).click();
    await page.getByRole('searchbox', { name: 'Search npm' }).fill('date');
    await page.locator('[data-result="date-pkg"]').waitFor();
    await page.evaluate('window.__consentFails = true');
    await page.getByRole('button', { name: 'Stop looking packages up on npm' }).click();
    await page.locator('.packages-result-line.failed', { hasText: 'couldn’t be saved' }).waitFor();
    // Turned off here though saving failed: nothing is asked until the author allows it again, and the search is forgotten.
    await page.getByRole('button', { name: 'Allow searching npm for this project' }).waitFor();
    await page.waitForTimeout(500);
    expect((await calls()).filter((c) => c[0] === 'search')).toEqual([['search', 'w1', 'date']]);
    // Nor is the package shown looked up again.
    await page.getByRole('list', { name: 'Project packages' }).getByRole('button', { name: /^zod/ }).click();
    await page.locator('.packages-details').getByRole('heading', { name: 'zod' }).waitFor();
    await page.waitForTimeout(300);
    expect((await calls()).filter((c) => c[0] === 'details' && c[2] === 'zod')).toEqual([]);
    expect(await page.locator('.packages-details').getByText('Downloads').count()).toBe(0);
    // Still on as saved, so turning it off can be tried again from here; this time it saves.
    await page.evaluate('window.__consentFails = false');
    await page.locator('.packages-consent-off', { hasText: 'still on for this project' }).waitFor();
    await page.getByRole('button', { name: 'Stop looking packages up on npm' }).click();
    await page.waitForFunction('window.__allowed === false');
    await page.locator('.packages-consent-off', { hasText: 'still on' }).waitFor({ state: 'detached' });
    // Allowed again: the search box comes back empty.
    await page.getByRole('button', { name: 'Add package' }).click();
    await page.getByRole('button', { name: 'Allow searching npm for this project' }).click();
    expect(await page.getByRole('searchbox', { name: 'Search npm' }).inputValue()).toBe('');
    // Focus never left nowhere.
    expect(await page.evaluate('document.activeElement === document.body')).toBe(false);
  });
  it('starts no check when the dialog closes while its consent is saved (#4632)', async () => {
    for (const [button, check] of [
      ['Allow and check for updates', 'checkUpdates'],
      ['Allow security check', 'checkAdvisories']
    ] as const) {
      await open({ extra: 'window.__holdConsent = true;' });
      await page.getByRole('button', { name: 'Updates and security', exact: true }).click();
      await page.getByRole('button', { name: button }).click();
      await page.waitForFunction('typeof window.__releaseConsent === "function"');
      await page.evaluate('window.__unmount(); window.__releaseConsent()');
      await page.evaluate('new Promise((r) => setTimeout(r, 50))');
      const made = await calls();
      expect(made.some((c) => c[0] === 'cancelChecks')).toBe(true);
      expect(made.filter((c) => c[0] === check)).toEqual([]);
      expect(errors).toEqual([]);
      await page.context().close();
    }
  });

  it('checks for updates and advisories only once each is allowed, and shows what they found by kind and severity (#4632)', async () => {
    await open({ registry: ANY_DETAILS });
    await page.getByRole('button', { name: 'Updates and security', exact: true }).click();
    const updates = page.getByTestId('updates-check');
    const security = page.getByTestId('security-check');
    // Nothing is asked until allowed: each says what it sends.
    expect(await updates.textContent()).toContain('npm receives their names');
    expect(await security.textContent()).toContain('never sent');
    expect(await security.textContent()).toContain('doesn’t run npm audit');
    expect((await calls()).filter((c) => /^check/.test(String(c[0])))).toEqual([]);
    // Allowing looking packages up checks for updates at once; the security check stays off.
    await page.evaluate(`window.__nextUpdates = ${JSON.stringify(UPDATES)}; window.__nextAdvisories = ${JSON.stringify(ADVISORIES)}`);
    await updates.getByRole('button', { name: 'Allow and check for updates' }).click();
    const found = page.getByTestId('updates-result');
    await found.waitFor();
    expect(await found.textContent()).toContain('2 updates available');
    expect(await found.locator('.badge.amber').textContent()).toBe('1 major');
    expect(await found.locator('time').textContent()).toMatch(/^Checked /);
    // A package that couldn't be checked is named, never taken for current.
    await found.getByRole('button', { name: 'Show which' }).click();
    expect(await found.getByRole('list', { name: 'Packages not checked' }).textContent()).toContain('left-pad');
    let made = await calls();
    expect(made.filter((c) => c[0] === 'consent' || c[0] === 'checkUpdates' || c[0] === 'checkAdvisories')).toEqual([
      ['consent', 'w1', true],
      ['checkUpdates', 'w1']
    ]);
    // The security check has its own consent.
    await security.getByRole('button', { name: 'Allow security check' }).click();
    const advisories = page.getByTestId('security-result');
    await advisories.waitFor();
    expect(await advisories.textContent()).toContain('2 advisories: 1 high, 1 low.');
    expect(await advisories.textContent()).toContain('3 packages weren’t sent: 2 from another registry, 1 from Git.');
    made = await calls();
    expect(made.filter((c) => c[0] === 'advisoryConsent' || c[0] === 'checkAdvisories')).toEqual([
      ['advisoryConsent', 'w1', true],
      ['checkAdvisories', 'w1']
    ]);
    await advisories.getByRole('button', { name: /Read the advisory for zod/ }).click();
    expect((await calls()).at(-1)).toEqual(['open', 'https://github.com/advisories/GHSA-zod']);
    // Each package's row carries its worst advisory and its update, the major one amber.
    const zodRow = page.locator('[data-package-row="zod"]');
    expect(await zodRow.locator('[data-severity="high"]').count()).toBe(1);
    expect(await zodRow.locator('.badge.amber[data-update-kind="major"]').textContent()).toContain('Major');
    expect(await page.locator('[data-package-row="svelte-charts"] [data-update-kind="minor"]').count()).toBe(1);
    // Reviewing updates: patch and minor chosen, major ones apart and left out, each with its release notes.
    await found.getByRole('button', { name: 'Review updates' }).click();
    const picker = page.getByTestId('update-picker');
    const minor = picker.getByRole('list', { name: 'Patch and minor updates' });
    const major = picker.getByRole('list', { name: 'Major updates' });
    expect(await minor.getByRole('checkbox', { name: /svelte-charts/ }).isChecked()).toBe(true);
    expect(await major.getByRole('checkbox', { name: /zod/ }).isChecked()).toBe(false);
    await major.getByRole('button', { name: 'Release notes for zod' }).click();
    expect((await calls()).at(-1)).toEqual(['open', 'https://github.com/colinhacks/zod/releases']);
    // None chosen: nothing to review.
    await minor.getByRole('checkbox', { name: /svelte-charts/ }).uncheck();
    await picker.getByRole('button', { name: 'Choose updates' }).click({ force: true });
    expect((await calls()).filter((c) => c[0] === 'review')).toEqual([]);
    await picker.getByRole('button', { name: 'Cancel' }).click();
    // Back with the packages, what the checks found is summed up above them.
    await page.getByRole('button', { name: 'Updates and security', exact: true }).click();
    await page.getByTestId('checks-summary').waitFor();
    expect(await page.getByTestId('checks-summary').textContent()).toContain('2 security advisories: 1 high, 1 low.');
    // Turning the security check off forgets its answer.
    await page.getByTestId('checks-summary').getByRole('button', { name: 'Show updates and security' }).click();
    await security.getByRole('button', { name: 'Turn off the security check' }).click();
    await security.getByRole('button', { name: 'Allow security check' }).waitFor();
    expect(await page.locator('[data-package-row="zod"] [data-severity]').count()).toBe(0);
  });

  it('says why a check for updates failed, and tries it again', async () => {
    await open({ allowed: true, registry: ANY_DETAILS });
    await page.evaluate(`window.__checkFails = true; window.__nextUpdates = ${JSON.stringify(UPDATES)}`);
    await page.getByRole('button', { name: 'Updates and security', exact: true }).click();
    const updates = page.getByTestId('updates-check');
    await updates.getByRole('button', { name: 'Check for updates' }).click();
    await updates.getByRole('alert').getByText('couldn’t be reached', { exact: false }).waitFor();
    await page.evaluate('window.__checkFails = false');
    await updates.getByRole('button', { name: 'Try again' }).click();
    await page.getByTestId('updates-result').waitFor();
    expect(await updates.getByRole('alert').count()).toBe(0);
  });
});
