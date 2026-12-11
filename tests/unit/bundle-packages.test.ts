/**
 * A Node.js server's build that holds the packages its server code imports (#3338, runtime/bundle-packages.ts), as a
 * full site for a web server is built: by the build worker itself, with the real Vite, in a project whose vite.config.js
 * leaves its `dependencies` out of the server code just as adapter-node does (@sveltejs/adapter-server, bundleRuntime).
 * What it builds is started in a folder of its own with no node_modules anywhere above it. The same build with
 * SvelteKit and adapter-node themselves is in starter-host-build-browser.test.ts.
 */
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolsRun } from '../../src/main/runtime/project-tools';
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
const cjs = (code: string, more: Record<string, string> = {}, pkg: Record<string, unknown> = {}): Package => ({
  files: { 'index.js': code, ...more },
  pkg: { main: 'index.js', ...pkg }
});
const esm = (code: string, more: Record<string, string> = {}, pkg: Record<string, unknown> = {}): Package => ({
  files: { 'index.js': code, ...more },
  pkg: { type: 'module', exports: './index.js', ...pkg }
});

/** What stands for a compiled addon: no JavaScript. */
const ADDON = { 'addon.node': '\u007fELF\u0000' };

/** A project whose endpoint (src/server.js, `answer`) imports `packages`; `dependencies`: which of them it lists; `external`: its own build's externals, as source. */
function project(packages: Record<string, Package>, answer: string, dependencies = Object.keys(packages), external = '[]'): string {
  const root = temp('project');
  const put = (rel: string, text: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  put(
    'package.json',
    JSON.stringify({ name: 'site', type: 'module', dependencies: Object.fromEntries(dependencies.map((d) => [d, '1.0.0'])) })
  );
  for (const [name, { files, pkg }] of Object.entries(packages)) {
    put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', ...pkg }));
    for (const [rel, text] of Object.entries(files)) put(`node_modules/${name}/${rel}`, text);
  }
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(join(__dirname, '../../node_modules/vite'), join(root, 'node_modules/vite'), 'junction');
  put('src/server.js', answer);
  put(
    'src/index.js',
    `import { createServer } from 'node:http';\nimport { answer } from './server.js';\ncreateServer(async (req, res) => {\n\tres.end(JSON.stringify(await answer(req)));\n}).listen(0, '127.0.0.1', function () {\n\tconsole.log(this.address().port);\n});\n`
  );
  // As adapter-node's own plugin sets it: every package bundled, but those the project lists.
  put(
    'vite.config.js',
    `import { readFileSync } from 'node:fs';
export default {
	logLevel: 'silent',
	builder: { buildApp: (builder) => builder.build(builder.environments.ssr) },
	build: { ssr: true, outDir: 'build', rolldownOptions: { input: 'src/index.js', external: ${external} } },
	plugins: [{ name: 'adapter', apply: 'build', config: () => ({ ssr: { external: Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies), noExternal: true } }) }, { name: 'virtual', resolveId: (id) => (id === 'virtual:late' ? '\\0virtual:late' : null), load: (id) => (id === '\\0virtual:late' ? "export const late = () => import('q');" : null) }]
};
`
  );
  return root;
}

/** What the build worker says of a build of `root`, asked as the main process asks it. */
async function build(
  root: string,
  bundlePackages = true
): Promise<{ ok: boolean; error?: string; failure?: BuildErrorInfo; logs: string[] }> {
  vi.resetModules();
  let deliver: (ev: { data: unknown }) => void = () => undefined;
  const cwd = process.cwd();
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  const listeners = {
    uncaughtException: process.listeners('uncaughtException'),
    unhandledRejection: process.listeners('unhandledRejection')
  };
  try {
    return await new Promise((resolve, reject) => {
      Object.defineProperty(process, 'parentPort', {
        configurable: true,
        value: {
          on: (_e: string, cb: typeof deliver) => (deliver = cb),
          postMessage: (m: { type: string; ok: boolean; logs: string[]; message?: string }) =>
            m.type === 'built' ? resolve(m) : m.type === 'error' && reject(new Error(m.message))
        }
      });
      import('../../src/runtime/worker').then(
        () => deliver({ data: { type: 'build', dir: root, tools: toolsRun(root), ...(bundlePackages ? { bundlePackages: true } : {}) } }),
        reject
      );
    });
  } finally {
    process.chdir(cwd);
    delete (process as { parentPort?: unknown }).parentPort;
    for (const event of ['uncaughtException', 'unhandledRejection'] as const)
      for (const l of process.listeners(event as 'uncaughtException'))
        if (!(listeners[event] as unknown[]).includes(l)) process.off(event, l);
  }
}

/** The built server's answer, started in a folder where nothing is installed, or what it said as it stopped. */
async function answered(root: string): Promise<unknown> {
  const dir = temp('host');
  cpSync(join(root, 'build'), dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
  for (let d = dir; d !== dirname(d); d = dirname(d)) expect(existsSync(join(d, 'node_modules')), d).toBe(false);
  const entry = readdirSync(dir).find((f) => /^index\.m?js$/.test(f))!;
  const child = spawn(process.execPath, [entry], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }
  });
  const closed = new Promise<null>((done) => child.once('close', () => done(null)));
  const limit = setTimeout(() => child.kill('SIGKILL'), 20_000);
  try {
    let said = '';
    child.stderr.on('data', (d) => (said += d));
    const port = await Promise.race([new Promise<string>((done) => child.stdout.once('data', (d) => done(String(d).trim()))), closed]);
    return port ? await (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(20_000) })).json() : said;
  } finally {
    clearTimeout(limit);
    child.kill();
    await closed;
  }
}

/** Why the build of a project whose endpoint loads the package `p` is refused, as the author reads it. */
async function refused(
  packages: Record<string, Package>,
  answer = `import * as p from 'p';\nexport const answer = () => Object.keys(p);\n`
): Promise<string> {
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
    greeter: cjs(
      `const { join } = require('path');\nconst words = require('words');\nmodule.exports = (name) => words.hello + ' ' + join('a', name);\n`
    ),
    words: cjs(`exports.hello = require('./words.json').hello;\n`, { 'words.json': '{"hello":"Hello"}' }),
    lazy: esm(
      `export const late = () => Promise.all([import('./late.js'), import('words')]).then(([m, w]) => m.default + w.hello.length);\n`,
      { 'late.js': 'export default 42;\n' }
    )
  };
  const answer = `import greet from 'greeter';\nimport { late } from 'lazy';\nexport const answer = async () => ({ said: greet('pier'), late: await late() });\n`;

  it('starts and answers with nothing installed, where the same server built for npm ci cannot start', async () => {
    const root = project(greeter, answer, ['greeter', 'lazy']);
    expect(await build(root)).toMatchObject({ ok: true });
    expect(await answered(root)).toEqual({ said: `Hello ${join('a', 'pier')}`, late: 47 });
    rmSync(join(root, 'build'), { recursive: true });
    // Export's own build (no bundlePackages) still leaves them for the host's install.
    expect(await build(root, false)).toMatchObject({ ok: true });
    expect(await answered(root)).toContain('ERR_MODULE_NOT_FOUND');
  });

  it('refuses a native addon by name, however the package finds it', async () => {
    const said = await refused({ p: cjs(`module.exports = require('./addon.node');\n`, ADDON) });
    expect(said).toContain('“p” is, or needs, a native addon');
    expect(said).toContain('nothing was published');
    for (const answer of [
      `import p from 'p';\nexport const answer = () => p;\n`,
      `import { run } from 'p';\nexport const answer = () => run;\n`
    ])
      expect(
        await refused(
          { p: esm(`import addon, { run as go } from './addon.node';\nexport default addon;\nexport const run = go;\n`, ADDON) },
          answer
        )
      ).toContain('“p” is, or needs, a native addon');
    expect(
      await refused({ p: cjs(`module.exports = require('./build/Release/addon');\n`, { 'build/Release/addon.node': 'x' }) })
    ).toContain('“p” is, or needs, a native addon');
    // bcrypt's way, and sharp's, whose own catch doesn't make up for the addon.
    expect(
      await refused({
        p: cjs(`module.exports = require('node-gyp-build')(__dirname);\n`),
        'node-gyp-build': cjs(`module.exports = (dir) => require(dir);\n`)
      })
    ).toContain('“p” is, or needs, a native addon');
    expect(
      await refused({
        p: cjs(
          'let a;\nfor (const path of [`@img/p-${process.platform}/p.node`]) {\n\ttry {\n\t\ta = require(path);\n\t} catch (e) {}\n}\nmodule.exports = a;\n'
        )
      })
    ).toContain('“p” is, or needs, a native addon');
  });

  it('names a package that reads its own files or chooses its own modules as it runs, whatever it catches, and the one it is in', async () => {
    const data = { 'data.txt': 'x' };
    expect(
      await refused({ p: cjs(`const fs = require('fs');\nexports.read = () => fs.readFileSync(__dirname + '/data.txt', 'utf8');\n`, data) })
    ).toContain('“p” finds files by where its own code is');
    expect(
      await refused({
        p: esm(
          `import { readFileSync } from 'node:fs';\nconst at = new URL('./data.txt', import.meta.url);\nexport const read = () => readFileSync(at, 'utf8');\n`,
          data
        )
      })
    ).toContain('“p” finds files by where its own code is');
    expect(
      await refused({
        p: cjs(
          `let data = 'none';\ntry {\n\tdata = require('fs').readFileSync(__dirname + '/data.txt', 'utf8');\n} catch {}\nexports.data = data;\n`,
          data
        )
      })
    ).toContain('“p” finds files by where its own code is');
    expect(
      await refused({
        p: esm(
          `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nexport const other = () => require('./data.json');\n`,
          { 'data.json': '{}' }
        )
      })
    ).toContain('“p” finds files by where its own code is');
    const locales = { 'locales/en.js': 'module.exports = 1;\n' };
    expect(
      await refused({
        p: cjs(`module.exports = require('@scope/inner');\n`),
        '@scope/inner': cjs(`exports.locale = (n) => require('./locales/' + n + '.js');\n`, locales)
      })
    ).toContain('“@scope/inner” chooses which of its own modules');
    expect(
      await refused({ p: cjs('exports.locale = (n) => {\n\tconst path = `./locales/${n}.js`;\n\treturn require(path);\n};\n', locales) })
    ).toContain('“p” chooses which of its own modules');
    // Only the framework's own packages are trusted to place their files, not every package in its scope.
    expect(
      await refused(
        { '@sveltejs/p': cjs(`exports.at = () => __dirname;\n`) },
        `import p from '@sveltejs/p';\nexport const answer = () => p.at();\n`
      )
    ).toContain('“@sveltejs/p” finds files');
  });

  it('tells a name a package declares from Node.js’s own, by where it is read', async () => {
    // A parameter hides the name in its own function alone.
    expect(
      await refused({ p: cjs(`exports.run = (process) => process.dlopen('x');\nexports.open = (m, at) => process.dlopen(m, at);\n`) })
    ).toContain('“p” is, or needs, a native addon');
    expect(
      await refused({
        p: cjs(`exports.run = (__dirname) => __dirname;\nexports.read = () => require('fs').readFileSync(__dirname + '/data.txt');\n`, {
          'data.txt': 'x'
        })
      })
    ).toContain('“p” finds files');
    expect(
      await refused({ p: esm(`export const read = () => new URL('./data.txt', import.meta['url']);\n`, { 'data.txt': 'x' }) })
    ).toContain('“p” finds files');
    expect(await refused({ p: cjs(`exports.at = () => require('path').dirname(module.filename);\n`) })).toContain('“p” finds files');
    expect(await refused({ p: cjs(`exports.load = () => module.require('q');\n`), q: cjs('module.exports = 1;\n') })).toContain(
      '“q” is loaded in a way that leaves it out'
    );
    // Which a bundle has none of, even for what Node.js itself holds.
    expect(await refused({ p: cjs(`exports.sep = module.require('node:path').sep;\n`) })).toContain(
      '“p” loads with Node.js’s own “module.require”'
    );
    // Asked for first, and done without.
    expect(
      await serves(
        { p: cjs(`exports.sep = typeof module.require === 'function' ? module.require('node:path').sep : require('node:path').sep;\n`) },
        `import p from 'p';\nexport const answer = () => p.sep.length;\n`
      )
    ).toBe(1);
    // A caller's own `module` is none of Node.js's.
    expect(
      await serves(
        { p: cjs(`exports.name = (options, module) => module.filename;\n`) },
        `import p from 'p';\nexport const answer = () => p.name({}, { filename: 'x' });\n`
      )
    ).toBe('x');
    // Of every value it is given, and of the package's own name.
    const plugins = { 'plugins/a.js': 'module.exports = 1;\n' };
    expect(
      await refused({
        p: cjs(
          `exports.load = (n) => {\n\tlet target = './missing.js';\n\ttarget = './plugins/' + n;\n\treturn require(target);\n};\n`,
          plugins
        )
      })
    ).toContain('“p” chooses which of its own modules');
    expect(await refused({ p: cjs(`exports.load = (n) => require('p/plugins/' + n);\n`, plugins) })).toContain(
      '“p” chooses which of its own modules'
    );
    // A name of the module's is not the parameter of the same name.
    expect(
      await serves(
        { p: cjs(`const name = 'q';\nexports.name = name;\nexports.load = (name) => require(name);\n`), q: cjs('module.exports = 1;\n') },
        `import p from 'p';\nexport const answer = () => [p.name, typeof p.load('node:path').join];\n`
      )
    ).toEqual(['q', 'function']);
  });

  it('lets through a guarded require of what an installed package keeps to itself, which fails here too', async () => {
    const packages: Record<string, Package> = {
      sdk: esm('export default 1;\n', {}, { exports: { '.': './index.js' } }),
      p: esm(
        `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nlet found = 'none';\ntry {\n\tfound = require('sdk/package.json').version;\n} catch (e) {\n\tfound = 'unknown';\n}\nexport const version = found;\n`
      )
    };
    expect(await serves(packages, `import { version } from 'p';\nexport const answer = () => version;\n`)).toBe('unknown');
    // One that reads the code of that failure would be told of another on the host.
    const p = esm(
      `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\ntry {\n\trequire('sdk/package.json');\n} catch (e) {\n\tif (e.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw e;\n}\nexport const version = 1;\n`
    );
    expect(await refused({ ...packages, p }, `import { version } from 'p';\nexport const answer = () => version;\n`)).toContain(
      '“sdk” is loaded in a way that leaves it out'
    );
  });

  it('refuses a package linked from a folder in the project, by its own name', async () => {
    const root = project({}, `import { read } from 'linked';\nexport const answer = () => read();\n`, ['linked']);
    mkdirSync(join(root, 'packages/linked'), { recursive: true });
    writeFileSync(join(root, 'packages/linked/package.json'), '{"name":"linked","version":"1.0.0","type":"module","exports":"./index.js"}');
    writeFileSync(join(root, 'packages/linked/data.txt'), 'x');
    writeFileSync(
      join(root, 'packages/linked/index.js'),
      `import { readFileSync } from 'node:fs';\nexport const read = () => readFileSync(new URL('./data.txt', import.meta.url), 'utf8');\n`
    );
    symlinkSync(join(root, 'packages/linked'), join(root, 'node_modules/linked'), 'junction');
    expect((await build(root)).failure?.message).toContain('“linked” finds files by where its own code is');
  });

  it('refuses an installed package left out of the server code, however it is', async () => {
    const q = cjs('module.exports = 1;\n');
    const left = async (external: string, packages: Record<string, Package>, answer: string) => {
      const root = project(packages, answer, Object.keys(packages), external);
      return (await build(root)).failure?.message;
    };
    const imports = `import q from 'q';\nexport const answer = () => q;\n`;
    expect(await left(`['q']`, { q }, imports)).toContain('“q” is loaded in a way that leaves it out');
    expect(await left(`['q']`, { q }, `export const answer = () => import('q');\n`)).toContain('“q” is loaded in a way that leaves it out');
    // By a require, which is no import of the server code's.
    expect(
      await left(`['q']`, { q, p: cjs(`module.exports = require('q');\n`) }, `import p from 'p';\nexport const answer = () => p;\n`)
    ).toContain('“q” is loaded in a way that leaves it out');
    // Installed beneath the package that loads it, with nothing for `require`.
    const nested = esm(`export const late = () => import('r');\n`, {
      'node_modules/r/package.json': '{"name":"r","type":"module","exports":{"import":"./r.js"}}',
      'node_modules/r/r.js': 'export default 1;\n'
    });
    expect(await left(`['r']`, { p: nested }, `import { late } from 'p';\nexport const answer = () => late();\n`)).toContain(
      '“r” is loaded in a way that leaves it out'
    );
    // What an installed package doesn't have isn't there on either computer.
    expect(await left(`['q/none.js']`, { q }, `export const answer = () => import('q/none.js').catch(() => 'none');\n`)).toBeUndefined();
    // By a module a plugin makes, which is in no folder.
    expect(await left(`['q']`, { q }, `export const answer = () => import('virtual:late').then((m) => m.late());\n`)).toContain(
      '“q” is loaded in a way that leaves it out'
    );
    // By where it is on this computer.
    expect(await left(`[/node_modules.q/]`, { q }, `export const answer = () => import('q');\n`)).toContain(
      '“q” is loaded in a way that leaves it out'
    );
    expect(await left(`[/node_modules.q/]`, { q }, imports)).toContain('“q” is loaded in a way that leaves it out');
    expect(
      await refused(
        { q },
        `import { createRequire } from 'node:module';\nexport const answer = () => createRequire(import.meta.url)('q');\n`
      )
    ).toContain('“q” is loaded in a way that leaves it out');
  });

  it('lets through a package that only asks where it is, or loads what it is given', async () => {
    const packages: Record<string, Package> = {
      // undici's way, and a module run as a script.
      stack: cjs(`const file = typeof __filename !== 'undefined' ? __filename : undefined;\nexports.file = typeof file;\n`),
      main: esm(
        `import { dirname } from 'node:path';\nimport { fileURLToPath } from 'node:url';\nimport { createRequire } from 'node:module';\nconst __filename = fileURLToPath(import.meta.url);\nconst __dirname = dirname(__filename);\nconst require = createRequire(import.meta.url);\nexport const main = __filename === '/nowhere.js';\nexport const sep = require('path').sep.length;\n`
      ),
      // A view engine's or a configuration file's name, and names of the package's own that are Node.js's elsewhere.
      given: cjs(`exports.load = (name) => require(name);\nexports.run = (process, __dirname) => process.dlopen(__dirname);\n`)
    };
    expect(
      await serves(
        packages,
        `import { file } from 'stack';\nimport { main, sep } from 'main';\nimport { load, run } from 'given';\nexport const answer = () => ({ file, main, sep, loaded: typeof load('node:fs').readFileSync, ran: run({ dlopen: (d) => d }, 'x') });\n`
      )
    ).toEqual({ file: 'undefined', main: false, sep: 1, loaded: 'function', ran: 'x' });
  });

  it('keeps what a package does without when it isn’t installed, every time it is asked for, by the code it checks for', async () => {
    const optional = (name: string) => ({ peerDependencies: { [name]: '*' }, peerDependenciesMeta: { [name]: { optional: true } } });
    const packages: Record<string, Package> = {
      // ws's way, with a package it lists and one it never does, and an addon of its own that was never built.
      ws: cjs(
        `const tried = ['a', 'b'].map(() => {\n\ttry {\n\t\treturn typeof require('bufferutil');\n\t} catch (e) {\n\t\treturn e.code;\n\t}\n});\nlet more = null;\ntry {\n\trequire('unlisted');\n} catch (e) {\n\tmore = e.code;\n}\ntry {\n\trequire('./build/native.node');\n} catch {\n\tmore += '!';\n}\nexports.tried = tried;\nexports.more = more;\n`,
        {},
        optional('bufferutil')
      ),
      // pg's: what loads the wrapper reads the code of the error it throws.
      pg: cjs(
        `let native = 'native';\ntry {\n\trequire('./native');\n} catch (err) {\n\tif (err.code !== 'MODULE_NOT_FOUND') throw err;\n\tnative = null;\n}\nexports.native = native;\n`,
        { 'native.js': `module.exports = require('p-native');\n` },
        optional('p-native')
      ),
      late: esm(`export const late = () => import('late-peer').then(() => 'there', (e) => e.code);\n`, {}, optional('late-peer'))
    };
    expect(
      await serves(
        packages,
        `import ws from 'ws';\nimport pg from 'pg';\nimport { late } from 'late';\nexport const answer = async () => ({ tried: ws.tried, more: ws.more, native: pg.native, late: await late() });\n`
      )
    ).toEqual({ tried: ['MODULE_NOT_FOUND', 'MODULE_NOT_FOUND'], more: 'MODULE_NOT_FOUND!', native: null, late: 'ERR_MODULE_NOT_FOUND' });
  });

  it('holds nothing against a package for code the server doesn’t use, and does for the same code used', async () => {
    const p = esm(
      `export { read } from './read.js';\nexport const add = (a, b) => a + b;\n`,
      {
        'read.js': `import { readFileSync } from 'node:fs';\nexport const read = () => readFileSync(new URL('./data.txt', import.meta.url));\n`,
        'data.txt': 'x'
      },
      { sideEffects: false }
    );
    expect(await serves({ p }, `import { add } from 'p';\nexport const answer = () => add(1, 2);\n`)).toBe(3);
    expect(await refused({ p }, `import { read } from 'p';\nexport const answer = () => read();\n`)).toContain('“p” finds files');
  });

  // Not on Windows: Vite's own parser overflows its smaller native stack on this module, ending the process, with or
  // without anything of ours (a plain `vite build` of it does the same).
  it.skipIf(process.platform === 'win32')('reads a module nested deeper than a call stack goes', async () => {
    expect(
      await serves(
        { p: cjs(`const x = Number('1');\nexports.sum = ${Array(8000).fill('x').join('+')};\n`) },
        `import p from 'p';\nexport const answer = () => p.sum;\n`
      )
    ).toBe(8000);
  });
});
