/**
 * A viewer's window in another computer's live session (#4324), in a real browser with the app's own styles: the host's
 * preview through the guest's loopback address, followed through the host's changes and the viewer's own navigation,
 * and the project's pinned notes, read with where each is and left on the page the preview shows. A viewer is never
 * sent the project, so nothing here has one.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://remote-viewer.test';
const PREVIEW = 'http://preview.remote-viewer.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { RemoteViewer } from ${renderer('RemoteViewer')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  "flushSync(() => useStore.setState({ screen: 'welcome', snapshot: null, remote: window.__remote, remotePresence: window.__presence }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(RemoteViewer)));"
].join('\n');

/**
 * The preload bridge: the remote calls are recorded and answered by the page's `__answer`, and each listener is kept
 * so the test can say what the main process would.
 */
const BRIDGE = `
  window.__calls = [];
  window.__listeners = {};
  window.__emit = (channel, payload) => (window.__listeners[channel] || []).forEach((cb) => cb(payload));
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') {
        (window.__listeners[args[0]] ||= []).push(args[1]);
        return () => (window.__listeners[args[0]] = window.__listeners[args[0]].filter((cb) => cb !== args[1]));
      }
      if (path.startsWith('remote.')) {
        window.__calls.push([path, ...args]);
        return Promise.resolve(window.__answer(path, args));
      }
      return any('');
    }
  });
  window.builder = any('');
`;

/**
 * The host's preview as the guest's loopback server passes it on: each page has the editor's bridge in the small, as
 * far as a viewer reads it: it says it is ready, and on which page, under the frame's name, and keeps the mode it is
 * told. A link goes to another page.
 */
const PREVIEW_PAGE = (path: string) => `<!doctype html><meta charset="utf-8"><title>${path}</title>
<body><h1>Page ${path}</h1><a id="about" href="/about">About</a>
<button id="tab" type="button">Team</button>
<script>
  const say = (type, payload) =>
    parent.postMessage({ protocolVersion: 1, sessionId: window.name, navigationId: 'd1.0', revision: 0, type, payload }, '*');
  // A page that moves without loading again (a tab, a filter) says where it is now.
  document.getElementById('tab').addEventListener('click', () => {
    history.pushState(null, '', '/team-tab');
    say('navigated', { path: location.pathname });
  });
  window.__mode = null;
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m && m.sessionId === window.name && m.type === 'mode') window.__mode = m.payload.mode;
  });
  if (window.name) say('ready', { path: location.pathname, title: document.title });
</script>`;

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
        name: 'remote-viewer',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('the viewer did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const admitted = (extra: Record<string, unknown> = {}) => ({
  phase: 'admitted',
  joinId: 'join-1',
  relayUrl: 'http://relay.localhost:8787',
  roomId: 'abcdefghijkmnpqrstuvwxyz',
  displayName: 'Sarah',
  hostConnected: true,
  reconnecting: false,
  guestId: 'g-1',
  role: 'viewer',
  projectName: 'Harbour Lane Studio',
  guestExpiresAt: null,
  sessionExpiresAt: Date.now() + 3_600_000,
  relayClockOffsetMs: 0,
  hostRuntime: null,
  previewRevision: null,
  previewUrl: `${PREVIEW}/`,
  previewProblem: null,
  tooLarge: false,
  participants: [],
  ...extra
});

const NOTES = {
  notes: [
    {
      id: 'n1',
      text: 'Swap this hero photo',
      authorName: 'Ann',
      authorRole: 'viewer',
      createdAt: 1,
      pageId: 'p_home',
      target: null,
      resolved: false
    },
    { id: 'n2', text: 'Fixed the price', authorName: 'Bo', authorRole: 'collaborator', createdAt: 2, pageId: 'p_home', resolved: true }
  ],
  guestNotes: true,
  places: { n1: 'Home', n2: 'Home' },
  paths: { n1: '/', n2: '/' }
};

describe.skipIf(!browserInstalled)('a viewer’s window in a live session (#4324)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  let previewLoads: string[];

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

  /** Where the host is, as its presence says, from the start. */
  const hostAt = (previewPath: string) => ({
    joinId: 'join-1',
    host: { pageId: null, viewportWidth: 1280, selection: null, previewPath },
    guests: {},
    activity: {}
  });
  const open = async (remote: Record<string, unknown> = admitted(), presence: unknown = null) => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    previewLoads = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.route(`${PREVIEW}/**`, async (route) => {
      const path = new URL(route.request().url()).pathname;
      previewLoads.push(path);
      // A page the preview takes its time over; one with no bridge (a page the preview could not serve as the site).
      if (path.startsWith('/slow')) await new Promise((r) => setTimeout(r, 3000));
      if (path.startsWith('/plain'))
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<!doctype html><h1>Plain ${path}</h1>` });
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: PREVIEW_PAGE(path) });
    });
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__remote = ${JSON.stringify(remote)}; window.__presence = ${JSON.stringify(presence)}; window.__notes = ${JSON.stringify(NOTES)};
          window.__answer = (path, args) => {
            if (path === 'remote.notes') return window.__notes;
            if (path === 'remote.addNote') return window.__holdNote ? new Promise(() => {}) : { ok: true };
            return null;
          };</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.remote-viewer').waitFor();
  };
  /** Each note a list shows: its words, then who left it and where. */
  const noteTexts = (list: ReturnType<Page['locator']>) =>
    list
      .locator('.remote-viewer-note-item')
      .evaluateAll((items) =>
        (items as unknown as Array<{ children: ArrayLike<{ textContent: string | null }> }>).map((li) =>
          Array.from(li.children, (c) => c.textContent)
        )
      );
  const frameName = () => page.locator('.remote-viewer-stage iframe').getAttribute('name');
  /** The host goes to `previewPath`, as its presence says. */
  const hostMoves = (previewPath: string) =>
    page.evaluate(
      (at) =>
        (globalThis as unknown as { __store: { setState(s: unknown): void } }).__store.setState({
          remotePresence: {
            joinId: 'join-1',
            host: { pageId: null, viewportWidth: 1280, selection: null, previewPath: at },
            guests: {},
            activity: {}
          }
        }),
      previewPath
    );
  const noteLabel = () => page.locator('.remote-viewer-note-form label').textContent();
  const previewFrame = async () => page.frame({ name: (await frameName())! })!;

  it('shows the host’s preview in the visitor’s mode, follows the viewer’s navigation and loads it again on each change', async () => {
    await open();
    expect(await page.getByRole('heading', { name: 'Harbour Lane Studio', level: 1 }).count()).toBe(1);
    expect(await page.textContent('.remote-viewer-bar .remote-pill')).toMatch(/^Viewer, /);
    expect(await page.getByRole('button', { name: 'Leave session' }).count()).toBe(1);
    // A viewer has no project on its way.
    expect(await page.locator('.remote-viewer-banner').count()).toBe(0);
    // The frame is the canvas's own kind: named for its bridge, and as sandboxed.
    const frame = page.locator('.remote-viewer-stage iframe');
    expect(await frame.getAttribute('src')).toBe(`${PREVIEW}/`);
    expect(await frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');
    expect(await frameName()).toMatch(/^so-/);
    // Ready, it is told it shows the page as a visitor sees it, so its links are followed.
    await expect
      .poll(async () => (await previewFrame()).evaluate(() => (globalThis as unknown as { __mode: string }).__mode))
      .toBe('preview');
    await expect.poll(() => frame.getAttribute('class')).toBe('shown');
    // A note is left on the page the frame says it shows.
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/)');

    // The viewer follows a link: the page it is on now is the one a reload shows, and the one a note is left on. The
    // link is loaded once, by the frame itself: the frame is not sent there again.
    await (await previewFrame()).click('#about');
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/about)');
    await page.waitForTimeout(300);
    expect(previewLoads).toEqual(['/', '/about']);
    expect(await frame.getAttribute('src')).toBe(`${PREVIEW}/`);
    // The page moves without loading again: it is there now, and nothing is loaded.
    await (await previewFrame()).click('#tab');
    await expect.poll(noteLabel).toBe('Leave a note on this page (/team-tab)');
    await page.waitForTimeout(300);
    expect(previewLoads).toEqual(['/', '/about']);
    const before = await frameName();
    await page.evaluate(() => {
      const store = (globalThis as unknown as { __store: { getState(): { remoteReload: { seq: number } }; setState(s: unknown): void } })
        .__store;
      store.setState({ remoteReload: { seq: store.getState().remoteReload.seq + 1, revision: 9 } });
    });
    await expect.poll(frameName).not.toBe(before);
    expect(await frame.getAttribute('src')).toBe(`${PREVIEW}/team-tab`);
    await expect.poll(() => previewLoads).toEqual(['/', '/about', '/team-tab']);
    await expect
      .poll(async () => (await previewFrame()).evaluate(() => (globalThis as unknown as { __mode: string }).__mode))
      .toBe('preview');
  });

  it('opens where the host is', async () => {
    await open(admitted(), hostAt('/services'));
    expect(await page.locator('.remote-viewer-stage iframe').getAttribute('src')).toBe(`${PREVIEW}/services`);
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/services)');
    expect(previewLoads).toEqual(['/services']);
  });

  it('goes where the host goes while following, and stays where the viewer is once it is not', async () => {
    await open();
    await page.locator('.remote-viewer-stage iframe.shown').waitFor();
    const setHostPath = (previewPath: string) =>
      page.evaluate(
        (at) =>
          (globalThis as unknown as { __store: { setState(s: unknown): void } }).__store.setState({
            remotePresence: {
              joinId: 'join-1',
              host: { pageId: null, viewportWidth: 1280, selection: null, previewPath: at },
              guests: {},
              activity: {}
            }
          }),
        previewPath
      );
    expect(await page.getByLabel('Follow the host').isChecked()).toBe(true);
    await setHostPath('/services');
    await expect.poll(() => page.locator('.remote-viewer-stage iframe').getAttribute('src')).toBe(`${PREVIEW}/services`);
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/services)');
    // Not following, the host's moves leave the preview where it is; following again takes it to the host.
    await page.getByLabel('Follow the host').uncheck();
    await setHostPath('/contact');
    await page.waitForTimeout(200);
    expect(await page.locator('.remote-viewer-stage iframe').getAttribute('src')).toBe(`${PREVIEW}/services`);
    await page.getByLabel('Follow the host').check();
    await expect.poll(() => page.locator('.remote-viewer-stage iframe').getAttribute('src')).toBe(`${PREVIEW}/contact`);
    // A note begun on a page stays on it while the host takes the preview elsewhere.
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/contact)');
    await page.locator('.remote-viewer-note-form textarea').fill('Opening hours are wrong');
    await setHostPath('/team');
    await expect.poll(() => page.locator('.remote-viewer-stage iframe').getAttribute('src')).toBe(`${PREVIEW}/team`);
    await page.waitForTimeout(200);
    expect(await page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/contact)');
    await page.getByRole('button', { name: 'Send note' }).click();
    await expect.poll(() => page.locator('.remote-viewer-note-form textarea').inputValue()).toBe('');
    const added = await page.evaluate(() =>
      (globalThis as unknown as { __calls: unknown[][] }).__calls.filter((c) => c[0] === 'remote.addNote')
    );
    expect(added).toEqual([
      ['remote.addNote', 'join-1', expect.objectContaining({ text: 'Opening hours are wrong', previewPath: '/contact' })]
    ]);
    // Sent, the next note is on the page the preview shows.
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/team)');
  });

  for (const [ending, kept] of [
    [{ reason: 'ended', message: 'The host ended the live session.' }, true],
    [{ reason: 'left', message: 'You left the live session.' }, false]
  ] as const)
    it(`${kept ? 'keeps' : 'lets go of'} a note not sent when the session ${ending.reason === 'left' ? 'is left' : 'ends'}`, async () => {
      await open();
      await page.locator('.remote-viewer-note-form textarea').fill('  The map pin is in the wrong street ');
      await page.evaluate(
        (ended) =>
          (globalThis as unknown as { __store: { setState(s: unknown): void } }).__store.setState({ remote: { phase: 'idle', ended } }),
        ending
      );
      await expect.poll(() => page.locator('.remote-viewer').count()).toBe(0);
      const unsent = await page.evaluate(() =>
        (globalThis as unknown as { __store: { getState(): { unsentTexts: Array<Record<string, unknown>> } } }).__store
          .getState()
          .unsentTexts.map(({ label, text, why, project, uncertain }) => ({ label, text, why, project, uncertain }))
      );
      expect(unsent).toEqual(
        // Never sent, it is known not to have arrived.
        kept
          ? [
              {
                label: 'Note',
                text: 'The map pin is in the wrong street',
                why: ending.message,
                project: 'Harbour Lane Studio',
                uncertain: undefined
              }
            ]
          : []
      );
    });

  it('keeps a note on its way when the session ends as one that may have reached the host', async () => {
    await open();
    await page.evaluate(() => ((globalThis as unknown as { __holdNote: boolean }).__holdNote = true));
    await expect.poll(noteLabel).toBe('Leave a note on this page (/)');
    await page.locator('.remote-viewer-note-form textarea').fill('The phone number is out of date');
    await page.getByRole('button', { name: 'Send note' }).click();
    await page.evaluate(() =>
      (globalThis as unknown as { __store: { setState(s: unknown): void } }).__store.setState({
        remote: { phase: 'idle', ended: { reason: 'ended', message: 'The host ended the live session.' } }
      })
    );
    await expect.poll(() => page.locator('.remote-viewer').count()).toBe(0);
    const unsent = await page.evaluate(
      () =>
        (globalThis as unknown as { __store: { getState(): { unsentTexts: Array<Record<string, unknown>> } } }).__store.getState()
          .unsentTexts
    );
    expect(unsent).toMatchObject([{ label: 'Note', text: 'The phone number is out of date', uncertain: true }]);
  });

  it('keeps the spinner over a page still on its way, and a note left meanwhile is on it', async () => {
    await open();
    await page.locator('.remote-viewer-stage iframe.shown').waitFor();
    // The host goes to a page the preview takes its time over, just after the first one loaded.
    await hostMoves('/slow');
    await expect.poll(() => page.locator('.remote-viewer-loading').count()).toBe(1);
    expect(await noteLabel()).toBe('Leave a note on this page (/slow)');
    // Past the time the page before it had to say it was ready: the one still loading is not shown for it.
    await page.waitForTimeout(1800);
    expect(await page.locator('.remote-viewer-loading').count()).toBe(1);
    await page.locator('.remote-viewer-stage iframe.shown').waitFor({ timeout: 5000 });
  });

  it('never shows a page still on its way for the page before it, which never said it was ready', async () => {
    await open(admitted(), hostAt('/plain'));
    await expect.poll(() => previewLoads).toEqual(['/plain']);
    expect(await noteLabel()).toBe('Leave a note on this page (/plain)');
    // Loaded, it would be shown in a moment for want of a bridge: the host moves on first.
    await page.waitForTimeout(400);
    await hostMoves('/slow');
    await expect.poll(noteLabel).toBe('Leave a note on this page (/slow)');
    await page.waitForTimeout(1600);
    expect(await page.locator('.remote-viewer-loading').count()).toBe(1);
    await page.locator('.remote-viewer-stage iframe.shown').waitFor({ timeout: 5000 });
  });

  it('says the project is on its way to a guest made more than a viewer, or too large to come, over the preview', async () => {
    await open(admitted({ role: 'copy-editor' }));
    expect(await page.textContent('.remote-viewer-banner')).toBe('Opening Harbour Lane Studio…');
    await page.locator('.remote-viewer-stage iframe.shown').waitFor();
    await page.evaluate(() => {
      const store = (globalThis as unknown as { __store: { getState(): { remote: object }; setState(s: unknown): void } }).__store;
      store.setState({ remote: { ...store.getState().remote, tooLarge: true } });
    });
    await expect
      .poll(() => page.textContent('.remote-viewer-banner'))
      .toMatch(/too large to share .* You can go on following its preview\.$/);
    expect(await page.locator('.remote-viewer-stage iframe.shown').count()).toBe(1);
  });

  it('shows a page that never says it is ready, once it has loaded', async () => {
    await open();
    await page.unroute(`${PREVIEW}/**`);
    await page.route(`${PREVIEW}/**`, (route) =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><h1>Starting…</h1>' })
    );
    await page.evaluate(() => {
      const store = (globalThis as unknown as { __store: { getState(): { remoteReload: { seq: number } }; setState(s: unknown): void } })
        .__store;
      store.setState({ remoteReload: { seq: store.getState().remoteReload.seq + 1, revision: 9 } });
    });
    await expect.poll(() => page.locator('.remote-viewer-loading').count()).toBe(1);
    await expect.poll(() => page.locator('.remote-viewer-stage iframe').getAttribute('class'), { timeout: 5000 }).toBe('shown');
    expect(await page.locator('.remote-viewer-loading').count()).toBe(0);
  });

  it('lists the notes with where each is, and leaves one on the page the preview shows', async () => {
    await open();
    await expect.poll(() => noteTexts(page.locator('.remote-viewer-note-list').first())).toEqual([['Swap this hero photo', 'Ann, Home']]);
    expect(await page.textContent('.remote-viewer-done summary')).toBe('Resolved (1)');
    await expect.poll(() => page.locator('.remote-viewer-note-form label').textContent()).toBe('Leave a note on this page (/)');
    const send = page.getByRole('button', { name: 'Send note' });
    expect(await send.isDisabled()).toBe(true);
    await page.getByLabel('Leave a note on this page (/)').fill('The phone number is out of date');
    await send.click();
    await expect.poll(() => page.locator('.remote-viewer-note-form textarea').inputValue()).toBe('');
    const added = await page.evaluate(() =>
      (globalThis as unknown as { __calls: unknown[][] }).__calls.filter((c) => c[0] === 'remote.addNote')
    );
    expect(added).toEqual([
      ['remote.addNote', 'join-1', { text: 'The phone number is out of date', previewPath: '/', viewportWidth: 980 }]
    ]);
    // The host's notes change: the list follows, and turned off, the form gives way to saying so.
    await page.evaluate(
      (notes) =>
        (globalThis as unknown as { __emit(c: string, p: unknown): void }).__emit('remote:notes', {
          joinId: 'join-1',
          notes: { ...notes, guestNotes: false, notes: [{ ...notes.notes[0], text: 'Swap the hero photo for the kiln' }] }
        }),
      NOTES
    );
    await expect
      .poll(() => noteTexts(page.locator('.remote-viewer-note-list')))
      .toEqual([['Swap the hero photo for the kiln', 'Ann, Home']]);
    expect(await page.locator('.remote-viewer-note-form').count()).toBe(0);
    expect(await page.textContent('.remote-viewer-notes')).toContain('The host has turned off notes from guests.');
  });

  it('copies the notes as a checklist with where each is (#4033)', async () => {
    await open();
    await expect.poll(() => page.locator('.remote-viewer-note-list').count()).toBeGreaterThan(0);
    await page.evaluate(
      "window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })"
    );
    await page.getByRole('button', { name: 'Copy notes as text' }).click();
    await expect.poll(() => page.evaluate('window.__copied')).toBe('- [ ] Swap this hero photo (Home)\n- [x] Fixed the price (Home)');
  });

  it('says why the host’s preview cannot be shown, and shows it again once it can', async () => {
    await open(admitted({ hostRuntime: 'error' }));
    expect(await page.textContent('.remote-viewer-stage')).toContain('The host’s preview has a problem.');
    expect(await page.locator('.remote-viewer-stage iframe').count()).toBe(0);
    await page.evaluate(() => {
      const store = (globalThis as unknown as { __store: { getState(): { remote: object }; setState(s: unknown): void } }).__store;
      store.setState({ remote: { ...store.getState().remote, hostRuntime: 'ready' } });
    });
    await page.locator('.remote-viewer-stage iframe.shown').waitFor();
  });
});
