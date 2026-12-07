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
    await page.getByRole('textbox', { name: 'Address', exact: true }).fill('/never-was/');
    expect(await page.locator('.so-trace-end').innerText()).toMatch(/Nothing is at this address/);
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
    await page.evaluate(() =>
      globalThis.dispatchEvent(
        new CustomEvent('inspector-open-section', {
          detail: { id: 'site-redirects', scroll: false, focus: '.so-redirect:is(.has-error, .has-warning) .so-redirect-edit' }
        })
      )
    );
    const flagged = page.locator('.so-redirect:is(.has-error, .has-warning) .so-redirect-edit');
    await expect.poll(() => flagged.getAttribute('aria-label')).toBe('Edit the redirect from /old-390/');
    // Scrolled to the end, the last rows are drawn, and the list is still only what is in view.
    await page.locator('.ssv-scroll').evaluate((el) => (el as HTMLElement).scrollTo(0, (el as HTMLElement).scrollHeight));
    await page.locator('[data-from="/old-399/"]').waitFor();
    expect(await drawn()).toBeLessThan(100);
  });
});
