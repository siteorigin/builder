/**
 * A website built as a server, built for each host with that host's own SvelteKit adapter (#2523,
 * shared/deploy-target.ts): the starter's vite.config.js reads SITEORIGIN_ADAPTER for one build. One fixture site,
 * installed from the starter's own lock as a new project is, with every host's build tools then added at the versions
 * SiteOrigin Builder adds them at (#3820, #3823), is built for Vercel, Netlify and Cloudflare, then for Node.js again
 * without the variable. Each output must hold the prerendered page as a static file and the endpoint,
 * the server hook and the old address's redirect as server code; the Vercel and Netlify functions are called in Node,
 * and the Cloudflare one is checked as a Worker with static assets (it runs only in workerd).
 *
 * Then as each host builds it from the Git repository (#2661), with nothing but the variable that host sets: the server
 * again, and the same website as a static one, in the form each host serves with no settings.
 *
 * The site is connected to a Shopify store (#3217): its page formats a price with the Shopify library the generator
 * writes, in the browser's code as well as the prerendered page, and a server endpoint imports the client that signs
 * in with a private token, so each host's build holds SvelteKit's rule that no `.server` module reaches a browser.
 * Last, the storefront such a site has (#3219) is built whole, for each host and as a static website.
 */
import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSync } from 'esbuild';
import { chromium } from 'playwright';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { marketCookieName } from '@generator/shopify-cart';
import { SERVER_HEADERS_FILE } from '@generator/host-redirects';
import { SERVER_HOST_VARIABLE, type ServerHost } from '@shared/deploy-target';
import { HOST_TOOL_PINS } from '@shared/starter-packages';
import { WEB_SERVER_STARTUP_FILE } from '@shared/web-server-app';
import type { ProjectState } from '@shared/types';
import type { ShopifyConnection } from '@shared/shopify/connection';
import { locateServerBuild, unservedBuiltFile } from '../../src/main/hosting/server-build';
import { serverArtifact } from '../../src/main/hosting/publish';
import { hostToolSpecs, hostToolsOf, seededHostToolsLock } from '../../src/main/runtime/host-tools';
import { entryConfig, loadNetlifyBootstrap, netlifyPayload } from '../../src/main/hosting/netlify-build';
import { readZipEntries } from '../../src/main/unzip';
import {
  askSocket,
  freePort,
  hostEnv,
  listeningPort,
  loaderSocket,
  PASSENGER_LOADER,
  startNode,
  whenReady
} from './fixtures/passenger-loader';

/** The release's unit run has no browser: the checks that open a page in one skip themselves there. */
const browserInstalled = existsSync(chromium.executablePath());

const STARTER = join(__dirname, '../../templates/sveltekit-brochure/files');
const npmCli = join(dirname(createRequire(import.meta.url).resolve('npm/package.json')), 'bin', 'npm-cli.js');

/** What only the fixture's own page, endpoint and server hook write, to find each in a build. */
const PAGE = 'Harbour fixture page';
/** The page as built: its heading, then a price the Shopify library formatted. */
const PAGE_BUILT = new RegExp(`${PAGE}[\\s\\S]*\\$25\\.00`);
const SHOP: ShopifyConnection = {
  connectionId: 'store',
  provider: 'shopify',
  mode: 'live',
  shopDomain: 'harbour-lane.myshopify.com',
  apiVersion: '2026-10'
};
const ENDPOINT = 'harbour-endpoint';
const HOOK = 'x-harbour-hook';

/** The generator's own files for a site under `path` that keeps an old address: its paths.json and, on a server, redirect. */
function generated(deployTarget: 'node' | 'static' = 'node', path = '/venue'): Map<string, string> {
  const s = createStarterState('business', 'Harbour Lane', false);
  const ops = [
    { type: 'site.update', baseUrl: `https://harbour.example${path}` },
    { type: 'redirect.add', from: '/old/', to: '/contact/' },
    { type: 'site.update', deployTarget }
  ] as const;
  return generateProject(applyOperations(s, [...ops]).state) as Map<string, string>;
}

/**
 * What the project's own commands are given of this process's environment, as the app gives its project processes,
 * with what npm needs to reach the registry from here (a proxy, a certificate authority, a cache or a registry of its own).
 */
const PASSED = new Set([
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'SystemRoot',
  'APPDATA',
  'LOCALAPPDATA',
  'USERPROFILE',
  'TEMP',
  'TMP',
  'ComSpec',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'npm_config_cache',
  'npm_config_registry',
  'npm_config_cafile',
  'npm_config_strict_ssl'
]);

/**
 * The environment of the project's own commands, without this test runner's (Vitest's MODE and SSR, the rest of npm's
 * settings from the command that started it) or any host's. npm runs without NODE_ENV, which would make it leave out the
 * tools (the starter's devDependencies); a build is a production one. Windows spells PATH as it likes.
 */
function projectEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && (PASSED.has(k) || (process.platform === 'win32' && k.toUpperCase() === 'PATH'))) env[k] = v;
  return { ...env, ...extra };
}
const buildEnv = (extra: Record<string, string> = {}) => projectEnv({ NODE_ENV: 'production', ...extra });

/** The commands still running, so a test that gives up on one never leaves it writing into the next test's fixture. */
const running = new Set<Promise<unknown>>();

/** Run `args` with this Node in `cwd`, and say how it ended with its output; it is stopped after `limitMs`. */
function run(args: string[], cwd: string, env: NodeJS.ProcessEnv, limitMs: number): Promise<{ code: number | null; out: string }> {
  const ended = new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => {
      out += `\n(stopped after ${limitMs} ms)`;
      child.kill('SIGKILL');
    }, limitMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      done({ code: null, out: `${out}\n${e.stack ?? e.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
  running.add(ended);
  void ended.then(() => running.delete(ended));
  return ended;
}

/** How long one build, and the server code's answers after it, may take: past it, each command stops on its own. */
const BUILD_MS = 180_000;
const PROBE_MS = 60_000;
const CASE_MS = BUILD_MS + 2 * PROBE_MS + 30_000;

/** Every file under `dir` (links are not followed), relative to it with forward slashes. */
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => relative(dir, join(e.parentPath, e.name)).split('\\').join('/'));

/** The files under `dir` whose text holds `needle`. */
const holding = (dir: string, needle: string) =>
  filesIn(dir).filter((f) => /\.(m?js|json)$/.test(f) && readFileSync(join(dir, f), 'utf8').includes(needle));

/** What a host's server function (a fetch handler) answers at the endpoint and the old address, called in Node. */
async function answers(cwd: string, entry: string, call: string) {
  const probe = `
const m = await import(${JSON.stringify(pathToFileURL(entry).href)});
const answer = ${call};
const out = {};
for (const path of ['/venue/api/hello?name=pier', '/venue/old/?from=probe', '/venue/nowhere/']) {
  const res = await answer(new Request('https://harbour.example' + path, { redirect: 'manual' }));
  out[path] = { status: res.status, location: res.headers.get('location'), hook: res.headers.get(${JSON.stringify(HOOK)}), body: res.status === 200 ? await res.json() : null };
}
process.stdout.write('\\n' + JSON.stringify(out));
process.exit(0);
`;
  const { code, out } = await run(['--input-type=module', '-e', probe], cwd, buildEnv(), PROBE_MS);
  expect(code, out).toBe(0);
  return JSON.parse(out.trim().split('\n').at(-1)!) as Record<
    string,
    { status: number; location: string | null; hook: string | null; body: unknown }
  >;
}

/**
 * The build as the app hands it to the publish runner (#2524, hosting/server-build.ts): found in its parts, with every
 * file SvelteKit built for visitors among those the host serves, and listed with no link or stray file in it.
 */
async function expectHandedOver(host: ServerHost) {
  const located = await locateServerBuild(site, host);
  expect(
    await unservedBuiltFile(
      site,
      { client: join(located.served.client, 'venue'), prerendered: join(located.served.prerendered, 'venue') },
      host
    )
  ).toBeNull();
  const artifact = await serverArtifact(located.build, { within: site });
  expect(artifact.assets.files.map((f) => f.path)).toContain('venue/index.html');
  expect(artifact.server.entries.length).toBeGreaterThan(0);
  return { located, artifact };
}

/** A ZIP's files, written out into a new folder outside the project, where none of the project's packages can be found. */
function unzipApart(file: string, bytes: Buffer): Promise<string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-host-fn-')));
  writeFileSync(join(dir, '.zip'), bytes);
  return readZipEntries(join(dir, '.zip')).then((entries) => {
    for (const e of entries) {
      const start = e.localOffset + 30 + bytes.readUInt16LE(e.localOffset + 26) + bytes.readUInt16LE(e.localOffset + 28);
      const body = bytes.subarray(start, start + e.compressedSize);
      mkdirSync(dirname(join(dir, e.path)), { recursive: true });
      writeFileSync(join(dir, e.path), e.method === 8 ? inflateRawSync(body) : body);
    }
    rmSync(join(dir, '.zip'));
    expect(existsSync(join(dir, file)), file).toBe(true);
    return dir;
  });
}

/** The endpoint answered through the server hook, and the old address redirected for good to where it leads now. */
function expectServerCode(got: Awaited<ReturnType<typeof answers>>) {
  expect(got['/venue/api/hello?name=pier']).toEqual({ status: 200, location: null, hook: 'on', body: { [ENDPOINT]: 'pier' } });
  expect(got['/venue/old/?from=probe']).toMatchObject({ status: 301, location: '/venue/contact/?from=probe', hook: 'on' });
}

/** The generated _headers' rule for every file under the site's sub-path, with the baseline headers (#2956). */
function expectSiteRule(headers: string) {
  expect(headers).toMatch(
    /^\/venue\/\*\n {2}X-Content-Type-Options: nosniff\n {2}Referrer-Policy: strict-origin-when-cross-origin\n {2}X-Frame-Options: SAMEORIGIN\n {2}Permissions-Policy: camera=\(\), microphone=\(\), geolocation=\(\)$/m
  );
}

/** What each host sets while it builds a website from its repository. */
const HOSTS = { vercel: { VERCEL: '1' }, netlify: { NETLIFY: 'true' }, pages: { CF_PAGES: '1' }, workers: { WORKERS_CI: '1' } } as const;
const OUTPUTS = ['build', '.vercel', '.netlify', '.wrangler', '.svelte-kit/cloudflare'];

let site = '';
const put = (rel: string, text: string) => {
  mkdirSync(dirname(join(site, rel)), { recursive: true });
  writeFileSync(join(site, rel), text);
};
const clear = () => {
  for (const out of OUTPUTS) rmSync(join(site, out), { recursive: true, force: true });
};

/** The project's own `npm run build` with `extra` in its environment, from no earlier output. */
async function npmBuild(extra: Record<string, string>) {
  await Promise.all(running);
  clear();
  return run([npmCli, 'run', 'build', '--silent'], site, buildEnv(extra), BUILD_MS);
}

/**
 * What `wrangler deploy` would upload from the project as the build left it, short of uploading it (no account needed),
 * with the Wrangler in `wranglerDir`: the project's own, or one from outside it.
 */
async function dryDeploy(wranglerDir = join(site, 'node_modules/wrangler')) {
  const dry = await run(
    [join(wranglerDir, 'bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', join(site, '.wrangler-dry')],
    site,
    projectEnv({ WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: join(site, '.wrangler-logs'), CI: '1' }),
    PROBE_MS
  );
  expect(dry.code, dry.out).toBe(0);
  expect(dry.out).toContain('--dry-run: exiting now.');
  return dry.out;
}

/**
 * Build the fixture for `host` (Node.js when none) with its own `npm run build`, as its README says, after clearing every
 * host's output and once whatever an earlier test left running has stopped; say what it printed.
 */
async function build(host?: ServerHost) {
  const { code, out } = await npmBuild(host ? { [SERVER_HOST_VARIABLE]: host } : {});
  expect(code, out).toBe(0);
  return out;
}

beforeAll(async () => {
  site = realpathSync(mkdtempSync(join(tmpdir(), 'so-host-build-')));
  cpSync(STARTER, site, { recursive: true });
  const files = generated();
  put('src/lib/siteorigin/paths.json', files.get('src/lib/siteorigin/paths.json')!);
  put('src/routes/old/+page.js', files.get('src/routes/old/+page.js')!);
  // The headers of the files the host serves as they are (#2956), which the Cloudflare and Netlify adapters read.
  put(SERVER_HEADERS_FILE, files.get(SERVER_HEADERS_FILE)!);
  put(
    'src/app.html',
    '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8" />%sveltekit.head%</head>\n<body><div>%sveltekit.body%</div></body>\n</html>\n'
  );
  put('src/routes/+layout.js', "export const prerender = true;\nexport const trailingSlash = 'always';\n");
  // The Shopify library, as the generator writes it for a site connected to a store.
  const shop = createStarterState('business', 'Harbour Lane', false);
  const library = [...generateProject({ ...shop, site: { ...shop.site, shopify: SHOP } })].filter(([path]) =>
    path.startsWith('src/lib/siteorigin/shopify/')
  );
  expect(library.length).toBeGreaterThan(0);
  for (const [path, text] of library) put(path, text);
  put(
    'src/routes/+page.svelte',
    `<script>\n\timport { formatMoney } from '../lib/siteorigin/shopify/index';\n</script>\n\n<h1>${PAGE}</h1>\n<p>{formatMoney({ amount: '25.0', currencyCode: 'USD' }, 'en-US')}</p>\n`
  );
  put(
    'src/routes/api/shop/+server.js',
    `import { json } from '@sveltejs/kit';\nimport { createServerStorefrontClient } from '../../../lib/siteorigin/shopify/client.server';\nexport const prerender = false;\nexport function GET() {\n\treturn json({ client: typeof createServerStorefrontClient });\n}\n`
  );
  put(
    'src/routes/api/hello/+server.js',
    `import { json } from '@sveltejs/kit';\nexport const prerender = false;\nexport const trailingSlash = 'ignore';\nexport function GET({ url }) {\n\treturn json({ '${ENDPOINT}': url.searchParams.get('name') });\n}\n`
  );
  put(
    'src/hooks.server.js',
    `export async function handle({ event, resolve }) {\n\tconst response = await resolve(event);\n\tresponse.headers.set('${HOOK}', 'on');\n\treturn response;\n}\n`
  );
  put('static/robots.txt', 'User-agent: *\n');
  // As a new project's tools are set up: the starter's lock, without install scripts. It has no host's tools (#3823).
  const { code, out } = await run(
    [npmCli, 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error'],
    site,
    projectEnv(),
    420_000
  );
  expect(code, out).toBe(0);
  for (const name of Object.keys(HOST_TOOL_PINS)) expect(existsSync(join(site, 'node_modules', name)), name).toBe(false);
  // Then every host's build tools, as SiteOrigin Builder adds them before the site's first build for that host (#3820):
  // npm starts from the project's lock seeded with the reference's packages.
  const reference = readFileSync(join(STARTER, '../host-tools/package-lock.json'), 'utf8');
  writeFileSync(join(site, 'package-lock.json'), seededHostToolsLock(readFileSync(join(site, 'package-lock.json'), 'utf8'), reference));
  const specs = Object.entries(HOST_TOOL_PINS).map(([name, version]) => `${name}@${version}`);
  const added = await run(
    [
      npmCli,
      'install',
      '--save-dev',
      '--save-exact',
      '--include=dev',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
      '--loglevel=error',
      ...specs
    ],
    site,
    projectEnv(),
    420_000
  );
  expect(added.code, added.out).toBe(0);
  const lock = JSON.parse(readFileSync(join(site, 'package-lock.json'), 'utf8')) as {
    packages: Record<string, { version?: string; dependencies?: Record<string, string> }>;
  };
  for (const [name, version] of Object.entries(HOST_TOOL_PINS)) expect(lock.packages[`node_modules/${name}`]?.version, name).toBe(version);
  // Cloudflare's Vite plugin uses the project's own Wrangler, never a second copy with its own workerd.
  expect(lock.packages['node_modules/@cloudflare/vite-plugin']?.dependencies?.wrangler).toBe(HOST_TOOL_PINS.wrangler);
  const copies = Object.keys(lock.packages).filter((p) => /node_modules\/(wrangler|workerd|miniflare)$/.test(p));
  expect(copies.sort()).toEqual(['node_modules/miniflare', 'node_modules/workerd', 'node_modules/wrangler']);
}, 900_000);

afterAll(async () => {
  await Promise.all(running);
  if (site) rmSync(site, { recursive: true, force: true });
}, CASE_MS);

describe('a website built as a server, for each host', () => {
  it(
    'builds for Vercel: the page as a static file, the server code as a function its routes lead to',
    async () => {
      await build('vercel');
      const output = join(site, '.vercel/output');
      const config = JSON.parse(readFileSync(join(output, 'config.json'), 'utf8'));
      expect(config.version).toBe(3);
      expect(readFileSync(join(output, 'static/venue/index.html'), 'utf8')).toMatch(PAGE_BUILT);
      expect(existsSync(join(output, 'static/venue/old/index.html'))).toBe(false);
      // Vercel reads no _headers: the project's stays out of what it serves.
      expect(existsSync(join(output, 'static/_headers'))).toBe(false);
      // The site's files answer first; an address none of them has goes by the first route it matches to a function,
      // and each function is the one server, by a link (its own routes leave the sub-path out: the catch-all takes them).
      const routes = config.routes as Array<{ src?: string; dest?: string; handle?: string }>;
      const filesystem = routes.findIndex((r) => r.handle === 'filesystem');
      expect(filesystem).toBeGreaterThan(-1);
      const functionFor = (path: string) => {
        const dest = routes.slice(filesystem).find((r) => r.src && r.dest && new RegExp(r.src).test(path))?.dest;
        expect(dest, path).toBeDefined();
        return realpathSync(join(output, 'functions', `${dest}.func`));
      };
      const fn = functionFor('/venue/api/hello');
      expect(functionFor('/venue/old/')).toBe(fn);
      expect(realpathSync(join(output, 'functions/api/hello.func'))).toBe(fn);
      // Handed over as plain files: the route's link is gone, and its route leads to the function itself. Its settings are
      // read as handed over: built on Windows, the handler is only written as Vercel reads it then (windowsHandler).
      const { artifact } = await expectHandedOver('vercel');
      const vc = JSON.parse(readFileSync(join(fn, '.vc-config.json'), 'utf8'));
      expect(vc).toMatchObject({ launcherType: 'Nodejs', framework: { slug: 'sveltekit' } });
      expect(vc.runtime).toMatch(/^nodejs\d+\.x$/);
      expect(vc.handler).not.toContain('\\');
      expect(existsSync(join(fn, vc.handler))).toBe(true);
      expect(holding(fn, HOOK).length).toBeGreaterThan(0);
      expectServerCode(await answers(fn, join(fn, vc.handler), '(r) => m.default.fetch(r)'));
      expect(artifact.server.entries).toEqual([`${relative(join(output, 'functions'), fn).split('\\').join('/')}/${vc.handler}`]);
      expect(existsSync(join(output, 'functions/api/hello.func'))).toBe(false);
    },
    CASE_MS
  );

  it(
    'builds for Netlify: the page in the folder it publishes, the server code as a function',
    async () => {
      await build('netlify');
      expect(readFileSync(join(site, 'build/venue/index.html'), 'utf8')).toMatch(PAGE_BUILT);
      expect(existsSync(join(site, 'build/venue/old/index.html'))).toBe(false);
      // Not a Node.js server's folder.
      expect(existsSync(join(site, 'build/index.js'))).toBe(false);
      const v1 = join(site, '.netlify/v1');
      const fn = join(v1, 'functions/sveltekit-render.mjs');
      const source = readFileSync(fn, 'utf8');
      // Every address goes to it, unless a file of the site answers first.
      expect(source).toContain('"preferStatic": true');
      expect(source).toMatch(/"path": \[\s*"\/\*"\s*\]/);
      // The function loads a bundle of the server code with its packages (#2992): the routes and the hook are in it, and
      // its routing is the adapter's, whole.
      expect(source).toMatch(/^export \{ default \} from '\.\.\/bundle\/sveltekit-render\.mjs';$/m);
      expect(entryConfig('sveltekit-render.mjs', source)).toEqual({
        name: 'SvelteKit server',
        generator: `@sveltejs/adapter-netlify@${HOST_TOOL_PINS['@sveltejs/adapter-netlify']}`,
        path: ['/*'],
        excludedPath: ['/.netlify/*'],
        preferStatic: true
      });
      const bundle = join(v1, 'bundle');
      expect(holding(bundle, 'id: "/api/hello"').length).toBeGreaterThan(0);
      // The Shopify endpoint, with the private client it imports.
      expect(holding(bundle, 'id: "/api/shop"').length).toBeGreaterThan(0);
      expect(holding(bundle, 'Shopify-Storefront-Private-Token').length).toBeGreaterThan(0);
      expect(holding(bundle, 'id: "/old"').length).toBeGreaterThan(0);
      expect(holding(bundle, HOOK).length).toBeGreaterThan(0);
      // The server code the bundle took in is gone, and nothing left imports a package by name.
      for (const f of [
        'sveltekit/serverless.js',
        'sveltekit/server-sveltekit-render.js',
        'sveltekit/server/index.js',
        'sveltekit/server/index.js.map'
      ])
        expect(existsSync(join(v1, f)), f).toBe(false);
      expectServerCode(await answers(site, fn, '(r) => m.default(r, { ip: "127.0.0.1" })'));
      // The project's _headers goes into the folder it publishes, its rule for every file under the sub-path.
      expectSiteRule(readFileSync(join(site, 'build/_headers'), 'utf8'));
      const { artifact } = await expectHandedOver('netlify');
      expect(artifact.server.entries).toEqual(['functions/sveltekit-render.mjs']);
      expect(artifact.config.files.map((f) => f.path)).toEqual(['config.json']);
      // As Netlify runs it: the function's ZIP, from a folder of its own with no node_modules anywhere above it. The
      // adapter's own server code failed there on every address, unable to find @sveltejs/kit (HTTP 502 on Netlify).
      const { functions } = await netlifyPayload(artifact, { bootstrap: await loadNetlifyBootstrap(), stopped: () => undefined });
      expect(functions.map((f) => f.name)).toEqual(['sveltekit-render']);
      const apart = await unzipApart('functions/sveltekit-render.mjs', functions[0]!.bytes);
      try {
        // No node_modules in it, nor in any folder above it, for a package to be found in.
        expect(filesIn(apart).filter((f) => f.split('/').includes('node_modules'))).toEqual([]);
        for (let dir = dirname(apart); ; dir = dirname(dir)) {
          expect(existsSync(join(dir, 'node_modules')), dir).toBe(false);
          if (dir === dirname(dir)) break;
        }
        const got = await answers(apart, join(apart, 'functions/sveltekit-render.mjs'), '(r) => m.default(r, { ip: "127.0.0.1" })');
        expectServerCode(got);
        expect(got['/venue/nowhere/']).toMatchObject({ status: 404, hook: 'on' });
      } finally {
        rmSync(apart, { recursive: true, force: true });
      }
    },
    CASE_MS
  );

  it(
    'builds for Cloudflare: a Worker with static assets, which Wrangler is pointed at',
    async () => {
      await build('cloudflare');
      const out = join(site, '.svelte-kit/cloudflare');
      // `wrangler deploy` finds the Worker through the deploy config the build leaves at the project's top.
      const deploy = JSON.parse(readFileSync(join(site, '.wrangler/deploy/config.json'), 'utf8'));
      const wranglerJson = resolve(site, '.wrangler/deploy', deploy.configPath);
      expect(wranglerJson).toBe(join(out, 'worker/wrangler.json'));
      const worker = JSON.parse(readFileSync(wranglerJson, 'utf8'));
      // A Worker, not a Pages project.
      expect(worker.pages_build_output_dir).toBeUndefined();
      expect(worker.main).toBe('index.js');
      expect(worker.name).toBe('siteorigin-site');
      expect(worker.compatibility_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(worker.assets).toMatchObject({ binding: 'ASSETS' });
      expect(resolve(out, 'worker', worker.assets.directory)).toBe(join(out, 'client'));
      // The Worker serves the prerendered page from its assets and runs the rest.
      const entry = readFileSync(join(out, 'worker/index.js'), 'utf8');
      expect(entry).toContain("from 'cloudflare:workers'");
      expect(entry).toContain('const base_path = "/venue"');
      expect(entry).toMatch(/const prerendered = new Set\(\["\/venue\/"\]\)/);
      expect(readFileSync(join(out, 'client/venue/index.html'), 'utf8')).toMatch(PAGE_BUILT);
      expect(existsSync(join(out, 'client/venue/old/index.html'))).toBe(false);
      const manifest = readFileSync(join(out, 'worker/server/manifest.js'), 'utf8');
      expect(manifest).toContain('id: "/api/hello"');
      expect(manifest).toContain('id: "/api/shop"');
      expect(manifest).toContain('id: "/old"');
      expect(holding(join(out, 'worker/server'), HOOK).length).toBeGreaterThan(0);
      // The project's _headers is in the Worker's assets with the adapter's own caching rules after it (#2956).
      const headers = readFileSync(join(out, 'client/_headers'), 'utf8');
      expectSiteRule(headers);
      expect(headers).toMatch(/^\/venue\/_app\/immutable\/\*\n(?:\s+.*\n)*?\s+Cache-Control: public, immutable, max-age=31536000$/m);
      // The redirect is the Worker's to answer, with the query: no static rule stands in for it.
      expect(existsSync(join(out, 'client/_redirects')) ? readFileSync(join(out, 'client/_redirects'), 'utf8') : '').not.toContain('/old');
      // Wrangler takes it as a Worker with its assets, as `wrangler deploy` would, short of uploading it (no account needed).
      const logs = join(site, '.wrangler-logs');
      const dry = await run(
        [join(site, 'node_modules/wrangler/bin/wrangler.js'), 'deploy', '--dry-run', '--outdir', join(site, '.wrangler-dry')],
        site,
        projectEnv({ WRANGLER_SEND_METRICS: 'false', WRANGLER_LOG_PATH: logs, CI: '1' }),
        PROBE_MS
      );
      expect(dry.code, dry.out).toBe(0);
      expect(dry.out).toMatch(
        new RegExp(`Read \\d+ files from the assets directory ${join(out, 'client').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
      );
      expect(dry.out).toMatch(/env\.ASSETS\s+Assets/);
      expect(dry.out).toContain('--dry-run: exiting now.');
      const { artifact } = await expectHandedOver('cloudflare');
      expect(artifact.server.entries).toEqual(['index.js']);
      expect(artifact.config.files.map((f) => f.path)).toEqual([
        '.svelte-kit/cloudflare/worker/wrangler.json',
        '.wrangler/deploy/config.json'
      ]);
    },
    CASE_MS
  );

  it(
    'builds a Node.js server again without the variable, with nothing of a host in it',
    async () => {
      await build();
      const out = join(site, 'build');
      for (const f of ['index.js', 'handler.js']) expect(lstatSync(join(out, f)).isFile()).toBe(true);
      expect(readFileSync(join(out, 'prerendered/venue/index.html'), 'utf8')).toMatch(PAGE_BUILT);
      expect(existsSync(join(out, 'prerendered/venue/old/index.html'))).toBe(false);
      const manifest = readFileSync(join(out, 'server/manifest.js'), 'utf8');
      expect(manifest).toContain('id: "/api/hello"');
      expect(manifest).toContain('id: "/api/shop"');
      expect(manifest).toContain('id: "/old"');
      expect(holding(join(out, 'server'), HOOK).length).toBeGreaterThan(0);
      for (const host of ['.vercel', '.netlify', '.wrangler', '.svelte-kit/cloudflare']) expect(existsSync(join(site, host))).toBe(false);
    },
    CASE_MS
  );
});

/** The project's build with the app's own plugin, as the build worker adds it (runtime/worker.ts). */
async function bundled() {
  await Promise.all(running);
  clear();
  const plugin = join(site, '.siteorigin-bundle-packages.mjs');
  buildSync({
    entryPoints: [join(__dirname, '../../src/runtime/bundle-packages.ts')],
    outfile: plugin,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'error'
  });
  // A file of its own: SvelteKit's workers take on the flags a script given on the command line would need.
  put(
    '.siteorigin-bundled-build.mjs',
    `import { createBuilder } from 'vite';
import { bundlePackages } from './.siteorigin-bundle-packages.mjs';
const { plugin, refusal } = bundlePackages(process.cwd());
try {
	await (await createBuilder({ plugins: [plugin], logLevel: 'warn' })).buildApp();
} catch (e) {
	console.log(refusal()?.message ?? e);
	process.exit(1);
}
process.exit(0);
`
  );
  return run([join(site, '.siteorigin-bundled-build.mjs')], site, buildEnv(), BUILD_MS);
}

describe('a Node.js server that holds its packages, for a web server (#3338)', () => {
  const manifest = () => JSON.parse(readFileSync(join(site, 'package.json'), 'utf8')) as Record<string, unknown>;
  let before = '';
  /** A package of the project's own `dependencies`, which adapter-node leaves out of its server code. */
  const dependency = (name: string, files: Record<string, string>) => {
    put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', main: 'index.js' }));
    for (const [rel, text] of Object.entries(files)) put(`node_modules/${name}/${rel}`, text);
    put('package.json', JSON.stringify({ ...manifest(), dependencies: { [name]: '1.0.0' } }));
    put(
      'src/routes/api/packaged/+server.js',
      `import { json } from '@sveltejs/kit';\nimport p from '${name}';\nexport const prerender = false;\nexport const trailingSlash = 'ignore';\nexport const GET = () => json({ packaged: p.said() });\n`
    );
  };
  beforeAll(() => {
    before = readFileSync(join(site, 'package.json'), 'utf8');
  });
  afterAll(async () => {
    await Promise.all(running);
    put('package.json', before);
    for (const dir of [
      'src/routes/api/packaged',
      'node_modules/so-plain',
      'node_modules/so-native',
      '.siteorigin-bundle-packages.mjs',
      '.siteorigin-bundled-build.mjs'
    ])
      rmSync(join(site, dir), { recursive: true, force: true });
  });

  it(
    'starts with nothing installed and answers an endpoint that imports one of them',
    async () => {
      dependency('so-plain', {
        'index.js': `const { said } = require('./words.js');\nexports.said = () => said + require('node:path').sep.length;\n`,
        'words.js': `exports.said = 'plain';\n`
      });
      const { code, out } = await bundled();
      expect(code, out).toBe(0);
      const apart = realpathSync(mkdtempSync(join(tmpdir(), 'so-web-server-')));
      const port = await new Promise<number>((done) => {
        const probe = createServer().listen(0, '127.0.0.1', () => {
          const { port } = probe.address() as { port: number };
          probe.close(() => done(port));
        });
      });
      cpSync(join(site, 'build'), apart, { recursive: true });
      writeFileSync(join(apart, 'package.json'), '{"type":"module"}');
      for (let dir = apart; dir !== dirname(dir); dir = dirname(dir)) expect(existsSync(join(dir, 'node_modules')), dir).toBe(false);
      const child = spawn(process.execPath, ['index.js'], {
        cwd: apart,
        env: buildEnv({ PORT: String(port), HOST: '127.0.0.1' }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      const closed = new Promise<void>((done) => child.once('close', () => done()));
      let said = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (said += d));
      try {
        await expect
          .poll(
            () =>
              fetch(`http://127.0.0.1:${port}/venue/api/packaged`, { signal: AbortSignal.timeout(5_000) }).then(
                (r) => r.json(),
                () => said
              ),
            { timeout: PROBE_MS }
          )
          .toEqual({ packaged: 'plain1' });
        expect(await (await fetch(`http://127.0.0.1:${port}/venue/`)).text()).toMatch(PAGE_BUILT);
      } finally {
        child.kill();
        await closed;
        rmSync(apart, { recursive: true, force: true });
      }
    },
    CASE_MS
  );

  it(
    'stops on a native addon, naming its package, with no server built',
    async () => {
      dependency('so-native', { 'index.js': `module.exports = require('./addon.node');\n`, 'addon.node': 'no JavaScript' });
      const { code, out } = await bundled();
      expect(code).toBe(1);
      expect(out).toContain('“so-native” is, or needs, a native addon');
      expect(existsSync(join(site, 'build'))).toBe(false);
    },
    CASE_MS
  );
});

describe('a Node.js server for a web server, started as Passenger starts it (#3337)', () => {
  afterAll(async () => {
    await Promise.all(running);
    for (const f of ['.siteorigin-bundle-packages.mjs', '.siteorigin-bundled-build.mjs']) rmSync(join(site, f), { force: true });
  });

  it(
    'serves its page, its client files and its endpoint from the startup file alone, with nothing installed, on the loader’s socket or on PORT by hand',
    async () => {
      const { code, out } = await bundled();
      expect(code, out).toBe(0);
      // As the app hands it to the publish runner: every file SvelteKit built for visitors where the server serves it.
      const located = await locateServerBuild(site, 'web-server');
      expect(
        await unservedBuiltFile(
          site,
          { client: join(located.served.client, 'venue'), prerendered: join(located.served.prerendered, 'venue') },
          'web-server'
        )
      ).toBeNull();
      const artifact = await serverArtifact(located.build, { within: site });
      expect(artifact.server.entries).toEqual([WEB_SERVER_STARTUP_FILE]);
      expect(artifact.assets.files.map((f) => f.path)).toContain('prerendered/venue/index.html');
      const script = located.build.assets.files.find((f) => /^client\/venue\/_app\/immutable\/.+\.js$/.test(f));
      expect(script).toBeDefined();
      // Only what is published, in the app's folder as the host has it, with nothing installed anywhere above it; started
      // from somewhere else, by the startup file's own path.
      const app = realpathSync(mkdtempSync(join(tmpdir(), 'so-passenger-app-')));
      const host = realpathSync(mkdtempSync(join(tmpdir(), 'so-passenger-host-')));
      try {
        for (const part of [located.build.assets, located.build.server, located.build.config])
          for (const f of part.files) {
            mkdirSync(dirname(join(app, f)), { recursive: true });
            cpSync(join(located.build.root, part.dir, f), join(app, f));
          }
        for (let dir = app; dir !== dirname(dir); dir = dirname(dir)) expect(existsSync(join(dir, 'node_modules')), dir).toBe(false);
        const paths = { page: '/venue/', script: `/${script!.slice('client/'.length)}`, endpoint: '/venue/api/hello?name=passenger' };
        const expectServed = (got: Record<keyof typeof paths, { status: number; body: string }>) => {
          expect(got.page.status).toBe(200);
          expect(got.page.body).toMatch(PAGE_BUILT);
          expect(got.script).toMatchObject({ status: 200, body: readFileSync(join(app, script!), 'utf8') });
          expect(got.endpoint.status).toBe(200);
          expect(JSON.parse(got.endpoint.body)).toEqual({ [ENDPOINT]: 'passenger' });
        };
        writeFileSync(join(host, 'loader.cjs'), PASSENGER_LOADER);
        const socket = loaderSocket(host, 'passenger');
        // As Passenger gives it: no PORT, only the socket it binds in place of the one the server asks for.
        const passenger = startNode([join(host, 'loader.cjs'), join(app, WEB_SERVER_STARTUP_FILE), socket], host, hostEnv());
        try {
          const page = await whenReady(passenger, () => askSocket(socket, paths.page), PROBE_MS);
          expectServed({ page, script: await askSocket(socket, paths.script), endpoint: await askSocket(socket, paths.endpoint) });
          // adapter-node's word that it listens, from the callback it gave listen(), which the loader keeps.
          expect(passenger.said()).toContain('Listening on');
        } finally {
          await passenger.stop();
        }
        const port = await freePort();
        const byHand = startNode([join(app, WEB_SERVER_STARTUP_FILE)], host, hostEnv({ HOST: '127.0.0.1', PORT: String(port) }));
        try {
          // On the PORT it was given.
          expect(await whenReady(byHand, () => listeningPort(byHand.said()), PROBE_MS)).toBe(port);
          const ask = async (path: string) => {
            const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(5_000) });
            return { status: res.status, body: await res.text() };
          };
          expectServed({ page: await ask(paths.page), script: await ask(paths.script), endpoint: await ask(paths.endpoint) });
        } finally {
          await byHand.stop();
        }
      } finally {
        rmSync(app, { recursive: true, force: true });
        rmSync(host, { recursive: true, force: true });
      }
    },
    CASE_MS
  );
});

describe('a host’s build tools, added to a new project before its first build for that host (#3820, #3823)', () => {
  // As SiteOrigin Builder works them out: from the starter's lock seeded with the reference's packages, npm adds that
  // host's tools with exactly the packages they were tested with, and nothing of another host's.
  it.each(['vercel', 'netlify', 'cloudflare'] as const)(
    'adds %s’s with the reference’s packages and no other host’s',
    async (host) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-host-tools-lock-')));
      try {
        const reference = readFileSync(join(STARTER, '../host-tools/package-lock.json'), 'utf8');
        cpSync(join(STARTER, 'package.json'), join(dir, 'package.json'));
        writeFileSync(
          join(dir, 'package-lock.json'),
          seededHostToolsLock(readFileSync(join(STARTER, 'package-lock.json'), 'utf8'), reference)
        );
        const { code, out } = await run(
          [
            npmCli,
            'install',
            '--package-lock-only',
            '--save-dev',
            '--save-exact',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--prefer-offline',
            '--loglevel=error',
            '--',
            ...hostToolSpecs(hostToolsOf(host))
          ],
          dir,
          projectEnv(),
          BUILD_MS
        );
        expect(code, out).toBe(0);
        const ref = JSON.parse(reference).packages as Record<string, unknown>;
        const lock = JSON.parse(readFileSync(join(dir, 'package-lock.json'), 'utf8')).packages as Record<string, unknown>;
        for (const [path, entry] of Object.entries(lock)) if (path) expect(entry, path).toEqual(ref[path]);
        const starter = JSON.parse(readFileSync(join(STARTER, 'package.json'), 'utf8')).devDependencies;
        expect((lock[''] as { devDependencies: Record<string, string> }).devDependencies).toEqual({
          ...starter,
          ...Object.fromEntries(hostToolsOf(host).map((n) => [n, HOST_TOOL_PINS[n]]))
        });
        for (const other of Object.keys(HOST_TOOL_PINS).filter((n) => !hostToolsOf(host).includes(n)))
          expect(lock[`node_modules/${other}`], other).toBeUndefined();
        // Everything the starter has stays exactly as it was.
        const starterLock = JSON.parse(readFileSync(join(STARTER, 'package-lock.json'), 'utf8')).packages as Record<string, unknown>;
        for (const [path, entry] of Object.entries(starterLock)) if (path) expect(lock[path], path).toEqual(entry);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    BUILD_MS + 30_000
  );
});

describe('a server, as each host builds it from the repository', () => {
  it.each([
    ['vercel', '.vercel/output/functions', '.vercel/output/static'],
    ['netlify', '.netlify/v1/functions/sveltekit-render.mjs', 'build'],
    ['workers', '.svelte-kit/cloudflare/worker/index.js', '.svelte-kit/cloudflare/client']
  ] as const)(
    'builds with %s’s own adapter, from its variable alone',
    async (host, written, files) => {
      const { code, out } = await npmBuild(HOSTS[host]);
      expect(code, out).toBe(0);
      expect(existsSync(join(site, written))).toBe(true);
      expect(readFileSync(join(site, files, 'venue/index.html'), 'utf8')).toMatch(PAGE_BUILT);
      expect(existsSync(join(site, 'build/index.js'))).toBe(false);
      if (host === 'workers') expect(await dryDeploy()).toMatch(/env\.ASSETS\s+Assets/);
      // Netlify's own build packages the function with its packages: the adapter's output is left as it wrote it.
      if (host === 'netlify') {
        expect(existsSync(join(site, '.netlify/v1/bundle'))).toBe(false);
        for (const f of ['sveltekit/serverless.js', 'sveltekit/server/index.js'])
          expect(existsSync(join(site, '.netlify/v1', f)), f).toBe(true);
      }
    },
    CASE_MS
  );

  it(
    'stops on Cloudflare Pages, saying where to import it instead',
    async () => {
      const { code, out } = await npmBuild(HOSTS.pages);
      expect(code).not.toBe(0);
      expect(out).toContain('import the repository into Cloudflare Workers instead');
    },
    CASE_MS
  );
});

describe('a static website, as each host builds it from the repository', () => {
  const paths = (path: string) => put('src/lib/siteorigin/paths.json', generated('static', path).get('src/lib/siteorigin/paths.json')!);
  const read = (rel: string) => readFileSync(join(site, rel), 'utf8');
  /**
   * The project's tools with every host's, kept out of it meanwhile with its package files: a static website is built
   * from a new project's tools alone, the starter's lock installed afresh (#3823).
   */
  let aside = '';
  let files: Record<'package.json' | 'package-lock.json', string> | null = null;

  beforeAll(async () => {
    await Promise.all(running);
    aside = mkdtempSync(join(tmpdir(), 'so-host-tools-'));
    files = {
      'package.json': readFileSync(join(site, 'package.json'), 'utf8'),
      'package-lock.json': readFileSync(join(site, 'package-lock.json'), 'utf8')
    };
    renameSync(join(site, 'node_modules'), join(aside, 'node_modules'));
    for (const f of ['package.json', 'package-lock.json']) cpSync(join(STARTER, f), join(site, f));
    const lean = await run(
      [npmCli, 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error'],
      site,
      projectEnv(),
      420_000
    );
    expect(lean.code, lean.out).toBe(0);
    for (const name of [...Object.keys(HOST_TOOL_PINS), '@cloudflare/vite-plugin', 'miniflare', 'workerd'])
      expect(existsSync(join(site, 'node_modules', name)), name).toBe(false);
    // A static website has no endpoint, and its old address no module that redirects on a server.
    for (const dir of ['src/routes/api', 'src/routes/old']) rmSync(join(site, dir), { recursive: true, force: true });
    // Nor the headers at the project's top a site with a server has: its own are in static/.
    rmSync(join(site, SERVER_HEADERS_FILE), { force: true });
    put('src/routes/404.html/+page.js', "export const trailingSlash = 'never';\n");
    put('src/routes/404.html/+page.svelte', '<h1>Nothing at this address</h1>\n');
    put('static/_headers', '/*\n  X-Harbour: on\n');
    put('static/_redirects', '/venue/older/ /venue/contact/ 301\n');
  });

  afterAll(async () => {
    await Promise.all(running);
    if (!aside) return;
    // Every host's tools back for the tests after these, whatever got as far as being set aside.
    if (existsSync(join(aside, 'node_modules'))) {
      rmSync(join(site, 'node_modules'), { recursive: true, force: true });
      renameSync(join(aside, 'node_modules'), join(site, 'node_modules'));
    }
    if (files) for (const [f, text] of Object.entries(files)) writeFileSync(join(site, f), text);
    rmSync(aside, { recursive: true, force: true });
  }, 60_000);

  /** The website under /venue in `root`: its files at that sub-path, the host's rules and a not-found page at the top. */
  function expectMounted(root: string) {
    expect(read(`${root}/venue/index.html`)).toMatch(PAGE_BUILT);
    expect(existsSync(join(site, root, 'venue/_app'))).toBe(true);
    expect(existsSync(join(site, root, 'venue/robots.txt'))).toBe(true);
    expect(read(`${root}/_headers`)).toContain('X-Harbour');
    expect(read(`${root}/_redirects`)).toContain('/venue/older/');
    for (const rules of ['_headers', '_redirects']) expect(existsSync(join(site, root, 'venue', rules)), rules).toBe(false);
    expect(read(`${root}/404.html`)).toContain('Nothing at this address');
  }

  /** Vercel's Build Output API: its config, and the route that answers a missing address with the not-found page. */
  function vercelConfig() {
    const config = JSON.parse(read('.vercel/output/config.json'));
    expect(config.version).toBe(3);
    expect(config.routes.at(-1)).toEqual({ src: '/.*', status: 404, dest: '/404.html' });
    expect(existsSync(join(site, '.vercel/output/functions'))).toBe(false);
    expect(existsSync(join(site, 'build'))).toBe(false);
    return config;
  }

  it(
    'is adapter-static’s zero-config output on Vercel',
    async () => {
      paths('');
      const { code, out } = await npmBuild(HOSTS.vercel);
      expect(code, out).toBe(0);
      expect(vercelConfig().overrides['404.html']).toEqual({ path: '404.html' });
      expect(read('.vercel/output/static/index.html')).toMatch(PAGE_BUILT);
      expect(read('.vercel/output/static/404.html')).toContain('Nothing at this address');
    },
    CASE_MS
  );

  it(
    'keeps a sub-path’s files at that sub-path on Vercel',
    async () => {
      paths('/venue');
      const { code, out } = await npmBuild(HOSTS.vercel);
      expect(code, out).toBe(0);
      const config = vercelConfig();
      expectMounted('.vercel/output/static');
      // Every override names a file that is there, at the address it was given.
      for (const file of Object.keys(config.overrides)) expect(existsSync(join(site, '.vercel/output/static', file)), file).toBe(true);
      expect(config.overrides['venue/404.html']).toEqual({ path: 'venue/404.html' });
    },
    CASE_MS
  );

  it.each([
    ['netlify', 'build'],
    ['pages', '.svelte-kit/cloudflare'],
    ['workers', 'build']
  ] as const)(
    'is written where %s looks',
    async (host, root) => {
      paths('/venue');
      const { code, out } = await npmBuild(HOSTS[host]);
      expect(code, out).toBe(0);
      expectMounted(root);
      expect(existsSync(join(site, '.vercel'))).toBe(false);
      // Only Workers Builds, which deploys with Wrangler, is left a configuration for it.
      expect(existsSync(join(site, '.wrangler/deploy/config.json'))).toBe(host === 'workers');
      if (host !== 'workers') return;
      expect(JSON.parse(read('.wrangler/deploy/wrangler.json'))).toMatchObject({
        name: 'siteorigin-site',
        previews: {},
        assets: { directory: '../../build', not_found_handling: '404-page' }
      });
      // Workers Builds' `npx wrangler deploy` brings a Wrangler of its own when the project has none: this repository's.
      expect(await dryDeploy(dirname(createRequire(import.meta.url).resolve('wrangler/package.json')))).toContain(
        `from the assets directory ${join(site, 'build')}`
      );
      // The name of the Worker the repository was imported as, which Workers Builds gives the build.
      const named = await npmBuild({ ...HOSTS.workers, WRANGLER_CI_OVERRIDE_NAME: 'harbour-lane' });
      expect(named.code, named.out).toBe(0);
      expect(JSON.parse(read('.wrangler/deploy/wrangler.json')).name).toBe('harbour-lane');
    },
    CASE_MS + BUILD_MS
  );

  it.each([
    ['netlify', 'build'],
    ['pages', '.svelte-kit/cloudflare'],
    ['workers', 'build']
  ] as const)(
    'is written at the top of %s’s folder when the website has no sub-path',
    async (host, root) => {
      paths('');
      const { code, out } = await npmBuild(HOSTS[host]);
      expect(code, out).toBe(0);
      expect(read(`${root}/index.html`)).toMatch(PAGE_BUILT);
      expect(existsSync(join(site, '.wrangler/deploy/config.json'))).toBe(host === 'workers');
    },
    CASE_MS
  );

  it(
    'is written to build/ as it is, on no host',
    async () => {
      paths('/venue');
      const { code, out } = await npmBuild({});
      expect(code, out).toBe(0);
      expect(read('build/index.html')).toMatch(PAGE_BUILT);
      for (const other of ['.vercel', '.netlify', '.wrangler', '.svelte-kit/cloudflare'])
        expect(existsSync(join(site, other)), other).toBe(false);
    },
    CASE_MS
  );
});

/**
 * A connected site's storefront (#3219), built whole: every file the generator writes, with the store's answers stood in
 * for by the fixtures, so nothing here asks Shopify. The stand-in is loaded before the build and before the server.
 */
describe('a Shopify storefront', () => {
  const PUBLIC = '0123456789abcdef0123456789abcdef';
  const PRIVATE = 'shpss_SENTINEL_PRIVATE_TOKEN_77aa';
  const PRODUCT = '/venue/products/deep-orange-soy-candle/';
  const read = (rel: string) => readFileSync(join(site, rel), 'utf8');
  const stub = () => pathToFileURL(join(site, 'shopify-stub.mjs')).href;
  const withStore = (extra: Record<string, string> = {}) => ({ NODE_OPTIONS: `--import ${stub()}`, ...extra });

  function write(deployTarget: 'node' | 'static', storefront: ProjectState['site']['storefront'] = undefined) {
    for (const dir of ['src', 'static', SERVER_HEADERS_FILE]) rmSync(join(site, dir), { recursive: true, force: true });
    const s = createStarterState('blank', 'Harbour Lane', false);
    const state = {
      ...s,
      site: {
        ...s.site,
        baseUrl: 'https://harbour.example/venue',
        deployTarget,
        shopify: { ...SHOP, publicToken: PUBLIC, market: { country: 'GB', language: 'EN' } },
        ...(storefront ? { storefront } : {})
      }
    };
    for (const [path, body] of generateProject(state) as Map<string, string>) put(path, body);
    // The icons the app draws beside the generator's files: the pages link to them, so the build looks for them.
    for (const icon of ['apple-touch-icon.png', 'favicon.ico', 'favicon.svg', 'icon-192.png', 'icon-512.png'])
      if (!existsSync(join(site, 'static', icon))) put(`static/${icon}`, 'icon');
    return state as ProjectState;
  }

  beforeAll(async () => {
    await Promise.all(running);
    const fixture = (name: string) => JSON.parse(readFileSync(join(__dirname, `fixtures/shopify/${name}.json`), 'utf8'));
    const answers = {
      GetProduct: fixture('product.multi-variant'),
      none: fixture('product.not-found'),
      ListProducts: fixture('list-products.page-1'),
      ListCollections: fixture('list-collections'),
      GetCollection: fixture('collection'),
      Search: fixture('search')
    };
    put(
      'shopify-stub.mjs',
      `const ANSWERS = ${JSON.stringify(answers)};
const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
	const url = String(input?.url ?? input);
	if (!url.includes('myshopify.com')) return real(input, init);
	if (process.env.STORE_DOWN) return new Response('upstream detail', { status: 500 });
	const { query, variables } = JSON.parse(init?.body ?? (await input.text()));
	// The build's own list of handles is asked for without a name, in the site's own market.
	if (!/^(query|mutation) \\w/.test(query) && variables.country !== 'GB') return new Response('wrong market', { status: 400 });
	if (process.env.STORE_PART && query.includes('{ ' + process.env.STORE_PART + '(')) return new Response('busy', { status: 503 });
	const name = /(?:query|mutation) (\\w+)/.exec(query)?.[1] ?? (query.includes('{ products(') ? 'ListProducts' : 'ListCollections');
	const headers = new Headers(init?.headers ?? input.headers);
	if (process.env.STORE_LOG) console.log('STORE', name, headers.get('shopify-storefront-private-token') ?? 'public');
	let answer = ANSWERS[name];
	if (name === 'GetProduct') {
		// Each product the list names, with a name of its own; any other handle is none of the store's.
		const listed = ANSWERS.ListProducts.data.products.nodes.find((p) => p.handle === variables.handle);
		answer = listed && listed.handle !== process.env.STORE_MISSING ? { data: { product: { ...ANSWERS.GetProduct.data.product, handle: listed.handle, title: listed.title, seo: { title: null, description: null } } } } : ANSWERS.none;
	}
	// As Shopify answers: SvelteKit holds a page's loader to the browser's own rules.
	return Response.json(answer, { headers: { 'access-control-allow-origin': '*' } });
};
`
    );
  });

  /** A server's answers at the storefront's addresses, from its fetch handler or its own process. */
  async function asked(cwd: string, entry: string, call: string) {
    const probe = `
const m = await import(${JSON.stringify(pathToFileURL(entry).href)});
const answer = ${call};
const out = {};
for (const path of ['${PRODUCT}', '/venue/products/nope/', '/venue/cart/', '/venue/collections/earthen-glow-vessels/', '/venue/shop/', '/venue/search/?q=candle']) {
  const res = await answer(new Request('https://harbour.example' + path, { redirect: 'manual' }));
  out[path] = { status: res.status, cache: res.headers.get('cache-control'), body: await res.text() };
}
process.stdout.write('\\n' + JSON.stringify(out), () => process.exit(0));
`;
    const { code, out } = await run(
      ['--import', stub(), '--input-type=module', '-e', probe],
      cwd,
      buildEnv({ SHOPIFY_STOREFRONT_PRIVATE_TOKEN: PRIVATE, STORE_LOG: '1' }),
      PROBE_MS
    );
    expect(code, out).toBe(0);
    return {
      out,
      got: JSON.parse(out.trim().split('\n').at(-1)!) as Record<string, { status: number; cache: string | null; body: string }>
    };
  }

  function expectServed({ out, got }: Awaited<ReturnType<typeof asked>>) {
    const product = got[PRODUCT];
    expect(product.status).toBe(200);
    expect(product.body).toMatch(/<title>Deep Orange Soy Candle · Harbour Lane<\/title>/);
    expect(product.body).toContain('<meta property="og:title" content="Deep Orange Soy Candle · Harbour Lane"');
    expect(product.body).toContain(`<link rel="canonical" href="https://harbour.example${PRODUCT}"`);
    expect(product.body).toMatch(/application\/ld\+json">\{[^<]*"@type":"Offer"[^<]*"price":"25\.0"/);
    expect(got['/venue/products/nope/']).toMatchObject({ status: 404, cache: 'private, no-store' });
    expect(got['/venue/cart/']).toMatchObject({ status: 200, cache: 'private, no-store' });
    expect(got['/venue/collections/earthen-glow-vessels/'].body).toMatch(/<h1[^>]*>(<!--.*?-->)*Earthen Glow Vessels/);
    expect(product.body).toMatch(/<h1[^>]*>(<!--.*?-->)*Deep Orange Soy Candle/);
    // The default Product template sells from the first answer (#3533): the product's options and its Add to cart.
    expect(product.body).toContain('shop-options');
    // Ready to buy: the first variant is in stock, so the button is not disabled.
    expect(product.body).toMatch(/<button(?![^>]*disabled)[^>]*shop-buy__button[^>]*>(<!--.*?-->)*Add to cart/);
    expect(product.cache).toBe('private, no-cache');
    expect(got['/venue/shop/']).toMatchObject({
      status: 200,
      body: expect.stringMatching(/href="[^"]*products\/rust-red-campfire-candle\/"/)
    });
    expect(got['/venue/search/?q=candle']).toMatchObject({ status: 200, cache: 'private, no-store' });
    // The server signs in with the private token, and no answer holds it.
    expect(out).toContain(`STORE GetProduct ${PRIVATE}`);
    for (const { body } of Object.values(got)) expect(body).not.toContain(PRIVATE);
  }

  it(
    'is served by a Node.js server: the product in the first answer, 404 for an unknown handle, no private token',
    async () => {
      write('node');
      const { code, out } = await npmBuild(withStore());
      expect(code, out).toBe(0);
      // Its own process, as its README starts it.
      const child = spawn(process.execPath, ['--import', stub(), 'build/index.js'], {
        cwd: site,
        env: buildEnv({
          PORT: '0',
          HOST: '127.0.0.1',
          ORIGIN: 'https://harbour.example',
          SHOPIFY_STOREFRONT_PRIVATE_TOKEN: PRIVATE,
          STORE_LOG: '1'
        }),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let log = '';
      child.stdout.on('data', (d) => (log += d));
      child.stderr.on('data', (d) => (log += d));
      try {
        await expect.poll(() => /http:\/\/[\d.]+:(\d+)/.exec(log)?.[1], { timeout: 20_000, message: 'the server to listen' }).toBeTruthy();
        const origin = `http://127.0.0.1:${/http:\/\/[\d.]+:(\d+)/.exec(log)![1]}`;
        const got: Record<string, { status: number; cache: string | null; body: string }> = {};
        for (const path of [
          PRODUCT,
          '/venue/products/nope/',
          '/venue/cart/',
          '/venue/collections/earthen-glow-vessels/',
          '/venue/shop/',
          '/venue/search/?q=candle'
        ]) {
          const res = await fetch(origin + path, { redirect: 'manual' });
          got[path] = { status: res.status, cache: res.headers.get('cache-control'), body: await res.text() };
        }
        expectServed({ out: log, got });
      } finally {
        child.kill('SIGKILL');
      }
      expect(holding(join(site, 'build'), PRIVATE)).toEqual([]);
    },
    CASE_MS
  );

  it.each(['vercel', 'netlify'] as const)(
    'is served by %s’s function',
    async (host) => {
      write('node');
      const { code, out } = await npmBuild(withStore({ [SERVER_HOST_VARIABLE]: host }));
      expect(code, out).toBe(0);
      if (host === 'netlify')
        return expectServed(
          await asked(site, join(site, '.netlify/v1/functions/sveltekit-render.mjs'), '(r) => m.default(r, { ip: "127.0.0.1" })')
        );
      const { build: built } = await locateServerBuild(site, 'vercel');
      const entry = (await serverArtifact(built, { within: site })).server.entries[0];
      const file = join(site, '.vercel/output/functions', entry);
      expectServed(await asked(dirname(file), file, '(r) => m.default.fetch(r)'));
    },
    CASE_MS
  );

  it(
    'is in Cloudflare’s Worker',
    async () => {
      write('node');
      const { code, out } = await npmBuild(withStore({ [SERVER_HOST_VARIABLE]: 'cloudflare' }));
      expect(code, out).toBe(0);
      const manifest = read('.svelte-kit/cloudflare/worker/server/manifest.js');
      for (const id of ['/products/[handle]', '/collections/[handle]', '/api/siteorigin/cart']) expect(manifest).toContain(`id: "${id}"`);
      expect(await dryDeploy()).toMatch(/env\.ASSETS\s+Assets/);
    },
    CASE_MS
  );

  it(
    'is a static website with a page for each product the store has, its sitemap, and a shell for the rest',
    async () => {
      write('static');
      const { code, out } = await npmBuild(withStore({ SHOPIFY_STOREFRONT_PRIVATE_TOKEN: PRIVATE }));
      expect(code, out).toBe(0);
      const built = read('build/products/deep-orange-soy-candle/index.html');
      expect(built).toMatch(/<title>Deep Orange Soy Candle · Harbour Lane<\/title>/);
      // Built with the product in it, ready to buy (#3533).
      expect(built).toMatch(/<h1[^>]*>(<!--.*?-->)*Deep Orange Soy Candle/);
      expect(built).toMatch(/<button(?![^>]*disabled)[^>]*shop-buy__button[^>]*>(<!--.*?-->)*Add to cart/);
      expect(built).toMatch(/application\/ld\+json">\{[^<]*"@type":"Offer"[^<]*"price":"25\.0"/);
      const other = read('build/products/rust-red-campfire-candle/index.html');
      expect(other).toMatch(/<title>Rust Red Campfire Candle · Harbour Lane<\/title>/i);
      expect(other).toContain('href="https://harbour.example/venue/products/rust-red-campfire-candle/"');
      expect(other).toContain('"@type":"Offer"');
      expect(existsSync(join(site, 'build/collections/earthen-glow-vessels/index.html'))).toBe(true);
      expect(read('build/sitemap-shop.xml')).toContain('https://harbour.example/venue/products/rust-red-campfire-candle/');
      expect(read('build/_shop/index.html')).toContain('noindex');
      expect(read('build/404.html')).toContain('_shop');
      // Even a build given the private token leaves it, and its variable, out of the website.
      for (const name of ['SHOPIFY_STOREFRONT_PRIVATE_TOKEN', PRIVATE])
        for (const f of filesIn(join(site, 'build'))) expect(read(`build/${f}`).includes(name), `${f} names ${name}`).toBe(false);
    },
    CASE_MS
  );

  it(
    'makes no product page ahead when that is turned off, whatever the shop links to',
    async () => {
      write('static', { prerender: false });
      // A page that links straight to a product is crawled too.
      put('src/routes/links/+page.svelte', '<a href="/venue/products/deep-orange-soy-candle/">Candle</a>\n');
      const { code, out } = await npmBuild(withStore());
      expect(code, out).toBe(0);
      expect(existsSync(join(site, 'build/products'))).toBe(false);
      expect(existsSync(join(site, 'build/_shop/index.html'))).toBe(true);
    },
    CASE_MS
  );

  it.skipIf(!browserInstalled)(
    'keeps the pages of one list when the store does not give the other, and shows a product back in the store since',
    async () => {
      write('static');
      const { code, out } = await npmBuild(withStore({ STORE_PART: 'collections', STORE_MISSING: 'rust-red-campfire-candle' }));
      expect(code, out).toBe(0);
      expect(out).toContain('did not give its collections');
      expect(existsSync(join(site, 'build/collections'))).toBe(false);
      expect(read('build/products/deep-orange-soy-candle/index.html')).toContain('Deep Orange Soy Candle');
      expect(read('build/products/rust-red-campfire-candle/index.html')).not.toContain('"@type":"Offer"');
      const listed = JSON.parse(readFileSync(join(__dirname, 'fixtures/shopify/product.multi-variant.json'), 'utf8'));
      Object.assign(listed.data.product, { handle: 'rust-red-campfire-candle', title: 'Back again' });
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        await page.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.hostname.endsWith('myshopify.com'))
            return route.fulfill({ json: listed, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
          const file = join(site, 'build', decodeURIComponent(url.pathname.replace(/^\/venue/, '').replace(/\/$/, '/index.html')));
          const there = existsSync(file) && lstatSync(file).isFile();
          return route.fulfill({ status: there ? 200 : 404, path: there ? file : join(site, 'build/404.html') });
        });
        await page.goto('https://harbour.example/venue/products/rust-red-campfire-candle/');
        await page.getByRole('heading', { level: 1, name: 'Back again' }).waitFor({ timeout: 20_000 });
        // A page built with its product shows what the store says now, once it has asked.
        Object.assign(listed.data.product, { handle: 'deep-orange-soy-candle', title: 'Renamed since' });
        await page.goto(`https://harbour.example${PRODUCT}`);
        await page.getByRole('heading', { level: 1, name: 'Renamed since' }).waitFor({ timeout: 20_000 });
      } finally {
        await browser.close();
      }
    },
    CASE_MS
  );

  it.skipIf(!browserInstalled)(
    'is still built while the store does not answer, and a deep link then asks it in the browser',
    async () => {
      write('static');
      const { code, out } = await npmBuild(withStore({ STORE_DOWN: '1' }));
      expect(code, out).toBe(0);
      expect(existsSync(join(site, 'build/products'))).toBe(false);
      const store = JSON.parse(readFileSync(join(__dirname, 'fixtures/shopify/product.multi-variant.json'), 'utf8'));
      const browser = await chromium.launch();
      try {
        const page = await browser.newPage();
        const asks: Array<{ handle?: string; token?: string }> = [];
        // The folder as a host serves it under the site's sub-path, with 404.html at any address it has no file for.
        await page.route('**/*', async (route) => {
          const url = new URL(route.request().url());
          if (url.hostname.endsWith('myshopify.com') && route.request().method() === 'POST') {
            const sent = route.request().postDataJSON() as { query: string; variables: { handle?: string } };
            if (sent.query.includes('GetProduct'))
              asks.push({ handle: sent.variables.handle, token: route.request().headers()['x-shopify-storefront-access-token'] });
          }
          if (url.hostname.endsWith('myshopify.com'))
            return route.fulfill({ json: store, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
          const rel = url.pathname.replace(/^\/venue/, '').replace(/\/$/, '/index.html');
          const file = join(site, 'build', decodeURIComponent(rel));
          const there = url.pathname.startsWith('/venue/') && existsSync(file) && lstatSync(file).isFile();
          return route.fulfill({ status: there ? 200 : 404, path: there ? file : join(site, 'build/404.html') });
        });
        await page.goto(`https://harbour.example${PRODUCT}?ref=mail`);
        await page.getByRole('heading', { level: 1, name: 'Deep Orange Soy Candle' }).waitFor({ timeout: 20_000 });
        expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(`${PRODUCT}?ref=mail`);
        expect(asks[0]).toEqual({ handle: 'deep-orange-soy-candle', token: PUBLIC });
        await page.reload();
        await page.getByRole('heading', { level: 1, name: 'Deep Orange Soy Candle' }).waitFor({ timeout: 20_000 });
        expect(await page.title()).toBe('Deep Orange Soy Candle · Harbour Lane');
      } finally {
        await browser.close();
      }
    },
    CASE_MS
  );

  it.skipIf(!browserInstalled)(
    'keeps a product it built on screen when the browser cannot reach the store, arrived at or followed, and only its title in another market (#3625)',
    async () => {
      const state = write('static');
      const { code, out } = await npmBuild(withStore());
      expect(code, out).toBe(0);
      // What the build was answered, beside the page, with the market it asked in; the page's HTML holds it, not a question to the store.
      expect(JSON.parse(read('build/products/deep-orange-soy-candle/built.json'))).toMatchObject({
        kind: 'product',
        handle: 'deep-orange-soy-candle',
        market: { country: 'GB', language: 'EN' },
        storefront: { product: { title: 'Deep Orange Soy Candle' } }
      });
      const html = read('build/products/deep-orange-soy-candle/index.html');
      expect(html).toMatch(/<script[^>]*data-sveltekit-fetched[^>]*data-url="[^"]*deep-orange-soy-candle\/built\.json"/);
      expect(html).not.toMatch(/data-sveltekit-fetched[^>]*myshopify/);
      const store = JSON.parse(readFileSync(join(__dirname, 'fixtures/shopify/product.multi-variant.json'), 'utf8'));
      const browser = await chromium.launch();
      try {
        const context = await browser.newContext();
        let down = true;
        // What the browser asked for: the store's products, by the market they were asked in, and the files beside pages.
        const heard: string[] = [];
        // The folder as a host serves it, and a store the browser cannot reach until it is let through.
        await context.route('**/*', (route) => {
          const url = new URL(route.request().url());
          if (url.hostname.endsWith('myshopify.com')) {
            const sent =
              route.request().method() === 'POST'
                ? (route.request().postDataJSON() as { query: string; variables?: { country?: string } })
                : null;
            if (sent?.query.includes('GetProduct')) heard.push(`GetProduct ${sent.variables?.country ?? ''}`);
            return down
              ? route.abort('failed')
              : route.fulfill({ json: store, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' } });
          }
          if (url.pathname.endsWith('/built.json')) heard.push(`file ${url.pathname}`);
          const file = join(site, 'build', decodeURIComponent(url.pathname.replace(/^\/venue/, '').replace(/\/$/, '/index.html')));
          const there = url.pathname.startsWith('/venue/') && existsSync(file) && lstatSync(file).isFile();
          return route.fulfill({ status: there ? 200 : 404, path: there ? file : join(site, 'build/404.html') });
        });
        const page = await context.newPage();
        const market = (value: string) => context.addCookies([{ name: marketCookieName(state), value, url: 'https://harbour.example/' }]);
        const kept = async () => {
          await page.getByRole('heading', { level: 1, name: 'Deep Orange Soy Candle' }).waitFor({ timeout: 20_000 });
          // Long enough for the page and Product details to have asked again, and failed.
          await page.waitForTimeout(1500);
          expect(await page.getByRole('heading', { level: 1, name: 'Deep Orange Soy Candle' }).count()).toBe(1);
          expect(await page.locator('.shop-buy__button:not([disabled])').innerText()).toBe('Add to cart');
          expect(await page.getByText('The store could not be reached').count()).toBe(0);
          expect(await page.title()).toBe('Deep Orange Soy Candle · Harbour Lane');
        };
        // Arrived at with no market chosen, then with the site's own.
        await page.goto(`https://harbour.example${PRODUCT}`);
        await kept();
        await market('GB-EN');
        await page.goto(`https://harbour.example${PRODUCT}`);
        await kept();
        // Followed from the shop's page, whose product links lead to it: in the same page, which asks the store, then reads the file.
        await page.goto('https://harbour.example/venue/shop/');
        await page.evaluate('window.stayed = true');
        heard.length = 0;
        await page.locator('a[href$="/products/deep-orange-soy-candle/"]').first().click();
        await page.waitForURL(`**${PRODUCT}`);
        await kept();
        expect(await page.evaluate('window.stayed')).toBe(true);
        // The store, asked (and asked again, as the client does) in the buyer's market, then the file.
        const read = heard.indexOf(`file ${PRODUCT}built.json`);
        expect(read, heard.join(', ')).toBeGreaterThan(0);
        expect(new Set(heard.slice(0, read))).toEqual(new Set(['GetProduct GB']));
        // A buyer in another market is never shown the build's prices: the product's title stays above the note.
        await market('US-EN');
        await page.goto(`https://harbour.example${PRODUCT}`);
        await page.getByText('The store could not be reached. Try again in a moment.').waitFor({ timeout: 20_000 });
        expect(await page.getByRole('heading', { level: 1 }).allInnerTexts()).toEqual(['Deep Orange Soy Candle']);
        expect(await page.title()).toBe('Deep Orange Soy Candle · Harbour Lane');
        expect(await page.locator('.shop-buy__button').count()).toBe(0);
        expect(await page.locator('script[type="application/ld+json"]').allInnerTexts()).not.toContainEqual(
          expect.stringContaining('"Offer"')
        );
        // Once the store answers again, Try again shows the product, asked for in the buyer's market.
        down = false;
        heard.length = 0;
        await page.getByRole('button', { name: 'Try again' }).click();
        await page.locator('.shop-buy__button:not([disabled])').waitFor({ timeout: 20_000 });
        expect(await page.getByText('The store could not be reached').count()).toBe(0);
        expect(heard[0]).toBe('GetProduct US');
      } finally {
        await browser.close();
      }
    },
    CASE_MS
  );
});
