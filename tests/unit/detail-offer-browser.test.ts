/**
 * The offer after the site's email address or number is changed in one place on a page (#6839): where the old one still
 * shows, and the choice to change it in Site details or only there. The real card and store run in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { departedDetails, detailOffer } from '@engine/business-details';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://detail-offer.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

/** The page editor, with nothing over its canvas. */
const PAGE_EDITOR = { workspace: null, post: null, postView: 'write', mode: 'edit' };

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { DetailOffers } from ${src('renderer/src/components/DetailOffers')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'let revision = 1;',
  'window.so = {',
  // The project as an edit left it, in the page editor, and what the edit departed from, at that revision.
  `  reset: (state, departed) => flushSync(() => useStore.setState({ screen: 'editor', ...${JSON.stringify(PAGE_EDITOR)}, snapshot: { workspaceKey: 'w', dir: '/project', state, revision: ++revision, history: { canUndo: false, canRedo: false, entries: [] } }, settings: {}, detailDepartures: departed.map((d) => ({ ...d, opening: 'w', revision })) })),`,
  // A save landing: the project as it is after it.
  '  save: (state) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, state, revision: ++revision } })),',
  // Where the editor is: the page editor, a workspace over its canvas, or a post's preview.
  '  view: (patch) => flushSync(() => useStore.setState(patch)),',
  '  readOnly: (readOnly) => flushSync(() => useStore.setState({ snapshot: { ...useStore.getState().snapshot, readOnly } })),',
  "  contentMode: () => flushSync(() => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, state: { ...s.state, manifest: { ...s.state.manifest, editingMode: 'content' } } } }); }),",
  '  offer: () => useStore.getState().detailDepartures,',
  '  revision: () => useStore.getState().snapshot.revision,',
  '  applied: () => window.applied,',
  '};',
  // The card among the notices, with another notice after it to hand focus on to.
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'toasts' }, h(DetailOffers), h('div', { className: 'toast held' }, h('button', { id: 'next', className: 'btn btn-primary' }, 'Next')))));"
].join('\n');

/** The preload bridge: every call answers a promise of nothing, but for an edit, which is kept and saved. */
const BRIDGE = `
  window.applied = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) =>
      path === 'on'
        ? () => {}
        : path === 'project.apply'
          ? (window.applied.push(args[0]), Promise.resolve({ ok: true, revision: 1000 }))
          : Promise.resolve(undefined)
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
        name: 'detail-offer',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The card did not bundle');
  return chunk.code;
}

const OLD = 'bookings@spoke.example';
const NEW = 'repairs@spoke.example';
const edit = (state: ProjectState, operations: EditOperation[]) => applyOperations(state, operations).state;
const starter = edit(createStarterState('business', 'Spoke', false), [
  { type: 'site.update', identity: { email: OLD, telephone: '+27 21 555 0199' } } as EditOperation
]);
const contact = Object.values(starter.pages).find((p) => p.route === '/contact/')!;
const section = Object.values(contact.nodes).find((n): n is InstanceNode => n.kind === 'instance' && Array.isArray(n.props.items))!;
const row = (i: number, value: string): EditOperation => ({
  type: 'instance.setProp',
  owner: { kind: 'page', id: contact.id },
  nodeId: section.id,
  prop: 'items',
  itemId: (section.props.items as ListItem[])[i].id,
  field: 'value',
  value
});
const ops = [row(0, NEW), row(1, '+27 21 555 0111')];
const changed = edit(starter, ops);
const departed = departedDetails(starter, changed, ops);

describe.skipIf(!browserInstalled)('the offer to use a changed contact detail across the site (#6839)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await so('reset', changed, departed);
  });
  afterEach(async () => {
    await page.context().close();
  });

  const card = (value: string) => page.getByRole('group', { name: `Use ${value} across the site?` });
  /** Calls the page's hooks (ENTRY's window.so). */
  const so = (name: 'reset' | 'save' | 'readOnly' | 'contentMode' | 'view' | 'offer' | 'revision' | 'applied', ...args: unknown[]) =>
    page.evaluate(([name, args]) => (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[name](...args), [
      name,
      args
    ] as const);

  it('says where the old one still shows, one card for each detail, and keeps the change to its place', async () => {
    await card(NEW).waitFor();
    expect(await card(NEW).getByRole('status').textContent()).toBe(
      `Other parts of “Contact” and the footer still use ${OLD}. Changing the email address in Site details updates every place that follows it.`
    );
    expect(await card('+27 21 555 0111').count()).toBe(1);
    await card(NEW).getByRole('button', { name: 'Change only here' }).click();
    expect(await card(NEW).count()).toBe(0);
    expect(await card('+27 21 555 0111').count()).toBe(1);
    expect(await so('applied')).toEqual([]);
    // Answered, the card hands focus on to the next answer, never to the page.
    await expect.poll(() => page.evaluate<string | undefined>('document.activeElement?.textContent')).toBe('Update Site details');
  });

  it('updates Site details against the project shown, and goes', async () => {
    await card(NEW).getByRole('button', { name: 'Update Site details' }).click();
    await expect.poll(async () => ((await so('offer')) as unknown[]).length).toBe(1);
    expect(await so('applied')).toEqual([
      {
        operations: detailOffer(
          changed,
          departed.find((d) => d.detail === 'email')!
        )!.operations,
        expectedRevision: await so('revision')
      }
    ]);
  });

  it('waits out of sight away from the page editor, and where Site details cannot be changed', async () => {
    await card(NEW).waitFor();
    for (const away of [{ workspace: 'site' }, { workspace: 'seo' }]) {
      await so('view', away);
      expect(await card(NEW).count()).toBe(0);
      await so('view', PAGE_EDITOR);
      await card(NEW).waitFor();
    }
  });

  it('is not shown where Site details cannot be changed: a project open read only, or in Content mode', async () => {
    await card(NEW).waitFor();
    await so('readOnly', true);
    expect(await card(NEW).count()).toBe(0);
    await so('readOnly', false);
    await card(NEW).waitFor();
    await so('contentMode');
    expect(await card(NEW).count()).toBe(0);
  });

  it('offers what the place shows now, and goes for good once the edit is undone', async () => {
    await so('save', edit(changed, [row(0, 'workshop@spoke.example')]));
    await card('workshop@spoke.example').waitFor();
    await so('save', edit(edit(changed, [row(0, 'workshop@spoke.example')]), [row(0, 'workshop@')]));
    expect(await page.getByRole('group').count()).toBe(1);
    expect(await so('offer')).toHaveLength(2);
    await so('save', starter);
    await expect.poll(() => so('offer')).toEqual([]);
    await so('save', changed);
    expect(await card(NEW).count()).toBe(0);
  });
});
