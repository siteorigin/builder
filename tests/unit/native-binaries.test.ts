import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { viteNativeBinaries } from '../../src/runtime/native-binaries';

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A project folder with `files` (path → contents; an object is written as JSON) under it. */
function project(files: Record<string, unknown>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'so-natives-')));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === 'string' ? body : JSON.stringify(body));
  }
  return root;
}

/** Vite and Rolldown as the starter installs them: Vite's watcher binding, Rolldown's per-machine bindings, and a native package Vite only imports lazily. */
const TOOLS = {
  'package.json': { name: 'site', type: 'module' },
  'node_modules/vite/package.json': { name: 'vite', dependencies: { rolldown: '1', lightningcss: '1' }, optionalDependencies: { fsevents: '2' } },
  'node_modules/fsevents/package.json': { name: 'fsevents', os: ['darwin'] },
  'node_modules/fsevents/fsevents.js': '',
  'node_modules/fsevents/fsevents.node': 'not a binary',
  'node_modules/rolldown/package.json': {
    name: 'rolldown',
    optionalDependencies: { '@rolldown/binding-darwin-arm64': '1', '@rolldown/binding-darwin-x64': '1', '@rolldown/binding-linux-x64-gnu': '1', '@rolldown/binding-linux-x64-musl': '1', '@rolldown/binding-win32-x64-msvc': '1' }
  },
  'node_modules/@rolldown/binding-darwin-arm64/package.json': { os: ['darwin'], cpu: ['arm64'] },
  'node_modules/@rolldown/binding-darwin-arm64/rolldown-binding.darwin-arm64.node': '',
  'node_modules/@rolldown/binding-linux-x64-gnu/package.json': { os: ['linux'], cpu: ['x64'], libc: ['glibc'] },
  'node_modules/@rolldown/binding-linux-x64-gnu/rolldown-binding.linux-x64-gnu.node': '',
  'node_modules/@rolldown/binding-linux-x64-musl/package.json': { os: ['linux'], cpu: ['x64'], libc: ['musl'] },
  'node_modules/@rolldown/binding-linux-x64-musl/rolldown-binding.linux-x64-musl.node': '',
  'node_modules/@rolldown/binding-win32-x64-msvc/package.json': { os: ['win32'], cpu: ['x64'] },
  'node_modules/@rolldown/binding-win32-x64-msvc/rolldown-binding.win32-x64-msvc.node': '',
  'node_modules/lightningcss/package.json': { name: 'lightningcss', optionalDependencies: { 'lightningcss-darwin-arm64': '1' } },
  'node_modules/lightningcss-darwin-arm64/package.json': { os: ['darwin'], cpu: ['arm64'] },
  'node_modules/lightningcss-darwin-arm64/lightningcss.darwin-arm64.node': ''
};

describe('the native binaries a preview start loads first (#3439)', () => {
  it('finds the ones importing Vite loads, for this machine, in the order Vite loads them', () => {
    const dir = project(TOOLS);
    // Rolldown's binding, then the watcher's: what importing Vite loads, and nothing it only loads later (lightningcss).
    expect(viteNativeBinaries(dir, { platform: 'darwin', arch: 'arm64' })).toEqual([
      join(dir, 'node_modules/@rolldown/binding-darwin-arm64/rolldown-binding.darwin-arm64.node'),
      join(dir, 'node_modules/fsevents/fsevents.node')
    ]);
    expect(viteNativeBinaries(dir, { platform: 'darwin', arch: 'x64' })).toEqual([join(dir, 'node_modules/fsevents/fsevents.node')]);
    expect(viteNativeBinaries(dir, { platform: 'win32', arch: 'x64' })).toEqual([join(dir, 'node_modules/@rolldown/binding-win32-x64-msvc/rolldown-binding.win32-x64-msvc.node')]);
    // Which C library a binding built for one needs is a Linux question, never asked: none is taken for this machine's.
    expect(viteNativeBinaries(dir, { platform: 'linux', arch: 'x64' })).toEqual([]);
  });

  it('finds Rolldown as Vite resolves it, from Vite’s own folder, by the real path Node keeps a loaded module under', () => {
    const dir = project({
      'package.json': { name: 'site' },
      'node_modules/vite/package.json': { name: 'vite' },
      'node_modules/vite/node_modules/rolldown/package.json': { name: 'rolldown', optionalDependencies: { '@rolldown/binding-darwin-arm64': '1' } },
      'node_modules/vite/node_modules/@rolldown/binding-darwin-arm64/package.json': { os: ['darwin'], cpu: ['arm64'] },
      'node_modules/vite/node_modules/@rolldown/binding-darwin-arm64/binding.node': '',
      // Another Rolldown, not the one Vite would load.
      'node_modules/rolldown/package.json': { name: 'rolldown', optionalDependencies: { '@rolldown/binding-darwin-arm64': '1' } }
    });
    expect(viteNativeBinaries(dir, { platform: 'darwin', arch: 'arm64' })).toEqual([join(dir, 'node_modules/vite/node_modules/@rolldown/binding-darwin-arm64/binding.node')]);
  });

  it('finds nothing where nothing can be read: no Vite, an optional dependency not installed, or a package file that is not JSON', () => {
    expect(viteNativeBinaries(project({ 'package.json': {} }), { platform: 'darwin', arch: 'arm64' })).toEqual([]);
    const dir = project({
      'node_modules/vite/package.json': { name: 'vite', optionalDependencies: { fsevents: '2' } },
      'node_modules/rolldown/package.json': '{ not json',
      'node_modules/@rolldown/binding-darwin-arm64/package.json': { os: ['darwin'], cpu: ['arm64'] },
      'node_modules/@rolldown/binding-darwin-arm64/binding.node': ''
    });
    expect(viteNativeBinaries(dir, { platform: 'darwin', arch: 'arm64' })).toEqual([]);
  });

  it('reads npm’s negated platforms as npm does', () => {
    const dir = project({
      'node_modules/vite/package.json': { name: 'vite', optionalDependencies: { a: '1', b: '1' } },
      'node_modules/a/package.json': { os: ['!win32'] },
      'node_modules/a/a.node': '',
      'node_modules/b/package.json': { os: ['!darwin'] },
      'node_modules/b/b.node': ''
    });
    expect(viteNativeBinaries(dir, { platform: 'darwin', arch: 'arm64' })).toEqual([join(dir, 'node_modules/a/a.node')]);
  });
});

describe('the preview worker’s start (#3439)', () => {
  it('loads the native binaries as their own step on macOS, naming each, before it loads Vite, and leaves them to Vite elsewhere', async () => {
    const dir = project({
      ...TOOLS,
      'siteorigin/site.json': { homePageId: 'home' },
      'siteorigin/pages/home.json': { route: '/' },
      // A binary for this machine, whatever it is: not one that loads, so Vite's own load is what fails.
      'node_modules/@rolldown/binding-here/package.json': { os: ['darwin'], cpu: [process.arch] },
      'node_modules/@rolldown/binding-here/binding.node': 'not a binary',
      'node_modules/rolldown/package.json': { name: 'rolldown', optionalDependencies: { '@rolldown/binding-here': '1' } }
    });
    const posted: Array<{ type: string; step?: string; file?: string; message?: string }> = [];
    let deliver: (ev: { data: unknown }) => void = () => undefined;
    const cwd = process.cwd();
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'parentPort', {
      configurable: true,
      value: { on: (_e: string, cb: typeof deliver) => (deliver = cb), postMessage: (m: (typeof posted)[number]) => posted.push(m) }
    });
    /** What one start says of its steps and native loads, on `os`, up to its failure (no Vite to load here). */
    const startOn = async (os: string) => {
      Object.defineProperty(process, 'platform', { ...platform, value: os });
      posted.splice(0);
      deliver({ data: { type: 'start', dir } });
      await vi.waitFor(() => expect(posted.some((m) => m.type === 'start-failed')).toBe(true), { timeout: 10_000 });
      Object.defineProperty(process, 'platform', platform);
      return posted.filter((m) => m.type === 'step' || m.type === 'native' || m.type === 'start-failed').map((m) => (m.type === 'step' ? m.step : m.type === 'native' ? m.file : m.type));
    };
    try {
      await import('../../src/runtime/worker');
      // Each named as its load begins, Rolldown's binding first, as importing Vite loads them.
      expect(await startOn('darwin')).toEqual(['natives', 'node_modules/@rolldown/binding-here/binding.node', 'node_modules/fsevents/fsevents.node', 'loading', 'start-failed']);
      expect(await startOn('linux')).toEqual(['loading', 'start-failed']);
      expect(await startOn('win32')).toEqual(['loading', 'start-failed']);
    } finally {
      Object.defineProperty(process, 'platform', platform);
      process.chdir(cwd);
      delete (process as { parentPort?: unknown }).parentPort;
    }
  });
});
