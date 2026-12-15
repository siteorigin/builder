/**
 * Site details' redirect form, in a real browser against a project whose save the test holds. The list shows a new
 * redirect as soon as the project has it, before the save is answered: on a slow disk (a Windows laptop) there is time
 * to open that redirect's own form meanwhile, and the add finishing must leave that form open.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://redirect-form.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

// The project's copy changes only when the test lets a save through, just before its reply, as the main process sends
// the changed project before it answers the save.
const ENTRY = [
  "import { createElement as h, useState } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RedirectsFields } from ${src('renderer/src/panels/RedirectsManager')};`,
  'function App() {',
  '  const [project, setProject] = useState({ state: window.before, revision: 1 });',
  '  window.landInState = () => flushSync(() => setProject({ state: window.after, revision: 2 }));',
  // In a scroller as Site settings has it (.ssv-scroll), which a long list puts only the rows in view of in the page.
  "  return h('div', { className: 'ssv-scroll', style: { height: '700px', overflow: 'auto' } },",
  '    h(RedirectsFields, { state: project.state, problems: window.problems || [], revision: project.revision }));',
  '}',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/** The preload bridge: every call answers nothing, except a save, which waits for the test. */
const BRIDGE = `
  window.saves = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path !== 'project.apply') return any('');
      return new Promise((resolve) => window.saves.push({ batch: args[0], resolve }));
    }
  });
  window.builder = any('');
  /** The project takes the save: the list shows it, and the save is not answered yet. */
  window.take = () => window.landInState();
  /** The oldest save is answered. */
  window.answer = () => window.saves.shift().resolve({ ok: true, revision: 2, results: [{}] });
`;

// The project before and after the redirect the form adds: to Home, the page it offers first.
const before = createStarterState('business', 'Kloof Studio', false);
const ADD = { type: 'redirect.add', from: '/old-services/', pageId: before.site.pageOrder[0] } as const;
const after = applyOperations(before, [ADD]).state;

const FEES: AssetRecord = {
  id: 'a_fees',
  name: 'Design fees',
  file: 'static/assets/fees-be568d04.pdf',
  mime: 'application/pdf',
  bytes: 10,
  hash: 'h1',
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
};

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
        name: 'redirect-form',
        enforce: 'pre',
        // Stylesheets are left out (the page loads the shared ones); a module merely named *.css.ts is code.
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The form did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the redirect form', { timeout: 30_000 }, () => {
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
    context = await browser.newContext({ viewport: { width: 600, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : new URL(route.request().url()).pathname === '/states.js'
          ? route.fulfill({
              contentType: 'text/javascript; charset=utf-8',
              body: `window.before = ${JSON.stringify(before)};\nwindow.after = ${JSON.stringify(after)};`
            })
          : route.fulfill({
              contentType: 'text/html; charset=utf-8',
              body: `<!doctype html><meta charset="utf-8"><style>${css}</style><body><div id="root"></div><script src="/states.js"></script><script>${BRIDGE}</script><script src="/app.js"></script>`
            })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const saves = () => page.evaluate<number>('window.saves.length');

  /** The save on its way is refused as the engine itself refuses it (the main process passes its error on whole). */
  const refuseSave = async (...has: EditOperation[]) => {
    const [op] = await page.evaluate<EditOperation[]>('window.saves[0].batch.operations');
    let error: unknown;
    try {
      applyOperations(applyOperations(before, has).state, [op]);
    } catch (e) {
      const { code, message, details } = e as { code: string; message: string; details?: unknown };
      error = { code, message, details, recoverable: true };
    }
    expect(error).toBeDefined();
    await page.evaluate((error) => {
      (globalThis as unknown as { saves: { resolve: (r: unknown) => void }[] }).saves.shift()!.resolve({ ok: false, error });
    }, error);
  };

  const about = () => Object.values(before.pages).find((p) => p.title === 'About')!.id;

  for (const kind of ['A page', 'An entry', 'A document', 'An address'] as const)
    it(`says a refused old address at Old address, ${kind.toLowerCase()} chosen as where it goes (#5964)`, async () => {
      const state = applyOperations(before, [
        { type: 'collection.create', collectionId: 'posts' },
        { type: 'entry.create', collectionId: 'posts', entryId: 'en_news', title: 'News', publishedAt: '2026-04-02' },
        { type: 'asset.add', asset: FEES }
      ]).state;
      await show(state);
      await page.getByRole('button', { name: 'Add redirect' }).click();
      const old = page.getByRole('textbox', { name: 'Old address' });
      await old.fill('/spring!market/');
      await page.getByRole('radio', { name: kind }).check();
      const target =
        kind === 'An address'
          ? page.getByRole('textbox', { name: 'Address', exact: true })
          : page.getByRole('combobox', { name: kind === 'A page' ? 'Page' : kind === 'An entry' ? 'Entry' : 'Document' });
      const chosen = kind === 'A page' ? about() : kind === 'An entry' ? 'en_news' : kind === 'A document' ? FEES.id : '/about/';
      if (kind === 'An address') await target.fill(chosen);
      else await target.selectOption(chosen);
      await page.getByRole('button', { name: 'Add redirect' }).last().click();
      await expect.poll(saves).toBe(1);
      await refuseSave();
      await expect.poll(() => old.getAttribute('aria-invalid')).toBe('true');
      await expect.poll(() => page.evaluate('document.activeElement?.value')).toBe('/spring!market/');
      const described = (await old.getAttribute('aria-describedby'))!.split(' ');
      const said = await Promise.all(described.map((id) => page.locator(`[id="${id}"]`).textContent()));
      expect(said.join(' ')).toContain('spring!market');
      expect(await target.getAttribute('aria-invalid')).toBeNull();
      expect(await target.inputValue()).toBe(chosen);
    });

  it('sends visitors to a document chosen from Assets, and reads its address when that is typed (#6465)', async () => {
    const state = applyOperations(before, [
      { type: 'asset.add', asset: FEES },
      { type: 'redirect.add', from: '/fees-2024.pdf', to: '/assets/fees-be568d04.pdf#page=2' },
      { type: 'redirect.add', from: '/fees-2023.pdf', assetId: FEES.id }
    ]).state;
    await show(state);
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await page.getByRole('textbox', { name: 'Old address' }).fill('/assets/fees-dba2c51c.pdf');
    await page.getByRole('radio', { name: 'A document' }).check();
    await page.getByRole('combobox', { name: 'Document' }).selectOption({ label: 'Design fees' });
    // A document's redirect is always temporary, and says why.
    expect(await page.getByRole('radio', { name: 'Temporary (302)' }).isChecked()).toBe(true);
    expect(await page.getByRole('radio', { name: 'Permanent (301)' }).isDisabled()).toBe(true);
    expect(await page.getByText('Always temporary for a document').count()).toBe(1);
    await page.getByRole('button', { name: 'Add redirect' }).last().click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([
      { type: 'redirect.add', from: '/assets/fees-dba2c51c.pdf', assetId: FEES.id }
    ]);
    // One with a section opens as the address it has now, with the document it belongs to named under it.
    await show(state);
    await page.locator('[data-from="/fees-2024.pdf"] .so-redirect-edit').click();
    const typed = page.getByRole('textbox', { name: 'Address', exact: true });
    expect(await typed.inputValue()).toBe('/assets/fees-be568d04.pdf#page=2');
    await expect.poll(() => page.getByText('Design fees in Assets has this address.').count()).toBe(1);
    // Its file replaced while another form is open, it comes back with the address the document has now.
    await page.locator('[data-from="/fees-2023.pdf"] .so-redirect-edit').click();
    await show(
      applyOperations(state, [
        { type: 'asset.relink', assetId: FEES.id, file: 'static/assets/fees-0a1b2c3d.pdf', mime: 'application/pdf', bytes: 12, hash: 'h2' }
      ]).state
    );
    await page.locator('[data-from="/fees-2024.pdf"] .so-redirect-edit').click();
    expect(await typed.inputValue()).toBe('/assets/fees-0a1b2c3d.pdf#page=2');
    // Typed over, it is that document's all the same; saved, it goes as the address the document has now.
    await typed.fill('/assets/fees-0a1b2c3d.pdf#page=3');
    await page.locator('[data-from="/fees-2023.pdf"] .so-redirect-edit').click();
    await show(state);
    await page.locator('[data-from="/fees-2024.pdf"] .so-redirect-edit').click();
    expect(await typed.inputValue()).toBe('/assets/fees-be568d04.pdf#page=3');
    await page.getByRole('button', { name: 'Save', exact: false }).last().click();
    await expect.poll(saves).toBe(2);
    expect(await page.evaluate('window.saves[1].batch.operations')).toEqual([
      { type: 'redirect.update', from: '/fees-2024.pdf', to: '/assets/fees-be568d04.pdf#page=3', temporary: true }
    ]);
  });

  it('stays with its own document when another shares the file and only the section changes (#6465)', async () => {
    const state = applyOperations(before, [
      { type: 'asset.add', asset: FEES },
      { type: 'redirect.add', from: '/fees-2024.pdf', to: '/assets/fees-be568d04.pdf#page=2' },
      { type: 'redirect.add', from: '/fees-2023.pdf', assetId: FEES.id }
    ]).state;
    state.assets.assets = { a_0twin: { ...FEES, id: 'a_0twin', name: 'Twin' }, ...state.assets.assets };
    await show(state);
    await page.locator('[data-from="/fees-2024.pdf"] .so-redirect-edit').click();
    const typed = page.getByRole('textbox', { name: 'Address', exact: true });
    await typed.fill('/assets/fees-be568d04.pdf#page=3');
    await page.locator('[data-from="/fees-2023.pdf"] .so-redirect-edit').click();
    const replaced = structuredClone(state);
    replaced.assets.assets[FEES.id].file = 'static/assets/fees-0a1b2c3d.pdf';
    await show(replaced);
    await page.locator('[data-from="/fees-2024.pdf"] .so-redirect-edit').click();
    expect(await typed.inputValue()).toBe('/assets/fees-0a1b2c3d.pdf#page=3');
  });

  it('says a refused destination at Address, whatever the words of its refusal (#5964)', async () => {
    await page.getByRole('button', { name: 'Add redirect' }).click();
    const old = page.getByRole('textbox', { name: 'Old address' });
    await old.fill('/spring-market/');
    await page.getByRole('radio', { name: 'An address' }).check();
    const target = page.getByRole('textbox', { name: 'Address', exact: true });
    await target.fill('/summer_market/');
    await page.getByRole('button', { name: 'Add redirect' }).last().click();
    await expect.poll(saves).toBe(1);
    await refuseSave();
    await expect.poll(() => target.getAttribute('aria-invalid')).toBe('true');
    expect(await old.getAttribute('aria-invalid')).toBeNull();
  });

  it('leaves a redirect’s own form open when the add that made it is answered after it opened', async () => {
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await page.getByRole('textbox', { name: 'Old address' }).fill('/old-services/');
    // No page is chosen for a new redirect until the author chooses one.
    await page.getByRole('combobox', { name: 'Page' }).selectOption(ADD.pageId);
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([ADD]);
    // The list has the new redirect while its save is still being written, and the author opens it.
    await page.evaluate('window.take()');
    await page.getByRole('button', { name: 'Edit the redirect from /old-services/' }).click();
    const edit = page.getByRole('form', { name: 'Where /old-services/ sends visitors' });
    await edit.waitFor();
    await page.evaluate('window.answer()');
    // The add is done, and the form open now is another one: it stays.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
    expect(await edit.count()).toBe(1);
    await edit.getByRole('radio', { name: 'An address' }).check();
    expect(await edit.getByRole('textbox', { name: 'Address', exact: true }).count()).toBe(1);
  });

  it('names the draft at an old address, which takes it over once it is published (#1363)', async () => {
    const about = Object.values(before.pages).find((p) => p.title === 'About')!.id;
    const held = [
      { type: 'redirect.add', from: '/old-studio/', pageId: about },
      { type: 'page.create', pageId: 'pg_draft', title: 'Studio rewrite' },
      { type: 'page.update', pageId: 'pg_draft', draft: true },
      { type: 'page.update', pageId: 'pg_draft', route: '/old-studio/' }
    ] as const;
    const state = held.reduce((s, op) => applyOperations(s, [op]).state, before);
    await page.evaluate((s) => {
      const w = globalThis as unknown as { after: unknown; take: () => void };
      w.after = s;
      w.take();
    }, state);
    const row = page.locator('[data-from="/old-studio/"]');
    await row.waitFor();
    expect(await row.locator('.so-redirect-main').innerText()).toMatch(
      /About \/about\/\s+Added by you, permanent \(301\)\s+Draft “Studio rewrite” takes it over once published$/
    );
  });

  it('says an old address to a term archive only a draft is filed under waits for a published post there (#2784)', async () => {
    const ops: EditOperation[] = [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'Internal' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_soon',
        title: 'Coming soon',
        publishedAt: '2026-04-02',
        draft: true,
        terms: { categories: ['internal'] }
      },
      { type: 'redirect.add', from: '/category/internal/', to: '/blog/category/internal/', archiveOf: 'posts' },
      { type: 'redirect.add', from: '/category/gone/', to: '/blog/category/gone/' }
    ];
    const show = async (state: unknown) => {
      await page.evaluate((s) => {
        const w = globalThis as unknown as { after: unknown; take: () => void };
        w.after = s;
        w.take();
      }, state);
      await page.locator('[data-from="/category/internal/"]').waitFor();
    };
    const state = ops.reduce((s, op) => applyOperations(s, [op]).state, before);
    await show(state);
    const text = (from: string) => page.locator(`[data-from="${from}"] .so-redirect-main`).innerText();
    expect(await text('/category/internal/')).toMatch(
      /Not exported until a post is published in \/blog\/category\/internal\/\s+Added by you, permanent \(301\)$/
    );
    expect(await text('/category/gone/')).not.toMatch(/not exported until/);
    await show(applyOperations(state, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_soon', draft: false }]).state);
    await expect.poll(() => text('/category/internal/')).not.toMatch(/not exported until/);
  });

  it('says with the tester that an archive has an old address now, not its redirect (#6014)', async () => {
    const ops: EditOperation[] = [
      { type: 'site.update', baseUrl: 'https://example.com/studio/' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'City' },
      { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'tags', label: 'Main Gallery' },
      ...(['city', 'main-gallery'] as const).map((tag): EditOperation => ({
        type: 'entry.create',
        collectionId: 'posts',
        entryId: `en_${tag.slice(0, 4)}`,
        title: tag,
        publishedAt: '2026-04-02',
        draft: false,
        terms: { tags: [tag] }
      }))
    ];
    const taken = structuredClone(ops.reduce((s, op) => applyOperations(s, [op]).state, before));
    // As renaming City to Main Gallery, then adding a new City, leaves it.
    taken.site.redirects = [{ from: '/blog/tag/city/', to: '/blog/tag/main-gallery/', archiveOf: 'posts', grouping: 'tags' }];
    const show = (state: unknown) =>
      page.evaluate((s) => {
        const w = globalThis as unknown as { after: unknown; take: () => void };
        w.after = s;
        w.take();
      }, state);
    await show(taken);
    const row = page.locator('[data-from="/blog/tag/city/"] .so-redirect-main');
    await row.waitFor();
    expect(await row.innerText()).toMatch(/Not in use: visitors see the “City” archive of Posts at this address/);
    await page.getByRole('button', { name: 'Test an address' }).click();
    const address = page.getByRole('textbox', { name: 'Address', exact: true });
    const end = () => page.locator('.so-trace-end').innerText();
    await address.fill('/blog/tag/city/');
    expect(await end()).toMatch(
      /visitors see it, with no redirect\. The redirect saved for this address, to \/blog\/tag\/main-gallery\/, isn’t used: what is here takes precedence\./
    );
    // The same path outside the website is the host's to answer: no redirect of the site's is passed over there.
    await address.fill('https://example.com/blog/tag/city/');
    expect(await end()).toMatch(/outside the website/);
    expect(await end()).not.toMatch(/isn’t used/);
    // The post a draft again, the redirect works.
    await address.fill('/blog/tag/city/');
    await show(applyOperations(taken, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_city', draft: true }]).state);
    await expect.poll(end).toMatch(/Visitors land on Posts at \/studio\/blog\/tag\/main-gallery\//);
    expect(await end()).not.toMatch(/isn’t used/);
    expect(await row.innerText()).not.toMatch(/Not in use/);
  });

  it('adds a temporary redirect to an address with a query, and refuses a query on its own (#2238)', async () => {
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await page.getByRole('textbox', { name: 'Old address' }).fill('/annual-gpu-plans/');
    await page.getByRole('radio', { name: 'An address' }).check();
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('/pricing/?term=annual');
    await page.getByRole('radio', { name: 'Temporary (302)' }).check();
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([
      { type: 'redirect.add', from: '/annual-gpu-plans/', to: '/pricing/?term=annual', temporary: true }
    ]);
    await page.evaluate('window.answer()');
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await page.getByRole('textbox', { name: 'Old address' }).fill('/b/');
    await page.getByRole('radio', { name: 'An address' }).check();
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('?term=annual');
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await expect.poll(saves).toBe(1);
    // Sent as typed for the engine to refuse: never taken for Home's query.
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([{ type: 'redirect.add', from: '/b/', to: '?term=annual' }]);
  });

  it('opens a temporary redirect as temporary (#2238)', async () => {
    const state = applyOperations(before, [{ type: 'redirect.add', from: '/latest/', to: '/about/', temporary: true }]).state;
    await page.evaluate((s) => {
      const w = globalThis as unknown as { after: unknown; take: () => void };
      w.after = s;
      w.take();
    }, state);
    // Its words as read: the comma before the badge is for screen readers only.
    expect(await page.locator('[data-from="/latest/"] .so-redirect-meta').first().textContent()).toBe('Added by you, Temporary (302)');
    await page.getByRole('button', { name: 'Edit the redirect from /latest/' }).click();
    expect(await page.getByRole('radio', { name: 'Temporary (302)' }).isChecked()).toBe(true);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([
      { type: 'redirect.update', from: '/latest/', to: '/about/', temporary: true }
    ]);
  });

  it('closes once its own add is answered', async () => {
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await page.getByRole('textbox', { name: 'Old address' }).fill('/old-services/');
    // No page is chosen for a new redirect until the author chooses one.
    await page.getByRole('combobox', { name: 'Page' }).selectOption(ADD.pageId);
    await page.getByRole('button', { name: 'Add redirect' }).click();
    await expect.poll(saves).toBe(1);
    await page.evaluate('window.take()');
    await page.evaluate('window.answer()');
    await expect.poll(() => page.getByRole('form', { name: 'New redirect' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Edit the redirect from /old-services/' }).count()).toBe(1);
  });

  /** The project shows `state` (with Project health's `problems`), as if it had changed elsewhere. */
  const show = (state: unknown, problems: unknown[] = []) =>
    page.evaluate(
      ([s, p]) => {
        const w = globalThis as unknown as { after: unknown; problems: unknown; take: () => void };
        w.after = s;
        w.problems = p;
        w.take();
      },
      [state, problems] as const
    );

  it('takes an old address as its visitors have it, and says what is wrong with one under it (#5965)', async () => {
    const about = Object.values(before.pages).find((p) => p.title === 'About')!.id;
    await show(applyOperations(before, [{ type: 'redirect.add', from: '/Agenda/', pageId: about }]).state);
    await page.getByRole('button', { name: 'Add redirect' }).click();
    const form = page.getByRole('form', { name: 'New redirect' });
    const from = form.getByRole('textbox', { name: 'Old address' });
    const add = form.getByRole('button', { name: 'Add redirect' });
    await form.getByRole('combobox', { name: 'Page' }).selectOption(about);
    // One kept in other capitals is named, with the way to change it.
    await from.fill('/agenda');
    await add.click();
    expect(await form.locator('.field-error').allInnerTexts()).toEqual([
      '/Agenda/ already has a redirect, and some hosts read the two addresses as one. Change that one'
    ]);
    // A whole address shows as the path it keeps, read as the old site's visitors read it.
    await from.fill('https://old.example.com/boulangerie%20maison/');
    await from.blur();
    expect(await from.inputValue()).toBe('/boulangerie maison/');
    await add.click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([
      { type: 'redirect.add', from: '/boulangerie maison/', pageId: about }
    ]);
    await page.evaluate('window.saves.shift().resolve({ ok: false, error: { code: "OPERATION_FAILED", message: "Not now." } })');
    await expect.poll(() => form.locator('.field-error').allInnerTexts()).toEqual(['Not now.']);
    // What the address itself can't be is said at it, not at where it goes: one of the website's own, or one that reads
    // as another once decoded again, which shows and is sent as it was pasted.
    for (const [typed, sent, said] of [
      ['/api/été', '/api/été', /kept for the website’s own files/],
      ['https://old.example.com/caf%25C3%25A9/', '/caf%25C3%25A9/', /can’t read the “%” in it/],
      ['https://old.example.com/menu%20', '/menu%20', /starts or ends with a space/]
    ] as const) {
      await from.fill(typed);
      await from.blur();
      expect(await from.inputValue()).toBe(sent);
      await add.click();
      await expect.poll(saves, { message: typed }).toBe(1);
      expect(await page.evaluate('window.saves[0].batch.operations[0].from')).toBe(sent);
      await refuseSave();
      await expect.poll(() => from.getAttribute('aria-invalid'), { message: typed }).toBe('true');
      // In the form's own words for that address, each a different one.
      expect(await form.locator('.field-error').allInnerTexts()).toEqual([expect.stringMatching(said)]);
    }
    // A loop is about where it goes.
    await from.fill('/b/');
    await form.getByRole('radio', { name: 'An address' }).check();
    const to = form.getByRole('textbox', { name: 'Address', exact: true });
    await to.fill('/c/');
    await add.click();
    await expect.poll(saves).toBe(1);
    await refuseSave({ type: 'redirect.add', from: '/c/', to: '/b/' });
    await expect.poll(() => to.getAttribute('aria-invalid')).toBe('true');
    expect(await form.locator('.field-error').allInnerTexts()).toEqual([expect.stringMatching(/a loop of old addresses/)]);
    expect(await from.getAttribute('aria-invalid')).not.toBe('true');
  });

  it('reads the website’s own full address within the folder it is published in, in the form and the find box (#5965)', async () => {
    const about = Object.values(before.pages).find((p) => p.title === 'About')!.id;
    const many = Array.from({ length: 8 }, (_, i): EditOperation => ({ type: 'redirect.add', from: `/old-${i}/`, pageId: about }));
    const kept = applyOperations(before, [...many, { type: 'redirect.add', from: '/café/', pageId: about }]).state;
    await show({ ...kept, site: { ...kept.site, baseUrl: 'https://example.test/studio/' } });
    await page.getByRole('searchbox', { name: /Find/ }).fill('https://example.test/studio/caf%C3%A9/');
    await expect.poll(() => page.locator('[data-from]').first().getAttribute('data-from')).toBe('/café/');
    expect(await page.locator('[data-from]').count()).toBe(1);
    await page.getByRole('button', { name: 'Add redirect' }).click();
    const from = page.getByRole('form', { name: 'New redirect' }).getByRole('textbox', { name: 'Old address' });
    await from.fill('https://example.test/studio/%C3%A9t%C3%A9/');
    await from.blur();
    expect(await from.inputValue()).toBe('/été/');
    const form = page.getByRole('form', { name: 'New redirect' });
    await form.getByRole('combobox', { name: 'Page' }).selectOption(about);
    await form.getByRole('button', { name: 'Add redirect' }).click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([{ type: 'redirect.add', from: '/été/', pageId: about }]);
  });

  it('warns of a destination as it will be kept: a page’s address, or an old one by its own spelling (#5965)', async () => {
    const about = Object.values(before.pages).find((p) => p.title === 'About')!.id;
    await show(applyOperations(before, [{ type: 'redirect.add', from: '/été/', pageId: about }]).state);
    await page.getByRole('button', { name: 'Add redirect' }).click();
    const form = page.getByRole('form', { name: 'New redirect' });
    await form.getByRole('textbox', { name: 'Old address' }).fill('/start/');
    await form.getByRole('radio', { name: 'An address' }).check();
    const to = form.getByRole('textbox', { name: 'Address', exact: true });
    await to.fill('/Nulle Part');
    await expect.poll(() => form.innerText()).toContain('/nulle-part/');
    for (const there of ['/About', '/%C3%A9t%C3%A9/']) {
      await to.fill(there);
      await expect.poll(() => form.innerText(), { message: there }).not.toMatch(/nulle-part|nothing at/i);
    }
  });

  it('imports the lines it can in one save, and says why the others are left out (#4551)', async () => {
    const about = Object.values(before.pages).find((p) => p.title === 'About')!;
    await page.getByRole('button', { name: 'Import redirects' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import redirects' });
    await dialog
      .getByRole('textbox', { name: 'Redirects' })
      .fill(['From,To,Status', '/old-about/,/about/,301', '/promo/,/nowhere/,302', '/old-about/,/contact/', '/,/about/'].join('\n'));
    await expect
      .poll(() => dialog.getByRole('status').textContent())
      .toBe('2 redirects to add, 1 left out of the website for now, 2 lines can’t be added.');
    const lines = dialog.getByRole('list', { name: 'Lines with something to know' }).getByRole('listitem');
    expect(await lines.allInnerTexts()).toEqual([
      expect.stringMatching(/^Line 3 \/promo\/,\/nowhere\/,302\s+Will be added, but:\s+The site has nothing at \/nowhere\/ yet/),
      expect.stringMatching(/^Line 4 \/old-about\/,\/contact\/\s+Can’t be added:\s+\/old-about\/ already sends visitors on/),
      expect.stringMatching(/^Line 5 \/,\/about\/\s+Can’t be added:\s+The Home page address cannot send visitors elsewhere/)
    ]);
    await dialog.getByRole('button', { name: 'Add 2 redirects' }).click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.operations')).toEqual([
      { type: 'redirect.add', from: '/old-about/', pageId: about.id },
      { type: 'redirect.add', from: '/promo/', to: '/nowhere/', temporary: true }
    ]);
    // Against the project as checked: one that has moved on since refuses it.
    expect(await page.evaluate('window.saves[0].batch.expectedRevision')).toBe(1);
    await page.evaluate('window.answer()');
    await expect.poll(() => dialog.count()).toBe(0);
  });

  it('checks the lines again when the project moved on before they were added, and sends them only when asked (#4551)', async () => {
    await page.getByRole('button', { name: 'Import redirects' }).click();
    const dialog = page.getByRole('dialog', { name: 'Import redirects' });
    await dialog.getByRole('textbox', { name: 'Redirects' }).fill('/old-team/ /about/');
    const add = dialog.getByRole('button', { name: 'Add 1 redirect' });
    await add.click();
    await expect.poll(saves).toBe(1);
    // The paste can't change while its save is on the way.
    expect(await dialog.getByRole('textbox', { name: 'Redirects' }).getAttribute('readonly')).not.toBeNull();
    await page.evaluate("window.saves.shift().resolve({ ok: false, error: { code: 'STALE_REVISION', message: 'The project changed.' } })");
    await dialog.getByRole('alert').waitFor();
    // Not sent again against the project it was refused at.
    expect(await add.isDisabled()).toBe(true);
    await page.evaluate('window.take()');
    await expect.poll(() => add.isDisabled()).toBe(false);
    expect(await saves()).toBe(0);
    await add.click();
    await expect.poll(saves).toBe(1);
    expect(await page.evaluate('window.saves[0].batch.expectedRevision')).toBe(2);
  });

  it('tests an address hop by hop, to where visitors land (#4551)', async () => {
    const state = applyOperations(before, [
      { type: 'redirect.add', from: '/c/', to: '/about/#team' },
      { type: 'redirect.add', from: '/b/', to: '/c/', temporary: true },
      { type: 'redirect.add', from: '/a/', to: '/b/' }
    ]).state;
    await show(state);
    await page.getByRole('button', { name: 'Test an address' }).click();
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('https://old.example.com/a?ref=mail');
    const hops = page.getByRole('list', { name: 'Redirects on the way' }).getByRole('listitem');
    expect((await hops.allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim())).toEqual([
      '301 /a/ sends visitors to /b/',
      '302 /b/ sends visitors to /c/',
      '301 /c/ sends visitors to /about/#team'
    ]);
    expect(await page.locator('.so-trace-end').innerText()).toMatch(
      /Visitors land on About at \/about\/\?ref=mail#team, through 3 redirects, sent straight there in one \(temporary \(302\)\)\./
    );
    // About has no section with that ID (#5729): no green check, and the redirect naming it is a click away.
    expect(await page.locator('.so-trace-end').getAttribute('class')).toContain('is-error');
    expect(await page.locator('.so-trace-end').innerText()).toMatch(
      /About has no section with the ID “team”, so the website export stops on the redirect from \/c\//
    );
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('/never-was/');
    expect(await page.locator('.so-trace-end').innerText()).toMatch(
      /No page, file or redirect the editor knows of is at this address, so visitors see the not-found page, unless a file or route of the project’s own code answers it\./
    );
    // A file the generator writes for the website is there (#5727).
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('/robots.txt');
    expect(await page.locator('.so-trace-end').innerText()).toMatch(
      /The website has its crawler rules \(robots\.txt\) here \(\/robots\.txt\)/
    );
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('/a/');
    await page.getByRole('button', { name: 'Change the redirect from /c/' }).click();
    // The redirect's form takes the test's place, at the destination that names the section.
    await expect.poll(() => page.locator('.so-trace').count()).toBe(0);
    await expect.poll(() => page.locator('.so-redirect-path-input').inputValue()).toBe('/about/#team');
  });

  it('warns of a section the pasted address names and its page lacks, with no redirect to change (#6470)', async () => {
    await show(applyOperations(before, [{ type: 'redirect.add', from: '/a/', to: '/about/' }]).state);
    await page.getByRole('button', { name: 'Test an address' }).click();
    const address = page.getByRole('textbox', { name: 'Address', exact: true });
    const end = page.locator('.so-trace-end');
    for (const [typed, landed] of [
      ['/a/?ref=brochure#visits', 'Visitors land on About at /about/?ref=brochure#visits, through one redirect (permanent (301)).'],
      ['/about/#visits', 'About is here: visitors see it, with no redirect.']
    ]) {
      await address.fill(typed);
      expect((await end.innerText()).trim()).toBe(
        `${landed} But About has no section with the ID “visits”, so visitors land at the top of the page.`
      );
      expect(await end.getAttribute('class')).toContain('is-warning');
      expect(await page.getByRole('button', { name: /^Change the redirect/ }).count()).toBe(0);
    }
    // A text fragment can still find its text further down, so where visitors land is not said.
    await address.fill('/about/#visits:~:text=Our%20people');
    expect((await end.innerText()).trim()).toMatch(/But About has no section with the ID “visits”\.$/);
    await address.fill('/a/?ref=brochure#main');
    expect(await end.getAttribute('class')).toContain('is-ok');
  });

  it('puts only the rows in view in the page from 150 on, and the one Project health asks for (#4551)', async () => {
    const about = Object.values(before.pages).find((p) => p.title === 'About')!.id;
    const many = Array.from({ length: 400 }, (_, i) => ({ from: `/old-${i}/`, custom: true, pageId: about }));
    await show({ ...before, site: { ...before.site, redirects: many } }, [
      { site: 'redirect:/old-390/', severity: 'warning', code: 'REDIRECT_PATH_MISSING', message: 'Leads nowhere.' }
    ]);
    await page.locator('[data-from="/old-0/"]').waitFor();
    const drawn = () => page.locator('[data-row]').count();
    expect(await drawn()).toBeLessThan(100);
    expect(await page.locator('[data-from="/old-390/"]').count()).toBe(0);
    // Project health asks for the first redirect that needs attention (lib/site-settings.ts): it is put in the page.
    await page.evaluate(
      "window.dispatchEvent(new CustomEvent('inspector-open-section', { detail: { id: 'site-redirects', scroll: false, focus: '.so-redirect:is(.has-error, .has-warning) .so-redirect-edit' } }))"
    );
    const flagged = page.locator('.so-redirect:is(.has-error, .has-warning) .so-redirect-edit');
    await expect.poll(() => flagged.getAttribute('aria-label')).toBe('Edit the redirect from /old-390/');
    // Scrolled to the end, the last rows are drawn, and the list is still only what is in view.
    await page.evaluate("const el = document.querySelector('.ssv-scroll'); el.scrollTo(0, el.scrollHeight)");
    await page.locator('[data-from="/old-399/"]').waitFor();
    expect(await drawn()).toBeLessThan(100);
  });
});
