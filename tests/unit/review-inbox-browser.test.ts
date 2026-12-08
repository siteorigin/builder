/**
 * The Review Inbox (#4345) in a real browser, with the app's own styles, against a bridge that answers as the main
 * process would: the badge Pages shows opening it, its threads with the round chosen compared, an Editor's
 * recommendation, a place both changed that needs the owner's choice before anything lands, and each decision sent
 * with what the owner chose and wrote.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { ReviewDetail, ReviewInbox, ReviewThread } from '@shared/editorial/review';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://review-inbox.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ReviewBadge, ReviewInboxDialog } from ${renderer('panels/ReviewInbox')};`,
  `import { getConfirm, useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'window.__confirm = getConfirm;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } }, selection: null, modal: null }));",
  'function App() { const modal = useStore((s) => s.modal); return h("div", null, h(ReviewBadge, { pages: true }), modal && modal.kind === "review" ? h(ReviewInboxDialog, { opening: modal.opening, pages: modal.pages, collectionId: modal.collectionId }) : null); }',
  "flushSync(() => createRoot(document.getElementById('root')).render(h(App)));"
].join('\n');

/** The preload bridge: the Review Inbox's requests answer from what the test set, and are recorded. */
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
    editorialReviewList: () => ({ ok: true, value: window.__inbox }),
    editorialReviewDetail: (_, ref) => ({ ok: true, value: window.__details[ref.submissionId] }),
    editorialReviewMedia: () => ({ ok: true, value: { mediaType: 'image/png', bytes: new Uint8Array([137, 80, 78, 71]) } }),
    editorialReviewDecide: () => ({ ok: true, value: window.__decided ?? { status: 'done', message: 'Approved. The writer will be told.' } })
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
        name: 'review-inbox',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The dialog did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const MAILBOX = 'mb_harbour0000000000000';
const ref = (submissionId: string) => ({ mailboxId: MAILBOX, submissionId });
const words = (text: string) => ({ kind: 'text' as const, ops: [{ op: 'same' as const, text }] });
const changed = (before: string, after: string) => ({
  kind: 'text' as const,
  ops: [
    { op: 'del' as const, text: before },
    { op: 'add' as const, text: after }
  ]
});

const round = (submissionId: string, n: number, over: Partial<ReviewThread['rounds'][number]> = {}): ReviewThread['rounds'][number] => ({
  ref: ref(submissionId),
  round: n,
  sentAt: Date.UTC(2026, 11, 7, 10 + n),
  state: 'waiting',
  note: null,
  photos: 0,
  recommendations: [],
  unattended: null,
  replySent: null,
  ...over
});

const PAGE_THREAD: ReviewThread = {
  key: 'gr_sam/as_about',
  title: 'Rewrite the About page',
  target: 'page-copy',
  mode: 'assigned',
  where: 'About',
  collectionId: null,
  writer: { name: 'Sam Rivers', role: 'author' },
  rounds: [
    round('su_about2', 2, {
      note: 'Shorter, as asked.',
      photos: 1,
      recommendations: [{ editor: 'Eve Editor', decision: 'accept', feedback: 'Good to go.', at: Date.UTC(2026, 11, 7, 13) }]
    }),
    round('su_about1', 1, { state: 'changes-requested', replySent: true })
  ],
  waiting: true
};
const ENTRY_THREAD: ReviewThread = {
  key: 'gr_sam/as_story',
  title: 'Write a new entry for Stories',
  target: 'entry',
  mode: 'create',
  where: 'Stories',
  collectionId: 'stories',
  writer: { name: 'Sam Rivers', role: 'author' },
  rounds: [round('su_story1', 1, { state: 'approved', replySent: false })],
  waiting: false
};
const INBOX: ReviewInbox = { waiting: { all: 1, entries: 0, pages: 1, byCollection: {} }, threads: [PAGE_THREAD, ENTRY_THREAD] };

const PAGE_DETAIL: ReviewDetail = {
  ref: ref('su_about2'),
  thread: { ...PAGE_THREAD, rounds: undefined, waiting: undefined } as unknown as ReviewDetail['thread'],
  round: PAGE_THREAD.rounds[0],
  compare: 'current',
  sections: [
    {
      title: 'Hero',
      rows: [
        { label: 'Heading', changed: true, value: changed('Bread!', 'We bake bread'), place: 'prop:n_hero:heading' },
        { label: 'Button', changed: false, value: words('Visit us'), place: 'prop:n_hero:cta' }
      ]
    }
  ],
  places: [
    {
      place: 'prop:n_hero:heading',
      label: 'Heading',
      state: 'conflict',
      current: '6.abc123',
      yours: [{ label: 'Heading', changed: true, value: changed('We make bread', 'Bread!'), place: 'prop:n_hero:heading' }],
      theirs: [{ label: 'Heading', changed: true, value: changed('We make bread', 'We bake bread'), place: 'prop:n_hero:heading' }]
    },
    { place: 'prop:n_hero:sub', label: 'Subheading', state: 'kept', current: '3.def', yours: [], theirs: [] }
  ],
  photos: [{ attachmentId: 'at_photo1', name: 'shop.png', mediaType: 'image/png', width: 64, height: 48 }],
  actions: ['accept-draft', 'approve', 'reject', 'request-changes'],
  publishes: false,
  blocked: null,
  effect: 'Approving changes the page’s words. Accepting it as a draft keeps the changes here until you approve them.'
};
const DONE_DETAIL: ReviewDetail = {
  ...PAGE_DETAIL,
  ref: ref('su_story1'),
  thread: { ...ENTRY_THREAD, rounds: undefined, waiting: undefined } as unknown as ReviewDetail['thread'],
  round: ENTRY_THREAD.rounds[0],
  compare: 'start',
  places: [],
  photos: [],
  actions: [],
  publishes: true,
  effect: ''
};
const FIRST_DETAIL: ReviewDetail = { ...PAGE_DETAIL, ref: ref('su_about1'), round: PAGE_THREAD.rounds[1], places: [], actions: [] };

describe.skipIf(!browserInstalled)('the Review Inbox (#4345)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = createStarterState('blank', 'Harbour', false);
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

  const open = async (): Promise<Page> => {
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
        `window.__inbox = ${json(INBOX)};`,
        `window.__details = ${json({ su_about2: PAGE_DETAIL, su_about1: FIRST_DETAIL, su_story1: DONE_DETAIL })};`
      ].join('');
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}${given}</script><script src="/app.js"></script></body>`
      });
    });
    await p.goto(`${SITE}/`);
    return p;
  };
  const calls = (p: Page, name: string) =>
    p.evaluate<Array<{ args: unknown[] }>>(
      `window.__calls.filter((c) => c.name === ${JSON.stringify(name)}).map((c) => ({ args: c.args }))`
    );
  const answer = async (p: Page, title: string, ok: boolean) => {
    await expect.poll(() => p.evaluate<string | null>('window.__confirm()?.title ?? null')).toBe(title);
    await p.evaluate(`window.__confirm().resolve(${ok})`);
  };

  it('opens from Pages’ badge at the work waiting, and lands nothing until the owner chooses where both changed', async () => {
    const p = await open();
    const badge = p.getByRole('button', { name: '1 to review' });
    await badge.waitFor();
    expect(await badge.getAttribute('aria-description')).toBe('1 contribution to pages waiting for your review');
    await badge.click();
    const dialog = p.getByRole('dialog');
    await dialog.waitFor();
    await dialog.getByRole('heading', { name: 'Rewrite the About page' }).waitFor();
    // Its facts are said apart, never joined by a dot.
    expect(await dialog.innerText()).not.toMatch(/[·•|]/);
    expect(await dialog.innerText()).toContain('Eve Editor recommends approving it: “Good to go.”');
    expect(await dialog.innerText()).toContain('Shorter, as asked.');
    expect(await dialog.innerText()).toContain('Subheading');
    expect(await dialog.innerText()).toContain('Your change stays.');
    // Only the changes show, until the owner asks for the rest.
    expect(await dialog.locator('.review-compare').innerText()).not.toContain('Visit us');
    await dialog.getByRole('button', { name: 'Show 1 unchanged' }).click();
    expect(await dialog.locator('.review-compare').innerText()).toContain('Visit us');
    await dialog.locator('.review-photo img').waitFor();

    // Nothing lands while a place both changed is undecided; then it lands with the choice made against what it showed.
    const approve = dialog.getByRole('button', { name: 'Approve', exact: true });
    expect(await approve.isDisabled()).toBe(true);
    expect(await dialog.getByRole('button', { name: 'Accept as draft' }).isDisabled()).toBe(true);
    await dialog.getByText('Use the writer’s').click();
    expect(await approve.isDisabled()).toBe(false);
    await approve.click();
    await expect
      .poll(() => calls(p, 'editorialReviewDecide'))
      .toEqual([
        {
          args: [
            'w1',
            { ref: ref('su_about2'), action: 'approve', choices: [{ place: 'prop:n_hero:heading', take: 'writer', current: '6.abc123' }] }
          ]
        }
      ]);
  });

  it('sends the writer a note with Ask for changes, asks before a rejection, and shows a decided round without actions', async () => {
    const p = await open();
    await p.getByRole('button', { name: /to review/ }).click();
    const dialog = p.getByRole('dialog');
    await dialog.getByRole('heading', { name: 'Rewrite the About page' }).waitFor();
    const ask = dialog.getByRole('button', { name: 'Ask for changes' });
    expect(await ask.isDisabled()).toBe(true);
    await dialog.getByLabel('Note to the writer').fill('Mention the Sunday hours.');
    await ask.click();
    await expect
      .poll(() => calls(p, 'editorialReviewDecide'))
      .toEqual([
        { args: ['w1', { ref: ref('su_about2'), action: 'request-changes', choices: [], feedback: 'Mention the Sunday hours.' }] }
      ]);

    await dialog.getByRole('button', { name: 'Reject' }).click();
    await answer(p, 'Reject “Rewrite the About page”?', false);
    expect(await calls(p, 'editorialReviewDecide')).toHaveLength(1);

    // An earlier version, and another thread decided already: read only.
    await dialog.getByRole('button', { name: 'Version 1' }).click();
    await expect.poll(() => dialog.locator('.review-round-head .badge').innerText()).toBe('Sent back for changes');
    expect(await dialog.getByRole('button', { name: 'Approve', exact: true }).count()).toBe(0);
    await dialog.getByRole('button', { name: /Write a new entry for Stories/ }).click();
    await expect.poll(() => dialog.locator('.review-round-head .badge').innerText()).toBe('Approved');
    expect(await dialog.innerText()).toContain('Your answer is waiting to reach the writer.');
    expect(await dialog.getByRole('button', { name: 'Approve', exact: true }).count()).toBe(0);
  });
});
