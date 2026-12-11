/**
 * Design Variations (#5175), in a real browser: each branch of a conversation's family a live page of its own on one
 * preview server, laid out at one width and drawn at one scale; the page, width, zoom, backdrop and scroll the author
 * sets reaching every artboard; Open in chat moving the chat to a branch; Combine variations and Hand off to parent
 * (#5178) naming branches in a message box; and every preview handle let go of as the stage closes, a late one included.
 *
 * The preview server is a stand-in: each page it serves says it is ready as the preview bridge does, reports where it
 * is scrolled, and follows the scroll the editor asks of it.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL } from '@shared/bridge';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://design-variations.test';
const PREVIEW = 'http://preview.design-variations.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'panels/DesignVariations.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');

const conversation = (id: string, title: string, createdAt: string, updatedAt: string, parent?: string) => ({
  id,
  title,
  createdAt,
  updatedAt,
  prompts: [],
  replies: [],
  changes: [],
  ...(parent
    ? {
        lineage: {
          rootId: 'c_root',
          parentId: parent,
          parentTitle: 'Brand refresh',
          throughMessageId: 'm1',
          turnNumber: 1,
          ancestorIds: ['c_root']
        }
      }
    : {})
});
const LIST = [
  conversation('c_root', 'Brand refresh', '2026-12-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z'),
  conversation('c_coastal', 'Coastal', '2026-12-03T00:00:00.000Z', '2026-12-09T00:00:00.000Z', 'c_root'),
  conversation('c_bold', 'Bold', '2026-12-04T00:00:00.000Z', '2026-12-05T00:00:00.000Z', 'c_root'),
  conversation('c_other', 'Something else', '2026-12-02T00:00:00.000Z', '2026-12-10T00:00:00.000Z')
];
const open = (id: string) => {
  const c = LIST.find((l) => l.id === id)!;
  return { id: c.id, title: c.title, createdAt: c.createdAt, messages: [], ...('lineage' in c ? { lineage: c.lineage } : {}) };
};

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { DesignVariations } from ${renderer('panels/DesignVariations')};`,
  `import { designVariationsShown } from ${renderer('lib/design-variations')};`,
  `import { applyAiEvent, getConfirm, setState, useStore } from ${renderer('store')};`,
  // The store hears each request's events first, as the app's own listener does (App.tsx), then the stage.
  "window.builder.on('ai:event', applyAiEvent);",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: 'p_home', viewport: 1280, leftTab: 'pages', aiOpen: true, runtime: { state: 'ready', url: window.__preview }, snapshot: { state: { manifest: {} }, revision: 1, workspaceKey: 'w1', readOnly: null, canvasBranch: { conversationId: 'c_bold', known: true } }, conversation: window.__open('c_bold'), designVariations: { opening: 'w1', family: 'c_root' } }));",
  'const App = () => { const shown = useStore(designVariationsShown); return shown ? h(DesignVariations) : null; };',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'variations-holder', style: { left: 0, right: 0, height: '700px' } }, h(App))));",
  'window.store = useStore;',
  'window.setState = setState;',
  'window.getConfirm = getConfirm;'
].join('\n');

/**
 * The preload bridge: each branch preview asked for waits until the test answers it (window.__answer), each handle let
 * go of is recorded, the conversation list is the family above, and the events the stage listens to can be sent.
 */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: () => any('')
  });
  window.__asked = [];
  window.__released = [];
  window.__opened = [];
  window.__listeners = {};
  // How: 'ok', 'liar' (its page says another key), 'broken' (its page fails to mount the first time it is served),
  // 'no-about', 'missing' or 'refused' (main could not prepare it). \`at\`: the key main answers with, else a new one.
  window.__answer = (i, how = 'ok', at) => {
    const a = window.__asked[i];
    a.done = true;
    const handle = a.request.handle ?? 'h' + i;
    const pageId = a.request.page?.pageId ?? 'p_home';
    const pages = [{ id: 'p_home', title: 'Home', route: '/' }, ...(how === 'no-about' ? [] : [{ id: 'p_about', title: 'About', route: '/about/' }])];
    const key = at ?? 'k' + i + (how === 'liar' ? '-liar' : how === 'broken' ? '-broken' : '');
    a.resolve(
      how === 'missing'
        ? { ok: false, reason: 'page-missing', message: 'No such page.', handle, stateRef: 's' + i, pages: [pages[0]] }
        : how === 'refused'
          ? { ok: false, reason: 'prepare-failed', message: 'The page could not be prepared: the build stopped.' }
          : { ok: true, handle, key, path: '/__siteorigin/isolated/' + key + '/', stateRef: 's' + i, pageId, pages }
    );
  };
  window.__reviews = [];
  window.__renamed = [];
  window.__removed = [];
  // The conversations main says a delete would lose the designs of (#5429), and each time it was asked.
  window.__lost = [];
  window.__lostAsked = [];
  // What each delete passed on of its question (whether it said the design stays), and a read main holds until let go.
  window.__removedKept = [];
  window.__lostGate = null;
  window.__adopts = [];
  window.__organized = [];
  window.__checks = [];
  window.__checkStamps = [];
  const project = new Proxy({}, {
    get: (_, key) =>
      key === 'reviewVariation'
        ? async (...args) => (window.__reviews.push(args), window.__review)
        : key === 'checkVariation'
          ? async (stamp, selection) => (window.__checks.push(selection), window.__checkStamps.push(stamp), typeof window.__checked === 'function' ? window.__checked(selection) : window.__checked)
        : key === 'adoptVariation'
          ? async (stamp, selection, title, opening) => (window.__adopts.push({ stamp, selection, title, opening }), window.__adopted)
        : key === 'snapshot'
          ? async () => window.store.getState().snapshot
          : key === 'prepareBranchPagePreview'
        ? (request, opening) => new Promise((resolve) => window.__asked.push({ request, opening, resolve }))
        : key === 'releaseBranchPagePreview'
          ? async (handle, opening) => void window.__released.push(handle + '@' + opening)
          : any('project.' + String(key))
  });
  const ai = new Proxy({}, {
    get: (_, key) =>
      key === 'conversations'
        ? async () => ({ active: window.__open('c_bold'), list: window.__list, organization: window.__org ?? { sections: [], inbox: [], pinned: [], archived: [] }, revision: window.__orgRevision ?? 0 })
        : key === 'organizeConversations'
          ? async (organization, revision, opening) => {
              window.__organized.push([organization, revision, opening]);
              // Answered once window.__organizing (when set) settles: a rejection is a save main refused.
              await window.__organizing;
              window.__org = organization;
              window.__orgRevision = revision + 1;
              return { organization, revision: revision + 1 };
            }
        : key === 'openConversation'
          ? async (id) => {
              window.__opened.push(id);
              // Answered once window.__opening (when set) settles.
              await window.__opening;
              // A deleted one says so once window.__gate (when set) lets it.
              if ((window.__deleted ?? []).includes(id)) {
                await window.__gate;
                throw new Error('Unknown conversation: ' + id);
              }
              // One whose design can't be put on the site (#5398) opens to be read, the site still the one before's;
              // any other takes the site, as main's next snapshot says.
              if ((window.__blocked ?? []).includes(id))
                return { ...window.__open(id), checkout: { status: 'blocked', message: 'The AI is working in another conversation.' } };
              // One whose own design can't be read carries on from the site, which isn't known to be its design.
              window.__holds(id, !(window.__unknown ?? []).includes(id));
              return window.__open(id);
            }
          : key === 'shownConversation'
            ? async () => window.store.getState().conversation
          : key === 'providers'
            ? async () => []
          : key === 'newConversation'
            ? async () => (window.__opened.push('new'), { id: 'c_new', title: 'New conversation', createdAt: '2026-12-10T00:00:00.000Z', messages: [] })
          : key === 'renameConversation'
            ? async (id, title, opening) => {
                window.__renamed.push([id, title, opening]);
                window.__list = window.__list.map((c) => (c.id === id ? { ...c, title, named: true } : c));
                return { ...window.__open(id), title, named: true };
              }
          : key === 'designsLost'
            ? async (id, opening) => {
                window.__lostAsked.push([id, opening]);
                await window.__lostGate;
                // None: main couldn't read it.
                if (!window.__lost) throw new Error('The project changed, so its conversations were not read.');
                return window.__lost.filter((x) => id === null || x === id);
              }
          : key === 'deleteConversation'
            ? async (id, opening, designKept) => {
                window.__removed.push([id, opening]);
                window.__removedKept.push(designKept ?? null);
                window.__list = window.__list.filter((c) => c.id !== id);
                // The open one gives way to a new conversation.
                return window.store.getState().conversation?.id === id
                  ? { id: 'c_fresh', title: 'New conversation', createdAt: '2026-12-10T00:00:00.000Z', messages: [] }
                  : window.store.getState().conversation;
              }
            : any('ai.' + String(key))
  });
  const on = (channel, cb) => {
    (window.__listeners[channel] ??= []).push(cb);
    return () => (window.__listeners[channel] = window.__listeners[channel].filter((f) => f !== cb));
  };
  window.__emit = (channel, payload) => (window.__listeners[channel] ?? []).forEach((cb) => cb(payload));
  /** Main's snapshot saying the site's saves are conversation id's now, and whether the site is known to be its design. */
  window.__holds = (id, known = true) =>
    window.store.setState((s) => ({ snapshot: { ...s.snapshot, canvasBranch: { conversationId: id, known } } }));
  window.builder = new Proxy({}, {
    get: (_, key) =>
      key === 'project' ? project : key === 'ai' ? ai : key === 'on' ? on : key === 'platform' ? 'darwin' : key === 'then' || typeof key === 'symbol' ? undefined : any(String(key))
  });
`;

/**
 * A page of the stand-in preview server: tall, says it is ready for its key (or, `broken`, that it could not mount),
 * reports its scroll, follows the editor's.
 */
const PREVIEW_PAGE = (key: string, broken = false) => `<!doctype html><meta charset="utf-8"><title>${key}</title>
<style>body { margin: 0; } main { height: ${key === 'k2' ? 3000 : 5000}px; background: linear-gradient(white, #ccd); }</style>
<body><main>${key}</main><script>
  const say = (type, payload) => parent.postMessage({ protocolVersion: ${PROTOCOL}, sessionId: window.name, navigationId: 'n1', revision: 0, type, payload }, '*');
  window.__got = [];
  addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.sessionId !== window.name) return;
    window.__got.push(m.type === 'mode' ? 'mode:' + m.payload.mode : m.type);
    if (m.type === 'syncScroll') {
      window.scrollTo({ top: Math.max(0, m.payload.y), behavior: 'instant' });
      followedTo = scrollY;
    }
  });
  // As the bridge does on an artboard's page (#5408): a pinch or Ctrl/Cmd+wheel zooms the stage, and scrolls nothing.
  addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.defaultPrevented) return;
    e.preventDefault();
    say('zoomWheel', { deltaY: e.deltaY, deltaMode: e.deltaMode });
  }, { passive: false });
  // As the bridge does: a report from where a follow put the page says so, until it is scrolled anywhere else.
  let followedTo = null;
  addEventListener('scroll', () => {
    if (followedTo !== null && scrollY !== followedTo) followedTo = null;
    say('rects', { viewport: { width: innerWidth, height: innerHeight, scrollY, ...(followedTo !== null ? { followed: true } : {}) } });
  });
  say('ready', { preview: { key: ${JSON.stringify(key.replace(/-liar$/, '-other'))}, ${broken ? "mounted: false, error: 'Home threw as it mounted.'" : 'mounted: true'} } });
</script>`;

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
        name: 'design-variations',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the stage did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('Design Variations (#5175)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    expect(errors).toEqual([]);
  });

  async function show() {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    // A broken page fails to mount the first time it is served, and mounts once it is loaded again.
    const served = new Set<string>();
    await page.route(`${PREVIEW}/**`, (route) => {
      const key = new URL(route.request().url()).pathname.split('/').at(-2) ?? '';
      const broken = key.endsWith('-broken') && !served.has(key);
      served.add(key);
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: PREVIEW_PAGE(key, broken) });
    });
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><style>${CSS}</style><body><div id="root"></div><script>${BRIDGE}window.__list = ${JSON.stringify(LIST)}; const all = ${JSON.stringify(LIST.map((c) => open(c.id)))}; window.__open = (id) => all.find((c) => c.id === id); window.__preview = ${JSON.stringify(PREVIEW)};</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByTestId('design-variations').waitFor();
  }

  type Asked = { request: { source: unknown; page: unknown; handle?: string }; opening: string };
  const asked = () => page.evaluate<Asked[]>('window.__asked.map(({ request, opening }) => ({ request, opening }))');
  const released = () => page.evaluate<string[]>('window.__released.slice().sort()');
  const answer = (i: number, how = 'ok', at?: string) =>
    page.evaluate(`window.__answer(${i}, ${JSON.stringify(how)}${at ? `, ${JSON.stringify(at)}` : ''})`);
  const cards = () => page.locator('.variations-card');
  const card = (id: string) => page.locator(`.variations-card[data-variation="${id}"]`);
  /** Answers the next preparation of branch `id` once it is asked, with key `key`: a head that hasn't moved keeps its key. */
  const answerNext = async (id: string, key: string) => {
    let i = -1;
    await expect
      .poll(
        async () =>
          (i = await page.evaluate<number>(
            `window.__asked.findIndex((a) => !a.done && a.request.source.conversationId === ${JSON.stringify(id)})`
          ))
      )
      .toBeGreaterThanOrEqual(0);
    await answer(i, 'ok', key);
  };
  /** A variation's request (#5176) in conversation `id` at `status` (going, or waiting its turn), as main tells it. */
  const tellRun = (runId: string, id: string, status: string) =>
    page.evaluate(
      `window.__emit('ai:event', { runId: ${JSON.stringify(runId)}, conversationId: ${JSON.stringify(id)}, kind: 'status', status: ${JSON.stringify(status)}, mode: 'edit', target: 'draft', ...(${JSON.stringify(status)} === 'queued' ? { position: 1 } : {}) })`
    );
  /** The result of request `runId`'s turn, as main sends it just after the request's end. */
  const tellResult = (runId: string, id: string, status: string, summary: string) =>
    page.evaluate(
      `window.__emit('ai:event', { runId: ${JSON.stringify(runId)}, conversationId: ${JSON.stringify(id)}, kind: 'message', message: { id: 'm_${runId}', role: 'assistant', text: '', time: '2026-12-10T00:00:00.000Z', runId: ${JSON.stringify(runId)}, result: { status: ${JSON.stringify(status)}, summary: ${JSON.stringify(summary)}, changes: [], validation: [], canUndo: false } } })`
    );
  /** Request `runId` ending as main tells it: its end, then its turn's result. */
  const endRun = async (runId: string, id: string, status: string, summary: string) => {
    await tellRun(runId, id, status);
    await tellResult(runId, id, status, summary);
  };
  /** Each artboard's frame: its address, width, transform and whether it is a measuring frame. */
  const frameFacts = () =>
    page.evaluate<Array<[string, string, string, boolean]>>(
      `[...document.querySelectorAll('.variations-card iframe')].map((el) => [el.getAttribute('src'), el.style.width, el.style.transform, (el.getAttribute('name') ?? '').startsWith('so-measure-')])`
    );
  const previewFrames = (): Frame[] => page.frames().filter((f) => f.url().startsWith(PREVIEW));
  const frameOf = (key: string) => previewFrames().find((f) => f.url().includes(`/${key}/`))!;

  /** Opens the stage and shows its three first branches, each prepared once. */
  async function shown() {
    await show();
    await expect.poll(async () => (await asked()).length).toBe(3);
    for (const i of [0, 1, 2]) await answer(i);
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(3);
  }

  it('shows the family’s branches side by side, each a live page of its own on the one preview server', async () => {
    await show();
    await expect.poll(async () => (await asked()).length).toBe(3);
    // The branch on the canvas and the ones continued most recently, at their heads, on the canvas's page.
    expect(await asked()).toEqual(
      ['c_root', 'c_coastal', 'c_bold'].map((id) => ({
        request: { source: { conversationId: id, at: 'head' }, page: { pageId: 'p_home' } },
        opening: 'w1'
      }))
    );
    for (const i of [0, 1, 2]) await answer(i);
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(3);
    const facts = await frameFacts();
    expect(facts.map(([src]) => src)).toEqual([0, 1, 2].map((i) => `${PREVIEW}/__siteorigin/isolated/k${i}/`));
    expect(facts.every(([, width, , measuring]) => width === '1280px' && measuring)).toBe(true);
    // Each frame its own session.
    const sessions = await page.evaluate<string[]>(`[...document.querySelectorAll('.variations-card iframe')].map((el) => el.name)`);
    expect(new Set(sessions).size).toBe(3);
    // Shown as visitors see them.
    for (const f of previewFrames()) expect(await f.evaluate('window.__got')).toContain('mode:preview');
    // The branch the chat has open is the one on the canvas.
    const onCanvas = page.locator('.variations-card.on-canvas');
    expect(await onCanvas.count()).toBe(1);
    expect(await onCanvas.getAttribute('data-variation')).toBe('c_bold');
    expect(await onCanvas.locator('.badge').textContent()).toBe('On canvas');
    expect(await page.getByRole('button', { name: /branches/ }).textContent()).toContain('3 of 3 branches');
  });

  it('lays every artboard out at the width chosen and draws them at the zoom chosen, preparing nothing again', async () => {
    await shown();
    const fitted = (await frameFacts())[0]![2];
    expect(fitted).toMatch(/^scale\(0\.\d+\)$/);
    await page.getByRole('radio', { name: 'Phone' }).click();
    await expect.poll(async () => (await frameFacts()).map(([, width]) => width)).toEqual(['390px', '390px', '390px']);
    // The page itself is laid out at that width: its media queries see a phone.
    await expect.poll(() => Promise.all(previewFrames().map((f) => f.evaluate('innerWidth')))).toEqual([390, 390, 390]);
    await page.getByRole('radio', { name: 'Tablet' }).click();
    await expect.poll(() => Promise.all(previewFrames().map((f) => f.evaluate('innerWidth')))).toEqual([834, 834, 834]);
    const zoom = page.getByRole('group', { name: 'Stage zoom' });
    await zoom.getByRole('button', { name: /reset to 100%/ }).click();
    await expect.poll(async () => (await frameFacts()).map(([, , t]) => t)).toEqual(['scale(1)', 'scale(1)', 'scale(1)']);
    expect(await zoom.getByRole('button', { name: 'Fit' }).getAttribute('aria-pressed')).toBe('false');
    await zoom.getByRole('button', { name: 'Zoom out' }).click();
    await expect.poll(async () => (await frameFacts()).map(([, , t]) => t)).toEqual(['scale(0.75)', 'scale(0.75)', 'scale(0.75)']);
    await zoom.getByRole('button', { name: 'Fit' }).click();
    expect(await zoom.getByRole('button', { name: 'Fit' }).getAttribute('aria-pressed')).toBe('true');
    // Drawing, not preparing: the frames keep their pages.
    expect(await asked()).toHaveLength(3);
    expect(await released()).toEqual([]);
    // The stage's own backdrop.
    await page.getByRole('radio', { name: 'Dark' }).click();
    expect(await page.getByTestId('design-variations').getAttribute('data-backdrop')).toBe('dark');
    await page.getByRole('radio', { name: 'Light' }).click();
    expect(await page.getByTestId('design-variations').getAttribute('data-backdrop')).toBe('light');
  });

  it('scrolls every artboard with the one the author scrolls, while Sync scroll is on', async () => {
    await shown();
    const scrollYs = () => Promise.all(['k0', 'k1', 'k2'].map((k) => frameOf(k).evaluate('Math.round(scrollY)')));
    await page.locator('.variations-card[data-variation="c_coastal"] .variations-frame').hover();
    await frameOf('k1').evaluate('window.scrollTo({ top: 900, behavior: "instant" })');
    await expect.poll(scrollYs).toEqual([900, 900, 900]);
    // The followers' own reports never lead.
    await page.locator('.variations-card[data-variation="c_root"] .variations-frame').hover();
    await frameOf('k0').evaluate('window.scrollTo({ top: 300, behavior: "instant" })');
    await expect.poll(scrollYs).toEqual([300, 300, 300]);
    await page.getByRole('checkbox', { name: 'Sync scroll' }).uncheck();
    await frameOf('k0').evaluate('window.scrollTo({ top: 1200, behavior: "instant" })');
    await expect.poll(scrollYs).toEqual([1200, 300, 300]);
  });

  it('follows an artboard scrolled without the pointer, and never one that stops short of where it was asked to go', async () => {
    await shown();
    const scrollYs = () => Promise.all(['k0', 'k1', 'k2'].map((k) => frameOf(k).evaluate('Math.round(scrollY)')));
    // Scrolled from the page itself (its keyboard, its own link): it leads.
    const end = await frameOf('k2').evaluate<number>('document.documentElement.scrollHeight - innerHeight');
    await frameOf('k0').evaluate(`window.scrollTo({ top: ${end + 400}, behavior: "instant" })`);
    // The shorter page goes as far as it can, and its report of that never leads the others back.
    await expect.poll(scrollYs).toEqual([end + 400, end + 400, end]);
    await page.waitForTimeout(600);
    expect(await scrollYs()).toEqual([end + 400, end + 400, end]);
    // Once it is scrolled itself, it leads.
    await frameOf('k2').evaluate('window.scrollTo({ top: 100, behavior: "instant" })');
    await expect.poll(scrollYs).toEqual([100, 100, 100]);
  });

  it('follows a scroll there and back, and then one of another artboard’s own straight after', async () => {
    await shown();
    const scrollYs = () => Promise.all(['k0', 'k1', 'k2'].map((k) => frameOf(k).evaluate('Math.round(scrollY)')));
    await frameOf('k0').evaluate(
      'window.scrollTo({ top: 300, behavior: "instant" }); requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: "instant" }))'
    );
    await expect.poll(scrollYs).toEqual([0, 0, 0]);
    // At once, no pause after the follows: its own scroll still leads.
    await frameOf('k1').evaluate('window.scrollTo({ top: 50, behavior: "instant" })');
    await expect.poll(scrollYs).toEqual([50, 50, 50]);
  });

  it('shows the page chosen on every artboard, badging one whose design lacks it', async () => {
    await shown();
    const select = page.getByLabel('Page');
    expect(await select.inputValue()).toBe('p_home');
    expect(await select.locator('option').allTextContents()).toEqual(['Home (/)', 'About (/about/)']);
    await select.selectOption('p_about');
    await expect.poll(async () => (await asked()).length).toBe(6);
    // Asked again under each artboard's own handle.
    expect((await asked()).slice(3).map((a) => [a.request.page, a.request.handle])).toEqual([
      [{ pageId: 'p_about' }, 'h0'],
      [{ pageId: 'p_about' }, 'h1'],
      [{ pageId: 'p_about' }, 'h2']
    ]);
    await answer(3);
    await answer(4, 'missing');
    await answer(5);
    const missing = page.locator('.variations-card[data-variation="c_coastal"]');
    await expect.poll(() => missing.getAttribute('data-state')).toBe('missing');
    expect(await missing.locator('.badge').allTextContents()).toContain('Page missing');
    expect(await missing.locator('iframe').count()).toBe(0);
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(2);
  });

  /** The editor going to `pageId`, as Pages and the AI's preview control do: the page, and Pages told to show it. */
  const goTo = (pageId: string) =>
    page.evaluate(
      `window.setState({ pageId: ${JSON.stringify(pageId)}, pageReveal: { opening: 'w1', pageId: ${JSON.stringify(pageId)} } })`
    );
  /** The pages each artboard was asked for, from the `from`th ask on. */
  const askedPages = async (from: number) => (await asked()).slice(from).map((a) => a.request.page);
  /** The project's own pages, as the canvas has them: Pricing is in none of the designs on the stage. */
  const ownPages = () =>
    page.evaluate(
      "window.setState({ snapshot: { ...window.store.getState().snapshot, state: { manifest: {}, pages: { p_home: { title: 'Home', route: '/' }, p_about: { title: 'About', route: '/about/' }, p_new: { title: 'Pricing', route: '/pricing/' } } } } })"
    );
  /** Lets the stage's renders and effects settle, so what it would do next has been done. */
  const settled = () => page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
  const about = { pageId: 'p_about' };
  const home = { pageId: 'p_home' };

  it('follows the editor to another page on every artboard, badging one whose design lacks it (#5404)', async () => {
    await shown();
    await ownPages();
    // The page changed under it (an Undo, a page deleted): no ask to Pages comes with it.
    await page.evaluate(`window.setState({ pageId: 'p_about' })`);
    await expect.poll(async () => (await asked()).length).toBe(6);
    expect(await askedPages(3)).toEqual([about, about, about]);
    expect(await page.getByLabel('Page').inputValue()).toBe('p_about');
    await answer(3);
    await answer(4, 'missing');
    await answer(5);
    const missing = page.locator('.variations-card[data-variation="c_coastal"]');
    await expect.poll(() => missing.getAttribute('data-state')).toBe('missing');
    // The pages now shown are About's, newly prepared.
    await expect.poll(async () => (await frameFacts()).map(([src]) => src.split('/').at(-2))).toEqual(['k3', 'k5']);
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(2);
    expect(await page.evaluate('window.store.getState().designVariations')).not.toBeNull();
  });

  it('follows the editor to the page it shows, each time it is gone to again after another was chosen on the stage (#5404)', async () => {
    await shown();
    await ownPages();
    const select = page.getByLabel('Page');
    let n = 3;
    for (const round of [1, 2]) {
      await select.selectOption('p_about');
      await expect.poll(async () => (await asked()).length).toBe(n + 3);
      expect(await askedPages(n)).toEqual([about, about, about]);
      for (const i of [n, n + 1, n + 2]) await answer(i);
      n += 3;
      // A save that names the same page again is no going to it.
      await page.evaluate(`window.setState({ pageId: 'p_home' })`);
      await settled();
      expect(await select.inputValue(), `round ${round}`).toBe('p_about');
      expect((await asked()).length).toBe(n);
      await goTo('p_home');
      await expect.poll(() => select.inputValue()).toBe('p_home');
      await expect.poll(async () => (await asked()).length).toBe(n + 3);
      expect(await askedPages(n)).toEqual([home, home, home]);
      for (const i of [n, n + 1, n + 2]) await answer(i);
      n += 3;
    }
  });

  /** The editor going to a page of its own that no design on the stage has (one the AI has just made, say). */
  const goToNew = () => goTo('p_new');

  it('keeps the page the editor went to when no design has it, each artboard saying so, and names it in the picker (#5404)', async () => {
    await shown();
    await ownPages();
    await goToNew();
    await expect.poll(async () => (await asked()).length).toBe(6);
    expect(await askedPages(3)).toEqual([{ pageId: 'p_new' }, { pageId: 'p_new' }, { pageId: 'p_new' }]);
    for (const i of [3, 4, 5]) await answer(i, 'missing');
    await expect.poll(() => page.locator('.variations-card[data-state="missing"]').count()).toBe(3);
    await settled();
    // Still open, on the page the top bar names, offered in the picker beside the pages the designs have.
    expect(await page.evaluate('window.store.getState().designVariations')).not.toBeNull();
    const select = page.getByLabel('Page');
    expect(await select.inputValue()).toBe('p_new');
    expect(await select.locator('option').allTextContents()).toEqual(['Pricing (/pricing/)', 'Home (/)']);
    expect((await asked()).length).toBe(6);
    // Another page chosen on the stage leaves it, and the picker no longer offers it.
    await select.selectOption('p_home');
    await expect.poll(async () => (await asked()).length).toBe(9);
    expect(await askedPages(6)).toEqual([home, home, home]);
    expect(await select.locator('option').allTextContents()).toEqual(['Home (/)']);
  });

  it('gives way to a page every design has once one chosen on the stage, while following the editor, turns out in none (#5404)', async () => {
    await shown();
    await ownPages();
    await goToNew();
    await expect.poll(async () => (await asked()).length).toBe(6);
    // Chosen before the designs said whether they have the editor's page.
    await page.getByLabel('Page').selectOption('p_about');
    for (const i of [3, 4, 5]) await answer(i, 'missing');
    await expect.poll(async () => (await asked()).length).toBe(9);
    expect(await askedPages(6)).toEqual([about, about, about]);
    for (const i of [6, 7, 8]) await answer(i, 'missing');
    await expect.poll(() => page.getByLabel('Page').inputValue()).toBe('p_home');
    await expect.poll(async () => (await asked()).length).toBe(12);
    expect(await askedPages(9)).toEqual([home, home, home]);
  });

  it('keeps the page the editor went to once the only artboard with it is taken off (#5404)', async () => {
    await shown();
    await ownPages();
    await goTo('p_about');
    await expect.poll(async () => (await asked()).length).toBe(6);
    await answer(3);
    await answer(4, 'missing');
    await answer(5, 'missing');
    await expect.poll(() => page.locator('.variations-card[data-state="missing"]').count()).toBe(2);
    await page.getByRole('button', { name: /3 of 3 branches/ }).click();
    await page.getByRole('menu', { name: 'Branches' }).getByRole('menuitemcheckbox', { name: 'Brand refresh' }).click();
    await expect.poll(() => cards().count()).toBe(2);
    await settled();
    expect(await page.getByLabel('Page').inputValue()).toBe('p_about');
    expect((await asked()).length).toBe(6);
    expect(await page.locator('.variations-card[data-state="missing"]').count()).toBe(2);
  });

  it('prepares the branches again as a reply ends or the project saves, and shows the baseline when asked', async () => {
    await shown();
    await page.evaluate(
      "window.__emit('ai:event', { kind: 'message', runId: 'r1', conversationId: 'c_coastal', message: { id: 'm9', role: 'assistant', content: 'Done', result: { summary: 'Done' } } })"
    );
    await expect.poll(async () => (await asked()).length).toBe(6);
    expect((await asked()).slice(3).every((a) => !!a.request.handle)).toBe(true);
    for (const i of [3, 4, 5]) await answer(i);
    // A head that moved is a new page in a new frame; the others keep theirs.
    await expect.poll(async () => (await frameFacts()).map(([src]) => src.split('/').at(-2))).toEqual(['k3', 'k4', 'k5']);
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2 } }))');
    await expect.poll(async () => (await asked()).length).toBe(9);
    await page.getByRole('checkbox', { name: 'Baseline' }).check();
    await expect.poll(async () => (await asked()).length).toBe(10);
    // Where the first forked branch on the stage was forked, named after every branch shown that was forked there with it
    // (#5408): Coastal and Bold were both forked through the same reply of Brand refresh.
    expect((await asked())[9]!.request).toEqual({ source: { conversationId: 'c_coastal', at: 'base' }, page: { pageId: 'p_home' } });
    expect(await page.locator('.variations-card').first().textContent()).toContain(
      'Where “Coastal” was forked, at the same reply as “Bold”'
    );
  });

  it('moves the chat to a branch from its artboard, the stage staying open with its ring on that branch', async () => {
    await shown();
    await page.getByRole('button', { name: 'Open “Coastal” in chat' }).click();
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_coastal']);
    await expect.poll(() => page.locator('.variations-card.on-canvas').getAttribute('data-variation')).toBe('c_coastal');
    expect(await page.getByTestId('design-variations').count()).toBe(1);
    // The one on the canvas already has its chat open, so its card offers no way to it.
    expect(await page.getByRole('button', { name: 'Open “Coastal” in chat' }).count()).toBe(0);
    // A conversation of another family takes the stage away.
    await page.evaluate("window.setState({ conversation: window.__open('c_other') })");
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
    expect(await page.evaluate('window.store.getState().designVariations')).toBeNull();
  });

  it('keeps the ring on the branch whose design the canvas holds when the chat opens one it can’t put there (#5398)', async () => {
    await shown();
    const ring = () => page.locator('.variations-card.on-canvas');
    const use = (title: string) => page.getByRole('button', { name: `Use “${title}” on the canvas` });
    const chat = (title: string) => page.getByRole('button', { name: `Open “${title}” in chat` });
    // A request at work in Bold keeps the site Bold's: Coastal opens in the chat to be read.
    await page.evaluate("window.__blocked = ['c_coastal']");
    await chat('Coastal').click();
    await expect.poll(() => page.evaluate('window.store.getState().conversation?.id')).toBe('c_coastal');
    expect(await page.evaluate('window.__opened')).toEqual(['c_coastal']);
    // The canvas is still Bold's: its card keeps the ring and the badge, and nothing is offered to apply onto Coastal,
    // whose design is not there.
    expect(await ring().count()).toBe(1);
    expect(await ring().getAttribute('data-variation')).toBe('c_bold');
    expect(await ring().locator('.badge').textContent()).toBe('On canvas');
    for (const title of ['Brand refresh', 'Coastal', 'Bold']) expect(await use(title).count()).toBe(0);
    // Bold's chat is a way back to it, and Coastal's opens it again to try once more.
    expect(await chat('Bold').count()).toBe(1);
    await chat('Coastal').click();
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_coastal', 'c_coastal']);
    expect(await ring().getAttribute('data-variation')).toBe('c_bold');
    await page.getByRole('button', { name: /3 of 3 branches/ }).click();
    const menu = page.getByRole('menu', { name: 'Branches' });
    expect(await menu.getByRole('menuitemcheckbox').allTextContents()).toEqual(['Brand refresh', 'Coastal', 'BoldOn canvas']);

    // The site passes to another branch with the chat left where it is (a request that waited its turn starts there):
    // the ring follows the site, and so does the menu left open.
    await page.evaluate("window.__holds('c_root')");
    await expect.poll(() => ring().getAttribute('data-variation')).toBe('c_root');
    await expect.poll(() => menu.getByRole('menuitemcheckbox').allTextContents()).toEqual(['Brand refreshOn canvas', 'Coastal', 'Bold']);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    expect(await use('Bold').count()).toBe(0);

    // The site's saves pass to Coastal while the site holds what is no branch's design (changed outside the app): no
    // branch is shown on the canvas, and the others' designs can be applied onto Coastal's.
    await page.evaluate("window.__holds('c_coastal', false)");
    await expect.poll(() => ring().count()).toBe(0);
    await page.getByRole('button', { name: /3 of 3 branches/ }).click();
    expect(await menu.getByRole('menuitemcheckbox').allTextContents()).toEqual(['Brand refresh', 'Coastal', 'Bold']);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await expect.poll(() => use('Bold').count()).toBe(1);
    expect(await use('Brand refresh').count()).toBe(1);
    expect(await use('Coastal').count()).toBe(0);
    expect(await chat('Coastal').count()).toBe(0);

    // Once Coastal's design is on the canvas, it is the one shown there.
    await page.evaluate("window.__holds('c_coastal')");
    await expect.poll(() => ring().getAttribute('data-variation')).toBe('c_coastal');
    expect(await use('Bold').count()).toBe(1);
    expect(await use('Coastal').count()).toBe(0);
    expect(await chat('Coastal').count()).toBe(0);
  });

  /** What conversation `id`'s message box holds. */
  const draft = (id: string) => page.evaluate<string>(`window.store.getState().chatDrafts[${JSON.stringify(id)}] ?? ''`);
  const chip = (id: string, title: string) => `@[${title}](conversation:${id})`;

  it('names the branches on the stage in the open conversation’s message box, each once, after what was written (#5178)', async () => {
    await shown();
    await page.evaluate(`window.setState({ chatDrafts: { c_bold: 'Take the best of ${chip('c_coastal', 'Coastal')} and' } })`);
    await page.getByRole('button', { name: 'Combine variations' }).click();
    // In the stage's order, the one already named kept as it was; the one on the canvas is the open chat, never named (#5401).
    expect(await draft('c_bold')).toBe(`Take the best of ${chip('c_coastal', 'Coastal')} and ${chip('c_root', 'Brand refresh')} `);
    expect(await page.evaluate('window.__opened')).toEqual([]);
    expect(await page.evaluate('window.store.getState().aiOpen')).toBe(true);
  });

  it('tells the author the names wait for the next message while a question here waits, and not for one elsewhere (#5178)', async () => {
    await shown();
    const said = () => page.evaluate<string[]>('window.store.getState().toasts.map((t) => t.text)');
    const WAIT = 'The names are in the message box for your next message, once the question here is answered.';
    // An edit holding the app in another thread waits for an answer: this thread has no question.
    await page.evaluate(
      "window.setState({ runStatus: 'awaiting-input', activeRunId: 'run_x', runConversationId: 'c_root', runMode: 'edit', aiRuns: {} })"
    );
    await page.getByRole('button', { name: 'Combine variations' }).click();
    expect(await said()).not.toContain(WAIT);
    // A question in the open thread, beside an edit running in another.
    await page.evaluate(
      "window.setState({ runStatus: 'running', activeRunId: 'run_x', runConversationId: 'c_root', aiRuns: { run_q: { runId: 'run_q', conversationId: 'c_bold', status: 'awaiting-input', mode: 'ask' } } })"
    );
    await page.getByRole('button', { name: 'Combine variations' }).click();
    await expect.poll(said).toContain(WAIT);
  });

  it('hands a branch off to the conversation it was forked from, with the branch named in its message box (#5178)', async () => {
    await shown();
    // The first conversation of the family was forked from nothing: it has nothing to hand off to.
    expect(await page.getByRole('button', { name: /Hand “Brand refresh” off/ }).count()).toBe(0);
    await page.evaluate(`window.setState({ chatDrafts: { c_root: 'Bring back' } })`);
    await page.getByRole('button', { name: 'Hand “Coastal” off to the conversation it was forked from' }).click();
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_root']);
    await expect.poll(() => page.evaluate('window.store.getState().conversation.id')).toBe('c_root');
    expect(await draft('c_root')).toBe(`Bring back ${chip('c_coastal', 'Coastal')} `);
  });

  it('starts a new conversation for the handoff when the parent was deleted meanwhile (#5178)', async () => {
    await shown();
    await page.evaluate(`window.__deleted = ['c_root']`);
    await page.getByRole('button', { name: 'Hand “Bold” off to the conversation it was forked from' }).click();
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_root', 'new']);
    await expect.poll(() => page.evaluate('window.store.getState().conversation.id')).toBe('c_new');
    expect(await draft('c_new')).toBe(`${chip('c_bold', 'Bold')} `);
    expect(await draft('c_root')).toBe('');
  });

  it('starts nothing for a handoff whose parent turned out deleted after another conversation was opened (#5178)', async () => {
    await shown();
    await page.evaluate(`window.__deleted = ['c_root']; window.__gate = new Promise((r) => (window.__letGo = r)); 0`);
    await page.getByRole('button', { name: 'Hand “Bold” off to the conversation it was forked from' }).click();
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_root']);
    // The author opens another meanwhile; the parent's open then fails.
    await page.getByRole('button', { name: 'Open “Coastal” in chat' }).click();
    await expect.poll(() => page.evaluate('window.store.getState().conversation.id')).toBe('c_coastal');
    await page.evaluate('window.__letGo()');
    await page.waitForTimeout(50);
    // Main is never asked for a new conversation, so the one opened stays open there too.
    expect(await page.evaluate('window.__opened')).toEqual(['c_root', 'c_coastal']);
    expect(await page.evaluate('window.store.getState().conversation.id')).toBe('c_coastal');
    expect(await draft('c_new')).toBe('');
    expect(await draft('c_coastal')).toBe('');
  });

  it('lets go of every handle as it closes, and of one that arrives after', async () => {
    await show();
    await expect.poll(async () => (await asked()).length).toBe(3);
    await answer(0);
    await answer(1);
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(2);
    await page.getByRole('button', { name: 'Close Design Variations' }).click();
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
    expect(await page.evaluate('window.store.getState().designVariations')).toBeNull();
    await expect.poll(released).toEqual(['h0@w1', 'h1@w1']);
    await answer(2);
    await expect.poll(released).toEqual(['h0@w1', 'h1@w1', 'h2@w1']);
  });

  it('takes and gives back branches from its menu, never below two', async () => {
    await shown();
    await page.getByRole('button', { name: /3 of 3 branches/ }).click();
    const menu = page.getByRole('menu', { name: 'Branches' });
    expect(await menu.getByRole('menuitemcheckbox').allTextContents()).toEqual(['Brand refresh', 'Coastal', 'BoldOn canvas']);
    await menu.getByRole('menuitemcheckbox', { name: 'Brand refresh' }).click();
    await expect.poll(() => cards().count()).toBe(2);
    await expect.poll(released).toEqual(['h0@w1']);
    // Two left: neither comes off.
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: /2 of 3 branches/ }).click();
    const again = page.getByRole('menu', { name: 'Branches' });
    await expect.poll(() => again.getByRole('menuitemcheckbox', { name: /Coastal/ }).getAttribute('aria-disabled')).toBe('true');
    await again.getByRole('menuitemcheckbox', { name: /Coastal/ }).click({ force: true });
    expect(await cards().count()).toBe(2);
    // Taken back on, it is prepared afresh.
    await again.getByRole('menuitemcheckbox', { name: 'Brand refresh' }).click();
    await expect.poll(() => cards().count()).toBe(3);
  });

  it('shows the same branches when closed and opened again, and not another family’s (#5434)', async () => {
    await shown();
    await page.getByRole('button', { name: /3 of 3 branches/ }).click();
    await page.getByRole('menu', { name: 'Branches' }).getByRole('menuitemcheckbox', { name: 'Brand refresh' }).click();
    await expect.poll(() => cards().count()).toBe(2);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Close Design Variations' }).click();
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
    await page.evaluate("window.setState({ designVariations: { opening: 'w1', family: 'c_root' } })");
    await page.getByTestId('design-variations').waitFor();
    await expect.poll(() => page.getByRole('button', { name: /branches/ }).textContent()).toContain('2 of 3 branches');
    expect(await cards().count()).toBe(2);
    // Another project opening's stage starts afresh, with its own first choice.
    await page.getByRole('button', { name: 'Close Design Variations' }).click();
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
    await page.evaluate(
      "window.setState({ designVariationsKept: { ...window.store.getState().designVariationsKept, opening: 'w2' }, designVariations: { opening: 'w1', family: 'c_root' } })"
    );
    await page.getByTestId('design-variations').waitFor();
    await expect.poll(() => page.getByRole('button', { name: /branches/ }).textContent()).toContain('3 of 3 branches');
  });

  /** Opens a card's More actions, by its branch's title. */
  const more = async (title: string) => {
    await page.getByRole('button', { name: `More actions for “${title}”` }).click();
    return page.getByRole('menu', { name: `Actions for “${title}”` });
  };

  it('hides a card from its own menu, making room for another branch, never below two (#5408)', async () => {
    await shown();
    await (await more('Coastal')).getByRole('menuitem', { name: /Hide from the stage/ }).click();
    await expect.poll(() => cards().count()).toBe(2);
    await expect.poll(released).toEqual(['h1@w1']);
    expect(await page.getByRole('button', { name: /branches/ }).textContent()).toContain('2 of 3 branches');
    // Focus waits on Branches, which puts it back.
    await expect.poll(() => page.evaluate('document.activeElement?.hasAttribute("data-variations-branches")')).toBe(true);
    // Two left, the Baseline beside them aside: neither comes off.
    await page.getByRole('checkbox', { name: 'Baseline' }).check();
    await expect.poll(() => cards().count()).toBe(3);
    const menu = await more('Brand refresh');
    const hide = menu.getByRole('menuitem', { name: /Hide from the stage/ });
    expect(await hide.getAttribute('aria-disabled')).toBe('true');
    expect(await hide.textContent()).toContain('The stage compares 2 branches at least');
    // The Baseline has no branch of its own to hide, rename or delete.
    await page.keyboard.press('Escape');
    expect(await page.locator('.variations-card').first().locator('[data-variations-more]').count()).toBe(0);
  });

  it('keeps a narrow card’s actions on its card, folding Open in chat and Hand off into its More menu (#5408)', async () => {
    await shown();
    // Phone pages side by side in a stage just wide enough: the narrowest a card is drawn.
    await page.setViewportSize({ width: 430, height: 700 });
    await page.getByRole('radio', { name: 'Phone' }).click();
    await expect.poll(async () => (await cards().first().boundingBox())!.width).toBeLessThan(140);
    for (const id of ['c_root', 'c_coastal', 'c_bold']) {
      const head = (await page.locator(`.variations-card[data-variation="${id}"] .variations-card-head`).boundingBox())!;
      for (const b of await page.locator(`.variations-card[data-variation="${id}"] .variations-card-actions button`).all()) {
        const at = (await b.boundingBox())!;
        expect(at.x).toBeGreaterThanOrEqual(head.x);
        expect(at.x + at.width).toBeLessThanOrEqual(head.x + head.width + 0.5);
      }
    }
    const coastal = page.locator('.variations-card[data-variation="c_coastal"]');
    expect(await coastal.locator('[data-variations-chat], [data-variations-handoff]').count()).toBe(0);
    // The branch on the canvas has its chat open: only its hand off folds in.
    const onCanvas = await more('Bold');
    expect(await onCanvas.getByRole('menuitem', { name: 'Hand off to parent' }).count()).toBe(1);
    expect(await onCanvas.getByRole('menuitem', { name: 'Open in chat' }).count()).toBe(0);
    await page.keyboard.press('Escape');
    const menu = await more('Coastal');
    expect(await menu.getByRole('menuitem').allTextContents()).toEqual([
      'Open in chat',
      'Hand off to parent',
      expect.stringContaining('Promote to “Brand refresh”…'),
      expect.stringContaining('Hide from the stage'),
      'Rename…',
      'Delete…'
    ]);
    await menu.getByRole('menuitem', { name: 'Open in chat' }).click();
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_coastal']);
  });

  /** What the toasts say, with the label of each one's action. */
  const toasts = () =>
    page.evaluate<Array<[string, string | undefined]>>('window.store.getState().toasts.map((t) => [t.text, t.action?.label])');
  const FOUND_AGAIN = 'Show archived in AI conversations lists';
  const stageOpen = () => page.evaluate('window.store.getState().designVariations !== null');
  const calls = () =>
    page.evaluate<number[]>('[window.__opened.length, window.__reviews.length, window.__adopts.length, window.__organized.length]');

  it('promotes the branch on the canvas to the conversation its family started from, archiving the others once asked (#5435)', async () => {
    await shown();
    const stamp = { conversationId: 'c_bold', into: 'c_root', head: 'b'.repeat(64), revision: 2 };
    await page.evaluate(
      `window.__review = { ok: true, stamp: ${JSON.stringify(stamp)}, diff: {} }; window.__adopted = new Promise((r) => (window.__adopt = r)); window.__organizing = new Promise((r) => (window.__saved = r)); window.__org = { sections: [], inbox: [], pinned: ['c_root'], archived: [] }; window.__orgRevision = 4; 0`
    );
    // Bold is open in the chat and on the canvas: it has nothing to use there, so its More menu promotes it.
    expect(await page.getByRole('button', { name: 'Use “Bold” on the canvas' }).count()).toBe(0);
    const item = (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ });
    expect(await item.textContent()).toContain('Apply its whole design to the original conversation, and finish comparing');
    await item.click();
    // The question names where the design goes, what stays and how to take it back.
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    expect(await page.evaluate('window.getConfirm().body')).toBe(
      'This opens “Brand refresh”, the original conversation, in the chat, and replaces its design with the whole design of “Bold”, including its styles, pages, collections, components and media library.'
    );
    expect(await page.evaluate('window.getConfirm().details.map((d) => d.kind + ": " + d.text)')).toEqual([
      'keep: “Bold” stays as it is.',
      'undo: Undo puts back the design “Brand refresh” has now, in one step.',
      `note: Archived conversations stay in the project, and ${FOUND_AGAIN} them.`
    ]);
    // Coastal is the only other variation: Brand refresh, where they started, and Something else, of no branch, are not.
    expect(await page.evaluate('window.getConfirm().remember')).toBe('Archive the other variation: “Coastal”');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    // Brand refresh opened in the chat, its design on the canvas, then Bold's applied to it as one step.
    await expect.poll(() => page.evaluate('window.__adopts.length')).toBe(1);
    expect(await page.evaluate('window.__opened')).toEqual(['c_root']);
    expect(await page.evaluate('window.store.getState().conversation.id')).toBe('c_root');
    expect(await page.evaluate('window.__reviews')).toEqual([['c_bold', 'c_root', 'w1']]);
    expect(await page.evaluate('window.__adopts')).toEqual([{ stamp, selection: { whole: true }, title: 'Bold', opening: 'w1' }]);
    // Nothing is archived until the design is applied.
    expect(await page.evaluate('window.__organized.length')).toBe(0);
    await page.evaluate("window.__adopt({ ok: true, revision: 3, entryId: 'e1' })");
    // Coastal archived at the revision listed, the rest of the organization as it was.
    await expect.poll(() => page.evaluate('window.__organized.length')).toBe(1);
    expect(await page.evaluate('window.__organized[0]')).toEqual([
      { sections: [], inbox: [], pinned: ['c_root'], archived: ['c_coastal'] },
      4,
      'w1'
    ]);
    // Said, and the stage closed, once that is saved.
    expect(await stageOpen()).toBe(true);
    expect((await toasts()).some(([t]) => t.includes('now has the design'))).toBe(false);
    await page.evaluate('window.__saved()');
    await expect
      .poll(toasts)
      .toContainEqual([`“Brand refresh” now has the design of “Bold”. The other variation is archived, and ${FOUND_AGAIN} it.`, 'Undo']);
    // The comparison is over: back to the single canvas.
    await expect.poll(stageOpen).toBe(false);
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
  });

  it('promotes a branch the chat doesn’t have open, archiving nothing unless asked (#5435)', async () => {
    await shown();
    const stamp = { conversationId: 'c_coastal', into: 'c_root', head: 'c'.repeat(64), revision: 2 };
    await page.evaluate(
      `window.__review = { ok: true, stamp: ${JSON.stringify(stamp)}, diff: {} }; window.__adopted = { ok: true, revision: 3, entryId: 'e2' }; 0`
    );
    await (await more('Coastal')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Coastal” to “Brand refresh”?');
    expect(await page.evaluate('window.getConfirm().remember')).toBe('Archive the other variation: “Bold”');
    // Confirmed with the box left unticked.
    await page.evaluate('window.getConfirm().resolve(true, false)');
    await expect.poll(() => page.evaluate('window.__adopts.length')).toBe(1);
    expect(await page.evaluate('window.__opened')).toEqual(['c_root']);
    expect(await page.evaluate('window.__reviews')).toEqual([['c_coastal', 'c_root', 'w1']]);
    expect(await page.evaluate('window.__adopts')).toEqual([{ stamp, selection: { whole: true }, title: 'Coastal', opening: 'w1' }]);
    await expect.poll(toasts).toContainEqual(['“Brand refresh” now has the design of “Coastal”.', 'Undo']);
    expect(await page.evaluate('window.__organized')).toEqual([]);
    await expect.poll(stageOpen).toBe(false);
  });

  it('applies to the first conversation already on the canvas without opening it, asking nothing of others that aren’t there (#5435)', async () => {
    // Brand refresh and one branch, Coastal: Brand refresh is open in the chat and on the canvas.
    await show();
    await page.evaluate(
      "window.__list = window.__list.filter((c) => c.id !== 'c_bold'); window.setState({ conversation: window.__open('c_root'), aiOpen: false }); window.__holds('c_root'); window.setState({ conversationsEdited: 1 })"
    );
    await expect.poll(() => cards().count()).toBe(2);
    const stamp = { conversationId: 'c_coastal', into: 'c_root', head: 'c'.repeat(64), revision: 1 };
    await page.evaluate(
      `window.__review = { ok: true, stamp: ${JSON.stringify(stamp)}, diff: {} }; window.__adopted = { ok: true, unchanged: true, revision: 1 }; 0`
    );
    await (await more('Coastal')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Coastal” to “Brand refresh”?');
    // No other variation to archive: no box, and nothing said of archiving.
    expect(await page.evaluate('[window.getConfirm().remember ?? null, window.getConfirm().details.length]')).toEqual([null, 2]);
    await page.evaluate('window.getConfirm().resolve(true)');
    // Nothing to change: said, with no Undo, and the stage closed all the same, the chat brought forward.
    await expect.poll(toasts).toContainEqual(['“Brand refresh” already has the design of “Coastal”.', undefined]);
    expect(await calls()).toEqual([0, 1, 1, 0]);
    expect(await page.evaluate('window.store.getState().aiOpen')).toBe(true);
    await expect.poll(stageOpen).toBe(false);
  });

  it('keeps the design applied, and its Undo, when the other variations can’t be archived (#5435)', async () => {
    await shown();
    await page.evaluate(
      "window.__review = { ok: true, stamp: {}, diff: {} }; window.__adopted = { ok: true, revision: 3, entryId: 'e1' }; window.__organizing = Promise.reject(new Error('The conversation list changed. Try again.')); window.__organizing.catch(() => {}); 0"
    );
    await (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    await expect
      .poll(toasts)
      .toContainEqual([
        '“Brand refresh” now has the design of “Bold”. The archive change couldn’t be saved: The conversation list changed. Try again.',
        'Undo'
      ]);
    expect(await calls()).toEqual([1, 1, 1, 1]);
    await expect.poll(stageOpen).toBe(false);
  });

  it('applies nothing to the first conversation once its design isn’t known to be on the canvas, or it was deleted meanwhile (#5435)', async () => {
    await shown();
    await page.evaluate(
      "window.__review = { ok: true, stamp: {}, diff: {} }; window.__adopted = { ok: true, revision: 3, entryId: 'e1' }; window.__blocked = ['c_root']; 0"
    );
    await (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    // Opened to be read, the canvas still Bold's: said, with nothing compared, applied or archived, and the stage open.
    await expect.poll(toasts).toContainEqual(['“Bold” wasn’t applied to “Brand refresh”.', undefined]);
    expect(await toasts()).toContainEqual(['The AI is working in another conversation.', 'Try again']);
    expect(await calls()).toEqual([1, 0, 0, 0]);
    expect(await stageOpen()).toBe(true);

    // Opened with the site its saves', but a design it can't read: not known to be Brand refresh's, so nothing either.
    await page.evaluate("window.__blocked = []; window.__unknown = ['c_root']; window.store.setState({ toasts: [] }); 0");
    await (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    await expect.poll(toasts).toContainEqual(['“Bold” wasn’t applied to “Brand refresh”.', undefined]);
    expect(await calls()).toEqual([2, 0, 0, 0]);

    // Deleted while the author was asked: said, nothing applied or archived, and the list read again, which offers to
    // carry on in the branch instead.
    await page.evaluate("window.__unknown = []; window.setState({ conversation: window.__open('c_bold') }); window.__holds('c_bold'); 0");
    await (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    await page.evaluate("window.__deleted = ['c_root']; window.__list = window.__list.filter((c) => c.id !== 'c_root'); 0");
    await page.evaluate('window.getConfirm().resolve(true, true)');
    await expect.poll(toasts).toContainEqual(['“Brand refresh” was deleted meanwhile, so nothing was applied.', undefined]);
    expect(await calls()).toEqual([3, 0, 0, 0]);
    expect(await stageOpen()).toBe(true);
    await expect.poll(async () => (await more('Bold')).getByRole('menuitem', { name: /Carry on in this branch/ }).count()).toBe(1);
  });

  it('finishes a promotion the author confirmed though Design Variations closes meanwhile, leaving a comparison opened since (#5435)', async () => {
    await shown();
    const stamp = { conversationId: 'c_bold', into: 'c_root', head: 'b'.repeat(64), revision: 2 };
    await page.evaluate(
      `window.__review = { ok: true, stamp: ${JSON.stringify(stamp)}, diff: {} }; window.__adopted = { ok: true, revision: 3, entryId: 'e1' }; window.__opening = new Promise((r) => (window.__opened_ = r)); window.__organizing = new Promise((r) => (window.__saved = r)); 0`
    );
    await (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    await expect.poll(() => page.evaluate('window.__opened')).toEqual(['c_root']);
    // The stage closes while Brand refresh opens, as the open itself can close it (taking away a view the first
    // conversation's design doesn't have): what was confirmed is applied all the same, with no stage open.
    await page.evaluate('window.setState({ designVariations: null })');
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
    await page.evaluate('window.__opened_()');
    await expect.poll(() => page.evaluate('window.__organized.length')).toBe(1);
    expect(await page.evaluate('window.__adopts')).toEqual([{ stamp, selection: { whole: true }, title: 'Bold', opening: 'w1' }]);
    // The author compares the family again while the archive saves: no second promotion is offered meanwhile.
    await page.evaluate("window.setState({ designVariations: { opening: 'w1', family: 'c_root' } })");
    await page.getByTestId('design-variations').waitFor();
    await expect
      .poll(async () => (await more('Coastal')).getByRole('menuitem', { name: /Promote to/ }).getAttribute('aria-disabled'))
      .toBe('true');
    await page.keyboard.press('Escape');
    await page.evaluate('window.__saved()');
    // Said with its Undo; the comparison opened since stays, and promotes again.
    await expect
      .poll(toasts)
      .toContainEqual([`“Brand refresh” now has the design of “Bold”. The other variation is archived, and ${FOUND_AGAIN} it.`, 'Undo']);
    expect(await stageOpen()).toBe(true);
    await expect
      .poll(async () => (await more('Coastal')).getByRole('menuitem', { name: /Promote to/ }).getAttribute('aria-disabled'))
      .not.toBe('true');
  });

  it('never archives a variation the author opened in the chat while the design was applied (#5435)', async () => {
    await shown();
    await page.evaluate(
      'window.__review = { ok: true, stamp: {}, diff: {} }; window.__adopted = new Promise((r) => (window.__adopt = r)); 0'
    );
    await (await more('Bold')).getByRole('menuitem', { name: /Promote to “Brand refresh”/ }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply “Bold” to “Brand refresh”?');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    await expect.poll(() => page.evaluate('window.__adopts.length')).toBe(1);
    // Coastal, the variation to archive, is opened while Bold's design goes onto Brand refresh.
    await page.evaluate(
      "window.setState({ conversation: window.__open('c_coastal') }); window.__adopt({ ok: true, revision: 3, entryId: 'e1' })"
    );
    await expect.poll(toasts).toContainEqual(['“Brand refresh” now has the design of “Bold”.', 'Undo']);
    expect(await page.evaluate('window.__organized')).toEqual([]);
  });

  it('carries on in a branch once the first conversation is deleted, naming it rather than a conversation that is gone (#5435)', async () => {
    await shown();
    // Brand refresh deleted elsewhere: the stage reads the list again.
    await page.evaluate("window.__list = window.__list.filter((c) => c.id !== 'c_root'); window.setState({ conversationsEdited: 1 })");
    await expect.poll(() => cards().count()).toBe(2);
    expect(await page.getByRole('menuitem', { name: /Promote to/ }).count()).toBe(0);
    const item = (await more('Coastal')).getByRole('menuitem', { name: /Carry on in this branch/ });
    expect(await item.textContent()).toContain('The original conversation was deleted, so continue here and finish comparing');
    await item.click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Carry on in “Coastal”?');
    expect(await page.evaluate('window.getConfirm().body')).toBe(
      'The original conversation was deleted, so there is none to apply “Coastal” to. “Coastal” opens in the chat instead, with its design on the canvas, to carry on from.'
    );
    expect(await page.evaluate('window.getConfirm().remember')).toBe('Archive the other variation: “Bold”');
    await page.evaluate('window.getConfirm().resolve(true, true)');
    await expect.poll(() => page.evaluate('window.__organized.length')).toBe(1);
    expect(await page.evaluate('window.__organized[0][0].archived')).toEqual(['c_bold']);
    // Coastal opened in the chat with its design on the canvas; nothing compared or applied.
    expect(await page.evaluate('window.__opened')).toEqual(['c_coastal']);
    expect(await page.evaluate('[window.store.getState().conversation.id, window.store.getState().snapshot.canvasBranch]')).toEqual([
      'c_coastal',
      { conversationId: 'c_coastal', known: true }
    ]);
    expect(await calls()).toEqual([1, 0, 0, 1]);
    await expect
      .poll(toasts)
      .toContainEqual([`Carrying on in “Coastal”. The other variation is archived, and ${FOUND_AGAIN} it.`, undefined]);
    await expect.poll(stageOpen).toBe(false);
  });

  it('renames a branch from its card, keeping its page and the chat’s title in step (#5408)', async () => {
    await shown();
    await (await more('Coastal')).getByRole('menuitem', { name: 'Rename…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename branch' });
    const field = dialog.getByRole('textbox', { name: 'Branch name' });
    expect(await field.inputValue()).toBe('Coastal');
    await field.fill('   ');
    await field.press('Enter');
    await expect.poll(() => dialog.textContent()).toContain('A conversation’s name needs some text');
    await field.fill('Coastal Calm');
    await field.press('Enter');
    await expect.poll(() => dialog.count()).toBe(0);
    expect(await page.evaluate('window.__renamed')).toEqual([['c_coastal', 'Coastal Calm', 'w1']]);
    await expect
      .poll(() => page.locator('.variations-card[data-variation="c_coastal"] .variations-card-title').textContent())
      .toBe('Coastal Calm');
    // A name, not a new design: nothing is prepared again.
    expect(await asked()).toHaveLength(3);
    // The branch on the canvas is the chat's own: its title there changes too.
    await (await more('Bold')).getByRole('menuitem', { name: 'Rename…' }).click();
    await dialog.getByRole('textbox', { name: 'Branch name' }).fill('Bold Concrete');
    await dialog.getByRole('button', { name: 'Rename' }).click();
    await expect.poll(() => page.evaluate('window.store.getState().conversation.title')).toBe('Bold Concrete');
    // Held while the AI works, as the conversation manager's Rename is.
    await page.evaluate(`window.store.setState({ aiRuns: { r1: { runId: 'r1', conversationId: 'c_other', status: 'running' } } })`);
    const held = (await more('Coastal Calm')).getByRole('menuitem', { name: /Rename…/ });
    expect(await held.getAttribute('aria-disabled')).toBe('true');
    expect(await held.textContent()).toContain('Can’t rename now: the AI is working.');
  });

  it('deletes a branch from its card once confirmed, as the conversation manager does (#5408)', async () => {
    await shown();
    await page.evaluate(`window.store.setState({ chatUnread: { c_coastal: true, c_other: true }, chatSiteGrants: { c_coastal: true } })`);
    // Asked first, with what stays: the branches forked from the first conversation, for one.
    await (await more('Brand refresh')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await page.evaluate('window.getConfirm().body')).toBe(
      'Only this conversation is deleted. Its 2 branches and your other conversations stay.'
    );
    await page.evaluate('window.getConfirm().resolve(false)');
    // A request that starts while the question is open holds it.
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    await page.evaluate(`window.store.setState({ aiRuns: { r1: { runId: 'r1', conversationId: 'c_other', status: 'queued' } } })`);
    await page.evaluate('window.getConfirm().resolve(true)');
    await page.waitForTimeout(100);
    expect(await page.evaluate('window.__removed')).toEqual([]);
    await page.evaluate('window.store.setState({ aiRuns: {} })');
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    // Two others left to compare: the stage stays, and the question says nothing of closing it.
    expect(await page.evaluate('window.getConfirm().details.map((d) => d.text).join(" ")')).not.toContain('Design Variations closes');
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect.poll(() => page.evaluate('window.__removed')).toEqual([['c_coastal', 'w1']]);
    // Its question said its design stays (main named none lost): main is told, to refuse it if that changed.
    expect(await page.evaluate('window.__removedKept')).toEqual([true]);
    // Its card goes, its preview is let go of, and what the editor kept for it with them.
    await expect.poll(() => cards().count()).toBe(2);
    await expect.poll(released).toEqual(['h1@w1']);
    expect(await page.evaluate('window.store.getState().chatUnread')).toEqual({ c_other: true });
    expect(await page.evaluate('window.store.getState().chatSiteGrants')).toEqual({});
    expect(await page.evaluate('window.store.getState().conversation.id')).toBe('c_bold');
    // Two left of a family of two: neither hides, with nothing to put on in its place, and deleting one leaves nothing to
    // compare, which the question says first.
    const hide = (await more('Brand refresh')).getByRole('menuitem', { name: /Hide from the stage/ });
    expect(await hide.textContent()).toContain('The stage compares 2 branches at least.');
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await page.evaluate('window.getConfirm().details.map((d) => d.text)')).toContain(
      'No other branch is left to compare, so Design Variations closes.'
    );
    await page.evaluate('window.getConfirm().resolve(false)');
  });

  it('says a branch’s design off the canvas goes with it and can’t be reopened, and the canvas’s stays (#5429)', async () => {
    await shown();
    const details = () => page.evaluate<string[]>('window.getConfirm().details.map((d) => d.text)');
    // Coastal's own design is off the canvas, and no other branch keeps it: asked of main as Delete is pressed.
    await page.evaluate("window.__lost = ['c_coastal']");
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await page.evaluate('window.__lostAsked')).toEqual([['c_coastal', 'w1']]);
    expect(await details()).toContain('Its design isn’t the one on the canvas, so it goes too and can’t be reopened.');
    expect(await details()).toContain('The design on the canvas stays, and you can still undo its changes.');
    expect(await details()).not.toContain('Changes the AI made to your site stay, and you can still undo them.');
    await page.evaluate('window.getConfirm().resolve(false)');
    // One whose design main keeps (on the canvas, or another branch's too) promises what it did before.
    await page.evaluate("window.__lost = ['c_other']");
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await details()).toContain('Changes the AI made to your site stay, and you can still undo them.');
    expect((await details()).join(' ')).not.toContain('can’t be reopened');
    await page.evaluate('window.getConfirm().resolve(false)');
    // Unread, it says what goes if its design is off the canvas, never that every change stays.
    await page.evaluate('window.__lost = null');
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await details()).toContain('If its design isn’t the one on the canvas, that goes too and can’t be reopened.');
    expect(await details()).toContain('The design on the canvas stays, and you can still undo its changes.');
    await page.evaluate('window.getConfirm().resolve(false)');
    expect(await page.evaluate('window.__removed')).toEqual([]);
    // Pressed again while main reads it: one question, asked of main once.
    await page.evaluate("window.__lost = ['c_coastal']; window.__lostGate = new Promise((r) => (window.__letGo = r)); null");
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await (await more('Coastal')).getByRole('menuitem', { name: 'Delete…' }).click();
    await page.evaluate('window.__letGo()');
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await page.evaluate('window.__lostAsked.length')).toBe(4);
    // Confirmed, the delete tells main its design was said to go, so main has nothing to refuse it for.
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect.poll(() => page.evaluate('window.__removed')).toEqual([['c_coastal', 'w1']]);
    expect(await page.evaluate('window.__removedKept')).toEqual([false]);
    await expect.poll(() => cards().count()).toBe(2);
    expect(await page.evaluate('window.getConfirm()?.title ?? null')).toBeNull();
  });

  it('closes the stage once the branch on the canvas is deleted from its card, saying so first (#5408)', async () => {
    await shown();
    await (await more('Bold')).getByRole('menuitem', { name: 'Delete…' }).click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Delete this conversation?');
    expect(await page.evaluate('window.getConfirm().details.map((d) => d.text)')).toContain(
      'It’s open in the chat: the chat starts a new conversation in its place, and Design Variations closes.'
    );
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect.poll(() => page.evaluate('window.store.getState().conversation.id')).toBe('c_fresh');
    await expect.poll(() => page.getByTestId('design-variations').count()).toBe(0);
    await expect.poll(released).toEqual(['h0@w1', 'h1@w1', 'h2@w1']);
  });

  it('zooms the stage by a pinch or Ctrl/Cmd+wheel, over its own surface or over a page, as its zoom bar does (#5408)', async () => {
    await shown();
    const zoom = page.getByRole('group', { name: 'Stage zoom' });
    const percent = async () => Number((await zoom.getByRole('button', { name: /reset to 100%/ }).textContent())!.replace('%', ''));
    const scales = async () => (await frameFacts()).map(([, , t]) => Number(/scale\(([\d.]+)\)/.exec(t)![1]));
    const fitted = await percent();
    // An ordinary wheel scrolls; it never zooms.
    const bar = (await zoom.boundingBox())!;
    await page.mouse.move(bar.x - 40, bar.y + bar.height / 2);
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(100);
    expect(await percent()).toBe(fitted);
    // Over the stage's own surface, a notch with Ctrl held zooms in about one step of the bar, and Fit lets go.
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -100);
    await page.keyboard.up('Control');
    await expect.poll(percent).toBeGreaterThan(fitted);
    expect(await zoom.getByRole('button', { name: 'Fit' }).getAttribute('aria-pressed')).toBe('false');
    const once = await percent();
    expect(once).toBeLessThan(fitted * 1.35);
    await expect.poll(async () => (await scales()).every((x) => Math.abs(x * 100 - once) < 1)).toBe(true);
    // Over a page (another site's frame, so the wheel reaches its document): it says how far, and the stage zooms out.
    const frame = (await page.locator('.variations-card[data-variation="c_coastal"] iframe').boundingBox())!;
    await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2);
    await page.keyboard.down('Meta');
    await page.mouse.wheel(0, 100);
    await page.keyboard.up('Meta');
    await expect.poll(percent).toBeLessThan(once);
    // It scrolled no page.
    expect(await frameOf('k1').evaluate('scrollY')).toBe(0);
    // The bar steps on from wherever the pinch left it, to its own next level.
    const out = await percent();
    await zoom.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(percent).toBe([25, 50, 75, 100, 125, 150].find((l) => l > out + 0.5));
    // Nothing is prepared again: the frames are drawn at another scale.
    expect(await asked()).toHaveLength(3);
    // A report that isn't a wheel's zooms nothing.
    const now = await percent();
    await frameOf('k1').evaluate(`say('zoomWheel', { deltaY: -50, deltaMode: 7 }); say('zoomWheel', { deltaY: 'far', deltaMode: 0 })`);
    await page.waitForTimeout(150);
    expect(await percent()).toBe(now);
  });

  it('keeps every artboard where it was as a pinch gives the frames another height, a shorter page stopping short (#5408)', async () => {
    await shown();
    const scrollYs = () => Promise.all(['k0', 'k1', 'k2'].map((k) => frameOf(k).evaluate('Math.round(scrollY)')));
    // Scrolled to the shorter page's end: it follows as far as it goes.
    const end = await frameOf('k2').evaluate<number>('document.documentElement.scrollHeight - innerHeight');
    await page.locator('.variations-card[data-variation="c_root"] .variations-frame').hover();
    await frameOf('k0').evaluate(`window.scrollTo({ top: ${end}, behavior: "instant" })`);
    await expect.poll(scrollYs).toEqual([end, end, end]);
    // Zoomed out over the stage's own surface: every frame is taller inside, so the shorter page's end comes up, and it
    // stops short of where it was. That is no scroll of the author's: the others stay.
    const bar = (await page.getByRole('group', { name: 'Stage zoom' }).boundingBox())!;
    await page.mouse.move(bar.x - 40, bar.y + bar.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, 100);
    await page.keyboard.up('Control');
    await expect.poll(() => frameOf('k2').evaluate<number>('Math.round(scrollY)')).toBeLessThan(end);
    await page.waitForTimeout(300);
    expect((await scrollYs()).slice(0, 2)).toEqual([end, end]);
  });

  it('lets Fit win over a pinch it was asked in the same moment, and zooms out no further than Fit draws (#5408)', async () => {
    await shown();
    const zoom = page.getByRole('group', { name: 'Stage zoom' });
    const fit = zoom.getByRole('button', { name: 'Fit' });
    const percent = async () => Number((await zoom.getByRole('button', { name: /reset to 100%/ }).textContent())!.replace('%', ''));
    await page.evaluate(`(() => {
      const stage = document.querySelector('[data-testid="design-variations"]');
      for (let i = 0; i < 5; i++) stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -40, ctrlKey: true, bubbles: true, cancelable: true }));
      document.querySelector('[data-variations-fit]').click();
    })()`);
    await page.waitForTimeout(150);
    expect(await fit.getAttribute('aria-pressed')).toBe('true');
    // A stage too narrow for three desktop pages at the bar's least: Fit draws them under it, and out from there,
    // nothing moves, and it stays Fit.
    await page.setViewportSize({ width: 960, height: 700 });
    await expect.poll(percent).toBeLessThan(25);
    const before = (await frameFacts()).map(([, , t]) => t);
    await page.evaluate(
      `document.querySelector('[data-testid="design-variations"]').dispatchEvent(new WheelEvent('wheel', { deltaY: 40, ctrlKey: true, bubbles: true, cancelable: true }))`
    );
    await page.waitForTimeout(150);
    expect((await frameFacts()).map(([, , t]) => t)).toEqual(before);
    expect(await fit.getAttribute('aria-pressed')).toBe('true');
  });

  it('never takes a page as ready that another preview announces', async () => {
    await show();
    await expect.poll(async () => (await asked()).length).toBe(3);
    await answer(0);
    await answer(1, 'liar');
    await answer(2);
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(2);
    await page.waitForTimeout(500);
    expect(await page.locator('.variations-card[data-variation="c_coastal"]').getAttribute('data-state')).toBe('loading');
    expect(await frameOf('k1-liar').evaluate('window.__got')).not.toContain('mode:preview');
  });

  it('goes back to a page every design has once the only artboard with the page chosen is taken off', async () => {
    await show();
    await expect.poll(async () => (await asked()).length).toBe(3);
    await answer(0);
    await answer(1, 'no-about');
    await answer(2, 'no-about');
    await expect.poll(() => page.locator('.variations-card[data-state="ready"]').count()).toBe(3);
    const select = page.getByLabel('Page');
    await select.selectOption('p_about');
    await expect.poll(async () => (await asked()).length).toBe(6);
    await answer(3);
    await answer(4, 'missing');
    await answer(5, 'missing');
    await page.getByRole('button', { name: /3 of 3 branches/ }).click();
    await page.getByRole('menu', { name: 'Branches' }).getByRole('menuitemcheckbox', { name: 'Brand refresh' }).click();
    await expect.poll(() => select.inputValue()).toBe('p_home');
    expect(await select.locator('option').allTextContents()).toEqual(['Home (/)']);
    // The two left are asked for that page.
    await expect.poll(async () => (await asked()).length).toBe(8);
    expect((await asked()).slice(6).map((a) => a.request.page)).toEqual([{ pageId: 'p_home' }, { pageId: 'p_home' }]);
  });
  it('waits for a board put back to say what its design has before the page chosen gives way (#5404)', async () => {
    await shown();
    const select = page.getByLabel('Page');
    await select.selectOption('p_about');
    await expect.poll(async () => (await asked()).length).toBe(6);
    await answer(3);
    await answer(4, 'missing');
    await answer(5, 'missing');
    await expect.poll(() => page.locator('.variations-card[data-state="missing"]').count()).toBe(2);
    const toggle = async (name: string) => {
      await page.getByRole('button', { name: /of 3 branches/ }).click();
      await page.getByRole('menu', { name: 'Branches' }).getByRole('menuitemcheckbox', { name }).click();
      await page.keyboard.press('Escape');
    };
    // Coastal taken off and put back (its branch may have the page by now), then the only board with it taken off.
    await toggle('Coastal');
    await expect.poll(() => cards().count()).toBe(2);
    await toggle('Coastal');
    await expect.poll(async () => (await asked()).length).toBe(7);
    await toggle('Brand refresh');
    await expect.poll(() => cards().count()).toBe(2);
    await settled();
    // Nothing gave way to Home: no board is asked for it.
    expect((await asked()).length).toBe(7);
    expect(await askedPages(6)).toEqual([about]);
    // It has the page now: the page chosen stays.
    await answer(6);
    await expect.poll(() => page.locator('.variations-card[data-variation="c_coastal"]').getAttribute('data-state')).toBe('ready');
    await expect.poll(() => select.inputValue()).toBe('p_about');
    await settled();
    expect((await asked()).length).toBe(7);
  });

  it('applies what is ticked of a branch from its artboard, and its whole design once confirmed (#5177)', async () => {
    await shown();
    const review = {
      ok: true,
      stamp: { conversationId: 'c_coastal', into: 'c_bold', head: 'a'.repeat(64), revision: 1 },
      diff: {
        tokens: {
          color: [
            { id: 'color.brand', label: 'Brand', group: 'color', before: '#123456', after: '#0b3d2e' },
            { id: 'color.accent', label: 'Accent', group: 'color', before: '#aaaaaa', after: '#e07a1f' }
          ],
          typography: [],
          spacing: [],
          shape: []
        },
        pages: [
          {
            id: 'p_home',
            title: 'Home',
            route: '/',
            change: 'modified',
            sections: [{ id: 'n_pricing', label: 'Pricing table', change: 'modified', index: 2, components: [], edits: 1 }]
          }
        ],
        definitions: [],
        counts: { color: 2, typography: 0, spacing: 0, shape: 0, pages: 1, sections: 1, components: 0 }
      },
      wholeOnly: []
    };
    const adopted = { ok: true, revision: 2, entryId: 'e1', carried: { components: [], media: ['shore'], styles: [] } };
    await page.evaluate(`window.__review = ${JSON.stringify(review)}; window.__adopted = ${JSON.stringify(adopted)};`);
    // What main says the ticks bring: the section's image.
    await page.evaluate(
      `window.__checked = (sel) => sel.sections ? { ok: true, revision: 1, carried: { components: [], media: ['shore'], styles: [] } } : { ok: true, revision: 1 }`
    );

    // The branch on the canvas has nothing to take onto it, so its card offers no Use.
    const use = (title: string) => page.getByRole('button', { name: `Use “${title}” on the canvas` });
    expect(await use('Bold').count()).toBe(0);
    await use('Coastal').click();
    // Both ways of using it name the branch they change: the one open in the chat (#5407).
    const useMenu = page.getByRole('menu', { name: 'Use “Coastal”' });
    expect(await useMenu.textContent()).toContain('Its styles, pages and components replace those of “Bold”');
    expect(await useMenu.textContent()).toContain('Pick styles, pages or sections to apply to “Bold”');
    await useMenu.getByRole('menuitem', { name: /Choose changes/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Choose changes from “Coastal”' });
    await dialog.getByText('Pricing table').waitFor();
    expect(await dialog.textContent()).toContain('Tick what to apply to “Bold”, the branch open in the chat. “Coastal” stays as it is.');
    // A changed section says what changed in it, apart from its name (#5407).
    expect(await dialog.locator('[data-adopt-section="n_pricing"] [data-adopt-hint]').textContent()).toBe('1 edit');
    expect(await dialog.getByRole('checkbox', { name: 'Pricing table', exact: true }).getAttribute('aria-describedby')).toBeTruthy();
    expect(await dialog.locator('[data-adopt-whole-only]').count()).toBe(0);
    expect(await page.evaluate('window.__reviews')).toEqual([['c_coastal', 'c_bold', 'w1']]);
    const apply = dialog.locator('[data-adopt-apply]');
    expect(await apply.isDisabled()).toBe(true);
    // Each kind of style starts collapsed (#5436): its whole-kind box, its count and a disclosure show, its tokens don't.
    const colors = dialog.locator('[data-adopt-group="color"]');
    const showColors = colors.getByRole('button', { name: 'Show colors changes' });
    expect(await showColors.getAttribute('aria-expanded')).toBe('false');
    expect(await dialog.getByRole('checkbox', { name: 'Brand' }).count()).toBe(0);
    expect(await colors.locator('.adopt-count').textContent()).toBe('0 of 2 changes ticked');
    await dialog.getByRole('checkbox', { name: 'All colors' }).check();
    expect(await colors.locator('.adopt-count').textContent()).toBe('2 of 2 changes ticked');
    expect(await dialog.locator('[data-adopt-style] input:checked').count()).toBe(2);
    // Opened and closed, what is ticked stays ticked, and a long value is clipped with its whole in the tooltip.
    await showColors.click();
    expect(await dialog.getByRole('checkbox', { name: 'Brand' }).isChecked()).toBe(true);
    // A value is one line, never wrapped (#5436): its row keeps the height of a short one.
    expect(await page.evaluate(`getComputedStyle(document.querySelector('[data-adopt-style="color.brand"] .adopt-clip')).whiteSpace`)).toBe(
      'nowrap'
    );
    await colors.getByRole('button', { name: 'Hide colors changes' }).click();
    expect(await dialog.locator('[data-adopt-style] input:checked').count()).toBe(2);
    await showColors.click();
    await dialog.getByRole('checkbox', { name: 'Pricing table' }).check();
    await expect.poll(() => apply.textContent()).toBe('Apply 3 changes');
    // Before applying, the list says what the ticks bring that wasn't ticked.
    const said = dialog.locator('[data-adopt-check]');
    await expect.poll(() => said.textContent()).toContain('They also bring what they need: “shore” from the media library.');
    // A pick main can't apply says why, and can't be applied.
    await page.evaluate(`window.__checked = { ok: false, message: 'The “Promo” component is different here.' }`);
    await dialog.getByRole('checkbox', { name: 'All colors' }).uncheck();
    await expect.poll(() => said.textContent()).toContain('The “Promo” component is different here.');
    expect(await apply.isDisabled()).toBe(true);
    // Put right outside the app, the same ticks are asked about again.
    await page.evaluate(
      `window.__checked = (sel) => sel.sections ? { ok: true, revision: 1, carried: { components: [], media: ['shore'], styles: [] } } : { ok: true, revision: 1 }`
    );
    const asked = (await page.evaluate('window.__checks.length')) as number;
    await dialog.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => said.textContent()).toContain('“shore” from the media library');
    expect(await page.evaluate('window.__checks.length')).toBe(asked + 1);
    expect(await apply.isDisabled()).toBe(false);
    // While the answer for new ticks is still to come, Apply waits for it.
    await page.evaluate(
      `window.__hold = new Promise((r) => (window.__release = r)); const answer = window.__checked; window.__checked = (sel) => window.__hold.then(() => answer(sel));`
    );
    await dialog.getByRole('checkbox', { name: 'All colors' }).check();
    await expect.poll(() => page.evaluate('window.__checks.length')).toBe(asked + 2);
    expect(await apply.isDisabled()).toBe(true);
    await page.evaluate('window.__release()');
    await expect.poll(() => apply.isDisabled()).toBe(false);
    // Changed and changed back before the answer for the change: the old answer doesn't count.
    await page.evaluate('void (window.__hold = new Promise((r) => (window.__release = r)))');
    await dialog.getByRole('checkbox', { name: 'All colors' }).uncheck();
    await expect.poll(() => page.evaluate('window.__checks.length')).toBe(asked + 3);
    await dialog.getByRole('checkbox', { name: 'All colors' }).check();
    await expect.poll(() => page.evaluate('window.__checks.length')).toBe(asked + 4);
    expect(await apply.isDisabled()).toBe(true);
    await page.evaluate('window.__release()');
    await expect.poll(() => apply.isDisabled()).toBe(false);
    // Apply refused as the site moved on, and the same ticks then refused by the check that follows: said once, by the
    // check, and gone once Check again finds them fine.
    // The design it is compared with is asked for again, and the ticks checked against what it says now.
    const moved = { ...review.stamp, revision: 2 };
    await page.evaluate(
      `window.__adopted = { ok: false, stale: true, message: 'Something here changed.' }; window.__checked = { ok: false, message: 'Something here changed.' }; window.__review = ${JSON.stringify({ ...review, stamp: moved })}`
    );
    await apply.click();
    await expect.poll(() => said.textContent()).toContain('Something here changed.');
    expect(await page.evaluate('window.__checkStamps.at(-1)')).toEqual(moved);
    expect(await dialog.getByRole('alert').count()).toBe(0);
    await page.evaluate(
      `window.__checked = (sel) => sel.sections ? { ok: true, revision: 1, carried: { components: [], media: ['shore'], styles: [] } } : { ok: true, revision: 1 }`
    );
    await dialog.getByRole('button', { name: 'Check again' }).click();
    await expect.poll(() => said.textContent()).toContain('“shore” from the media library');
    expect(await dialog.getByText('Something here changed.').count()).toBe(0);
    // Apply refused: said until the ticks change.
    await page.evaluate(`window.__adopted = { ok: false, message: 'Something here changed.' }`);
    await apply.click();
    await dialog.getByText('Something here changed.').waitFor();
    await page.evaluate(`window.__adopted = ${JSON.stringify(adopted)}`);
    await dialog.getByRole('checkbox', { name: 'Pricing table' }).uncheck();
    await dialog.getByText('Something here changed.').waitFor({ state: 'detached' });
    await dialog.getByRole('checkbox', { name: 'Pricing table' }).check();
    await expect.poll(() => said.textContent()).toContain('“shore” from the media library');
    const refusedAt = (await page.evaluate('window.__checks.length')) as number;
    // A check that couldn't be made leaves it to applying, which checks again.
    await page.evaluate(`window.__checked = () => Promise.reject(new Error('Gone'))`);
    await dialog.getByRole('checkbox', { name: 'Brand' }).uncheck();
    await expect.poll(() => page.evaluate('window.__checks.length')).toBe(refusedAt + 1);
    await dialog.getByRole('checkbox', { name: 'Brand' }).check();
    await expect.poll(() => page.evaluate('window.__checks.length')).toBe(refusedAt + 2);
    await expect.poll(() => apply.isDisabled()).toBe(false);
    await apply.click();
    await dialog.waitFor({ state: 'detached' });
    // The refused tries first, then this one.
    expect(await page.evaluate('window.__adopts.length')).toBe(3);
    expect(await page.evaluate('window.__adopts.at(-1)')).toEqual({
      stamp: { ...review.stamp, revision: 2 },
      // Brand ticked again last.
      selection: { tokens: ['color.accent', 'color.brand'], sections: [{ pageId: 'p_home', sectionId: 'n_pricing' }] },
      title: 'Coastal',
      opening: 'w1'
    });
    expect(await page.evaluate('window.store.getState().toasts.map((t) => [t.text, t.action?.label])')).toContainEqual([
      'Applied changes from “Coastal”, with what they need: “shore” from the media library.',
      'Undo'
    ]);

    // The whole design, once the author confirms it.
    await use('Coastal').click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Apply whole design/ })
      .click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply the design of “Coastal”?');
    expect(await page.evaluate('window.getConfirm().body')).toBe(
      'This replaces the design of “Bold”, the branch open in the chat, with the whole design of “Coastal”: its styles, pages, collections, components and media library.'
    );
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect.poll(() => page.evaluate('window.__adopts.length')).toBe(4);
    expect(await page.evaluate('window.__adopts[3].selection')).toEqual({ whole: true });
    // The stage stays open, every artboard with it.
    expect(await cards().count()).toBe(3);

    // Another conversation opened in the chat while the author was asked: nothing is applied to it.
    await use('Coastal').click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Apply whole design/ })
      .click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply the design of “Coastal”?');
    await page.evaluate("window.store.setState((s) => ({ conversation: { ...s.conversation, id: 'c_other' } }))");
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect
      .poll(() => page.evaluate('window.store.getState().toasts.map((t) => t.text)'))
      .toContain('Another conversation is open in the chat now, so nothing was applied.');
    expect(await page.evaluate('window.__adopts.length')).toBe(4);
  });

  it('ticks only the branch’s own colours with all colours, marking those changed on the open branch (#5437)', async () => {
    await shown();
    const review = {
      ok: true,
      stamp: { conversationId: 'c_coastal', into: 'c_bold', head: 'a'.repeat(64), revision: 1 },
      diff: {
        tokens: {
          color: [
            { id: 'color.brand', label: 'Brand', group: 'color', before: '#7e22ce', after: '#e8590c' },
            { id: 'color.accent', label: 'Accent', group: 'color', before: '#aaaaaa', after: '#e07a1f' },
            { id: 'color.background', label: 'Background', group: 'color', before: '#fdf6e3', after: '#ffffff' }
          ],
          typography: [],
          spacing: [],
          shape: []
        },
        pages: [
          {
            id: 'p_home',
            title: 'Home',
            route: '/',
            change: 'modified',
            sections: [{ id: 'n_pricing', label: 'Pricing table', change: 'modified', index: 2, components: [], edits: 1 }]
          }
        ],
        definitions: [],
        counts: { color: 3, typography: 0, spacing: 0, shape: 0, pages: 1, sections: 1, components: 0 }
      },
      wholeOnly: [],
      // Coastal changed its accent; Bold its background; both the brand, and the pricing table.
      sides: {
        tokens: { 'color.brand': 'both', 'color.accent': 'source', 'color.background': 'destination' },
        pages: { p_home: { side: 'both', sections: { n_pricing: 'both' } } }
      }
    };
    await page.evaluate(`window.__review = ${JSON.stringify(review)}; window.__checked = { ok: true, revision: 1 };`);
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Choose changes/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Choose changes from “Coastal”' });
    await dialog.getByText('Pricing table').waitFor();
    expect(await dialog.locator('[data-adopt-compared]').textContent()).toBe(
      'Changes made in “Bold” since the two branched are marked. Ticking a whole kind of style leaves them out, so they stay unless ticked one at a time.'
    );
    const colors = dialog.locator('[data-adopt-group="color"]');
    await dialog.getByRole('checkbox', { name: 'All colors' }).check();
    expect(await colors.locator('.adopt-count').textContent()).toBe('1 of 3 changes ticked');
    await colors.getByRole('button', { name: 'Show colors changes' }).click();
    expect(await dialog.getByRole('checkbox', { name: /Accent/ }).isChecked()).toBe(true);
    expect(await dialog.getByRole('checkbox', { name: /Brand/ }).isChecked()).toBe(false);
    expect(await dialog.getByRole('checkbox', { name: /Background/ }).isChecked()).toBe(false);
    // Each change made on Bold says so, and what ticking it would do.
    const brand = dialog.locator('[data-adopt-style="color.brand"]');
    expect(await brand.locator('.badge').textContent()).toBe('Changed in both');
    expect(await dialog.locator('[data-adopt-side-hint="color.brand"]').textContent()).toBe(
      'Changed in “Bold” too. Ticked, this version replaces that change.'
    );
    expect(await dialog.locator('[data-adopt-side-hint="color.background"]').textContent()).toBe(
      'Changed only in “Bold”. Ticked, it goes back to how both started.'
    );
    expect(await dialog.locator('[data-adopt-side-hint="color.accent"]').count()).toBe(0);
    expect(await dialog.locator('[data-adopt-side-hint="p_home"]').textContent()).toBe(
      'Changed in “Bold” too. Ticked, this version of the page replaces those changes.'
    );
    // Each is said to a screen reader as the box's description, never as part of its name.
    const described = async (name: string | RegExp) => {
      const box = dialog.getByRole('checkbox', { name });
      const ids = ((await box.getAttribute('aria-describedby')) ?? '').split(' ').filter(Boolean);
      return Promise.all(ids.map(async (id) => (await page.locator(`[id="${id}"]`).textContent()) ?? ''));
    };
    expect(await described(/Brand/)).toEqual(['Changed in “Bold” too. Ticked, this version replaces that change.']);
    expect(await dialog.getByRole('checkbox', { name: /Ticked/ }).count()).toBe(0);
    expect(await described('Pricing table')).toContain('Changed in “Bold” too. Ticked, this version replaces that change.');
    // The pick asked about is the branch's own change alone; one made in both is taken only when ticked on its own.
    await expect.poll(() => page.evaluate('window.__checks.at(-1)')).toEqual({ tokens: ['color.accent'] });
    await brand.locator('input').check();
    await expect.poll(() => page.evaluate('window.__checks.at(-1)')).toEqual({ tokens: ['color.accent', 'color.brand'] });
    // Cleared whole, the group leaves the brand as it was ticked.
    await dialog.getByRole('checkbox', { name: 'All colors' }).uncheck();
    expect(await dialog.getByRole('checkbox', { name: /Brand/ }).isChecked()).toBe(true);
    expect(await dialog.getByRole('checkbox', { name: /Accent/ }).isChecked()).toBe(false);
    await dialog.getByRole('button', { name: 'Cancel' }).click();

    // Compared directly, with no starting design both share, the list says so.
    const { sides: _sides, ...direct } = review;
    await page.evaluate(`window.__review = ${JSON.stringify(direct)};`);
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Choose changes/ })
      .click();
    await dialog.getByText('Pricing table').waitFor();
    expect(await dialog.locator('[data-adopt-compared="direct"]').textContent()).toBe(
      '“Coastal” and “Bold” can’t be compared from a starting design both share, so this compares their designs as they are now. A change listed may be one made in “Bold”, which ticking it would undo.'
    );
    await dialog.getByRole('checkbox', { name: 'All colors' }).check();
    expect(await colors.locator('.adopt-count').textContent()).toBe('3 of 3 changes ticked');
  });

  it('applies no whole design whose comparison answers after the canvas passed to another branch (#5398)', async () => {
    await shown();
    const review = { ok: true, stamp: { conversationId: 'c_coastal', into: 'c_bold', head: 'c'.repeat(64), revision: 1 }, diff: {} };
    await page.evaluate(
      "window.__review = new Promise((r) => (window.__compared = r)); window.__adopted = { ok: true, revision: 2, entryId: 'e1' }; 0"
    );
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Apply whole design/ })
      .click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply the design of “Coastal”?');
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect.poll(() => page.evaluate('window.__reviews.length')).toBe(1);
    // A request that waited its turn starts in Brand refresh while the designs are compared: the canvas is its now.
    await page.evaluate("window.__holds('c_root')");
    await page.evaluate(`window.__compared(${JSON.stringify(review)})`);
    await expect
      .poll(() => page.evaluate('window.store.getState().toasts.map((t) => t.text)'))
      .toContain('The canvas holds another conversation’s design now, so nothing was applied.');
    expect(await page.evaluate('window.__adopts.length')).toBe(0);

    // So when it is the chat that moves on while they are compared, the canvas still Bold's.
    await page.evaluate("window.__holds('c_bold'); window.__review = new Promise((r) => (window.__compared = r)); 0");
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Apply whole design/ })
      .click();
    await expect.poll(() => page.evaluate('window.getConfirm()?.title ?? null')).toBe('Apply the design of “Coastal”?');
    await page.evaluate('window.getConfirm().resolve(true)');
    await expect.poll(() => page.evaluate('window.__reviews.length')).toBe(2);
    await page.evaluate("window.setState({ conversation: window.__open('c_root') })");
    await page.evaluate(`window.__compared(${JSON.stringify(review)})`);
    await expect
      .poll(() => page.evaluate('window.store.getState().toasts.map((t) => t.text)'))
      .toContain('Another conversation is open in the chat now, so nothing was applied.');
    expect(await page.evaluate('window.__adopts.length')).toBe(0);
  });

  it('closes Choose changes once the chat opens a conversation whose design can’t be put on the canvas (#5398)', async () => {
    await shown();
    await page.evaluate("window.__review = { ok: false, message: 'The designs could not be compared.' }; 0");
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Choose changes/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Choose changes from “Coastal”' });
    await dialog.waitFor();
    // The chat opens Brand refresh to be read, the site's saves still Bold's: what was being chosen for Bold is not
    // applied there under Brand refresh's chat.
    await page.evaluate("window.setState({ conversation: window.__open('c_root') })");
    await dialog.waitFor({ state: 'detached' });
    expect(await page.evaluate('window.__adopts.length')).toBe(0);
    expect(await page.evaluate('window.__checks.length')).toBe(0);
  });

  it('holds back every style, the group’s own tick included, of a branch on another theme (#5177)', async () => {
    await shown();
    const review = {
      ok: true,
      otherTheme: true,
      stamp: { conversationId: 'c_coastal', into: 'c_bold', head: 'b'.repeat(64), revision: 1 },
      diff: {
        tokens: {
          color: [{ id: 'color.brand', label: 'Brand', group: 'color', before: '#123456', after: '#0b3d2e' }],
          typography: [],
          spacing: [],
          shape: []
        },
        pages: [{ id: 'p_faq', title: 'FAQ', route: '/faq/', change: 'added', sections: [] }],
        definitions: [],
        counts: { color: 1, typography: 0, spacing: 0, shape: 0, pages: 1, sections: 0, components: 0 }
      },
      wholeOnly: [{ kind: 'theme' }]
    };
    // Compared first on the same theme, Brand and the page ticked; then the branch moves to another theme.
    await page.evaluate(
      `window.__review = ${JSON.stringify({ ...review, otherTheme: undefined })}; window.__checked = { ok: true, revision: 1 }; window.__adopted = { ok: true, revision: 2, entryId: 'e2' };`
    );
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    await page
      .getByRole('menu', { name: 'Use “Coastal”' })
      .getByRole('menuitem', { name: /Choose changes/ })
      .click();
    const dialog = page.getByRole('dialog', { name: 'Choose changes from “Coastal”' });
    await dialog.getByRole('button', { name: 'Show colors changes' }).click();
    await dialog.getByRole('checkbox', { name: 'Brand' }).check();
    await dialog.getByRole('checkbox', { name: 'FAQ' }).check();
    await page.evaluate(`window.__review = ${JSON.stringify(review)}`);
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1 } }))');
    await dialog.getByText('is on another theme').waitFor();
    // Its theme is said once, by the styles' own note (#5407).
    expect(await dialog.locator('[data-adopt-whole-only]').count()).toBe(0);
    expect(await dialog.getByRole('checkbox', { name: 'Brand' }).isChecked()).toBe(false);
    // A legend's controls escape its fieldset's disabling: this one is disabled itself.
    expect(await dialog.getByRole('checkbox', { name: 'All colors' }).isDisabled()).toBe(true);
    expect(await dialog.locator('[data-adopt-style] input').isDisabled()).toBe(true);
    // Its pages can still be picked and applied.
    const faq = dialog.getByRole('checkbox', { name: 'FAQ' });
    expect(await faq.isDisabled()).toBe(false);
    expect(await faq.isChecked()).toBe(true);
    const apply = dialog.locator('[data-adopt-apply]');
    await expect.poll(() => apply.isDisabled()).toBe(false);
    await apply.click();
    await dialog.waitFor({ state: 'detached' });
    expect(await page.evaluate('window.__adopts.at(-1).selection')).toEqual({ pages: ['p_faq'] });
  });
  it('says a variation’s request failed rather than that the AI finished with it, until another starts (#5402)', async () => {
    await shown();
    const coastal = card('c_coastal');
    await tellRun('r1', 'c_coastal', 'running');
    await expect.poll(() => coastal.getAttribute('data-run')).toBe('running');
    expect(await coastal.locator('.variations-working').textContent()).toBe('Being made. Updates when the AI finishes.');
    // Its end alone: the card says it failed at once, before its turn's result says why.
    await tellRun('r1', 'c_coastal', 'failed');
    await expect.poll(() => coastal.getAttribute('data-ended')).toBe('failed');
    const status = coastal.getByRole('status').first();
    expect(await status.textContent()).toContain('“Coastal”: the AI’s request in this branch failed');
    expect(await coastal.locator('.variations-ended').textContent()).toBe('The AI’s request failed. Its chat says why.');
    // Its page is prepared again as it ends and as its result is told (the head did not move), and the card never says
    // it is done.
    await answerNext('c_coastal', 'k1');
    await tellResult('r1', 'c_coastal', 'failed', 'The design could not be kept, because this branch moved meanwhile.');
    await expect
      .poll(() => coastal.locator('.variations-ended').textContent())
      .toBe('The design could not be kept, because this branch moved meanwhile.');
    await answerNext('c_coastal', 'k1');
    await expect.poll(() => coastal.getAttribute('data-state')).toBe('ready');
    expect(await status.textContent()).not.toContain('has finished');
    expect(await coastal.locator('.variations-card-badges .badge').allTextContents()).toContain('Failed');
    // The other branches say nothing of it.
    expect(await page.locator('.variations-ended').count()).toBe(1);
    expect(await card('c_root').locator('.variations-status').textContent()).toBe('');
    // Its chat says what happened and can send it again.
    expect(await coastal.getByRole('button', { name: 'Open “Coastal” in chat' }).isVisible()).toBe(true);
    expect(await coastal.getAttribute('data-state')).toBe('ready');
    // Its whole design can still be used or handed on, as it is.
    expect(await coastal.getByRole('button', { name: 'Use “Coastal” on the canvas' }).isVisible()).toBe(true);
    // Sent again, it is being made; once it is, the card says so.
    await tellRun('r2', 'c_coastal', 'running');
    await expect.poll(() => coastal.getAttribute('data-run')).toBe('running');
    expect(await coastal.getAttribute('data-ended')).toBeNull();
    expect(await coastal.locator('.variations-ended').count()).toBe(0);
    await endRun('r2', 'c_coastal', 'completed', 'Done.');
    await answerNext('c_coastal', 'k9');
    await answerNext('c_coastal', 'k9');
    await expect.poll(() => status.textContent()).toBe('“Coastal”: the AI has finished with this branch, and its page shows it.');
    expect(await coastal.getAttribute('data-ended')).toBeNull();
    expect(await coastal.locator('.variations-card-badges .badge').allTextContents()).not.toContain('Failed');
  });

  it('says a variation’s request was stopped, one cancelled while it waited its turn with the stage closed included (#5402)', async () => {
    await shown();
    const root = card('c_root');
    await tellRun('r1', 'c_root', 'queued');
    await expect.poll(() => root.getAttribute('data-run')).toBe('queued');
    // Stopped while the stage is closed, before it started: the stage opened again says so.
    await page.getByRole('button', { name: 'Close Design Variations' }).click();
    await page.getByTestId('design-variations').waitFor({ state: 'detached' });
    await tellRun('r1', 'c_root', 'cancelled');
    await page.evaluate("window.setState({ designVariations: { opening: 'w1', family: 'c_root' } })");
    await page.getByTestId('design-variations').waitFor();
    await expect.poll(() => root.getAttribute('data-ended')).toBe('cancelled');
    const status = root.getByRole('status').first();
    expect(await status.textContent()).toContain('“Brand refresh”: the AI’s request in this branch was stopped');
    expect(await root.locator('.variations-card-badges .badge').allTextContents()).toContain('Stopped');
    expect(await root.locator('.variations-ended').textContent()).toBe('The AI’s request was stopped before it finished.');
    await tellResult('r1', 'c_root', 'cancelled', 'Stopped before it started.');
    await expect.poll(() => root.locator('.variations-ended').textContent()).toBe('Stopped before it started.');
    // Another request filed there speaks for it from then: the one before's result, late, changes nothing.
    await tellRun('r2', 'c_root', 'running');
    await expect.poll(() => root.getAttribute('data-run')).toBe('running');
    await tellResult('r1', 'c_root', 'cancelled', 'Stopped before it started.');
    // Heard at once: the store keeps no end for it.
    expect(await page.evaluate('Object.keys(window.store.getState().aiRunEnds)')).toEqual([]);
    expect(await root.getAttribute('data-ended')).toBeNull();
    expect(await root.locator('.variations-ended').count()).toBe(0);
    expect(await status.textContent()).not.toContain('stopped');
  });

  it('offers to try again on an artboard whose page could not be prepared or shown, and shows it once it is (#5402)', async () => {
    await show();
    await expect.poll(async () => (await asked()).length).toBe(3);
    await answer(0);
    await answer(1, 'refused');
    await answer(2, 'broken');
    const coastal = card('c_coastal');
    const bold = card('c_bold');
    // Main could not prepare it: asked again.
    await expect.poll(() => coastal.getAttribute('data-state')).toBe('problem');
    expect(await coastal.getByRole('alert').textContent()).toContain('The page could not be prepared: the build stopped.');
    await coastal.getByRole('button', { name: 'Try again to show “Coastal”' }).click();
    await expect.poll(async () => (await asked()).length).toBe(4);
    expect((await asked())[3]!.request.source).toEqual({ conversationId: 'c_coastal', at: 'head' });
    await expect.poll(() => coastal.getAttribute('data-state')).toBe('loading');
    // Focus stays on the card, never falling to the page's body as the button goes.
    expect(await page.evaluate(`document.activeElement?.closest('[data-variation]')?.getAttribute('data-variation') ?? null`)).toBe(
      'c_coastal'
    );
    await answer(3);
    await expect.poll(() => coastal.getAttribute('data-state')).toBe('ready');
    // Prepared, but its page could not be shown: loaded again in a frame of its own, the same preview when main has
    // nothing newer.
    await expect.poll(() => bold.getAttribute('data-state')).toBe('problem');
    expect(await bold.getByRole('alert').textContent()).toContain('Home threw as it mounted.');
    const before = await bold.locator('iframe').getAttribute('name');
    // A save prepares every branch again; tried again meanwhile, the reply already on its way is no use.
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: 2 } }))');
    await expect.poll(async () => (await asked()).length).toBe(7);
    await bold.getByRole('button', { name: 'Try again to show “Bold”' }).click();
    await expect.poll(() => bold.getAttribute('data-state')).toBe('loading');
    expect(await bold.locator('iframe').count()).toBe(0);
    await answer(6, 'ok', 'k-stale');
    await expect.poll(async () => (await asked()).length).toBe(8);
    // Prepared afresh, without the handle it let go of.
    expect((await asked())[7]!.request).toEqual({ source: { conversationId: 'c_bold', at: 'head' }, page: { pageId: 'p_home' } });
    expect(await released()).toContain('h2@w1');
    await answer(7);
    await expect.poll(() => bold.getAttribute('data-state')).toBe('ready');
    expect(await bold.locator('iframe').getAttribute('name')).not.toBe(before);
    expect(await bold.locator('iframe').getAttribute('src')).toContain('/k7/');
    // The frame it replaced failing late says nothing of the new one.
    await page.evaluate(`window.__emit('preview:load-failed', { frame: ${JSON.stringify(before)} })`);
    await page.waitForTimeout(200);
    expect(await bold.getAttribute('data-state')).toBe('ready');
    expect(await page.locator('.variations-card [role="alert"]').count()).toBe(0);
    // Waiting for the preview server to run is nothing to try again.
    await page.evaluate("window.setState({ runtime: { state: 'starting' } })");
    await expect.poll(() => page.locator('.variations-card[data-state="problem"]').count()).toBe(3);
    expect(await page.getByRole('alert').first().textContent()).toContain('Waiting for the preview to run…');
    expect(await page.getByRole('button', { name: /Try again/ }).count()).toBe(0);
  });

  it('says a request did part of what was asked, or left it unfinished, rather than that the AI finished (#5402)', async () => {
    await shown();
    const coastal = card('c_coastal');
    const root = card('c_root');
    await tellRun('r1', 'c_coastal', 'running');
    await tellRun('r2', 'c_root', 'running');
    await expect.poll(() => root.getAttribute('data-run')).toBe('running');
    await endRun('r1', 'c_coastal', 'partial', 'Only the colors were changed: the request stopped at its limit.');
    // It kept work: until its new page shows, it is updating, with nothing to take from it yet.
    await expect.poll(() => coastal.getAttribute('data-run')).toBe('updating');
    expect(await coastal.getByRole('button', { name: 'Use “Coastal” on the canvas' }).count()).toBe(0);
    expect(await coastal.locator('.variations-ended').count()).toBe(0);
    await tellRun('r2', 'c_root', 'no-changes');
    await page.evaluate(
      `window.__emit('ai:event', { runId: 'r2', conversationId: 'c_root', kind: 'message', message: { id: 'm_r2', role: 'assistant', text: '', time: '2026-12-10T00:00:00.000Z', runId: 'r2', result: { status: 'no-changes', summary: 'This request is not finished: nothing was changed.', changes: [], validation: [], canUndo: false, incomplete: true } } })`
    );
    await expect.poll(() => coastal.getAttribute('data-ended')).toBe('partial');
    await expect.poll(() => root.locator('.variations-card-badges .badge').allTextContents()).toContain('Not finished');
    expect(await coastal.locator('.variations-card-badges .badge').allTextContents()).toContain('Partly done');
    expect(await coastal.locator('.variations-status').textContent()).toContain('“Coastal”: the AI did part of the request in this branch');
    expect(await root.locator('.variations-status').textContent()).toContain(
      '“Brand refresh”: the AI’s request in this branch is not finished'
    );
    expect(await root.locator('.variations-ended').textContent()).toBe('This request is not finished: nothing was changed.');
    // Their pages shown again, neither says the AI finished.
    await answerNext('c_coastal', 'k5');
    await answerNext('c_root', 'k0');
    await answerNext('c_coastal', 'k5');
    await answerNext('c_root', 'k0');
    await expect.poll(() => coastal.locator('iframe').getAttribute('src')).toContain('/k5/');
    // Shown, it says what it did and can be taken.
    await expect
      .poll(() => coastal.locator('.variations-ended').textContent())
      .toBe('Only the colors were changed: the request stopped at its limit.');
    expect(await coastal.getAttribute('data-run')).toBeNull();
    expect(await coastal.getByRole('button', { name: 'Use “Coastal” on the canvas' }).isVisible()).toBe(true);
    expect(await page.locator('.variations-status').allTextContents()).not.toContainEqual(expect.stringContaining('has finished'));
  });

  it('never says a request it watched is done for how an earlier one ended, and says its own end once heard (#5402)', async () => {
    await shown();
    const coastal = card('c_coastal');
    // An earlier request there finished; this one shows from a read of main's runs, with no status of its own yet.
    await tellRun('r0', 'c_coastal', 'completed');
    await page.evaluate(
      "window.setState({ aiRuns: { r1: { runId: 'r1', status: 'running', mode: 'edit', conversationId: 'c_coastal', target: 'draft' } } })"
    );
    await expect.poll(() => coastal.getAttribute('data-run')).toBe('running');
    // A later read lets go of it before its end arrives: its page is prepared again, and nothing is said of r0.
    await page.evaluate('window.setState({ aiRuns: {} })');
    await answerNext('c_coastal', 'k1');
    await expect.poll(() => coastal.getAttribute('data-run')).toBeNull();
    expect(await coastal.locator('.variations-status').textContent()).toBe('');
    // Its own end, heard after the read.
    await tellRun('r1', 'c_coastal', 'failed');
    await expect.poll(() => coastal.getAttribute('data-ended')).toBe('failed');
  });

  it('says what only the whole design changes instead of nothing to apply, and closes once the chat opens another branch (#5407)', async () => {
    await shown();
    const empty = { tokens: { color: [], typography: [], spacing: [], shape: [] }, fontFamilies: undefined };
    const review = {
      ok: true,
      stamp: { conversationId: 'c_coastal', into: 'c_bold', head: 'c'.repeat(64), revision: 1 },
      diff: {
        ...empty,
        globalCss: true,
        pages: [],
        definitions: [],
        counts: { color: 0, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 }
      },
      wholeOnly: [{ kind: 'header' }, { kind: 'globalCss' }, { kind: 'removedPages', names: ['About'] }]
    };
    await page.evaluate(`window.__review = ${JSON.stringify(review)}; window.__checked = { ok: true, revision: 1 };`);
    const choose = async () => {
      await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
      await page
        .getByRole('menu', { name: 'Use “Coastal”' })
        .getByRole('menuitem', { name: /Choose changes/ })
        .click();
      return page.getByRole('dialog', { name: 'Choose changes from “Coastal”' });
    };
    let dialog = await choose();
    const said = dialog.locator('[data-adopt-whole-only]');
    await said.waitFor();
    expect(await said.textContent()).toBe(
      'Nothing here can be picked on its own: “Coastal” changes the shared header and the custom CSS, and removes the “About” page. To apply those changes to “Bold”, choose Apply whole design… in its Use menu.'
    );
    expect(await dialog.getByText('Nothing to apply').count()).toBe(0);
    expect(await dialog.locator('[data-adopt-apply]').isDisabled()).toBe(true);

    // Beside what can be picked, it is said as well.
    const mixed = {
      ...review,
      diff: {
        ...review.diff,
        pages: [{ id: 'p_faq', title: 'FAQ', route: '/faq/', change: 'added', sections: [] }],
        counts: { ...review.diff.counts, pages: 1 }
      }
    };
    await page.evaluate(`window.__review = ${JSON.stringify(mixed)}`);
    await page.evaluate('window.store.setState((s) => ({ snapshot: { ...s.snapshot, revision: s.snapshot.revision + 1 } }))');
    await dialog.getByRole('checkbox', { name: 'FAQ' }).waitFor();
    expect(await said.textContent()).toBe(
      '“Coastal” also changes the shared header and the custom CSS, and removes the “About” page. Those changes can’t be picked here: to apply them to “Bold” with the rest, choose Apply whole design… in its Use menu.'
    );

    // Renamed as the chat renames it, the branch it applies to is named afresh, as its card is, and what is ticked stays.
    await dialog.getByRole('checkbox', { name: 'FAQ' }).check();
    await page.evaluate(
      "window.__list = window.__list.map((c) => (c.id === 'c_bold' ? { ...c, title: 'Bolder' } : c)); window.store.setState((s) => ({ conversation: { ...s.conversation, title: 'Bolder' }, conversationsEdited: s.conversationsEdited + 1 }))"
    );
    await expect.poll(() => dialog.textContent()).toContain('Tick what to apply to “Bolder”, the branch open in the chat.');
    expect(await said.textContent()).toContain('to apply them to “Bolder” with the rest');
    expect(await dialog.getByRole('checkbox', { name: 'FAQ' }).isChecked()).toBe(true);

    // Another branch opened in the chat while Apply is under way: the answer says what happened, not the switch.
    await expect.poll(() => dialog.locator('[data-adopt-apply]').isDisabled()).toBe(false);
    await page.evaluate('void (window.__adopted = new Promise((r) => (window.__finish = r)))');
    await dialog.locator('[data-adopt-apply]').click();
    await expect.poll(() => page.evaluate('window.__adopts.length')).toBe(1);
    await page.evaluate("window.store.setState({ conversation: window.__open('c_root') })");
    await expect.poll(() => page.evaluate('window.store.getState().conversation.id')).toBe('c_root');
    expect(await dialog.count()).toBe(1);
    expect(await page.evaluate('window.store.getState().toasts.map((t) => t.text)')).not.toContain(
      'Another conversation is open in the chat now, so nothing was applied.'
    );
    await page.evaluate("window.__finish({ ok: false, stale: true, message: 'That changed since it was compared.' })");
    // Refused, it closes then, saying nothing was applied: the ticks are never applied to the other branch.
    await dialog.waitFor({ state: 'detached' });
    await expect
      .poll(() => page.evaluate('window.store.getState().toasts.map((t) => t.text)'))
      .toContain('Another conversation is open in the chat now, so nothing was applied.');
    expect(await page.evaluate('window.__adopts.length')).toBe(1);

    // A Use menu open as the chat opens another branch closes: what it offers named the branch open before.
    await page.evaluate("window.store.setState({ conversation: window.__open('c_bold') })");
    await page.getByRole('button', { name: 'Use “Coastal” on the canvas' }).click();
    const useMenu = page.getByRole('menu', { name: 'Use “Coastal”' });
    await useMenu.waitFor();
    await page.evaluate("window.store.setState({ conversation: window.__open('c_root') })");
    await useMenu.waitFor({ state: 'hidden' });
    await page.evaluate("window.store.setState({ conversation: window.__open('c_bold') })");

    // With nothing between them at all, it says so, naming both.
    await page.evaluate(
      `window.__review = ${JSON.stringify({ ...review, diff: { ...review.diff, globalCss: undefined }, wholeOnly: [] })}`
    );
    dialog = await choose();
    await dialog.getByText('Nothing to apply: “Bolder” already has the design of “Coastal”.').waitFor();
  });
});
