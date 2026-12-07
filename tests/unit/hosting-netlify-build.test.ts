/**
 * A full site's build made ready for Netlify (#2528), with no network: each function zipped as Netlify's own packager
 * (zip-it-and-ship-it 16.6.0) zips a v2 function, with its entry point, runtime bootstrap and metadata, the same bytes
 * whatever order its files come in; routed by its own `export const config`, each route as Netlify's packager writes
 * it; the Frameworks API's headers added to `_headers`; and a build it cannot publish refused before anything is sent.
 * An extracted bundle runs from its own folder, with nothing outside it; one with an import that has nowhere to land in it
 * (the adapter's own server code, which imports SvelteKit by name, #2992) is refused before anything is sent.
 */
import { createHash } from 'node:crypto';
import { promises as fs, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import {
  entryConfig,
  frameworksHeaders,
  functionSettings,
  loadNetlifyBootstrap,
  moduleLoads,
  netlifyPayload,
  scanHere,
  type ModuleScanner,
  netlifyRoute,
  netlifyRuntime
} from '../../src/main/hosting/netlify-build';
import { scanModule } from '../../src/main/hosting/module-loads';
import { HostingError } from '../../src/main/hosting/provider';
import { readZipEntries } from '../../src/main/unzip';
import { ADAPTER_SERVER, BOOT, ENTRY, FUNCTION, netlifyArtifact, SERVER } from './fixtures/netlify-build';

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
    expect(netlifyRoute('/x/:param1?/__data.json')).toEqual({
      pattern: '/x/:param1?/__data.json',
      expression: '^\\/x(?:\\/([^\\/]+?))?\\/__data\\.json\\/?$'
    });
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
    expect(entryConfig('e.mjs', ENTRY)).toEqual({
      name: 'SvelteKit server',
      generator: '@sveltejs/adapter-netlify@7.1.0',
      path: ['/*'],
      excludedPath: ['/.netlify/*'],
      preferStatic: true
    });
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
    const json = Buffer.from(
      JSON.stringify({
        headers: [
          { for: '/_app/immutable/*', values: { 'cache-control': 'public, immutable, max-age=31536000' } },
          { for: '/a', values: { 'X-A': '1', 'X-B': '2' } }
        ]
      })
    );
    expect(frameworksHeaders(json)).toBe(
      '/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n/a\n  X-A: 1\n  X-B: 2\n'
    );
    expect(frameworksHeaders(Buffer.from('{}'))).toBe('');
  });

  it('refuses settings it would drop, and a header that would break a line', () => {
    expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ redirects: [{ from: '/a', to: '/b' }] })))).toThrow(
      /Netlify settings for redirects/
    );
    expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ headers: [{ for: '/a', values: { 'X-A': 'one\n/b' } }] })))).toThrow(
      /headers that could not be read/
    );
    expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ headers: [{ for: 'a', values: {} }] })))).toThrow(
      /headers that could not be read/
    );
    // A name _headers would read as a comment, and one that is no header's.
    for (const name of ['#Debug', 'X A', ''])
      expect(() => frameworksHeaders(Buffer.from(JSON.stringify({ headers: [{ for: '/a', values: { [name]: 'on' } }] }))), name).toThrow(
        /headers that could not be read/
      );
    expect(() => frameworksHeaders(Buffer.from('not json'))).toThrow(/config\.json that could not be read/);
  });
});

describe('Netlify full site: packaging', () => {
  it('zips each function with Netlify’s entry point, runtime and metadata, and adds the headers to _headers', async () => {
    const { files, functions } = await netlifyPayload(netlifyArtifact(), { bootstrap: BOOT, stopped: () => undefined });
    expect(files.map((f) => f.path).sort()).toEqual(['_headers', 'index.html']);
    expect((await files.find((f) => f.path === '_headers')!.read()).toString()).toBe(
      '/*\n  X-Frame-Options: DENY\n/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n'
    );
    const own = files.find((f) => f.path === '_headers')!;
    expect(own.sha1).toBe(sha1(await own.read()));
    expect(functions).toHaveLength(1);
    const [fn] = functions;
    expect(fn).toMatchObject({ name: 'sveltekit-render', runtime: 'nodejs24.x', sha256: sha256(fn!.bytes) });
    const zip = await unzipped(fn!.bytes);
    expect(Object.keys(zip).sort()).toEqual(
      ['___netlify-bootstrap.mjs', '___netlify-entry-point.mjs', '___netlify-metadata.json', 'package.json', ...Object.keys(SERVER)].sort()
    );
    // SvelteKit's .js files are ES modules, said where Lambda's Node.js looks.
    expect(JSON.parse(zip['package.json']!.toString())).toEqual({ type: 'module' });
    expect(zip['___netlify-entry-point.mjs']!.toString()).toBe(
      "import * as bootstrap from './___netlify-bootstrap.mjs';export const handler = bootstrap.getLambdaHandler('./functions/sveltekit-render.mjs')"
    );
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
    const two = await netlifyPayload(
      netlifyArtifact({ server: { ...SERVER, 'fn/api.mjs': ENTRY.replace('"/*"', '"/api/*"') }, entries: [FUNCTION, 'fn/api.mjs'] }),
      { bootstrap: BOOT, stopped: () => undefined }
    );
    expect(two.functions.map((f) => [f.name, f.config.routes[0]!.pattern])).toEqual([
      ['sveltekit-render', '/*'],
      ['api', '/api/*']
    ]);
    expect((await unzipped(two.functions[1]!.bytes))['___netlify-entry-point.mjs']!.toString()).toMatch(
      /getLambdaHandler\('\.\/fn\/api\.mjs'\)$/
    );
  });

  it('writes a new _headers when the site has none, and leaves the files alone when there are no headers', async () => {
    const plain = await netlifyPayload(netlifyArtifact({ assets: { 'index.html': 'x' } }), { bootstrap: BOOT, stopped: () => undefined });
    expect((await plain.files.find((f) => f.path === '_headers')!.read()).toString()).toBe(
      '/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n'
    );
    const none = netlifyArtifact({ config: {} });
    expect((await netlifyPayload(none, { bootstrap: BOOT, stopped: () => undefined })).files).toEqual(none.assets.files);
    const empty = netlifyArtifact({ config: { 'config.json': '{"headers":[]}' } });
    expect((await netlifyPayload(empty, { bootstrap: BOOT, stopped: () => undefined })).files).toEqual(empty.assets.files);
    // A _headers that ends its last line gets no blank line before the added rules.
    const ended = await netlifyPayload(netlifyArtifact({ assets: { _headers: '/*\n  X-A: 1\n' } }), {
      bootstrap: BOOT,
      stopped: () => undefined
    });
    expect((await ended.files[0]!.read()).toString()).toBe(
      '/*\n  X-A: 1\n/_app/immutable/*\n  cache-control: public, immutable, max-age=31536000\n'
    );
    // The build's own package.json is the bundle's.
    const own = await netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'package.json': '{"type":"module","name":"site"}' } }), {
      bootstrap: BOOT,
      stopped: () => undefined
    });
    expect((await unzipped(own.functions[0]!.bytes))['package.json']!.toString()).toBe('{"type":"module","name":"site"}');
    // One that leaves them CommonJS would load nothing on Lambda.
    for (const pkg of ['{"name":"site"}', '{"type":"commonjs"}', 'not json'])
      expect(
        (
          await refused(
            netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'package.json': pkg } }), { bootstrap: BOOT, stopped: () => undefined })
          )
        ).message,
        pkg
      ).toMatch(/does not make its server code ES modules/);
  });

  it('runs from its own folder once extracted, with nothing outside it', async () => {
    const twice = netlifyArtifact({
      server: { ...SERVER, 'functions/second.mjs': SERVER[FUNCTION] },
      entries: [FUNCTION, 'functions/second.mjs']
    });
    const { functions } = await netlifyPayload(twice, { bootstrap: BOOT, stopped: () => undefined });
    const dir = tmp();
    for (const [path, bytes] of Object.entries(await unzipped(functions[0]!.bytes))) {
      await fs.mkdir(dirname(join(dir, path)), { recursive: true });
      await fs.writeFile(join(dir, path), bytes);
    }
    const entry = (await import(pathToFileURL(join(dir, '___netlify-entry-point.mjs')).href)) as { handler: () => Promise<string> };
    expect(await entry.handler()).toBe('./functions/sveltekit-render.mjs');
    const fn = (await import(pathToFileURL(join(dir, FUNCTION)).href)) as { default: (r: Request) => Response };
    expect(await fn.default(new Request('https://bookshop.netlify.app/api/hello')).text()).toMatch(/ from \/api\/hello$/);
  });

  it('refuses before reading on what it cannot publish', async () => {
    const opts = { bootstrap: BOOT, stopped: () => undefined };
    expect(
      (await refused(netlifyPayload(netlifyArtifact({ config: { 'config.json': '{}', 'routes.json': '{}' } }), opts))).message
    ).toMatch(/routes\.json beside its config\.json/);
    expect(
      (await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, '___netlify-entry-point.mjs': 'x' } }), opts))).message
    ).toMatch(/a name Netlify keeps for itself/);
    expect((await refused(netlifyPayload(netlifyArtifact({ entries: ['bundle/sveltekit-render.mjs'] }), opts))).message).toMatch(
      /bundle\/sveltekit-render\.mjs, with no routes/
    );
    expect(
      (await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, 'fn/my fn.mjs': ENTRY }, entries: ['fn/my fn.mjs'] }), opts)))
        .message
    ).toMatch(/Netlify cannot name/);
    expect(
      (
        await refused(
          netlifyPayload(
            netlifyArtifact({ server: { ...SERVER, 'b/sveltekit-render.mjs': ENTRY }, entries: [FUNCTION, 'b/sveltekit-render.mjs'] }),
            opts
          )
        )
      ).message
    ).toMatch(/two functions named sveltekit-render/);
  });

  it('refuses the adapter’s own server code, which imports SvelteKit by name from no node_modules (#2992)', async () => {
    const reads: string[] = [];
    const artifact = netlifyArtifact({ server: ADAPTER_SERVER });
    const err = await refused(netlifyPayload(artifact, { bootstrap: BOOT, stopped: () => reads.push('asked') }));
    expect(err.code).toBe('failed');
    expect(err.message).toBe(
      'The website’s server code for Netlify imports the package @sveltejs/kit/node (in serverless.js), which its function does not hold, so it would fail on Netlify and nothing was published. The project’s vite.config.js must bundle its server code for Netlify, as a new project’s does.'
    );
    // A package held in the bundle's own node_modules is still no import Lambda's Node.js resolves by this check's
    // reading: the bundle is to have none left.
    const held = { ...ADAPTER_SERVER, 'node_modules/@sveltejs/kit/package.json': '{"name":"@sveltejs/kit"}' };
    expect(
      (await refused(netlifyPayload(netlifyArtifact({ server: held }), { bootstrap: BOOT, stopped: () => undefined }))).message
    ).toMatch(/imports the package @sveltejs\/kit\/node \(in serverless\.js\)/);
  });

  it('follows every import from each function, the lazy ones too, and refuses the first with nowhere to land', async () => {
    const opts = { bootstrap: BOOT, stopped: () => undefined };
    const chunk = 'bundle/chunks/answer-a1b2.js';
    const withChunk = (code: string, more: Record<string, string> = {}) =>
      netlifyArtifact({ server: { ...SERVER, [chunk]: `${code}\nexport const answer = () => 'x';\n`, ...more } });
    // A package the module imports as it starts, directly or as a re-export, and through a module loaded lazily.
    expect((await refused(netlifyPayload(withChunk("import { uneval } from 'devalue';"), opts))).message).toMatch(
      /imports the package devalue \(in bundle\/chunks\/answer-a1b2\.js\)/
    );
    expect((await refused(netlifyPayload(withChunk("export * from 'esm-env';"), opts))).message).toMatch(/imports the package esm-env /);
    expect(
      (
        await refused(
          netlifyPayload(
            withChunk('export const later = () => import(`./lazy.js`);', { 'bundle/chunks/lazy.js': "import 'svelte/server';\n" }),
            opts
          )
        )
      ).message
    ).toMatch(/imports the package svelte\/server \(in bundle\/chunks\/lazy\.js\)/);
    // No module of Node.js's by that name, and no file it names.
    expect((await refused(netlifyPayload(withChunk("import 'node:nonesuch';"), opts))).message).toMatch(
      /imports node:nonesuch \(in bundle\/chunks\/answer-a1b2\.js\), which is nowhere in what is sent to Netlify/
    );
    expect((await refused(netlifyPayload(withChunk("import '/var/task/x.js';"), opts))).message).toMatch(
      /imports \/var\/task\/x\.js \(in bundle\/chunks\/answer-a1b2\.js\), which is nowhere in what is sent to Netlify/
    );
    // A file of the build it does not have, or one outside it however it is spelled.
    expect((await refused(netlifyPayload(withChunk("import './gone.js';"), opts))).message).toMatch(
      /imports \.\/gone\.js \(in bundle\/chunks\/answer-a1b2\.js\), a file its build does not have/
    );
    expect((await refused(netlifyPayload(withChunk("export const later = () => import('./gone.js');"), opts))).message).toMatch(
      /imports \.\/gone\.js /
    );
    // Out by a folder's name and back in, or with a slash Node.js refuses encoded.
    for (const out of [
      '../../../outside.js',
      './%2e%2e/%2e%2e/%2e%2e/x.js',
      '../../../bundle/x.js',
      '../../../other/root/x.js',
      './%2e%2e%2Fdata.json'
    ])
      expect(
        (
          await refused(
            netlifyPayload(withChunk(`import '${out}';`, { 'x.js': '', 'bundle/x.js': '', 'bundle/chunks/data.json': '{}' }), opts)
          )
        ).message,
        out
      ).toMatch(/a file its build does not have/);
    // Nor a URL or a module of Node.js's that is not there, even later.
    for (const later of ['node:nonesuch', 'file:///var/task/x.js'])
      expect((await refused(netlifyPayload(withChunk(`export const later = () => import('${later}');`), opts))).message, later).toMatch(
        /which is nowhere in what is sent to Netlify/
      );
    // Every function is followed, not only the first.
    const second = {
      'fn/api.mjs': 'export { default } from \'../bundle/api.mjs\';\nexport const config = { "path": "/api/*" };\n',
      'bundle/api.mjs': "import 'cookie';\nexport default () => new Response('');\n"
    };
    for (const entries of [
      [FUNCTION, 'fn/api.mjs'],
      ['fn/api.mjs', FUNCTION]
    ])
      expect((await refused(netlifyPayload(netlifyArtifact({ server: { ...SERVER, ...second }, entries }), opts))).message).toMatch(
        /imports the package cookie \(in bundle\/api\.mjs\)/
      );
    // Node.js's own modules, either spelling; a data: URL; a file named as a URL names it, with a query; the bundle's
    // package.json, as zipped; a file that is no module, which need only be there; a package loaded only later, which
    // fails or is done without as it is in the preview; a computed import, which cannot be followed; modules that load
    // each other; and a module nothing loads, which never runs.
    const fine = withChunk(
      [
        "import fs from 'fs';",
        "import data from './data.json' with { type: 'json' };",
        "import pkg from '../../package.json' with { type: 'json' };",
        "import './space%20name.js?v=1#h';",
        "import { back } from './cycle.js';",
        "import 'data:text/javascript,export default 1';",
        "import 'DATA:text/javascript,export default 2';",
        "import { answer as again } from './/answer-a1b2.js';",
        "import './answer-a1b2.js?next=%2Fhome#%5C';",
        "import './discard%2Fme/../answer-a1b2.js';",
        "import root from '../..//package.json' with { type: 'json' };",
        'export const later = (name) => import(name);',
        "export const optional = () => import('@opentelemetry/api').catch(() => null);",
        "export const c = () => import('node:crypto');"
      ].join('\n'),
      {
        'bundle/chunks/data.json': '{}',
        'bundle/chunks/space name.js': '',
        'bundle/chunks/cycle.js': "import { answer } from './answer-a1b2.js';\nexport const back = answer;\n",
        'server/index.js': "import '@sveltejs/kit';\n"
      }
    );
    expect((await netlifyPayload(fine, opts)).functions).toHaveLength(1);
    expect((await refused(netlifyPayload(withChunk("import './data.json' with { type: 'json' };"), opts))).message).toMatch(
      /imports \.\/data\.json /
    );
  });

  it('reads what each module loads by its syntax, never its comments or strings', () => {
    const loads = moduleLoads(
      'a.js',
      "/** @import { Span } from '@opentelemetry/api' */\nconst s = \"import('x')\";\nimport a from './a.js';\nexport { b } from './b.js';\nexport * as c from './c.js';\nawait import('./d.js');\nimport(`./e${s}.js`);\nimport(`./\\x66.js`);\n"
    );
    expect(loads.sort((x, y) => (x.spec < y.spec ? -1 : 1))).toEqual([
      { spec: './a.js', dynamic: false },
      { spec: './b.js', dynamic: false },
      { spec: './c.js', dynamic: false },
      { spec: './d.js', dynamic: true },
      { spec: './f.js', dynamic: true }
    ]);
    expect(() => moduleLoads('bad.js', 'import {')).toThrow(/has server code, bad\.js, that could not be read/);
    // A chunk with more statements than a call takes arguments.
    expect(moduleLoads('big.js', `import './a.js';\n${'x;\n'.repeat(200_000)}`)).toEqual([{ spec: './a.js', dynamic: false }]);
  });

  it('names a module’s loads in the order its publish has always met them', () => {
    // The last statement's first, and within one, the last found first: the first that cannot land is the one named.
    expect(
      moduleLoads(
        'order.js',
        "'use strict';\nimport 'first';\n[import('left'), import('right')];\nexport * from 'mid';\nfunction f() { return import(`inner`); }\nimport 'last';\n"
      )
    ).toEqual([
      { spec: 'last', dynamic: false },
      { spec: 'inner', dynamic: true },
      { spec: 'mid', dynamic: false },
      { spec: 'right', dynamic: true },
      { spec: 'left', dynamic: true },
      { spec: 'first', dynamic: false }
    ]);
    // An array's holes are passed over, never taken for what it loads.
    expect(moduleLoads('holes.js', "export default [, , import('./a.js'), , ...[, import('./b.js')]];")).toEqual([
      { spec: './b.js', dynamic: true },
      { spec: './a.js', dynamic: true }
    ]);
    // Read a statement at a time, a module is still read to its end: an export of nothing is found there.
    expect(() => moduleLoads('late.js', "import './a.js';\nexport { nowhere };\n")).toThrow(
      /has server code, late\.js, that could not be read/
    );
  });

  it('holds a read to a number of nodes in each statement, not in the module', () => {
    // `import './a.js';` makes two nodes, the declaration and its source; `x;` two as well.
    const many = `import './a.js';\n${'x;\n'.repeat(1000)}`;
    expect(scanModule(many, 2)).toEqual({ loads: [{ spec: './a.js', dynamic: false }] });
    expect(scanModule("import './a.js';", 1)).toEqual({ tooLarge: true });
    // One statement of many nodes (an export, its array and a thousand values) is too large, wherever it is.
    const table = `import './a.js';\nexport default [${'0,'.repeat(1000)}];\n`;
    expect(scanModule(table, 1001)).toEqual({ tooLarge: true });
    expect(scanModule(table, 1002)).toEqual({ loads: [{ spec: './a.js', dynamic: false }] });
    expect(scanModule('import {', 1001)).toEqual({ unreadable: true });
    // Read with no hold, after one stopped short, it is read as ever.
    expect(scanModule(table)).toEqual({ loads: [{ spec: './a.js', dynamic: false }] });
    expect(moduleLoads('table.js', table)).toEqual([{ spec: './a.js', dynamic: false }]);
  });

  it('reads each module with the scanner it is given, the call’s own signal with it', async () => {
    const controller = new AbortController();
    const scanned: string[] = [];
    const scanModule: ModuleScanner = async (bytes, signal) => {
      expect(signal).toBe(controller.signal);
      scanned.push(bytes.toString('utf8').slice(0, 20));
      return scanHere(bytes, signal);
    };
    const twice = netlifyArtifact({
      server: { ...SERVER, 'functions/second.mjs': SERVER[FUNCTION] },
      entries: [FUNCTION, 'functions/second.mjs']
    });
    const { functions } = await netlifyPayload(twice, {
      bootstrap: BOOT,
      stopped: () => undefined,
      signal: controller.signal,
      scanModule
    });
    expect(functions).toHaveLength(2);
    // Each function's module, and the bundle and its chunk they share, each once.
    expect(scanned).toHaveLength(4);
  });

  it('asks whether it is called off as each module’s read comes back, before reading what it found', async () => {
    let off = false;
    // Called off while the module was being read, which then found an import that would stop the publish.
    const scanModule: ModuleScanner = async () => {
      off = true;
      return [{ spec: 'left-pad', dynamic: false }];
    };
    const stopped = () => {
      if (off) throw new HostingError('cancelled', 'Called off.');
    };
    expect((await refused(netlifyPayload(netlifyArtifact(), { bootstrap: BOOT, stopped, scanModule }))).code).toBe('cancelled');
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
