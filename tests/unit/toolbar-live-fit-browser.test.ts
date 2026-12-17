/**
 * The toolbar keeps every control inside the window during a live session (#1342). In the remote shell its end holds
 * Notes, the live session pill ("Collaborator, 2h 00m left") and Leave session, which together take more room than
 * the host's Share and Export, so at 1440px on macOS Leave session was pushed past the window's right edge; a host's
 * live Share pill ("Live, 2h 00m left", its people and waiting counts) is wider than Share too. The real toolbar and
 * the app's own styles run in a real browser, at the widths a laptop gives the window.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { hoverTip } from './app-tip';
import {
  TOOLBAR_DETAIL_ROOM,
  TOOLBAR_FULL_MIN,
  TOOLBAR_GRID_ROOM,
  TOOLBAR_NOTES_LABEL_MIN,
  TOOLBAR_NOTES_LABEL_ROOM,
  TOOLBAR_PUBLISH_STATE_ROOM
} from '../../src/renderer/src/lib/layout';
import { MENU_BUTTON_ROOM } from '@shared/window-chrome';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://toolbar-live-fit.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Toolbar } from ${renderer('panels/Toolbar')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  "const remote = window.__remote ?? { phase: 'idle', ended: null };",
  "const live = window.__live ?? { phase: 'idle', lastError: null };",
  "const key = remote.phase === 'admitted' ? 'remote:' + remote.joinId : 'w1';",
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, remote, live, liveClock: null, snapshot: { state, revision: 1, workspaceKey: key, conflicts: [], recentExports: [], publishStatus: window.__publish, diagnostics: [], history: { canUndo: false, canRedo: false } }, notes: { notes: window.__notes, guestNotes: true, opening: key }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(Toolbar)));"
].join('\n');

/** The preload bridge, on macOS (whose traffic lights take the toolbar's first 70px) unless told otherwise: every call answers nothing. */
const bridge = (platform: string) => `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? ${JSON.stringify(platform)} : any(path ? path + '.' + key : key)),
    apply: () => any('')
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
        name: 'toolbar-live-fit',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('The toolbar did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

type Role = 'collaborator' | 'copy-editor' | 'viewer';
type Fit = { width: number; tier: string | null; overflow: number; clipped: string[]; overlap: number };
type Session = { remote?: Record<string, unknown>; live?: Record<string, unknown>; publish?: Record<string, unknown>; project?: unknown };

/** The exact first widths of the full toolbar are measured against macOS's own fonts; elsewhere the browser's fonts differ. */
const macFonts = process.platform === 'darwin';

describe.skipIf(!browserInstalled)('the toolbar in a live session fits its window (#1342)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  // The pages' clock, fixed, so the pills read the same however long the run takes.
  const NOW = Date.parse('2026-11-28T10:00:00Z');
  const single = createStarterState('business', 'Test Studio', false);
  // A website with a dark palette too: the toolbar also shows Preview colors.
  const dual = { ...single, tokens: { ...single.tokens, colorSchemeMode: 'toggle' } };
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  // Open notes: the toolbar's Notes & tasks counts them, the total beside its word or glyph on the full toolbar.
  const note = (id: string, text: string) => ({
    id,
    text,
    authorName: 'Ann',
    authorRole: 'viewer',
    createdAt: NOW - 60_000,
    pageId: single.site.homePageId,
    target: null,
    resolved: false
  });
  const notes = [note('n1', 'Swap this hero photo'), note('n2', 'Fix the price')];
  // Two hours: the pills read "2h 00m left".
  const ends = NOW + 2 * 3_600_000;
  const guest = (role: Role, patch: Record<string, unknown> = {}): Session => ({
    remote: {
      ...{
        phase: 'admitted',
        joinId: 'j1',
        relayUrl: 'https://relay.test',
        roomId: 'r1',
        displayName: 'Guest',
        hostConnected: true,
        reconnecting: false,
        guestId: 'g1',
        role
      },
      ...{
        projectName: 'A project with a rather long name',
        guestExpiresAt: null,
        sessionExpiresAt: ends,
        relayClockOffsetMs: 0,
        hostRuntime: 'ready',
        previewRevision: 1,
        previewUrl: null
      },
      ...{ previewProblem: null, tooLarge: false, participants: [] },
      ...patch
    }
  });
  const admitted = (guestId: string, displayName: string) => ({
    guestId,
    displayName,
    status: 'admitted',
    role: 'collaborator',
    guestExpiresAt: null,
    colorSlot: 0,
    connected: true
  });
  const waiting = (guestId: string, displayName: string) => ({ guestId, displayName, status: 'pending' });
  // A host's session at its widest: timed, locked, with people in it and more waiting to join.
  const host = (patch: Record<string, unknown> = {}): Session => ({
    live: {
      ...{
        phase: 'active',
        workspaceKey: 'w1',
        runId: 'run-1',
        roomId: 'abcdefghijkmnpqrstuvwxyz',
        inviteUrl: 'http://relay.test/s/abcdefghijkmnpqrstuvwxyz',
        projectName: 'Test Studio'
      },
      ...{ duration: '2h', startedAt: NOW, expiresAt: ends, relayClockOffsetMs: 0, locked: true, previewReady: true, lastError: null },
      participants: [admitted('g1', 'Ann'), admitted('g2', 'Bo'), waiting('g3', 'Cy'), waiting('g4', 'Di')],
      ...patch
    }
  });

  beforeAll(async () => {
    built = await bundle();
    browser = await chromium.launch({ headless: true });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  /**
   * The toolbar at `width`: its tier, how far its content runs past the window, any control not wholly inside it, and
   * how far the start group (the switcher and the save state) runs into the centre group.
   */
  const fit = async (width: number, session: Session = {}, palettes: 'single' | 'dual' = 'single', platform = 'darwin'): Promise<Fit> => {
    await page?.context().close();
    const context = await browser.newContext({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    page = null;
    page = await context.newPage().catch(async (e) => {
      await context.close();
      throw e;
    });
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await page.clock.setFixedTime(NOW);
    const project = json(session.project ?? (palettes === 'dual' ? dual : single));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${bridge(platform)}window.__project = ${project}; window.__notes = ${json(notes)}; window.__publish = ${json(session.publish ?? null)}; window.__remote = ${json(session.remote ?? null)}; window.__live = ${json(session.live ?? null)};</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator(session.remote ? '.remote-leave' : '.export-btn').waitFor();
    // Each fixture shows what it says it does: the session's own pill, and Preview colors with a dark palette.
    // Notes & tasks hangs from beside Redo (#2890): every toolbar carries it, the guest's as Notes.
    expect(await page.locator('.notes-btn').count()).toBe(1);
    // The overflow toolbar keeps Preview colors in its More menu.
    const inMore = (await page.locator('.toolbar').getAttribute('data-tier')) === 'overflow';
    expect(await page.locator('.scheme-btn').count()).toBe(palettes === 'dual' && !inMore ? 1 : 0);
    if (session.remote) {
      const r = session.remote;
      expect(await page.locator(`.remote-pill.${r.reconnecting ? 'reconnecting' : r.hostConnected ? 'live' : 'away'}`).count()).toBe(1);
    } else {
      const kind = session.live ? (session.live.phase === 'reconnecting' ? 'reconnecting' : 'live') : 'idle';
      expect(await page.locator(`.share-btn.${kind}`).count()).toBe(1);
      // Who waits: in words on the full toolbar's pill ("2 waiting") and wherever the actions have a row of their own,
      // a count beside its glyph where the pill is compact.
      if (session.live) {
        const endOwnRow = await page.evaluate(`(() => {
          const end = document.querySelector('.toolbar > .toolbar-end');
          return [...document.querySelectorAll('.toolbar > :is(.toolbar-start, .toolbar-center)')].every((p) => end.offsetTop >= p.offsetTop + p.offsetHeight);
        })()`);
        const words = (await page.locator('.toolbar').getAttribute('data-tier')) === 'full' || endOwnRow;
        expect(
          await page.evaluate(
            `(() => { const b = document.querySelector('.share-btn'); return [b.querySelector('.share-count')?.textContent, b.querySelector('.share-badge')?.textContent, !!b.querySelector('.share-lock')]; })()`
          )
        ).toEqual(['2', words ? '2 waiting' : '2', true]);
      }
    }
    return (await page.evaluate(`(() => {
      const bar = document.querySelector('.toolbar');
      const clipped = [...bar.querySelectorAll('button, label')].filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && (r.left < 0 || r.right > innerWidth + 0.5);
      }).map((el) => el.getAttribute('aria-label') || el.textContent.trim());
      const startEnd = Math.max(...[...bar.querySelectorAll('.toolbar-start :is(button, .save-state)')].map((el) => el.getBoundingClientRect().right));
      const centre = bar.querySelector('.toolbar-center').getBoundingClientRect().left;
      return { width: innerWidth, tier: bar.getAttribute('data-tier'), overflow: Math.max(0, bar.scrollWidth - bar.clientWidth), clipped, overlap: Math.max(0, Math.round(startEnd - centre)) };
    })()`)) as Fit;
  };
  const fits = (r: Fit) => ({ width: r.width, clipped: r.clipped, overflow: r.overflow, overlap: r.overlap });
  const fitted = (width: number) => ({ width, clipped: [], overflow: 0, overlap: 0 });
  /** The toolbar at `width` fits, and at its full toolbar's first width (`full`) it is the full one. */
  const fitsAt = async (width: number, full: number, session: Session, palettes: 'single' | 'dual') => {
    const r = await fit(width, session, palettes);
    expect(fits(r)).toEqual(fitted(width));
    if (width === full) expect(r.tier).toBe('full');
  };

  // A 13" laptop's default 1440px, a smaller laptop's 1366px and 1280px, the width the full toolbar used to start at,
  // and the window's 1100px minimum; then roomy windows the full toolbar fits in whatever the fonts.
  const WIDTHS = [1440, 1366, 1280, 1232, 1100, 1640];
  /** The widths to check a session at: the usual ones, and on macOS its full toolbar's first width with either palette. */
  const widths = (full: number) => (macFonts ? [full, ...WIDTHS] : WIDTHS);

  // The bound target's state beside Publish (#2649): the longest words it says.
  const publish = {
    state: 'changes',
    by: 'host',
    host: 'Cloudflare',
    site: 'a-rather-long-site-name.pages.dev',
    address: 'https://a-rather-long-site-name.pages.dev/',
    publishedAt: '2025-11-12T10:00:00.000Z'
  };

  it('keeps the live site’s state inside the window, in words where there is room and its icon below that (#2649)', async () => {
    for (const session of [{ publish }, { ...host(), publish }]) {
      const kind = session.live ? 'hosting' : 'local';
      const full = TOOLBAR_FULL_MIN[kind];
      for (const palettes of ['single', 'dual'] as const) {
        for (const width of [...widths(full), full + TOOLBAR_PUBLISH_STATE_ROOM[kind]])
          expect(fits(await fit(width, session, palettes))).toEqual(fitted(width));
      }
    }
    await fit(1640, { publish });
    const state = page!.getByTestId('publish-state');
    expect(await state.innerText()).toMatch(/^Edits waiting\n.*2025 on Cloudflare$/);
    expect(await state.getAttribute('title')).toBeNull();
    expect(await state.getAttribute('aria-label')).toContain(
      'Edits waiting. Cloudflare: https://a-rather-long-site-name.pages.dev/. Last published on '
    );
    expect((await hoverTip(page!, state)).name).toContain(
      'Edits waiting. Cloudflare: https://a-rather-long-site-name.pages.dev/. Last published on '
    );
    if (macFonts) {
      const words = TOOLBAR_FULL_MIN.local + TOOLBAR_PUBLISH_STATE_ROOM.local;
      await fit(words, { publish });
      expect(await page!.getByTestId('publish-state').innerText()).toContain('Edits waiting');
      // Below that, its short word alone: never a bare icon.
      await fit(words - 1, { publish });
      expect(await page!.getByTestId('publish-state').innerText()).toBe('Edits');
    }
    await fit(1280, { publish });
    expect(await page!.getByTestId('publish-state').innerText()).toBe('Edits');
    expect(await page!.getByTestId('publish-state').getAttribute('aria-label')).toContain('Edits waiting. Cloudflare:');
    expect(await page!.getByRole('button', { name: 'Publish', exact: true }).count()).toBe(1);
    await fit(1640);
    expect(await page!.getByTestId('publish-state').count()).toBe(0);
  });

  it('keeps Publish changes inside the window beside the live site’s state, at every width (#2650)', async () => {
    const bound = {
      ...publish,
      hostTarget: {
        bindingId: 'hb_0123456789abcdef01234567',
        host: 'Cloudflare',
        site: publish.site,
        provider: 'cloudflare',
        state: publish.state
      }
    };
    for (const session of [{ publish: bound }, { ...host(), publish: bound }]) {
      const kind = session.live ? 'hosting' : 'local';
      const full = TOOLBAR_FULL_MIN[kind];
      for (const palettes of ['single', 'dual'] as const) {
        for (const width of [...widths(full), full + TOOLBAR_PUBLISH_STATE_ROOM[kind]])
          expect(fits(await fit(width, session, palettes))).toEqual(fitted(width));
      }
    }
    for (const width of [1640, 1440, 1100]) {
      await fit(width, { publish: bound });
      expect(await page!.getByRole('button', { name: 'Publish changes', exact: true }).count()).toBe(1);
    }
  });

  it('keeps every control of a collaborator’s toolbar inside the window, Leave session too', async () => {
    for (const palettes of ['single', 'dual'] as const) {
      for (const width of widths(TOOLBAR_FULL_MIN.guest)) await fitsAt(width, TOOLBAR_FULL_MIN.guest, guest('collaborator'), palettes);
    }
    // At 1440px Leave session keeps its place as its icon, and takes a click there.
    const r = await fit(1440, guest('collaborator'));
    expect(r.tier).toBe('compact');
    const leave = page!.getByRole('button', { name: 'Leave session' });
    expect(await leave.innerText()).toBe('');
    await leave.click({ trial: true });
    expect((await fit(1640, guest('collaborator'))).tier).toBe('full');
    expect(await page!.getByRole('button', { name: 'Leave session' }).innerText()).toBe('Leave session');
    // Linux has no traffic lights: the full toolbar's start column keeps a 30px narrower floor there, and the menu
    // button takes its room before it (#1355).
    if (macFonts) {
      const first = TOOLBAR_FULL_MIN.guest - 30 + MENU_BUTTON_ROOM;
      const r = await fit(first, guest('collaborator'), 'dual', 'linux');
      expect(r.tier).toBe('full');
      expect(fits(r)).toEqual(fitted(first));
      expect((await fit(first - 1, guest('collaborator'), 'dual', 'linux')).tier).toBe('compact');
    }
  });

  it('keeps Leave session inside the window for each role and connection state', async () => {
    for (const session of [
      guest('copy-editor'),
      guest('viewer'),
      guest('collaborator', { reconnecting: true }),
      guest('collaborator', { hostConnected: false })
    ]) {
      for (const width of [1440, 1100]) expect(fits(await fit(width, session, 'dual'))).toEqual(fitted(width));
    }
  });

  it('keeps a host’s live Share pill and Export inside the window', async () => {
    for (const session of [host(), host({ phase: 'reconnecting' })]) {
      for (const palettes of ['single', 'dual'] as const) {
        for (const width of widths(TOOLBAR_FULL_MIN.hosting)) await fitsAt(width, TOOLBAR_FULL_MIN.hosting, session, palettes);
      }
    }
    // With no panel buttons in the bar (#2966), the widest live pill still has the full toolbar at 1440px.
    expect((await fit(1440, host())).tier).toBe('full');
    expect((await fit(1640, host())).tier).toBe('full');
    // A host's toolbar at the 1100px minimum puts Preview colors into Zoom's menu, whose trigger still says the scale.
    expect((await fit(1100, host(), 'dual')).tier).toBe('overflow');
    await page!.getByRole('button', { name: /^Zoom: .*; preview colors: / }).click();
    expect(await page!.getByRole('menuitemradio', { name: 'Dark colors' }).count()).toBe(1);
  });

  it('gives a project with no session the full toolbar from its first width, Notes & tasks too', async () => {
    for (const palettes of ['single', 'dual'] as const) {
      for (const width of widths(TOOLBAR_FULL_MIN.local)) await fitsAt(width, TOOLBAR_FULL_MIN.local, {}, palettes);
    }
    expect((await fit(1440)).tier).toBe('full');
    // The Mode group reads Edit and Preview at every width: in full with their glyphs (#2887), and below it the chosen
    // one's alone (#6809), since which mode the canvas is in is the first thing the bar answers.
    const preview = () => page!.getByRole('radiogroup', { name: 'Mode', exact: true }).getByRole('radio', { name: 'Preview', exact: true });
    expect(await preview().innerText()).toBe('Preview');
    expect(await preview().locator('svg').count()).toBe(1);
    const compact = await fit(1100, {}, 'dual');
    expect(compact.tier).toBe('compact');
    expect(await preview().innerText()).toBe('Preview');
    expect(await preview().locator('svg').count()).toBe(0);
    const tray = () => page!.getByRole('radiogroup', { name: 'Mode', exact: true }).boundingBox();
    const before = (await tray())!;
    await page!.evaluate("window.__store.setState({ mode: 'preview' })");
    await expect.poll(() => preview().locator('svg').count()).toBe(1);
    expect(await page!.getByRole('radiogroup', { name: 'Mode', exact: true }).locator('svg').count()).toBe(1);
    // Choosing the other mode never changes the tray's width.
    expect(Math.abs((await tray())!.width - before.width)).toBeLessThanOrEqual(0.5);
    // The chosen glyph takes nothing from the names: the project's still shows at the smallest window.
    await fit(1100);
    if (macFonts) expect(await page!.locator('.toolbar-project .site').isVisible()).toBe(true);
  });

  // A project and page named to about 20 characters each, in a website with a dark palette too.
  const named = (name: string, title: string) => ({
    ...dual,
    site: { ...dual.site, name },
    pages: Object.fromEntries(Object.entries(dual.pages).map(([id, p]) => [id, id === dual.site.homePageId ? { ...p, title } : p]))
  });
  const long = named('Harbour Lane Studios', 'Twenty Char Page Nam');

  it('has no Sidebar, Right panel or AI button at 1280 or 1440px, for every session role (#2966)', async () => {
    const sessions: [string, Session][] = [
      ['local', {}],
      ['host', host()],
      ['collaborator', guest('collaborator')],
      ['copy editor', guest('copy-editor')],
      ['viewer', guest('viewer')]
    ];
    for (const [name, session] of sessions) {
      for (const width of [1280, 1440]) {
        await fit(width, session, 'dual');
        const bar = page!.locator('.toolbar');
        for (const button of ['Sidebar', 'Right panel', 'AI'])
          expect(await bar.getByRole('button', { name: button, exact: true }).count(), `${name} at ${width}: ${button}`).toBe(0);
        expect(await bar.locator('.toolbar-sidebar, .ai-toggle').count(), `${name} at ${width}`).toBe(0);
      }
    }
  });

  /** Whether Notes & tasks shows its count (else a dot), and how many glyphs the Mode group shows. */
  const detail = () =>
    page!.evaluate<[boolean, boolean, number]>(
      `[!!document.querySelector('.toolbar .notes-btn .notes-count-total'), !!document.querySelector('.toolbar .notes-btn .notes-dot'), document.querySelectorAll('.toolbar [role="radiogroup"][aria-label="Mode"] svg').length]`
    );

  it('hangs Notes & tasks beside Redo, its count shown where the names are whole beside it (#2890)', async () => {
    await fit(1440);
    expect(await page!.evaluate(`document.querySelector('.toolbar .notes-btn').previousElementSibling?.getAttribute('aria-label')`)).toBe(
      'Redo'
    );
    expect(await page!.locator('.toolbar .notes-btn').getAttribute('aria-label')).toBe('Notes & tasks, 2 notes open');
    expect(await page!.locator('.toolbar .notes-btn .notes-count-total').innerText()).toBe('2');
    expect(await detail()).toEqual([true, false, 2]);
    // A host's 1440px gives the Share pill the room: a dot, and the chosen mode's glyph alone; with a little more, both again.
    await fit(1440, host());
    expect(await detail()).toEqual([false, true, 1]);
    await fit(1440 + TOOLBAR_DETAIL_ROOM.hosting, host());
    expect(await detail()).toEqual([true, false, 2]);
    // Compact, it is a dot for every session.
    for (const session of [{}, host(), guest('collaborator')]) {
      await fit(1100, session);
      expect(await detail()).toEqual([false, true, 1]);
    }
  });

  it('says Notes in place of its glyph from 1280px in a local project, and once a session has the room (#6809)', async () => {
    const notesButton = () =>
      page!.evaluate<{ word: string; glyph: boolean; count: string; name: string }>(
        `(() => { const b = document.querySelector('.toolbar .notes-btn'); return { word: b.querySelector('.notes-word')?.textContent ?? '', glyph: !!b.querySelector(':scope > svg'), count: b.querySelector('.notes-count-total')?.textContent ?? '', name: b.getAttribute('aria-label') }; })()`
      );
    for (const width of [1280, 1440]) {
      expect(fits(await fit(width, { project: long }, 'dual'))).toEqual(fitted(width));
      expect(await notesButton(), `${width}px`).toEqual({ word: 'Notes', glyph: false, count: '2', name: 'Notes & tasks, 2 notes open' });
    }
    // Narrow, its glyph and a dot.
    for (const width of [1160, 1100]) {
      await fit(width);
      const b = await notesButton();
      expect([b.word, b.glyph, b.name], `${width}px`).toEqual(['', true, 'Notes & tasks, 2 notes open']);
    }
    // The window's own width decides it, whatever its chrome takes: Windows's menu and caption buttons leave the bar
    // compact at 1280px, and it says Notes there too.
    const sessions: [string, number, Session, string][] = [
      ['macOS', TOOLBAR_NOTES_LABEL_MIN, {}, 'darwin'],
      ['Windows', TOOLBAR_NOTES_LABEL_MIN, {}, 'win32'],
      ['Linux', TOOLBAR_NOTES_LABEL_MIN, {}, 'linux'],
      ['hosting', TOOLBAR_FULL_MIN.hosting + TOOLBAR_NOTES_LABEL_ROOM.hosting, host(), 'darwin'],
      ['guest', TOOLBAR_FULL_MIN.guest + TOOLBAR_NOTES_LABEL_ROOM.guest, guest('collaborator'), 'darwin']
    ];
    for (const [kind, from, session, platform] of sessions) {
      await fit(from - 1, session, 'dual', platform);
      expect((await notesButton()).word, `${kind} ${from - 1}px`).toBe('');
      expect(fits(await fit(from, session, 'dual', platform)), kind).toEqual(fitted(from));
      expect(await notesButton(), `${kind} ${from}px`).toMatchObject({ word: 'Notes', glyph: false, count: '2' });
    }
  });

  it('shows a project and a page name of 20 characters in full, and Edit and Preview with their labels, at 1440px, locally and hosting (#2966)', async () => {
    const cases: [number, Session][] = [
      [1440, { project: long }],
      [1440, { ...host(), project: long }],
      [1440 + TOOLBAR_DETAIL_ROOM.hosting, { ...host(), project: long }]
    ];
    for (const [width, session] of cases) {
      const r = await fit(width, session, 'dual');
      expect(r.tier).toBe('full');
      expect(fits(r)).toEqual(fitted(width));
      // Neither name is shortened: each shows all of its text. The room is measured against macOS's fonts; elsewhere the
      // browser's are wider, so only the toolbar's own fit is held there.
      const cut = await page!.evaluate(
        `[...document.querySelectorAll('.toolbar-project .site, .toolbar-page .ellipsis')].map((el) => [el.textContent, el.scrollWidth > el.clientWidth + 0.5])`
      );
      if (macFonts)
        expect(cut, `Toolbar at ${width}px`).toEqual([
          ['Harbour Lane Studios', false],
          ['Twenty Char Page Nam', false]
        ]);
      const mode = page!.getByRole('radiogroup', { name: 'Mode', exact: true });
      expect(await mode.getByRole('radio', { name: 'Edit', exact: true }).innerText()).toBe('Edit');
      expect(await mode.getByRole('radio', { name: 'Preview', exact: true }).innerText()).toBe('Preview');
    }
  });
  it('gives the column grid its toggle only where 20-character names stay whole beside it, for every session (#4514)', async () => {
    const sessions: [keyof typeof TOOLBAR_GRID_ROOM, Session][] = [
      ['local', { project: long }],
      ['hosting', { ...host(), project: long }],
      ['guest', { ...guest('collaborator'), project: long }]
    ];
    for (const [kind, session] of sessions) {
      const from = TOOLBAR_FULL_MIN[kind] + TOOLBAR_GRID_ROOM[kind];
      const toggle = () => page!.locator('.toolbar').getByRole('button', { name: 'Column grid', exact: true }).count();
      const under = await fit(from - 1, session, 'dual');
      expect(under.tier, `${kind} ${from - 1}px`).toBe('full');
      expect(await toggle(), `${kind} ${from - 1}px`).toBe(0);
      const r = await fit(from, session, 'dual');
      expect(await toggle(), `${kind} ${from}px`).toBe(1);
      expect(fits(r)).toEqual(fitted(from));
      // Measured against macOS's fonts, as the names at 1440px are (#2966).
      if (macFonts)
        expect(
          await page!.evaluate(
            `[...document.querySelectorAll('.toolbar-project .site, .toolbar-page .ellipsis')].map((el) => el.scrollWidth > el.clientWidth + 0.5)`
          ),
          `${kind} ${from}px`
        ).toEqual([false, false]);
    }
  });
});
