/**
 * Guests who join a live session under one name are told apart in the host's Share popover (#1796): each waiting
 * request and each guest in the session, by what it shows and by the names of its controls, and a request still shown
 * for a guest who has gone keeps its name, so the one waiting after it is never shown under the same name beside it.
 * The real Share control and the app's own styles run in a real browser.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { controlHeights } from './control-heights';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://share-same-name.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { ShareControl } from ${renderer('panels/SharePopover')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', leftTab: 'layers', pageId: state.site.homePageId, live: window.__live, liveClock: null, shareOpen: true, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [], history: { canUndo: false, canRedo: false } }, selection: null }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h(ShareControl)));"
].join('\n');

/** The preload bridge: every call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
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
        name: 'share-same-name',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Share did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('guests who share a name in Share (#1796)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const NOW = Date.parse('2026-11-28T10:00:00Z');
  const project = createStarterState('business', 'Test Studio', false);
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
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
  const live = (participants: unknown[]) => ({
    ...{
      phase: 'active',
      workspaceKey: 'w1',
      runId: 'run-1',
      roomId: 'abcdefghijkmnpqrstuvwxyz',
      inviteUrl: 'http://relay.test/s/abcdefghijkmnpqrstuvwxyz',
      projectName: 'Test Studio'
    },
    ...{
      duration: '2h',
      startedAt: NOW,
      expiresAt: NOW + 7_200_000,
      relayClockOffsetMs: 0,
      locked: false,
      guestNotes: false,
      previewReady: true,
      lastError: null,
      ai: {}
    },
    participants
  });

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

  const open = async (participants: unknown[]): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 1000 }, reducedMotion: 'reduce' });
    const p = await context.newPage();
    page = p;
    errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    await p.clock.setFixedTime(NOW);
    await p.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__live = ${json(live(participants))};</script><script src="/app.js"></script></body>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.locator('.share-popover').waitFor();
    return p;
  };
  const labels = (p: Page, selector: string) =>
    p.evaluate<Array<string | null>>(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => el.getAttribute('aria-label'))`
    );
  const names = (p: Page, selector: string) => p.locator(`${selector} .live-name strong`).allInnerTexts();

  it('names each guest in the session apart, in what it shows and in its controls', async () => {
    const p = await open([admitted('g1', 'Clara Copy'), admitted('g2', 'Clara Copy')]);
    expect(await names(p, '.live-roster')).toEqual(['Clara Copy', 'Clara Copy (2)']);
    // Access, AI and Remove sit behind each row's More (#3071), which is named apart too.
    expect(await labels(p, '.live-roster button.live-more')).toEqual(['More for Clara Copy', 'More for Clara Copy (2)']);
    await p.getByRole('button', { name: 'More for Clara Copy', exact: true }).click();
    await p.getByRole('button', { name: 'More for Clara Copy (2)', exact: true }).click();
    expect(await labels(p, '.live-roster button.live-remove')).toEqual([
      'Remove from session, Clara Copy',
      'Remove from session, Clara Copy (2)'
    ]);
    expect(await labels(p, '.live-roster select')).toEqual([
      'Role for Clara Copy',
      'Access for Clara Copy',
      'AI requests for Clara Copy',
      'Role for Clara Copy (2)',
      'Access for Clara Copy (2)',
      'AI requests for Clara Copy (2)'
    ]);
  });

  it('names each waiting request apart, and keeps a request gone from the roster under its own name while it shows', async () => {
    const p = await open([waiting('g1', 'Clara Copy'), waiting('g2', 'Clara Copy')]);
    expect(await names(p, '.live-waiting')).toEqual(['Clara Copy', 'Clara Copy (2)']);
    expect(await labels(p, '.live-waiting .live-answers')).toEqual(['Answer Clara Copy', 'Answer Clara Copy (2)']);
    // The first gives up: their request stays a moment, saying so, and the one still waiting keeps its number.
    await p.evaluate(`window.__store.setState({ live: ${json(live([waiting('g2', 'Clara Copy')]))} })`);
    await p.locator('.live-waiting .live-row.settled').waitFor();
    expect(await names(p, '.live-waiting')).toEqual(['Clara Copy', 'Clara Copy (2)']);
    expect(await labels(p, '.live-waiting .live-row.settled')).toEqual([expect.stringMatching(/^Clara Copy: /)]);
    expect(await labels(p, '.live-waiting .live-answers')).toEqual(['Answer Clara Copy (2)']);
  });

  it('offers Live session, Client review and Contributors as peer ways to share, each opening its own (#4210, #5313)', async () => {
    const p = await open([]);
    await p.evaluate(`window.__store.setState({ live: { phase: 'idle', lastError: null } })`);
    const dialog = p.getByRole('dialog', { name: 'Share', exact: true });
    await dialog.waitFor();
    const tabs = dialog.getByRole('tablist', { name: 'Ways to share' }).getByRole('tab');
    expect(await tabs.allInnerTexts()).toEqual(['Live session', 'Client review', 'Contributors']);
    const selected = () => dialog.locator('[role="tab"][aria-selected="true"]').innerText();
    // Live session first, where focus begins; Tab goes on into its panel.
    expect(await selected()).toBe('Live session');
    await expect.poll(() => p.evaluate('document.activeElement?.getAttribute("role")')).toBe('tab');
    expect(await p.evaluate('document.activeElement?.textContent?.trim()')).toBe('Live session');
    expect(await dialog.getByRole('tabpanel').innerText()).toContain('only while SiteOrigin Studio stays open');
    // A length chosen stays chosen while the other ways are looked at.
    await dialog.getByRole('radio', { name: '8 hours' }).click();
    await dialog.getByRole('tab', { name: 'Contributors' }).click();
    await dialog.getByRole('tab', { name: 'Live session' }).click();
    expect(await dialog.getByRole('radio', { name: '8 hours' }).getAttribute('aria-checked')).toBe('true');

    // Client review: its own words and button, which opens the Client review dialog (#5931).
    await dialog.getByRole('tab', { name: 'Client review' }).click();
    expect(await selected()).toBe('Client review');
    const review = dialog.getByRole('tabpanel', { name: 'Client review' });
    expect(await review.innerText()).toContain('without a live session');
    expect(await dialog.getByRole('button', { name: 'Start live session' }).count()).toBe(0);
    await review.getByRole('button', { name: 'Choose review pages…' }).click();
    expect(await p.evaluate('window.__store.getState().modal?.kind')).toBe('client-review');
    expect(await p.evaluate('window.__store.getState().shareOpen')).toBe(false);
    // Focus waits on the Share button, where the dialog it opens returns it.
    expect(await p.evaluate('document.activeElement?.classList.contains("share-btn")')).toBe(true);

    // Opened again, it shows the way last chosen, where the keyboard starts; the arrow keys move between them.
    await p.evaluate(`window.__store.setState({ modal: null, shareOpen: true })`);
    await dialog.waitFor();
    expect(await selected()).toBe('Client review');
    const focused = () => p.evaluate('document.activeElement?.getAttribute("role") + ":" + document.activeElement?.textContent?.trim()');
    await expect.poll(focused).toBe('tab:Client review');
    await p.keyboard.press('ArrowRight');
    expect(await selected()).toBe('Contributors');
    expect(await focused()).toBe('tab:Contributors');
    // Every tab names a panel that is there, the chosen one alone shown.
    expect(
      await p.evaluate(
        `[...document.querySelectorAll('.share-popover [role="tab"]')].map((t) => { const panel = document.getElementById(t.getAttribute('aria-controls') ?? ''); return [panel?.getAttribute('role'), panel?.hidden]; })`
      )
    ).toEqual([
      ['tabpanel', true],
      ['tabpanel', true],
      ['tabpanel', false]
    ]);
    const writers = dialog.getByRole('tabpanel', { name: 'Contributors' });
    expect(await writers.innerText()).toContain('up to 30 days');
    await writers.getByRole('button', { name: 'Contributor links…' }).click();
    expect(await p.evaluate('window.__store.getState().modal')).toEqual({ kind: 'contributors', opening: 'w1' });
    expect(await p.evaluate('window.__store.getState().shareOpen')).toBe(false);
    expect(await p.evaluate('document.activeElement?.classList.contains("share-btn")')).toBe(true);

    // And back to Live session, where Start is again; Escape puts Share away, focus on its button.
    await p.evaluate(`window.__store.setState({ modal: null, shareOpen: true })`);
    await dialog.getByRole('tab', { name: 'Live session' }).click();
    expect(await dialog.getByRole('button', { name: 'Start live session' }).count()).toBe(1);
    await p.keyboard.press('Escape');
    await expect.poll(() => p.evaluate('window.__store.getState().shareOpen')).toBe(false);
    await expect.poll(() => p.evaluate('document.activeElement?.classList.contains("share-btn")')).toBe(true);
  });

  describe('the published website’s address (#6848)', () => {
    const URL_ = 'https://harbour-lane.example/';
    const target = (over: Record<string, unknown> = {}) => ({
      bindingId: 'b1',
      host: 'Cloudflare',
      site: 'harbour-lane.example',
      provider: 'cloudflare',
      url: URL_,
      state: 'live',
      publishedAt: '2026-11-27T10:00:00Z',
      ...over
    });
    const ofHost = (over: Record<string, unknown> = {}) => {
      const hostTarget = target(over);
      return { state: hostTarget.state, by: 'host', host: 'Cloudflare', site: hostTarget.site, address: URL_, hostTarget };
    };
    const changes = { pages: [{ id: 'p1', title: 'Home' }], entries: [], shared: [] };
    const idle = async (publishStatus: unknown, more: Record<string, unknown> = {}): Promise<Page> => {
      const p = await open([]);
      await p.evaluate(
        `window.__copied = [];
         Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => void window.__copied.push(t) } });
         window.__store.setState((s) => ({ live: { phase: 'idle', lastError: null }, snapshot: { ...s.snapshot, publishStatus: ${json(publishStatus)}, ...${json(more)} } }))`
      );
      await p.getByRole('dialog', { name: 'Share', exact: true }).waitFor();
      return p;
    };
    const section = (p: Page) => p.getByRole('region', { name: 'Published website' });
    const setStatus = (p: Page, status: unknown) =>
      p.evaluate(`window.__store.setState((s) => ({ snapshot: { ...s.snapshot, publishStatus: ${json(status)} } }))`);

    it('copies the address the host serves, whichever way to share shows', async () => {
      const p = await idle(ofHost());
      expect(await section(p).innerText()).toContain(URL_);
      expect(await section(p).innerText()).toContain('keeps working after you close SiteOrigin Studio');
      // The session's own length is still explained above it (#3778).
      expect(await p.getByRole('tabpanel').innerText()).toContain('You can extend it while it runs.');
      for (const way of ['Client review', 'Contributors']) {
        await p.getByRole('tab', { name: way }).click();
        expect(await section(p).isVisible()).toBe(true);
      }
      await section(p).getByRole('button', { name: 'Copy published address' }).click();
      await section(p).getByRole('button', { name: 'Copied' }).waitFor();
      expect(await p.evaluate('window.__copied')).toEqual([URL_]);
      expect(await section(p).getByRole('status').innerText()).toBe('Copied to the clipboard.');
      await p.getByRole('tab', { name: 'Live session' }).click();
    });

    it('says what visitors see while edits wait, a publish is unconfirmed or under way, or its check failed', async () => {
      const p = await idle(ofHost({ state: 'changes', changes }));
      const said = () => section(p).innerText();
      const SEEN = 'Visitors see the last published version.';
      expect(await said()).toContain(SEEN);
      expect(await said()).toContain('aren’t live yet');
      // Hand-written files alone wait the same.
      await setStatus(p, ofHost({ state: 'changes', changes: { pages: [], entries: [], shared: [], authored: true } }));
      await expect.poll(said).toContain(SEEN);
      // Never heard to finish, or rolled back: which version is there isn't known, so neither is claimed.
      await setStatus(p, ofHost({ state: 'changes' }));
      await expect.poll(said).toContain('can’t tell which version visitors see');
      expect(await said()).not.toContain(SEEN);
      // A failed check puts what visitors get in doubt, edits waiting or not.
      await setStatus(p, ofHost({ state: 'changes', changes, checkFailed: 'Visitors are asked to sign in.' }));
      await expect.poll(said).toContain('found a problem');
      expect(await said()).not.toContain(SEEN);
      await setStatus(p, ofHost({ provider: 'web-server' }));
      await expect.poll(said).toContain('the address you gave for your web server');
      // Only a publish of this project's live site counts as one under way.
      const run = (over: Record<string, unknown>) =>
        p.evaluate(
          `window.__store.setState({ hostingRun: ${json({ id: 'r1', opening: 'w1', busy: true, host: 'Cloudflare', ...over })} })`
        );
      await setStatus(p, ofHost());
      for (const other of [{ preview: {} }, { opening: 'w2' }, { busy: false }]) {
        await run(other);
        await expect.poll(said).toContain('keeps working');
      }
      await run({});
      await expect.poll(said).toContain('is being published');
      expect(await section(p).getByRole('button', { name: 'Copy published address' }).count()).toBe(1);
    });

    it('waits for the first publish to finish, keeping the keyboard in Share as Publish goes', async () => {
      const p = await idle(null);
      await section(p).getByRole('button', { name: 'Publish…' }).focus();
      await p.evaluate(`window.__store.setState({ hostingRun: { id: 'r1', opening: 'w1', busy: true, host: 'Cloudflare' } })`);
      await expect.poll(() => section(p).innerText()).toContain('once it is live');
      expect(await section(p).getByRole('button').count()).toBe(0);
      await expect.poll(() => p.evaluate('!!document.querySelector(".share-popover")?.contains(document.activeElement)')).toBe(true);
    });

    it('leads to Publish before the first publish, and never offers another address in its place', async () => {
      // A host, or a repository, chosen with nothing sent there; then no host at all, with a Public URL typed in Site details.
      const unsent = {
        state: 'never',
        by: 'git',
        host: 'Git',
        site: 'github.com/harbour/site',
        address: 'https://github.com/harbour/site'
      };
      for (const status of [ofHost({ state: 'never', publishedAt: undefined }), unsent, null]) {
        const p = await idle(status, { state: { ...project, site: { ...project.site, baseUrl: 'https://typed.example' } } });
        expect(await section(p).innerText()).not.toMatch(/https?:/);
        expect(await section(p).getByRole('button', { name: 'Copy published address' }).count()).toBe(0);
        await section(p).getByRole('button', { name: 'Publish…' }).click();
        expect(await p.evaluate('window.__store.getState().modal')).toEqual({ kind: 'export' });
        expect(await p.evaluate('window.__store.getState().shareOpen')).toBe(false);
        expect(await p.evaluate('document.activeElement?.classList.contains("share-btn")')).toBe(true);
        await p.context().close();
      }
    });

    it('never offers a Git repository as the website’s address, and says nothing it can’t know read-only', async () => {
      const repo = 'https://github.com/harbour/site.git';
      const p = await idle({ state: 'live', by: 'git', host: 'Git', site: 'github.com/harbour/site', address: repo, branch: 'main' });
      expect(await section(p).innerText()).toContain('copy the address there');
      expect(await section(p).innerText()).not.toContain('github.com');
      expect(await section(p).getByRole('button').count()).toBe(0);
      await p.evaluate('window.__store.setState((s) => ({ snapshot: { ...s.snapshot, publishStatus: null, readOnly: true } }))');
      await section(p).waitFor({ state: 'detached' });
    });

    it('keeps a long address inside the popover and reachable in a short window', async () => {
      const long = `https://${'harbour-lane-studio-'.repeat(6)}site.example/`;
      const p = await idle(ofHost({ url: long, state: 'changes', changes }));
      await p.setViewportSize({ width: 900, height: 420 });
      const copy = section(p).getByRole('button', { name: 'Copy published address' });
      // Reached from the way chosen by Tab alone, past its panel, and pressed there.
      const onCopy = () => copy.evaluate((el) => el === el.ownerDocument.activeElement);
      for (let i = 0; i < 12 && !(await onCopy()); i++) await p.keyboard.press('Tab');
      expect(await onCopy()).toBe(true);
      await p.keyboard.press('Enter');
      await section(p).getByRole('button', { name: 'Copied' }).waitFor();
      expect(await p.evaluate('window.__copied')).toEqual([long]);
      expect(
        await p.evaluate('(() => { const el = document.querySelector(".share-popover"); return el.scrollWidth - el.clientWidth; })()')
      ).toBe(0);
    });
  });

  it('draws Copy link as tall as the invite link (#3389)', async () => {
    const p = await open([]);
    await expect.poll(() => controlHeights(p.locator('.share-link'))).toEqual([26, 26]);
  });
});
