/**
 * Live writing (#5505): the post written on its own page, in the writer's frame, through the page's inline editor. The
 * real writer and store run in a real browser; the page in the frame is a stand-in at another origin that speaks the
 * bridge as the preview runtime does (a press, a typing report, the edit handed back), so what the writer does with
 * it is what is checked: one draft for Write and Live, saved through the writer's own save, with Undo taking back
 * what Live typed.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { entryRoute } from '@shared/collections';
import { linkableIndexes } from '@shared/archives';
import { listThemes } from '@catalogue/index';
import { createStarterState } from '@catalogue/starters';
import { liveFieldNodes } from '../../src/renderer/src/lib/post-live';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://post-live-writing.test';
/** The preview server's origin: the frame's page is served from here. */
const LIVE = 'http://live-page.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { PostWriter } from ${src('renderer/src/panels/PostWriter')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { PostInspectorHost } from ${src('renderer/src/lib/post-inspector')};`,
  `import { flushOpenPost, runWriterHistory } from ${src('renderer/src/lib/post-draft')};`,
  `import { hasDraft, readUnsent } from ${src('renderer/src/lib/pending')};`,
  `import { applyOperations } from ${src('pipeline/apply')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'const history = (entries) => ({ canUndo: entries.some((e) => e.applied), canRedo: entries.some((e) => !e.applied), entries });',
  'const entry = (id, applied = true) => ({ id, label: "Edit " + id, applied });',
  'window.mount = (state) => {',
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', runtime: { state: 'ready', url: " + JSON.stringify(LIVE + '/') + ' },',
  "    snapshot: { workspaceKey: 'w', dir: '/project', state, assetUsage: {}, missingAssets: [], revision: 3, history: history([entry('h1')]), readOnly: null }, pageId: state.site.homePageId,",
  "    leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_one' }, postView: 'write'",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h('div', { id: 'writer' }, h(PostWriter, { hidden: false }))));",
  '};',
  // The Inspector, where the entry's details are drawn (#5309), beside the writer.
  "window.mountInspector = () => flushSync(() => createRoot(document.getElementById('inspector')).render(h(PostInspectorHost)));",
  'const land = (ops) => {',
  '  const s = useStore.getState().snapshot;',
  '  const r = applyOperations(s.state, ops);',
  '  const revision = s.revision + 1;',
  "  useStore.setState({ snapshot: { ...s, state: r.state, revision, history: history([...s.history.entries.filter((e) => e.applied), entry('h' + revision)]) } });",
  '  return { revision, results: r.results };',
  '};',
  // Each change sent to be saved: its operations, as they were sent.
  'window.sent = [];',
  'window.edit = async (batch) => {',
  '  window.sent.push(batch.operations);',
  '  await new Promise((r) => setTimeout(r, 20));',
  '  const s = useStore.getState().snapshot;',
  "  if (batch.expectedRevision !== undefined && batch.expectedRevision !== s.revision) return { ok: false, revision: s.revision, error: { code: 'STALE_REVISION', message: 'Stale' } };",
  '  const { revision, results } = land(batch.operations);',
  "  return { ok: true, revision, results, entryId: 'h' + revision };",
  '};',
  'window.undos = 0;',
  'window.so = {',
  '  snapshot: () => useStore.getState().snapshot,',
  '  set: (patch) => flushSync(() => useStore.setState(patch)),',
  '  dock: () => useStore.getState().dockOpen,',
  '  revision: () => useStore.getState().snapshot.revision,',
  '  entry: () => useStore.getState().snapshot.state.collections.posts.entries.en_one,',
  "  body: () => (useStore.getState().snapshot.state.collections.posts.entries.en_one.body ?? []).map((b) => (b.spans ?? []).map((x) => x.text).join('')).join('\\n'),",
  "  drafted: () => hasDraft('post-text:en_one'),",
  // What a live session the host ends would offer back.
  '  unsent: () => readUnsent(),',
  // A save the app asks of the open writer (Save, leaving the project).
  '  flush: () => void flushOpenPost(),',
  '  press: (action) => runWriterHistory(action),',
  '  undos: () => window.undos,',
  '  sent: () => window.sent,',
  // What the writer said in toasts (the toast list is not mounted here).
  '  toasts: () => useStore.getState().toasts.map((t) => t.text),',
  // The words a toast offers to copy.
  '  copies: () => useStore.getState().toasts.flatMap((t) => (t.action?.copies ? [t.action.copies.text] : [])),',
  // The post's text saved somewhere else (a collaborator, the AI) while it is written.
  "  elsewhere: (text) => land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', body: [{ type: 'p', spans: [{ text }] }] }]),",
  "  retitle: (title) => land([{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', title }]),",
  // Another change to the project, made somewhere else.
  '  land: (ops) => land(ops),',
  // A Find and Replace match in the post's text, to show.
  "  reveal: (words) => useStore.setState({ postReveal: { entryId: 'en_one', seq: (useStore.getState().postReveal?.seq ?? 0) + 1, text: { block: 0, start: 4, end: 4 + words.length, words } } }),",
  // Show in Assets: a picture of the post's, which stays asked for after it flashes.
  "  revealPicture: () => useStore.setState({ postReveal: { entryId: 'en_one', seq: Date.now(), picture: 1 } })",
  '};'
].join('\n');

/** The preload bridge: edits go through `edit` above; an Undo is counted and answered. */
const BRIDGE = `
  // Whether the preview serves the post at its new address, and the addresses it was asked about.
  window.served = true;
  window.asked = [];
  const answers = {
    'project.apply': (batch) => window.edit(batch),
    'project.undo': () => (window.undos++, Promise.resolve({ ok: true, revision: window.so.revision() })),
    'project.snapshot': () => Promise.resolve(window.so.snapshot()),
    'project.revision': () => Promise.resolve(window.so.revision()),
    'project.previewRouteReady': (route) => (window.asked.push(route), Promise.resolve(Array.isArray(window.served) ? window.served.includes(route) : window.served))
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (answers[path] ? answers[path](...args) : path === 'on' ? () => {} : Promise.resolve(undefined))
  });
  window.builder = any('');
`;

/**
 * The post's page, as the preview runtime speaks for it: ready as it loads, a press on one of the layout's elements,
 * typing reported as it goes, and the edit handed back as it ends or as the editor asks for it. Every message the
 * editor sends is recorded.
 */
const FRAME = `
  const session = window.name;
  // Each document its own, as the bridge names them.
  const doc = 'd' + Math.random().toString(36).slice(2) + '.0';
  let revision = 0;
  const send = (type, payload = {}) =>
    parent.postMessage({ protocolVersion: 1, sessionId: session, navigationId: doc, revision, type, payload }, '*');
  window.got = [];
  window.restored = [];
  window.editing = null;
  let typed = null;
  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.sessionId !== session) return;
    window.got.push(m.type);
    if (m.type === 'reloadAnswer') (window.answers ??= []).push(m.payload.keep);
    if (m.type === 'beginTextEdit') {
      window.editing = m.payload;
      typed = null;
      send('textEditStarted', {
        desc: m.payload.desc,
        editId: m.payload.editId,
        ...(m.payload.report ? { shown: showing()[m.payload.desc.node] } : {})
      });
    }
    // A page that never hands the edit back (it went somewhere with no bridge): deaf.
    if (m.type === 'commitTextEdit' && !window.deaf) window.fake.end();
    if (m.type === 'restoreText') window.restored.push(m.payload.editId);
  });
  // What each element shows, kept through a reload of the page (as a page loaded again shows the project as it is).
  const showing = () => JSON.parse(sessionStorage.getItem('showing') || '{}');
  window.fake = {
    show: (node, value) => sessionStorage.setItem('showing', JSON.stringify({ ...showing(), [node]: value })),
    press: (ctx, node) => send('select', { chain: [{ ctx, node, items: '' }], pointer: true, hit: '1' }),
    // Typing in the text: the page's copy of what it holds now.
    type: (rich) => {
      typed = { rich };
      send('textDraft', { desc: window.editing.desc, editId: window.editing.editId, rich });
    },
    // Typing in a line of words.
    words: (text) => (typed = { text }),
    end: () => {
      const o = window.editing;
      if (!o) return;
      window.editing = null;
      send(typed ? 'textCommit' : 'textCancel', { desc: o.desc, editId: o.editId, ...(typed ?? {}) });
    },
    escape: () => {
      const o = window.editing;
      window.editing = null;
      send('textCancel', { desc: o.desc, editId: o.editId });
    },
    applied: (r) => {
      revision = r;
      send('revisionApplied', { revision: r });
    },
    // Typed back to the text as it began.
    typeBack: () => {
      typed = null;
      send('textDraft', { desc: window.editing.desc, editId: window.editing.editId, unchanged: true });
    },
    // The page loaded anew under the edit (a build mended), or the site's own code took it to another page.
    reload: () => {
      window.editing = null;
      send('ready', { path: location.pathname });
    },
    navigated: (path) => send('navigated', { path }),
    // The preview server asked the page to load again.
    held: () => send('reloadHeld', { path: location.pathname }),
    // The site's own code stepped with the History API.
    history: (address) => send('history', { address, key: null, back: null, forward: null }),
    // A line of words reported as it is typed.
    checkpoint: (text) => {
      typed = { text };
      send('textDraft', { desc: window.editing.desc, editId: window.editing.editId, text });
    }
  };
  send('ready', { path: location.pathname });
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
        name: 'post-live-writing',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The writer did not bundle');
  return chunk.code;
}

/**
 * A blog with Post 1 open, a line of text in it, its page made from the theme's article layout, which also shows three
 * fields of the collection's own (#6932): words, rich text and a picture.
 */
function site(): ProjectState {
  const s = structuredClone(
    run(
      createStarterState('business', 'Riverside Studio', false),
      { type: 'collection.create', collectionId: 'posts' },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_one',
        title: 'Post 1',
        publishedAt: '2027-03-02',
        body: [{ type: 'p', spans: [{ text: 'The first post.' }] }]
      }
    )
  );
  const settings = s.collections.posts.settings;
  settings.fields = {
    ...settings.fields,
    scope: { type: 'string', label: 'Scope' },
    story: { type: 'richtext', label: 'Story' },
    photo: { type: 'image', label: 'Photo' }
  } as unknown as typeof settings.fields;
  const template = settings.template!;
  for (const [id, node] of Object.entries(OWN_FIELD_NODES)) {
    template.nodes[id] = node as never;
    template.rootIds.push(id);
  }
  return s;
}

/** The layout's elements showing the collection's own fields, by node ID. */
const OWN_FIELD_NODES = {
  'own-scope': { id: 'own-scope', kind: 'text', tag: 'p', text: { $entry: 'field.scope' } },
  'own-story': { id: 'own-story', kind: 'text', tag: 'div', rich: true, text: { $entry: 'field.story' } },
  'own-photo': { id: 'own-photo', kind: 'image', image: { $entry: 'field.photo' } }
};

const para = (text: string) => [{ tag: 'p', children: [text] }];

describe.skipIf(!browserInstalled)('Live writing in the post’s own layout (#5505)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const start = site();
  const nodes = [...liveFieldNodes(start.collections.posts)];
  const nodeOf = (field: string) => nodes.find(([, f]) => f === field)![0];
  const ctx = 'template:posts';
  const route = entryRoute(start.collections.posts, start.collections.posts.entries.en_one)!;

  const so = <R = unknown>(name: string, arg?: unknown): Promise<R> =>
    page.evaluate(([name, arg]) => (globalThis as unknown as { so: Record<string, (a: unknown) => unknown> }).so[name](arg), [
      name,
      arg
    ] as const) as Promise<R>;
  const live = (): Frame => {
    const f = page.frames().find((x) => x.url().startsWith(LIVE));
    if (!f) throw new Error('No Live frame');
    return f;
  };
  const fake = (name: string, ...args: unknown[]) =>
    live().evaluate(([name, args]) => (globalThis as unknown as { fake: Record<string, (...a: unknown[]) => void> }).fake[name](...args), [
      name,
      args
    ] as const);
  /** Live writing in the post's writing modes (#5916): checked, the post is written on its page; Write, in the writer. */
  const toggle = () => page.getByRole('radio', { name: 'Live writing', exact: true });
  const writeChoice = () => page.getByRole('radio', { name: 'Write', exact: true });
  const frameGot = () => live().evaluate(() => (globalThis as unknown as { got: string[] }).got);
  const opened = () => live().evaluate(() => (globalThis as unknown as { editing: unknown }).editing);
  /** The body texts sent to be saved, in order. */
  const bodiesSent = async () =>
    (await so<Array<Array<{ body?: Array<{ spans?: Array<{ text: string }> }> }>>>('sent'))
      .flat()
      .filter((o) => o.body)
      .map((o) => o.body!.map((b) => (b.spans ?? []).map((x) => x.text).join('')).join('|'));

  async function mount() {
    await page.evaluate((state) => (globalThis as unknown as { mount(s: unknown): void }).mount(state), start as unknown);
  }
  /** The writer in Live, its frame ready. */
  async function goLive() {
    await toggle().click();
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(LIVE))).toBe(true);
    await expect.poll(async () => (await frameGot()).includes('mode')).toBe(true);
    // The page shows the post as the project has it.
    await fake('show', nodeOf('title'), 'Post 1');
    await fake('show', nodeOf('body'), para('The first post.'));
  }
  /** An edit begun on the post's text in the frame. */
  async function pressText() {
    await fake('press', ctx, nodeOf('body'));
    await expect.poll(opened).not.toBeNull();
  }

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${LIVE}/**`, (r) =>
      r.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><meta charset="utf-8"><body><script>${FRAME}</script>` })
    );
    await page.route(`${SITE}/**`, (r) =>
      new URL(r.request().url()).pathname === '/app.js'
        ? r.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : r.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><div id="inspector"></div><script>${BRIDGE}window.__packs = ${JSON.stringify(listThemes()).replace(/</g, '\\u003c')};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await mount();
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('offers Live beside Preview in site, shows the post’s own page there, and Write again when Write is chosen', async () => {
    await expect.poll(() => toggle().getAttribute('aria-checked')).toBe('false');
    expect(await page.getByRole('button', { name: /Preview in site/ }).count()).toBe(1);
    await goLive();
    expect(new URL(live().url()).pathname).toBe(route);
    // Write's page is put away, the formatting toolbar with it.
    expect(await page.locator('#writer .post-scroll').isHidden()).toBe(true);
    expect(await toggle().getAttribute('aria-checked')).toBe('true');
    await writeChoice().click();
    await expect.poll(() => page.locator('#writer .post-scroll').isVisible()).toBe(true);
    expect(await page.locator('[data-testid="post-live-frame"]').count()).toBe(0);
  });

  it('gives the page’s link field the collections’ indexes with the pages (#6930)', async () => {
    await goLive();
    await pressText();
    const pages = await live().evaluate(() => (globalThis as unknown as { editing: { pages: unknown[] } }).editing.pages);
    const [index] = linkableIndexes(start);
    expect(pages).toContainEqual({ title: index.name, route: index.route, index: true });
  });

  it('saves the text typed on the page through the writer, as one step once the edit there ends', async () => {
    await goLive();
    await pressText();
    // Typing is unsaved, and nothing is saved while the edit is open.
    await fake('type', para('The first post. More.'));
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
    await page.waitForTimeout(800);
    expect(await bodiesSent()).toEqual([]);
    await fake('end');
    await expect.poll(() => so('body')).toBe('The first post. More.');
    expect(await bodiesSent()).toEqual(['The first post. More.']);
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
  });

  it('hands back what is being typed on the page when Write is chosen, which then shows it', async () => {
    await goLive();
    await pressText();
    await fake('type', para('Typed live.'));
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
    await writeChoice().click();
    await expect.poll(() => page.locator('#writer .post-body').innerText()).toBe('Typed live.');
    await expect.poll(() => so('body')).toBe('Typed live.');
    expect(await page.locator('#writer .post-scroll').isVisible()).toBe(true);
  });

  it('saves text typed in Write before the page shows it in Live', async () => {
    await page.locator('#writer .post-body p').first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' Written.');
    await toggle().click();
    await expect.poll(() => so('body')).toBe('The first post. Written.');
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(LIVE))).toBe(true);
  });

  it('takes back what Live typed with Undo, an open edit handed back and saved first', async () => {
    await goLive();
    await pressText();
    await fake('type', para('Undo me.'));
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
    await so('press', 'undo');
    await expect.poll(() => so('body')).toBe('Undo me.');
    await expect.poll(() => so<number>('undos')).toBe(1);
    expect(await frameGot()).toContain('commitTextEdit');
  });

  it('asks before saving over text saved elsewhere while it was typed on the page', async () => {
    await goLive();
    await pressText();
    await fake('type', para('Mine.'));
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
    await so('elsewhere', 'Theirs.');
    await fake('end');
    await page.getByRole('button', { name: 'Replace saved text' }).waitFor();
    expect(await so('body')).toBe('Theirs.');
  });

  it('puts the saved text back in the writer when the edit on the page ends with nothing to save', async () => {
    await goLive();
    await pressText();
    await fake('type', para('Gone soon.'));
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
    await fake('escape');
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    await writeChoice().click();
    await expect.poll(() => page.locator('#writer .post-body').innerText()).toBe('The first post.');
    expect(await bodiesSent()).toEqual([]);
  });

  it('saves the title typed on the page as the writer saves its title, and refuses an empty one', async () => {
    await goLive();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('words', 'A new title');
    await fake('end');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('A new title');
    // The page shows the change, and the next press is taken.
    await fake('applied', await so<number>('revision'));
    await fake('show', nodeOf('title'), 'A new title');
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('words', '   ');
    await fake('end');
    await expect.poll(() => live().evaluate(() => (globalThis as unknown as { restored: string[] }).restored.length)).toBe(1);
    expect((await so<{ title: string }>('entry')).title).toBe('A new title');
  });

  it('keeps a title changed somewhere else while it was typed on the page', async () => {
    // Its address chosen, so the other title does not move the post, and the page it is shown on, to another (#6936).
    await so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug: 'post-1' }]);
    await goLive();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('words', 'Mine');
    await so('retitle', 'Theirs');
    await fake('end');
    await expect.poll(() => live().evaluate(() => (globalThis as unknown as { restored: string[] }).restored.length)).toBe(1);
    expect((await so<{ title: string }>('entry')).title).toBe('Theirs');
    expect((await so<string[]>('toasts')).filter((t) => /changed somewhere else while you typed it on the page/.test(t))).toHaveLength(1);
  });

  it('ends an edit begun on a page still showing the text from before its last change, and shows the page again', async () => {
    await goLive();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('words', 'Changed');
    await fake('end');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Changed');
    // The page says it shows the change (the gate opens) but still shows the old title: nothing is typed over it.
    await fake('applied', await so<number>('revision'));
    await live().evaluate(() => ((globalThis as unknown as { before: boolean }).before = true));
    await fake('press', ctx, nodeOf('title'));
    await expect
      .poll(async () => (await so<string[]>('toasts')).some((t) => t.startsWith('The page was showing an earlier version of that')))
      .toBe(true);
    // Loaded again, it shows the title as it is now, and the next press is taken.
    await expect
      .poll(() =>
        live()
          .evaluate(
            () =>
              !(globalThis as unknown as { before?: boolean }).before && (globalThis as unknown as { got: string[] }).got.includes('mode')
          )
          .catch(() => false)
      )
      .toBe(true);
    await fake('show', nodeOf('title'), 'Changed');
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('words', 'Changed again');
    await fake('end');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Changed again');
  });

  it('ends an edit at once on text the project no longer holds, so nothing typed over it is taken', async () => {
    await goLive();
    await fake('show', nodeOf('body'), para('An older text.'));
    await fake('press', ctx, nodeOf('body'));
    // Ended as it starts, with nothing typed, and the page loaded again.
    await expect
      .poll(() => so<string[]>('toasts'))
      .toContainEqual(expect.stringMatching(/^The page was showing an earlier version of that/));
    await page.waitForTimeout(300);
    expect(await so<boolean>('drafted')).toBe(false);
    expect(await so('body')).toBe('The first post.');
    expect(await bodiesSent()).toEqual([]);
  });

  it('takes nothing from text showing the same words with other formatting, and sends it to Write if the page still does', async () => {
    await goLive();
    // The page shows the words as they were before the text was made bold.
    await fake('show', nodeOf('body'), [{ tag: 'p', children: [{ tag: 'strong', children: ['The first post.'] }] }]);
    const mark = () => live().evaluate(() => ((globalThis as unknown as { before: boolean }).before = true));
    const marked = () =>
      live()
        .evaluate(() => (globalThis as unknown as { before?: boolean }).before === true)
        .catch(() => true);
    await mark();
    await fake('press', ctx, nodeOf('body'));
    await expect
      .poll(() => so<string[]>('toasts'))
      .toContainEqual(expect.stringMatching(/^The page was showing an earlier version of that/));
    expect(await so<boolean>('drafted')).toBe(false);
    // Loaded again (a new page) and still showing it otherwise: refused, pointing to Write, with no further reload.
    await expect.poll(async () => !(await marked()) && (await frameGot().catch((): string[] => [])).includes('mode')).toBe(true);
    await mark();
    await fake('press', ctx, nodeOf('body'));
    await expect
      .poll(() => so<string[]>('toasts'))
      .toContainEqual(expect.stringMatching(/^The page can’t show the text exactly as it is saved/));
    expect(await so<boolean>('drafted')).toBe(false);
    await page.waitForTimeout(300);
    expect(await marked()).toBe(true);
    expect(await bodiesSent()).toEqual([]);
  });

  it('ends an edit as the site’s own code leaves the post’s page, keeping what its page reported and nothing after', async () => {
    // Its address chosen, so the title saved does not move the post to another (#6936).
    await so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug: 'post-1' }]);
    await goLive();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('checkpoint', 'Typed on its page');
    // What the element holds once the page has gone on: the other page may show its own text in it by then.
    await fake('words', 'Another post’s title');
    await fake('navigated', '/another-post');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Typed on its page');
    // The page is asked to end the edit too, and what it hands back is not taken.
    await expect.poll(frameGot).toContain('commitTextEdit');
    await page.waitForTimeout(300);
    expect((await so<{ title: string }>('entry')).title).toBe('Typed on its page');
  });

  it('ends an edit as the History API takes the page elsewhere, keeping what its page reported', async () => {
    // Its address chosen, so the title saved does not move the post to another (#6936).
    await so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug: 'post-1' }]);
    await goLive();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('checkpoint', 'Reported on its page');
    // A #section of the post's own page is still the post's page.
    await fake('history', `${route}#more`);
    await page.waitForTimeout(200);
    expect(await frameGot()).not.toContain('commitTextEdit');
    await fake('history', '/posts/another-post/?from=1');
    await expect.poll(frameGot).toContain('commitTextEdit');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Reported on its page');
    // Nothing pressed on the other page begins an edit.
    await live().evaluate(() => ((globalThis as unknown as { got: string[] }).got = []));
    await fake('press', ctx, nodeOf('title'));
    await page.waitForTimeout(300);
    expect(await frameGot()).not.toContain('beginTextEdit');
  });

  it('shows a Find and Replace match in Write, handing Live’s page back first', async () => {
    await goLive();
    await so('reveal', 'first');
    await expect.poll(() => toggle().getAttribute('aria-checked')).toBe('false');
    await expect.poll(() => page.evaluate<string | undefined>(`document.getSelection()?.toString()`)).toBe('first');
    // Live again, and another match asked for (numbered as the first was, since showing it cleared it): Write again.
    await toggle().click();
    await expect.poll(() => toggle().getAttribute('aria-checked')).toBe('true');
    await so('reveal', 'post');
    await expect.poll(() => toggle().getAttribute('aria-checked')).toBe('false');
    await expect.poll(() => page.evaluate<string | undefined>(`document.getSelection()?.toString()`)).toBe('post');
  });

  it('ends an edit the page never hands back with what it reported, so Write still opens', async () => {
    await goLive();
    await live().evaluate(() => ((globalThis as unknown as { deaf: boolean }).deaf = true));
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('checkpoint', 'Reported before it went');
    // A live session the host ends meanwhile offers it back.
    expect(await so<{ label: string; text: string }[]>('unsent')).toContainEqual({ label: 'Rename post', text: 'Reported before it went' });
    await writeChoice().click();
    await expect.poll(() => toggle().getAttribute('aria-checked'), { timeout: 6000 }).toBe('false');
    expect((await so<{ title: string }>('entry')).title).toBe('Reported before it went');
  });

  it('asks the text back as an address its page showed goes elsewhere, and not for a new one', async () => {
    await goLive();
    await so('land', [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_two', title: 'Post 2', publishedAt: '2026-01-02' }]);
    await fake('applied', await so<number>('revision'));
    await fake('press', ctx, nodeOf('body'));
    await expect.poll(opened).not.toBeNull();
    await fake('type', [{ tag: 'p', children: ['The first post, typed on.'] }]);
    // Another post added: its address is new, and the edit goes on.
    await so('land', [{ type: 'entry.create', collectionId: 'posts', entryId: 'en_three', title: 'Post 3', publishedAt: '2026-01-03' }]);
    await page.waitForTimeout(300);
    expect(await frameGot()).not.toContain('commitTextEdit');
    // Post 2 moved: the text is handed back and saved.
    await so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_two', slug: 'moved' }]);
    await expect.poll(frameGot).toContain('commitTextEdit');
    await expect.poll(() => so('body')).toBe('The first post, typed on.');
  });

  it('stays on the page it has, out of reach, until the post’s new address is served (#6937)', async () => {
    await goLive();
    const iframe = page.locator('[data-testid="post-live-frame"] iframe');
    const wait = page.locator('[data-testid="post-live-frame"] .post-live-wait');
    const answers = () => live().evaluate(() => (globalThis as unknown as { answers?: boolean[] }).answers ?? []);
    const held = () => fake('held');
    const keepsText = () => live().evaluate(() => (globalThis as unknown as { kept?: string }).kept);
    const pathname = () => new URL(live().url()).pathname;
    // Any other change loads the page again.
    await held();
    await expect.poll(answers).toEqual([false]);
    await live().evaluate(() => void ((globalThis as unknown as { kept: string }).kept = 'yes'));
    await pressText();
    await fake('type', para('The first post. Typed on.'));
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
    await page.evaluate('window.served = false');
    await so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug: 'renamed' }]);
    await held();
    await expect.poll(answers).toEqual([false, true]);
    // What was being typed is handed back and saved, and nothing new begins on the page being left.
    await expect.poll(() => so('body')).toBe('The first post. Typed on.');
    await expect.poll(() => page.evaluate<string[]>('window.asked')).toContain(route.replace(/[^/]+\/$/, 'renamed/'));
    await fake('press', ctx, nodeOf('title'));
    expect(await opened()).toBeNull();
    expect(pathname()).toBe(route);
    expect(await keepsText()).toBe('yes');
    expect(await wait.count()).toBe(0);
    expect(await iframe.evaluate((el) => (el as unknown as { style: { pointerEvents: string } }).style.pointerEvents)).toBe('none');
    await page.evaluate('window.served = true');
    await expect.poll(pathname).toBe(route.replace(/[^/]+\/$/, 'renamed/'));
    await expect.poll(async () => (await frameGot()).includes('mode')).toBe(true);
    await expect.poll(() => iframe.evaluate((el) => (el as unknown as { style: { pointerEvents: string } }).style.pointerEvents)).toBe('');
    // The post is written on its page at the new address.
    await fake('show', nodeOf('body'), para('The first post. Typed on.'));
    await pressText();
  });

  /** The post's page at another address. */
  const renamedTo = (slug: string) => route.replace(/[^/]+\/$/, `${slug}/`);
  const serves = (...routes: string[]) => page.evaluate((r) => void ((globalThis as unknown as { served: string[] }).served = r), routes);
  const slugTo = (slug: string) => so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug }]);
  const at = () => new URL(live().url()).pathname;
  const mark = () => live().evaluate(() => void ((globalThis as unknown as { kept: string }).kept = 'yes'));
  const marked = () => live().evaluate(() => (globalThis as unknown as { kept?: string }).kept);
  const answersGiven = () => live().evaluate(() => (globalThis as unknown as { answers?: boolean[] }).answers ?? []);

  it('opens the post’s page only once the preview serves it (#6937)', async () => {
    await serves();
    await toggle().click();
    const wait = page.locator('[data-testid="post-live-frame"] .post-live-wait');
    await expect.poll(() => wait.count()).toBe(1);
    await page.waitForTimeout(300);
    expect(await page.locator('[data-testid="post-live-frame"] iframe').count()).toBe(0);
    await serves(route);
    await expect.poll(() => page.frames().some((f) => f.url().startsWith(LIVE))).toBe(true);
    await expect.poll(() => wait.count()).toBe(0);
  });

  it('loads the post’s page again when its address is changed back before the new one was served (#6937)', async () => {
    await goLive();
    await mark();
    await serves();
    await slugTo('renamed');
    await expect.poll(() => page.evaluate<string[]>('window.asked')).toContain(renamedTo('renamed'));
    await slugTo(route.split('/').at(-2)!);
    // The site is still without the old address: the page is neither let go nor loaded.
    await fake('held');
    await expect.poll(answersGiven).toEqual([true]);
    expect(await marked()).toBe('yes');
    await serves(route);
    // Asked about again after a moment.
    await expect.poll(marked, { timeout: 5_000 }).toBeUndefined();
    expect(at()).toBe(route);
    await expect.poll(async () => (await frameGot()).includes('mode')).toBe(true);
    await fake('show', nodeOf('body'), para('The first post.'));
    await pressText();
  });

  it('says a page the preview goes on not serving takes too long, and never loads it unserved (#6937)', async () => {
    const tooLong = page.getByText('This page is taking too long to open.');
    const frames = () => page.locator('[data-testid="post-live-frame"] iframe').count();
    await page.clock.install();
    await serves();
    await toggle().click();
    await page.clock.runFor(15_000);
    expect(await tooLong.count()).toBe(0);
    await page.clock.runFor(10_000);
    await expect.poll(() => tooLong.count()).toBe(1);
    expect(await frames()).toBe(0);
    await serves(route);
    await page.clock.runFor(2_000);
    await expect.poll(frames).toBe(1);
    expect(await tooLong.count()).toBe(0);
    await page.clock.runFor(1_000);
    await expect.poll(async () => (await frameGot()).includes('mode')).toBe(true);
    // The same for the address it moves to: the page it has is kept, never sent to one that is not there.
    await mark();
    await slugTo('renamed');
    await page.clock.runFor(25_000);
    await expect.poll(() => tooLong.count()).toBe(1);
    expect(await marked()).toBe('yes');
    expect(at()).toBe(route);
    await serves(renamedTo('renamed'));
    await page.clock.runFor(2_000);
    await expect.poll(at).toBe(renamedTo('renamed'));
    expect(await tooLong.count()).toBe(0);
  });

  it('takes no page it was sent on from for the one it is going to (#6937)', async () => {
    await goLive();
    const iframe = page.locator('[data-testid="post-live-frame"] iframe');
    const unreachable = () => iframe.evaluate((el) => (el as unknown as { style: { pointerEvents: string } }).style.pointerEvents);
    // The new page is slow to come: the one it replaces stays, and is heard from meanwhile.
    let arrive = () => {};
    const held = new Promise<void>((r) => (arrive = r));
    await page.route(`${LIVE}${renamedTo('renamed')}`, async (r) => {
      await held;
      await r.fallback();
    });
    await slugTo('renamed');
    await expect.poll(() => iframe.getAttribute('src')).toContain('/renamed/');
    await fake('reload');
    await page.waitForTimeout(300);
    expect(await unreachable()).toBe('none');
    arrive();
    await expect.poll(at).toBe(renamedTo('renamed'));
    await expect.poll(unreachable).toBe('');
  });

  it('waits for a title typed on the page to be handed back before it goes to the new address (#6937)', async () => {
    await goLive();
    await mark();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    // Handed back late, as one in the middle of a composition is.
    await live().evaluate('window.deaf = true');
    await fake('checkpoint', 'Post 1, retitled');
    await slugTo('renamed');
    await expect.poll(frameGot).toContain('commitTextEdit');
    await page.waitForTimeout(2_500);
    expect(await marked()).toBe('yes');
    await fake('words', 'Post 1, retitled in full');
    await fake('end');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Post 1, retitled in full');
    await expect.poll(at).toBe(renamedTo('renamed'));
  });

  it('shows the post at the address a new title moved it to only once the edit open on the page is handed back (#6936)', async () => {
    await goLive();
    await pressText();
    await fake('type', para('The first post, typed on.'));
    // Renamed somewhere else before any export: its address follows the title, and the text being typed is asked back
    // while the page is still where it was.
    // The page is slow to hand it back (still composing), and steps to a #section of the post meanwhile: still the post's
    // page, at the address it was sent to, so the edit stays open.
    await live().evaluate(() => ((globalThis as unknown as { deaf: boolean }).deaf = true));
    await so('retitle', 'Spring hours');
    await expect.poll(frameGot).toContain('commitTextEdit');
    await fake('history', `${route}#more`);
    await page.waitForTimeout(300);
    expect(await opened()).not.toBeNull();
    expect(new URL(live().url()).pathname).toBe(route);
    await live().evaluate(() => ((globalThis as unknown as { deaf: boolean }).deaf = false));
    await fake('type', para('The first post, typed on.'));
    await fake('end');
    await expect.poll(() => so('body')).toBe('The first post, typed on.');
    // Then the page is shown at the new address.
    await expect.poll(() => new URL(live().url()).pathname).toBe(route.replace(/post-1\/$/, 'spring-hours/'));
  });

  it('ends only the edits a hand-back asked for when the page never answers, not one begun after', async () => {
    await goLive();
    await live().evaluate(() => ((globalThis as unknown as { deaf: boolean }).deaf = true));
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('checkpoint', 'Asked back');
    const asked = await live().evaluate(() => (globalThis as unknown as { editing: { editId: string } }).editing.editId);
    // A save asks the title back; the body is pressed before the page has answered.
    await so('flush');
    await expect.poll(frameGot).toContain('commitTextEdit');
    await fake('press', ctx, nodeOf('body'));
    await expect
      .poll(async () => (await live().evaluate(() => (globalThis as unknown as { editing: { editId: string } }).editing.editId)) !== asked)
      .toBe(true);
    await expect.poll(async () => (await so<{ title: string }>('entry')).title, { timeout: 6000 }).toBe('Asked back');
    // The body's edit is still open: what is typed in it is taken.
    await fake('type', [{ tag: 'p', children: ['The first post, typed on.'] }]);
    await expect.poll(() => so<boolean>('drafted')).toBe(true);
  });

  it('shows a picture asked for from Assets in Write once, and stays in Live when it is chosen again', async () => {
    await goLive();
    await so('revealPicture');
    await expect.poll(() => toggle().getAttribute('aria-checked')).toBe('false');
    await toggle().click();
    await expect.poll(() => toggle().getAttribute('aria-checked')).toBe('true');
    await page.waitForTimeout(300);
    expect(await toggle().getAttribute('aria-checked')).toBe('true');
  });

  it('offers a title or excerpt the writer can’t keep to copy, as the page puts the saved one back', async () => {
    await goLive();
    const long = 'A title that goes on '.repeat(12);
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('words', long);
    await fake('end');
    await expect.poll(() => live().evaluate(() => (globalThis as unknown as { restored: string[] }).restored.length)).toBe(1);
    expect((await so<{ title: string }>('entry')).title).toBe('Post 1');
    expect(await so<string[]>('copies')).toContain(long.trim());
  });

  it('writes nothing from a page the site’s own code went to instead of the post’s', async () => {
    await goLive();
    await fake('navigated', '/somewhere-else');
    await fake('press', ctx, nodeOf('title'));
    await page.waitForTimeout(300);
    expect(await frameGot()).not.toContain('beginTextEdit');
    await fake('navigated', route);
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
  });

  it('keeps nothing typed and taken back on the page when the page loads anew under the edit', async () => {
    await goLive();
    await pressText();
    await fake('type', para('Typed, then taken back.'));
    await expect.poll(() => page.locator('#writer .post-body').innerText()).toBe('Typed, then taken back.');
    await fake('typeBack');
    await expect.poll(() => page.locator('#writer .post-body').innerText()).toBe('The first post.');
    await fake('reload');
    // Let go of as the page loaded anew: nothing is held unsaved.
    await expect.poll(() => so<boolean>('drafted')).toBe(false);
    expect(await so('body')).toBe('The first post.');
    expect(await bodiesSent()).not.toContain('Typed, then taken back.');
  });

  it('keeps a title typed on the page when the page loads anew before the edit ends', async () => {
    await goLive();
    await fake('press', ctx, nodeOf('title'));
    await expect.poll(opened).not.toBeNull();
    await fake('checkpoint', 'Kept title');
    await fake('reload');
    await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Kept title');
  });

  it('begins no edit for the featured image, nor anywhere the layout shows no field Live writes', async () => {
    await goLive();
    await fake('press', ctx, nodeOf('featuredImage'));
    await fake('press', ctx, 'not-a-field');
    await fake('press', 'shell:header', nodeOf('title'));
    await page.waitForTimeout(200);
    expect(await frameGot()).not.toContain('beginTextEdit');
  });

  describe('the entry’s other fields (#6932)', () => {
    const focusedField = () =>
      page.evaluate<string | null>(`(() => {
        const at = document.activeElement;
        const wrap = at?.closest('[data-entry-value]');
        return wrap ? wrap.getAttribute('data-entry-value') + ' ' + at.tagName.toLowerCase() : null;
      })()`);
    /** Whether the element is in the window's view, not only drawn somewhere below it. */
    const inView = (selector: string) =>
      page.evaluate<boolean>(`(() => {
        const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return r.bottom > 0 && r.top < innerHeight;
      })()`);
    const detailsHead = () => page.locator('[data-section="post-details"] .section-head');
    const strip = () => page.getByTestId('post-live-note');

    it('brings a field pressed on the page forward in the details: opened, focused and named in the strip', async () => {
      await page.evaluate(() => (globalThis as unknown as { mountInspector(): void }).mountInspector());
      await goLive();
      await page.evaluate(`window.so.set({ dockOpen: false, rightTab: 'inspect' })`);
      await detailsHead().waitFor({ state: 'attached' });
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('false');
      await fake('press', ctx, 'own-scope');
      await expect.poll(focusedField).toBe('scope textarea');
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('true');
      expect(await so('dock')).toBe(true);
      await expect.poll(() => strip().textContent()).toContain('Scope is in Post details, beside the page.');
      // Rich text lands in its words, past its formatting; a picture on its Choose button, its picker not opened.
      await fake('press', ctx, 'own-story');
      await expect.poll(focusedField).toBe('story textarea');
      await expect.poll(() => strip().textContent()).toContain('Story is in Post details');
      await fake('press', ctx, 'own-photo');
      await expect.poll(focusedField).toBe('photo button');
      expect(await page.evaluate<string | null>(`document.activeElement?.getAttribute('aria-expanded')`)).toBe('false');
      // Open already, it stays open.
      await fake('press', ctx, 'own-scope');
      await expect.poll(focusedField).toBe('scope textarea');
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('true');
      // Pressed elsewhere on the page, the strip no longer names it.
      await fake('press', ctx, 'not-a-field');
      await expect.poll(() => strip().textContent()).not.toContain('Scope is in');
      await fake('press', ctx, 'own-scope');
      await expect.poll(() => strip().textContent()).toContain('Scope is in Post details');
      // Nothing is typed on the page for them, and a field Live writes is still typed in there, the strip saying so.
      expect(await frameGot()).not.toContain('beginTextEdit');
      await pressText();
      await expect.poll(() => strip().textContent()).toContain('Typing in the text.');
      // Once that edit ends, the strip no longer names the field pressed before it.
      await fake('escape');
      await expect.poll(() => strip().textContent()).toContain('Live writing.');
      expect(await strip().textContent()).not.toContain('Scope');
    });

    it('shows a field this person can’t change without focusing it', async () => {
      await page.evaluate(() => (globalThis as unknown as { mountInspector(): void }).mountInspector());
      await goLive();
      await page.evaluate(`window.so.set({ snapshot: { ...window.so.snapshot(), readOnly: { reason: 'Read only.' } } })`);
      await fake('press', ctx, 'own-scope');
      await expect.poll(() => detailsHead().getAttribute('aria-expanded')).toBe('true');
      await page.waitForTimeout(200);
      expect(await focusedField()).toBeNull();
      expect(await page.locator('[data-entry-value="scope"]').isVisible()).toBe(true);
      await expect.poll(() => inView('[data-entry-value="scope"]')).toBe(true);
    });

    it('leaves the caret on the page when a field Live writes is pressed before the details are drawn', async () => {
      await goLive();
      await fake('press', ctx, 'own-scope');
      await pressText();
      await page.evaluate(() => (globalThis as unknown as { mountInspector(): void }).mountInspector());
      await page.waitForTimeout(300);
      expect(await focusedField()).toBeNull();
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('false');
    });

    it('shows a record’s field in its own form in Write, Live’s page handed back first', async () => {
      // The same collection, made a record's: its fields are its form under its name, in Write.
      await page.evaluate(`(() => {
        const snap = window.so.snapshot();
        const posts = snap.state.collections.posts;
        const state = { ...snap.state, collections: { ...snap.state.collections, posts: { ...posts, settings: { ...posts.settings, kind: 'structured' } } } };
        window.so.set({ snapshot: { ...snap, state } });
      })()`);
      await goLive();
      // A title being typed on the page: handed back and saved before Write opens.
      await fake('press', ctx, nodeOf('title'));
      await expect.poll(opened).not.toBeNull();
      await fake('checkpoint', 'Renamed on the page');
      await fake('press', ctx, 'own-scope');
      await expect.poll(focusedField).toBe('scope textarea');
      expect((await so<{ title: string }>('entry')).title).toBe('Renamed on the page');
      expect(await toggle().getAttribute('aria-checked')).toBe('false');
      expect(await page.locator('#writer .post-scroll').isVisible()).toBe(true);
      // Pressed again while the page was still handing back what was typed there: Live stays.
      await toggle().click();
      await expect.poll(async () => (await frameGot()).includes('mode')).toBe(true);
      await fake('show', nodeOf('title'), 'Renamed on the page');
      await fake('press', ctx, nodeOf('title'));
      await expect.poll(opened).not.toBeNull();
      await fake('checkpoint', 'Renamed again');
      await live().evaluate(() => ((globalThis as unknown as { deaf: boolean }).deaf = true));
      await fake('press', ctx, 'own-scope');
      await expect.poll(async () => (await frameGot()).includes('commitTextEdit')).toBe(true);
      await fake('press', ctx, 'not-a-field');
      await fake('end');
      await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe('Renamed again');
      await page.waitForTimeout(300);
      expect(await toggle().getAttribute('aria-checked')).toBe('true');
      expect(await focusedField()).toBeNull();
    });

    it('waits for a page behind the project, and drops that press once the page is pressed again', async () => {
      // Its address chosen, so the titles saved do not move the post, and the page it is shown on, to another (#6936).
      await so('land', [{ type: 'entry.update', collectionId: 'posts', entryId: 'en_one', slug: 'post-1' }]);
      await page.evaluate(() => (globalThis as unknown as { mountInspector(): void }).mountInspector());
      await goLive();
      await detailsHead().waitFor({ state: 'attached' });
      /** A title saved from the page, which the page has not said it shows yet. */
      const rename = async (title: string) => {
        await fake('show', nodeOf('title'), (await so<{ title: string }>('entry')).title);
        await fake('press', ctx, nodeOf('title'));
        await expect.poll(opened).not.toBeNull();
        await fake('words', title);
        await fake('end');
        await expect.poll(async () => (await so<{ title: string }>('entry')).title).toBe(title);
      };
      await rename('Changed');
      await fake('press', ctx, 'own-scope');
      await page.waitForTimeout(200);
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('false');
      await fake('applied', await so<number>('revision'));
      await expect.poll(focusedField).toBe('scope textarea');
      await detailsHead().click();
      await expect.poll(() => detailsHead().getAttribute('aria-expanded')).toBe('false');
      // Pressed again elsewhere on the page while it waited: the press it waited with is not taken.
      await rename('Changed again');
      await fake('press', ctx, 'own-scope');
      await fake('press', ctx, 'not-a-field');
      await fake('applied', await so<number>('revision'));
      await page.waitForTimeout(400);
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('false');
      expect(await focusedField()).toBeNull();
    });

    it('brings nothing forward from a page the site’s own code went to instead of the post’s', async () => {
      await page.evaluate(() => (globalThis as unknown as { mountInspector(): void }).mountInspector());
      await goLive();
      await fake('navigated', '/somewhere-else');
      await fake('press', ctx, 'own-scope');
      await page.waitForTimeout(300);
      expect(await detailsHead().getAttribute('aria-expanded')).toBe('false');
      expect(await strip().textContent()).not.toContain('Scope');
    });
  });

  it('the live strip’s Post details link opens the details group and focuses the first missing field', async () => {
    await page.evaluate(() => (globalThis as unknown as { mountInspector(): void }).mountInspector());
    await goLive();
    await page.getByTestId('post-live-note').waitFor();
    const head = page.locator('[data-section="post-details"] .section-head');
    await head.waitFor({ state: 'attached' });
    for (const dock of [true, false]) {
      await page.evaluate(`window.so.set({ dockOpen: ${dock}, rightTab: 'inspect' })`);
      await page.getByTestId('post-live-note').getByRole('button', { name: 'Post details', exact: true }).click();
      await expect.poll(() => head.getAttribute('aria-expanded')).toBe('true');
      await expect
        .poll(() => page.evaluate(`document.activeElement?.closest('[data-entry-field]')?.getAttribute('data-entry-field')`))
        .toBe('excerpt');
      expect(await so('dock')).toBe(true);
      await head.click();
      await expect.poll(() => head.getAttribute('aria-expanded')).toBe('false');
    }
  });
});
