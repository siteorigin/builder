/**
 * Maintenance answered with HTTP 503 (#2617, main/maintenance.ts): a Node.js server built by adapter-node, and a full
 * site's Cloudflare Worker, answer every address with 503, Retry-After and the holding page, except the files the
 * holding page loads; and which deliveries send it at all (shared/site-visibility.ts answersUnavailable).
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { answerMaintenanceOnNode, answerMaintenanceOnWorker, builtAppDir, holdingPageFiles, MaintenanceBuildError, NODE_SITE_MODULE } from '../../src/main/maintenance';
import { serveBuilt } from '../../src/runtime/serve-built';
import { answersUnavailable } from '@shared/site-visibility';
import { writeAdapterNodeBuild } from './fixtures/fake-adapter-node';

const dirs: string[] = [];
const servers: Server[] = [];
const origin = process.env.ORIGIN;
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  if (origin === undefined) delete process.env.ORIGIN;
  else process.env.ORIGIN = origin;
  delete (globalThis as { __siteServerStarted?: boolean }).__siteServerStarted;
});
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-maintenance-')));
  dirs.push(d);
  return d;
};
const put = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/**
 * The holding page as the built not-found page has it, every address from the root under /shop: SvelteKit's
 * stylesheet and start script, the site's own stylesheet, logo, icon and manifest, and links that are no file it loads.
 */
const HOLDING = `<!doctype html><html><head>
<link rel="canonical" href="https://shop.example/shop/">
<link rel="alternate" hreflang="fr" href="/shop/fr/">
<link href="/shop/_app/immutable/assets/0.abc.css" rel="stylesheet">
<link rel="stylesheet" href="/shop/site.css?v=2">
<link rel="icon" href="/shop/favicon.png">
<link rel="manifest" href="/shop/site.webmanifest">
<script type="module">import("/shop/_app/immutable/entry/start.abc.js")</script>
</head><body><section class="so-holding svelte-1"><img src="/shop/assets/logo.png" srcset="/shop/assets/logo.png 1x, /shop/assets/logo%402x.png 2x" alt="Shop">
<a href="/shop/assets/brochure.pdf">Brochure</a></section></body></html>`;

/** The site's files, at the base path below `root`. */
function siteFiles(root: string) {
  put(join(root, '_app/immutable/assets/0.abc.css'), 'body{background:url(./bg.abc.png)}');
  put(join(root, '_app/immutable/assets/bg.abc.png'), 'png');
  put(join(root, '_app/immutable/entry/start.abc.js'), 'export {};');
  put(join(root, 'site.css'), '@import "type.css"; .x{background:url("assets/hero.jpg")}');
  put(join(root, 'type.css'), '@font-face{src:url(/shop/fonts/brand.woff2)}');
  put(join(root, 'fonts/brand.woff2'), 'font');
  put(join(root, 'fonts/other.woff2'), 'font');
  put(join(root, 'assets/hero.jpg'), 'jpg');
  put(join(root, 'assets/logo.png'), 'png');
  put(join(root, 'assets/logo@2x.png'), 'png');
  put(join(root, 'assets/brochure.pdf'), 'pdf');
  put(join(root, 'favicon.png'), 'png');
  put(join(root, 'site.webmanifest'), JSON.stringify({ icons: [{ src: 'icons/192.png' }, { src: 'https://cdn.example/x.png' }] }));
  put(join(root, 'icons/192.png'), 'png');
  put(join(root, 'robots.txt'), 'User-agent: *\nAllow: /\n');
}

/** The files the holding page loads, served normally. */
const LOADED = ['_app/immutable/assets/0.abc.css', '_app/immutable/assets/bg.abc.png', '_app/immutable/entry/start.abc.js', 'site.css', 'type.css', 'fonts/brand.woff2', 'assets/hero.jpg', 'assets/logo.png', 'assets/logo@2x.png', 'favicon.png', 'site.webmanifest', 'icons/192.png', 'robots.txt'];

describe('the files the holding page loads', () => {
  it('follows its tags, its stylesheets and its manifest to the site’s own files, never to a page or a file it only links to', async () => {
    const root = temp();
    siteFiles(root);
    put(join(root, 'fr/index.html'), '<p>French');
    const files = await holdingPageFiles([root], '/shop', HOLDING);
    expect(files).toEqual([...LOADED].sort());
    // Not the brochure it links to, another font, the French page, or the canonical address.
    expect(files).not.toContain('assets/brochure.pdf');
    expect(files).not.toContain('fonts/other.woff2');
  });
});

/** A Node.js server for the site under /shop, built as adapter-node builds it, its holding page at 404.html. */
function nodeBuild() {
  const out = join(temp(), 'build');
  siteFiles(join(out, 'client', 'shop'));
  put(join(out, 'prerendered/shop/index.html'), HOLDING);
  put(join(out, 'prerendered/shop/404.html'), HOLDING);
  put(join(out, 'prerendered/shop/about/index.html'), '<p>About</p>');
  writeAdapterNodeBuild(out, '/shop');
  put(join(out, 'package.json'), '{"type":"module"}');
  return out;
}

async function serve(out: string, entry: 'handler.js' | 'index.js') {
  const { url, server } = await serveBuilt(out, (file) => import(pathToFileURL(join(dirname(file), entry)).href) as Promise<{ handler?: unknown }>);
  servers.push(server);
  return url;
}

describe('a Node.js server in Maintenance', () => {
  it('answers every address with HTTP 503, Retry-After and the holding page, and the holding page’s files as usual', async () => {
    // Public, the site's pages and files answer as they are.
    const before = await serve(nodeBuild(), 'handler.js');
    expect((await fetch(`${before}/shop/`)).status).toBe(200);
    expect((await fetch(`${before}/shop/assets/brochure.pdf`)).status).toBe(200);
    expect((await fetch(`${before}/shop/nowhere/`)).status).toBe(404);

    const out = nodeBuild();
    await answerMaintenanceOnNode(out, '/shop');
    expect(existsSync(join(out, NODE_SITE_MODULE))).toBe(true);
    delete (globalThis as { __siteServerStarted?: boolean }).__siteServerStarted;
    // Through `node index.js`'s entry and handler.js alike: both reach the settings module.
    for (const entry of ['index.js', 'handler.js'] as const) {
      const at = await serve(out, entry);
      for (const path of ['/shop/', '/shop', '/shop/about/', '/shop/nowhere/deep/', '/shop/assets/brochure.pdf', '/shop/fonts/other.woff2', '/shop/404.html', '/shop/api/hello', '/elsewhere']) {
        const res = await fetch(at + path, { redirect: 'manual' });
        expect([path, res.status]).toEqual([path, 503]);
        expect(res.headers.get('retry-after')).toBe('3600');
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
        expect(await res.text()).toContain('class="so-holding');
      }
      const posted = await fetch(`${at}/shop/api/hello`, { method: 'POST', body: 'x' });
      expect(posted.status).toBe(503);
      const head = await fetch(`${at}/shop/`, { method: 'HEAD' });
      expect(head.status).toBe(503);
      expect(await head.text()).toBe('');
      for (const file of LOADED) expect([file, (await fetch(`${at}/shop/${file}`)).status]).toEqual([file, 200]);
      // Encoded as a browser asks for it.
      expect((await fetch(`${at}/shop/assets/logo%402x.png`)).status).toBe(200);
    }
    // The site's own server code never started.
    expect((globalThis as { __siteServerStarted?: boolean }).__siteServerStarted).toBeUndefined();
    // Set up once only.
    await expect(answerMaintenanceOnNode(out, '/shop')).rejects.toBeInstanceOf(MaintenanceBuildError);
  });

  it('stops on a build laid out otherwise, or without the holding page, changing nothing', async () => {
    const out = nodeBuild();
    const settings = readFileSync(join(out, 'adapter-node.js'), 'utf8');
    put(join(out, 'adapter-node.js'), settings.replace('export const prerendered_assets', 'export const prerendered'));
    await expect(answerMaintenanceOnNode(out, '/shop')).rejects.toThrow(/Maintenance is on, but the website’s Node\.js server is not built as SiteOrigin Builder expects/);
    put(join(out, 'adapter-node.js'), settings);
    put(join(out, 'prerendered/shop/404.html'), '<p>Not found</p>');
    await expect(answerMaintenanceOnNode(out, '/shop')).rejects.toBeInstanceOf(MaintenanceBuildError);
    expect(existsSync(join(out, NODE_SITE_MODULE))).toBe(false);
    expect(readFileSync(join(out, 'adapter-node.js'), 'utf8')).toBe(settings);
  });
});

describe('a Cloudflare Worker in Maintenance', () => {
  it('runs before its assets and answers every address with HTTP 503, passing the holding page’s files to its assets', async () => {
    const project = temp();
    const worker = join(project, '.svelte-kit/cloudflare/worker');
    const client = join(project, '.svelte-kit/cloudflare/client');
    siteFiles(join(client, 'shop'));
    put(join(client, 'shop/index.html'), HOLDING);
    put(join(client, 'shop/404.html'), HOLDING);
    put(join(worker, 'index.js'), 'export default { fetch() { return new Response("site"); } };');
    put(join(worker, 'wrangler.json'), JSON.stringify({ name: 'shop', main: 'index.js', compatibility_date: '2026-08-04', assets: { directory: '../client', binding: 'STATIC', not_found_handling: '404-page' } }));
    put(join(project, '.svelte-kit/output/client/_app/version.json'), '{}');
    put(join(worker, 'package.json'), '{"type":"module"}');
    const appDir = await builtAppDir(project);
    expect(appDir).toBe('_app');
    await answerMaintenanceOnWorker(worker, client, '/shop', appDir);
    expect(JSON.parse(readFileSync(join(worker, 'wrangler.json'), 'utf8'))).toEqual({ name: 'shop', main: 'index.js', compatibility_date: '2026-08-04', assets: { directory: '../client', binding: 'STATIC', not_found_handling: '404-page', run_worker_first: true } });
    const { default: entry } = (await import(pathToFileURL(join(worker, 'index.js')).href)) as { default: { fetch: (r: Request, env: unknown) => Promise<Response> } };
    const env = { STATIC: { fetch: async () => new Response('asset', { status: 200 }) } };
    for (const path of ['/shop/', '/shop/index.html', '/shop/missing/', '/shop/assets/brochure.pdf', '/']) {
      const res = await entry.fetch(new Request(`https://shop.workers.dev${path}`), env);
      expect([path, res.status, res.headers.get('retry-after')]).toEqual([path, 503, '3600']);
      expect(await res.text()).toContain('class="so-holding');
    }
    expect((await entry.fetch(new Request('https://shop.workers.dev/shop/', { method: 'HEAD' }), env)).body).toBeNull();
    for (const file of LOADED) expect([file, (await entry.fetch(new Request(`https://shop.workers.dev/shop/${file}`), env)).status]).toEqual([file, 200]);
    // A file it loads asked for otherwise than to be read is no file request.
    expect((await entry.fetch(new Request('https://shop.workers.dev/shop/site.css', { method: 'POST' }), env)).status).toBe(503);
  });
});

describe('which deliveries answer Maintenance with HTTP 503', () => {
  it('is a Node.js server and a Cloudflare Worker, in Maintenance only', () => {
    const maintenance = { visibility: 'maintenance' as const };
    expect(answersUnavailable(maintenance, 'node')).toBe(true);
    expect(answersUnavailable(maintenance, 'cloudflare')).toBe(true);
    for (const server of ['static', 'vercel', 'netlify'] as const) expect(answersUnavailable(maintenance, server)).toBe(false);
    expect(answersUnavailable({ visibility: 'coming-soon' }, 'node')).toBe(false);
    expect(answersUnavailable({}, 'node')).toBe(false);
  });
});
