/**
 * Organizing AI conversations in the manager (#4546): Pin keeps a conversation at the top of its group, Archive hides
 * it until Show archived, Unread and Pinned narrow the list (and moving by hand waits meanwhile), sections are added and
 * folded, a conversation moves with Alt+Up and Alt+Down or a drag, and Ctrl+Tab opens the next conversation listed
 * with the manager still open. The real manager, store and stylesheets run in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://conversations-organize.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = [
  'styles/tokens.css',
  'styles/reset.css',
  'styles/primitives.css',
  'panels/Dialogs.css',
  'panels/Conversations.css',
  'components/DesignGlance.css'
]
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ConversationsModal } from ${src('renderer/src/panels/Conversations')};`,
  `import { getConfirm, useStore } from ${src('renderer/src/store')};`,
  'window.confirming = () => { const c = getConfirm(); return c ? { title: c.title, body: c.body, details: c.details } : null; };',
  'window.answer = (ok) => getConfirm()?.resolve(ok);',
  'window.switched = [];',
  'window.compared = [];',
  'window.mount = (listing, unread) => {',
  "  const thread = (id) => ({ id, title: 'Thread ' + id, createdAt: '2026-12-01T00:00:00.000Z', messages: [] });",
  "  flushSync(() => useStore.setState({ screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', revision: 1 }, conversation: thread('c_a'), runStatus: null, runConversationId: null }));",
  // Unread once the project shows: a project's opening starts with none.
  '  flushSync(() => useStore.setState({ chatUnread: unread || {} }));',
  '  const onSwitched = (c) => (window.switched.push(c.id), useStore.setState({ conversation: c }));',
  '  const onCompare = (c) => window.compared.push(c.id);',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(ConversationsModal, { listing, opening: 'w', onOpened: () => {}, onSwitched, onCompare, onClose: () => {} })));",
  '};'
].join('\n');

const BRIDGE = `
  window.calls = [];
  const answers = {
    'ai.organizeConversations': (organization, revision) => ({ organization, revision: revision + 1 }),
    // One held (window.holdOpen) answers once window.release() is called, as a slow open would.
    'ai.openConversation': (id) => {
      const thread = { id, title: 'Thread ' + id, createdAt: '2026-12-01T00:00:00.000Z', messages: [] };
      return id === window.holdOpen ? new Promise((r) => (window.release = () => r(thread))) : thread;
    },
    // What main shows once its moves are done: the conversation the page opened on, unless window.mainShows says
    // another, or 'fail' for a read that fails.
    'ai.shownConversation': () => {
      const id = window.mainShows || 'c_a';
      if (id === 'fail') return Promise.reject(new Error('The project is closing.'));
      return { id, title: 'Thread ' + id, createdAt: '2026-12-01T00:00:00.000Z', messages: [], lineage: id === 'c_a' ? undefined : { rootId: 'c_a' } };
    },
    // Thread a's own design is off the canvas, and no other conversation keeps it (#5429).
    'ai.designsLost': (id) => (id === 'c_a' ? ['c_a'] : [])
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (window.calls.push([path, args]), path === 'on' ? () => {} : Promise.resolve(typeof answers[path] === 'function' ? answers[path](...args) : answers[path]))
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
        name: 'conversations-organize',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The conversation manager did not bundle');
  return chunk.code;
}

/** Conversations c_a … c_d, newest first, as main lists them. */
const LIST = ['a', 'b', 'c', 'd'].map((id, i) => ({
  id: `c_${id}`,
  title: `Thread ${id}`,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: new Date(Date.UTC(2026, 11, 8, 12) - i * 60_000).toISOString(),
  prompts: [`Asked in ${id}`],
  replies: [],
  changes: []
}));
const EMPTY = { sections: [], inbox: [], pinned: [], archived: [] };

describe.skipIf(!browserInstalled)('organizing conversations in the manager (#4546)', { timeout: 30_000 }, () => {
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
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const open = async (organization: object = EMPTY, unread: Record<string, true> = {}, list: object[] = LIST) => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${CSS}
              body { margin: 0; font: 13px/1.5 sans-serif; }
              .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
            </style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([listing, u]) => (globalThis as unknown as { mount(l: unknown, u: unknown): void }).mount(listing, u), [
      { list, organization, revision: 3 },
      unread
    ] as const);
    await page.getByRole('searchbox', { name: 'Find a conversation' }).waitFor();
  };

  /** Each group listed: its heading (none without sections) and its conversations, in order. */
  const listed = () =>
    page.evaluate<Array<{ head: string | null; rows: string[] }>>(`[...document.querySelectorAll('.conversation-section')].map((s) => ({
      head: s.querySelector('.conversation-section-head')?.textContent?.replace(/\\d+ conversations?$/, '').trim() ?? null,
      rows: [...s.querySelectorAll('li[data-conversation-id]')].map((li) => li.getAttribute('data-conversation-id'))
    }))`);
  const row = (id: string) => page.locator(`li[data-conversation-id="${id}"]`);
  const saves = () =>
    page.evaluate(() =>
      (globalThis as unknown as { calls: Array<[string, unknown[]]> }).calls
        .filter(([p]) => p === 'ai.organizeConversations')
        .map(([, a]) => a)
    );

  it('pins a conversation to the top of its group and archives one out of sight until Show archived', async () => {
    await open();
    await page.getByRole('button', { name: 'Pin “Thread c”' }).click();
    await expect.poll(listed).toEqual([{ head: null, rows: ['c_c', 'c_a', 'c_b', 'c_d'] }]);
    await expect(row('c_c').getByTestId('conversation-pinned').textContent()).resolves.toBe('Pinned');
    // Saved whole, at the revision the list was read at, in the opening it was read from.
    await expect.poll(saves).toEqual([[{ ...EMPTY, pinned: ['c_c'] }, 3, 'w']]);
    // Focus stays on the button, which now unpins.
    await expect(page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null")).resolves.toBe(
      'Unpin “Thread c”'
    );

    await page.getByRole('button', { name: 'Archive “Thread b”' }).click();
    await expect.poll(listed).toEqual([{ head: null, rows: ['c_c', 'c_a', 'c_d'] }]);
    await expect(page.locator('.conversation-count').textContent()).resolves.toBe('3 conversations, 1 archived');
    // The next save goes at the revision the last one left.
    await expect.poll(async () => (await saves()).at(-1)?.[1]).toBe(4);
    await page.getByRole('button', { name: 'Show archived' }).click();
    await expect(row('c_b').getByTestId('conversation-archived').textContent()).resolves.toBe('Archived');
    await page.getByRole('button', { name: 'Unarchive “Thread b”' }).click();
    await expect.poll(async () => (await saves()).at(-1)?.[0]).toEqual({ ...EMPTY, pinned: ['c_c'] });
  });

  it('names where each branch came from, and says a parent’s branches stay before it is deleted (#5173)', async () => {
    const lineage = (parentId: string, parentTitle: string, turnNumber: number, ancestorIds: string[] = []) => ({
      rootId: 'c_a',
      parentId,
      parentTitle,
      throughMessageId: 'm_x',
      turnNumber,
      ancestorIds
    });
    // b forked from a, c from b, and d from a conversation deleted since.
    const list = [
      LIST[0],
      { ...LIST[1], lineage: lineage('c_a', 'Thread a', 2) },
      { ...LIST[2], lineage: lineage('c_b', 'Thread b', 1, ['c_a']) },
      { ...LIST[3], lineage: { ...lineage('c_gone', 'Old plan', 3), rootId: 'c_gone' }, parentDeleted: true }
    ];
    await open(EMPTY, {}, list);
    // Each branch listed under the conversation it was forked from, a step in for each level.
    await expect.poll(listed).toEqual([{ head: null, rows: ['c_a', 'c_b', 'c_c', 'c_d'] }]);
    await expect(row('c_b').getAttribute('data-depth')).resolves.toBe('1');
    await expect(row('c_c').getAttribute('data-depth')).resolves.toBe('2');
    await expect(row('c_a').getAttribute('data-depth')).resolves.toBeNull();
    await expect(row('c_d').getAttribute('data-depth')).resolves.toBeNull();
    await expect(row('c_a').getByTestId('conversation-branches').textContent()).resolves.toBe('2 branches');
    await expect(row('c_b').getByTestId('conversation-branches').textContent()).resolves.toBe('1 branch');
    await expect(row('c_b').getByTestId('conversation-lineage').textContent()).resolves.toBe('Forked from “Thread a” at reply 2');
    await expect(row('c_c').getByTestId('conversation-lineage').textContent()).resolves.toBe('Forked from “Thread b” at reply 1');
    await expect(row('c_d').getByTestId('conversation-lineage').textContent()).resolves.toBe(
      'Forked from “Old plan” at reply 3, since deleted'
    );
    expect(await row('c_a').getByTestId('conversation-lineage').count()).toBe(0);
    // Deleting the parent says first that its branches stay.
    await page.getByRole('button', { name: 'Delete “Thread a”' }).click();
    await page.waitForFunction('window.confirming() !== null');
    const asked = await page.evaluate<{ body: string; details: Array<{ kind: string; text: string }> }>('window.confirming()');
    expect(asked.body).toBe('Only this conversation is deleted. Its 2 branches and your other conversations stay.');
    expect(asked.details).toContainEqual({
      kind: 'keep',
      text: 'Its 2 branches keep their messages and their designs, and say they were forked from this one.'
    });
    // Its own design, off the canvas, goes with it, though its branches keep theirs (#5429).
    expect(asked.details).toContainEqual({
      kind: 'lose',
      text: 'Its design isn’t the one on the canvas, so it goes too and can’t be reopened.'
    });
    expect(asked.details).toContainEqual({ kind: 'keep', text: 'The design on the canvas stays, and you can still undo its changes.' });
    expect(await page.evaluate("window.calls.filter((c) => c[0] === 'ai.designsLost').map((c) => c[1])")).toEqual([['c_a', 'w']]);
    await page.evaluate('window.answer(false)');
    // One with no branches says nothing of them.
    await page.getByRole('button', { name: 'Delete “Thread d”' }).click();
    await page.waitForFunction('window.confirming() !== null');
    const plain = await page.evaluate<{ body: string; details: Array<{ text: string }> }>('window.confirming()');
    expect(plain.body).toBe('Only this conversation is deleted. Your other conversations stay.');
    expect(plain.details.some((d) => /branch/.test(d.text))).toBe(false);
    // Its design is kept: every change the AI made stays on the site.
    expect(plain.details.map((d) => d.text)).toContain('Changes the AI made to your site stay, and you can still undo them.');
    expect(plain.details.some((d) => /reopened/.test(d.text))).toBe(false);
    await page.evaluate('window.answer(false)');
  });

  it('narrows by Unread and Pinned, and holds moving by hand while it does', async () => {
    await open({ ...EMPTY, pinned: ['c_d'] }, { c_b: true });
    await expect(row('c_b').getByTestId('conversation-unread').textContent()).resolves.toBe('Unread');
    await expect(row('c_a').getAttribute('draggable')).resolves.toBe('true');
    await page.getByRole('button', { name: 'Unread' }).click();
    await expect.poll(listed).toEqual([{ head: null, rows: ['c_b'] }]);
    await expect(page.locator('.conversation-moves-off').textContent()).resolves.toBe(
      'Clear the search and filters to move conversations.'
    );
    await expect(row('c_b').getAttribute('draggable')).resolves.toBe('false');
    // Alt+Down says why nothing moved, and saves nothing.
    await row('c_b').locator('.conversation-open').focus();
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page.getByRole('status').filter({ hasText: 'Clear the search and filters' }).count()).resolves.toBe(1);
    expect(await saves()).toEqual([]);
    await page.getByRole('button', { name: 'Unread' }).click();
    await page.getByRole('button', { name: 'Pinned' }).click();
    await expect.poll(listed).toEqual([{ head: null, rows: ['c_d'] }]);
    await page.getByRole('searchbox', { name: 'Find a conversation' }).fill('zebra');
    await expect(page.locator('.conversation-empty').textContent()).resolves.toContain('No conversation has “zebra”');
  });

  it('adds a section, moves a conversation into it with Alt+Up, reorders it there with a drag, and folds it', async () => {
    await open();
    await page.getByRole('button', { name: 'New section' }).click();
    await page.getByRole('textbox', { name: 'Name for the new section' }).fill('  Homepage  ');
    await page.getByRole('button', { name: 'Add section' }).click();
    await expect.poll(listed).toEqual([
      { head: 'Homepage', rows: [] },
      { head: 'Other conversations', rows: ['c_a', 'c_b', 'c_c', 'c_d'] }
    ]);
    // The first conversation in no section steps up into the section, and keeps focus.
    await row('c_a').locator('.conversation-open').focus();
    await page.keyboard.press('Alt+ArrowUp');
    await expect.poll(listed).toEqual([
      { head: 'Homepage', rows: ['c_a'] },
      { head: 'Other conversations', rows: ['c_b', 'c_c', 'c_d'] }
    ]);
    await expect(page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null")).resolves.toBe(
      'Open “Thread a”'
    );
    await expect(page.getByRole('status').filter({ hasText: 'Moved “Thread a” to Homepage, 1 of 1.' }).count()).resolves.toBe(1);
    // Thread d dragged onto the top half of Thread a lands before it.
    await page.dragAndDrop('li[data-conversation-id="c_d"]', 'li[data-conversation-id="c_a"]', { targetPosition: { x: 20, y: 4 } });
    await expect.poll(listed).toEqual([
      { head: 'Homepage', rows: ['c_d', 'c_a'] },
      { head: 'Other conversations', rows: ['c_b', 'c_c'] }
    ]);
    const last = (await saves()).at(-1)!;
    expect(last[0]).toMatchObject({ sections: [{ name: 'Homepage', ids: ['c_d', 'c_a'] }] });
    // Folded, its conversations leave the list, and its heading says how many it holds.
    const fold = page.locator('.conversation-section-fold');
    await fold.click();
    await expect(fold.getAttribute('aria-expanded')).resolves.toBe('false');
    await expect.poll(listed).toEqual([
      { head: 'Homepage', rows: [] },
      { head: 'Other conversations', rows: ['c_b', 'c_c'] }
    ]);
    await expect(fold.textContent()).resolves.toContain('2 conversations');
  });

  it('opens the next and previous conversation listed with Ctrl+Tab and Ctrl+Shift+Tab, the manager staying open', async () => {
    await open({ ...EMPTY, pinned: ['c_c'] });
    // Listed: c_c (pinned), c_a (open now), c_b, c_d.
    await page.getByRole('searchbox', { name: 'Find a conversation' }).focus();
    await page.keyboard.press('Control+Tab');
    await expect.poll(() => row('c_b').getAttribute('aria-current')).toBe('true');
    await expect(page.evaluate<string | null>("document.activeElement?.getAttribute('aria-label') ?? null")).resolves.toBe(
      'Open “Thread b”'
    );
    await page.keyboard.press('Control+Tab');
    await expect.poll(() => row('c_d').getAttribute('aria-current')).toBe('true');
    // Past the end it wraps to the first.
    await page.keyboard.press('Control+Tab');
    await expect.poll(() => row('c_c').getAttribute('aria-current')).toBe('true');
    await page.keyboard.press('Control+Shift+Tab');
    await expect.poll(() => row('c_d').getAttribute('aria-current')).toBe('true');
    await expect(page.evaluate(() => (globalThis as unknown as { switched: string[] }).switched)).resolves.toEqual([
      'c_b',
      'c_d',
      'c_c',
      'c_d'
    ]);
    await expect(page.getByRole('dialog').count()).resolves.toBe(1);
    // From the dialog's own Close button too, which the dialog's Tab trap would otherwise take.
    await page.locator('.modal [aria-label="Close"]').focus();
    await page.keyboard.press('Control+Shift+Tab');
    await expect.poll(() => row('c_b').getAttribute('aria-current')).toBe('true');
  });
  it('tells a family’s branches apart by their own requests and designs, and compares a family from any of its rows (#5433)', async () => {
    const lineage = (rootId: string, parentId: string, parentTitle: string) => ({
      rootId,
      parentId,
      parentTitle,
      throughMessageId: 'm_1',
      turnNumber: 1,
      ancestorIds: []
    });
    const row0 = (id: string, title: string, prompts: string[], i: number) => ({
      id,
      title,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: new Date(Date.UTC(2026, 11, 8, 12) - i * 60_000).toISOString(),
      prompts,
      replies: [],
      changes: []
    });
    const design = {
      colors: [{ id: 'primary', value: '#0a6e8a', changed: true }],
      fonts: ['Georgia'],
      counts: { color: 2, typography: 1, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 }
    };
    // Three branches of “Bakery”, each holding the request it was forked after; another family; one on its own.
    const list = [
      row0('c_a', 'Bakery', ['Make a bakery site'], 0),
      {
        ...row0('c_b', 'Bakery', ['Make a bakery site', 'Try a coastal palette'], 1),
        inherited: 1,
        lineage: lineage('c_a', 'c_a', 'Bakery'),
        design
      },
      {
        ...row0('c_c', 'Bakery', ['Make a bakery site', 'Go darker', 'Bigger type'], 2),
        inherited: 1,
        lineage: lineage('c_a', 'c_a', 'Bakery')
      },
      { ...row0('c_e', 'Bakery', ['Make a bakery site'], 3), inherited: 1, lineage: lineage('c_a', 'c_a', 'Bakery') },
      row0('c_x', 'Florist', ['Make a florist site'], 4),
      { ...row0('c_y', 'Florist', ['Make a florist site', 'Softer'], 5), inherited: 1, lineage: lineage('c_x', 'c_x', 'Florist') },
      row0('c_s', 'Solo', ['Just one'], 6),
      // A fork whose parent was deleted, alone in its family: nothing to compare, but a design of its own.
      {
        ...row0('c_l', 'Leftover', ['Old plan', 'Kept going'], 7),
        inherited: 1,
        lineage: { ...lineage('c_gone', 'c_gone', 'Old plan'), parentDeleted: true }
      }
    ];
    await open(EMPTY, {}, list);
    // Each branch shows the first request it was asked after it was forked, never the one it took from its parent.
    await expect(row('c_b').getByTestId('conversation-own-prompt').textContent()).resolves.toBe('Try a coastal palette');
    await expect(row('c_c').getByTestId('conversation-own-prompt').textContent()).resolves.toBe('Go darker');
    // A fork with nothing asked in it yet says so, and counts only its own requests.
    await expect(row('c_e').getByTestId('conversation-own-prompt').textContent()).resolves.toBe('No requests since it was forked');
    await expect(row('c_e').locator('.conversation-meta').textContent()).resolves.toContain('0 requests since the fork');
    await expect(row('c_c').locator('.conversation-meta').textContent()).resolves.toContain('2 requests since the fork');
    // A conversation never forked shows its first request and every request, as before.
    await expect(row('c_a').locator('.conversation-prompt').textContent()).resolves.toBe('Make a bakery site');
    await expect(row('c_s').locator('.conversation-meta').textContent()).resolves.toContain('1 request,');
    // Its design at a glance since the fork, its breakdown for a screen reader, as the switcher has it.
    await expect(row('c_b').locator('.branch-swatch').count()).resolves.toBe(1);
    await expect(row('c_b').locator('.branch-summary').textContent()).resolves.toBe('3 changes');
    await expect(row('c_b').locator('.branch-design .sr-only').textContent()).resolves.toBe(
      '2 colors changed, 1 type change. 1 font: Georgia'
    );
    await expect(row('c_c').locator('.branch-design').count()).resolves.toBe(0);
    // What opening a branch does to the canvas is said before it is done, and describes the Open of every row of a
    // family with branches; never of one on its own.
    const note = page.getByTestId('conversation-canvas-note');
    await expect(note.textContent()).resolves.toContain('puts its design on the canvas');
    const noteId = await note.getAttribute('id');
    await expect(page.getByRole('button', { name: 'Open “Bakery”' }).first().getAttribute('aria-describedby')).resolves.toContain(noteId);
    await expect(page.getByRole('button', { name: 'Open “Solo”' }).getAttribute('aria-describedby')).resolves.not.toContain(noteId);
    await expect(page.getByRole('button', { name: 'Open “Leftover”' }).getAttribute('aria-describedby')).resolves.toContain(noteId);
    // Compare on every row of a family with branches, and on none other.
    await expect(row('c_s').locator('[data-col="compare"]').count()).resolves.toBe(0);
    await expect(row('c_l').locator('[data-col="compare"]').count()).resolves.toBe(0);
    for (const id of ['c_a', 'c_b', 'c_c', 'c_e', 'c_x', 'c_y'])
      await expect(row(id).locator('[data-col="compare"]').count()).resolves.toBe(1);
    // After Open on the keyboard's way along the row.
    await row('c_b').locator('[data-col="open"]').focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.evaluate<string | null>("document.activeElement?.getAttribute('data-col') ?? null")).resolves.toBe('compare');
    // The list's one Tab stop moves with it.
    await expect(row('c_b').locator('[data-col="compare"]').getAttribute('tabindex')).resolves.toBe('0');
    await expect(row('c_b').locator('[data-col="open"]').getAttribute('tabindex')).resolves.toBe('-1');

    // Search still reads the whole transcript: the request every branch took from its parent finds them all.
    await page.getByRole('searchbox', { name: 'Find a conversation' }).fill('make a bakery');
    await expect.poll(async () => (await listed()).flatMap((g) => g.rows)).toEqual(['c_a', 'c_b', 'c_c', 'c_e']);
    // Where it was found is shown: the request a branch took from its parent, not a title.
    await expect(row('c_e').getByTestId('conversation-match').textContent()).resolves.toBe('Make a bakery site');
    // A narrowed list keeps Compare on a branch whose family is partly hidden.
    await page.getByRole('searchbox', { name: 'Find a conversation' }).fill('coastal');
    await expect.poll(async () => (await listed()).flatMap((g) => g.rows)).toEqual(['c_b']);
    // The family on screen (Thread a's) is compared as main shows it, a sibling main went on to included: nothing is
    // opened, so nothing goes on the canvas.
    await page.evaluate("window.mainShows = 'c_e'");
    await row('c_b').locator('[data-col="compare"]').click();
    const compared = () => page.evaluate(() => (globalThis as unknown as { compared: string[] }).compared);
    await expect.poll(compared).toEqual(['c_e']);
    const opened = () => page.evaluate("window.calls.filter((c) => c[0] === 'ai.openConversation').map((c) => c[1][0])");
    await expect(opened()).resolves.toEqual([]);
    // A read of what main shows that fails says so and compares nothing, never opening the branch instead.
    await page.evaluate("window.mainShows = 'fail'");
    await row('c_b').locator('[data-col="compare"]').click();
    await expect(page.getByText('“Bakery” couldn’t be compared. The project is closing.').waitFor()).resolves.toBeUndefined();
    await expect(compared()).resolves.toEqual(['c_e']);
    await expect(opened()).resolves.toEqual([]);
    await page.evaluate("window.mainShows = ''");
    // Another family's conversation is opened first, as Open would, then compared.
    await page.getByRole('searchbox', { name: 'Find a conversation' }).fill('');
    await row('c_y').locator('[data-col="compare"]').click();
    await expect.poll(compared).toEqual(['c_e', 'c_y']);
    await expect(opened()).resolves.toEqual(['c_y']);
    await context.close();

    // A Ctrl+Tab still on its way when Compare is pressed gives way to it: the family on screen is compared, and the
    // conversation Ctrl+Tab asked for never shows over it.
    await open(EMPTY, {}, list);
    await page.evaluate("window.holdOpen = 'c_b'");
    await page.getByRole('searchbox', { name: 'Find a conversation' }).focus();
    await page.keyboard.press('Control+Tab');
    await expect.poll(opened).toEqual(['c_b']);
    await row('c_c').locator('[data-col="compare"]').click();
    await expect.poll(compared).toEqual(['c_a']);
    await page.evaluate('window.release()');
    await expect.poll(() => page.evaluate("window.calls.filter((c) => c[0] === 'ai.openConversation').length")).toBe(1);
    await page.waitForTimeout(100);
    await expect(page.evaluate(() => (globalThis as unknown as { switched: string[] }).switched)).resolves.toEqual([]);
    await context.close();

    // A fork left alone in its family has nothing to compare, yet opening it still puts its design on the canvas.
    await open(EMPTY, {}, [list[6], list[7]]);
    await expect(page.getByTestId('conversation-canvas-note').count()).resolves.toBe(1);
    await expect(page.locator('[data-col="compare"]').count()).resolves.toBe(0);
  });
});
