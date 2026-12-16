/**
 * The Content view for a guest in another computer's live session (#2187), in a real browser: a collaborator and a
 * copy editor write entries and add drafts, but publishing, dates, addresses, imports and the collection itself stay
 * with the host, and a copy editor writes only words.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { AssetRecord, ProjectState } from '@shared/types';
import { placeAtPath } from '@shared/noteHandoff';
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://remote-guest-posts.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostsPanel } from ${renderer('panels/PostsPanel')};`,
  `import { PostWriter } from ${renderer('panels/PostWriter')};`,
  `import { PostInspectorHost } from ${renderer('lib/post-inspector')};`,
  `import { useStore } from ${renderer('store')};`,
  `import { addNote, notePlaceNow } from ${renderer('lib/notes')};`,
  `import { readUnsent } from ${renderer('lib/pending')};`,
  `import { saveOpenPost } from ${renderer('lib/post-draft')};`,
  'Object.assign(window, { __store: useStore, __notes: { addNote, notePlaceNow }, __readUnsent: readUnsent, __saveOpenPost: saveOpenPost });',
  `import { registerPacks } from ${JSON.stringify(resolve('src/catalogue/index'))};`,
  'registerPacks(window.__packs);',
  'const role = window.__role;',
  // Admitted as `role` to the host's project, shown under its remote opening; or the project on this computer.
  "const remote = role ? { phase: 'admitted', joinId: 'join-1', role, projectName: 'Acme', participants: [] } : { phase: 'idle', ended: null };",
  // Paused (the host's AI making changes), a guest's project is read-only to it, a copy editor's grant paused with it.
  "const readOnly = role === 'copy-editor' ? { reason: 'You edit words and pictures.', copyOnly: { props: {}, paused: !!window.__paused } } : window.__paused ? { reason: 'The host’s AI is making changes.' } : null;",
  "const snapshot = { state: window.__project, revision: 1, dir: '/acme', workspaceKey: role ? 'remote:join-1' : 'w1', conflicts: [], recentExports: [], savedCopies: [], assetUsage: {}, diagnostics: [], missingAssets: [], history: { canUndo: false, canRedo: false, entries: [] }, readOnly };",
  // The host lets guests leave notes (#770), so a guest is offered one on a post it can only read (#4323).
  "const notes = role ? { notes: [], guestNotes: true, opening: 'remote:join-1' } : null;",
  "flushSync(() => useStore.setState({ screen: 'editor', remote, snapshot, notes, pageId: window.__project.site.homePageId, modal: null, leftTab: 'posts', postView: 'write', contentCollection: 'posts', post: window.__post }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { style: { display: 'flex', alignItems: 'flex-start' } }, h('div', { style: { flex: 1, minWidth: 0 } }, h(PostsPanel), h(PostWriter, { hidden: false })), h('div', { style: { width: '320px', flex: 'none', position: 'sticky', top: 0, height: '100vh', overflow: 'auto' } }, h(PostInspectorHost)))));"
].join('\n');

/** The preload bridge: every call answers nothing, and is recorded (its path and arguments, as JSON) for the test. */
const BRIDGE = `
  window.__calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      try { window.__calls.push({ path, args: JSON.parse(JSON.stringify(args)) }); } catch { window.__calls.push({ path, args: [] }); }
      // An edit the test has the host answer (window.__answer), as the host would.
      if (path === 'project.apply' && window.__answer) return Promise.resolve(window.__answer);
      return any('');
    }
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
        name: 'remote-guest-posts',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Content view did not bundle');
  return {
    script: chunk.code,
    styles: files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n')
  };
}

type Role = 'collaborator' | 'copy-editor' | null;

const asset = (id: string): AssetRecord => ({
  id,
  name: id,
  file: `${id}.png`,
  mime: 'image/png',
  bytes: 1,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});

/** A blog with a category, a published post and a draft. */
function project(): ProjectState {
  let state = createStarterState('blank', 'Acme', false);
  state = { ...state, assets: { ...state.assets, assets: { ...state.assets.assets, pic1: asset('pic1') } } };
  return applyOperations(state, [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.createTerm', collectionId: 'posts', taxonomyId: 'categories', label: 'News' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_live01', title: 'Spring opening', body: 'We open in spring.' },
    { type: 'entry.update', collectionId: 'posts', entryId: 'en_live01', draft: false, publishedAt: '2026-03-01' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft1', title: 'Summer plans' }
  ]).state;
}

describe.skipIf(!browserInstalled)('the Content view for a live session’s guest (#2187)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = project();
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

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

  const load = async (
    role: Role,
    entryId: string,
    paused = false,
    shown: ProjectState = state,
    width = 1280,
    ready = '.post-writer .post-bar-actions'
  ) => {
    page = await (await browser.newContext({ viewport: { width, height: 1000 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(shown)}; window.__packs = ${json(listThemes())}; window.__role = ${json(role)}; window.__post = ${json({ collectionId: 'posts', entryId })}; window.__paused = ${paused};</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator(ready).waitFor();
  };
  const bar = () => page.locator('.post-bar-actions');
  const optionLabels = async () => {
    await page
      .getByRole('button', { name: /options$/ })
      .first()
      .click();
    const labels = await page.locator('[role^="menuitem"]').allInnerTexts();
    await page.keyboard.press('Escape');
    return labels.map((l) => l.split('\n')[0].trim());
  };

  it.each(['collaborator', 'copy-editor'] as const)(
    'lets a %s save a draft and add one, but never publish, import or change the collection',
    async (role) => {
      await load(role, 'en_draft1');
      expect(await bar().getByRole('button', { name: 'Save draft' }).count()).toBe(1);
      expect(
        await bar()
          .getByRole('button', { name: /publish/i })
          .count()
      ).toBe(0);
      expect(await page.getByRole('button', { name: 'New post' }).count()).toBe(1);
      expect(await page.getByRole('button', { name: 'Import posts' }).count()).toBe(0);
      const options = await optionLabels();
      expect(options).toContain('Show full titles');
      for (const gone of ['Collection settings…', 'Edit entry layout', 'Add a collection…']) expect(options, gone).not.toContain(gone);
    }
  );

  /** What a guest is offered of a post it can only read: no field, picture, text or saving, and Preview to leave a note. */
  const readsOnly = async () => {
    expect(await bar().getByRole('button', { name: 'Save draft' }).count()).toBe(0);
    expect(await bar().getByRole('button', { name: 'Move to drafts' }).count()).toBe(0);
    for (const label of ['Publication date', 'Address', 'Byline', 'Excerpt'])
      expect(await page.getByLabel(label).isDisabled(), label).toBe(true);
    expect(await page.locator('button', { hasText: 'Choose image…' }).first().isDisabled()).toBe(true);
    expect(await page.locator('.post-writer .post-body').getAttribute('contenteditable')).toBe('false');
    expect(await page.locator('.post-save-state').innerText()).toBe('Read-only');
    expect(await page.getByTestId('post-host-published').innerText()).toBe(
      'Read-only: this post is out of drafts, so only the host can change it. Preview it in the site and leave a note on it to suggest a change.'
    );
    expect(
      await bar()
        .getByRole('button', { name: /Preview/ })
        .isEnabled()
    ).toBe(true);
  };

  it.each(['collaborator', 'copy-editor'] as const)(
    'shows a %s a published post to read, and Preview to leave a note on it, leaving every change to the host (#4323)',
    async (role) => {
      await load(role, 'en_live01');
      await readsOnly();
    }
  );

  /** What the guest's own page holds: the editor's store, the notes and the writer's helpers it was given. */
  type Win = {
    __store: { getState: () => { snapshot: object; postView: string }; setState: (p: object) => void };
    __notes: {
      addNote: (text: string) => Promise<boolean>;
      notePlaceNow: () => unknown;
    };
    __readUnsent: () => Array<{ key?: string; label: string; text: string }>;
    __saveOpenPost: () => Promise<boolean>;
    __calls: Array<{ path: string; args: unknown[] }>;
  };
  /** The host's project as the guest's editor is told it, with whatever else changes on the guest's side with it. */
  const hostSends = (s: ProjectState, also: object = {}) =>
    page.evaluate(
      ([next, more]) => {
        const store = (globalThis as unknown as Win).__store;
        store.setState({ ...more, snapshot: { ...store.getState().snapshot, state: next, revision: 2 } });
      },
      [s, also] as const
    );
  const publish = (entryId: string) =>
    applyOperations(state, [{ type: 'entry.update', collectionId: 'posts', entryId, draft: false, publishedAt: '2026-06-01' }]).state;

  it('offers text on its way to the host once, though the post is renamed before it lands', async () => {
    await load('collaborator', 'en_draft1');
    // The host never answers, so the save stays on its way.
    await page.evaluate(() => {
      (globalThis as unknown as { __answer: object }).__answer = new Promise(() => {});
    });
    await page.locator('.post-writer .post-body').click();
    await page.keyboard.type('Late words.');
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as Win).__calls.filter((c) => c.path === 'project.apply').length), {
        timeout: 15_000
      })
      .toBeGreaterThan(0);
    await hostSends(
      applyOperations(state, [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_draft1', title: 'Autumn plans' }]).state
    );
    await expect.poll(() => page.locator('.post-title-input').inputValue()).toBe('Autumn plans');
    const unsent = await page.evaluate(() => (globalThis as unknown as Win).__readUnsent());
    expect(unsent).toEqual([expect.objectContaining({ label: 'Edit post text (Summer plans)' })]);
  });

  it('locks a draft a guest is writing once the host publishes it (#4323)', async () => {
    await load('collaborator', 'en_draft1');
    expect(await page.getByLabel('Byline').isDisabled()).toBe(false);
    expect(await page.getByTestId('post-host-published').count()).toBe(0);
    await hostSends(publish('en_draft1'));
    await page.getByTestId('post-host-published').waitFor();
    await readsOnly();
  });

  it('keeps Preview open to a guest whose unsaved text the host’s publish left behind, for a note on the post (#4323)', async () => {
    await load('collaborator', 'en_draft1');
    // A save that goes before the host's publish arrives is refused, as the host refuses it once it has published.
    await page.evaluate(() => {
      (globalThis as unknown as { __answer: object }).__answer = {
        ok: false,
        revision: 2,
        error: { code: 'PERMISSION_DENIED', message: 'Only the host can change a published entry.', recoverable: false }
      };
    });
    await page.locator('.post-writer .post-body').click();
    await page.keyboard.type('Late words.');
    // Its save goes, and the host, which has published the post meanwhile, refuses it; then the post comes published.
    await expect
      .poll(() => page.evaluate(() => (globalThis as unknown as Win).__calls.filter((c) => c.path === 'project.apply').length), {
        timeout: 15_000
      })
      .toBeGreaterThan(0);
    await hostSends(publish('en_draft1'), { workspace: 'posts' });
    await page.getByTestId('post-host-published').waitFor();
    // What was typed is still in the writer to copy, and nothing offers to save it again.
    expect(await page.locator('.post-writer .post-body').innerText()).toContain('Late words.');
    expect(await page.getByRole('button', { name: 'Try again' }).count()).toBe(0);
    // A host ending the session now offers it back to copy (#1462), as the post's text, once.
    const unsent = await page.evaluate(() => (globalThis as unknown as Win).__readUnsent());
    expect(unsent.filter((u) => u.label === 'Edit post text (Summer plans)')).toEqual([
      { label: 'Edit post text (Summer plans)', text: expect.stringContaining('Late words.') }
    ]);
    const preview = bar().getByRole('button', { name: /Preview/ });
    expect(await preview.isEnabled()).toBe(true);
    await preview.click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as Win).__store.getState().postView)).toBe('preview');
  });

  it.each(['collaborator', 'copy-editor'] as const)(
    'lets a %s write names into a draft’s byline, never crediting, removing or reordering the site’s authors (#4331)',
    async (role) => {
      const credited = applyOperations(state, [
        { type: 'author.create', authorId: 'au_ana1', name: 'Ana Ruiz' },
        { type: 'author.create', authorId: 'au_sam1', name: 'Sam Lee' },
        { type: 'collection.update', collectionId: 'posts', defaultAuthorId: 'au_ana1' },
        {
          type: 'entry.update',
          collectionId: 'posts',
          entryId: 'en_draft1',
          authors: [{ authorId: 'au_ana1' }, { authorId: 'au_sam1' }, { credit: 'Guest Writer' }]
        }
      ]).state;
      await load(role, 'en_draft1', false, credited);
      await page.locator('.post-details:not(.post-seo, .post-translations) .section-head').click();
      const byline = page.getByRole('combobox', { name: 'Byline' });
      expect(await byline.isDisabled()).toBe(false);
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      // The site's authors stay where the host put them; the name written out moves round them, or goes.
      expect(await button('Remove Ana Ruiz from the byline').isDisabled()).toBe(true);
      expect(await button('Remove Sam Lee from the byline').isDisabled()).toBe(true);
      expect(await button('Move Ana Ruiz later').isDisabled()).toBe(true);
      expect(await button('Move Sam Lee later').isDisabled()).toBe(false);
      expect(await button('Remove Guest Writer from the byline').isDisabled()).toBe(false);
      expect(await page.getByRole('button', { name: 'Clear byline' }).isDisabled()).toBe(true);
      // Who new posts are credited to is the host's to choose.
      expect(await page.getByRole('switch', { name: 'Use for new posts in this collection' }).count()).toBe(0);
      // The directory is offered neither to credit nor to add to: a name typed is written out for this post.
      await byline.fill('Ana');
      expect(await page.locator('.post-byline [role="option"]').allInnerTexts()).toEqual(['Credit “Ana” on this post only']);
      await byline.fill('Pat Doe');
      await byline.press('Enter');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (globalThis as unknown as Win).__calls
                .filter((c) => c.path === 'project.apply')
                .map((c) => (c.args[0] as { operations: Array<{ authors?: unknown }> }).operations.map((o) => o.authors))
                .at(-1) ?? null
          )
        )
        .toEqual([[{ authorId: 'au_ana1' }, { authorId: 'au_sam1' }, { credit: 'Guest Writer' }, { credit: 'Pat Doe' }]]);
    }
  );

  it('never keeps a guest on a post the host published under text a field could not save (#4323)', async () => {
    await load('collaborator', 'en_draft1');
    await page.locator('.post-details:not(.post-seo, .post-translations) .section-head').click();
    const excerpt = page.getByLabel('Excerpt');
    await excerpt.fill('x'.repeat(321));
    await excerpt.press('Tab');
    await expect.poll(() => excerpt.getAttribute('aria-invalid')).toBe('true');
    // Still a draft, the text is the guest's to shorten first: nothing else opens over it.
    expect(await page.evaluate(() => (globalThis as unknown as Win).__saveOpenPost())).toBe(false);
    await hostSends(publish('en_draft1'));
    await page.getByTestId('post-host-published').waitFor();
    expect(await excerpt.isDisabled()).toBe(true);
    // Published, nothing of it saves here: the guest can go on to another post, the field offering its text to copy.
    expect(await page.evaluate(() => (globalThis as unknown as Win).__saveOpenPost())).toBe(true);
  });

  it('pins a guest’s note to the published post it previews, by its address, which the host finds it at (#4323)', async () => {
    await load('collaborator', 'en_live01');
    await hostSends(state, { workspace: 'posts', postView: 'preview', mode: 'preview', postPreviewAt: null });
    const place = (await page.evaluate(() => (globalThis as unknown as Win).__notes.notePlaceNow())) as {
      previewPath: string;
      collectionId: string;
      entryId: string;
    };
    expect(place).toMatchObject({ collectionId: 'posts', entryId: 'en_live01', target: null });
    expect(placeAtPath(state, place.previewPath)).toEqual({ collectionId: 'posts', entryId: 'en_live01', target: null });
    await page.evaluate(() => void (globalThis as unknown as Win).__notes.addNote('Say when it opens.').catch(() => undefined));
    const sent = await page.evaluate(() => (globalThis as unknown as Win).__calls.filter((c) => c.path === 'notes.add'));
    expect(sent).toEqual([
      {
        path: 'notes.add',
        args: [
          'remote:join-1',
          { text: 'Say when it opens.', previewPath: place.previewPath, target: null, viewportWidth: expect.any(Number) }
        ]
      }
    ]);
  });

  it('leaves the featured image to a collaborator and the host, never a copy editor', async () => {
    // The featured image's picker comes before the sharing image's.
    const picker = () => page.locator('button', { hasText: 'Choose image…' }).first();
    await load('collaborator', 'en_draft1');
    expect(await picker().isDisabled()).toBe(false);
    await page.context().close();
    await load('copy-editor', 'en_draft1');
    expect(await picker().isDisabled()).toBe(true);
  });

  it('files a guest’s entry under the categories there are, but adds none', async () => {
    await load('collaborator', 'en_draft1');
    const terms = page.locator('.post-fields .post-terms[data-taxonomy="categories"]');
    await page.locator('.post-details:not(.post-seo, .post-translations) .section-head').click();
    await terms.locator('.post-terms-choose').click();
    await terms.locator('.post-terms-add input').fill('Events');
    expect(await terms.locator('.post-terms-add-btn').isDisabled()).toBe(true);
    expect(await terms.locator('.post-terms-hint').textContent()).toBe('No category is called “Events”. Only the host can add one.');
  });

  it('offers a copy editor the first post of an empty blog', async () => {
    const empty = applyOperations(createStarterState('blank', 'Acme', false), [{ type: 'collection.create', collectionId: 'posts' }]).state;
    await load('copy-editor', 'en_none01', false, empty, 1280, '.post-writer .entry-list-empty');
    // The main pane's empty list offers it, and the sidebar keeps a quiet status rather than offering it again (#5230).
    expect(await page.locator('.posts-empty').count()).toBe(0);
    expect(await page.locator('.posts-panel .posts-note').innerText()).toBe('No posts yet.');
    expect(await page.locator('.post-writer .entry-list-empty').innerText()).toContain('No posts yet');
    expect(await page.locator('.post-writer .entry-list-empty').getByRole('button', { name: 'Write the first post' }).count()).toBe(1);
  });

  it.each(['collaborator', 'copy-editor'] as const)('locks the writer and adds no draft while a %s’s editing is paused', async (role) => {
    await load(role, 'en_draft1', true);
    expect(await bar().getByRole('button', { name: 'Save draft' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'New post' }).count()).toBe(0);
    expect(await page.getByLabel('Byline').isDisabled()).toBe(true);
    expect(await page.locator('button', { hasText: 'Choose image…' }).first().isDisabled()).toBe(true);
    // Not mistaken for a synced entry.
    expect(await page.locator('.post-save-state').innerText()).toBe('Read-only');
    expect(await page.locator('.post-readonly').count()).toBe(0);
  });

  // The publish button carries the entry's noun (#2782), which a person types: up to 80 characters.
  it('wraps the publish button inside the bar for an entry with a long noun', async () => {
    const long = structuredClone(state);
    long.collections.posts.settings.singularName = 'Wwwwwwwwww '.repeat(4) + 'W'.repeat(36);
    await load(null, 'en_draft1', false, long, 700);
    const button = (await bar().locator('.btn-primary').boundingBox())!;
    const around = (await page.locator('.post-writer .post-bar').boundingBox())!;
    expect(button.x).toBeGreaterThanOrEqual(around.x);
    expect(button.x + button.width).toBeLessThanOrEqual(around.x + around.width);
    expect(button.y + button.height).toBeLessThanOrEqual(around.y + around.height);
    // Taller for its extra lines, so none of the label is cut off.
    const fits = await bar()
      .locator('.btn-primary')
      .evaluate((el) => {
        const b = el as unknown as Record<'scrollWidth' | 'scrollHeight' | 'clientWidth' | 'clientHeight', number>;
        return b.scrollHeight <= b.clientHeight && b.scrollWidth <= b.clientWidth;
      });
    expect(fits).toBe(true);
  });

  it.each([null, 'collaborator'] as const)('draws every button of the writer’s bar at one height (#3389), for %s', async (role) => {
    await load(role, 'en_draft1');
    // Preview, the way to publish or save, and More (Focus writing sits with the writing modes, #5916).
    expect(await controlHeights(bar())).toEqual([26, 26, 26]);
    // A label too long for its line wraps, and the buttons beside it grow with it.
    await page.addStyleTag({ content: '.post-bar-actions .btn:not(.post-preview-btn) { width: 48px; white-space: normal; }' });
    const wrapped = await controlHeights(bar());
    expect(Math.max(...wrapped)).toBeGreaterThan(26);
    expect(new Set(wrapped)).toEqual(new Set([wrapped[0]]));
  });

  it('offers the host everything as before', async () => {
    await load(null, 'en_draft1');
    expect(
      await bar()
        .getByRole('button', { name: /publish/i })
        .count()
    ).toBe(1);
    expect(await page.getByLabel('Publication date').isDisabled()).toBe(false);
    expect(await optionLabels()).toContain('Collection settings…');
  });
});
