/**
 * New code component with code that has errors (#4118), in a real browser: Create and insert (or Cmd+S) shows the
 * errors and never sends the code to the AI; Fix with AI is the author's own action, its fix is shown line by line
 * before anything is created, and only the author's own Create writes it.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CODE_STARTER, CODE_STARTER_PROPERTIES } from '@shared/code-starter';
// Bundled through vite below; imported too, so a change to them selects this test (`vitest --changed`).
import '../../src/renderer/src/panels/SourceModal.tsx?raw';
import '../../src/renderer/src/panels/AiCodeFix.tsx?raw';
import '../../src/renderer/src/lib/code.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://new-code-ai-fix.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { NewCodeComponentModal } from ${renderer('panels/SourceModal')};`,
  `import { useStore } from ${renderer('store')};`,
  "window.__useEditor = () => flushSync(() => useStore.setState(s => ({ settings: { ...s.settings, ai: { enabled: true, provider: 'openai', routing: 'fixed', editorModel: 'local-2b' } }, providers: [{id:'openai',configured: false}] })));",
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'newCode' }, settings: { ai: window.__ai ? { provider: 'openai' } : {} }, providers: window.__ai ? [{ id: 'openai', configured: true }] : [] }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(NewCodeComponentModal)));"
].join('\n');

/**
 * The preload bridge: code holding `{oops` has an error, the code-fixing agent answers with `window.__fix`, and each
 * fix asked for and each edit applied is recorded; every other call answers nothing.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  const answers = {
    validateSource: async (source) => {
      const bad = source.includes('{oops');
      const diagnostics = bad ? [{ severity: 'error', line: 12, column: 3, message: 'Expected token }' }] : [];
      return { ok: !bad, errors: bad ? ['Line 12: Expected token }'] : [], diagnostics, props: null };
    },
    apply: async (batch) => (window.__calls.push(['apply', batch]), { ok: true, revision: 2 })
  };
  const aiAnswers = {
    fixCode: async (source, manifest) => (window.__calls.push(['fix', source, manifest]), window.__fix),
    cancelFix: async () => void window.__calls.push(['cancelFix'])
  };
  const project = new Proxy({}, { get: (_, key) => answers[key] ?? any('project.' + String(key)) });
  const ai = new Proxy({}, { get: (_, key) => aiAnswers[key] ?? any('ai.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'app' ? { editorModels: async () => ({models:[],active:'local-2b',sequence:1}) } : key === 'ai' ? ai : key === 'platform' ? 'darwin' : key === 'then' ? undefined : any(String(key))) });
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
        name: 'new-code-ai-fix',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the new component dialog did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('fixing a new code component’s errors with the AI (#4118)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];
  const BROKEN = `${CODE_STARTER}<p>{oops</p>\n`;
  const FIXED = `${CODE_STARTER}<p>oops</p>\n`;
  const calls = async (kind: 'fix' | 'apply') => ((await page.evaluate('window.__calls')) as unknown[][]).filter((c) => c[0] === kind);
  const saveKey = () => page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');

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

  const open = async (ai: boolean) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const fix = { ok: true, source: FIXED, explanation: 'Removed the stray brace.' };
    await page.route(`${SITE}/**`, (route) => {
      if (new URL(route.request().url()).pathname === '/app.js')
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__ai = ${ai}; window.__fix = ${JSON.stringify(fix).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.cm-content').waitFor();
    await page.getByLabel('Name', { exact: true }).fill('Counter');
    await page.locator('.cm-content').click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
    await page.keyboard.insertText(BROKEN);
    await expect.poll(() => page.locator('button.code-save').textContent(), { timeout: 15000 }).toBe('Review errors');
  };

  it('offers a local code repair with Studio One and no provider key', async () => {
    await open(false);
    await page.evaluate('window.__useEditor()');
    const fix = page.getByRole('button', { name: 'Fix with AI' });
    await expect.poll(() => fix.isEnabled({ timeout: 800 }).catch(() => false)).toBe(true);
    expect(await calls('fix')).toEqual([]);
    await fix.hover();
    await page
      .getByText('Uses Studio One on this computer. You see its fix before anything is saved.', { exact: true })
      .first()
      .waitFor({ timeout: 5000 });
    await fix.click();
    await page.locator('.code-ai-fix').waitFor();
    expect(await calls('fix')).toEqual([['fix', BROKEN, { properties: CODE_STARTER_PROPERTIES }]]);
    expect(await calls('apply')).toEqual([]);
  });

  it('shows the errors on Create, and creates the AI’s fix only once the author takes it and creates', async () => {
    await open(true);
    expect(await page.locator('body').textContent()).not.toMatch(/repaired automatically|fixes errors and creates/);
    await saveKey();
    await page.locator('.code-problems', { hasText: 'Expected token }' }).waitFor();
    expect(await calls('fix')).toEqual([]);
    expect(await calls('apply')).toEqual([]);
    await page.getByRole('button', { name: 'Fix with AI' }).click();
    const offer = page.locator('.code-ai-fix');
    await offer.waitFor();
    expect(await offer.textContent()).toContain('Removed the stray brace.');
    expect(await offer.locator('li.removed code').allTextContents()).toEqual(['<p>{oops</p>']);
    expect(await offer.locator('li.added code').allTextContents()).toEqual(['<p>oops</p>']);
    expect(await calls('fix')).toEqual([['fix', BROKEN, { properties: CODE_STARTER_PROPERTIES }]]);
    expect(await calls('apply')).toEqual([]);
    await offer.getByRole('button', { name: 'Use the AI’s fix' }).click();
    await offer.waitFor({ state: 'detached' });
    await expect.poll(() => page.locator('button.code-save').textContent(), { timeout: 15000 }).toBe('Create and insert');
    expect(await calls('apply')).toEqual([]);
    await page.locator('button.code-save').click();
    await expect.poll(async () => (await calls('apply')).length).toBeGreaterThan(0);
    const [[, batch]] = (await calls('apply')) as [[string, { operations: Array<{ type: string; source: string }> }]];
    expect(batch.operations[0]).toMatchObject({ type: 'component.createCode', source: FIXED });
  });

  it('offers no AI fix without a provider, and still shows the errors', async () => {
    await open(false);
    await page.locator('button.code-save').click();
    await page.locator('.code-problems', { hasText: 'Expected token }' }).waitFor();
    expect(await page.getByRole('button', { name: 'Fix with AI' }).count()).toBe(0);
    expect(await calls('fix')).toEqual([]);
    expect(await calls('apply')).toEqual([]);
  });
});
