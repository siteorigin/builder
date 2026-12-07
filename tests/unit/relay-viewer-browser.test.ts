/**
 * Waits on the viewer's own page go through selectors or polls from here: its policy refuses `eval`, which Playwright
 * needs to poll a predicate written as a string. The preview's pages have no such policy.
 *
 * The guest's viewer in a real headless browser, against the relay in Cloudflare's local simulator: a guest opens the
 * invite link, asks to join, waits, is let in, and watches the host's site in the frame, while the test plays the host
 * over the relay's own protocol and answers the preview requests that frame makes. The viewer is on
 * `relay.localhost:<port>` and each room's preview on `p-<label>.relay.localhost:<port>`, so the preview cookie works
 * as it does in production.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { roomPreviewOrigin } from '../../src/shared/live/relay-url';
import { answerPreview, openRoom, reconnectHost, startRelay, wait, type HostPeer, type OpenedRoom, type Relay } from './relay-harness';

const browserInstalled = existsSync(chromium.executablePath());
const enc = (text: string) => new TextEncoder().encode(text);

let relay: Relay;
let browser: Browser;
let origin: string;

beforeAll(async () => {
  if (!browserInstalled) return;
  relay = await startRelay({ HOST_RECONNECT_GRACE_MS: '60000' });
  origin = await relay.browserOrigin();
  browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await relay?.dispose();
}, 60_000);

/** The host's site, by path, which a test may change between reloads. */
type Site = Map<string, string>;

const page = (title: string, extra = '') =>
  `<!doctype html><html><head><title>${title}</title></head><body><h1>${title}</h1><nav><a href="/">Home</a> <a href="/about/">About</a></nav>${extra}</body></html>`;

/**
 * Play the host's preview server: answer every preview request the room's host socket is sent from `site`, until
 * stopped. `host()` names the host's current socket, which changes when the host reconnects.
 */
function serve(host: () => HostPeer, site: Site) {
  let stopped = false;
  const asked: string[] = [];
  void (async () => {
    while (!stopped) {
      const request = host().take('preview:request', () => true);
      if (request) {
        asked.push(request.target);
        const html = site.get(request.target.split('?')[0]);
        if (html === undefined)
          answerPreview(host(), request.requestId, { status: 404, headers: [['content-type', 'text/plain']], body: enc('Not found') });
        else
          answerPreview(host(), request.requestId, {
            headers: [['content-type', request.target.endsWith('.txt') ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8']],
            body: enc(html)
          });
      }
      await wait(10);
    }
  })();
  return { asked, stop: () => (stopped = true) };
}

interface Scene {
  room: OpenedRoom;
  host: HostPeer;
  previewOrigin: string;
  context: BrowserContext;
  tab: Page;
  site: Site;
  server: ReturnType<typeof serve>;
  done: () => Promise<void>;
}

/** A room, its host serving `site`, and a guest's tab open on the invite link; `init` runs first in each of its pages. */
async function scene(options: { site?: Site; duration?: '2h' | '30m'; init?: string } = {}): Promise<Scene> {
  const room = await openRoom(relay, { projectName: 'Acme Bakery', duration: options.duration });
  const site =
    options.site ??
    new Map([
      ['/', page('Home')],
      ['/about/', page('About')]
    ]);
  const s = { room, host: room.host } as Scene;
  s.site = site;
  s.server = serve(() => s.host, site);
  s.previewOrigin = await roomPreviewOrigin(origin, room.roomId);
  s.context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  if (options.init) await s.context.addInitScript(options.init);
  s.tab = await s.context.newPage();
  await s.tab.goto(`${origin}/s/${room.roomId}`);
  s.done = async () => {
    s.server.stop();
    await s.context.close();
    s.host.close();
  };
  return s;
}

/** Ask to join under `name`, and wait for the host to hear of it. */
async function ask(s: Scene, name = 'Ann') {
  await s.tab.fill('#name', name);
  await s.tab.click('#join-button');
  const roster = await s.host.next('room:roster');
  const pending = roster.participants.find((p) => p.status === 'pending' && p.displayName === name.trim().replace(/\s+/g, ' '));
  expect(pending, 'the host hears of the request').toBeTruthy();
  return pending!.guestId;
}

/** The host lets the guest in; resolves once the frame shows the host's site. */
async function admit(
  s: Scene,
  guestId: string,
  role: 'viewer' | 'copy-editor' | 'collaborator' = 'viewer',
  guestExpiresAt: number | null = null
) {
  s.host.send('host-to-relay', { type: 'guest:admit', guestId, role, guestExpiresAt });
  await s.host.next('room:roster');
  await s.tab.waitForSelector('#connection[data-state="live"]');
  return preview(s);
}

/** The preview frame, once it is on a page of the site. */
async function preview(s: Scene): Promise<Frame> {
  for (let i = 0; i < 200; i++) {
    const frame = s.tab.frames().find((f) => f.url().startsWith(s.previewOrigin));
    if (frame) {
      await frame.waitForSelector('h1');
      return frame;
    }
    await wait(25);
  }
  throw new Error('No preview frame');
}

/** Wait for `check`, asked from here: the viewer's policy refuses the eval a page-side wait needs. */
async function poll(check: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await wait(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

const heading = async (s: Scene) => (await preview(s)).textContent('h1');
const frameCount = (s: Scene) => s.tab.locator('iframe').count();

describe.skipIf(!browserInstalled)('the guest’s viewer', { timeout: 30_000 }, () => {
  it('says nothing to the frame before the site is in it', async () => {
    // Until its first page arrives, the frame is a blank page of the viewer's own origin: a message for the preview's
    // origin is refused there, which Firefox and Safari report as an error. Anything posted to it is recorded.
    const s = await scene({
      init: `(() => {
        if (window.top !== window) return;
        const blank = (window.__blankPosts = []);
        window.__blankWatched = 0;
        const read = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get;
        Object.defineProperty(HTMLIFrameElement.prototype, 'contentWindow', { configurable: true, get() {
          const win = read.call(this);
          try {
            if (win && win.location.href === 'about:blank' && !win.__watched) {
              const post = win.postMessage.bind(win);
              win.__watched = true;
              window.__blankWatched++;
              win.postMessage = (message, target) => (blank.push(message && message.type), post(message, target));
            }
          } catch {}
          return win;
        } });
      })();`
    });
    try {
      await admit(s, await ask(s));
      await wait(300);
      const seen = await s.tab.evaluate(() => {
        const page = globalThis as unknown as { __blankPosts: string[]; __blankWatched: number };
        return { __blankPosts: page.__blankPosts, __blankWatched: page.__blankWatched };
      });
      // The watch was on: the viewer read its frame's window while the frame was still blank.
      expect(seen.__blankWatched).toBeGreaterThan(0);
      expect(seen.__blankPosts).toEqual([]);
    } finally {
      await s.done();
    }
  });

  it('asks for a name, waits for the host, and shows nothing of the site until the guest is let in', async () => {
    const s = await scene();
    try {
      expect(await s.tab.textContent('h1')).toBe('Join the live session');
      // A name that is only spaces is not sent.
      await s.tab.fill('#name', '   ');
      await s.tab.click('#join-button');
      expect(await s.tab.isVisible('#name-error')).toBe(true);
      await wait(200);
      expect(s.host.has('room:roster')).toBe(false);

      await ask(s, '  Ann   Lee ');
      await s.tab.waitForSelector('[data-phase="pending"]');
      expect(await s.tab.textContent('#screen-title')).toBe('Waiting for the host');
      expect(await s.tab.textContent('#screen-text')).toContain('Ann Lee');
      expect(await frameCount(s)).toBe(0);
      // The preview itself turns the guest away until the host lets them in, and shows nothing of the site.
      const direct = await s.tab.evaluate(async (url) => {
        const response = await fetch(url, { credentials: 'include' }).catch(() => null);
        return response ? { status: response.status, body: await response.text() } : null;
      }, `${s.previewOrigin}/`);
      // Cross-origin with no CORS: the fetch itself fails, which is the browser keeping the response from the page.
      expect(direct === null || direct.status === 401).toBe(true);
      const outsider = await browser.newContext();
      const response = await (await outsider.newPage()).goto(`${s.previewOrigin}/`);
      expect(response!.status()).toBe(401);
      expect(await response!.text()).not.toContain('Home');
      await outsider.close();
      expect(s.server.asked).toEqual([]);
    } finally {
      await s.done();
    }
  });

  it('shows the live site once admitted, behind a cookie only the preview origin holds, and reloads the page the guest is on', async () => {
    const s = await scene({
      site: new Map([
        ['/', page('Home')],
        ['/about/', page('About', '<div style="height:4000px"></div><p id="end">End</p>')]
      ])
    });
    try {
      const guestId = await ask(s);
      let frame = await admit(s, guestId);
      expect(await frame.textContent('h1')).toBe('Home');
      // The site may not navigate the viewer away from its own page.
      expect(await s.tab.getAttribute('iframe', 'sandbox')).not.toContain('allow-top-navigation');
      expect(await s.tab.textContent('#site-title')).toBe('Acme Bakery');
      expect(await s.tab.textContent('#role')).toBe('Viewer');
      expect(await s.tab.textContent('#time')).toMatch(/^Ends in (1h 59m|2h 00m)$/);
      const cookies = await s.context.cookies(s.previewOrigin);
      expect(cookies).toHaveLength(1);
      expect(cookies[0]).toMatchObject({
        name: 'so_preview',
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
        domain: new URL(s.previewOrigin).hostname
      });
      // The viewer's own origin holds nothing.
      expect(await s.context.cookies(origin)).toEqual([]);

      // The guest browses on their own, scrolls, and the host changes the page.
      await frame.click('a[href="/about/"]');
      await s.tab.waitForSelector('iframe');
      frame = await preview(s);
      await frame.waitForFunction(`document.querySelector('h1')?.textContent === 'About'`);
      await frame.evaluate(`window.scrollTo(0, 1500)`);
      s.site.set('/about/', page('About, updated', '<div style="height:4000px"></div>'));
      s.host.send('host-to-relay', { type: 'preview:reload' });
      for (let i = 0; i < 100 && (await heading(s).catch(() => null)) !== 'About, updated'; i++) await wait(50);
      frame = await preview(s);
      expect(await frame.textContent('h1')).toBe('About, updated');
      expect(new URL(frame.url()).pathname).toBe('/about/');
      await frame.waitForFunction(`window.scrollY === 1500`);
    } finally {
      await s.done();
    }
  });

  it('follows the host’s page and width, lets the guest browse on their own, and resizes to each preset', async () => {
    const s = await scene();
    try {
      // The host is already on a page when the guest comes in: the guest starts there.
      s.host.send('host-to-relay', {
        type: 'presence:update',
        presence: { pageId: 'pg_about', viewportWidth: 834, selection: null, previewPath: '/about/' }
      });
      const guestId = await ask(s);
      let frame = await admit(s, guestId);
      expect(await frame.textContent('h1')).toBe('About');
      expect(await frame.evaluate<number>(`window.innerWidth`)).toBe(834);

      s.host.send('host-to-relay', {
        type: 'presence:update',
        presence: { pageId: 'pg_home', viewportWidth: 1280, selection: null, previewPath: '/' }
      });
      await s.tab.waitForSelector('#live-session[data-frame-width="1280"]', { state: 'attached' });
      for (let i = 0; i < 100 && (await heading(s).catch(() => null)) !== 'Home'; i++) await wait(50);
      frame = await preview(s);
      expect(await frame.textContent('h1')).toBe('Home');
      expect(await frame.evaluate<number>(`window.innerWidth`)).toBe(1280);

      // A preset changes only the width: the guest still follows the host's page, until they stop following.
      await s.tab.click('[data-viewport="mobile"]');
      expect(await s.tab.isChecked('#follow')).toBe(true);
      await frame.waitForFunction(`window.innerWidth === 390`);
      await s.tab.uncheck('#follow');
      s.host.send('host-to-relay', {
        type: 'presence:update',
        presence: { pageId: 'pg_about', viewportWidth: 1024, selection: null, previewPath: '/about/' }
      });
      await wait(400);
      expect(await (await preview(s)).textContent('h1')).toBe('Home');
      await s.tab.click('[data-viewport="tablet"]');
      await (await preview(s)).waitForFunction(`window.innerWidth === 834`);
      expect(await s.tab.getAttribute('[data-viewport="tablet"]', 'aria-pressed')).toBe('true');
      await s.tab.click('[data-viewport="desktop"]');
      await (await preview(s)).waitForFunction(`window.innerWidth === 1280`);

      // Following again goes straight to where the host is, and Host takes the host's width again.
      await s.tab.check('#follow');
      await s.tab.click('[data-viewport="host"]');
      for (let i = 0; i < 100 && (await heading(s).catch(() => null)) !== 'About'; i++) await wait(50);
      frame = await preview(s);
      expect(await frame.textContent('h1')).toBe('About');
      expect(await frame.evaluate<number>(`window.innerWidth`)).toBe(1024);
    } finally {
      await s.done();
    }
  });

  it('removes the frame the moment the host removes the guest, and the cookie no longer opens the preview', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      await admit(s, guestId);
      s.host.send('host-to-relay', { type: 'guest:kick', guestId });
      await s.tab.waitForSelector('[data-phase="kicked"]');
      expect(await frameCount(s)).toBe(0);
      expect(await s.tab.textContent('#screen-title')).toBe('You were removed');
      const tab = await s.context.newPage();
      const response = await tab.goto(`${s.previewOrigin}/`);
      expect(response!.status()).toBe(403);
      // A reload does not take the place back.
      await s.tab.reload();
      expect(await s.tab.textContent('#screen-title')).toBe('Join the live session');
    } finally {
      await s.done();
    }
  });

  it('never shows the site when the guest is removed while its cookie is on the way', async () => {
    const s = await scene();
    try {
      // Count every frame the page ever makes, not only the ones left at the end.
      await s.tab.evaluate(`(() => {
        window.framesMade = 0;
        new MutationObserver((records) => {
          for (const record of records) for (const node of record.addedNodes) if (node.nodeName === 'IFRAME') window.framesMade++;
        }).observe(document.body, { childList: true, subtree: true });
      })()`);
      // The relay redeems the ticket and sets the cookie; its answer is held back from the page until after the kick.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let redeemed: number | null = null;
      let delivered = false;
      await s.tab.route(`${s.previewOrigin}/__siteorigin/admission`, async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        redeemed = response.status();
        await gate;
        await route.fulfill({ response });
        delivered = true;
      });
      const guestId = await ask(s);
      s.host.send('host-to-relay', { type: 'guest:admit', guestId, role: 'viewer', guestExpiresAt: null });
      for (let i = 0; i < 200 && redeemed === null; i++) await wait(25);
      expect(redeemed).toBe(204);
      s.host.send('host-to-relay', { type: 'guest:kick', guestId });
      await s.tab.waitForSelector('[data-phase="kicked"]');
      release();
      for (let i = 0; i < 200 && !delivered; i++) await wait(25);
      expect(delivered).toBe(true);
      await wait(300);
      expect(await s.tab.evaluate<number>(`window.framesMade`)).toBe(0);
      expect(await s.tab.getAttribute('#live-session', 'data-phase')).toBe('kicked');
    } finally {
      await s.done();
    }
  });

  it('says why when the host ends the session, and when the guest’s own access runs out', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      await admit(s, guestId);
      s.host.send('host-to-relay', { type: 'room:end' });
      await s.tab.waitForSelector('[data-phase="ended"]');
      expect(await frameCount(s)).toBe(0);
      // The status ends the visit at once; the close that follows names the reason on the same screen.
      await expect.poll(() => s.tab.textContent('#screen-title')).toBe('The host ended the session');
      // The bar stays, saying so, with the live controls gone.
      expect(await s.tab.textContent('#connection')).toBe('Ended');
      expect(await s.tab.isVisible('#follow')).toBe(false);
    } finally {
      await s.done();
    }

    const t = await scene();
    try {
      const guestId = await ask(t);
      await admit(t, guestId, 'viewer', Date.now() + 2500);
      await t.tab.waitForSelector('[data-phase="expired-guest"]', { timeout: 10_000 });
      expect(await frameCount(t)).toBe(0);
      expect(await t.tab.textContent('#screen-title')).toBe('Your access has ended');
    } finally {
      await t.done();
    }
  });

  it('says so while the host is reconnecting, waiting or watching, and carries on when the host is back', async () => {
    const s = await scene();
    try {
      const annId = await ask(s, 'Ann');
      await admit(s, annId);
      const bob = await s.context.browser()!.newContext({ viewport: { width: 1400, height: 900 } });
      const bobTab = await bob.newPage();
      await bobTab.goto(`${origin}/s/${s.room.roomId}`);
      await bobTab.fill('#name', 'Bob');
      await bobTab.click('#join-button');
      await s.host.next('room:roster');
      await bobTab.waitForSelector('[data-phase="pending"]');

      s.host.close();
      // Only the host is away: the site stays, and a band above it says so.
      await s.tab.waitForSelector('#connection[data-state="host-away"]');
      expect(await s.tab.isVisible('#host-note')).toBe(true);
      expect(await frameCount(s)).toBe(1);
      await expect.poll(() => bobTab.textContent('#screen-title')).toBe('The host is reconnecting');

      const asked = s.server.asked.length;
      s.host = (await reconnectHost(relay, s.room.roomId, s.room.keys)).host;
      await s.tab.waitForSelector('#connection[data-state="live"]');
      // Whatever the frame loaded while the host was away is loaded again.
      for (let i = 0; i < 100 && s.server.asked.length === asked; i++) await wait(25);
      expect(s.server.asked.slice(asked)).toContain('/');
      expect(await heading(s)).toBe('Home');
      await expect.poll(() => bobTab.textContent('#screen-title')).toBe('Waiting for the host');
      await bob.close();
    } finally {
      await s.done();
    }
  });

  it('keeps the page on screen when the guest follows a link while the host is away, and opens it once they are back (#2185)', async () => {
    // A site with its own client-side router, as SvelteKit's: a link asks for the page's data, and an answer that is
    // not ok replaces the page with the router's error page.
    const router = `<script>
      document.addEventListener('click', async (event) => {
        const link = event.target.closest('a');
        // A jump to a place on the page is the browser's own, as it is for SvelteKit.
        if (!link || event.defaultPrevented || link.getAttribute('href').startsWith('#')) return;
        event.preventDefault();
        window.routed = (window.routed || 0) + 1;
        const response = await fetch(new URL('__data.json', link.href)).catch(() => null);
        if (!response || !response.ok) document.body.innerHTML = '<h1>500</h1><p>Internal Error</p>';
        else {
          history.pushState({}, '', link.href);
          document.querySelector('h1').textContent = await response.text();
        }
      });
    </script>`;
    const site = new Map([
      ['/', page('Home', router)],
      ['/about/', page('About', router)],
      ['/about/__data.json', 'About']
    ]);
    const s = await scene({ site });
    try {
      const guestId = await ask(s);
      let frame = await admit(s, guestId);
      s.host.close();
      await s.tab.waitForSelector('#connection[data-state="host-away"]');
      const asked = s.server.asked.length;

      // The click is held before the site's router sees it: the page stays as it was, and the band says the other pages
      // open once the host is back.
      await frame.click('a[href="/about/"]');
      expect(await frame.evaluate('window.routed ?? 0')).toBe(0);
      expect(await frame.textContent('h1')).toBe('Home');
      expect(new URL(frame.url()).pathname).toBe('/');
      expect(await s.tab.isVisible('#host-note')).toBe(true);
      expect(await s.tab.textContent('#host-note')).toContain('once they’re back');
      await expect.poll(() => s.tab.textContent('#announce')).toContain('Other pages open once they’re back');
      // A jump to a place on the same page still moves there.
      await frame.evaluate(
        `document.body.insertAdjacentHTML('beforeend', '<div style="height:3000px"></div><a id="top-link" href="#">Top</a>')`
      );
      await frame.click('#top-link');
      await frame.waitForFunction(`location.hash === '' && location.href.endsWith('#')`);
      expect(await frame.evaluate('window.routed ?? 0')).toBe(0);

      s.host = (await reconnectHost(relay, s.room.roomId, s.room.keys)).host;
      await s.tab.waitForSelector('#connection[data-state="live"]');
      // The page is loaded again now the host is back, and its links are the site's own again.
      await poll(async () => s.server.asked.slice(asked).includes('/'), 'the page to load again');
      frame = await preview(s);
      await frame.waitForFunction(`!document.getElementById('top-link') && document.readyState === 'complete'`);
      await frame.click('a[href="/about/"]');
      await frame.waitForFunction(`document.querySelector('h1')?.textContent === 'About'`);
      expect(await frame.evaluate('window.routed')).toBe(1);
      expect(s.server.asked).toContain('/about/__data.json');
      expect(new URL(frame.url()).pathname).toBe('/about/');
    } finally {
      await s.done();
    }
  });

  it('takes its place back after its connection drops, and after the page is reloaded', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      await admit(s, guestId);
      await s.tab.reload();
      await s.tab.waitForSelector('#connection[data-state="live"]');
      expect(await heading(s)).toBe('Home');
      // Still the same guest: the host was never asked again.
      await wait(200);
      expect(s.host.take('room:roster', (r) => r.participants.some((p) => p.status === 'pending'))).toBeUndefined();
    } finally {
      await s.done();
    }
  });

  it('says a session that ended while the guest was away is not available, and lets go of its place (#4209)', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      await admit(s, guestId);
      // The guest's tab goes elsewhere, keeping its place, and the host ends the room meanwhile.
      await s.tab.goto('about:blank');
      s.host.send('host-to-relay', { type: 'room:end' });
      await s.host.closed();
      // Back on the invite link, the relay has no room to give the place back in: said at once, not retried.
      await s.tab.goto(`${origin}/s/${s.room.roomId}`);
      await s.tab.waitForSelector('[data-phase="unavailable"]', { timeout: 5000 });
      expect(await s.tab.textContent('#screen-title')).toBe('This session isn’t available');
      // The place went with the room: a reload asks for a name rather than trying to take it back.
      await s.tab.reload();
      await s.tab.waitForSelector('[data-phase="name"]', { timeout: 5000 });
    } finally {
      await s.done();
    }
  });

  it('turns the guest away from a locked room, and lets them ask again after a decline', async () => {
    const s = await scene();
    try {
      s.host.send('host-to-relay', { type: 'room:set-locked', locked: true });
      await s.host.next('room:state');
      await s.tab.fill('#name', 'Ann');
      await s.tab.click('#join-button');
      await s.tab.waitForSelector('[data-phase="locked"]');
      expect(await s.tab.textContent('#screen-title')).toBe('This session is locked');

      s.host.send('host-to-relay', { type: 'room:set-locked', locked: false });
      await s.host.next('room:state');
      await s.tab.click('#screen-action');
      const roster = await s.host.next('room:roster');
      const guestId = roster.participants[0].guestId;
      await s.tab.waitForSelector('[data-phase="pending"]');
      s.host.send('host-to-relay', { type: 'guest:decline', guestId });
      await s.tab.waitForSelector('[data-phase="declined"]');
      await s.tab.click('#screen-action');
      expect(await s.tab.inputValue('#name')).toBe('Ann');
    } finally {
      await s.done();
    }
  });

  it('points at what the guest clicks, for the host alone, without the click doing anything else, and stops on Escape (#768)', async () => {
    // The editor's preview marks each element with where it is in the project (src/generator, idAttrs).
    const marked = `<!doctype html><html><head><title>Home</title></head><body style="margin:0"><h1>Home</h1><div style="height:1200px"></div><section data-so-ctx="page:pg_home|n_card" data-so-node="n_title" data-so-items="it%2C1,it_2"><a id="go" href="/about/" style="display:block;height:40px">About</a></section><div style="height:1200px"></div></body></html>`;
    const s = await scene({
      site: new Map([
        ['/', marked],
        ['/about/', page('About', '<a id="notes" href="/notes.txt">Notes</a>')],
        ['/notes.txt', 'Plain notes']
      ])
    });
    try {
      const guestId = await ask(s);
      const frame = await admit(s, guestId);
      expect(await s.tab.isDisabled('#point')).toBe(false);
      await s.tab.click('#point');
      expect(await s.tab.getAttribute('#point', 'aria-pressed')).toBe('true');
      expect(await s.tab.isVisible('#point-hint')).toBe(true);
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await frame.click('#go');
      const pointed = await s.host.next('spotlight:pointed');
      expect(pointed).toMatchObject({
        guestId,
        spotlight: {
          previewPath: '/',
          target: { owner: { kind: 'page', id: 'pg_home' }, instancePath: ['n_card'], nodeId: 'n_title', itemPath: ['it,1', 'it_2'] }
        }
      });
      // The point is where the click landed, as shares of the whole page.
      const expected = (await frame.evaluate(
        `(() => { const r = document.getElementById('go').getBoundingClientRect(); const d = document.documentElement; return { x: (r.left + r.width / 2 + scrollX) / d.scrollWidth, y: (r.top + r.height / 2 + scrollY) / d.scrollHeight }; })()`
      )) as { x: number; y: number };
      expect(pointed.spotlight.x).toBeCloseTo(expected.x, 2);
      expect(pointed.spotlight.y).toBeCloseTo(expected.y, 2);
      // One click: the link was not followed, and pointing is over.
      expect(new URL(frame.url()).pathname).toBe('/');
      expect(await s.tab.getAttribute('#point', 'aria-pressed')).toBe('false');
      expect(await frame.$('html[data-siteorigin-pointing]')).toBeNull();

      // Somewhere the page names nothing is pointed at as a point alone.
      await wait(600);
      await s.tab.click('#point');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await frame.click('h1');
      expect((await s.host.next('spotlight:pointed')).spotlight).toMatchObject({ previewPath: '/', target: null });

      // Escape stops pointing, and the next click is the site's own again.
      await s.tab.click('#point');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await s.tab.keyboard.press('Escape');
      await s.tab.waitForSelector('#point[aria-pressed="false"]');
      await frame.click('#go');
      await frame.waitForURL(/\/about\/$/);
      await wait(200);
      expect(s.host.has('spotlight:pointed')).toBe(false);

      // A page the site goes on to that has no bridge (a plain file) cannot be pointed at: Point waits for one that has.
      await s.tab.waitForSelector('#point:not([disabled])');
      await frame.click('#notes');
      await s.tab.waitForSelector('#point[disabled]');
    } finally {
      await s.done();
    }
  });

  it('offers a collaborator the invite link for SiteOrigin Builder', async () => {
    const s = await scene();
    try {
      await s.context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
      const guestId = await ask(s);
      await admit(s, guestId, 'collaborator');
      expect(await s.tab.textContent('#role')).toBe('Collaborator');
      await s.tab.click('#copy-invite');
      expect(await s.tab.isVisible('#handoff')).toBe(true);
      expect(await s.tab.inputValue('#handoff-link')).toBe(`${origin}/s/${s.room.roomId}`);
      await s.tab.click('#handoff-copy');
      expect(await s.tab.evaluate<string>(`navigator.clipboard.readText()`)).toBe(`${origin}/s/${s.room.roomId}`);
    } finally {
      await s.done();
    }
  });

  it('follows the host making a guest a copy editor, and back, in the badge, the panel and How to edit (#2183)', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      await admit(s, guestId);
      expect(await s.tab.isVisible('#copy-invite')).toBe(false);
      // Every message is kept: a later one may replace it in the page before it is read.
      await s.tab.evaluate(
        `window.said = []; new MutationObserver(() => window.said.push(document.getElementById('announce').textContent)).observe(document.getElementById('announce'), { childList: true })`
      );
      const said = () => s.tab.evaluate<string>(`window.said.join('\\n')`);
      const setRole = (role: 'viewer' | 'copy-editor' | 'collaborator') =>
        s.host.send('host-to-relay', { type: 'guest:set-role', guestId, role });

      setRole('copy-editor');
      await expect.poll(() => s.tab.textContent('#role')).toBe('Copy editor');
      expect(await s.tab.getAttribute('#role', 'data-role')).toBe('copy-editor');
      expect(await s.tab.textContent('#site-role')).toBe('Copy editor');
      expect(await s.tab.textContent('#panel-role')).toMatch(/^You’re a copy editor: you can change the words and pictures/);
      await expect.poll(said).toContain('as a copy editor, and can change its words and pictures');
      await expect.poll(said).toContain('You can now change the words and pictures');
      await s.tab.click('#copy-invite');
      expect(await s.tab.isVisible('#handoff')).toBe(true);
      expect(await s.tab.textContent('#handoff-text')).toContain('change the words and pictures');
      expect(await s.tab.textContent('#handoff-text')).toContain('makes you a copy editor');
      expect(await s.tab.inputValue('#handoff-link')).toBe(`${origin}/s/${s.room.roomId}`);

      // The open instructions follow the role they are about.
      setRole('collaborator');
      await expect.poll(() => s.tab.textContent('#role')).toBe('Collaborator');
      expect(await s.tab.textContent('#site-role')).toBe('Collaborator');
      expect(await s.tab.textContent('#panel-role')).toMatch(/^You’re a collaborator/);
      expect(await s.tab.textContent('#handoff-text')).toContain(
        'choose Join live session and paste this invite link to edit the site with the host'
      );
      expect(await s.tab.textContent('#handoff-text')).toContain('makes you a collaborator');
      await expect.poll(said).toContain('You can now edit this site with the host');
      await expect.poll(said).toContain('as a collaborator, and can edit it with the host');
      // A change to the guest's time sends its role again, which is nothing new to say.
      const heard = (await said()).length;
      s.host.send('host-to-relay', { type: 'guest:set-expiry', guestId, guestExpiresAt: Date.now() + 30 * 60_000 });
      await expect.poll(() => s.tab.textContent('#time')).toContain('Your access ends in');
      expect((await said()).slice(heard)).not.toContain('You can now');
      setRole('copy-editor');
      await expect.poll(() => s.tab.textContent('#handoff-text')).toContain('change the words and pictures');
      await expect.poll(said).toContain('You can now change only the words and pictures');
      expect(await s.tab.isVisible('#handoff')).toBe(true);

      setRole('viewer');
      await expect.poll(() => s.tab.textContent('#role')).toBe('Viewer');
      expect(await s.tab.isVisible('#handoff')).toBe(false);
      expect(await s.tab.isVisible('#copy-invite')).toBe(false);
      expect(await s.tab.textContent('#panel-role')).toMatch(/^You’re watching as a viewer\./);
      await expect.poll(said).toContain('can no longer edit this site');
    } finally {
      await s.done();
    }
  });

  it('tells a copy editor on a phone, with a dot on the view options, and drops the role line once the visit is over (#2183)', async () => {
    const s = await scene();
    try {
      await s.tab.setViewportSize({ width: 390, height: 800 });
      const guestId = await ask(s);
      await admit(s, guestId);
      expect(await s.tab.isVisible('#site-role')).toBe(false);
      s.host.send('host-to-relay', { type: 'guest:set-role', guestId, role: 'copy-editor' });
      await expect.poll(() => s.tab.isVisible('#site-role')).toBe(true);
      expect(await s.tab.textContent('#site-role')).toBe('Copy editor');
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBe('true');
      await s.tab.click('#bar-more');
      expect(await s.tab.isVisible('#copy-invite')).toBe(true);
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBeNull();
      // Between the roles that edit, and with the options already open, there is nothing new to point to.
      const setRole = async (role: 'viewer' | 'copy-editor' | 'collaborator', label: string) => {
        s.host.send('host-to-relay', { type: 'guest:set-role', guestId, role });
        await expect.poll(() => s.tab.textContent('#role')).toBe(label);
      };
      await s.tab.click('#bar-more');
      await setRole('collaborator', 'Collaborator');
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBeNull();
      await setRole('viewer', 'Viewer');
      await s.tab.click('#bar-more');
      await setRole('copy-editor', 'Copy editor');
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBeNull();
      await s.tab.click('#bar-more');
      // A dot not yet looked at goes with the role it was about.
      await setRole('viewer', 'Viewer');
      await setRole('copy-editor', 'Copy editor');
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBe('true');
      await setRole('viewer', 'Viewer');
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBeNull();
      await setRole('copy-editor', 'Copy editor');
      s.host.send('host-to-relay', { type: 'room:end' });
      await s.tab.waitForSelector('[data-phase="ended"]');
      expect(await s.tab.isVisible('#site-role')).toBe(false);
    } finally {
      await s.done();
    }
  });

  it('marks the way to edit, without announcing a change, for a guest let in as a copy editor (#2183)', async () => {
    const s = await scene();
    try {
      await s.tab.setViewportSize({ width: 390, height: 800 });
      await s.tab.evaluate(
        `window.said = []; new MutationObserver(() => window.said.push(document.getElementById('announce').textContent)).observe(document.getElementById('announce'), { childList: true })`
      );
      const guestId = await ask(s);
      await admit(s, guestId, 'copy-editor');
      expect(await s.tab.textContent('#role')).toBe('Copy editor');
      expect(await s.tab.getAttribute('#bar-more', 'data-attention')).toBe('true');
      const said = () => s.tab.evaluate<string>(`window.said.join('\\n')`);
      await expect.poll(said).toContain('as a copy editor');
      expect(await said()).not.toContain('You can now');
    } finally {
      await s.done();
    }
  });

  it('lists the host’s notes and leaves one on the page the guest is on, as text, until the host turns notes off (#770)', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      const note = (id: string, text: string) => ({
        id,
        text,
        authorName: 'Bo',
        authorRole: 'collaborator',
        createdAt: Date.now() - 120_000,
        pageId: 'p_home',
        target: null,
        resolved: false
      });
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      let frame = await admit(s, guestId);
      // Let in, the viewer reads the notes once.
      const list = await s.host.next('rpc:request');
      expect(list).toMatchObject({ guestId, method: 'notes.list', args: [] });
      answer(list.requestId, 'notes.list', {
        notes: [note('n1', '<b>Check</b> the price'), { ...note('n2', 'Done already'), resolved: true }],
        guestNotes: true
      });
      await s.tab.waitForSelector('#notes-count:not([hidden])');
      expect(await s.tab.textContent('#notes-count')).toBe('1');
      await s.tab.click('#notes-button');
      await s.tab.waitForSelector('#notes:not([hidden])');
      // Opening the panel reads the notes again, so it never shows what an earlier read missed.
      const opened = await s.host.next('rpc:request');
      expect(opened.method).toBe('notes.list');
      answer(opened.requestId, 'notes.list', {
        notes: [note('n1', '<b>Check</b> the price'), { ...note('n2', 'Done already'), resolved: true }],
        guestNotes: true
      });
      // Other people's words are shown as they wrote them, never as markup; only open notes are listed.
      expect(await s.tab.locator('#note-list li').count()).toBe(1);
      expect(await s.tab.textContent('#note-list .note-text')).toBe('<b>Check</b> the price');
      expect(await s.tab.locator('#note-list b').count()).toBe(0);
      expect(await s.tab.textContent('#note-list .note-meta')).toBe('Bo · 2 min ago');

      // On another page of the site, the guest writes a note: it is pinned to that page.
      await frame.click('a[href="/about/"]');
      frame = await preview(s);
      await frame.waitForFunction(`document.querySelector('h1')?.textContent === 'About'`);
      // Going into the site put the panel away, as for any panel over it; it opens again on the page now shown.
      expect(await s.tab.isVisible('#notes')).toBe(false);
      await s.tab.click('#notes-button');
      const reopened = await s.host.next('rpc:request');
      expect(reopened.method).toBe('notes.list');
      answer(reopened.requestId, 'notes.list', { notes: [note('n1', '<b>Check</b> the price')], guestNotes: true });
      await poll(async () => !!(await s.tab.textContent('#note-where'))?.includes('(About)'), 'the note pinned to the page shown');
      await s.tab.fill('#note-text', '  Swap   this hero photo ');
      expect(await s.tab.textContent('#note-length')).toBe('20/280');
      await s.tab.click('#note-send');
      const add = await s.host.next('rpc:request');
      expect(add).toMatchObject({ guestId, method: 'notes.add', args: [{ text: 'Swap this hero photo', previewPath: '/about/' }] });
      answer(add.requestId, 'notes.add', { kept: true });
      await poll(async () => (await s.tab.inputValue('#note-text')) === '', 'the note sent');
      const again = await s.host.next('rpc:request');
      expect(again.method).toBe('notes.list');
      answer(again.requestId, 'notes.list', {
        notes: [note('n3', 'Swap this hero photo'), note('n1', '<b>Check</b> the price')],
        guestNotes: true
      });
      await poll(async () => (await s.tab.locator('#note-list li').count()) === 2, 'the notes read again');

      // The host could not say the note was kept (the disk failed as it finished): the guest is told it may have been.
      await s.tab.fill('#note-text', 'Second note');
      await s.tab.click('#note-send');
      const unsure = await s.host.next('rpc:request');
      expect(unsure.method).toBe('notes.add');
      s.host.send('host-to-relay', {
        type: 'rpc:response',
        guestId,
        requestId: unsure.requestId,
        method: 'notes.add',
        ok: false,
        error: { code: 'UNAVAILABLE', message: 'The project’s notes could not be saved.', recoverable: true }
      });
      await poll(
        async () => !!(await s.tab.textContent('#note-error'))?.includes('may have been sent'),
        'the guest told the note may have been sent'
      );
      expect(await s.tab.inputValue('#note-text')).toBe('Second note');
      const look = await s.host.next('rpc:request');
      expect(look.method).toBe('notes.list');
      answer(look.requestId, 'notes.list', {
        notes: [note('n3', 'Swap this hero photo'), note('n1', '<b>Check</b> the price')],
        guestNotes: true
      });
      await s.tab.fill('#note-text', '');

      // Too long a note is never sent.
      await s.tab.fill('#note-text', 'x'.repeat(281));
      expect(await s.tab.isDisabled('#note-send')).toBe(true);
      await s.tab.fill('#note-text', '');

      // The host says the notes changed, turning guest notes off: the form goes, the list stays.
      s.host.send('host-to-relay', { type: 'rpc:event', event: 'notes:changed', payload: { kind: 'notes' } });
      const changed = await s.host.next('rpc:request');
      expect(changed.method).toBe('notes.list');
      answer(changed.requestId, 'notes.list', { notes: [note('n3', 'Swap this hero photo')], guestNotes: false });
      await s.tab.waitForSelector('#notes-off:not([hidden])');
      expect(await s.tab.isVisible('#note-form')).toBe(false);
      expect(await s.tab.locator('#note-list li').count()).toBe(1);
      // A read the host turns away (busy) is asked again by itself, so the change is not missed for good.
      s.host.send('host-to-relay', { type: 'rpc:event', event: 'notes:changed', payload: { kind: 'notes' } });
      const busy = await s.host.next('rpc:request');
      expect(busy.method).toBe('notes.list');
      s.host.send('host-to-relay', {
        type: 'rpc:response',
        guestId,
        requestId: busy.requestId,
        method: 'notes.list',
        ok: false,
        error: { code: 'BUSY', message: 'Too many requests for the notes. Try again shortly.', recoverable: true }
      });
      const retried = await s.host.next('rpc:request');
      expect(retried.method).toBe('notes.list');
      answer(retried.requestId, 'notes.list', {
        notes: [note('n3', 'Swap this hero photo'), note('n4', 'Brighter photo')],
        guestNotes: false
      });
      await poll(async () => (await s.tab.locator('#note-list li').count()) === 2, 'the notes read again after a refusal');
      await s.tab.keyboard.press('Escape');
      expect(await s.tab.isVisible('#notes')).toBe(false);
    } finally {
      await s.done();
    }
  });

  it('names where each note is and its width, keeps resolved notes folded away, and pins a note to what the guest clicks (#2188)', async () => {
    const marked = (title: string, ctx: string) =>
      `<!doctype html><html><head><title>${title}</title></head><body style="margin:0"><h1>${title}</h1><nav><a href="/">Home</a> <a id="to-about" href="/about/">About</a></nav><section data-so-ctx="${ctx}" data-so-node="n_title"><a id="go" href="/elsewhere/" style="display:block;height:40px">Section</a></section><div data-so-ctx="template:tp_post" data-so-node="n_body"><p id="tpl">A collection’s layout</p></div></body></html>`;
    const s = await scene({
      site: new Map([
        ['/', marked('Home', 'page:pg_home|n_card')],
        ['/about/', marked('About', 'page:pg_about|n_card')]
      ])
    });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const note = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
        id,
        text,
        authorName: 'Bo',
        authorRole: 'viewer',
        createdAt: Date.now() - 120_000,
        pageId: 'pg_home',
        target: null,
        resolved: false,
        ...extra
      });
      const hero = { owner: { kind: 'page', id: 'pg_home' }, instancePath: ['n_card'], nodeId: 'n_title' };
      const listed = (resolved: boolean) => ({
        notes: [
          note('n1', 'Too tight', { target: hero, viewportWidth: 390 }),
          note('n2', 'Brighter photo', { resolved: true, viewportWidth: 1000 }),
          note('n3', 'Fix the price', { resolved })
        ],
        guestNotes: true,
        places: { n1: 'Hero on Home', n2: 'Home', n3: '<b>About</b>' }
      });
      let frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(false));
      await s.tab.uncheck('#follow');
      await s.tab.click('[data-viewport="mobile"]');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(false));
      await poll(async () => (await s.tab.locator('#note-list li').count()) === 2, 'the open notes');
      // Each note says where it is, as the host's project names it, and at what width it was written: as text.
      expect(await s.tab.locator('#note-list .note-place').allTextContents()).toEqual([
        'On Hero on Home · Mobile, 390 px',
        'On <b>About</b>'
      ]);
      expect(await s.tab.locator('#note-list b').count()).toBe(0);
      // Resolved notes are kept, folded away, rather than vanishing.
      expect(await s.tab.isVisible('#notes-done')).toBe(true);
      expect(await s.tab.textContent('#notes-done-summary')).toBe('Resolved (1)');
      expect(await s.tab.isVisible('#note-done-list')).toBe(false);
      await s.tab.click('#notes-done-summary');
      expect(await s.tab.locator('#note-done-list .note-place').allTextContents()).toEqual(['On Home · 1000 px']);
      // The host resolves another: it moves across, and the fold stays open as the guest left it.
      s.host.send('host-to-relay', { type: 'rpc:event', event: 'notes:changed', payload: { kind: 'notes' } });
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(true));
      await poll(async () => (await s.tab.textContent('#notes-done-summary')) === 'Resolved (2)', 'the note resolved');
      expect(await s.tab.locator('#note-list li').count()).toBe(1);
      expect(await s.tab.getAttribute('#notes-done', 'open')).not.toBeNull();
      expect(await s.tab.textContent('#notes-count')).toBe('1');

      // The guest pins a note to what it clicks: the notes step aside, the click does nothing else, and they come back.
      await s.tab.fill('#note-text', 'Make this bigger');
      // Something of a collection's layout, not this page's own, is no pin.
      await s.tab.click('#note-pin');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await frame.click('#tpl');
      await poll(async () => !!(await s.tab.textContent('#note-error'))?.includes('can’t be pinned'), 'the guest told it can’t be pinned');
      expect(await s.tab.isVisible('#note-pinned')).toBe(false);
      await s.tab.click('#note-pin');
      expect(await s.tab.isVisible('#notes')).toBe(false);
      expect(await s.tab.textContent('#point-hint-text')).toBe('Click the part of the page your note is about.');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await frame.click('#go');
      await s.tab.waitForSelector('#note-pinned:not([hidden])');
      expect(await s.tab.isVisible('#notes')).toBe(true);
      expect(new URL(frame.url()).pathname).toBe('/');
      expect(await s.tab.textContent('#note-pin')).toBe('Pin somewhere else');
      expect(s.host.has('spotlight:pointed')).toBe(false);
      // Widened before it is sent, the note keeps the width it was begun at: the layout it is about.
      await s.tab.click('[data-viewport="desktop"]');
      // A click outside put the notes away; they open again with the note and its pin as they were.
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(true));
      await s.tab.waitForSelector('#note-pinned:not([hidden])');
      await s.tab.click('#note-send');
      const add = await s.host.next('rpc:request');
      expect(add).toMatchObject({
        method: 'notes.add',
        args: [{ text: 'Make this bigger', previewPath: '/', target: hero, viewportWidth: 390 }]
      });
      answer(add.requestId, 'notes.add', { kept: true });
      await poll(async () => (await s.tab.inputValue('#note-text')) === '', 'the note sent');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(true));
      expect(await s.tab.isVisible('#note-pinned')).toBe(false);

      await s.tab.click('[data-viewport="mobile"]');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(true));
      // The hint's Cancel, for a screen with no Escape key, stops picking too.
      await s.tab.click('#note-pin');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await s.tab.click('#point-cancel');
      await s.tab.waitForSelector('#notes:not([hidden])[data-pinning="false"]');
      await frame.waitForSelector('html:not([data-siteorigin-pointing])', { state: 'attached' });
      // Escape stops picking: the notes come back, with nothing pinned.
      await s.tab.fill('#note-text', 'Second thought');
      await s.tab.click('#note-pin');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await s.tab.keyboard.press('Escape');
      await s.tab.waitForSelector('#notes:not([hidden])[data-pinning="false"]');
      expect(await s.tab.isVisible('#notes')).toBe(true);
      expect(await s.tab.isVisible('#note-pinned')).toBe(false);
      expect(await frame.$('html[data-siteorigin-pointing]')).toBeNull();

      // A note begun on Home is pinned only on Home: on About, what the guest clicks is not taken.
      await frame.click('#to-about');
      frame = await preview(s);
      await frame.waitForFunction(`document.querySelector('h1')?.textContent === 'About'`);
      if (!(await s.tab.isVisible('#notes'))) {
        await s.tab.click('#notes-button');
        answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed(true));
      }
      await poll(async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (Home)', 'the note still on Home');
      await s.tab.waitForSelector('#note-pin:not([disabled])');
      await s.tab.click('#note-pin');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await frame.click('#go');
      await poll(
        async () => !!(await s.tab.textContent('#note-error'))?.includes('This note is for Home.'),
        'the guest told the note is for Home'
      );
      expect(await s.tab.isVisible('#note-pinned')).toBe(false);
      // Emptied, the note is for the page shown, and a pin there is taken, with the page it was made on.
      await s.tab.fill('#note-text', '');
      await s.tab.click('#note-pin');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      await frame.click('#go');
      await s.tab.waitForSelector('#note-pinned:not([hidden])');
      expect(await s.tab.textContent('#note-where')).toBe('Leave a note on this page (About)');
      // Removed, the pin goes and the note is on the page as a whole.
      await s.tab.click('#note-unpin');
      expect(await s.tab.isVisible('#note-pinned')).toBe(false);
    } finally {
      await s.done();
    }
  });

  it('goes to a note’s page when the guest clicks it, at its width, and stops following the host there (#4039)', async () => {
    const s = await scene({
      site: new Map([
        ['/', page('Home')],
        ['/about/', page('About')],
        ['/blog/kiln/', page('New kiln')],
        ['/plain/', '<!doctype html><html><head></head><body><h1>Plain</h1></body></html>']
      ])
    });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const note = (id: string, text: string, extra: Record<string, unknown> = {}) => ({
        id,
        text,
        authorName: 'Bo',
        authorRole: 'viewer',
        createdAt: Date.now() - 120_000,
        pageId: 'pg_about',
        target: null,
        resolved: false,
        ...extra
      });
      const listed = {
        notes: [
          note('n1', 'Too tight', { viewportWidth: 390 }),
          note('n2', 'Swap the photo', { pageId: undefined, collectionId: 'posts', entryId: 'en_kiln', viewportWidth: 1000 }),
          note('n3', 'Old page', { pageId: 'pg_gone' }),
          note('n4', 'Plain words', { pageId: 'pg_plain' })
        ],
        guestNotes: true,
        places: { n1: 'About', n2: 'New kiln in Blog', n3: 'A page since deleted', n4: 'Plain' },
        paths: { n1: '/about/', n2: '/blog/kiln/', n4: '/plain/' }
      };
      let frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      expect(await s.tab.isChecked('#follow')).toBe(true);
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await poll(async () => (await s.tab.locator('#note-list li').count()) === 4, 'the notes');
      await poll(
        async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (Home)',
        'the page named by its title'
      );
      // A note whose page the preview shows is a button; one whose page has gone is only read.
      expect(await s.tab.locator('#note-list .note-go').count()).toBe(3);
      const gone = s.tab.locator('#note-list li', { hasText: 'Old page' });
      expect(await gone.locator('button').count()).toBe(0);
      expect(await gone.locator('.note-text').textContent()).toBe('Old page');

      // By keyboard: the frame goes to About at the note's preset width, and no longer follows the host.
      await s.tab.focus('.note-go[data-note-id="n1"]');
      await s.tab.keyboard.press('Enter');
      await frame.waitForFunction(`document.querySelector('h1')?.textContent === 'About'`).catch(() => null);
      frame = await preview(s);
      await poll(async () => (await frame.textContent('h1').catch(() => null)) === 'About', 'the frame on About');
      expect(await s.tab.isChecked('#follow')).toBe(false);
      await s.tab.waitForSelector('#live-session[data-frame-width="390"]', { state: 'attached' });
      expect(await s.tab.getAttribute('[data-viewport="mobile"]', 'aria-pressed')).toBe('true');
      await poll(async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (About)', 'the note on About');
      // The notes stay open beside the page on a wide screen, and the guest is still on the note they clicked.
      expect(await s.tab.isVisible('#notes')).toBe(true);
      expect(await s.tab.evaluate(`document.activeElement?.dataset?.noteId`)).toBe('n1');

      // The host moves on: the guest stays where the note took them.
      s.host.send('host-to-relay', {
        type: 'presence:update',
        presence: { pageId: 'pg_home', viewportWidth: 1280, selection: null, previewPath: '/' }
      });
      await wait(300);
      expect(await (await preview(s)).textContent('h1')).toBe('About');

      // A width that is no preset leaves the guest's own: the frame goes to the entry at the width it was at.
      await s.tab.click('.note-go[data-note-id="n2"]');
      await poll(async () => (await (await preview(s)).textContent('h1').catch(() => null)) === 'New kiln', 'the frame on the entry');
      expect(await s.tab.getAttribute('#live-session', 'data-frame-width')).toBe('390');

      // A page with no title of its own is named by its address.
      await s.tab.click('.note-go[data-note-id="n4"]');
      await poll(async () => (await (await preview(s)).textContent('h1').catch(() => null)) === 'Plain', 'the frame on Plain');
      await poll(
        async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (/plain/)',
        'the page named by its address'
      );

      // The host changes the site: with the notes open, they are read again, so a page that moved is gone where it was.
      s.host.send('host-to-relay', { type: 'preview:reload' });
      const reread = await s.host.next('rpc:request');
      expect(reread.method).toBe('notes.list');
      answer(reread.requestId, 'notes.list', { ...listed, paths: { n2: '/blog/kiln/' } });
      await poll(async () => (await s.tab.locator('#note-list .note-go').count()) === 1, 'the moved pages no longer a way there');
    } finally {
      await s.done();
    }
  });

  it('keeps the page on screen when a note is clicked while the host is away, and goes there once they are back (#4039)', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const listed = {
        notes: [
          {
            id: 'n1',
            text: 'Too tight',
            authorName: 'Bo',
            authorRole: 'viewer',
            createdAt: Date.now(),
            pageId: 'pg_about',
            target: null,
            resolved: false
          }
        ],
        guestNotes: true,
        places: { n1: 'About' },
        paths: { n1: '/about/' }
      };
      const frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      s.host.close();
      await s.tab.waitForSelector('#connection[data-state="host-away"]');
      const asked = s.server.asked.length;
      // The preview can't open a page now: the one on screen stays, and nothing is asked of the host's server.
      await s.tab.click('.note-go[data-note-id="n1"]');
      await wait(300);
      expect(await frame.textContent('h1')).toBe('Home');
      expect(s.server.asked.slice(asked)).toEqual([]);
      expect(await s.tab.isChecked('#follow')).toBe(false);
      // Notes closed and opened again meanwhile ask the frame where it is: the page waiting to open is kept.
      await s.tab.click('#notes-close');
      await s.tab.click('#notes-button');
      await wait(300);
      expect(await frame.textContent('h1')).toBe('Home');

      s.host = (await reconnectHost(relay, s.room.roomId, s.room.keys)).host;
      await s.tab.waitForSelector('#connection[data-state="live"]');
      await poll(
        async () => (await (await preview(s)).textContent('h1').catch(() => null)) === 'About',
        'the note’s page once the host is back'
      );
    } finally {
      await s.done();
    }
  });

  it('keeps a note clicked while the host is away over the frame’s own way back to its page (#4039)', async () => {
    const s = await scene({
      site: new Map([
        ['/', page('Home', '<a id="plain" href="/notes.txt">Plain</a>')],
        ['/about/', page('About')],
        ['/notes.txt', 'Plain notes']
      ])
    });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const listed = {
        notes: [
          {
            id: 'n1',
            text: 'Too tight',
            authorName: 'Bo',
            authorRole: 'viewer',
            createdAt: Date.now(),
            pageId: 'pg_about',
            target: null,
            resolved: false
          }
        ],
        guestNotes: true,
        places: { n1: 'About' },
        paths: { n1: '/about/' }
      };
      const frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await s.tab.waitForSelector('.note-go[data-note-id="n1"]');
      // A page with no bridge to reload it: a change the host makes points the frame at its page again, after a wait.
      await frame.click('#plain');
      await poll(async () => frame.url() === `${s.previewOrigin}/notes.txt`, 'the plain page');
      // A click in the site puts Notes away: they are opened again, still listing the note.
      if (await s.tab.isHidden('#notes')) await s.tab.click('#notes-button');
      await s.tab.waitForSelector('.note-go[data-note-id="n1"]');
      s.host.send('host-to-relay', { type: 'preview:reload' });
      s.host.close();
      await s.tab.waitForSelector('#connection[data-state="host-away"]');
      await s.tab.click('.note-go[data-note-id="n1"]');
      // Past that wait, the page the guest chose is still the one the frame goes to once the host is back.
      await wait(2000);
      s.host = (await reconnectHost(relay, s.room.roomId, s.room.keys)).host;
      await s.tab.waitForSelector('#connection[data-state="live"]');
      await poll(async () => frame.url() === `${s.previewOrigin}/about/`, 'the note’s page once the host is back');
      expect(await frame.textContent('h1')).toBe('About');
    } finally {
      await s.done();
    }
  });

  it('opens a note’s page chosen while a new grant’s cookie is on its way only once it has come (#4039)', async () => {
    const s = await scene();
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const listed = {
        notes: [
          {
            id: 'n1',
            text: 'Too tight',
            authorName: 'Bo',
            authorRole: 'viewer',
            createdAt: Date.now(),
            pageId: 'pg_about',
            target: null,
            resolved: false
          }
        ],
        guestNotes: true,
        places: { n1: 'About' },
        paths: { n1: '/about/' }
      };
      const frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await s.tab.waitForSelector('.note-go[data-note-id="n1"]');
      // The host makes the guest a copy editor: the new grant's cookie is held back from the page until released.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let redeemed: number | null = null;
      await s.tab.route(`${s.previewOrigin}/__siteorigin/admission`, async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        const response = await route.fetch();
        redeemed = response.status();
        await gate;
        await route.fulfill({ response });
      });
      s.host.send('host-to-relay', { type: 'guest:set-role', guestId, role: 'copy-editor' });
      for (let i = 0; i < 200 && redeemed === null; i++) await wait(25);
      expect(redeemed).toBe(204);
      await s.tab.click('.note-go[data-note-id="n1"]');
      // Notes closed and opened again ask the frame where it is, and its answer opens nothing under the old cookie.
      await s.tab.click('#notes-close');
      await s.tab.click('#notes-button');
      await wait(300);
      expect(await s.tab.getAttribute('iframe', 'src')).toBe(`${s.previewOrigin}/`);
      expect(await frame.textContent('h1')).toBe('Home');
      release();
      await poll(async () => frame.url() === `${s.previewOrigin}/about/`, 'the note’s page once the cookie has come');
      expect(await frame.textContent('h1')).toBe('About');
    } finally {
      await s.done();
    }
  });

  it('closes the notes when the guest goes to a note’s page on a phone, so the page is seen (#4039)', async () => {
    const s = await scene();
    try {
      await s.tab.setViewportSize({ width: 390, height: 800 });
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const listed = {
        notes: [
          {
            id: 'n1',
            text: 'Too tight',
            authorName: 'Bo',
            authorRole: 'viewer',
            createdAt: Date.now(),
            pageId: 'pg_about',
            target: null,
            resolved: false,
            viewportWidth: 834
          }
        ],
        guestNotes: true,
        places: { n1: 'About' },
        paths: { n1: '/about/' }
      };
      await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      // On a phone, Notes is among the view options.
      await s.tab.click('#bar-more');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', listed);
      await s.tab.click('.note-go[data-note-id="n1"]');
      await poll(async () => (await (await preview(s)).textContent('h1').catch(() => null)) === 'About', 'the frame on About');
      expect(await s.tab.isVisible('#notes')).toBe(false);
      expect(await s.tab.getAttribute('#live-session', 'data-frame-width')).toBe('834');
      expect(await s.tab.evaluate(`document.activeElement?.id`)).toBe('bar-more');
    } finally {
      await s.done();
    }
  });

  it('stops picking what to pin a note to when the site’s own router moves to another page (#2188)', async () => {
    const s = await scene({ site: routedSite() });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true, places: {} });
      await s.tab.uncheck('#follow');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true, places: {} });
      await s.tab.waitForSelector('#note-pin:not([disabled])');
      await s.tab.fill('#note-text', 'On the home page');
      await s.tab.click('#note-pin');
      await frame.waitForSelector('html[data-siteorigin-pointing]', { state: 'attached' });
      // The router moves on: the pick stops there, the notes come back, and the next click is the site's own.
      await frame.evaluate(`go('/about/')`);
      await s.tab.waitForSelector('#notes:not([hidden])[data-pinning="false"]');
      await frame.waitForSelector('html:not([data-siteorigin-pointing])', { state: 'attached' });
      expect(await s.tab.textContent('#note-where')).toBe('Leave a note on this page (Home)');
      expect(await s.tab.isVisible('#note-pinned')).toBe(false);
    } finally {
      await s.done();
    }
  });

  it('leaves a note on the page the site’s own router moved to, as soon as it shows, and keeps a note begun there (#1497)', async () => {
    const s = await scene({ site: routedSite(), init: HOLD_BRIDGE_POLL });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      await s.tab.uncheck('#follow');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      await poll(async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (Home)', 'the note on the home page');

      // The router moves to About with Notes open: the bridge's half-second look is held, so only the Navigation API
      // can tell the viewer, and it does before the guest can start writing.
      await frame.evaluate(`go('/about/')`);
      await poll(async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (About)', 'the note on About');
      await s.tab.fill('#note-text', 'Shorter heading');
      await s.tab.click('#note-send');
      const add = await s.host.next('rpc:request');
      expect(add).toMatchObject({ guestId, method: 'notes.add', args: [{ text: 'Shorter heading', previewPath: '/about/' }] });
      answer(add.requestId, 'notes.add', { kept: true });
      await poll(async () => (await s.tab.inputValue('#note-text')) === '', 'the note sent');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });

      // A note begun on About stays on About when the router moves on before it is sent.
      await s.tab.fill('#note-text', 'Bigger logo');
      await frame.evaluate(`go('/')`);
      await poll(async () => (await frame.evaluate<string>(`location.pathname`)) === '/', 'the router back home');
      await wait(100);
      expect(await s.tab.textContent('#note-where')).toBe('Leave a note on this page (About)');
      await s.tab.click('#note-send');
      const kept = await s.host.next('rpc:request');
      expect(kept).toMatchObject({ method: 'notes.add', args: [{ text: 'Bigger logo', previewPath: '/about/' }] });
      answer(kept.requestId, 'notes.add', { kept: true });
      // The next note is for Home, where the router went meanwhile.
      await poll(
        async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (Home)',
        'the next note on the home page'
      );
    } finally {
      await s.done();
    }
  });

  it('confirms the frame’s page when Notes opens, so a note begun the moment a link lands is for that page (#1497)', async () => {
    // Without the Navigation API, and with the bridge's half-second look held, the viewer learns of the router's move
    // only by asking when Notes opens.
    const s = await scene({ site: routedSite(), init: `${HOLD_BRIDGE_POLL}\n${HIDE_NAVIGATION_API}` });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const frame = await admit(s, guestId);
      expect(await frame.evaluate(`window.navigation === undefined`)).toBe(true);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      await s.tab.uncheck('#follow');

      await frame.click('a[href="/about/"]');
      await frame.waitForFunction(`document.querySelector('h1')?.textContent === 'About'`, undefined, { polling: 'raf' });
      // As soon as About shows, the guest opens Notes and starts typing: the note is for About.
      await s.tab.click('#notes-button');
      await s.tab.fill('#note-text', 'Shorter heading');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      await poll(async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (About)', 'the note on About');
      await s.tab.click('#note-send');
      expect(await s.host.next('rpc:request')).toMatchObject({
        guestId,
        method: 'notes.add',
        args: [{ text: 'Shorter heading', previewPath: '/about/' }]
      });
    } finally {
      await s.done();
    }
  });
  it('waits for the frame’s own answer before a note can be begun, and asks again when a new page replaces it (#1497)', async () => {
    // Home's bridge never hears the viewer's ask; About's records each ask it hears, and answers as usual.
    const site: Site = new Map([
      ['/', page('Home')],
      ['/about/', page('About')]
    ]);
    const asks = `if (location.hostname.startsWith('p-')) {
      window.__asks = [];
      window.addEventListener('message', (event) => {
        if (event.data?.type !== 'siteorigin-live:where') return;
        if (location.pathname === '/') event.stopImmediatePropagation();
        else window.__asks.push(event.data.id);
      });
    }`;
    const s = await scene({ site, init: `${HOLD_BRIDGE_POLL}\n${asks}` });
    try {
      const guestId = await ask(s);
      const answer = (requestId: string, method: string, result: unknown) =>
        s.host.send('host-to-relay', { type: 'rpc:response', guestId, requestId, method: method as never, ok: true, result });
      const frame = await admit(s, guestId);
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      await s.tab.uncheck('#follow');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      // Until the frame answers, the note has no page and cannot be begun, whatever else the frame says meanwhile.
      const viewerOrigin = origin;
      await frame.evaluate(
        `parent.postMessage({ type: 'siteorigin-live:ready', path: '/' }, ${JSON.stringify(viewerOrigin)}); parent.postMessage({ type: 'siteorigin-live:ready', path: '/', id: 9999 }, ${JSON.stringify(viewerOrigin)})`
      );
      await wait(150);
      expect(await s.tab.textContent('#note-where')).toBe('Leave a note on this page');
      expect(await s.tab.getAttribute('#note-text', 'readonly')).not.toBeNull();
      expect(await s.tab.isDisabled('#note-send')).toBe(true);
      // A page whose bridge never answers is taken as it last said, after a moment.
      await poll(
        async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (Home)',
        'the unanswered ask given up'
      );
      expect(await s.tab.getAttribute('#note-text', 'readonly')).toBeNull();

      // Asked again on opening, the frame loads About before Home answers: About is asked, answers, and the note is for it.
      await s.tab.keyboard.press('Escape');
      await s.tab.click('#notes-button');
      answer((await s.host.next('rpc:request')).requestId, 'notes.list', { notes: [], guestNotes: true });
      expect(await s.tab.getAttribute('#note-text', 'readonly')).not.toBeNull();
      await frame.evaluate(`location.href = '/about/'`);
      const about = await preview(s);
      await poll(async () => (await about.evaluate<number>(`window.__asks?.length ?? 0`).catch(() => 0)) === 1, 'About asked');
      await poll(async () => (await s.tab.textContent('#note-where')) === 'Leave a note on this page (About)', 'the note on About');
      await s.tab.fill('#note-text', 'Shorter heading');
      await s.tab.click('#note-send');
      expect(await s.host.next('rpc:request')).toMatchObject({
        method: 'notes.add',
        args: [{ text: 'Shorter heading', previewPath: '/about/' }]
      });
    } finally {
      await s.done();
    }
  });
});

/**
 * Pages whose own router moves the way SvelteKit's does: it loads the next page, puts its address in the history with
 * pushState, which raises no event, and shows it, all without loading a document. `go(path)` moves it from a test.
 */
function routedSite(): Site {
  const router = `<script>
    window.go = (href) => {
      history.pushState({}, '', href);
      document.title = document.querySelector('h1').textContent = href === '/' ? 'Home' : 'About';
    };
    document.addEventListener('click', (event) => {
      const link = event.target.closest('a[href^="/"]');
      if (!link) return;
      event.preventDefault();
      setTimeout(() => go(link.getAttribute('href')), 60);
    });
  </script>`;
  return new Map([
    ['/', page('Home', router)],
    ['/about/', page('About', router)]
  ]);
}

/** In the preview's frame, the bridge's half-second look at its address never runs. */
const HOLD_BRIDGE_POLL = `if (location.hostname.startsWith('p-')) { const every = window.setInterval; window.setInterval = (fn, ms, ...rest) => (ms === 500 ? 0 : every(fn, ms, ...rest)); }`;
/** In the preview's frame, the browser has no Navigation API, as in older Safari and Firefox. */
const HIDE_NAVIGATION_API = `if (location.hostname.startsWith('p-')) Object.defineProperty(window, 'navigation', { value: undefined, configurable: true });`;
