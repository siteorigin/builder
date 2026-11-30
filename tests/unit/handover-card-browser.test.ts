/**
 * The client handover note in a real browser (#2406): written in the Project panel, which marks it seen on this
 * computer so its author is never greeted by it, and shown as the welcome card, whose three actions lead to editing,
 * Settings at AI and Export. Each change goes to the project as handover.update, applied here by the engine as main would.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://handover-card.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { applyOperations } from ${JSON.stringify(resolve('src/engine/apply'))};`,
  `import { ProjectBrief } from ${renderer('panels/ProjectBrief')};`,
  `import { HandoverCard } from ${renderer('components/HandoverCard')};`,
  `import { handoverCardOnOpen, handoverUnseen } from ${renderer('lib/handover-seen')};`,
  `import { useStore } from ${renderer('store')};`,
  'const state = window.__project;',
  'window.sent = [];',
  'window.__apply = async (batch, opts) => {',
  '  window.sent.push({ operations: batch.operations, label: opts?.label });',
  '  const snap = useStore.getState().snapshot;',
  '  const next = applyOperations(snap.state, batch.operations).state;',
  '  useStore.setState({ snapshot: { ...snap, state: next, revision: snap.revision + 1 } });',
  '  return { ok: true, revision: snap.revision + 1, results: [] };',
  '};',
  "const snapshot = { state, revision: 1, workspaceKey: 'w1' };",
  // As App.openSnapshot does when the project arrives.
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, snapshot, selection: null, rightTab: 'chat', modal: handoverCardOnOpen(snapshot, { remote: false, dialogOpen: false }) }));",
  "const Card = () => { const m = useStore((s) => s.modal); return m?.kind === 'handover' ? h(HandoverCard) : null; };",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('div', { className: 'panel-body' }, h(ProjectBrief)), h(Card))));",
  'window.store = useStore;',
  'window.unseen = () => handoverUnseen(useStore.getState().snapshot.state.handover);'
].join('\n');

const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.apply' ? window.__apply(...args) : any(''))
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'handover-card',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The handover card did not bundle');
  return chunk.code;
}

const NOTE = 'Hi Ana!\nChange the class times on the Classes page.';

describe.skipIf(!browserInstalled)('the client handover note (#2406)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function open(state: ProjectState) {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const project = JSON.stringify(state).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project};</script><script src="/app.js"></script>` })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Handover note').waitFor();
  }

  const fresh = () => createStarterState('business', 'Harbour Pottery', false);
  const sent = () => page.evaluate<Array<{ operations: Array<Record<string, unknown>>; label: string }>>('window.sent');
  const modal = () => page.evaluate<unknown>('window.store.getState().modal');
  const dialog = () => page.getByRole('dialog');

  it('is written in the Project panel and never greets its author, who can still show the card', async () => {
    await open(fresh());
    // No note: no card, and no way to show one.
    expect(await dialog().count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Show welcome card' }).count()).toBe(0);
    const field = page.getByLabel('Handover note');
    await field.fill(NOTE);
    await field.blur();
    await expect.poll(sent).toEqual([{ operations: [{ type: 'handover.update', note: NOTE }], label: 'Edit handover note' }]);
    // Written here, so seen here: the project opening again on this computer shows no card.
    expect(await page.evaluate('window.unseen()')).toBe(false);
    await page.getByRole('button', { name: 'Show welcome card' }).click();
    await expect.poll(() => dialog().count()).toBe(1);
    expect(await dialog().textContent()).toContain('Change the class times on the Classes page.');
  });

  it('greets whoever opens a project with a note not seen here, once, with its three ways to begin', async () => {
    const state = applyOperations(fresh(), [{ type: 'handover.update', note: NOTE }]).state;
    await open(state);
    await expect.poll(() => dialog().count()).toBe(1);
    const said = (await dialog().textContent()) ?? '';
    expect(said).toContain('Welcome to Harbour Pottery');
    expect(said).toContain('Hi Ana!');
    // Seen once shown: opening the project again greets no one.
    expect(await page.evaluate('window.unseen()')).toBe(false);
    await page.getByRole('button', { name: /Connect an AI provider/ }).click();
    expect(await modal()).toEqual({ kind: 'settings', tab: 'ai' });
    await page.evaluate("window.store.setState({ modal: { kind: 'handover', opening: 'w1' } })");
    await page.getByRole('button', { name: /Export the site/ }).click();
    expect(await modal()).toEqual({ kind: 'export' });
    await page.evaluate("window.store.setState({ modal: { kind: 'handover', opening: 'w1' } })");
    await page.getByRole('button', { name: /Start editing/ }).click();
    expect(await modal()).toBeNull();
    expect(await page.evaluate("window.store.getState().rightTab")).toBe('inspect');
    // Escape dismisses it too.
    await page.evaluate("window.store.setState({ modal: { kind: 'handover', opening: 'w1' } })");
    await expect.poll(() => dialog().count()).toBe(1);
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog().count()).toBe(0);
  });
});
