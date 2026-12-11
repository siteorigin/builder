/**
 * Password protected on a Node.js server (#2618, main/password-gate.ts): the lock page drawn from the built not-found
 * page, the check in front of everything adapter-node sends (through `node index.js` and `handler.js` alike), the
 * signed session, and what the export and the host's smoke check expect of it.
 */
import { pbkdf2Sync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import {
  CLOUDFLARE_PASSWORD_COST,
  hashSitePassword,
  isSitePassword,
  LOCK_PAGE_CLASS,
  passwordDeliveryStop,
  passwordHostNote,
  holdingStatus,
  sitePassword,
  visibilityNoindex,
  type SitePassword,
  passwordLeftToHost,
  passwordPublishStop,
  HOST_PASSWORD_EXPORT_NOTE
} from '@shared/site-visibility';
import { siteNoindex } from '@shared/seo';
import { NODE_SITE_MODULE } from '../../src/main/maintenance';
import {
  firstScriptFile,
  folderGuardedRoutes,
  isLockHtml,
  lazilyOwned,
  lockAnswerProblem,
  lockPageHtml,
  PASSWORD_CONFIG_FILE,
  PasswordBuildError,
  protectNodeServer,
  SESSION_COOKIE,
  sessionValue,
  unlockedAddress,
  UNLOCK_PATH
} from '../../src/main/password-gate';
import { serveBuilt } from '../../src/runtime/serve-built';
import { writeAdapterNodeBuild } from './fixtures/fake-adapter-node';

const dirs: string[] = [];
const servers: Server[] = [];
const origin = process.env.ORIGIN;
type Globals = { __siteServerStarted?: boolean; __siteServerAnswered?: string[] };
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  if (origin === undefined) delete process.env.ORIGIN;
  else process.env.ORIGIN = origin;
  delete (globalThis as Globals).__siteServerStarted;
  delete (globalThis as Globals).__siteServerAnswered;
});
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-password-')));
  dirs.push(d);
  return d;
};
const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const PASSWORD = 'open sesame';
/** A record for PASSWORD, made as the section makes one (hashSitePassword), with a fixed salt. */
const record = (): Promise<SitePassword> => hashSitePassword(PASSWORD, new Uint8Array(16).fill(7));

/**
 * The built not-found page of a site under /shop: its stylesheets, a font, its icon, SvelteKit's scripts, a style
 * of a page's own that would hide a form, a canonical link, and the site's header with its menu.
 */
const NOT_FOUND = `<!doctype html>
<html lang="fr" dir="ltr">
<head>
<meta charset="utf-8" />
<link href="/shop/_app/immutable/assets/inter.abc.woff2" rel="preload" as="font" type="font/woff2" crossorigin>
<link href="/shop/_app/immutable/entry/start.abc.js" rel="modulepreload">
<script>document.documentElement.classList.add("so-js");</script>
<link rel="icon" href="/shop/favicon.svg" type="image/svg+xml"/>
<link rel="canonical" href="https://shop.example/shop/">
<link rel="manifest" href="/shop/manifest.webmanifest"/>
<style>form { display: none !important }</style>
<script>const tpl = '<link rel="stylesheet" href="/shop/files/brochure.pdf">';</script>
<template><link rel="icon" href="/shop/files/brochure.pdf"></template>
<link rel="stylesheet alternate" href="theme.css">
<meta name="note" content='<link rel="icon" href="/shop/files/brochure.pdf">'>
<link rel="stylesheet" href="https://fonts.example/css2?family=Inter">
<link rel="stylesheet" href="http://insecure.example/x.css">
<title>Page not found · Shop</title>
<link href="/shop/_app/immutable/assets/0.abc.css" rel="stylesheet">
</head>
<body><div style="display: contents"><header class="so-header"><a href="/shop/about/">About us</a></header><p>Not here.</p>
<script>{ __sveltekit_abc = { base: "/shop" }; import("/shop/_app/immutable/entry/start.abc.js"); }</script></div></body>
</html>`;

/** The site's files under /shop: the theme's stylesheet and the font it loads, scripts, a brochure, the logo. */
function siteFiles(root: string) {
  // The shared stylesheet also names a private page's section background, which must stay behind the password.
  put(
    join(root, '_app/immutable/assets/0.abc.css'),
    '@font-face{src:url(./inter.abc.woff2)} .so-container{width:100%} .s-private{background:url(/shop/uploads/private-plan.jpg)}'
  );
  put(join(root, 'uploads/private-plan.jpg'), 'jpg');
  put(join(root, 'theme.css'), 'body{color:black}');
  put(join(root, '_app/immutable/assets/inter.abc.woff2'), 'font');
  put(join(root, '_app/immutable/entry/start.abc.js'), 'export const secret = "About us";');
  put(join(root, '_app/immutable/nodes/3.abc.js'), 'export const page = "Our private plans";');
  put(join(root, 'favicon.svg'), '<svg/>');
  put(join(root, 'uploads/logo.png'), 'png');
  put(join(root, 'files/brochure.pdf'), 'pdf'.repeat(100));
  put(join(root, 'robots.txt'), 'User-agent: *\nAllow: /\n');
}

/** A project state the lock page is drawn from: the site's name, the lock page's text and its logo. */
const state = (site: Record<string, unknown> = {}): ProjectState =>
  ({
    site: {
      name: 'Shop',
      language: 'fr',
      pageOrder: [],
      identity: { logo: 'logo' },
      shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } },
      visibility: 'password',
      ...site
    },
    pages: {},
    components: {},
    collections: {},
    assets: { assets: { logo: { id: 'logo', kind: 'image', file: 'static/uploads/logo.png', width: 200, height: 80 } } }
  }) as unknown as ProjectState;

/** A Node.js server for the site under /shop, built as adapter-node builds it. */
function nodeBuild() {
  const out = join(temp(), 'build');
  siteFiles(join(out, 'client', 'shop'));
  put(join(out, 'prerendered/shop/index.html'), '<p>Home: our private plans</p>');
  put(join(out, 'prerendered/shop/about/index.html'), '<p>About us</p>');
  put(join(out, 'prerendered/shop/404.html'), NOT_FOUND);
  writeAdapterNodeBuild(out, '/shop');
  put(join(out, 'package.json'), '{"type":"module"}');
  return out;
}

async function serve(out: string, entry: 'handler.js' | 'index.js') {
  const { url, server } = await serveBuilt(
    out,
    (file) => import(pathToFileURL(join(dirname(file), entry)).href + `?${Math.random()}`) as Promise<{ handler?: unknown }>
  );
  servers.push(server);
  return url;
}

const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';
const unlock = (at: string, password: string, next = '/shop/about/', cookie?: string) =>
  fetch(`${at}/shop${UNLOCK_PATH}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    body: new URLSearchParams({ next, password }).toString()
  });

describe('the lock page', () => {
  it('is drawn in the site’s own styles from the built not-found page, with nothing else of it', async () => {
    const html = lockPageHtml(state({ holdingPage: { title: 'Members <only>' } }), '/shop', NOT_FOUND);
    expect(isLockHtml(html)).toBe(true);
    expect(html).toContain(`class="so-holding ${LOCK_PAGE_CLASS}"`);
    expect(html).toContain('<html lang="fr" dir="ltr">');
    // Its stylesheets, font and icon, written again from their own attributes.
    expect(html).toContain('<link rel="stylesheet" href="/shop/_app/immutable/assets/0.abc.css">');
    expect(html).toContain(
      '<link rel="preload" href="/shop/_app/immutable/assets/inter.abc.woff2" as="font" type="font/woff2" crossorigin>'
    );
    expect(html).toContain('<link rel="icon" href="/shop/favicon.svg" type="image/svg+xml">');
    // One relation each, from the root; nothing written inside a script or a template is taken for a tag.
    expect(html).toContain('<link rel="stylesheet" href="/shop/theme.css">');
    expect(html).not.toContain('brochure.pdf');
    // Another site's stylesheet is loaded from there, over HTTPS only.
    expect(html).toContain('<link rel="stylesheet" href="https://fonts.example/css2?family=Inter">');
    expect(html).not.toContain('insecure.example');
    // No script, no style of a page's own, and nothing of the page: no header, no link to another page.
    expect(html).not.toMatch(/<script|modulepreload|display: none !important|canonical|manifest|so-header|About us/);
    expect(html).toContain('<meta name="robots" content="noindex">');
    // The author's title, escaped; the mode's message while none is written; the logo under the base path.
    expect(html).toContain('<h1 class="so-holding__title">Members &lt;only&gt;</h1>');
    expect(html).toContain('<title>Members &lt;only&gt; · Shop</title>');
    expect(html).toContain('Enter the password to see it.');
    expect(html).toContain('<img class="so-holding__logo" src="/shop/uploads/logo.png" alt="Shop" width="200" height="80">');
    // Its form posts to the unlock address under the base path, with a password field.
    expect(html).toContain(`action="/shop${UNLOCK_PATH}"`);
    expect(html).toMatch(/<input[^>]*name="password"[^>]*type="password"/);
  });
});

describe('a Node.js server that is Password protected', () => {
  it('asks for the password before every page, file and endpoint, through both entry points', async () => {
    const out = nodeBuild();
    const { key } = await protectNodeServer(out, '/shop', state(), await record());
    expect(existsSync(join(out, NODE_SITE_MODULE))).toBe(true);
    // The password itself is nowhere in the build, and its settings are the owner's alone.
    const config = readFileSync(join(out, PASSWORD_CONFIG_FILE), 'utf8');
    expect(config).not.toContain(PASSWORD);
    expect(readFileSync(join(out, 'adapter-node.js'), 'utf8')).not.toContain(PASSWORD);
    if (process.platform !== 'win32') expect(statSync(join(out, PASSWORD_CONFIG_FILE)).mode & 0o077).toBe(0);
    for (const entry of ['index.js', 'handler.js'] as const) {
      const at = await serve(out, entry);
      // Without a session: every address, however it is spelled, any method, the lock page.
      for (const path of [
        '/shop/',
        '/shop',
        '/shop/about/',
        '/shop/about',
        '/shop/%61bout/',
        '/shop/about/../about/',
        '/shop/404.html',
        '/shop/nowhere/',
        '/shop/files/brochure.pdf',
        '/shop/_app/immutable/entry/start.abc.js',
        '/shop/_app/immutable/nodes/3.abc.js',
        '/shop/uploads/private-plan.jpg',
        '/shop/robots.txt',
        '/shop/api/echo',
        '/elsewhere'
      ]) {
        const res = await fetch(at + path, { redirect: 'manual' });
        expect([path, res.status]).toEqual([path, 401]);
        expect(await lockAnswerProblem(res, () => res.text())).toBeNull();
      }
      const posted = await fetch(`${at}/shop/api/echo`, { method: 'POST', body: 'hello' });
      expect(posted.status).toBe(401);
      const head = await fetch(`${at}/shop/about/`, { method: 'HEAD' });
      expect(head.status).toBe(401);
      expect(await head.text()).toBe('');
      // The lock page's own files only answer: its stylesheet, its font, the logo and the icon.
      for (const file of [
        '_app/immutable/assets/0.abc.css',
        '_app/immutable/assets/inter.abc.woff2',
        'theme.css',
        'uploads/logo.png',
        'favicon.svg'
      ])
        expect([file, (await fetch(`${at}/shop/${file}`)).status]).toEqual([file, 200]);
      // The site's own server code never answered a visitor without the password.
      expect((globalThis as Globals).__siteServerAnswered ?? []).toEqual([]);

      // A wrong password says so; the right one sets the session and leads back.
      const wrong = await unlock(at, 'nope');
      expect(wrong.status).toBe(401);
      expect(wrong.headers.get('set-cookie')).toBeNull();
      const wrongPage = await wrong.text();
      expect(wrongPage).toMatch(/data-so-lock-error>That password/);
      expect(wrongPage).toContain('name="next" value="/shop/about/"');
      const right = await unlock(at, PASSWORD);
      expect(right.status).toBe(303);
      expect(right.headers.get('location')).toBe('/shop/about/');
      expect(right.headers.get('set-cookie')).toMatch(
        new RegExp(`^${SESSION_COOKIE}=v1\\.\\d+\\.[\\w-]{43}; Path=/shop; Max-Age=\\d+; HttpOnly; SameSite=Lax$`)
      );
      const cookie = cookieOf(right);

      // With the session: pages, files and endpoints as adapter-node sends them, none kept by a shared cache.
      const page = await fetch(`${at}/shop/about/`, { headers: { cookie } });
      expect(page.status).toBe(200);
      expect(await page.text()).toBe('<p>About us</p>');
      // A page is never kept; another file only to be asked for again before each use.
      expect(page.headers.get('cache-control')).toBe('private, no-store');
      const etag = page.headers.get('etag')!;
      expect(etag).toMatch(/^"[\w-]+"$/);
      expect((await fetch(`${at}/shop/about/`, { headers: { cookie, 'if-none-match': etag } })).status).toBe(304);
      const moved = await fetch(`${at}/shop/about?x=1`, { headers: { cookie }, redirect: 'manual' });
      expect([moved.status, moved.headers.get('location')]).toEqual([308, './about/?x=1']);
      const chunk = await fetch(`${at}/shop/_app/immutable/nodes/3.abc.js`, { headers: { cookie } });
      expect([chunk.status, chunk.headers.get('cache-control')]).toEqual([200, 'private, no-cache']);
      const part = await fetch(`${at}/shop/files/brochure.pdf`, { headers: { cookie, range: 'bytes=0-4' } });
      expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 0-4/300', 'pdfpd']);
      expect((await fetch(`${at}/shop/files/brochure.pdf`, { method: 'POST', headers: { cookie } })).status).toBe(405);
      // An endpoint gets its request whole, and what it answers is kept private.
      const echoed = await fetch(`${at}/shop/api/echo`, {
        method: 'POST',
        headers: { cookie, 'content-type': 'text/plain' },
        body: 'hello'
      });
      expect(await echoed.json()).toEqual({ method: 'POST', body: 'hello' });
      expect(echoed.headers.get('cache-control')).toBe('private, no-store');
      expect([
        echoed.headers.get('cdn-cache-control'),
        echoed.headers.get('surrogate-control'),
        echoed.headers.get('edge-control')
      ]).toEqual([null, null, null]);
      expect((await fetch(`${at}/shop/nowhere/`, { headers: { cookie } })).status).toBe(404);

      // The password is only ever taken at its own address, never passed on, whether or not a session is sent with it.
      const again = await unlock(at, PASSWORD, '/shop/', cookie);
      expect(again.status).toBe(303);
      expect((globalThis as Globals).__siteServerAnswered!.some((a) => a.includes('unlock'))).toBe(false);
      // It leads back only within the site.
      for (const next of [
        '//evil.example/',
        'https://evil.example/',
        '/elsewhere/',
        '/shop/../elsewhere/',
        `/shop${UNLOCK_PATH}`,
        'about/'
      ])
        expect([next, (await unlock(at, PASSWORD, next)).headers.get('location')]).toEqual([next, '/shop/']);
      expect((await unlock(at, PASSWORD, '/shop/about/?q=1')).headers.get('location')).toBe('/shop/about/?q=1');
      // The address asked for goes back into the form as it is, whatever it holds.
      expect(await (await fetch(`${at}/shop/x$'y/?a=$&`)).text()).toContain(`name="next" value="/shop/x$'y/?a=$&amp;"`);
      // Another site's session under the root, sent beside this one, takes nothing from it.
      expect(
        (await fetch(`${at}/shop/`, { headers: { cookie: `${cookie}; ${SESSION_COOKIE}=v1.9999999999.${'A'.repeat(43)}` } })).status
      ).toBe(200);
      expect(
        (await fetch(`${at}/shop/`, { headers: { cookie: `${SESSION_COOKIE}=v1.9999999999.${'A'.repeat(43)}; ${cookie}` } })).status
      ).toBe(200);

      // A session made by the export from the key opens the site; one tampered with, expired, or for another base doesn't.
      const now = Math.floor(Date.now() / 1000);
      expect(
        (await fetch(`${at}/shop/`, { headers: { cookie: `${SESSION_COOKIE}=${sessionValue(key, '/shop', now + 60)}` } })).status
      ).toBe(200);
      const mac = cookie.split('=')[1].split('.')[2];
      const tampered = `${cookie.split('=')[1].slice(0, -mac.length)}${mac[0] === 'A' ? 'B' : 'A'}${mac.slice(1)}`;
      for (const value of [
        sessionValue(key, '/shop', now - 1),
        sessionValue(key, '', now + 60),
        sessionValue(Buffer.alloc(32, 1).toString('base64url'), '/shop', now + 60),
        tampered,
        'v1.9999999999.x'
      ])
        expect([value, (await fetch(`${at}/shop/`, { headers: { cookie: `${SESSION_COOKIE}=${value}` } })).status]).toEqual([value, 401]);
      delete (globalThis as Globals).__siteServerAnswered;
    }
    // Set up once only.
    await expect(protectNodeServer(out, '/shop', state(), await record())).rejects.toBeInstanceOf(PasswordBuildError);
  });

  it('keeps everyone out when its password settings are missing or unreadable', async () => {
    // Missing, not JSON, wrong sizes, and one that keeps the very key bytes in a shape not as written.
    const malformed = [
      null,
      '{ not json',
      JSON.stringify({ version: 1, algorithm: 'PBKDF2-SHA256', iterations: 100000, salt: 'x', hash: 'y', key: 'z' }),
      'array-key',
      'extra-field'
    ];
    for (const settings of malformed) {
      const out = nodeBuild();
      const { key } = await protectNodeServer(out, '/shop', state(), await record());
      const written = JSON.parse(readFileSync(join(out, PASSWORD_CONFIG_FILE), 'utf8'));
      if (settings === null) rmSync(join(out, PASSWORD_CONFIG_FILE));
      else if (settings === 'array-key') writeFileSync(join(out, PASSWORD_CONFIG_FILE), JSON.stringify({ ...written, key: [written.key] }));
      else if (settings === 'extra-field') writeFileSync(join(out, PASSWORD_CONFIG_FILE), JSON.stringify({ ...written, note: 1 }));
      else writeFileSync(join(out, PASSWORD_CONFIG_FILE), settings);
      const at = await serve(out, 'handler.js');
      expect((await fetch(`${at}/shop/`)).status).toBe(401);
      expect((await unlock(at, PASSWORD)).status).toBe(401);
      expect(
        (
          await fetch(`${at}/shop/`, {
            headers: { cookie: `${SESSION_COOKIE}=${sessionValue(key, '/shop', Math.floor(Date.now() / 1000) + 60)}` }
          })
        ).status
      ).toBe(401);
    }
  });

  it('stops on a build laid out otherwise, without its not-found page, or already protected, changing nothing', async () => {
    const out = nodeBuild();
    const settings = readFileSync(join(out, 'adapter-node.js'), 'utf8');
    writeFileSync(join(out, 'adapter-node.js'), settings.replace('export const assets', 'export const files'));
    await expect(protectNodeServer(out, '/shop', state(), await record())).rejects.toBeInstanceOf(PasswordBuildError);
    expect(existsSync(join(out, PASSWORD_CONFIG_FILE))).toBe(false);
    const bare = nodeBuild();
    rmSync(join(bare, 'prerendered/shop/404.html'));
    await expect(protectNodeServer(bare, '/shop', state(), await record())).rejects.toBeInstanceOf(PasswordBuildError);
    expect(existsSync(join(bare, NODE_SITE_MODULE))).toBe(false);
    // A settings module already kept aside (by Maintenance, say) is never written over.
    const kept = nodeBuild();
    writeFileSync(join(kept, NODE_SITE_MODULE), 'export {};');
    await expect(protectNodeServer(kept, '/shop', state(), await record())).rejects.toBeInstanceOf(PasswordBuildError);
    expect(readFileSync(join(kept, NODE_SITE_MODULE), 'utf8')).toBe('export {};');
  });

  it('leads back only within a site served from the root', async () => {
    const out = join(temp(), 'build');
    siteFiles(join(out, 'client'));
    put(join(out, 'prerendered/index.html'), '<p>Home</p>');
    put(join(out, 'prerendered/404.html'), NOT_FOUND.replaceAll('/shop/', '/'));
    writeAdapterNodeBuild(out, '');
    put(join(out, 'package.json'), '{"type":"module"}');
    await protectNodeServer(out, '', state(), await record());
    const at = await serve(out, 'handler.js');
    const go = (next: string) =>
      fetch(`${at}${UNLOCK_PATH}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ next, password: PASSWORD }).toString()
      });
    for (const next of ['/a/..//example.org/', '//example.org/', '/\\example.org/'])
      expect([next, (await go(next)).headers.get('location')]).toEqual([next, '/']);
    expect((await go('/about/')).headers.get('set-cookie')).toContain('Path=/;');
    // A form too long to be one is answered, not cut off.
    const long = await fetch(`${at}${UNLOCK_PATH}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: `password=${'x'.repeat(20_000)}`
    });
    expect(long.status).toBe(401);
    // Nor is another kind of body read as one.
    expect(
      (
        await fetch(`${at}${UNLOCK_PATH}`, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/x-www-form-urlencoded-extra' },
          body: `password=${PASSWORD}`
        })
      ).status
    ).toBe(401);
  });

  it('is what the export’s own check finds, and a server without the check is not', async () => {
    const open = nodeBuild();
    const plain = await serve(open, 'handler.js');
    expect(await unlockedAddress(`${plain}/shop`, ['/files/brochure.pdf'], undefined, fetch, true)).toEqual({
      path: '/shop/',
      answer: 'HTTP 200'
    });
    const out = nodeBuild();
    await protectNodeServer(out, '/shop', state(), await record());
    const at = await serve(out, 'handler.js');
    const script = await firstScriptFile(join(out, 'client', 'shop'));
    expect(script).toMatch(/\.js$/);
    expect(await unlockedAddress(`${at}/shop`, [`/${script}`], undefined, fetch, true)).toBeNull();
  });
});

describe('the password as the project keeps it', () => {
  it('is a salted PBKDF2-SHA256 hash a server checks with Node’s own crypto', async () => {
    const r = await hashSitePassword(PASSWORD);
    expect(isSitePassword(r)).toBe(true);
    expect(r.iterations).toBe(100_000);
    expect(JSON.stringify(r)).not.toContain(PASSWORD);
    expect(pbkdf2Sync(PASSWORD, Buffer.from(r.salt, 'base64url'), r.iterations, 32, 'sha256').toString('base64url')).toBe(r.hash);
    // A new salt each time.
    expect((await hashSitePassword(PASSWORD)).salt).not.toBe(r.salt);
    expect(isSitePassword({ ...r, iterations: 1 })).toBe(false);
    expect(isSitePassword({ ...r, hash: 'short' })).toBe(false);
    expect(isSitePassword({ ...r, extra: 1 })).toBe(false);
    // Written only as an encoder writes it: a last character with spare bits set is not the same record to a server.
    expect(isSitePassword({ ...r, hash: `${r.hash.slice(0, -1)}B` })).toBe(false);
    expect(isSitePassword({ ...r, hash: `${'A'.repeat(42)}B` })).toBe(false);
    expect(sitePassword({ password: { ...r, salt: 'x' } })).toBeNull();
  });

  it('is delivered only where a password is checked, and only once one is set', async () => {
    const password = await record();
    expect(passwordDeliveryStop({}, 'static')).toBeNull();
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'node')).toBeNull();
    expect(passwordDeliveryStop({ visibility: 'password' }, 'node')).toContain('no password is set');
    expect(passwordDeliveryStop({ visibility: 'password', password: { ...password, hash: 'x' } }, 'node')).toContain('no password is set');
    // A static website exported for Cloudflare Pages carries the check Pages runs in front of it (#2619, #3101), once
    // a password is set.
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'static')).toBeNull();
    expect(passwordDeliveryStop({ visibility: 'password' }, 'static')).toContain('no password is set, so the site wasn’t exported');
    // Published straight to Cloudflare (Pages or a Worker); Vercel and Netlify are left to their own protection
    // (passwordPublishStop, below), and no other host checks one.
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'host', 'cloudflare')).toBeNull();
    expect(passwordDeliveryStop({ visibility: 'password' }, 'host', 'cloudflare')).toBe(
      'Password protected is on, but no password is set, so nothing was published. Set one under Site visibility, then publish again.'
    );
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'host', 'vercel')).toContain(
      'can’t check a password on Vercel yet, so nothing was published. Publish to Cloudflare'
    );
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'host', 'netlify')).toContain('on Netlify yet');
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'host', 'web-server')).toContain('on Web server yet');
    expect(passwordDeliveryStop({ visibility: 'password', password }, 'git')).toContain('builds the site from its repository');
    expect(passwordHostNote({ visibility: 'password' })).toContain(
      'Published to Cloudflare Pages, or exported for Cloudflare Pages and uploaded there, the website asks for the password before it sends any page or file'
    );
    expect(passwordHostNote({ visibility: 'password' })).toContain(
      'Anywhere else a static website is plain files that check no password: published to Vercel or Netlify, only the host’s own protection can check one'
    );
    expect(passwordHostNote({ visibility: 'password' })).toContain(CLOUDFLARE_PASSWORD_COST);
    expect(CLOUDFLARE_PASSWORD_COST).toContain('Cloudflare’s free 100,000 requests a day, shared with the account’s other Workers');
    expect(passwordHostNote({ visibility: 'password' })).toContain(
      'Publishing from SiteOrigin Builder sets the Pages project to Fail closed'
    );
    expect(passwordHostNote({ visibility: 'password', deployTarget: 'node' })).toContain(
      'asks for the password before it sends any page, file or API endpoint'
    );
    expect(passwordHostNote({ visibility: 'password', deployTarget: 'node' })).toContain(CLOUDFLARE_PASSWORD_COST);
    expect(passwordHostNote({ deployTarget: 'node' })).toBeNull();
    expect(holdingStatus({ visibility: 'password' })).toBe('Password protected is on: visitors need the password to see the site.');
  });

  it('leaves a static website exported for any host to that host, and publishes to Vercel or Netlify once confirmed (#2620, #3101)', () => {
    // Exported for any host, its files check no password, and need none of the site's own.
    expect(passwordLeftToHost({ visibility: 'password' })).toBe(true);
    expect(HOST_PASSWORD_EXPORT_NOTE).toContain('these files check no password');
    // A Node.js server keeps its own check, a Public site needs none, and a Git repository stays refused.
    expect(passwordLeftToHost({ visibility: 'password', deployTarget: 'node' })).toBe(false);
    expect(passwordLeftToHost({})).toBe(false);
    expect(passwordDeliveryStop({ visibility: 'password' }, 'git')).not.toBeNull();
    // Exported for Cloudflare Pages, it carries the check Pages runs instead, once a password is set (#2619).
    expect(passwordDeliveryStop({ visibility: 'password' }, 'static')).toContain('no password is set, so the site wasn’t exported');
    for (const [provider, label] of [
      ['vercel', 'Vercel'],
      ['netlify', 'Netlify']
    ] as const) {
      expect(passwordPublishStop({ visibility: 'password' }, provider, label, false)).toContain(
        `only ${label}’s own protection can check a password for this website, so nothing was published`
      );
      expect(passwordPublishStop({ visibility: 'password' }, provider, label, true)).toBeNull();
      expect(passwordPublishStop({}, provider, label, false)).toBeNull();
    }
    // No confirmation opens a host with no protection of its own here; Cloudflare checks the site's own password (#2619).
    expect(passwordPublishStop({ visibility: 'password' }, 'web-server', 'Web server', true)).toContain(
      'can’t check a password on Web server yet'
    );
    expect(passwordPublishStop({ visibility: 'password' }, 'cloudflare', 'Cloudflare', true)).toContain(
      'no password is set, so nothing was published'
    );
  });

  it('hides the whole site from search engines by default, with the setting the other modes share', () => {
    expect(siteNoindex({ visibility: 'password' })).toBe(true);
    expect(visibilityNoindex({ visibility: 'password' })).toBe(true);
    expect(siteNoindex({ visibility: 'password', holdingPage: { noindex: false } })).toBe(false);
    expect(visibilityNoindex({ visibility: 'password', holdingPage: { noindex: false } })).toBe(false);
    // Public's own setting is kept apart for its return.
    expect(siteNoindex({ visibility: 'password', noindex: true, holdingPage: { noindex: false } })).toBe(false);
    expect(siteNoindex({ holdingPage: { noindex: false } })).toBe(false);
    expect(siteNoindex({ noindex: true })).toBe(true);
  });
});

/**
 * Password protected pages of a Public site (#5515): the same check, in front of their addresses and the scripts their
 * words are built into, while the rest of the site is served as adapter-node serves it.
 */
describe('a Node.js server with password protected pages', () => {
  /** A build of the site under /shop whose About page is protected: its page module, and the lazy chunks scripts load. */
  function pagesBuild() {
    const out = join(temp(), 'build');
    const client = join(out, 'client', 'shop');
    siteFiles(client);
    // The protected page's module loads its browse data later, and a helper a public page loads too.
    put(
      join(client, '_app/immutable/nodes/3.abc.js'),
      'export const page = "Our private plans"; const b = () => import("../chunks/browse.def.js"); const h = () => import("../chunks/helper.ghi.js");'
    );
    put(join(client, '_app/immutable/chunks/browse.def.js'), 'export const rows = ["Private price list"];');
    put(join(client, '_app/immutable/nodes/3.abc.js.map'), '{"sourcesContent":["Our private plans"]}');
    put(join(client, '_app/immutable/chunks/helper.ghi.js'), 'export const helper = 1;');
    put(join(client, '_app/immutable/nodes/2.xyz.js'), 'export const page = "Home"; const h = () => import("../chunks/helper.ghi.js");');
    put(join(out, 'prerendered/shop/index.html'), '<p>Home</p>');
    put(join(out, 'prerendered/shop/about/index.html'), '<p>About: our private plans</p>');
    put(join(out, 'prerendered/shop/about/__data.json'), '{"plans":"private"}');
    put(join(out, 'prerendered/shop/404.html'), NOT_FOUND);
    writeAdapterNodeBuild(out, '/shop');
    // The server build's page nodes, as SvelteKit writes them: the page component each loads, and its client files.
    put(
      join(out, 'server/nodes/2.js'),
      `export const index = 2;\nlet c;\nexport const component = async () => c ??= (await import('../entries/pages/_page.svelte.js')).default;\nexport const imports = ["_app/immutable/nodes/2.xyz.js","_app/immutable/entry/start.abc.js"];\nexport const stylesheets = [];\n`
    );
    put(
      join(out, 'server/nodes/3.js'),
      `export const index = 3;\nlet c;\nexport const component = async () => c ??= (await import('../entries/pages/about/_page.svelte.js')).default;\nexport const imports = ["_app/immutable/nodes/3.abc.js","_app/immutable/entry/start.abc.js"];\nexport const stylesheets = [];\n`
    );
    put(join(out, 'package.json'), '{"type":"module"}');
    return out;
  }
  const publicState = () => state({ visibility: undefined });

  it('asks for the password at their addresses and scripts only, through both entry points', async () => {
    const out = pagesBuild();
    const { key } = await protectNodeServer(out, '/shop', publicState(), await record(), ['/about/']);
    expect(readFileSync(join(out, 'adapter-node.js'), 'utf8')).not.toContain(PASSWORD);
    for (const entry of ['index.js', 'handler.js'] as const) {
      const at = await serve(out, entry);
      // The protected page at every address it is served at, its data, its own module and what only it loads: locked.
      for (const path of [
        '/shop/about/',
        '/shop/about',
        '/shop/%61bout/',
        '/shop/about/index.html',
        '/shop/about/__data.json',
        '/shop/_app/immutable/nodes/3.abc.js',
        '/shop/_app/immutable/nodes/3.abc.js.map',
        '/shop/_app/immutable/chunks/browse.def.js'
      ]) {
        const res = await fetch(at + path, { redirect: 'manual' });
        expect([path, res.status]).toEqual([path, 401]);
        const body = await res.text();
        expect(isLockHtml(body)).toBe(true);
        expect(body).toContain('This page is private');
        expect(body).not.toMatch(/private plans|Private price list/);
        expect(res.headers.get('x-robots-tag')).toBe('noindex');
      }
      // The rest of the site needs no password: pages, files, a helper public pages load too, endpoints, missing pages.
      const home = await fetch(`${at}/shop/`);
      expect([home.status, await home.text()]).toEqual([200, '<p>Home</p>']);
      for (const file of [
        '_app/immutable/entry/start.abc.js',
        '_app/immutable/nodes/2.xyz.js',
        '_app/immutable/chunks/helper.ghi.js',
        'files/brochure.pdf',
        'uploads/private-plan.jpg',
        'robots.txt'
      ])
        expect([file, (await fetch(`${at}/shop/${file}`)).status]).toEqual([file, 200]);
      const echoed = await fetch(`${at}/shop/api/echo`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' });
      expect(await echoed.json()).toEqual({ method: 'POST', body: 'hi' });
      expect((await fetch(`${at}/shop/nowhere/`)).status).toBe(404);

      // The right password opens the protected page, kept private and never listed.
      const right = await unlock(at, PASSWORD, '/shop/about/');
      expect([right.status, right.headers.get('location')]).toEqual([303, '/shop/about/']);
      const cookie = cookieOf(right);
      const page = await fetch(`${at}/shop/about/`, { headers: { cookie } });
      expect([page.status, await page.text()]).toEqual([200, '<p>About: our private plans</p>']);
      expect(page.headers.get('cache-control')).toBe('private, no-store');
      expect(page.headers.get('x-robots-tag')).toBe('noindex');
      const lazy = await fetch(`${at}/shop/_app/immutable/chunks/browse.def.js`, { headers: { cookie } });
      expect([lazy.status, lazy.headers.get('cache-control')]).toEqual([200, 'private, no-cache']);
      // The export's own session opens it too.
      const made = `${SESSION_COOKIE}=${sessionValue(key, '/shop', Math.floor(Date.now() / 1000) + 60)}`;
      expect((await fetch(`${at}/shop/about/`, { headers: { cookie: made } })).status).toBe(200);
      // And the export's own check finds the page locked, with the home page not taken for one.
      expect(await unlockedAddress(`${at}/shop`, ['/about/', '/about.html'], undefined, fetch, true, false)).toBeNull();
      expect(await unlockedAddress(`${at}/shop`, ['/'], undefined, fetch, false, false)).toEqual({ path: '/shop/', answer: 'HTTP 200' });
      delete (globalThis as Globals).__siteServerAnswered;
    }
  });

  it('keeps only the protected pages locked when its password settings are missing', async () => {
    const out = pagesBuild();
    await protectNodeServer(out, '/shop', publicState(), await record(), ['/about/']);
    rmSync(join(out, PASSWORD_CONFIG_FILE));
    const at = await serve(out, 'handler.js');
    expect((await fetch(`${at}/shop/`)).status).toBe(200);
    expect((await fetch(`${at}/shop/about/`)).status).toBe(401);
    expect((await unlock(at, PASSWORD, '/shop/about/')).status).toBe(401);
  });

  it('stops when a protected page’s own module can’t be found in the build', async () => {
    const out = pagesBuild();
    await expect(protectNodeServer(out, '/shop', publicState(), await record(), ['/missing/'])).rejects.toBeInstanceOf(PasswordBuildError);
    expect(existsSync(join(out, NODE_SITE_MODULE))).toBe(false);
    rmSync(join(out, 'server/nodes'), { recursive: true });
    await expect(protectNodeServer(out, '/shop', publicState(), await record(), ['/about/'])).rejects.toBeInstanceOf(PasswordBuildError);
    // A page node naming a client module the build doesn't have stops it too.
    const gone = pagesBuild();
    rmSync(join(gone, 'client/shop/_app/immutable/nodes/3.abc.js'));
    await expect(protectNodeServer(gone, '/shop', publicState(), await record(), ['/about/'])).rejects.toBeInstanceOf(PasswordBuildError);
  });

  it('says which pages the server in a folder already protects, for an update to it', async () => {
    const out = pagesBuild();
    expect(await folderGuardedRoutes(out)).toBeNull();
    await protectNodeServer(out, '/shop', publicState(), await record(), ['/about/']);
    // Under the base path it was built with: a server built under another guards other addresses.
    expect(await folderGuardedRoutes(out)).toEqual(['/shop/about/']);
    const whole = nodeBuild();
    await protectNodeServer(whole, '/shop', state(), await record());
    expect(await folderGuardedRoutes(whole)).toBe('all');
  });

  it('keeps a script any public one loads open, and one only protected ones load behind the password', () => {
    const scripts = new Map([
      ['nodes/1.js', 'import "../chunks/shared.js"; import("../chunks/both.js")'],
      ['nodes/2.js', 'import{a}from"../chunks/only.js";import("./../chunks/both.js");import(`../chunks/lazy.js`)'],
      ['nodes/3.js', 'import("../chunks/only.js");import"../chunks/side.js";export{b}from"../chunks/reexported.js"'],
      ['chunks/side.js', ''],
      ['chunks/reexported.js', ''],
      ['chunks/shared.js', ''],
      ['chunks/both.js', ''],
      ['chunks/only.js', 'import("./deeper.js")'],
      ['chunks/deeper.js', ''],
      ['chunks/lazy.js', '']
    ]);
    expect([...lazilyOwned(scripts, ['nodes/2.js', 'nodes/3.js'])].sort()).toEqual([
      'chunks/deeper.js',
      'chunks/lazy.js',
      'chunks/only.js',
      'chunks/reexported.js',
      'chunks/side.js',
      'nodes/2.js',
      'nodes/3.js'
    ]);
    // Chunks only a protected page reaches stay guarded though they load each other; one a public page reaches,
    // through another chunk, stays open, and so does the chunk it is reached through.
    const cyclic = new Map([
      ['entry/app.js', 'import("../nodes/1.js");import("../nodes/2.js")'],
      ['nodes/1.js', 'import "../chunks/via.js"'],
      ['nodes/2.js', 'import "../chunks/a.js";import "../chunks/deep.js"'],
      ['chunks/a.js', 'import "./b.js"'],
      ['chunks/b.js', 'import "./a.js"'],
      ['chunks/via.js', 'import "./deep.js"'],
      ['chunks/deep.js', '']
    ]);
    expect([...lazilyOwned(cyclic, ['nodes/2.js'])].sort()).toEqual(['chunks/a.js', 'chunks/b.js', 'nodes/2.js']);
    // A pair a public page starts some way not read here (a worker by its address) stays open: no protected page reaches it.
    cyclic.set('workers/w.js', 'import "./x.js"').set('workers/x.js', 'import "./w.js"');
    expect([...lazilyOwned(cyclic, ['nodes/2.js'])].sort()).toEqual(['chunks/a.js', 'chunks/b.js', 'nodes/2.js']);
  });
});
