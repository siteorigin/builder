/**
 * A GraphQL source's query and variables are written in code editors (#3051): line numbers, GraphQL's colours and
 * matched brackets, the variables checked as JSON while they are typed, Tab and Escape out of each as the script's
 * editor does, and the operation to run sent with the settings. The real dialog runs in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://source-graphql-editors.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(SourceDialog, { collectionId: 'team', onClose: () => {} })));"
].join('\n');

/** The preload bridge: a Test records the settings it was given and answers with a failure; every other call answers nothing. */
const BRIDGE = `
  window.__drafts = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.testSource' && window.__drafts.push(args[0]), Promise.resolve(path === 'project.sourceSecretNames' ? [] : path === 'project.testSource' ? { ok: false, code: 'failed', message: 'not read' } : path === 'on' ? () => {} : undefined))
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
        name: 'source-graphql-editors',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The source dialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the code editors of a GraphQL source (#3051)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let script = '';
  const errors: string[] = [];
  const state = run(createStarterState('blank', 'Test Studio', false), {
    type: 'collection.create',
    collectionId: 'team',
    name: 'Team',
    kind: 'structured'
  });
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const query = () => page.getByTestId('source-graphql');
  const variables = () => page.getByTestId('source-variables');
  /** What has focus: its test ID, or the test ID of the editor frame it is in, and whether it is the editable text. */
  const focus = () =>
    page.evaluate(`(() => {
      const el = document.activeElement;
      const frame = el && el.closest('[data-testid]');
      return { in: frame ? frame.dataset.testid : null, text: !!el && el.classList.contains('cm-content'), label: el ? el.getAttribute('aria-label') : null };
    })()`) as Promise<{ in: string | null; text: boolean; label: string | null }>;

  beforeAll(async () => {
    const [bundled, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = bundled;
    browser = launched;
  }, 120_000);
  beforeEach(async () => {
    await page?.close();
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__project=${json(state)};${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Kind of source').selectOption('graphql');
    await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/graphql');
    await query().locator('.cm-content').waitFor();
  });
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it('shows the query with line numbers, GraphQL’s colours and its brackets matched', async () => {
    expect(await page.locator('textarea').count()).toBe(0);
    await query().locator('.cm-content').click();
    await page.keyboard.type('query People($first: Int) {\n  people(first: $first) { id }\n}');
    expect(await query().locator('.cm-lineNumbers .cm-gutterElement').allInnerTexts()).toEqual(expect.arrayContaining(['1', '2', '3']));
    // Its keyword, its variable and a field are each given a colour of their own (the harness leaves the app's colour
    // variables out, so each is told by its highlight class).
    const colour = (word: string) =>
      query()
        .locator('.cm-line span')
        .evaluateAll(
          (spans, w) =>
            (spans as unknown as Array<{ textContent: string | null; className: string }>).find((s) => s.textContent === w)?.className ||
            null,
          word
        );
    const [kw, variable, field] = await Promise.all([colour('query'), colour('$first'), colour('people')]);
    expect([kw, variable, field].every(Boolean)).toBe(true);
    expect(new Set([kw, variable, field]).size).toBe(3);
    // The caret after the last brace marks it and the brace it closes.
    await page.keyboard.press('End');
    expect(await query().locator('.cm-matchingBracket').allInnerTexts()).toEqual(['{', '}']);
    // It is named by its label.
    expect(await query().locator('.cm-content').getAttribute('aria-labelledby')).toBe(
      await page.getByText('Query', { exact: true }).getAttribute('id')
    );
    expect(errors).toEqual([]);
  });

  it('checks the variables as JSON while they are typed, marks the slip and takes the person to it', async () => {
    const content = variables().locator('.cm-content');
    await content.click();
    await page.keyboard.type('{\n  "first": 10\n  "after": null\n}');
    const error = page.locator('.field-error', { hasText: 'can’t be read as JSON' });
    await error.waitFor();
    expect(await error.textContent()).toContain('Line 3');
    expect(await content.getAttribute('aria-invalid')).toBe('true');
    expect((await content.getAttribute('aria-describedby'))?.split(' ')).toContain(await error.getAttribute('id'));
    expect(await variables().locator('.cm-lintRange-error').innerText()).toBe('"');
    expect(await variables().locator('.cm-lineNumbers .cm-gutterElement', { hasText: /^3$/ }).count()).toBe(1);
    // A link to the line puts the caret on it.
    await query().locator('.cm-content').click();
    await error.getByRole('button', { name: 'Line 3' }).click();
    expect(await focus()).toMatchObject({ in: 'source-variables', text: true });
    // Put right, the problem goes; another value than an object is asked to be one.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('End');
    await page.keyboard.type(',');
    await error.waitFor({ state: 'detached' });
    expect(await content.getAttribute('aria-invalid')).toBeNull();
    // The same slip pasted over the whole text is marked again, though it reads as before.
    const selectAll = process.platform === 'darwin' ? 'Meta+a' : 'Control+a';
    await page.keyboard.press(selectAll);
    await page.keyboard.insertText('{\n"first": 11\n"after": null\n}');
    await expect.poll(() => variables().locator('.cm-lintRange-error').count()).toBe(1);
    await error.waitFor();
    await page.keyboard.press(selectAll);
    await page.keyboard.insertText('{\n"first": 12\n"after": null\n}');
    await expect.poll(() => variables().locator('.cm-lintRange-error').count()).toBe(1);
    expect(await error.textContent()).toContain('Line 3');
    await page.keyboard.press(selectAll);
    await page.keyboard.type('[1]');
    await page.locator('.field-error', { hasText: 'The variables are a JSON object' }).waitFor();
    expect(errors).toEqual([]);
  });

  it('leaves each editor by Tab and Escape, as the script’s does, and focuses the query from the footer’s prompt', async () => {
    await page.getByLabel('Name', { exact: true }).fill('People');
    // The query is the setting the Test still needs: the prompt takes the person into it.
    await page.getByRole('button', { name: 'Give the query' }).click();
    expect(await focus()).toMatchObject({ in: 'source-graphql', text: true });
    await page.keyboard.press('Tab');
    expect(await focus()).toMatchObject({ in: 'source-variables', text: true });
    await page.keyboard.press('Tab');
    expect(await focus()).toMatchObject({ label: null, text: false });
    expect((await focus()).in).not.toBe('source-variables');
    await page.keyboard.press('Shift+Tab');
    expect(await focus()).toMatchObject({ in: 'source-variables', text: true });
    // Escape leaves the editor for its frame, so a second one is the dialog's.
    await page.keyboard.press('Escape');
    expect(await focus()).toMatchObject({ in: 'source-variables', text: false });
    expect(errors).toEqual([]);
  });

  it('sends the operation to run with the settings it tests', async () => {
    await page.getByLabel('Name', { exact: true }).fill('People');
    await query().locator('.cm-content').click();
    await page.keyboard.type('query Drafts { drafts { id } }\nquery People { people { id } }');
    await page.getByLabel('Operation to run').fill('People');
    await page.getByTestId('source-test').click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __drafts: unknown[] }).__drafts.length)).toBe(1);
    expect(
      await page.evaluate(() => (globalThis as unknown as { __drafts: Array<{ config: Record<string, unknown> }> }).__drafts[0].config)
    ).toMatchObject({ graphql: 'query Drafts { drafts { id } }\nquery People { people { id } }', operationName: 'People' });
    expect(errors).toEqual([]);
  });
});
