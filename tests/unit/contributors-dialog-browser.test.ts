/**
 * The Contributors dialog (#4344) in a real browser, with the app's own styles, against a bridge that answers as the
 * main process would: each link with where it stands and the controls it allows, a new link made from what the owner
 * chose (and then copied), and a moved project that asks before it receives contributions in its new folder.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ContributorLink, ContributorsView, ContributorTargets } from '@shared/editorial/management';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://contributors-dialog.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ContributorsDialog, useMovedContributorsNotice } from ${renderer('panels/ContributorsDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "function App() { useMovedContributorsNotice('w1'); return h(ContributorsDialog, { opening: 'w1', collectionId: window.__collectionId }); }",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/** The preload bridge: the Contributors requests answer from what the test set, and are recorded; every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__calls = [];
  const answer = (name, value) => (...args) => {
    window.__calls.push({ name, args });
    return Promise.resolve(value(...args));
  };
  const answers = {
    editorialContributors: () => ({ ok: true, value: window.__view }),
    editorialTargets: () => ({ ok: true, value: window.__targets }),
    editorialIssue: () => ({ ok: true, value: { grantId: 'gr_new', generation: 1 } }),
    editorialCopyLink: () => ({ ok: true, value: null }),
    editorialSetTrust: () => ({ ok: true, value: null }),
    editorialRebind: () => {
      window.__view = window.__afterRebind;
      return { ok: true, value: null };
    }
  };
  const project = new Proxy({}, {
    get: (_, key) => (Object.hasOwn(answers, key) ? answer(key, answers[key]) : any('project.' + String(key)))
  });
  const base = any('');
  window.builder = new Proxy({}, { get: (_, key) => (key === 'project' ? project : key === 'platform' ? 'darwin' : base[key]) });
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
        name: 'contributors-dialog',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: { format: 'iife', codeSplitting: false }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The dialog did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const DAY = 24 * 60 * 60_000;

const link = (over: Partial<ContributorLink>): ContributorLink => ({
  grantId: 'gr_sam',
  generation: 1,
  name: 'Sam Rivers',
  role: 'contributor',
  authorId: null,
  allowAttachments: false,
  expiresAt: Date.now() + 7 * DAY,
  days: 7,
  assignments: [{ target: 'entry', mode: 'create', title: 'Write a new entry for Stories' }],
  state: 'unclaimed',
  revokePending: false,
  checked: true,
  policy: { autoAccept: false, autoDeploy: null },
  copyable: true,
  ...over
});

const HOST = { bindingId: 'b_site1', label: 'harbour on Vercel' };

const bound = (links: ContributorLink[]): ContributorsView => ({
  state: 'bound',
  relay: 'https://siteorigin.link',
  provisioned: true,
  links,
  host: HOST,
  statusProblem: null,
  room: 32 - links.length
});

const TARGETS: ContributorTargets = {
  collections: [{ id: 'stories', name: 'Stories', entries: [{ id: 'en_story1', title: 'Spring open day' }] }],
  prosePages: [{ id: 'pg_about001', title: 'About' }],
  copyPages: [{ id: 'pg_about001', title: 'About' }],
  authors: [{ id: 'au_ana1', name: 'Ana Diaz' }]
};

describe.skipIf(!browserInstalled)('the Contributors dialog (#4344)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = applyOperations(createStarterState('blank', 'Harbour', false), [
    { type: 'author.create', authorId: 'au_ana1', name: 'Ana Diaz' } as EditOperation
  ]).state;
  const json = (v: unknown) => JSON.stringify(v ?? null).replace(/</g, '\\u003c');

  beforeAll(async () => {
    built = await bundle();
    browser = await chromium.launch({ headless: true });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  const open = async (view: ContributorsView, more: { collectionId?: string; afterRebind?: ContributorsView } = {}): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce' });
    const p = await context.newPage();
    page = p;
    errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      const given = [
        `window.__project = ${json(project)};`,
        `window.__view = ${json(view)};`,
        `window.__afterRebind = ${json(more.afterRebind)};`,
        `window.__targets = ${json(TARGETS)};`,
        `window.__collectionId = ${json(more.collectionId)} ?? undefined;`
      ].join('');
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}${given}</script><script src="/app.js"></script></body>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.getByRole('dialog').waitFor();
    return p;
  };
  const calls = (p: Page, name: string) =>
    p.evaluate<Array<{ args: unknown[] }>>(
      `window.__calls.filter((c) => c.name === ${JSON.stringify(name)}).map((c) => ({ args: c.args }))`
    );
  const toasts = (p: Page) =>
    p.evaluate<Array<{ kind: string; text: string; action: string | null }>>(
      'window.__store.getState().toasts.map((t) => ({ kind: t.kind, text: t.text, action: t.action?.label ?? null }))'
    );

  it('shows each link with where it stands, and only the controls it allows', async () => {
    const p = await open(
      bound([
        link({}),
        link({
          grantId: 'gr_ana',
          name: 'Ana',
          role: 'author',
          authorId: 'au_ana1',
          allowAttachments: true,
          state: 'claimed',
          copyable: false,
          policy: { autoAccept: true, autoDeploy: null }
        }),
        link({ grantId: 'gr_old', name: 'Old link', state: 'revoked', copyable: false })
      ])
    );
    const row = (name: string) => p.locator('.contributors-row', { has: p.locator('.contributors-name', { hasText: name }) });
    await row('Sam Rivers').waitFor();
    expect(await row('Sam Rivers').innerText()).toContain('Not opened yet');
    expect(await row('Ana').innerText()).toContain('Opened in a browser');
    expect(await row('Ana').innerText()).toContain('Credited to Ana Diaz');
    expect(await row('Old link').innerText()).toContain('Revoked');
    // Its facts are said apart, never joined by a dot.
    expect(await p.getByRole('dialog').innerText()).not.toMatch(/[·•]/);

    // A Contributor's work is always reviewed: no trust to choose. An ended link can only be given again.
    expect(await row('Sam Rivers').getByRole('radio').count()).toBe(0);
    expect(await row('Old link').getByRole('button', { name: 'Revoke' }).count()).toBe(0);
    expect(await row('Ana').getByRole('button', { name: 'Copy link' }).count()).toBe(0);

    // An Author trusted to Auto-accept can be let Auto-deploy to the project's host.
    expect(await row('Ana').getByRole('radio', { name: 'Auto-accept' }).getAttribute('aria-checked')).toBe('true');
    await row('Ana').getByText('Auto-deploy to harbour on Vercel when the site has no other changes').click();
    await expect
      .poll(() => calls(p, 'editorialSetTrust'))
      .toEqual([{ args: ['w1', { grantId: 'gr_ana', generation: 1 }, { autoAccept: true, autoDeploy: 'b_site1' }] }]);

    // Copied by the main process: the page never sees the link.
    await row('Sam Rivers').getByRole('button', { name: 'Copy link' }).click();
    await expect.poll(() => calls(p, 'editorialCopyLink')).toEqual([{ args: ['w1', { grantId: 'gr_sam', generation: 1 }] }]);
    await expect.poll(() => toasts(p)).toEqual([expect.objectContaining({ kind: 'success', text: expect.stringContaining('Sam Rivers') })]);
  });

  it('makes a link from what the owner chose, then copies it', async () => {
    const p = await open(bound([]), { collectionId: 'stories' });
    const make = p.getByRole('button', { name: 'Make link and copy it' });
    await make.waitFor();
    // Started from a collection: its new entries are chosen already.
    await p.getByText('New entries in Stories').waitFor();
    expect(await make.isDisabled()).toBe(true);
    await p.getByLabel('Who it is for').fill('Ana');
    expect(await make.isEnabled()).toBe(true);

    // Trust is for an Author or an Editor; Auto-deploy only once their work is accepted without review.
    expect(await p.getByRole('radio', { name: 'Auto-accept' }).count()).toBe(0);
    await p.getByRole('radio', { name: 'Author' }).click();
    const deploy = p.getByText('Auto-deploy to harbour on Vercel when the site has no other changes');
    expect(await deploy.count()).toBe(0);
    await p.getByRole('radio', { name: 'Auto-accept' }).click();
    await deploy.click();
    expect(await p.getByRole('dialog').innerText()).toContain('While Builder is closed');

    await p.getByLabel('What they can write').selectOption({ label: 'The copy of About, field by field' });
    await p.getByLabel('Credit their posts to').selectOption({ label: 'Ana Diaz' });
    await p.getByRole('radio', { name: '30 days' }).click();
    await p.getByText('Let them attach photos').click();
    await p.getByLabel('Note for the writer').fill('Keep it short.');
    await make.click();

    await expect
      .poll(() => calls(p, 'editorialIssue'))
      .toEqual([
        {
          args: [
            'w1',
            {
              name: 'Ana',
              role: 'author',
              authorId: 'au_ana1',
              days: 30,
              allowAttachments: true,
              targets: [
                { kind: 'collection', collectionId: 'stories' },
                { kind: 'page-copy', pageId: 'pg_about001' }
              ],
              instructions: 'Keep it short.',
              trust: { autoAccept: true, autoDeploy: 'b_site1' }
            }
          ]
        }
      ]);
    await expect.poll(() => calls(p, 'editorialCopyLink')).toEqual([{ args: ['w1', { grantId: 'gr_new', generation: 1 }] }]);
  });

  it('asks before a moved project receives contributions in its new folder', async () => {
    const p = await open({ state: 'moved', boundDir: '/Users/sam/Sites/harbour' }, { afterRebind: bound([]) });
    expect(await p.getByRole('dialog').innerText()).toContain('/Users/sam/Sites/harbour');
    // Said as the project opens, too, with the way to choose.
    await expect
      .poll(() => toasts(p))
      .toEqual([{ kind: 'info', text: expect.stringContaining('This project was moved'), action: 'Contributor links…' }]);
    await p.getByRole('button', { name: 'Keep paused' }).waitFor();
    await p.getByRole('button', { name: 'Receive contributions here' }).click();
    await expect.poll(() => calls(p, 'editorialRebind')).toHaveLength(1);
    await p.getByText('No links yet.', { exact: false }).waitFor();
  });

  it('says why links cannot be turned on when the relay’s address is not usable', async () => {
    const p = await open({ state: 'unenrolled', relay: { ok: false, message: 'The relay’s address is not usable.' } });
    await p.getByRole('alert').waitFor();
    expect(await p.getByRole('alert').innerText()).toContain('not usable');
    expect(await p.getByRole('button', { name: 'Turn on contributor links' }).isDisabled()).toBe(true);
  });
});
