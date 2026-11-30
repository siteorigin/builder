/**
 * A full site's build made ready for Netlify (#2528), with no network: each function zipped as Netlify's own packager
 * (zip-it-and-ship-it 16.6.0) zips a v2 function, with its entry point, runtime bootstrap and metadata, the same bytes
 * whatever order its files come in; routed by its own `export const config`, each route as Netlify's packager writes
 * it; the Frameworks API's headers added to `_headers`; and a build it cannot publish refused before anything is sent.
 * An extracted bundle runs from its own folder, its packages found in its own node_modules.
 */
import { createHash } from 'node:crypto';
import { promises as fs, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { entryConfig, frameworksHeaders, functionSettings, loadNetlifyBootstrap, netlifyPayload, netlifyRoute, netlifyRuntime } from '../../src/main/hosting/netlify-build';
import { HostingError } from '../../src/main/hosting/provider';
import { readZipEntries } from '../../src/main/unzip';
import { BOOT, ENTRY, netlifyArtifact, SERVER } from './fixtures/netlify-build';

const sha1 = (b: Buffer | string) => createHash('sha1').update(b).digest('hex');
const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'netlify-fn-'));
  dirs.push(d);
  return d;
};

/** Every file of a ZIP, read back by its own records. */
async function unzipped(bytes: Buffer): Promise<Record<string, Buffer>> {
  const file = join(tmp(), 'fn.zip');
  await fs.writeFile(file, bytes);
  const out: Record<string, Buffer> = {};
  for (const e of await readZipEntries(file)) {
    const start = e.localOffset + 30 + bytes.readUInt16LE(e.localOffset + 26) + bytes.readUInt16LE(e.localOffset + 28);
    const body = bytes.subarray(start, start + e.compressedSize);
    out[e.path] = e.method === 8 ? inflateRawSync(body) : Buffer.from(body);
  }
  return out;
}

const refused = async (p: Promise<unknown> | (() => unknown)): Promise<HostingError> => {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    expect(e).toBeInstanceOf(HostingError);
    return e as HostingError;
  }
  throw new Error('expected a refusal');
};

describe('Netlify full site: routes', () => {
  it('writes each route as Netlify’s packager does, literal or as URLPattern’s expression', () => {
    // Each expression as urlpattern-polyfill 8.0.2 (zip-it-and-ship-it's) makes it, with the optional trailing slash.
    expect(netlifyRoute('/*')).toEqual({ pattern: '/*', expression: '^(?:\\/(.*))\\/?$' });
    expect(netlifyRoute('/.netlify/*')).toEqual({ pattern: '/.netlify/*', expression: '^\\/\\.netlify(?:\\/(.*))\\/?$' });
    expect(netlifyRoute('/a.b/c-d_e~f/*')).toEqual({ pattern: '/a.b/c-d_e~f/*', expression: '^\\/a\\.b\\/c-d_e~f(?:\\/(.*))\\/?$' });
    expect(netlifyRoute('/blog/:param1')).toEqual({ pattern: '/blog/:param1', expression: '^\\/blog(?:\\/([^\\/]+?))\\/?$' });
    expect(netlifyRoute('/x/:param1?/__data.json')).toEqual({ pattern: '/x/:param1?/__data.json', expression: '^\\/x(?:\\/([^\\/]+?))?\\/__data\\.json\\/?$' });
    expect(netlifyRoute('/')).toEqual({ pattern: '/', literal: '/' });
    expect(netlifyRoute('/__data.json')).toEqual({ pattern: '/__data.json', literal: '/__data.json' });
    // The expressions match what URLPattern matches.
    const all = new RegExp(netlifyRoute('/*').expression!);
    expect(['/', '/contact/', '/api/hello', '/a/b/c'].every((p) => all.test(p))).toBe(true);
    const own = new RegExp(netlifyRoute('/.netlify/*').expression!);
    expect(own.test('/.netlify/functions/x')).toBe(true);
    expect(own.test('/netlify/x')).toBe(false);
  });

  it('refuses a route it cannot write as Netlify would', () => {
    for (const path of ['api/*', '/foo*', '/{a}', '/(x)', '/a[bc]', '/café/*', '/a//*', `/${'a'.repeat(1024)}`])
      expect(() => netlifyRoute(path), path).toThrow(/cannot publish yet/);
  });
});

describe('Netlify full site: a function’s settings', () => {
  it('reads the config SvelteKit’s adapter exports, also after an instrumented entry’s top-level await', () => {
    expect(entryConfig('e.mjs', ENTRY)).toEqual({ name: 'SvelteKit server', generator: '@sveltejs/adapter-netlify@7.1.0', path: ['/*'], excludedPath: ['/.netlify/*'], preferStatic: true });
    const instrumented = `import "./init.js";\nimport "./instrumentation.server.js";\nconst { default: _0 } = await import("./start.mjs");\nexport { _0 as default };\n\nexport const config = ${JSON.stringify({ path: ['/*'], nodeVersion: '22' }, null, '\t')};\n`;
    expect(entryConfig('e.mjs', instrumented)).toEqual({ path: ['/*'], nodeVersion: '22' });
    // Its own config, not another export before it.
    expect(entryConfig('e.mjs', `export const other = {"path": "/x"};\n${ENTRY}`)).toMatchObject({ path: ['/*'] });
  });

  it('refuses an entry with no config, with one that is not plain JSON, or that cannot be read', () => {
    expect(() => entryConfig('fn.mjs', 'export default () => new Response("hi");')).toThrow(/fn\.mjs, with no routes/);
    expect(() => entryConfig('fn.mjs', 'export const config = { path: ROUTES };')).toThrow(/not plain JSON/);
    expect(() => entryConfig('fn.mjs', 'export const config = {')).toThrow(/could not be read/);
    expect(() => entryConfig('fn.mjs', 'export const config = [];')).toThrow(/not plain JSON/);
  });

  it('sends the name, generator, routes, excluded routes, static first, the runtime’s version and the priority Netlify gives a generated function', () => {
    expect(functionSettings('e.mjs', entryConfig('e.mjs', ENTRY), '2.24.0')).toEqual({
      runtime: 'nodejs24.x',
      config: {
        display_name: 'SvelteKit server',
        generator: '@sveltejs/adapter-netlify@7.1.0',
        routes: [{ pattern: '/*', expression: '^(?:\\/(.*))\\/?$', methods: [], prefer_static: true }],
        excluded_routes: [{ pattern: '/.netlify/*', expression: '^\\/\\.netlify(?:\\/(.*))\\/?$' }],
        build_data: { bootstrapVersion: '2.24.0', runtimeAPIVersion: 2 },
        priority: 0
      }
    });
    // Without preferStatic, the function answers before the files: said as it is.
    expect(functionSettings('e.mjs', { path: ['/api/*', '/health'], nodeVersion: '22', preferStatic: false }, '2.31.0')).toEqual({
      runtime: 'nodejs22.x',
      config: {
        routes: [
          { pattern: '/api/*', expression: '^\\/api(?:\\/(.*))\\/?$', methods: [] },
          { pattern: '/health', literal: '/health', methods: [] }
        ],
        build_data: { bootstrapVersion: '2.31.0', runtimeAPIVersion: 2 },
        priority: 0
      }
    });
  });

  it('chooses the Node.js version as zip-it-and-ship-it does', () => {
    expect(netlifyRuntime(undefined)).toBe('nodejs24.x');
    expect(netlifyRuntime('22')).toBe('nodejs22.x');
    expect(netlifyRuntime('18')).toBe('nodejs18.x');
    expect(netlifyRuntime('nodejs20.x')).toBe('nodejs20.x');
    expect(netlifyRuntime(16)).toBe('nodejs24.x');
    expect(netlifyRuntime('26')).toBe('js');
  });

  it('refuses a setting it would drop, and routes it cannot read', () => {
    expect(() => functionSettings('e.mjs', { path: '/*', schedule: '@daily' }, '2.24.0')).toThrow(/the setting schedule/);
    expect(() => functionSettings('e.mjs', { name: 'x' }, '2.24.0')).toThrow(/with no routes/);
    expect(() => functionSettings('e.mjs', { path: ['/*', 3] }, '2.24.0')).toThrow(/with no routes/);
    expect(() => functionSettings('e.mjs', { path: '/*', excludedPath: {} }, '2.24.0')).toThrow(/excluded routes/);
    expect(() => functionSettings('e.mjs', { path: '/*', preferStatic: 'true' }, '2.24.0')).toThrow(/settings could not be read/);
  });
});

describe('Netlify full site: the Frameworks API’s headers', () => {
  it('writes them as _headers rules', () => {
    const json = Buffer.from(JSON.stringify({ headers: [{ for: '/_app/immutable/*', values: { 'cache-control': 'public, immutable, max-age=31536000' } }, { for: '/a', values: { 'X-A': '1', 'X-B': '2' } }] }));
    expect(frameworksHeaders(json)).toBe('/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n/a\n  X-A: 1\n  X-B: 2\n');
    expect(frameworksHeaders(Buffer.from('{}'))).toBe('');
  });

  it('refuses settings it would drop, and a header that would break a line', () => {
    expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ redirects: [{ from: '/a', to: '/b' }] })))).toThrow(/Netlify settings for redirects/);
    expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ headers: [{ for: '/a', values: { 'X-A': 'one\n/b' } }] })))).toThrow(/headers that could not be read/);
    expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ headers: [{ for: 'a', values: {} }] })))).toThrow(/headers that could not be read/);
    // A name _headers would read as a comment, and one that is no header's.
    for (const name of ['#Debug', 'X A', '']) expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ headers: [{ for: '/a', values: { [name]: 'on' } }] }))), name).toThrow(/headers that could not be read/);
    expect(() => frameworksHeaders(Buffer.from('not json'))).toThrow(/config\.json that could not be read/);
  });
});

describe('Netlify full site: packaging', () => {
  it('zips each function with Netlify’s entry point, runtime and metadata, and adds the headers to _headers', async () => {
    const { files, functions } = await netlifyPayload(netlifyArtifact(), { bootstrap: BOOT, stopped: () => undefined });
    expect(files.map((f) => f.path).sort()).toEqual(['_headers', 'index.html']);
    expect((await files.find((f) => f.path === '_headers')!.read()).toString()).toBe('/*\n  X-Frame-Options: DENY\n/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n');
    const own = files.find((f) => f.path === '_headers')!;
    expect(own.sha1).toBe(sha1(await own.read()));
    expect(functions).toHaveLength(1);
    const [fn] = functions;
    expect(fn).toMatchObject({ name: 'sveltekit-render', runtime: 'nodejs24.x', sha256: sha256(fn!.bytes) });
    const zip = await unzipped(fn!.bytes);
    expect(Object.keys(zip).sort()).toEqual(['___netlify-bootstrap.mjs', '___netlify-entry-point.mjs', '___netlify-metadata.json', 'package.json', ...Object.keys(SERVER)].sort());
    // SvelteKit's .js files are ES modules, said where Lambda's Node.js looks.
    expect(JSON.parse(zip['package.json']!.toString())).toEqual({ type: 'module' });
    expect(zip['___netlify-entry-point.mjs']!.toString()).toBe("import * as bootstrap from './___netlify-bootstrap.mjs';export const handler = bootstrap.getLambdaHandler('./.netlify/v1/functions/sveltekit-render.mjs')");
    expect(zip['___netlify-bootstrap.mjs']).toEqual(BOOT.source);
    expect(zip['___netlify-metadata.json']!.toString()).toBe('{"bootstrap_version":"2.24.0","version":1}');
    for (const [path, content] of Object.entries(SERVER)) expect(zip[path]!.toString()).toBe(content);
  });

  it('makes the same bundle, byte for byte, whatever order the files come in', async () => {
    const a = await netlifyPayload(netlifyArtifact(), { bootstrap: BOOT, stopped: () => undefined });
    const reversed = Object.fromEntries(Object.entries(SERVER).reverse());
    const b = await netlifyPayload(netlifyArtifact({ server: reversed }), { bootstrap: BOOT, stopped: () => undefined });
    expect(b.functions[0]!.bytes).toEqual(a.functions[0]!.bytes);
    // Two functions, each with its own entry point and settings.
    const two = await netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'fn/api.mjs': ENTRY.replace('"/*"', '"/api/*"') }, entries: ['.netlify/v1/functions/sveltekit-render.mjs', 'fn/api.mjs'] }), { bootstrap: BOOT, stopped: () => undefined });
    expect(two.functions.map((f) => [f.name, f.config.routes[0]!.pattern])).toEqual([['sveltekit-render', '/*'], ['api', '/api/*']]);
    expect((await unzipped(two.functions[1]!.bytes))['___netlify-entry-point.mjs']!.toString()).toMatch(/getLambdaHandler\('\.\/fn\/api\.mjs'\)$/);
  });

  it('writes a new _headers when the site has none, and leaves the files alone when there are no headers', async () => {
    const plain = await netlifyPayload(netlifyArtifact({ assets: { 'index.html': 'x' } }), { bootstrap: BOOT, stopped: () => undefined });
    expect((await plain.files.find((f) => f.path === '_headers')!.read()).toString()).toBe('/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n');
    const none = netlifyArtifact({ config: {} });
    expect((await netlifyPayload(none, { bootstrap: BOOT, stopped: () => undefined })).files).toEqual(none.assets.files);
    const empty = netlifyArtifact({ config: { 'config.json': '{"headers":[]}' } });
    expect((await netlifyPayload(empty, { bootstrap: BOOT, stopped: () => undefined })).files).toEqual(empty.assets.files);
    // A _headers that ends its last line gets no blank line before the added rules.
    const ended = await netlifyPayload(netlifyArtifact({ assets: { _headers: '/*\n  X-A: 1\n' } }), { bootstrap: BOOT, stopped: () => undefined });
    expect((await ended.files[0]!.read()).toString()).toBe('/*\n  X-A: 1\n/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n');
    // The build's own package.json is the bundle's.
    const own = await netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'package.json': '{"type":"module","name":"site"}' } }), { bootstrap: BOOT, stopped: () => undefined });
    expect((await unzipped(own.functions[0]!.bytes))['package.json']!.toString()).toBe('{"type":"module","name":"site"}');
    // One that leaves them CommonJS would load nothing on Lambda.
    for (const pkg of ['{"name":"site"}', '{"type":"commonjs"}', 'not json'])
      expect((await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'package.json': pkg } }), { bootstrap: BOOT, stopped: () => undefined }))).message, pkg).toMatch(/does not make its server code ES modules/);
  });

  it('runs from its own folder once extracted, finding its packages in its own node_modules', async () => {
    const { functions } = await netlifyPayload(netlifyArtifact(), { bootstrap: BOOT, stopped: () => undefined });
    const dir = tmp();
    for (const [path, bytes] of Object.entries(await unzipped(functions[0]!.bytes))) {
      await fs.mkdir(dirname(join(dir, path)), { recursive: true });
      await fs.writeFile(join(dir, path), bytes);
    }
    const entry = (await import(pathToFileURL(join(dir, '___netlify-entry-point.mjs')).href)) as { handler: () => Promise<string> };
    expect(await entry.handler()).toBe('./.netlify/v1/functions/sveltekit-render.mjs');
    const fn = (await import(pathToFileURL(join(dir, '.netlify/v1/functions/sveltekit-render.mjs')).href)) as { default: (r: Request) => Response };
    expect(await fn.default(new Request('https://bookshop.netlify.app/api/hello')).text()).toMatch(/ from \/api\/hello$/);
  });

  it('refuses before reading on what it cannot publish', async () => {
    const opts = { bootstrap: BOOT, stopped: () => undefined };
    expect((await refused(netlifyPayload(netlifyArtifact({ config: { 'config.json': '{}', 'routes.json': '{}' } }), opts))).message).toMatch(/routes\.json beside its config\.json/);
    expect((await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, '___netlify-entry-point.mjs': 'x' } }), opts))).message).toMatch(/a name Netlify keeps for itself/);
    expect((await refused(netlifyPayload(netlifyArtifact({ entries: ['.netlify/v1/serverless.js'] }), opts))).message).toMatch(/serverless\.js, with no routes/);
    expect((await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'fn/my fn.mjs': ENTRY }, entries: ['fn/my fn.mjs'] }), opts))).message).toMatch(/Netlify cannot name/);
    expect((await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'b/sveltekit-render.mjs': ENTRY }, entries: ['.netlify/v1/functions/sveltekit-render.mjs', 'b/sveltekit-render.mjs'] }), opts))).message).toMatch(/two functions named sveltekit-render/);
  });

  it('stops between files when it is called off', async () => {
    let asked = 0;
    const err = await refused(
      netlifyPayload(netlifyArtifact(), {
        bootstrap: BOOT,
        stopped: () => {
          if (++asked > 3) throw new HostingError('cancelled', 'Called off.');
        }
      })
    );
    expect(err.code).toBe('cancelled');
  });
});

describe('Netlify full site: the runtime the app ships', () => {
  it('is @netlify/serverless-functions-api 2.24.0, the one zip-it-and-ship-it 16.6.0 puts in each function', async () => {
    const boot = await loadNetlifyBootstrap();
    expect(boot.version).toBe('2.24.0');
    expect(boot.source.toString('utf8')).toMatch(/getLambdaHandler/);
    expect(await loadNetlifyBootstrap()).toBe(boot);
  });
});
