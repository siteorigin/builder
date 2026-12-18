/**
 * Find and replace searching in the editor's project worker (#4299), in a real browser over the real dialog, store and
 * worker: the list follows the words as typed, and a replacement reviewed of a project that has since changed is never
 * sent. Only a review of the project as it is now goes, planned against its revision.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { callLabelsLeft, callLinksLeft, findContent, planReplace } from '@shared/find-content';
import { inlineProjectWorker } from './fixtures/inline-project-worker';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://find-worker.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { FindReplaceModal } from ${renderer('panels/FindReplace')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  `import { listThemes, registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'window.__catalogue = { listThemes, registerPacks };',
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { workspaceKey: 'w', revision: 1, state: window.project.state }, modal: { kind: 'find' } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(FindReplaceModal, { initial: window.project.find ?? 'Acme', sample: window.project.sample, replace: !!window.project.sample })));"
].join('\n');

/** The preload bridge: every call answers nothing, but an edit sent is kept, and answered only where a test says how. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__applied = [];
  const project = new Proxy({}, {
    get: (_, key) => key === 'apply'
      ? (batch, opts) => (window.__applied.push(JSON.parse(JSON.stringify({ batch, opts }))), window.__answer ? window.__answer() : new Promise(() => {}))
      : key === 'then' || typeof key === 'symbol' ? undefined : any('project.' + String(key))
  });
  const root = any('');
  window.builder = new Proxy(root, { get: (t, key) => (key === 'project' ? project : t[key]) });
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
      inlineProjectWorker(),
      {
        name: 'find-worker',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('Find and replace did not bundle');
  return chunk.code;
}

/** The business starter named for Acme, with a paragraph of the home page's own naming it. */
function site(): ProjectState {
  const s = createStarterState('business', 'Acme Kilns', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  return applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'paragraph', text: 'Acme fires on Fridays.' }]).state;
}

/** `s` with its paragraph's Fridays made Saturdays, as an edit elsewhere (the inspector, the AI) would make it. */
function onSaturdays(s: ProjectState): ProjectState {
  const fridays = findContent(s, 'Fridays').filter((m) => m.field.owner.kind === 'page');
  return applyOperations(s, planReplace(s, fridays, 'Saturdays').operations).state;
}

describe.skipIf(!browserInstalled)('Find and replace searching in the project worker (#4299)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    script = await bundle();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async (state: ProjectState, changed?: ProjectState, find?: string, sample?: string) => {
    const data = JSON.stringify({ state, changed, find, sample }).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE};window.project=${data}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByRole('dialog').waitFor();
  };
  const replaceButton = () => page.getByRole('dialog').locator('.btn-primary');
  const applied = () => page.evaluate(() => (globalThis as unknown as { __applied: Array<{ batch: unknown }> }).__applied);
  const row = (text: string) => page.locator('li.find-match', { hasText: text });

  it('lists the matches of the words as typed, never those of a search typed over', async () => {
    await open(site());
    await expect.poll(() => row('fires on Fridays').count()).toBe(1);
    const find = page.getByLabel('Find', { exact: true });
    await find.fill('Fridays');
    await find.fill('Fri nothing like it');
    await expect.poll(() => page.locator('.find-summary').innerText()).toContain('Nothing on the site matches “Fri nothing like it”.');
    expect(await row('fires on Fridays').count()).toBe(0);
    await find.fill('fires on');
    await expect.poll(() => row('fires on Fridays').count()).toBe(1);
  });

  it('never sends a replacement reviewed of a project that has changed since, and sends the one reviewed again', async () => {
    const state = site();
    await open(state, onSaturdays(state));
    await page.getByRole('button', { name: 'Replace…' }).click();
    await page.getByLabel('Replace with').fill('Birch');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    // The paragraph changes, and Replace is pressed in the same turn, before the dialog has heard.
    await page.evaluate(() => {
      const w = globalThis as unknown as {
        project: { changed: unknown };
        __store: { getState(): { snapshot: object }; setState(patch: object): void };
        document: { querySelector(selector: string): { click(): void } };
      };
      const { snapshot } = w.__store.getState();
      w.__store.setState({ snapshot: { ...snapshot, revision: 2, state: w.project.changed } });
      w.document.querySelector('.modal .btn-primary').click();
    });
    // Nothing went: the review was of Fridays.
    await expect.poll(() => row('fires on Saturdays').count()).toBe(1);
    expect(await applied()).toEqual([]);
    // The changed paragraph's choice needs another look, so it is ticked again; reviewed again, of the project as it
    // is now, that one goes, against its revision, keeping Saturdays.
    const saturdays = row('fires on Saturdays').getByRole('checkbox');
    expect(await saturdays.isChecked()).toBe(false);
    await saturdays.check();
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    await replaceButton().click();
    await expect.poll(async () => (await applied()).length).toBe(1);
    const [{ batch }] = (await applied()) as Array<{ batch: { expectedRevision: number; operations: unknown[] } }>;
    expect(batch.expectedRevision).toBe(2);
    const sent = JSON.stringify(batch.operations);
    expect(sent).toContain('Birch fires on Saturdays.');
    expect(sent).not.toContain('Fridays');
  });

  it('reviews again once the editor loads other themes, and Replace then sends that review', async () => {
    await open(site());
    await page.getByRole('button', { name: 'Replace…' }).click();
    await page.getByLabel('Replace with').fill('Birch');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    // The catalogue is loaded again (a theme installed, say), as main.tsx loads it, and Replace is pressed in the same turn.
    await page.evaluate(() => {
      const w = globalThis as unknown as {
        __catalogue: { listThemes(): unknown[]; registerPacks(packs: unknown[]): void };
        __store: { getState(): { packs: object }; setState(patch: object): void };
        document: { querySelector(selector: string): { click(): void } };
      };
      w.__catalogue.registerPacks(w.__catalogue.listThemes());
      w.__store.setState({ packs: { ...w.__store.getState().packs } });
      w.document.querySelector('.modal .btn-primary').click();
    });
    expect(await applied()).toEqual([]);
    // Reviewed again with those themes, Replace goes.
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    await replaceButton().click();
    await expect.poll(async () => (await applied()).length).toBe(1);
  });

  it('shows the call links a replaced number leaves behind, changes those chosen, and says which still dial it (#6411)', async () => {
    const base = createStarterState('business', 'Acme Kilns', false);
    const home = base.pages[base.site.homePageId];
    for (const [id, label] of [
      ['n_call_one', 'Call (555) 010-0142'],
      ['n_call_two', 'Call us']
    ]) {
      home.nodes[id] = { id, kind: 'link', label, link: { type: 'tel', target: '+15550100142' }, appearance: 'primary' };
      home.rootIds.push(id);
    }
    const chosen = findContent(base, '(555) 010-0142');
    const [first] = callLinksLeft(base, chosen, '+1 202 555 0138', planReplace(base, chosen, '+1 202 555 0138'));
    const replaced = applyOperations(base, planReplace(base, [...chosen, first], '+1 202 555 0138').operations).state;
    await open(base, replaced, '(555) 010-0142');
    await page.getByRole('button', { name: 'Replace…' }).click();
    await page.getByLabel('Replace with').fill('+1 202 555 0138');
    const links = page.getByTestId('find-calls');
    await links.waitFor();
    expect(await links.locator('li').count()).toBe(2);
    // None is chosen for the author: Replace still changes only the words.
    const boxes = links.locator('li').getByRole('checkbox');
    expect(await boxes.first().isChecked()).toBe(false);
    await expect.poll(() => replaceButton().innerText()).toBe('Replace 1 match');
    expect(await links.locator('li').nth(1).innerText()).toContain('2 of 2 with this name');
    await boxes.first().check();
    await expect.poll(() => replaceButton().innerText()).toBe('Replace 1 match and 1 call link');
    expect(await links.locator('li').first().innerText()).toContain('+12025550138');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);

    // The edit lands as the app lands it: the project it leaves, then the answer.
    await page.evaluate(() => {
      const w = globalThis as unknown as {
        project: { changed: unknown };
        __store: { getState(): { snapshot: object }; setState(patch: object): void };
        __answer: () => Promise<object>;
      };
      w.__answer = async () => {
        w.__store.setState({
          snapshot: { ...w.__store.getState().snapshot, revision: 2, state: w.project.changed, history: { entries: [] } }
        });
        return { ok: true, revision: 2, entryId: 'h1' };
      };
    });
    await replaceButton().click();
    const [{ batch }] = await expect.poll(applied).toHaveLength(1).then(applied);
    const sent = applyOperations(base, (batch as { operations: Parameters<typeof applyOperations>[1] }).operations).state;
    expect(['n_call_one', 'n_call_two'].map((id) => (sent.pages[home.id].nodes[id] as { link?: { target: string } }).link?.target)).toEqual(
      ['+12025550138', '+15550100142']
    );
    const still = page.getByTestId('find-result-calls');
    await expect.poll(() => page.locator('.find-result').innerText()).toContain('1 call link still dials the old number.');
    await still.getByRole('button', { name: 'Find +15550100142' }).click();
    await expect.poll(() => page.locator('[data-match]').count()).toBe(1);
    expect(await page.locator('[data-match]').innerText()).toContain('+15550100142');
  });

  it('says a sample’s removal takes its contact details whole, before it is made (#6832)', async () => {
    const base = createStarterState('business', 'Acme Kilns', false);
    await open(base, undefined, '12 Harbor Lane, Millbrook', 'address');
    await page.getByRole('button', { name: 'remove this street address' }).click();
    await expect.poll(() => replaceButton().innerText()).toBe('Remove 2 contact details');
    const rows = page.locator('[data-match]');
    expect(await rows.nth(0).innerText()).toContain('Removes the whole contact detail, with its label “Studio” and icon.');
    expect(await rows.nth(1).innerText()).toContain('Removes the whole contact detail.');
    expect(await page.locator('.find-results').innerText()).not.toContain('Also changes');
    // The footer's left out: only the card on Contact goes.
    await rows.nth(1).getByRole('checkbox').uncheck();
    await expect.poll(() => replaceButton().innerText()).toBe('Remove 1 contact detail');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    await replaceButton().click();
    const [{ batch }] = await expect.poll(applied).toHaveLength(1).then(applied);
    const contact = Object.values(base.pages).find((p) => p.route === '/contact/')!;
    const details = Object.values(contact.nodes).find(
      (n) => n.kind === 'instance' && base.components[n.definitionId].componentId === 'contact.details'
    )!;
    const [studio] = findContent(base, '12 Harbor Lane, Millbrook').map((m) => m.field.source as { itemId: string });
    expect((batch as { operations: unknown[] }).operations).toEqual([
      {
        type: 'instance.listRemove',
        owner: { kind: 'page', id: contact.id },
        nodeId: details.id,
        prop: 'items',
        itemId: studio.itemId
      }
    ]);
  });

  it('counts a sample email’s contact details apart from the link that still needs an address (#6832)', async () => {
    await open(createStarterState('business', 'Acme Kilns', false), undefined, 'hello@example.com', 'email');
    await page.getByRole('button', { name: 'remove this email address' }).click();
    const leave = page.getByRole('button', { name: 'Leave out the link' });
    await leave.waitFor();
    expect(await page.locator('.find-error').first().innerText()).toContain('leave it out to remove the rest.');
    expect(await page.locator('.modal-foot').innerText()).toContain('2 contact details can be removed without the link.');
    await leave.click();
    await expect.poll(() => replaceButton().innerText()).toBe('Remove 2 contact details');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);
    // The link of a contact detail goes with it, ticked or not.
    const link = page.locator('[data-match]', { hasText: 'Link address' }).first();
    expect(await link.innerText()).toContain('Goes with its contact detail.');
    await link.getByRole('checkbox').uncheck();
    await expect.poll(() => link.innerText()).toContain('Goes anyway, with its contact detail.');
    await expect.poll(() => replaceButton().innerText()).toBe('Remove 2 contact details');
  });

  it('changes the labels of the call links it replaces with them, unless one is left out (#6815)', async () => {
    const base = createStarterState('business', 'Acme Kilns', false);
    const home = base.pages[base.site.homePageId];
    for (const id of ['n_call_one', 'n_call_two']) {
      home.nodes[id] = {
        id,
        kind: 'link',
        label: 'Call (555) 010-0177',
        link: { type: 'tel', target: '+15550100177' },
        appearance: 'primary'
      };
      home.rootIds.push(id);
    }
    const chosen = findContent(base, '+15550100177');
    expect(chosen.map((m) => m.kind)).toEqual(['link', 'link']);
    const [first] = callLabelsLeft(base, chosen, '+442079460177', planReplace(base, chosen, '+442079460177'));
    const replaced = applyOperations(base, planReplace(base, [...chosen, first], '+442079460177').operations).state;
    await open(base, replaced, '+15550100177');
    await page.getByRole('button', { name: 'Replace…' }).click();
    await page.getByLabel('Replace with').fill('+442079460177');
    const labels = page.getByTestId('find-labels');
    await labels.waitFor();
    expect(await labels.locator('li').count()).toBe(2);
    // Each is chosen with its link: the button keeps saying what it dials.
    const boxes = labels.locator('li').getByRole('checkbox');
    expect(await boxes.first().isChecked()).toBe(true);
    await expect.poll(() => replaceButton().innerText()).toBe('Replace 2 matches and 2 labels');
    expect(await labels.locator('li').first().innerText()).toContain('+442079460177');
    await boxes.nth(1).uncheck();
    await expect.poll(() => replaceButton().innerText()).toBe('Replace 2 matches and 1 label');
    await expect.poll(() => replaceButton().isEnabled()).toBe(true);

    await page.evaluate(() => {
      const w = globalThis as unknown as {
        project: { changed: unknown };
        __store: { getState(): { snapshot: object }; setState(patch: object): void };
        __answer: () => Promise<object>;
      };
      w.__answer = async () => {
        w.__store.setState({
          snapshot: { ...w.__store.getState().snapshot, revision: 2, state: w.project.changed, history: { entries: [] } }
        });
        return { ok: true, revision: 2, entryId: 'h1' };
      };
    });
    await replaceButton().click();
    const [{ batch }] = await expect.poll(applied).toHaveLength(1).then(applied);
    const sent = applyOperations(base, (batch as { operations: Parameters<typeof applyOperations>[1] }).operations).state;
    expect(
      ['n_call_one', 'n_call_two'].map((id) => {
        const n = sent.pages[home.id].nodes[id] as { label?: string; link?: { target: string } };
        return [n.label, n.link?.target];
      })
    ).toEqual([
      ['Call +442079460177', '+442079460177'],
      ['Call (555) 010-0177', '+442079460177']
    ]);
    await expect.poll(() => page.locator('.find-result').innerText()).toContain('1 label still shows the old number.');
  });
});
