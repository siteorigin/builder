/**
 * The pages the app itself answers a browser with when there is no site to show (src/shared/status-page.ts): the
 * relay's refusals opened in a tab or the viewer's frame (relay/src/pages.ts), and the exported website's preview when
 * its folder has gone or a page is missing (src/main/static-preview.ts). A browser opening the address gets a page;
 * every other client keeps the plain answer it always had, with the same status.
 */
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { StaticPreviews } from '../../src/main/static-preview';
import { homePageHtml } from '../../relay/src/home';
import { statusPage } from '../../src/shared/status-page';
import { PREVIEW_CACHE_CONTROL } from '../../src/shared/live/preview';
import { roomPreviewOrigin } from '../../src/shared/live/relay-url';
import { admittedGuest, answerPreview, openRoom, startRelay, wait, type Relay } from './relay-harness';

const DOCUMENT = { 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' };
const ROOM = 'c'.repeat(24);

describe('the status page', () => {
  it('is a whole, accessible document that follows the system theme, with every value escaped', () => {
    const html = statusPage({
      title: 'Page <not> found',
      heading: 'Nothing at "x"',
      text: ['No page at ', { code: '/<script>alert(1)</script>' }, '.'],
      next: 'Check & try again.',
      action: { label: 'Home', href: '/base/"><script>' },
      icon: 'unlink',
      tone: 'amber',
      brand: { mark: 'https://relay.test/_viewer/mark.svg', label: 'Export preview' }
    });
    expect(html).toMatch(/^<!doctype html>\n<html lang="en">/);
    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('@media (prefers-color-scheme:dark)');
    expect(html).toContain('<title>Page &#60;not&#62; found · SiteOrigin Builder</title>');
    expect(html).toContain('<code>/&#60;script&#62;alert(1)&#60;/script&#62;</code>');
    expect(html).toContain('href="/base/&#34;&#62;&#60;script&#62;"');
    expect(html).not.toMatch(/<script/);
    expect(html).toContain('<main class="screen">');
    expect(html).toContain('<img src="https://relay.test/_viewer/mark.svg" alt=""');
    expect(html).toContain('<span class="brand-label">Export preview</span>');
  });

  it('draws the brand as the mark and the name alone when no label is given, on a sign-in page and the relay home page', () => {
    const html = statusPage({
      title: 'Cloudflare sign-in received',
      heading: 'Cloudflare sign-in received',
      text: 'Go back to SiteOrigin Builder.',
      icon: 'done',
      brand: { mark: 'inline' }
    });
    expect(html).toContain('<span>SiteOrigin Builder</span>');
    expect(html).not.toContain('class="brand-sep"');
    expect(html).not.toContain('class="brand-label"');
    expect(html).not.toContain('·</span>');
    const home = homePageHtml('https://relay.test', 'https://relay.test/_viewer/mark.svg');
    expect(home).toContain('<span>SiteOrigin Builder</span></header>');
    expect(home).not.toContain('class="brand-sep"');
    expect(home).not.toContain('class="brand-label"');
    expect(home).not.toContain('Live sessions</span>');
  });

  it('in a frame is the viewer’s notice, with no brand line, and only the head it is given', () => {
    const html = statusPage({
      title: 'Preview unavailable',
      heading: 'Gone',
      text: 'Gone.',
      icon: 'lock',
      framed: true,
      brand: { label: 'x' },
      head: '<script src="https://p.test/b.js" data-refused></script>\n'
    });
    expect(html).toContain('<main class="veil"><div class="notice">');
    expect(html).toContain('<h2>Gone</h2>');
    expect(html).not.toContain('class="brand"');
    expect(html).toContain('<script src="https://p.test/b.js" data-refused></script>');
  });
});

describe('the relay’s refusals', () => {
  let relay: Relay;
  beforeAll(async () => {
    relay = await startRelay({ HOST_RECONNECT_GRACE_MS: '60000' });
  }, 60_000);
  afterAll(() => relay?.dispose());

  it('are a page only for a browser opening the address in a tab', async () => {
    const isPage = async (headers: Record<string, string>, method = 'GET') => {
      const answer = await relay.http('/s/not-a-room', { method, headers });
      await answer.arrayBuffer();
      return answer.headers.get('content-type')?.startsWith('text/html') ?? false;
    };
    expect(await isPage(DOCUMENT)).toBe(true);
    expect(await isPage(DOCUMENT, 'HEAD')).toBe(true);
    // Without Fetch Metadata, only a request that asks for HTML by name.
    expect(await isPage({ accept: 'text/html,application/xhtml+xml,*/*;q=0.8' })).toBe(true);
    expect(await isPage({ accept: 'text/html;q=0, text/plain' })).toBe(false);
    expect(await isPage({ accept: '*/*' })).toBe(false);
    expect(await isPage({})).toBe(false);
    // Any other destination keeps the text, even asking for HTML; the viewer's frame gets the framed notice.
    for (const dest of ['empty', 'script', 'image'])
      expect(await isPage({ 'sec-fetch-dest': dest, accept: 'text/html' }), dest).toBe(false);
    expect(await isPage({ ...DOCUMENT, upgrade: 'websocket' })).toBe(false);
    expect(await isPage(DOCUMENT, 'POST')).toBe(false);
  });

  it('leave the bare address to the home page, which says what the relay is and how a session works', async () => {
    const home = await relay.http('/', { headers: DOCUMENT });
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(home.headers.get('content-security-policy')).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    );
    expect(home.headers.get('x-content-type-options')).toBe('nosniff');
    const html = await home.text();
    expect(html).toContain('<h1>relay.test</h1>');
    expect(html).toContain('<code>relay.test/s/</code>');
    expect(html).toContain('src="http://relay.test/_viewer/mark.svg"');
    expect(html).not.toMatch(/<script|noindex/);
    // Every client gets the page, not only a browser asking for one; HEAD gets its headers, and nothing else is allowed.
    expect((await relay.http('/')).status).toBe(200);
    const head = await relay.http('/', { method: 'HEAD' });
    expect([head.status, await head.text()]).toEqual([200, '']);
    const post = await relay.http('/', { method: 'POST' });
    expect([post.status, post.headers.get('allow')]).toEqual([405, 'GET, HEAD']);
  });

  it('mark every HTML page no-transform, so the edge cannot rewrite it or add its analytics beacon', async () => {
    const home = await relay.http('/', { headers: DOCUMENT });
    expect(home.headers.get('cache-control')).toBe('public, max-age=300, no-transform');
    expect(await home.text()).toContain('<h1>relay.test</h1>');
    const head = await relay.http('/', { method: 'HEAD' });
    expect(head.headers.get('cache-control')).toBe('public, max-age=300, no-transform');
    // The invite page and a refusal page are HTML too; the viewer's files and a refusal's line of text are left alone.
    expect((await relay.http(`/s/${ROOM}`, { headers: DOCUMENT })).headers.get('cache-control')).toBe('no-store, no-transform');
    expect((await relay.http('/nothing-here', { headers: DOCUMENT })).headers.get('cache-control')).toBe('no-store, no-transform');
    expect((await relay.http('/nothing-here')).headers.get('cache-control') ?? '').not.toContain('no-transform');
    expect((await relay.http('/_viewer/mark.svg')).headers.get('cache-control') ?? '').not.toContain('no-transform');
  });

  it('leave the host’s tunnelled HTML untouched by the edge too, and its other files as the host sent them', async () => {
    const room = await openRoom(relay);
    const ann = await admittedGuest(relay, room);
    const page = '<!doctype html><title>Bakery</title><h1>Fresh bread</h1>';
    const asking = relay.http(`${room.previewOrigin}/menu`, { headers: { cookie: ann.cookie } });
    const request = await room.host.next('preview:request');
    expect(request.target).toBe('/menu');
    answerPreview(room.host, request.requestId, {
      headers: [['content-type', 'text/html; charset=utf-8']],
      body: new TextEncoder().encode(page)
    });
    const html = await asking;
    expect([html.status, html.headers.get('cache-control'), await html.text()]).toEqual([
      200,
      `${PREVIEW_CACHE_CONTROL}, no-transform`,
      page
    ]);

    const styles = relay.http(`${room.previewOrigin}/site.css`, { headers: { cookie: ann.cookie } });
    const css = await room.host.next('preview:request');
    expect(css.target).toBe('/site.css');
    answerPreview(room.host, css.requestId, { headers: [['content-type', 'text/css']], body: new TextEncoder().encode('h1{color:red}') });
    const sheet = await styles;
    expect([sheet.headers.get('cache-control'), await sheet.text()]).toEqual([PREVIEW_CACHE_CONTROL, 'h1{color:red}']);
    // The type is read as a browser reads it: any case, with or without parameters, XHTML too, and nothing that merely starts alike.
    for (const [type, transformable] of [
      ['Text/HTML', true],
      ['application/xhtml+xml; charset=utf-8', true],
      ['text/html-extra', false]
    ] as const) {
      const pending = relay.http(`${room.previewOrigin}/typed`, { headers: { cookie: ann.cookie } });
      const typed = await room.host.next('preview:request');
      answerPreview(room.host, typed.requestId, { headers: [['content-type', type]], body: new TextEncoder().encode('<p>x</p>') });
      const response = await pending;
      await response.arrayBuffer();
      expect(response.headers.get('cache-control'), type).toBe(
        transformable ? `${PREVIEW_CACHE_CONTROL}, no-transform` : PREVIEW_CACHE_CONTROL
      );
    }
    room.host.close();
  });

  it('are a page for a browser and the same line as before for anything else, chosen by the request', async () => {
    const page = await relay.http('/s/not-a-room', { headers: DOCUMENT });
    expect(page.status).toBe(404);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(page.headers.get('vary')).toBe('Sec-Fetch-Dest, Accept');
    expect(page.headers.get('content-security-policy')).toContain("default-src 'none'");
    const html = await page.text();
    expect(html).toContain('<h1>This invite link doesn’t work</h1>');
    expect(html).toContain('src="http://relay.test/_viewer/mark.svg"');

    const text = await relay.http('/s/not-a-room');
    expect(text.status).toBe(404);
    expect(text.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(text.headers.get('vary')).toBe('Sec-Fetch-Dest, Accept');
    expect(await text.text()).toBe('Not found.\n');

    expect(await (await relay.http('/nothing-here', { headers: DOCUMENT })).text()).toContain('<h1>Page not found</h1>');
    const head = await relay.http('/s/not-a-room', { method: 'HEAD', headers: DOCUMENT });
    expect([head.status, head.headers.get('content-type'), await head.text()]).toEqual([404, 'text/html; charset=utf-8', '']);
    // A socket's address opened in a tab keeps its own status. (The runtime drops the hop-by-hop Upgrade header from
    // either answer, so it is not asserted here.)
    const socket = await relay.http('/ws/host', { headers: DOCUMENT });
    expect([socket.status, socket.headers.get('content-type')]).toEqual([426, 'text/html; charset=utf-8']);
    expect(await socket.text()).toContain('<h1>Page not found</h1>');
    // A live session's own socket address leads to its invite link.
    const room = await relay.http(`/s/${ROOM}/ws`, { headers: DOCUMENT });
    expect(room.status).toBe(426);
    const roomHtml = await room.text();
    expect(roomHtml).toContain('<h1>This isn’t the invite link</h1>');
    expect(roomHtml).toContain(`<a class="btn" href="/s/${ROOM}">Open the invite link</a>`);
  });

  it('never show a browser the relay’s own configuration', async () => {
    const broken = await startRelay({ RELAY_ORIGIN: 'not an origin' });
    try {
      const html = await (await broken.http(`/s/${ROOM}`, { headers: DOCUMENT })).text();
      expect(html).toContain('<h1>Live sessions aren’t available here</h1>');
      expect(html).not.toContain('RELAY_ORIGIN');
      // Its mark would be refused the same way, so the brand line is the name alone.
      expect(html).not.toContain('<img');
      const framed = await (
        await broken.http(`/s/${ROOM}`, {
          headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-site' }
        })
      ).text();
      expect(framed).toContain('<h2>Live sessions aren’t available here</h2>');
      expect(framed).not.toContain('RELAY_ORIGIN');
      expect(await (await broken.http(`/s/${ROOM}`)).text()).toContain('RELAY_ORIGIN');
    } finally {
      await broken.dispose();
    }
  });

  it('on a room’s preview say why the guest can’t see it, in a tab and in the viewer’s frame', async () => {
    const room = await openRoom(relay);
    const ann = await admittedGuest(relay, room);
    const at = `${room.previewOrigin}/`;

    const locked = await relay.http(at, { headers: DOCUMENT });
    expect(locked.status).toBe(401);
    const html = await locked.text();
    expect(html).toContain('<h1>This preview is private</h1>');
    // A preview's page names the relay's own host for the mark: the preview origin serves none of the viewer's files.
    expect(html).toContain('src="http://relay.test/_viewer/mark.svg"');

    const framed = await relay.http(at, {
      headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-site' }
    });
    expect(framed.status).toBe(401);
    expect(framed.headers.get('cache-control')).toBe('no-store, no-transform');
    const notice = await framed.text();
    expect(notice).toContain(`<script src="${room.previewOrigin}/__siteorigin/live.js" data-refused></script>`);
    expect(notice).toContain('<h2>The preview isn’t available</h2>');

    // The host drops: the room's own answer is a page for a tab, and keeps its status and Retry-After.
    room.host.close();
    await wait(200);
    const away = await relay.http(at, { headers: { ...DOCUMENT, cookie: ann.cookie } });
    expect([away.status, away.headers.get('retry-after'), away.headers.get('x-relay-page'), away.headers.get('x-relay-refused')]).toEqual([
      503,
      '5',
      null,
      null
    ]);
    const awayHtml = await away.text();
    expect(awayHtml).toContain('<h1>The host isn’t connected</h1>');
    expect(awayHtml).toContain('<a class="btn" href="">Try again</a>');
    // In the frame it is the notice, without the refusal signal: the viewer handles the host's absence itself.
    const awayFramed = await relay.http(at, {
      headers: { 'sec-fetch-dest': 'iframe', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'same-site', cookie: ann.cookie }
    });
    expect([
      awayFramed.status,
      awayFramed.headers.get('retry-after'),
      awayFramed.headers.get('vary'),
      awayFramed.headers.get('x-relay-page')
    ]).toEqual([503, '5', 'Sec-Fetch-Dest, Accept', null]);
    const awayNotice = await awayFramed.text();
    expect(awayNotice).toContain('<h2>The host isn’t connected</h2>');
    expect(awayNotice).not.toContain('data-refused');
    const plain = await relay.http(at, { headers: { cookie: ann.cookie } });
    expect([plain.status, plain.headers.get('content-type'), plain.headers.get('x-relay-page')]).toEqual([
      503,
      'text/plain; charset=utf-8',
      null
    ]);
    expect(await plain.text()).toBe('The host is not connected right now.\n');
  });

  it('on an ended session’s preview say it has ended', async () => {
    const room = await openRoom(relay);
    const ann = await admittedGuest(relay, room);
    room.host.send('host-to-relay', { type: 'room:end' });
    await wait(200);
    const ended = await relay.http(`${room.previewOrigin}/`, { headers: { ...DOCUMENT, cookie: ann.cookie } });
    expect([ended.status, ended.headers.get('x-relay-page')]).toEqual([404, null]);
    expect(await ended.text()).toContain('<h1>This session has ended</h1>');
    const plain = await relay.http(`${room.previewOrigin}/`, { headers: { cookie: ann.cookie } });
    expect(await plain.text()).toBe('There is no live session here. It may have ended.\n');
    room.host.close();
  });
});

describe('a relay on HTTPS', () => {
  let relay: Relay;
  beforeAll(async () => {
    relay = await startRelay({ RELAY_ORIGIN: 'https://relay.test' });
  }, 60_000);
  afterAll(() => relay?.dispose());

  it('sends a page asked for over plain HTTP to the same address over HTTPS, and nothing else', async () => {
    // relay.http reaches the Worker over plain HTTP, as a browser typing http:// would.
    for (const path of ['/', `/s/${ROOM}?from=mail`, '/nothing-here']) {
      const moved = await relay.http(path, { headers: DOCUMENT });
      expect([moved.status, moved.headers.get('location')], path).toEqual([301, `https://relay.test${path}`]);
    }
    const head = await relay.http('/', { method: 'HEAD' });
    expect([head.status, head.headers.get('location')]).toEqual([301, 'https://relay.test/']);
    // The port a plain-HTTP address names is not the relay's on HTTPS.
    expect((await relay.http('http://relay.test:8080/s/x')).headers.get('location')).toBe('https://relay.test/s/x');
    // A room's preview moves too; any other name under the domain is not one the relay serves over HTTPS, so stays put.
    const preview = (await roomPreviewOrigin('https://relay.test', ROOM)).replace('https:', 'http:');
    const previewMoved = await relay.http(`${preview}/about`);
    expect([previewMoved.status, previewMoved.headers.get('location')]).toEqual([301, `${preview.replace('http:', 'https:')}/about`]);
    for (const other of [
      'http://www.relay.test/',
      `http://x.${new URL(preview).hostname}/`,
      'http://relay.test.example/',
      'http://notrelay.test/'
    ]) {
      const stays = await relay.http(other);
      expect([stays.status, stays.headers.get('location')], other).toEqual([404, null]);
    }
    // A form and a socket are not pages to move: they are refused over plain HTTP as before.
    const post = await relay.http('/', { method: 'POST' });
    expect([post.status, post.headers.get('location')]).toEqual([404, null]);
    const socket = await relay.http('/ws/host', {
      headers: {
        upgrade: 'websocket',
        connection: 'Upgrade',
        'sec-websocket-version': '13',
        'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ=='
      }
    });
    expect([socket.status, socket.headers.get('location')]).toEqual([404, null]);
    // Cloudflare says how the visitor came in X-Forwarded-Proto. MF-Original-URL keeps the simulator from reading it
    // into the URL, so the Worker sees an http: URL and only the header says otherwise.
    const pinned = { ...DOCUMENT, 'mf-original-url': 'http://relay.test/' };
    const viaHttps = await relay.http('/', { headers: { ...pinned, 'x-forwarded-proto': 'https' } });
    expect([viaHttps.status, viaHttps.headers.get('location')]).toEqual([404, null]);
    const viaHttp = await relay.http('/', { headers: { ...pinned, 'x-forwarded-proto': 'http' } });
    expect([viaHttp.status, viaHttp.headers.get('location')]).toEqual([301, 'https://relay.test/']);
  });
});
describe('the exported website’s preview pages', () => {
  let previews: StaticPreviews;
  let scratch: string;
  afterEach(() => {
    previews?.stopAll();
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  });
  const exported = (name: string) => {
    const root = join(scratch, name);
    mkdirSync(root, { recursive: true });
    writeFileSync(join(root, 'index.html'), '<!doctype html><title>Home</title>');
    return root;
  };

  it('show a missing page with its address and the way home, under the site’s base path', async () => {
    scratch = mkdtempSync(join(tmpdir(), 'served-pages-'));
    previews = new StaticPreviews();
    const url = await previews.serve(exported('site'), '/demo');
    const missing = await fetch(`${url}<b>pricing</b>/`);
    expect([missing.status, missing.headers.get('cache-control')]).toEqual([404, 'no-store']);
    const html = await missing.text();
    expect(html).toContain('<h1>Page not found</h1>');
    expect(html).toContain('<code>/demo/&#60;b&#62;pricing&#60;/b&#62;/</code>');
    expect(html).toContain('<a class="btn" href="/demo/">Go to the home page</a>');
    expect(html).toContain('<span class="brand-label">Export preview</span>');
    expect(html).not.toContain('<img');
  });

  it('send the author back to the app, not to a home page, when the export has none', async () => {
    scratch = mkdtempSync(join(tmpdir(), 'served-pages-'));
    previews = new StaticPreviews();
    const root = join(scratch, 'empty');
    mkdirSync(root);
    const url = await previews.serve(root);
    for (const page of ['', 'pricing/']) {
      const html = await (await fetch(`${url}${page}`)).text();
      expect(html).not.toContain('Go to the home page');
      expect(html).toContain('Export the website again from SiteOrigin Builder, then open its preview.');
    }
  });

  it('say a moved export’s preview has stopped, and where to open a current one', async () => {
    scratch = mkdtempSync(join(tmpdir(), 'served-pages-'));
    previews = new StaticPreviews();
    const root = exported('site');
    const url = await previews.serve(root);
    renameSync(root, join(scratch, 'moved'));
    const gone = await fetch(url);
    expect([gone.status, gone.headers.get('cache-control')]).toEqual([410, 'no-store']);
    const html = await gone.text();
    expect(html).toContain('<h1>This preview has stopped</h1>');
    expect(html).toContain('Open a current preview from Export files in the Publish dialog in SiteOrigin Builder.');
  });
});
