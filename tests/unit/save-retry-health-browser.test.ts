/**
 * Retry of a save that did not finish, in Project health, in a real browser (#3840): the row that says the save stopped
 * offers Retry, which asks main to finish it for this opening, says so while it runs, and says why when it fails again.
 * A save that failed outright offers no Retry: it is made again instead.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://save-retry-health.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HealthModal } from ${renderer('panels/StatusBar')};`,
  `import { useStore } from ${renderer('store')};`,
  'const snapshot = (saveFailure) => ({ state: window.__project, revision: 1, workspaceKey: "w1", conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], saveFailure });',
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'health' }, keptSampleContent: [], heldEdits: [], snapshot: snapshot(window.__failure) }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(HealthModal)));",
  // The project as main sends it again.
  'window.__send = (saveFailure) => flushSync(() => useStore.setState({ snapshot: snapshot(saveFailure) }));'
].join('\n');

/**
 * The preload bridge: Retry is recorded on window.__retries and answers when the test calls window.__answer; the
 * snapshot it reads after is the one shown. Every other call answers nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__retries = [];
  const project = new Proxy({}, {
    get: (_, key) =>
      key === 'retrySave'
        ? (opening) => new Promise((answer) => { window.__retries.push(opening); window.__answer = answer; })
        : key === 'snapshot'
          ? async () => null
          : any('project.' + String(key))
  });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'then' ? undefined : any(String(key))) });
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
        name: 'save-retry-health',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Project health did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('Retry of a save that did not finish, in Project health (#3840)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const unfinished = { kind: 'unfinished', label: 'Change description', message: 'An earlier save did not finish.' };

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

  const open = async (failure: object, shows = 'did not finish') => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(state)}; window.__failure = ${json(failure)};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.health-row', { hasText: shows }).waitFor();
  };
  const row = () => page.locator('.health-row', { hasText: 'did not finish' });

  it('offers Retry where the save stopped, says so while it runs, and says why when it fails again', async () => {
    await open(unfinished);
    expect(await row().locator('.health-text').textContent()).toBe(
      'Saving “Change description” did not finish, so nothing more is saved for now. Check that the disk has room and the project folder can be written to, then choose Retry to finish saving “Change description”. Changes you make until then are not saved.'
    );
    const retry = row().getByRole('button');
    expect(await retry.allTextContents()).toEqual(['Retry']);
    await retry.click();
    // Asked of main for this opening, once, however often it is pressed while it runs.
    await expect.poll(() => retry.textContent()).toBe('Retrying…');
    expect(await retry.getAttribute('aria-disabled')).toBe('true');
    // Pressed again meanwhile (it stays focusable, so it is only marked unavailable): nothing more is asked.
    await retry.click({ force: true });
    expect(await page.evaluate('window.__retries')).toEqual(['w1']);
    // Still not finished: main says why, and the project as it sends it again shows it in the row.
    const why = 'The save still could not be finished: there is not enough space on the disk. Free up some space, then choose Retry again.';
    await page.evaluate((message) => {
      (globalThis as unknown as { __send: (f: object) => void }).__send({
        kind: 'unfinished',
        label: 'Change description',
        message: 'An earlier save did not finish.',
        retryError: message
      });
      (globalThis as unknown as { __answer: (r: object) => void }).__answer({ ok: false, message });
    }, why);
    await expect.poll(() => retry.textContent()).toBe('Retry');
    expect(await retry.getAttribute('aria-disabled')).toBeNull();
    expect(await row().locator('.health-below [role="status"]').textContent()).toBe(why);
    // Pressed again, it is asked again.
    await retry.click();
    expect(await page.evaluate('window.__retries')).toEqual(['w1', 'w1']);
    // Refused before main could try (the AI still working): said in the row, though the project sent nothing new.
    const refused = 'The AI is still working. Wait for it to finish, or stop it, then choose Retry.';
    await page.evaluate(() =>
      (globalThis as unknown as { __send: (f: object) => void }).__send({
        kind: 'unfinished',
        label: 'Change description',
        message: 'An earlier save did not finish.'
      })
    );
    await page.evaluate(
      (message) => (globalThis as unknown as { __answer: (r: object) => void }).__answer({ ok: false, message }),
      refused
    );
    await expect.poll(() => row().locator('.health-below [role="status"]').textContent()).toBe(refused);
    await retry.click();
    expect(await page.evaluate('window.__retries')).toEqual(['w1', 'w1', 'w1']);
    // A new attempt clears what the last one said.
    await expect.poll(() => row().locator('.health-below [role="status"]').textContent()).toBe('');
    await page.evaluate(() =>
      (globalThis as unknown as { __answer: (r: object) => void }).__answer({ ok: true, finished: true, notes: [] })
    );
    await expect.poll(() => retry.textContent()).toBe('Retry');
  });

  it('offers no Retry for a save that failed with nothing of it written', async () => {
    await open({ kind: 'failed', label: 'Change description', message: 'ENOSPC: no space left on device' }, 'could not be saved');
    const failed = page.locator('.health-row', { hasText: 'could not be saved' });
    expect(await failed.locator('.health-actions').count()).toBe(0);
    expect(await failed.getByRole('button', { name: /Retry/ }).count()).toBe(0);
  });
});
