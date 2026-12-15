/**
 * A project's view of website tools kept outside it (#3824, tools-view.ts): a node_modules folder of its own that links
 * to each package at the top of the install, and to nothing else, made again as the install changes, and never in the
 * way of anything the project has there of its own.
 */
import {
  existsSync,
  promises as fs,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { placeTools, toolsLocation } from '../../src/main/runtime/project-tools';
import { isToolsView, linkTools, toolsViewCurrent, ToolsViewError } from '../../src/main/runtime/tools-view';

const dirs: string[] = [];
const releases: Array<() => void> = [];
afterEach(() => {
  releases.splice(0).forEach((r) => r());
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A folder, its name with a space in it, with `files` (path to contents) under it. */
function folder(prefix: string, files: Record<string, string> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(root);
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}

const pkg = (name: string) => ({ [`node_modules/${name}/package.json`]: JSON.stringify({ name, version: '1.0.0' }) });

/** An install outside a project, and the project, served by it. */
function placed() {
  const tools = folder('so tools ', {
    'package.json': '{}',
    ...pkg('vite'),
    ...pkg('svelte'),
    ...pkg('@sveltejs/kit'),
    ...pkg('@sveltejs/adapter-node'),
    // What the view leaves out: npm's record and commands, tools' caches, SvelteKit's generated types.
    'node_modules/.package-lock.json': '{}',
    'node_modules/.bin/vite': '#!/usr/bin/env node',
    'node_modules/.vite-temp/x.mjs': '',
    'node_modules/$app/types/index.d.ts': '',
    'node_modules/@sveltejs/.cache/x.json': '{}'
  });
  const project = folder('so my site ', { 'package.json': '{}' });
  releases.push(placeTools(project, tools));
  return { tools, project, view: join(project, 'node_modules'), modules: join(tools, 'node_modules') };
}

const linked = (path: string) => lstatSync(path).isSymbolicLink();
const names = (dir: string) => readdirSync(dir).sort();

describe('a project’s view of website tools kept outside it', () => {
  it('links each package at the top of the install, in scope folders of its own, and nothing of npm’s or the tools’ own', async () => {
    const { project, view, modules } = placed();
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(false);
    await linkTools(toolsLocation(project));
    expect(linked(view)).toBe(false);
    expect(names(view)).toEqual(['@sveltejs', 'svelte', 'vite']);
    expect(linked(join(view, '@sveltejs'))).toBe(false);
    expect(names(join(view, '@sveltejs'))).toEqual(['adapter-node', 'kit']);
    for (const name of ['vite', 'svelte', '@sveltejs/kit', '@sveltejs/adapter-node']) {
      expect(linked(join(view, name))).toBe(true);
      expect(realpathSync(join(view, name))).toBe(realpathSync(join(modules, name)));
    }
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(true);
    // Made again with nothing to change, it changes nothing: the very same links.
    const identity = () =>
      ['vite', 'svelte', '@sveltejs/kit', '@sveltejs/adapter-node'].map((n) => lstatSync(join(view, n), { bigint: true }).ino);
    const links = identity();
    await linkTools(toolsLocation(project));
    expect(names(view)).toEqual(['@sveltejs', 'svelte', 'vite']);
    expect(identity()).toEqual(links);
    // A link written relative to its own folder that leads to the right package is the right link.
    rmSync(join(view, 'vite'));
    symlinkSync(relative(view, join(modules, 'vite')), join(view, 'vite'), 'junction');
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(true);
  });

  it('checks independent package links together and rechecks the last group after a change', async () => {
    const { project, modules, view } = placed();
    const tools = toolsLocation(project);
    for (let i = 0; i < 35; i++) mkdirSync(join(modules, 'package-' + i));
    await linkTools(tools);
    let pending = 0,
      peak = 0;
    const lstat = fs.lstat;
    const seen: string[] = [];
    const checking = vi.spyOn(fs, 'lstat').mockImplementation((async (file: string) => {
      seen.push(file);
      peak = Math.max(peak, ++pending);
      try {
        return await lstat(file);
      } finally {
        pending--;
      }
    }) as typeof fs.lstat);
    try {
      expect(await toolsViewCurrent(tools)).toBe(true);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(16);
      expect(pending).toBe(0);
      for (let i = 0; i < 35; i++) expect(seen).toContain(join(view, 'package-' + i));
      expect(seen.indexOf(join(view, '@sveltejs'))).toBeLessThan(seen.indexOf(join(view, '@sveltejs', 'kit')));
      rmSync(join(view, 'vite'));
      expect(await toolsViewCurrent(tools)).toBe(false);
      expect(pending).toBe(0);
    } finally {
      checking.mockRestore();
    }
  });

  it('reports a conflicting package before a later unreadable one, with no link changed', async () => {
    const { project, view } = placed();
    mkdirSync(join(view, 'svelte'), { recursive: true });
    const lstat = fs.lstat;
    const checking = vi.spyOn(fs, 'lstat').mockImplementation((async (file: string) => {
      if (file === join(view, 'vite')) throw new Error('unreadable');
      return lstat(file);
    }) as typeof fs.lstat);
    try {
      await expect(linkTools(toolsLocation(project))).rejects.toThrow(/its own copy of svelte/);
      expect(names(view)).toEqual(['svelte']);
    } finally {
      checking.mockRestore();
    }
  });

  it('reads independent scopes together and never lists a linked scope in the project', async () => {
    const { project, modules, view } = placed();
    for (let i = 0; i < 6; i++) mkdirSync(join(modules, '@group' + i, 'package'), { recursive: true });
    const tools = toolsLocation(project);
    await linkTools(tools);
    rmSync(join(view, '@group3'), { recursive: true });
    symlinkSync(join(modules, '@group3'), join(view, '@group3'), 'junction');
    const readdir = fs.readdir;
    const listed: string[] = [];
    let active = 0,
      peak = 0;
    const looking = vi.spyOn(fs, 'readdir').mockImplementation((async (dir: string, opts: never) => {
      listed.push(dir);
      peak = Math.max(peak, ++active);
      try {
        return await readdir(dir, opts);
      } finally {
        active--;
      }
    }) as typeof fs.readdir);
    try {
      expect(await toolsViewCurrent(tools)).toBe(false);
      expect(listed).not.toContain(join(view, '@group3'));
      expect(listed).toContain(join(view, '@group4'));
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(16);
      expect(active).toBe(0);
    } finally {
      looking.mockRestore();
    }
    await linkTools(tools);
    expect(linked(join(view, '@group3'))).toBe(false);
    expect(await toolsViewCurrent(tools)).toBe(true);
  });

  it('checks links to the store together and rejects an outside link in the last scope', async () => {
    const store = folder('so store ', {});
    const install = join(store, 'entries', 'first', 'node_modules', 'package');
    mkdirSync(install, { recursive: true });
    const view = folder('so view ', {});
    for (let i = 0; i < 20; i++) {
      mkdirSync(join(view, '@scope' + i));
      symlinkSync(install, join(view, '@scope' + i, 'item'), 'junction');
      symlinkSync(install, join(view, 'package' + i), 'junction');
    }
    const read = fs.readlink;
    let active = 0,
      peak = 0,
      count = 0;
    const checking = vi.spyOn(fs, 'readlink').mockImplementation(async (path, opts) => {
      count++;
      peak = Math.max(peak, ++active);
      try {
        return await read(path, opts);
      } finally {
        active--;
      }
    });
    const check = () => isToolsView(view, [store, realpathSync(store)]);
    try {
      expect(await check()).toBe(true);
      expect(peak).toBeGreaterThan(1);
      expect(peak).toBeLessThanOrEqual(16);
      expect(count).toBe(40);
      expect(active).toBe(0);
      const pkg = join(view, '@scope9', 'item');
      rmSync(pkg);
      symlinkSync(view, pkg, 'junction');
      expect(await check()).toBe(false);
      expect(active).toBe(0);
    } finally {
      checking.mockRestore();
    }
  });

  it('is made whole by refreshes at once, from nothing and over stale links', async () => {
    const { project, view, modules } = placed();
    await Promise.all([linkTools(toolsLocation(project)), linkTools(toolsLocation(project))]);
    expect(names(view)).toEqual(['@sveltejs', 'svelte', 'vite']);
    expect(realpathSync(join(view, '@sveltejs', 'kit'))).toBe(realpathSync(join(modules, '@sveltejs', 'kit')));
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(true);
    // A link to an old install's package, and a link where a scope folder belongs, each replaced by several refreshes.
    const old = folder('so old install ', { ...pkg('vite'), ...pkg('@sveltejs/kit') });
    rmSync(join(view, 'vite'));
    symlinkSync(join(old, 'node_modules', 'vite'), join(view, 'vite'), 'junction');
    rmSync(join(view, '@sveltejs'), { recursive: true });
    symlinkSync(join(old, 'node_modules', '@sveltejs'), join(view, '@sveltejs'), 'junction');
    await Promise.all([1, 2, 3].map(() => linkTools(toolsLocation(project))));
    expect(names(view)).toEqual(['@sveltejs', 'svelte', 'vite']);
    expect(linked(join(view, '@sveltejs'))).toBe(false);
    expect(realpathSync(join(view, 'vite'))).toBe(realpathSync(join(modules, 'vite')));
    expect(realpathSync(join(view, '@sveltejs', 'kit'))).toBe(realpathSync(join(modules, '@sveltejs', 'kit')));
    expect(existsSync(join(old, 'node_modules', '@sveltejs', 'kit', 'package.json'))).toBe(true);
  });

  it('follows the install as it changes, and keeps what the project’s tools wrote there', async () => {
    const { tools, project, view, modules } = placed();
    await linkTools(toolsLocation(project));
    // Vite's config bundle and SvelteKit's types, written in the project's own folder.
    mkdirSync(join(view, '.vite-temp'));
    writeFileSync(join(view, '.vite-temp', 'vite.config.js.mjs'), 'bundle');
    mkdirSync(join(view, '$app'));
    writeFileSync(join(view, '$app', 'types.d.ts'), 'mine');
    // The install gains a package, loses two (one the last of its scope), and the view has a link to an old install.
    for (const [rel, body] of Object.entries(pkg('zod'))) {
      mkdirSync(dirname(join(tools, rel)), { recursive: true });
      writeFileSync(join(tools, rel), body);
    }
    rmSync(join(modules, 'svelte'), { recursive: true });
    rmSync(join(modules, '@sveltejs'), { recursive: true });
    const old = folder('so old tools ', pkg('vite'));
    rmSync(join(view, 'vite'));
    symlinkSync(join(old, 'node_modules', 'vite'), join(view, 'vite'), 'junction');
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(false);
    await linkTools(toolsLocation(project));
    expect(names(view)).toEqual(['$app', '.vite-temp', 'vite', 'zod']);
    expect(realpathSync(join(view, 'vite'))).toBe(realpathSync(join(modules, 'vite')));
    expect(realpathSync(join(view, 'zod'))).toBe(realpathSync(join(modules, 'zod')));
    expect(readFileSync(join(view, '$app', 'types.d.ts'), 'utf8')).toBe('mine');
    expect(readFileSync(join(view, '.vite-temp', 'vite.config.js.mjs'), 'utf8')).toBe('bundle');
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(true);
    // The old install's package is where it was.
    expect(existsSync(join(old, 'node_modules', 'vite', 'package.json'))).toBe(true);
  });

  it('never replaces a package the project installed itself, nor a node_modules that is not its own folder', async () => {
    const { project, view, modules } = placed();
    mkdirSync(join(view, 'svelte'), { recursive: true });
    writeFileSync(join(view, 'svelte', 'package.json'), 'the project’s own');
    await expect(linkTools(toolsLocation(project))).rejects.toThrow(ToolsViewError);
    await expect(linkTools(toolsLocation(project))).rejects.toThrow(/own copy of svelte/);
    expect(readFileSync(join(view, 'svelte', 'package.json'), 'utf8')).toBe('the project’s own');
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(false);
    rmSync(view, { recursive: true });
    // A file where a package goes is the project's too.
    mkdirSync(view);
    writeFileSync(join(view, 'vite'), 'the project’s own file');
    await expect(linkTools(toolsLocation(project))).rejects.toThrow(/own copy of vite/);
    expect(readFileSync(join(view, 'vite'), 'utf8')).toBe('the project’s own file');
    rmSync(view, { recursive: true });
    symlinkSync(modules, view, 'junction');
    await expect(linkTools(toolsLocation(project))).rejects.toThrow(/not a folder of its own/);
    expect(linked(view)).toBe(true);
  });

  it('makes a scope a folder of its own where a link to a scope was, leaving where that link led alone', async () => {
    const { project, view, modules } = placed();
    const other = folder('so other scope ', { '@sveltejs/kit/package.json': 'sentinel' });
    mkdirSync(view);
    symlinkSync(join(other, '@sveltejs'), join(view, '@sveltejs'), 'junction');
    await linkTools(toolsLocation(project));
    expect(linked(join(view, '@sveltejs'))).toBe(false);
    expect(realpathSync(join(view, '@sveltejs', 'kit'))).toBe(realpathSync(join(modules, '@sveltejs', 'kit')));
    expect(readFileSync(join(other, '@sveltejs', 'kit', 'package.json'), 'utf8')).toBe('sentinel');
  });

  it('goes with its links alone: removing the view, or the folder holding it, leaves the install whole', async () => {
    const { project, view, modules } = placed();
    const packages = ['vite', 'svelte', '@sveltejs/kit', '@sveltejs/adapter-node'];
    await linkTools(toolsLocation(project));
    for (const name of packages) expect(linked(join(view, name))).toBe(true);
    rmSync(view, { recursive: true, force: true });
    expect(existsSync(view)).toBe(false);
    for (const name of ['vite', 'svelte', '@sveltejs/kit', '@sveltejs/adapter-node'])
      expect(existsSync(join(modules, name, 'package.json'))).toBe(true);
    await linkTools(toolsLocation(project));
    for (const name of packages) expect(linked(join(view, name))).toBe(true);
    rmSync(project, { recursive: true, force: true });
    expect(existsSync(project)).toBe(false);
    for (const name of ['vite', 'svelte', '@sveltejs/kit', '@sveltejs/adapter-node'])
      expect(existsSync(join(modules, name, 'package.json'))).toBe(true);
  });

  it('asks whether it may still write only once any refresh ahead of it has ended, and changes nothing when not (#3826)', async () => {
    const { project, view } = placed();
    let go: (() => void) | null = null;
    const first = linkTools(toolsLocation(project), () => new Promise<void>((r) => (go = r)));
    let asked = 0;
    const refused = linkTools(toolsLocation(project), async () => {
      asked++;
      throw new Error('Canceled');
    });
    await vi.waitFor(() => expect(go).not.toBeNull());
    expect(asked).toBe(0);
    expect(existsSync(view)).toBe(false);
    go!();
    await first;
    const made = names(view);
    // By then another app has the project: the second changes nothing.
    await expect(refused).rejects.toThrow('Canceled');
    expect(asked).toBe(1);
    expect(names(view)).toEqual(made);
  });

  it('is nothing to make for tools in the project', async () => {
    const project = folder('so local site ', pkg('vite'));
    expect(toolsLocation(project).placement).toBe('project');
    expect(await toolsViewCurrent(toolsLocation(project))).toBe(true);
    await linkTools(toolsLocation(project));
    expect(linked(join(project, 'node_modules', 'vite'))).toBe(false);
  });
});
