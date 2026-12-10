/**
 * The Turn into slot dialog in a real browser (#2311): a container's items can stay in the new slot as what it shows
 * while a placement leaves it empty. A component placed nowhere yet keeps them that way unasked, instead of only
 * offering to remove them; a placed one still moves them into each placement first, with keeping them as the slot's
 * default content and removing them as the other choices.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getTheme } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { OwnerRef, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://turn-into-slot.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { TurnIntoSlotModal } from ${renderer('panels/TurnIntoSlot')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  // The project's theme, as the app has it installed: a way is tried against the theme's site styles (#5060).
  'registerPacks(window.__packs);',
  'const state = window.__project;',
  "const target = { owner: { kind: 'component', id: window.__defId }, instancePath: [], nodeId: window.__nodeId };",
  "flushSync(() => useStore.setState({ screen: 'editor', modal: { kind: 'turn-into-slot', ref: target, workspaceKey: 'w1' }, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(TurnIntoSlotModal, { target, workspaceKey: 'w1' })));",
  // The project changed while the dialog is open (an Undo, the AI, a collaborator), for a test to send.
  'window.__setProject = (state) => flushSync(() => useStore.setState((s) => ({ snapshot: { ...s.snapshot, state, revision: s.snapshot.revision + 1 } })));'
].join('\n');

/** The preload bridge: every call answers nothing, but the project's apply records what it was sent and never lands. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applied = [];
  const project = new Proxy({}, { get: (_, key) => key === 'apply' ? (req) => (window.__applied.push(req), new Promise(() => {})) : any('project.' + String(key)) });
  window.builder = new Proxy({}, { get: (_, key) => key === 'project' ? project : any(String(key)) });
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
        name: 'turn-into-slot',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Turn into slot dialog did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

/**
 * Home holds a Row made into an Actions component: its Actions row holds a button and a note. `placed` keeps the
 * placement on Home; otherwise it is removed, so the component is placed nowhere, as one built in Component Studio is.
 */
function actions(placed: boolean): { state: ProjectState; defId: string; nodeId: string; other: ProjectState } {
  const start = createStarterState('blank', 'Bakery', false);
  const page: OwnerRef = { kind: 'page', id: start.site.homePageId };
  const ops: EditOperation[] = [
    { type: 'node.insert', owner: page, newNodeId: 'n_card', parentId: null, primitive: 'stack' },
    { type: 'node.insert', owner: page, newNodeId: 'n_row', parentId: 'n_card', primitive: 'row' },
    { type: 'node.rename', owner: page, nodeId: 'n_row', name: 'Actions row' },
    { type: 'node.insert', owner: page, parentId: 'n_row', primitive: 'button', text: 'Order now' },
    { type: 'node.insert', owner: page, parentId: 'n_row', primitive: 'paragraph', text: 'Free delivery' }
  ];
  let s = applyOperations(start, ops).state;
  const made = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: 'n_card', name: 'Actions' }]);
  s = made.state;
  const defId = made.results[0].definitionId as string;
  const unplaced = applyOperations(s, [{ type: 'node.remove', owner: page, nodeId: made.results[0].nodeId as string }]).state;
  const nodeId = Object.values(s.components[defId].tree!.nodes).find((n) => n.name === 'Actions row')!.id;
  // `other` is the same project the other way: the placement removed, or still there.
  return placed ? { state: s, defId, nodeId, other: unplaced } : { state: unplaced, defId, nodeId, other: s };
}

describe.skipIf(!browserInstalled)('Turn into slot dialog (#2311)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];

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

  const open = async ({ state, defId, nodeId }: ReturnType<typeof actions>) => {
    page = await (await browser.newContext({ viewport: { width: 1200, height: 900 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      const data = `window.__project = ${JSON.stringify(state).replace(/</g, '\\u003c')}; window.__defId = ${JSON.stringify(defId)}; window.__nodeId = ${JSON.stringify(nodeId)}; window.__packs = ${JSON.stringify([getTheme(state.site.themeId)]).replace(/</g, '\\u003c')};`;
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}${data}</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.getByTestId('turn-into-slot-dialog').waitFor();
    return page.getByRole('dialog', { name: 'Turn into slot' });
  };
  const sent = () => page.evaluate<EditOperation[]>('window.__applied.flatMap((r) => r.operations)');
  const landed = () => page.waitForFunction('window.__applied.length > 0');

  it('keeps the items of a component placed nowhere yet as the slot’s default content, without removing them', async () => {
    const dialog = await open(actions(false));
    const move = dialog.getByRole('radio', { name: 'Move it into each placement' });
    const keep = dialog.getByRole('radio', { name: 'Keep it as the slot’s default content' });
    const empty = dialog.getByRole('radio', { name: 'Leave the slot empty' });
    expect(await move.isDisabled()).toBe(true);
    expect(await dialog.locator('#turn-into-slot-placements-note').innerText()).toMatch(
      /“Actions” isn’t placed anywhere yet, so there is nowhere to move what it holds\./
    );
    expect(await keep.isChecked()).toBe(true);
    expect(await dialog.locator('#turn-into-slot-fallback-note').innerText()).toBe(
      'These 2 items stay in the component, and show wherever a placement leaves the slot empty.'
    );
    expect(await empty.isChecked()).toBe(false);
    expect(await dialog.innerText()).not.toMatch(/are removed: .* isn’t placed anywhere yet/);
    // The confirmation removes nothing, and says so by its name.
    const confirm = dialog.getByRole('button', { name: 'Turn into slot', exact: true });
    expect(await confirm.isEnabled()).toBe(true);
    await confirm.click();
    await landed();
    expect(await sent()).toMatchObject([{ type: 'component.containerToSlot', slot: 'actionsRow', label: 'Actions row', keep: 'fallback' }]);
  });

  it('removes them only when the author picks the empty slot, and says so on the confirmation', async () => {
    const dialog = await open(actions(false));
    await dialog.getByRole('radio', { name: 'Leave the slot empty' }).check();
    await dialog.getByRole('button', { name: 'Turn into slot and remove content' }).click();
    await landed();
    expect(await sent()).toMatchObject([{ type: 'component.containerToSlot', keep: 'none' }]);
  });

  it('still moves a placed component’s items into each placement first, with the slot’s default content as a choice', async () => {
    const dialog = await open(actions(true));
    expect(await dialog.getByRole('radio', { name: 'Move it into each placement' }).isChecked()).toBe(true);
    const keep = dialog.getByRole('radio', { name: 'Keep it as the slot’s default content' });
    expect(await keep.isEnabled()).toBe(true);
    await keep.check();
    await dialog.getByRole('button', { name: 'Turn into slot', exact: true }).click();
    await landed();
    expect(await sent()).toMatchObject([{ type: 'component.containerToSlot', keep: 'fallback' }]);
  });

  it('keeps the way it offered when a placement is added under it, rather than switching to another', async () => {
    const project = actions(false);
    const dialog = await open(project);
    await page.evaluate(`window.__setProject(${JSON.stringify(project.other).replace(/</g, '\\u003c')})`);
    const move = dialog.getByRole('radio', { name: 'Move it into each placement' });
    await expect.poll(() => move.isEnabled()).toBe(true);
    expect(await move.isChecked()).toBe(false);
    expect(await dialog.getByRole('radio', { name: 'Keep it as the slot’s default content' }).isChecked()).toBe(true);
  });

  it('chooses nothing when the way it offered closes under it, and says which ways are open', async () => {
    const project = actions(true);
    const dialog = await open(project);
    expect(await dialog.getByRole('radio', { name: 'Move it into each placement' }).isChecked()).toBe(true);
    await page.evaluate(`window.__setProject(${JSON.stringify(project.other).replace(/</g, '\\u003c')})`);
    await expect.poll(() => dialog.getByRole('radio', { name: 'Move it into each placement' }).isDisabled()).toBe(true);
    for (const name of ['Keep it as the slot’s default content', 'Leave the slot empty'])
      expect(await dialog.getByRole('radio', { name }).isChecked()).toBe(false);
    expect(await dialog.getByRole('button', { name: 'Turn into slot', exact: true }).isDisabled()).toBe(true);
    expect(await dialog.locator('#turn-into-slot-placements-note').innerText()).toMatch(
      /Choose Keep it as the slot’s default content or Leave the slot empty to continue\.$/
    );
  });

  it('lets a removal go when other items take the place of the ones it was chosen for, in one change', async () => {
    const project = actions(true);
    const owner: OwnerRef = { kind: 'component', id: project.defId };
    const row = project.state.components[project.defId].tree!.nodes[project.nodeId] as { children: string[] };
    const replaced = applyOperations(project.state, [
      ...row.children.map((nodeId): EditOperation => ({ type: 'node.remove', owner, nodeId })),
      { type: 'node.insert', owner, parentId: project.nodeId, primitive: 'paragraph', text: 'Call us' },
      { type: 'node.insert', owner, parentId: project.nodeId, primitive: 'paragraph', text: 'Open daily' }
    ]).state;
    const dialog = await open(project);
    await dialog.getByRole('radio', { name: 'Leave the slot empty' }).check();
    expect(await dialog.getByRole('button', { name: 'Turn into slot and remove content' }).isEnabled()).toBe(true);
    await page.evaluate(`window.__setProject(${JSON.stringify(replaced).replace(/</g, '\\u003c')})`);
    await expect.poll(() => dialog.getByRole('radio', { name: 'Leave the slot empty' }).isChecked()).toBe(false);
    for (const name of ['Move it into each placement', 'Keep it as the slot’s default content'])
      expect(await dialog.getByRole('radio', { name }).isChecked()).toBe(false);
    const confirm = dialog.getByRole('button', { name: 'Turn into slot', exact: true });
    expect(await confirm.isDisabled()).toBe(true);
    expect(await dialog.locator('#turn-into-slot-next').innerText()).toBe(
      'Choose Move it into each placement, Keep it as the slot’s default content, or Leave the slot empty to continue.'
    );
    expect(await confirm.getAttribute('aria-describedby')).toBe('turn-into-slot-next');
  });
});
