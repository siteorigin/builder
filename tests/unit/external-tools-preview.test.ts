/**
 * A project's preview and build run on website tools kept outside its folder (#3824): the worker is given the install
 * the contract names (project-tools.ts), and the project reaches it through its own view of links (tools-view.ts).
 * Vite here is the app's own, linked into a tools folder of its own with a package only that folder has, so nothing
 * the project or its config imports can be found anywhere but there.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { placeTools, toolsLocation, toolsRun } from '../../src/main/runtime/project-tools';
import { linkTools } from '../../src/main/runtime/tools-view';

const dirs: string[] = [];

/** A folder with `files` (path to contents; an object is written as JSON) under it, its name with a space in it. */
function folder(prefix: string, files: Record<string, unknown>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return root;
}

/** Every path under `dir` with what it holds (a file's text, a link's target): what a preview or build must leave as it was. */
function listing(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      out[relative(dir, p)] = e.isSymbolicLink() ? `-> ${readlinkSync(p)}` : e.isDirectory() ? 'folder' : readFileSync(p, 'utf8');
      if (e.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

type Posted = { type: string; url?: string; ok?: boolean; message?: string; error?: string };
const posted: Posted[] = [];
let deliver: (ev: { data: unknown }) => void = () => undefined;
const cwd = process.cwd();
let tools = '';
let project = '';
let release: () => void = () => undefined;

beforeAll(async () => {
  tools = folder('so website tools ', {
    'package.json': { name: 'tools', private: true, type: 'module' },
    // Only here: the project's config imports it (a scoped package), and so does its page.
    'node_modules/@so-test/config-tag/package.json': {
      name: '@so-test/config-tag',
      version: '1.0.0',
      type: 'module',
      exports: './index.js'
    },
    'node_modules/@so-test/config-tag/index.js': "export const tag = 'from the tools';\n",
    'node_modules/greeting/package.json': {
      name: 'greeting',
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.js', './extra.js': './extra.js' }
    },
    'node_modules/greeting/index.js': "export const greeting = 'hello from the tools';\n",
    'node_modules/greeting/extra.js': "export const extra = 'served from the tools';\n",
    'node_modules/greeting/.env': 'SECRET=never served\n',
    // Beside the installed packages, and no part of them: never served.
    'secret.txt': 'not for the preview\n'
  });
  symlinkSync(join(__dirname, '../../node_modules/vite'), join(tools, 'node_modules/vite'), 'junction');
  project = folder('so my site ', {
    'package.json': { name: 'site', private: true, type: 'module' },
    'vite.config.js':
      "import { defineConfig } from 'vite';\nimport { tag } from '@so-test/config-tag';\n\nexport default defineConfig({ define: { __TAG__: JSON.stringify(tag) }, optimizeDeps: { include: ['greeting'] } });\n",
    'siteorigin/site.json': { homePageId: 'home' },
    'siteorigin/pages/home.json': { route: '/' },
    'index.html':
      '<!doctype html><html><head><title>Site</title></head><body><script type="module" src="/src/main.js"></script></body></html>\n',
    'src/main.js':
      "import { greeting } from 'greeting';\nimport { value } from './value.js';\nexport const shown = [greeting, value, __TAG__];\n",
    'src/value.js': "export const value = 'first';\nif (import.meta.hot) import.meta.hot.accept();\n"
  });
  release = placeTools(project, tools);
  await linkTools(toolsLocation(project));
  vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  Object.defineProperty(process, 'parentPort', {
    configurable: true,
    value: { on: (_e: string, cb: typeof deliver) => (deliver = cb), postMessage: (m: Posted) => posted.push(m) }
  });
  await import('../../src/runtime/worker');
});

afterAll(() => {
  deliver({ data: { type: 'stop' } });
  release();
  process.chdir(cwd);
  delete (process as { parentPort?: unknown }).parentPort;
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** The next message the HMR socket gets that `match` takes. */
function nextMessage(
  socket: WebSocket,
  match: (m: { type: string; [k: string]: unknown }) => boolean
): Promise<{ type: string; [k: string]: unknown }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no such message')), 15_000);
    const on = (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data)) as { type: string };
      if (!match(m)) return;
      clearTimeout(timer);
      socket.removeEventListener('message', on);
      resolve(m);
    };
    socket.addEventListener('message', on);
  });
}

describe('a preview on website tools kept outside the project', () => {
  it('starts, serves the tools and nothing else of their folder, hot-updates, reports errors, and builds, writing nothing into the tools', async () => {
    const before = listing(tools);
    expect(toolsRun(project)).toMatchObject({ root: tools });
    deliver({ data: { type: 'start', publicationTempPrefix: '.so-0123456789abcdef-', dir: project, tools: toolsRun(project) } });
    await vi.waitFor(() => expect(posted.find((m) => m.type === 'ready' || m.type === 'start-failed')).toBeTruthy(), { timeout: 30_000 });
    expect(posted.find((m) => m.type === 'start-failed')?.message).toBeUndefined();
    const url = posted.find((m) => m.type === 'ready')!.url!;

    // The config's import, found only in the tools, defines what the page is given; the tools' package is optimized.
    expect(await (await fetch(`${url}/@vite/env`)).text()).toContain('from the tools');
    const main = await (await fetch(`${url}/src/main.js`)).text();
    expect(main).toMatch(/\/\.svelte-kit\/cache\/vite\/deps\/greeting\.js/);
    expect(await (await fetch(`${url}/.svelte-kit/cache/vite/deps/greeting.js`)).text()).toContain('hello from the tools');

    // The installed packages are served from where they are, and only they: not the folder they are in, nor a denied file.
    const modules = realpathSync(join(tools, 'node_modules'));
    const fsUrl = (file: string) => `${url}/@fs${file.startsWith('/') ? '' : '/'}${file.replaceAll('\\', '/')}`;
    const extra = await fetch(fsUrl(join(modules, 'greeting', 'extra.js')));
    expect(extra.status).toBe(200);
    expect(await extra.text()).toContain('served from the tools');
    expect((await fetch(fsUrl(join(tools, 'secret.txt')))).status).toBe(403);
    expect((await fetch(fsUrl(join(modules, 'greeting', '.env')))).status).toBe(403);

    // An edit reaches the page as a hot update of the module, and an error in it is reported, as for any project.
    const socket = new WebSocket(url.replace('http', 'ws'), 'vite-hmr');
    await nextMessage(socket, (m) => m.type === 'connected');
    expect((await fetch(`${url}/src/value.js`)).ok).toBe(true);
    const updated = nextMessage(socket, (m) => m.type === 'update');
    writeFileSync(join(project, 'src/value.js'), "export const value = 'second';\nif (import.meta.hot) import.meta.hot.accept();\n");
    expect(JSON.stringify(await updated)).toContain('/src/value.js');
    expect(await (await fetch(`${url}/src/value.js?t=${Date.now()}`)).text()).toContain("'second'");
    // Vite's watcher reports one change to a file in 50 ms and drops the rest (chokidar's change throttle), as no
    // author's edits come that close: the next edit waits past it.
    await new Promise((r) => setTimeout(r, 150));
    const reported = nextMessage(socket, (m) => m.type === 'error');
    writeFileSync(join(project, 'src/value.js'), "import { gone } from './missing.js';\nexport const value = gone;\n");
    await vi.waitFor(async () => expect((await fetch(`${url}/src/value.js?t=${Date.now()}`)).status).toBe(500), { timeout: 10_000 });
    expect(JSON.stringify(await reported)).toContain('missing.js');
    socket.close();

    // Vite's bundle of the config went into the project's own node_modules, and its cache into the project.
    expect(existsSync(join(project, 'node_modules', '.vite-temp'))).toBe(true);
    expect(existsSync(join(project, '.svelte-kit', 'cache', 'vite', 'deps', 'greeting.js'))).toBe(true);
    writeFileSync(join(project, 'src/value.js'), "export const value = 'built';\n");

    deliver({ data: { type: 'build', dir: project, tools: toolsRun(project) } });
    await vi.waitFor(() => expect(posted.find((m) => m.type === 'built')).toBeTruthy(), { timeout: 30_000 });
    expect(posted.find((m) => m.type === 'built')).toMatchObject({ ok: true });
    expect(existsSync(join(project, 'dist', 'index.html'))).toBe(true);

    // Nothing in the tools' folder changed: no config bundle, no cache, no build output.
    expect(listing(tools)).toEqual(before);
  }, 90_000);
});
