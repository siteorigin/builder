/**
 * The shared footer's newsletter sign-up in the Inspector (#4131): a switch on the footer adds one Signup form to its
 * Newsletter sign-up slot or removes it, planned against the project it was read from, and while it is on the way to its
 * settings and whether it is connected. The real Inspector and store run in a real browser, over a project the engine
 * made; the bridge records the edits it sends.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { InstanceNode, ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { footerNewsletterOps } from '@shared/footer-newsletter';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://inspector-footer-newsletter.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Inspector } from ${renderer('panels/Inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.selection = () => useStore.getState().selection;',
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.packs = (list) => registerPacks(list);',
  "const root = createRoot(document.getElementById('root'));",
  'window.show = (state, patch) => {',
  "  flushSync(() => useStore.setState({ snapshot: { workspaceKey: 'w', revision: 1, state }, pageId: state.site.homePageId, selection: null, leftTab: null, mode: 'edit', post: null, postPreviewAt: null, seoSubject: null, ...patch }));",
  "  flushSync(() => root.render(h('div', { id: 'dock-panel-inspect' }, h(Inspector))));",
  '};'
].join('\n');

/** The preload bridge: every call answers nothing, and each batch of edits sent to the project is recorded. */
const BRIDGE = `
  window.sent = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') window.sent.push({ ...args[0], opts: args[1] });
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
        name: 'inspector-footer-newsletter',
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

/** The business starter, its footer selected, with the sign-up turned on when asked. */
function project(on = false) {
  const s0 = createStarterState('business', 'Kloof', false);
  const owner = { kind: 'shell' as const, id: 'footer' };
  const nodeId = s0.site.shell.footer.rootIds[0];
  const state = on
    ? applyOperations(s0, footerNewsletterOps(s0, owner, s0.site.shell.footer.nodes[nodeId] as InstanceNode, true)).state
    : s0;
  const footer = state.site.shell.footer.nodes[nodeId] as InstanceNode;
  return { state: state as ProjectState, owner, nodeId, signupId: footer.slots?.newsletter?.[0] };
}

describe.skipIf(!browserInstalled)('the footer’s newsletter sign-up in the Inspector (#4131)', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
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
    await page.evaluate((list) => (globalThis as unknown as { packs: (l: unknown) => void }).packs(list), listThemes() as unknown);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = async ({ state, owner, nodeId }: ReturnType<typeof project>) => {
    const selection = { owner, instancePath: [], nodeId };
    await page.evaluate(([st, sel]) => (globalThis as unknown as { show: (a: unknown, b: unknown) => void }).show(st, { selection: sel }), [
      state,
      selection
    ] as const);
    await page.getByRole('switch', { name: 'Show a sign-up form' }).waitFor();
  };
  const batches = () =>
    page.evaluate(
      () => (globalThis as unknown as { sent: Array<{ operations: unknown[]; expectedRevision?: number; opts?: { label?: string } }> }).sent
    );
  const toggle = () => page.getByRole('switch', { name: 'Show a sign-up form' });

  it('turns the sign-up on in one edit, with no Developer mode and no second row under Slots', async () => {
    const placed = project();
    await show(placed);
    expect(await toggle().getAttribute('aria-checked')).toBe('false');
    expect(await page.locator('#dock-panel-inspect').innerText()).not.toMatch(/Slots/);
    await toggle().click();
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    const sent = await batches();
    expect(sent).toHaveLength(1);
    expect(sent[0].opts?.label).toBe('Add a newsletter sign-up to the footer');
    // Planned against the project it was read from (revision 1), so a project that has moved on refuses it.
    expect(sent[0].expectedRevision).toBe(1);
    expect(sent[0].operations).toHaveLength(2);
    const [insert, heading] = sent[0].operations as Array<Record<string, unknown>>;
    expect(insert).toMatchObject({
      type: 'node.insert',
      owner: placed.owner,
      parentId: placed.nodeId,
      slot: 'newsletter',
      componentId: 'block.signup'
    });
    expect(heading).toEqual({
      type: 'instance.setProp',
      owner: placed.owner,
      nodeId: insert.newNodeId,
      prop: 'headingLevel',
      value: 'h2'
    });
  });

  it('while on, says the form is not connected yet, leads to its settings, and turns off by removing that form', async () => {
    const placed = project(true);
    expect(placed.signupId).toBeDefined();
    await show(placed);
    expect(await toggle().getAttribute('aria-checked')).toBe('true');
    const text = await page.locator('#dock-panel-inspect').innerText();
    expect(text).toContain('Not connected to a form service yet, so visitors can’t send it.');
    await toggle().click();
    await page.waitForFunction(() => (globalThis as unknown as { sent: unknown[] }).sent.length > 0);
    const sent = await batches();
    expect(sent[0].operations).toEqual([{ type: 'node.remove', owner: placed.owner, nodeId: placed.signupId }]);
    expect(sent[0].opts?.label).toBe('Remove the newsletter sign-up from the footer');
    expect(sent[0].expectedRevision).toBe(1);
    await show(placed);
    await page.getByRole('button', { name: 'Edit sign-up' }).click();
    const selected = await page.evaluate(() => (globalThis as unknown as { selection: () => unknown }).selection());
    expect(selected).toMatchObject({ owner: placed.owner, instancePath: [], nodeId: placed.signupId });
  });

  it('can’t be switched in Content mode, and says why', async () => {
    const placed = project();
    await show({ ...placed, state: { ...placed.state, manifest: { ...placed.state.manifest, editingMode: 'content' } } });
    expect(await toggle().isDisabled()).toBe(true);
    // The reason is said with it, as its description.
    const described = (await toggle().getAttribute('aria-describedby'))!.split(' ')[0];
    expect(await page.locator(`[id="${described}"]`).innerText()).toContain('Content mode protects the site’s design');
    expect(await batches()).toEqual([]);
  });
});
