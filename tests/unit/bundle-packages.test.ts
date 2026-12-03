/**
 * A Node.js server's build that holds the packages its server code imports (#3338, runtime/bundle-packages.ts), as a
 * full site for a web server is built: by the build worker itself, with the real Vite, in a project whose vite.config.js
 * leaves its `dependencies` out of the server code just as adapter-node does (@sveltejs/adapter-server, bundleRuntime).
 * What it builds is started in a folder of its own with no node_modules anywhere above it. The same build with
 * SvelteKit and adapter-node themselves is in starter-host-build.test.ts.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { explainBuildFailure } from '../../src/main/export';
import { UNBUNDLED_PACKAGE, type BuildErrorInfo } from '../../src/runtime/build-diagnostics';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-bundle-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

type Package = { files: Record<string, string>; pkg?: Record<string, unknown> };
const cjs = (code: string, more: Record<string, string> = {}, pkg: Record<string, unknown> = {}): Package => ({ files: { 'index.js': code, ...more }, pkg: { main: 'index.js', ...pkg } });
const esm = (code: string, more: Record<string, string> = {}, pkg: Record<string, unknown> = {}): Package => ({ files: { 'index.js': code, ...more }, pkg: { type: 'module', exports: './index.js', ...pkg } });

/** A project whose endpoint (src/server.js, `answer`) imports `packages`; `dependencies`: which of them it lists. */
function project(packages: Record<string, Package>, answer: string, dependencies = Object.keys(packages)): string {
  const root = temp('project');
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put('package.json', JSON.stringify({ name: 'site', type: 'module', dependencies: Object.fromEntries(dependencies.map((d) => [d, '1.0.0'])) }));
  for (const [name, { files, pkg }] of Object.entries(packages)) {
    put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', ...pkg }));
    for (const [rel, text] of Object.entries(files)) put(`node_modules/${name}/${rel}`, text);
  }
  symlinkSync(join(__dirname, '../../node_modules/vite'), join(root, 'node_modules/vite'), 'junction');
  put('src/server.js', answer);
  put('src/index.js', `import { createServer } from 'node:http';\nimport { answer } from './server.js';\ncreateServer(async (req, res) => {\n\tres.end(JSON.stringify(await answer(req)));\n}).listen(0, '127.0.0.1', function () {\n\tconsole.log(this.address().port);\n});\n`);
  // As adapter-node's own plugin sets it: every package bundled, but those the project lists.
  put(
    'vite.config.js',
    `import { readFileSync } from 'node:fs';
export default {
	logLevel: 'silent',
	builder: { buildApp: (builder) => builder.build(builder.environments.ssr) },
	build: { ssr: true, outDir: 'build', rolldownOptions: { input: 'src/index.js' } },
	plugins: [{ name: 'adapter', apply: 'build', config: () => ({ ssr: { external: Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies), noExternal: true } }) }]
};
`
  );
  return root;
}

/** What the build worker says of a build of `root`, asked as the main process asks it. */
async function build(root: string, bundlePackages = true): Promise<{ ok: boolean; error?: string; failure?: BuildErrorInfo; logs: string[] }> {
  vi.resetModules();
  let deliver: (ev: { data: unknown }) => void = () => undefined;
  const cwd = process.cwd();
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  const listeners = { uncaughtException: process.listeners('uncaughtException'), unhandledRejection: process.listeners('unhandledRejection') };
  try {
    return await new Promise((resolve, reject) => {
      Object.defineProperty(process, 'parentPort', {
        configurable: true,
        value: { on: (_e: string, cb: typeof deliver) => (deliver = cb), postMessage: (m: { type: string; ok: boolean; logs: string[] }) => m.type === 'built' && resolve(m) }
      });
      import('../../src/runtime/worker').then(() => deliver({ data: { type: 'build', dir: root, ...(bundlePackages ? { bundlePackages: true } : {}) } }), reject);
    });
  } finally {
    process.chdir(cwd);
    delete (process as { parentPort?: unknown }).parentPort;
    for (const event of ['uncaughtException', 'unhandledRejection'] as const) for (const l of process.listeners(event as 'uncaughtException')) if (!(listeners[event] as unknown[]).includes(l)) process.off(event, l);
  }
}

/** The built server's answer, started in a folder where nothing is installed, or what it said as it stopped. */
async function answered(root: string): Promise<unknown> {
  const dir = temp('host');
  cpSync(join(root, 'build'), dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (let d = dir; d !== dirname(d); d = dirname(d)) expect(existsSync(join(d, 'node_modules')), d).toBe(false);
  const entry = readdirSync(dir).find((f) => /^index\.m?js$/.test(f))!;
  const child = spawn(process.execPath, [entry], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot } });
  try {
    let said = '';
    child.stderr.on('data', (d) => (said += d));
    const port = await new Promise<string | null>((done) => {
      child.stdout.once('data', (d) => done(String(d).trim()));
      child.once('close', () => done(null));
    });
    return port ? await (await fetch(`http://127.0.0.1:${port}/`)).json() : said;
  } finally {
    child.kill();
  }
}

/** Why the build of a project whose endpoint loads the package `p` is refused, as the author reads it. */
async function refused(packages: Record<string, Package>, answer = `import * as p from 'p';\nexport const answer = () => Object.keys(p);\n`): Promise<string> {
  const root = project(packages, answer);
  const r = await build(root);
  expect(r.ok).toBe(false);
  expect(r.failure?.code).toBe(UNBUNDLED_PACKAGE);
  // Nothing is left for a publish to upload.
  expect(existsSync(join(root, 'build'))).toBe(false);
  return explainBuildFailure(createStarterState('business', 'Harbour Lane', false), r).message;
}
const serves = async (packages: Record<string, Package>, answer: string) => {
  const root = project(packages, answer);
  const r = await build(root);
  expect(r.ok, r.error).toBe(true);
  return answered(root);
};

describe('a Node.js server built to hold its packages', { timeout: 60_000 }, () => {
  const greeter: Record<string, Package> = {
    greeter: cjs(`const { join } = require('path');\nconst words = require('words');\nmodule.exports = (name) => words.hello + ' ' + join('a', name);\n`),
    words: cjs(`exports.hello = require('./words.json').hello;\n`, { 'words.json': '{"hello":"Hello"}' }),
    lazy: esm(`export const late = () => import('./late.js').then((m) => m.default);\n`, { 'late.js': 'export default 42;\n' })
  };
  const answer = `import greet from 'greeter';\nimport { late } from 'lazy';\nexport const answer = async () => ({ said: greet('pier'), late: await late() });\n`;

  it('starts and answers with nothing installed, where the same server built for npm ci cannot start', async () => {
    const root = project(greeter, answer, ['greeter', 'lazy']);
    expect(await build(root)).toMatchObject({ ok: true });
    expect(await answered(root)).toEqual({ said: `Hello ${join('a', 'pier')}`, late: 42 });
    rmSync(join(root, 'build'), { recursive: true });
    // Export's own build (no bundlePackages) still leaves them for the host's install.
    expect(await build(root, false)).toMatchObject({ ok: true });
    expect(await answered(root)).toContain('ERR_MODULE_NOT_FOUND');
  });

  it('refuses a native addon by name, however the package finds it', async () => {
    const bytes = { 'addon.node': '\u007fELF\u0000' };
    const said = await refused({ p: cjs(`module.exports = require('./addon.node');\n`, bytes) });
    expect(said).toContain('“p” is, or needs, a native addon');
    expect(said).toContain('nothing was published');
    expect(await refused({ p: cjs(`module.exports = require('./build/Release/addon');\n`, { 'build/Release/addon.node': 'x' }) })).toContain('“p” is, or needs, a native addon');
    // bcrypt's way, better-sqlite3's, and sharp's, whose own catch doesn't make up for the addon.
    expect(await refused({ p: cjs(`module.exports = require('node-gyp-build')(__dirname);\n`), 'node-gyp-build': cjs(`module.exports = (dir) => require(dir);\n`) })).toContain('“p” is, or needs, a native addon');
    expect(await refused({ p: cjs('let a;\nfor (const path of [`@img/p-${process.platform}/p.node`]) {\n\ttry {\n\t\ta = require(path);\n\t} catch (e) {}\n}\nmodule.exports = a;\n') })).toContain('“p” is, or needs, a native addon');
  });

  it('names a package that reads its own files or chooses its modules as it runs, and the one it is in', async () => {
    expect(await refused({ p: cjs(`const fs = require('fs');\nexports.read = () => fs.readFileSync(__dirname + '/data.txt', 'utf8');\n`, { 'data.txt': 'x' }) })).toContain('“p” reads files from its own folder');
    expect(await refused({ p: esm(`import { readFileSync } from 'node:fs';\nconst at = new URL('./data.txt', import.meta.url);\nexport const read = () => readFileSync(at, 'utf8');\n`) })).toContain('“p” reads files from its own folder');
    expect(await refused({ p: cjs(`module.exports = require('@scope/inner');\n`), '@scope/inner': cjs(`exports.locale = (n) => require('./locales/' + n + '.js');\n`) })).toContain('“@scope/inner” chooses which modules to load');
    expect(await refused({ p: esm(`import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nexport const other = () => require('./data.json');\n`) })).toContain('“p” chooses which modules to load');
  });

  it('lets through a package that only asks where it is, or goes on without what it looks for', async () => {
    const packages: Record<string, Package> = {
      // undici's way, and a module run as a script.
      stack: cjs(`const file = typeof __filename !== 'undefined' ? __filename : undefined;\nexports.file = typeof file;\n`),
      main: esm(`import { dirname } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nimport { createRequire } from 'node:module';\nconst __filename = fileURLToPath(import.meta.url);\nconst __dirname = dirname(__filename);\nconst require = createRequire(import.meta.url);\nexport const main = fileURLToPath(import.meta.url) === '/nowhere.js';\nexport const sep = require('path').sep.length;\n`),
      tries: cjs(`let data = 'none';\ntry {\n\tdata = require('fs').readFileSync(__dirname + '/data.txt', 'utf8');\n} catch {}\nexports.data = data;\n`)
    };
    expect(await serves(packages, `import { file } from 'stack';\nimport { main, sep } from 'main';\nimport { data } from 'tries';\nexport const answer = () => ({ file, main, sep, data });\n`)).toEqual({ file: 'undefined', main: false, sep: 1, data: 'none' });
  });

  it('keeps what a package does without when it isn’t installed, by the code it checks for', async () => {
    const optional = { peerDependencies: { 'p-native': '*' }, peerDependenciesMeta: { 'p-native': { optional: true } } };
    const packages: Record<string, Package> = {
      // ws's way (a dependency it never lists), and pg's: its wrapper throws, and what loads that reads the code.
      ws: cjs(`let fast = false;\ntry {\n\trequire('bufferutil');\n\tfast = true;\n} catch (e) {}\nexports.fast = fast;\n`),
      pg: cjs(`let native = 'native';\ntry {\n\trequire('./native');\n} catch (err) {\n\tif (err.code !== 'MODULE_NOT_FOUND') throw err;\n\tnative = null;\n}\nexports.native = native;\n`, { 'native.js': `module.exports = require('p-native');\n` }, optional)
    };
    expect(await serves(packages, `import ws from 'ws';\nimport pg from 'pg';\nexport const answer = () => ({ fast: ws.fast, native: pg.native });\n`)).toEqual({ fast: false, native: null });
  });

  it('holds nothing against a package for code the server doesn’t use', async () => {
    const unused = esm(`export { read } from './read.js';\nexport const add = (a, b) => a + b;\n`, { 'read.js': `import { readFileSync } from 'node:fs';\nexport const read = () => readFileSync(new URL('./data.txt', import.meta.url));\n` }, { sideEffects: false });
    expect(await serves({ p: unused }, `import { add } from 'p';\nexport const answer = () => add(1, 2);\n`)).toBe(3);
  });
});
