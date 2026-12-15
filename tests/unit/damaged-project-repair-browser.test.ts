/**
 * The dialog for a project that won't open lists the saved versions it can be restored from (#3837), newest first and
 * the newest chosen, restores the one chosen once however often it is pressed, then opens the project as the request
 * that found it damaged opens projects. A version that can't be restored after all is said in the dialog, which stays;
 * with no version to offer, it says so and is the dialog it was. The real dialog and store run in a real browser,
 * against a bridge that records each restore and answers it when the test says.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://damaged-repair.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { DamagedProjectModal } from ${renderer('components/ProjectDialogs')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { damagedReply } from ${renderer('lib/damaged-project')};`,
  'window.reopened = [];',
  // As Welcome asks: the reply carries how it opens projects.
  'window.say = (damaged) => flushSync(() => damagedReply(undefined, (dir) => window.reopened.push(dir))(damaged));',
  'window.shown = () => !!useStore.getState().damagedProject;',
  'window.toasts = () => useStore.getState().toasts.map((t) => t.text);',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(DamagedProjectModal)));"
].join('\n');

/** Every bridge call answers nothing, but a restore: recorded, and held for the test to answer. */
const BRIDGE = `
  window.repairs = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'projects.repair') return new Promise((resolve) => window.repairs.push({ dir: args[0], version: args[1], resolve }));
      return any('');
    }
  });
  window.builder = any('');
`;

const css = ['tokens', 'reset', 'primitives'].map((n) => readFileSync(resolve(`src/renderer/src/styles/${n}.css`), 'utf8')).join('\n');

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
        name: 'damaged-repair',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The damaged project dialog did not bundle');
  return chunk.code;
}

const DIR = '/sites/cafe';
const VERSIONS = [
  { id: 'vtwo00001', name: 'Before the redesign', time: '2026-11-20T10:30:00.000Z' },
  { id: 'vone00001', name: 'Starting version', time: '2026-11-02T09:00:00.000Z' }
];
const damaged = (versions: typeof VERSIONS) => ({
  dir: DIR,
  reason: 'Could not read siteorigin/site.json: it is incomplete or damaged (not valid JSON).',
  reveal: `${DIR}/siteorigin/site.json`,
  versions
});

describe.skipIf(!browserInstalled)('the damaged project dialog restores a saved version (#3837)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    errors = [];
    context = await browser.newContext({
      viewport: { width: 1100, height: 700 },
      reducedMotion: 'reduce',
      locale: 'en-US',
      timezoneId: 'UTC'
    });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const dialog = () => page.getByRole('dialog');
  const restoreButton = () => dialog().getByRole('button', { name: 'Restore and open' });
  const repairs = () =>
    page.evaluate<Array<{ dir: string; version: string }>>('window.repairs.map(({ dir, version }) => ({ dir, version }))');
  const answer = (r: object) => page.evaluate(`window.repairs.shift().resolve(${JSON.stringify(r)})`);
  const say = (versions: typeof VERSIONS) => page.evaluate(`window.say(${JSON.stringify(damaged(versions))})`);
  const focused = () => page.evaluate<string | undefined>('document.activeElement?.textContent');

  it('lists the versions with their dates, the newest chosen, and restores the one chosen once, then opens the project', async () => {
    await say(VERSIONS);
    const radios = dialog().getByRole('radio');
    await expect.poll(() => radios.count()).toBe(2);
    await expect
      .poll(() => dialog().getByRole('group', { name: 'Restore a saved version' }).innerText())
      .toMatch(/Before the redesign\s*Nov 20(, 2026)?, 10:30 AM\s*Starting version\s*Nov 2(, 2026)?, 9:00 AM/);
    expect(await radios.nth(0).isChecked()).toBe(true);
    // Focus on the chosen version, not on Restore: a key still held from opening the project restores nothing.
    await expect.poll(() => page.evaluate<string | null>('document.activeElement?.getAttribute("value")')).toBe('vtwo00001');

    await dialog()
      .getByRole('radio', { name: /Starting version/ })
      .check();
    await restoreButton().click();
    await dialog().getByRole('button', { name: 'Restoring…' }).waitFor();
    // Pressed again while it restores: nothing more is asked.
    await dialog().getByRole('button', { name: 'Restoring…' }).click({ force: true });
    expect(await repairs()).toEqual([{ dir: DIR, version: 'vone00001' }]);

    await answer({ ok: true, name: 'Starting version', archive: `${DIR}/.siteorigin/recovery/repair-2026-12-06T10-00-00Z-ab12` });
    await expect.poll(() => page.evaluate<boolean>('window.shown()')).toBe(false);
    expect(await page.evaluate<string[]>('window.reopened')).toEqual([DIR]);
    expect(await page.evaluate<string[]>('window.toasts()')).toEqual([
      `Restored “Starting version”. The project’s files as they were are kept in ${DIR}/.siteorigin/recovery/repair-2026-12-06T10-00-00Z-ab12.`
    ]);
  });

  it('says the files kept are from before the first attempt when one before it stopped part way (#6383)', async () => {
    const archive = `${DIR}/.siteorigin/recovery/repair-2026-12-06T10-00-00Z-ab12`;
    await say(VERSIONS);
    await restoreButton().click();
    await expect.poll(repairs).toHaveLength(1);
    await answer({ ok: true, name: 'Before the redesign', archive, retried: true });
    await expect
      .poll(() => page.evaluate<string[]>('window.toasts()'))
      .toEqual([`Restored “Before the redesign”. The project’s files as they were before the first attempt are kept in ${archive}.`]);
  });

  it('says why a version could not be restored, and stays for another to be chosen', async () => {
    await say(VERSIONS);
    await restoreButton().click();
    await expect.poll(repairs).toEqual([{ dir: DIR, version: 'vtwo00001' }]);
    await answer({ ok: false, message: 'Part of this saved version is missing or damaged, so it can’t be restored.' });
    await expect
      .poll(() => dialog().getByRole('alert').innerText())
      .toBe('Part of this saved version is missing or damaged, so it can’t be restored.');
    expect(await page.evaluate<string[]>('window.reopened')).toEqual([]);
    await dialog()
      .getByRole('radio', { name: /Starting version/ })
      .check();
    await restoreButton().click();
    await expect.poll(repairs).toEqual([{ dir: DIR, version: 'vone00001' }]);
  });

  it('with no version to offer, says so and offers what it did before', async () => {
    await say([]);
    await dialog()
      .getByText(
        'No saved version of this project can be read. Restore the affected project files from a backup or an earlier copy, then open the project again.'
      )
      .waitFor();
    expect(await restoreButton().count()).toBe(0);
    expect(await dialog().getByRole('radio').count()).toBe(0);
    await expect.poll(focused).toBe('Show in folder');
  });
});
