/**
 * Switch placements (#3479) in a real browser with the editor's stylesheets: from Make it my own's card the placement
 * the author started from is chosen and switches alone; Switch everywhere chooses every one and names how far that
 * reaches; what can't carry over is listed before the switch; a placement that can't switch says why; and the change
 * is sent as one batch checked against the revision shown.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { listThemes } from '@catalogue/index';
import { pageOwner, placed, rebuiltProject } from './fixtures/rebuilt-switch';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://switch-placements.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

// The request's card beside the dialog, each mounted as the editor mounts it.
const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SwitchPlacementsModal } from ${renderer('panels/Dialogs')};`,
  `import { ResultCard } from ${renderer('panels/chat/ResultCard')};`,
  `import { openSwitch } from ${renderer('lib/switch-placements')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  "const snapshot = { state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], readOnly: null };",
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot, pageId: window.__project.site.homePageId, modal: null, selection: null, runtime: { state: 'ready', url: location.origin }, viewport: 1280 }));",
  'window.store = useStore;',
  'window.openSwitch = openSwitch;',
  "function Dialog() { const m = useStore((s) => s.modal); return m?.kind === 'switch-placements' ? h(SwitchPlacementsModal, { from: m.from, to: m.to, start: m.start, openedIn: m.workspaceKey }) : null; }",
  "function Card() { const m = useStore((s) => s.testCard); return m ? h('div', { className: 'chat-thread' }, h(ResultCard, { m, undoable: false, latest: true, canCompose: true, onUndo: () => {}, onReview: () => {} })) : null; }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h(Card), h(Dialog))));"
].join('\n');

/** The preload bridge: every edit is recorded and accepted; everything else answers nothing. */
const BRIDGE = `
  window.__applied = [];
  const answer = (path, args) => {
    if (path === 'project.apply') { window.__applied.push(args); return { ok: true, results: [], revision: 2 }; }
    if (path === 'project.savedComponents') return [];
    if (path === 'project.componentThumb') return { state: 'unavailable' };
    return null;
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => { const p = Promise.resolve(answer(path, args)); const r = () => undefined; r.then = p.then.bind(p); r.catch = p.catch.bind(p); r.finally = p.finally.bind(p); return r; }
  });
  window.builder = any('');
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
        name: 'switch-placements',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the dialog did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

describe.skipIf(!browserInstalled)('Switch placements in the editor (#3479)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  const { state, cta, mine } = rebuiltProject();
  const home = pageOwner(state, 'Home');
  const about = pageOwner(state, 'About');
  const homeNode = placed(state, home, cta).id;
  const aboutNode = placed(state, about, cta).id;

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

  const load = async (project: ProjectState = state) => {
    page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on(
      'console',
      (m) => void (m.type() === 'error' && /Maximum update depth|getSnapshot should be cached/.test(m.text()) && errors.push(m.text()))
    );
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__packs = ${json(listThemes())};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.waitForFunction('!!window.store');
  };
  type Store = { store: { setState: (p: unknown) => void; getState: () => Record<string, unknown> } };
  const write = (patch: Record<string, unknown>) => page.evaluate((p) => (globalThis as unknown as Store).store.setState(p), patch);
  const stored = <T>(key: string) => page.evaluate((k) => (globalThis as unknown as Store).store.getState()[k], key) as Promise<T>;
  const applied = () => page.evaluate<Array<[{ operations: unknown[]; expectedRevision?: number }, { label: string }]>>('window.__applied');
  const dialog = () => page.getByTestId('switch-placements-dialog');
  const row = (owner: { kind: string; id: string }, nodeId: string) =>
    dialog().locator(`[data-switch-row="${owner.kind}:${owner.id}:${nodeId}"]`);
  const confirm = () => page.locator('[data-switch-confirm]');

  it('switches the placement Make it my own was asked from, from its card, listing what it can’t carry over', async () => {
    await load();
    // The request, as the Inspector sent it, and the card of the run that kept the design.
    const request = {
      id: 'u1',
      role: 'user',
      text: 'Make “Call to action” my own.',
      time: new Date(0).toISOString(),
      context: { task: 'rebuild', rebuild: { definitionId: cta, name: 'Call to action', placement: { owner: home, nodeId: homeNode } } }
    };
    const card = {
      id: 'm1',
      role: 'assistant',
      text: 'Built it.',
      time: new Date(0).toISOString(),
      runId: 'r1',
      result: {
        status: 'completed',
        summary: 'Built it.',
        changes: [],
        validation: [],
        canUndo: true,
        rebuilt: { from: cta, definitionId: mine }
      }
    };
    await write({ conversation: { id: 'c1', title: 'Chat', messages: [request, card] }, testCard: card });
    await page.locator('[data-switch-rebuilt]').click();
    await dialog().waitFor();
    expect(await stored<{ to?: string }>('modal')).toMatchObject({
      kind: 'switch-placements',
      from: cta,
      to: mine,
      start: { owner: home, nodeId: homeNode }
    });
    expect(await row(home, homeNode).locator('input').isChecked()).toBe(true);
    expect(await row(about, aboutNode).locator('input').isChecked()).toBe(false);
    expect(await row(home, homeNode).textContent()).toContain('Drops Eyebrow');
    expect(await row(about, aboutNode).textContent()).toContain('Keeps all its content');
    // What can't carry over is listed before the switch, by where it is, and the button says what it drops.
    const drops = await dialog().locator('[data-switch-drops] .swap-field').allTextContents();
    expect(drops).toEqual(['Home: Eyebrow', 'Home: Button link']);
    expect(await confirm().textContent()).toBe('Switch and drop 2 fields');
    await confirm().click();
    await expect.poll(() => stored<unknown>('modal')).toBeNull();
    const [[batch, opts]] = await applied();
    expect(batch).toEqual({
      operations: [{ type: 'instance.swapComponent', owner: home, nodeId: homeNode, definitionId: mine, allowDrops: true }],
      expectedRevision: 1
    });
    expect(opts.label).toBe('Switch 1 placement to My call to action');
  });

  it('switches every placement in one batch with Switch everywhere, which names how far it reaches', async () => {
    await load();
    await page.evaluate(
      ([from, to]) => (globalThis as unknown as { openSwitch: (f: string, t: string) => void }).openSwitch(from, to),
      [cta, mine]
    );
    await dialog().waitFor();
    // Nothing was started from: nothing is chosen, and nothing can be switched yet.
    expect(await dialog().locator('input:checked').count()).toBe(0);
    expect(await confirm().isDisabled()).toBe(true);
    expect(await dialog().locator('[data-switch-reach]').textContent()).toBe('Everywhere: 2 placements on 2 pages');
    await dialog().locator('[data-switch-everywhere]').click();
    expect(await dialog().locator('input:checked').count()).toBe(2);
    expect(await dialog().textContent()).toContain('Switches 2 placements on 2 pages.');
    await confirm().click();
    await expect.poll(() => stored<unknown>('modal')).toBeNull();
    const calls = await applied();
    expect(calls).toHaveLength(1);
    expect(calls[0][0].expectedRevision).toBe(1);
    expect(calls[0][0].operations).toEqual([
      { type: 'instance.swapComponent', owner: home, nodeId: homeNode, definitionId: mine, allowDrops: true },
      { type: 'instance.swapComponent', owner: about, nodeId: aboutNode, definitionId: mine }
    ]);
  });

  it('says why a placement can’t switch, and chooses only those that can', async () => {
    const locked = structuredClone(state);
    placed(locked, about, cta).locked = true;
    await load(locked);
    await page.evaluate(
      ([from, to]) => (globalThis as unknown as { openSwitch: (f: string, t: string) => void }).openSwitch(from, to),
      [cta, mine]
    );
    await dialog().waitFor();
    const input = row(about, aboutNode).locator('input');
    expect(await input.isDisabled()).toBe(true);
    expect(await row(about, aboutNode).getAttribute('data-fit')).toBe('unfit');
    expect(await row(about, aboutNode).textContent()).toMatch(/lock/i);
    const everywhere = dialog().locator('[data-switch-everywhere]');
    expect(await everywhere.textContent()).toBe('Choose every one that can switch');
    await everywhere.click();
    expect(await dialog().locator('input:checked').count()).toBe(1);
    expect(await confirm().textContent()).toBe('Switch and drop 2 fields');
  });

  it('lets go of a chosen placement that no longer shows the original, and says so', async () => {
    await load();
    await page.evaluate(
      ([from, to, owner, nodeId]) =>
        (globalThis as unknown as { openSwitch: (f: string, t: string, s: unknown) => void }).openSwitch(from as string, to as string, {
          owner,
          nodeId
        }),
      [cta, mine, home, homeNode] as const
    );
    await dialog().waitFor();
    expect(await row(home, homeNode).locator('input').isChecked()).toBe(true);
    // Switched meanwhile (the AI, another window): it is no longer offered, and the confirm can't send it.
    const moved = structuredClone(state);
    placed(moved, home, cta).definitionId = mine;
    await page.evaluate((st) => {
      const store = (globalThis as unknown as Store).store;
      store.setState({ snapshot: { ...(store.getState().snapshot as object), state: st, revision: 2 } });
    }, moved);
    await expect.poll(() => row(home, homeNode).count()).toBe(0);
    expect(await confirm().isDisabled()).toBe(true);
    expect(await page.getByRole('status').allTextContents()).toContain(
      '1 placement you chose changed while this was open, so it was let go of. Choose again.'
    );
  });

  /** Open the dialog for the call to action, with `start` chosen. */
  const open = (start?: { owner: { kind: string; id: string }; nodeId: string }, to = mine) =>
    page.evaluate(
      ([f, t, st]) =>
        (globalThis as unknown as { openSwitch: (f: string, t: string, s: unknown) => void }).openSwitch(
          f as string,
          t as string,
          st ?? undefined
        ),
      [cta, to, start ?? null] as const
    );
  const replace = (st: ProjectState, revision: number) =>
    page.evaluate(
      ([next, rev]) => {
        const store = (globalThis as unknown as Store).store;
        store.setState({ snapshot: { ...(store.getState().snapshot as object), state: next, revision: rev } });
      },
      [st, revision] as const
    );

  it('lists the settings a switch leaves behind before it is made', async () => {
    const leveled = structuredClone(state);
    placed(leveled, about, cta).props.headingLevel = 'h3';
    await load(leveled);
    await open({ owner: about, nodeId: aboutNode });
    await dialog().waitFor();
    expect(await row(about, aboutNode).textContent()).toContain('Keeps all its content, and leaves behind 1 setting');
    expect(await dialog().locator('[data-switch-left] .swap-field').allTextContents()).toEqual(['About: Heading level (Heading 3)']);
  });

  it('lets go of a choice whose losses changed, and never chooses it again by itself', async () => {
    await load();
    await open({ owner: home, nodeId: homeNode });
    await dialog().waitFor();
    expect(await row(home, homeNode).locator('input').isChecked()).toBe(true);
    // Another window empties its eyebrow and fills its second button: it would now lose other fields.
    const changed = structuredClone(state);
    Object.assign(placed(changed, home, cta).props, { eyebrow: '', secondaryLabel: 'Call us' });
    await replace(changed, 2);
    await expect.poll(() => dialog().locator('[data-switch-lapsed]').count()).toBe(1);
    expect(await row(home, homeNode).locator('input').isChecked()).toBe(false);
    expect(await confirm().isDisabled()).toBe(true);
    // An Undo puts it back as it was: it stays unchosen until the author chooses it again.
    await replace(state, 3);
    await expect.poll(() => row(home, homeNode).textContent()).toContain('Drops Eyebrow');
    expect(await row(home, homeNode).locator('input').isChecked()).toBe(false);
    await row(home, homeNode).locator('input').check();
    expect(await dialog().locator('[data-switch-lapsed]').count()).toBe(0);
    expect(await confirm().isDisabled()).toBe(false);
  });

  it('holds the switch while Content mode protects the site’s design', async () => {
    await load({ ...state, manifest: { ...state.manifest, editingMode: 'content' } } as ProjectState);
    await open({ owner: home, nodeId: homeNode });
    await dialog().waitFor();
    expect(await dialog().locator('[data-switch-held]').textContent()).toContain('Content mode');
    expect(await confirm().isDisabled()).toBe(true);
  });

  it('goes on with another design of the author’s when the one chosen is removed', async () => {
    const r = applyOperations(state, [
      {
        type: 'component.upsert',
        name: 'Second call to action',
        insertAs: 'section',
        rebuiltFrom: cta,
        properties: { heading: { type: 'string', label: 'Heading', default: 'Hi' } },
        nodes: [
          { kind: 'element', id: 'root', tag: 'section', children: ['h'] },
          { kind: 'text', id: 'h', tag: 'h2', text: { $prop: 'heading' } }
        ]
      } as unknown as EditOperation
    ]);
    await load(r.state);
    await open({ owner: home, nodeId: homeNode });
    await dialog().waitFor();
    expect(await dialog().locator('[data-switch-design]').inputValue()).toBe(mine);
    const without = structuredClone(r.state);
    delete without.components[mine];
    await replace(without, 2);
    await page.getByRole('dialog', { name: 'Switch to Second call to action' }).waitFor();
    expect(await dialog().locator('input:checked').count()).toBe(0);
  });
});
