/**
 * Password protected on Cloudflare (#2619, main/password-gate-worker.ts): the check a static website runs as Pages'
 * `_worker.js`, and the one a full site's Worker runs before its own code and static assets. Each is the module the
 * build writes, run here as Cloudflare would run it, with WebCrypto and a stand-in for the static files' binding.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPagesFormWorker, pagesGateRunsForms } from '@generator/builtin-forms';
import type { ProjectState } from '@shared/types';
import { hashSitePassword, PAGE_LOCK_TEXT, type SitePassword } from '@shared/site-visibility';
import { BASELINE_SECURITY_HEADERS } from '@generator/host-redirects';
import { isLockHtml, lockAnswerProblem, PasswordBuildError, SESSION_COOKIE, sessionValue, UNLOCK_PATH } from '../../src/main/password-gate';
import {
  isPagesRouteGate,
  isWorkerGate,
  PAGES_GATE_FILE,
  PAGES_ROUTE_GATE_NOTE,
  pagesRouteGuard,
  protectPagesSite,
  protectWorkerSite,
  rewriteRule,
  WORKER_GATE_NOTE,
  WORKER_SITE_MODULE,
  workerPasswordModule
} from '../../src/main/password-gate-worker';

const dirs: string[] = [];
type Globals = { __siteWorkerAnswered?: string[] };
afterEach(() => {
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  delete (globalThis as Globals).__siteWorkerAnswered;
});
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-cf-password-')));
  dirs.push(d);
  return d;
};
const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

const PASSWORD = 'open sesame';
const record = (): Promise<SitePassword> => hashSitePassword(PASSWORD, new Uint8Array(16).fill(7));

const NOT_FOUND = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<link rel="icon" href="/shop/favicon.svg" type="image/svg+xml"/>
<link href="/shop/_app/immutable/assets/0.abc.css" rel="stylesheet">
<link href="/shop/_app/immutable/entry/start.abc.js" rel="modulepreload">
<title>Page not found · Shop</title>
</head>
<body><p>Not here.</p><script>import("/shop/_app/immutable/entry/start.abc.js");</script></body>
</html>`;

/** The site's files, relative to its base path: a stylesheet and its font, a script, a brochure, the logo, a private picture. */
function siteFiles(root: string) {
  put(
    join(root, '_app/immutable/assets/0.abc.css'),
    '@font-face{src:url(./inter.abc.woff2)} .s-private{background:url(/shop/uploads/private-plan.jpg)}'
  );
  put(join(root, '_app/immutable/assets/inter.abc.woff2'), 'font');
  put(join(root, '_app/immutable/entry/start.abc.js'), 'export const secret = "About us";');
  put(join(root, 'uploads/private-plan.jpg'), 'jpg');
  put(join(root, 'uploads/logo.png'), 'png');
  put(join(root, 'favicon.svg'), '<svg/>');
  put(join(root, 'files/brochure.pdf'), 'pdf');
  put(join(root, 'robots.txt'), 'User-agent: *\nAllow: /\n');
  put(join(root, 'index.html'), '<p>Home: our private plans</p>');
  put(join(root, 'about/index.html'), '<p>About us</p>');
  put(join(root, '404.html'), NOT_FOUND);
}

const state = (): ProjectState =>
  ({
    site: {
      name: 'Shop',
      language: 'en',
      pageOrder: [],
      identity: { logo: 'logo' },
      shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } },
      visibility: 'password'
    },
    pages: {},
    components: {},
    collections: {},
    assets: { assets: { logo: { id: 'logo', kind: 'image', file: 'static/uploads/logo.png', width: 200, height: 80 } } }
  }) as unknown as ProjectState;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.pdf': 'application/pdf'
};
/** A stand-in for the static files' binding: the files under `root` at `base`, cacheable as Cloudflare would send them. */
function assetsOf(root: string, base: string) {
  const asked: string[] = [];
  return {
    asked,
    fetch: async (request: Request) => {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      if (!pathname.startsWith(`${base}/`)) return new Response('nope', { status: 404 });
      let rel = decodeURIComponent(pathname.slice(base.length + 1));
      if (rel === '' || rel.endsWith('/')) rel += 'index.html';
      const file = join(root, ...rel.split('/'));
      if (rel === PAGES_GATE_FILE || !existsSync(file)) return new Response('nope', { status: 404 });
      return new Response(request.method === 'HEAD' ? null : readFileSync(file), {
        headers: {
          'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
          'cache-control': 'public, max-age=31536000',
          'cdn-cache-control': 'max-age=600'
        }
      });
    }
  };
}

type Entry = { default: { fetch: (r: Request, env: unknown, ctx?: unknown) => Promise<Response> } };
const load = async (file: string) => ((await import(pathToFileURL(file).href + `?${Math.random()}`)) as Entry).default;

const SITE = 'https://shop.pages.dev';
const unlock = (worker: Entry['default'], env: unknown, password: string, next = '/shop/about/') =>
  worker.fetch(
    new Request(`${SITE}/shop${UNLOCK_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ next, password }).toString()
    }),
    env
  );
const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';
const withCookie = (path: string, cookie: string, init: RequestInit = {}) =>
  new Request(`${SITE}${path}`, { ...init, headers: { cookie } });

/** A static website under /shop, built at the root of `out`, with the check beside it. */
async function pagesSite() {
  const out = join(temp(), 'build');
  siteFiles(out);
  put(join(out, 'package.json'), '{"type":"module"}');
  const { key } = await protectPagesSite(out, '/shop', state(), await record());
  const assets = assetsOf(out, '/shop');
  return { out, key, assets, env: { ASSETS: assets }, worker: await load(join(out, PAGES_GATE_FILE)) };
}

describe('the check a static website runs on Cloudflare Pages', () => {
  it('is one module of its own, with nothing to import, that Pages runs as _worker.js', async () => {
    const { out } = await pagesSite();
    const text = readFileSync(join(out, PAGES_GATE_FILE), 'utf8');
    expect(isWorkerGate(text)).toBe(true);
    expect(text.startsWith(WORKER_GATE_NOTE)).toBe(true);
    expect(text).not.toMatch(/^\s*import\b/m);
    expect(text).toMatch(/^export default \{/m);
    // The password itself is never in it: only its salted hash.
    expect(text).not.toContain(PASSWORD);
  });

  it('answers every page and file with the lock page before the password, but the lock page’s own files', async () => {
    const { worker, env, assets } = await pagesSite();
    for (const path of [
      '/shop/',
      '/shop/about/',
      '/shop/nowhere/',
      '/',
      '/_worker.js',
      '/shop/_worker.js',
      '/shop/files/brochure.pdf',
      '/shop/robots.txt',
      '/shop/uploads/private-plan.jpg',
      '/shop/_app/immutable/entry/start.abc.js',
      '/shop/%61bout/'
    ]) {
      const res = await worker.fetch(new Request(`${SITE}${path}`), env);
      expect([path, await lockAnswerProblem(res, () => res.text())]).toEqual([path, null]);
    }
    // Asked for nothing but the lock page's files: no page or file of the site was read for a visitor without the password.
    expect(assets.asked).toEqual([]);
    const head = await worker.fetch(new Request(`${SITE}/shop/about/`, { method: 'HEAD' }), env);
    expect(head.status).toBe(401);
    expect(await head.text()).toBe('');
    for (const path of [
      '/shop/_app/immutable/assets/0.abc.css',
      '/shop/_app/immutable/assets/inter.abc.woff2',
      '/shop/favicon.svg',
      '/shop/uploads/logo.png'
    ])
      expect([path, (await worker.fetch(new Request(`${SITE}${path}`), env)).status]).toEqual([path, 200]);
    // Only to read: anything else asked of them is the lock page.
    expect((await worker.fetch(new Request(`${SITE}/shop/favicon.svg`, { method: 'POST' }), env)).status).toBe(401);
  });

  it('leads the lock page back to the address asked for', async () => {
    const { worker, env } = await pagesSite();
    const html = await (await worker.fetch(new Request(`${SITE}/shop/about/?tab=1`), env)).text();
    expect(isLockHtml(html)).toBe(true);
    expect(html).toContain('name="next" value="/shop/about/?tab=1"');
    expect(html).toContain(`action="/shop${UNLOCK_PATH}"`);
    expect(html).toContain('data-so-lock-error hidden');
  });

  it('says a wrong password is wrong, and keeps the visitor out', async () => {
    const { worker, env } = await pagesSite();
    const res = await unlock(worker, env, 'not it');
    expect(res.status).toBe(401);
    expect(res.headers.get('set-cookie')).toBeNull();
    const html = await res.text();
    expect(html).toMatch(/data-so-lock-error(?!\s+hidden)/);
    expect(html).toContain('name="next" value="/shop/about/"');
    // Neither an empty password, a form of another kind, an oversized form nor a GET lets anyone in.
    expect((await unlock(worker, env, '')).status).toBe(401);
    expect(
      (
        await worker.fetch(
          new Request(`${SITE}/shop${UNLOCK_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password: PASSWORD })
          }),
          env
        )
      ).status
    ).toBe(401);
    expect(
      (
        await worker.fetch(
          new Request(`${SITE}/shop${UNLOCK_PATH}`, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ password: PASSWORD, pad: 'x'.repeat(9000) }).toString()
          }),
          env
        )
      ).status
    ).toBe(401);
    expect((await worker.fetch(new Request(`${SITE}/shop${UNLOCK_PATH}`), env)).status).toBe(401);
    expect((await worker.fetch(new Request(`${SITE}/shop${UNLOCK_PATH}`, { method: 'PUT' }), env)).status).toBe(405);
  });

  it('lets the right password in with a signed session, and sends the site privately', async () => {
    const { worker, env, key } = await pagesSite();
    const res = await unlock(worker, env, PASSWORD);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/shop/about/');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(
      new RegExp(`^${SESSION_COOKIE}=v1\\.\\d+\\.[A-Za-z0-9_-]{43}; Path=/shop; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$`)
    );
    const cookie = cookieOf(res);
    const page = await worker.fetch(withCookie('/shop/about/', cookie), env);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe('<p>About us</p>');
    expect(page.headers.get('cache-control')).toBe('private, no-store');
    expect(page.headers.get('cdn-cache-control')).toBeNull();
    const file = await worker.fetch(withCookie('/shop/files/brochure.pdf', cookie), env);
    expect(file.status).toBe(200);
    expect(file.headers.get('cache-control')).toBe('private, no-cache');
    // A missing address is the files' own answer, kept private too.
    const missing = await worker.fetch(withCookie('/shop/nowhere/', cookie), env);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('private, no-store');
    // The same session the Node.js server's checks mint (password-gate.ts sessionValue) opens it too.
    const minted = `${SESSION_COOKIE}=${sessionValue(key, '/shop', Math.floor(Date.now() / 1000) + 60)}`;
    expect((await worker.fetch(withCookie('/shop/', minted), env)).status).toBe(200);
  });

  it('keeps out tampered, expired and other sites’ sessions', async () => {
    const { worker, env, key } = await pagesSite();
    const later = Math.floor(Date.now() / 1000) + 60;
    const good = sessionValue(key, '/shop', later);
    const tampered = good.replace(/v1\.\d+/, `v1.${later + 1000}`);
    const expired = sessionValue(key, '/shop', Math.floor(Date.now() / 1000) - 1);
    const otherBase = sessionValue(key, '/', later);
    const otherKey = sessionValue(Buffer.alloc(32, 1).toString('base64url'), '/shop', later);
    for (const value of [tampered, expired, otherBase, otherKey, 'v1.x.y', `${good}x`])
      expect([value, (await worker.fetch(withCookie('/shop/', `${SESSION_COOKIE}=${value}`), env)).status]).toEqual([value, 401]);
    // One good cookie among several is enough, as a browser sends one for each path it was set for.
    expect((await worker.fetch(withCookie('/shop/', `${SESSION_COOKIE}=${expired}; ${SESSION_COOKIE}=${good}`), env)).status).toBe(200);
  });

  it('leads back only to an address of this site', async () => {
    const { worker, env } = await pagesSite();
    for (const [next, to] of [
      ['https://evil.example/', '/shop/'],
      ['//evil.example/', '/shop/'],
      ['/\\evil.example', '/shop/'],
      ['/other/', '/shop/'],
      [`/shop${UNLOCK_PATH}`, '/shop/'],
      ['/shop/about/?x=1', '/shop/about/?x=1']
    ])
      expect([next, (await unlock(worker, env, PASSWORD, next)).headers.get('location')]).toEqual([next, to]);
  });

  it('keeps everyone out when the check itself fails', async () => {
    const { worker } = await pagesSite();
    // No files to send the lock page's stylesheet from: the lock page, never the file.
    const res = await worker.fetch(new Request(`${SITE}/shop/favicon.svg`), {});
    expect(res.status).toBe(401);
    expect(isLockHtml(await res.text())).toBe(true);
    // Nor does a lock page file the files answer with anything but itself (a redirect, a missing file) lead anywhere.
    for (const answer of [
      new Response(null, { status: 302, headers: { location: '/shop/about/' } }),
      new Response('nope', { status: 404 })
    ]) {
      const sent = await worker.fetch(new Request(`${SITE}/shop/favicon.svg`), { ASSETS: { fetch: async () => answer } });
      expect(sent.status).toBe(401);
    }
  });

  it('is not added over a file of the site’s own that Pages would run or route by', async () => {
    for (const name of ['_worker.js', '_routes.json', '_worker.bundle']) {
      const out = join(temp(), 'build');
      siteFiles(out);
      put(join(out, name), name === '_routes.json' ? '{"version":1,"include":[],"exclude":["/*"]}' : 'export default {}');
      await expect(protectPagesSite(out, '/shop', state(), await record())).rejects.toThrow(`has its own ${name}`);
    }
    // Nor under a rule that would show another address's content at one the lock page loads before the password.
    const proxied = join(temp(), 'build');
    siteFiles(proxied);
    put(join(proxied, '_redirects'), '/shop/old/ /shop/about/ 301\n# /x /y 200\n/shop/favicon.svg /shop/files/brochure.pdf 0200\n');
    await expect(protectPagesSite(proxied, '/shop', state(), await record())).rejects.toThrow(
      '/shop/favicon.svg /shop/files/brochure.pdf 0200'
    );
    expect(rewriteRule('/a /b 301\n/c /d 302')).toBeUndefined();
    for (const status of ['200', '200!', '0200', '200.0']) expect(rewriteRule(`/a /b 301\n/c /d ${status}`)).toBe(`/c /d ${status}`);
    expect(existsSync(join(proxied, PAGES_GATE_FILE))).toBe(false);
    const redirected = join(temp(), 'build');
    siteFiles(redirected);
    put(join(redirected, '_redirects'), '/shop/old/ /shop/about/ 301\n/shop/was/ /shop/about/ 302\n');
    await expect(protectPagesSite(redirected, '/shop', state(), await record())).resolves.toMatchObject({ key: expect.any(String) });
    const bare = join(temp(), 'build');
    put(join(bare, 'index.html'), 'home');
    await expect(protectPagesSite(bare, '/shop', state(), await record())).rejects.toBeInstanceOf(PasswordBuildError);
  });

  it('is never written for a password Cloudflare can’t check', async () => {
    const password = { ...(await record()), iterations: 200_000 };
    expect(() =>
      workerPasswordModule({
        lock: '',
        files: [],
        base: '',
        password,
        key: Buffer.alloc(32).toString('base64url'),
        binding: 'ASSETS',
        site: null
      })
    ).toThrow(PasswordBuildError);
  });
});

/** A full site under /shop, built as adapter-cloudflare builds it: its Worker, and its assets beside it. */
async function workerSite() {
  const project = temp();
  const worker = join(project, '.svelte-kit/cloudflare/worker');
  const client = join(project, '.svelte-kit/cloudflare/client');
  siteFiles(join(client, 'shop'));
  put(
    join(worker, 'index.js'),
    `import { answer } from "./server/index.js";
export default { async fetch(request, env, ctx) { (globalThis.__siteWorkerAnswered ??= []).push(new URL(request.url).pathname); return answer(request, env); } };`
  );
  put(join(worker, 'index.js.map'), '{"version":3,"sources":["../src/worker.js"]}');
  put(
    join(worker, 'server/index.js'),
    `export const answer = (request) => new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, s-maxage=3600', 'cloudflare-cdn-cache-control': 'max-age=60' } });`
  );
  put(
    join(worker, 'wrangler.json'),
    JSON.stringify({
      name: 'shop',
      main: 'index.js',
      compatibility_date: '2026-08-04',
      assets: { directory: '../client', binding: 'STATIC' }
    })
  );
  put(join(worker, 'package.json'), '{"type":"module"}');
  const { key } = await protectWorkerSite(worker, client, '/shop', state(), await record());
  const assets = assetsOf(join(client, 'shop'), '/shop');
  return { worker, key, assets, env: { STATIC: assets }, entry: await load(join(worker, 'index.js')) };
}

describe('the check with the site’s built-in forms past it on Cloudflare Pages (#5509)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const FORM = `${SITE}/shop/api/siteorigin/forms`;
  const HOOK = 'https://hooks.example.com/forms';
  /** A message from the contact page, as the form's code sends it (JSON asked for) or a browser posts it itself. */
  const message = (o: { cookie?: string; origin?: string; json?: boolean } = {}) => {
    const body = new FormData();
    body.append('form-name', JSON.stringify({ name: 'contact', checked: false, fields: [['name', 'Name', 'text', true]] }));
    body.append('name', 'Ana');
    return new Request(FORM, {
      method: 'POST',
      headers: {
        origin: o.origin ?? SITE,
        referer: `${SITE}/shop/about/?tab=1`,
        ...(o.json === false ? {} : { accept: 'application/json' }),
        ...(o.cookie ? { cookie: o.cookie } : {})
      },
      body
    });
  };
  /** What the worker sent on: nothing at all unless a message got past every check. */
  const outbound = () => {
    const sent: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (sent.push(String(url)), Response.json({ ok: true })))
    );
    return sent;
  };
  async function site() {
    const out = join(temp(), 'build');
    siteFiles(out);
    await protectPagesSite(out, '/shop', state(), await record(), true);
    const assets = assetsOf(out, '/shop');
    return { out, assets, env: { ASSETS: assets, SITEORIGIN_FORM_WEBHOOK_URL: HOOK }, worker: await load(join(out, PAGES_GATE_FILE)) };
  }

  it('is still the one check, which imports nothing, with the handler inside it', async () => {
    const { out } = await site();
    const text = readFileSync(join(out, PAGES_GATE_FILE), 'utf8');
    expect(isWorkerGate(text)).toBe(true);
    expect(isPagesFormWorker(text)).toBe(false);
    expect(text).not.toMatch(/^\s*import\b/m);
    expect(text).toContain('const FORM_PATH = "/shop/api/siteorigin/forms";');
    expect(text).not.toContain(PASSWORD);
    // Every request runs the check: there are no routes to send any around it.
    expect(existsSync(join(out, '_routes.json'))).toBe(false);
    // Without forms, the check is as it was.
    const plain = join(temp(), 'build');
    siteFiles(plain);
    await protectPagesSite(plain, '/shop', state(), await record());
    expect(readFileSync(join(plain, PAGES_GATE_FILE), 'utf8')).not.toContain('FORM_PATH');
  });

  it('refuses a message without a session before reading it, telling the form’s code as JSON', async () => {
    const { worker, env, assets } = await site();
    const sent = outbound();
    const refused = await worker.fetch(message(), env);
    expect(refused.status).toBe(401);
    expect(refused.headers.get('cache-control')).toBe('no-store');
    expect(await refused.json()).toEqual({ ok: false, error: { code: 'locked', message: expect.stringContaining('password') } });
    // A browser posting the form itself gets the lock page, which leads back to the page it was sent from.
    const native = await worker.fetch(message({ json: false }), env);
    expect(await lockAnswerProblem(native, () => native.clone().text())).toBeNull();
    expect(await native.text()).toContain('name="next" value="/shop/about/?tab=1"');
    // Nor does any other way of asking reach the handler, or a session for another site.
    expect((await worker.fetch(new Request(FORM), env)).status).toBe(401);
    expect((await worker.fetch(message({ cookie: `${SESSION_COOKIE}=v1.9999999999.${'A'.repeat(43)}` }), env)).status).toBe(401);
    expect(sent).toEqual([]);
    expect(assets.asked).toEqual([]);
  });

  it('takes a message with a session, from the site’s own pages alone, and keeps the answer private', async () => {
    const { worker, env } = await site();
    const sent = outbound();
    const cookie = cookieOf(await unlock(worker, env, PASSWORD));
    const foreign = await worker.fetch(message({ cookie, origin: 'https://evil.example' }), env);
    expect(foreign.status).toBe(403);
    expect(sent).toEqual([]);
    const taken = await worker.fetch(message({ cookie }), env);
    expect(taken.status).toBe(200);
    expect(await taken.json()).toEqual({ ok: true });
    expect(taken.headers.get('cache-control')).toMatch(/^private/);
    expect(sent).toEqual([HOOK]);
    // A GET there is the handler's to refuse, past the check; every other address is still the files'.
    expect((await worker.fetch(withCookie('/shop/api/siteorigin/forms', cookie), env)).status).toBe(405);
    expect(await (await worker.fetch(withCookie('/shop/about/', cookie), env)).text()).toBe('<p>About us</p>');
  });
});

describe('the check a Public static website runs on Cloudflare Pages for its protected pages (#5516)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const SECRET = 'Wholesale prices';
  /**
   * A Public website under /shop with its pages at the root of `out`, built in `project`: Home, About, and a protected
   * Wholesale page, whose own script, the chunk only it loads and its source map hold its words. A chunk Home's script
   * shares with it stays open.
   */
  function routeSite() {
    const project = temp();
    const out = join(project, 'build');
    siteFiles(out);
    put(join(out, 'package.json'), '{"type":"module"}');
    put(join(out, 'wholesale/index.html'), `<p>${SECRET}</p>`);
    put(join(out, '_app/immutable/nodes/2.xyz.js'), 'import "../chunks/shared.abc.js"; export const home = "Home";');
    put(
      join(out, '_app/immutable/nodes/3.abc.js'),
      `import "../chunks/shared.abc.js"; const p = () => import("../chunks/prices.abc.js"); export const t = "${SECRET}";`
    );
    put(join(out, '_app/immutable/nodes/3.abc.js.map'), `{"sourcesContent":["${SECRET}"]}`);
    put(join(out, '_app/immutable/chunks/prices.abc.js'), `export const rows = ["${SECRET}"];`);
    put(join(out, '_app/immutable/chunks/shared.abc.js'), 'export const shared = 1;');
    const nodes = join(project, '.svelte-kit/output/server/nodes');
    const node = (n: number, dir: string, file: string) =>
      put(
        join(nodes, `${n}.js`),
        `export const index = ${n};\nlet c;\nexport const component = async () => c ??= (await import('../entries/pages/${dir}_page.svelte.js')).default;\nexport const imports = ["${file}","_app/immutable/entry/start.abc.js"];\nexport const stylesheets = [];\n`
      );
    node(2, '', '_app/immutable/nodes/2.xyz.js');
    node(3, 'wholesale/', '_app/immutable/nodes/3.abc.js');
    return { project, out };
  }
  /** The same site, Public: no visibility of its own. */
  const publicState = (): ProjectState => {
    const s = state();
    delete s.site.visibility;
    return s;
  };
  async function guardedSite(forms = false) {
    const { project, out } = routeSite();
    const guard = await pagesRouteGuard(project, out, ['/wholesale/']);
    const { key } = await protectPagesSite(out, '/shop', publicState(), await record(), forms, guard);
    const assets = assetsOf(out, '/shop');
    return {
      out,
      key,
      guard,
      assets,
      env: { ASSETS: assets, SITEORIGIN_FORM_WEBHOOK_URL: 'https://hooks.example.com/forms' },
      worker: await load(join(out, PAGES_GATE_FILE))
    };
  }

  it('guards the protected page’s own script, the chunk only it loads and its source map, and nothing shared', async () => {
    const { guard } = await guardedSite();
    expect(guard.routes).toEqual(['/wholesale/']);
    expect([...guard.files].sort()).toEqual([
      '_app/immutable/chunks/prices.abc.js',
      '_app/immutable/nodes/3.abc.js',
      '_app/immutable/nodes/3.abc.js.map'
    ]);
    // A protected page whose script the build doesn't show stops it, so its words are never left open.
    const { project, out } = routeSite();
    await expect(pagesRouteGuard(project, out, ['/missing/'])).rejects.toBeInstanceOf(PasswordBuildError);
    rmSync(join(project, '.svelte-kit/output/server/nodes'), { recursive: true });
    await expect(pagesRouteGuard(project, out, ['/wholesale/'])).rejects.toBeInstanceOf(PasswordBuildError);
  });

  it('is a check of its own kind, which imports nothing and holds no password, with no routes to send any address around it', async () => {
    const { out } = await guardedSite();
    const text = readFileSync(join(out, PAGES_GATE_FILE), 'utf8');
    expect(text.startsWith(PAGES_ROUTE_GATE_NOTE)).toBe(true);
    expect(isPagesRouteGate(text)).toBe(true);
    // Never taken for the whole site's check, or for the form handler alone.
    expect(isWorkerGate(text)).toBe(false);
    expect(isPagesFormWorker(text)).toBe(false);
    expect(text).not.toMatch(/^\s*import\b/m);
    expect(text).not.toContain(PASSWORD);
    expect(existsSync(join(out, '_routes.json'))).toBe(false);
  });

  it('sends every other address straight from the files, as they answer it, without a session', async () => {
    const { worker, env, assets } = await guardedSite();
    for (const path of [
      '/shop/',
      '/shop/about/',
      '/shop/files/brochure.pdf',
      '/shop/robots.txt',
      '/shop/_app/immutable/entry/start.abc.js',
      '/shop/_app/immutable/nodes/2.xyz.js',
      '/shop/_app/immutable/chunks/shared.abc.js',
      '/shop/wholesale-old/',
      '/shop/wholesale/more/'
    ]) {
      const res = await worker.fetch(new Request(`${SITE}${path}`), env);
      // Untouched: the files' own caching, and no cookie set or header of the check's.
      expect([path, res.headers.get('cache-control'), res.headers.get('set-cookie'), res.headers.get('x-robots-tag')]).toEqual([
        path,
        res.status === 200 ? 'public, max-age=31536000' : null,
        null,
        null
      ]);
    }
    expect(await (await worker.fetch(new Request(`${SITE}/shop/about/`), env)).text()).toBe('<p>About us</p>');
    expect(assets.asked).toContain('/shop/about/');
  });

  it('asks for the password at every address the protected page is served at, before the files are read', async () => {
    const { worker, env, assets } = await guardedSite();
    for (const path of [
      '/shop/wholesale/',
      '/shop/wholesale',
      '/shop/wholesale/index.html',
      '/shop/wholesale/index',
      '/shop/wholesale.html',
      '/shop/wholesale/__data.json?x-sveltekit-invalidated=1',
      '/shop/Wholesale/',
      '/shop//wholesale/',
      '/shop/wholesale//',
      '/shop/%77holesale/',
      '/shop/wholesale%2F',
      '/shop/wholesale%2Findex.html',
      '/shop\\wholesale\\',
      '/shop/wholesale/%E0%A4%A',
      '/shop/_app/immutable/nodes/3.abc.js',
      '/shop/_app/immutable/nodes/3.ABC.js',
      '/shop/_app/immutable/nodes/3.abc.js.map',
      '/shop/_app/immutable/chunks/prices.abc.js',
      // Its compressed copies, which hold the same words.
      '/shop/wholesale/index.html.gz',
      '/shop/_app/immutable/nodes/3.abc.js.br',
      // The files themselves sit at the deployment's root, whatever the base path says.
      '/wholesale/',
      '/wholesale/index.html',
      '/_app/immutable/nodes/3.abc.js'
    ]) {
      const res = await worker.fetch(new Request(`${SITE}${path}`), env);
      expect([path, await lockAnswerProblem(res, () => res.clone().text())]).toEqual([path, null]);
      expect(await res.text()).not.toContain(SECRET);
    }
    expect(assets.asked).toEqual([]);
    // The lock page says it is the page that is private, and leads back to it.
    const html = await (await worker.fetch(new Request(`${SITE}/shop/wholesale/?tab=1`), env)).text();
    expect(html).toContain(PAGE_LOCK_TEXT.title);
    expect(html).toContain('name="next" value="/shop/wholesale/?tab=1"');
    const head = await worker.fetch(new Request(`${SITE}/shop/wholesale/`, { method: 'HEAD' }), env);
    expect(head.status).toBe(401);
    expect(await head.text()).toBe('');
  });

  it('refuses a wrong password, and lets the right one in with a session for the protected pages alone', async () => {
    const { worker, env, key } = await guardedSite();
    const wrong = await unlock(worker, env, 'not it', '/shop/wholesale/');
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    expect(await wrong.text()).toMatch(/data-so-lock-error(?!\s+hidden)/);
    expect((await worker.fetch(withCookie('/shop/wholesale/', `${SESSION_COOKIE}=v1.9999999999.${'A'.repeat(43)}`), env)).status).toBe(401);
    const right = await unlock(worker, env, PASSWORD, '/shop/wholesale/');
    expect(right.status).toBe(303);
    expect(right.headers.get('location')).toBe('/shop/wholesale/');
    expect(right.headers.get('set-cookie')).toMatch(
      new RegExp(`^${SESSION_COOKIE}=v1\\.\\d+\\.[A-Za-z0-9_-]{43}; Path=/shop; Max-Age=604800; HttpOnly; SameSite=Lax; Secure$`)
    );
    const cookie = cookieOf(right);
    const page = await worker.fetch(withCookie('/shop/wholesale/', cookie), env);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(`<p>${SECRET}</p>`);
    expect(page.headers.get('cache-control')).toBe('private, no-store');
    expect(page.headers.get('x-robots-tag')).toBe('noindex');
    expect(page.headers.get('cdn-cache-control')).toBeNull();
    const script = await worker.fetch(withCookie('/shop/_app/immutable/nodes/3.abc.js', cookie), env);
    expect(script.status).toBe(200);
    expect(script.headers.get('cache-control')).toBe('private, no-cache');
    // Its session is this build's alone: the key the export's checks mint with opens it too, another site's never.
    expect(
      (
        await worker.fetch(
          withCookie('/shop/wholesale/', `${SESSION_COOKIE}=${sessionValue(key, '/shop', Math.floor(Date.now() / 1000) + 60)}`),
          env
        )
      ).status
    ).toBe(200);
    const other = sessionValue(Buffer.alloc(32, 1).toString('base64url'), '/shop', Math.floor(Date.now() / 1000) + 60);
    expect((await worker.fetch(withCookie('/shop/wholesale/', `${SESSION_COOKIE}=${other}`), env)).status).toBe(401);
    // A public page is sent as the files send it, session or not.
    const open = await worker.fetch(withCookie('/shop/about/', cookie), env);
    expect(open.headers.get('cache-control')).toBe('public, max-age=31536000');
  });

  it('runs the site’s forms for every visitor, the check apart', async () => {
    const { out, worker, env } = await guardedSite(true);
    const text = readFileSync(join(out, PAGES_GATE_FILE), 'utf8');
    expect(isPagesRouteGate(text)).toBe(true);
    expect(pagesGateRunsForms(text)).toBe(true);
    const sent: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => (sent.push(String(url)), Response.json({ ok: true })))
    );
    const body = new FormData();
    body.append('form-name', JSON.stringify({ name: 'contact', checked: false, fields: [['name', 'Name', 'text', true]] }));
    body.append('name', 'Ana');
    const taken = await worker.fetch(
      new Request(`${SITE}/shop/api/siteorigin/forms`, { method: 'POST', headers: { origin: SITE, accept: 'application/json' }, body }),
      env
    );
    expect(taken.status).toBe(200);
    expect(sent).toEqual(['https://hooks.example.com/forms']);
    expect((await worker.fetch(new Request(`${SITE}/shop/wholesale/`), env)).status).toBe(401);
    // A visitor who gave the password sends theirs as well.
    const cookie = cookieOf(await unlock(worker, env, PASSWORD, '/shop/wholesale/'));
    const again = new FormData();
    for (const [k, v] of body) again.append(k, v);
    const withSession = await worker.fetch(
      new Request(`${SITE}/shop/api/siteorigin/forms`, {
        method: 'POST',
        headers: { origin: SITE, accept: 'application/json', cookie },
        body: again
      }),
      env
    );
    expect(withSession.status).toBe(200);
    expect(sent).toHaveLength(2);
  });
});

describe('the check a full site’s Cloudflare Worker runs first', () => {
  it('keeps the site’s own Worker beside it, and runs before the static assets', async () => {
    const { worker } = await workerSite();
    // Its source map goes with it, under its new name.
    expect(readdirSync(worker).sort()).toEqual(
      ['index.js', 'package.json', 'server', WORKER_SITE_MODULE, `${WORKER_SITE_MODULE}.map`, 'wrangler.json'].sort()
    );
    expect(readFileSync(join(worker, 'index.js'), 'utf8')).toMatch(
      new RegExp(`^${WORKER_GATE_NOTE.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\nimport site from "\\./${WORKER_SITE_MODULE}";`)
    );
    expect(readFileSync(join(worker, WORKER_SITE_MODULE), 'utf8')).toContain('__siteWorkerAnswered');
    expect(JSON.parse(readFileSync(join(worker, 'wrangler.json'), 'utf8'))).toEqual({
      name: 'shop',
      main: 'index.js',
      compatibility_date: '2026-08-04',
      assets: { directory: '../client', binding: 'STATIC', run_worker_first: true }
    });
  });

  it('never runs the site’s own Worker for a visitor without the password', async () => {
    const { entry, env, assets } = await workerSite();
    for (const path of ['/shop/', '/shop/api/orders', '/shop/files/brochure.pdf', '/shop/_app/immutable/entry/start.abc.js']) {
      const res = await entry.fetch(new Request(`https://shop.workers.dev${path}`), env, {});
      // No server hook adds the site's baseline headers to the lock page (#2956).
      for (const [name, value] of BASELINE_SECURITY_HEADERS) expect(res.headers.get(name)).toBe(value);
      expect([path, await lockAnswerProblem(res, () => res.text())]).toEqual([path, null]);
    }
    expect((globalThis as Globals).__siteWorkerAnswered).toBeUndefined();
    // The lock page's stylesheet comes from the assets, through the Worker's own binding.
    expect((await entry.fetch(new Request('https://shop.workers.dev/shop/_app/immutable/assets/0.abc.css'), env, {})).status).toBe(200);
    expect(assets.asked).toEqual(['/shop/_app/immutable/assets/0.abc.css']);
  });

  it('hands a visitor with a session to the site’s own Worker, and keeps its answer private', async () => {
    const { entry, env } = await workerSite();
    const res = await entry.fetch(
      new Request(`https://shop.workers.dev/shop${UNLOCK_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ next: '/shop/api/orders', password: PASSWORD }).toString()
      }),
      env,
      {}
    );
    expect(res.status).toBe(303);
    const answer = await entry.fetch(
      new Request('https://shop.workers.dev/shop/api/orders', { headers: { cookie: cookieOf(res) } }),
      env,
      {}
    );
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true });
    expect(answer.headers.get('cache-control')).toBe('private, no-cache');
    expect(answer.headers.get('cloudflare-cdn-cache-control')).toBeNull();
    expect((globalThis as Globals).__siteWorkerAnswered).toEqual(['/shop/api/orders']);
  });

  it('is added once, to a Worker built as adapter-cloudflare builds one', async () => {
    const { worker, key } = await workerSite();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await expect(protectWorkerSite(worker, join(worker, '../client'), '/shop', state(), await record())).rejects.toBeInstanceOf(
      PasswordBuildError
    );
    // Nor to one whose static assets would show another address's content at a lock page file's.
    const project = temp();
    const rewritten = join(project, 'worker');
    put(join(rewritten, 'index.js'), 'export default {}');
    put(join(rewritten, 'wrangler.json'), JSON.stringify({ main: 'index.js', assets: { directory: '../client' } }));
    siteFiles(join(project, 'client', 'shop'));
    put(join(project, 'client', '_redirects'), '/shop/favicon.svg /shop/files/brochure.pdf 200\n');
    await expect(protectWorkerSite(rewritten, join(project, 'client'), '/shop', state(), await record())).rejects.toThrow(
      'on Cloudflare Workers'
    );
    expect(existsSync(join(rewritten, WORKER_SITE_MODULE))).toBe(false);
    const other = join(temp(), 'worker');
    put(join(other, 'index.js'), 'export default {}');
    put(join(other, 'wrangler.json'), JSON.stringify({ main: 'other.js' }));
    await expect(protectWorkerSite(other, join(other, '../client'), '', state(), await record())).rejects.toBeInstanceOf(
      PasswordBuildError
    );
    expect(existsSync(join(other, WORKER_SITE_MODULE))).toBe(false);
  });
});
