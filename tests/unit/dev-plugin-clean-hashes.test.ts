/**
 * The preview serves the editor's instrumented variant of a generated file only while the project's own file is the one
 * the editor generated (.siteorigin/cache/dev/.clean-hashes.json). Each module load used to read and hash the project
 * file again; a digest is now kept while the file's stat stays the same and is old enough to stand for its bytes
 * (#4401), and anything that changes the file, its expected hash or where the cache leads still shows the edit. A
 * project file the editor names no hash for is never shadowed either: its variant stands in only for a file not written yet.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DIGESTS_KEPT, devPlugin } from '@runtime/dev-plugin';

/** Told of each read of a file through a handle, just after it; done with once it says it acted (the race below). */
const hooks = vi.hoisted(() => ({ afterRead: null as null | ((fd: number) => boolean) }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const readFileSync = ((path: unknown, ...rest: unknown[]) => {
    const out = (fs.readFileSync as (...args: unknown[]) => unknown)(path, ...rest);
    if (typeof path === 'number' && hooks.afterRead?.(path)) hooks.afterRead = null;
    return out;
  }) as typeof fs.readFileSync;
  return { ...fs, default: { ...fs, readFileSync }, readFileSync };
});

it('keeps a stale page options import alive across a switch to an interactive preview', async () => {
  const dir = temp();
  const plugin = devPlugin(dir);
  const rel = 'src/routes/about/+page.js';
  const file = join(dir, rel).replaceAll('\\', '/');
  expect(plugin.load(file)).toBeNull();
  put(dir, '.siteorigin/cache/dev/src/routes/about/+page.svelte', VARIANT);
  expect(await plugin.resolveId('/' + rel)).toBe(file);
  // SvelteKit's client loader still imports the old options until the numbered files are regenerated.
  const root = dir.replaceAll('\\', '/');
  const importer = root + '/.svelte-kit/generated/dev/client/nodes/5.js';
  const id = '../../../../../' + rel;
  expect(await plugin.resolveId(id, importer)).toBe(file);
  expect(await plugin.resolveId(id + '?raw', importer)).toBeNull();
  expect(await plugin.resolveId(id.replace('about', 'missing'), importer)).toBeNull();
  expect(await plugin.resolveId(id, root + '/src/lib/a/b/c/request.js')).toBeNull();
  expect(plugin.load(file)).toContain('export const csr = true;');
  expect(plugin.load(file + '?raw')).toBeNull();
  expect(await plugin.resolveId('/src/routes/../routes/about/+page.js')).toBeNull();
  put(dir, rel, 'export const prerender = true;');
  expect(await plugin.resolveId('/' + rel)).toBeNull();
  expect(await plugin.resolveId(id, importer)).toBeNull();
  expect(plugin.load(file)).toBeNull();
});

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const REL = 'src/lib/siteorigin/generated/hero.svelte';
const CLEAN = '<h1>Hero</h1>\n';
const VARIANT = '<h1 data-so-node="n1">Hero</h1>\n';
const MANIFEST = '.siteorigin/cache/dev/.clean-hashes.json';

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  hooks.afterRead = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function temp(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-cleanhash-')));
  dirs.push(dir);
  return dir;
}

function put(dir: string, rel: string, text: string) {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
}

/** Replaces a file as an editor saving atomically does: a new file renamed over the old one. */
function replace(dir: string, rel: string, text: string) {
  const tmp = join(dir, `${rel}.tmp`);
  writeFileSync(tmp, text);
  renameSync(tmp, join(dir, rel));
}

/** Every file's stat is taken as long settled: the clock is moved well past the files just written. */
function settle() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 60_000);
}

/** The clock at `ms` after a file was last changed: under the settle time, its stat cannot stand for its bytes yet. */
function after(file: string, ms: number) {
  const st = statSync(file, { bigint: true });
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Number((st.ctimeNs > st.mtimeNs ? st.ctimeNs : st.mtimeNs) / 1_000_000n) + ms);
}

/**
 * Waits out the file system's timestamp tick (a few milliseconds on Linux, a second on some disks), so a write now is
 * told apart from the last by its times, as any write is once a stat has settled.
 */
function nextTick(dir: string) {
  const probe = join(dir, '.tick');
  writeFileSync(probe, '0');
  const first = statSync(probe, { bigint: true }).mtimeNs;
  // Timed by the performance clock: the tests move Date.
  const until = performance.now() + 5000;
  for (let i = 1; statSync(probe, { bigint: true }).mtimeNs === first; i++) {
    if (performance.now() > until) throw new Error('The file system’s timestamps did not move on.');
    writeFileSync(probe, String(i % 10));
  }
}

/** A project with generated components and their variants, and a plugin counting what it hashes. */
function project(clean = CLEAN, others: string[] = []) {
  const dir = temp();
  const files: Record<string, string> = {};
  for (const rel of [REL, ...others]) {
    const text = rel === REL ? clean : `${clean}<!-- ${rel} -->\n`;
    put(dir, rel, text);
    put(dir, `.siteorigin/cache/dev/${rel}`, VARIANT);
    files[rel] = sha(text);
  }
  put(dir, MANIFEST, JSON.stringify(files));
  const counts = { outsideHashes: 0, outsideHashedBytes: 0 };
  const plugin = devPlugin(dir, (name, by = 1) => void (counts[name] += by));
  const load = (query = '', rel = REL) => plugin.load(`${dir}/${rel}${query}`);
  return { dir, plugin, load, counts, files };
}

describe('clean-file digests across preview module loads', () => {
  it('hashes a settled clean file once across the server-rendered and client loads of a page', () => {
    const { load, counts } = project();
    settle();
    // Readiness probing, the server render and the browser's own import (with a version stamp) all load the module.
    expect(load()).toBe(VARIANT);
    expect(load('?v=3f9a1c2e')).toBe(VARIANT);
    expect(load()).toBe(VARIANT);
    expect(counts).toEqual({ outsideHashes: 1, outsideHashedBytes: Buffer.byteLength(CLEAN) });
  });

  it('keeps a digest only for a stat old enough to stand for its bytes, and uses it only while it is', () => {
    const { dir, load, counts } = project();
    // Read as soon as it was written: hashed on every load, never kept.
    after(join(dir, REL), 0);
    expect(load()).toBe(VARIANT);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(2);
    // Once it has settled, hashed once more and kept.
    after(join(dir, REL), 60_000);
    expect(load()).toBe(VARIANT);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
    // A clock set back to when it changed no longer lets the kept digest stand for it.
    after(join(dir, REL), 0);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(4);
  });

  it('shows an edit made outside the app in place of the variant, and the variant again once it is undone', () => {
    const { dir, load } = project();
    settle();
    expect(load()).toBe(VARIANT);
    // The same number of bytes, so only the file's times tell the edit apart.
    nextTick(dir);
    writeFileSync(join(dir, REL), CLEAN.replace('Hero', 'Hera'));
    expect(load()).toBeNull();
    // The edited file's digest is kept too, and still says it is not the one generated.
    expect(load()).toBeNull();
    nextTick(dir);
    writeFileSync(join(dir, REL), CLEAN);
    expect(load()).toBe(VARIANT);
  });

  it('shows a file replaced atomically outside the app as edited', () => {
    const { dir, load, counts } = project();
    settle();
    expect(load()).toBe(VARIANT);
    replace(dir, REL, CLEAN.replace('Hero', 'Hera'));
    expect(load()).toBeNull();
    // Put back as generated, as a new file: hashed again, and the variant served.
    replace(dir, REL, CLEAN);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
  });

  it('never takes bytes read before the path was led to another file for that file’s', () => {
    const { dir, load, counts } = project();
    const folder = join(dir, dirname(REL));
    if (process.platform === 'win32') {
      // NTFS refuses to move a folder with an open file. Move its junction instead: the same path changes
      // underneath the read while the file the handle points to, including its change time, stays untouched.
      const target = join(dir, 'before');
      renameSync(folder, target);
      symlinkSync(target, folder, 'junction');
    }
    settle();
    // Just after its bytes were read, the file's folder is moved aside and another put in its place, holding an edited
    // file of as many bytes: the file read, and its stat, are untouched, so only looking at the path again tells.
    const { dev, ino } = statSync(join(dir, REL), { bigint: true });
    let swaps = 0;
    hooks.afterRead = (fd) => {
      const st = fstatSync(fd, { bigint: true });
      if (st.dev !== dev || st.ino !== ino) return false;
      swaps++;
      renameSync(folder, join(dir, 'moved-aside'));
      put(dir, REL, CLEAN.replace('Hero', 'Hera'));
      return true;
    };
    expect(load()).toBeNull();
    expect(swaps).toBe(1);
    expect(counts.outsideHashes).toBe(1);
    expect(load()).toBeNull();
    expect(counts.outsideHashes).toBe(1);
  });

  it('shows something that is not a regular file in a generated file’s place as edited', () => {
    const cold = project();
    rmSync(join(cold.dir, REL));
    mkdirSync(join(cold.dir, REL));
    settle();
    expect(cold.load()).toBeNull();
    const warm = project();
    expect(warm.load()).toBe(VARIANT);
    rmSync(join(warm.dir, REL));
    mkdirSync(join(warm.dir, REL));
    expect(warm.load()).toBeNull();
  });

  it('keeps a bounded number of digests, letting go of the least recently used', () => {
    const others = Array.from({ length: DIGESTS_KEPT }, (_, i) => `src/lib/siteorigin/generated/c${i}.svelte`);
    const { load, counts } = project(CLEAN, others);
    settle();
    // As many as are kept, the first used again before one more comes.
    for (const rel of [REL, ...others.slice(0, -1)]) expect(load('', rel)).toBe(VARIANT);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT);
    expect(load('', others.at(-1))).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT + 1);
    // The one used least recently was let go of; the first, used since, is still kept.
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT + 1);
    expect(load('', others[1])).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT + 1);
    expect(load('', others[0])).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT + 2);
  });

  it('never shadows a file deleted outside the app with the variant', () => {
    const cold = project();
    rmSync(join(cold.dir, REL));
    settle();
    expect(cold.load()).toBeNull();
    const { dir, load } = project();
    expect(load()).toBe(VARIANT);
    rmSync(join(dir, REL));
    expect(load()).toBeNull();
    // Written again with other bytes, then as generated.
    nextTick(dir);
    put(dir, REL, CLEAN.replace('Hero', 'Hera'));
    expect(load()).toBeNull();
    nextTick(dir);
    writeFileSync(join(dir, REL), CLEAN);
    expect(load()).toBe(VARIANT);
  });

  it('lets go of a digest when a publication changes or drops what the editor expects of its file, and keeps the rest', () => {
    const other = 'src/lib/siteorigin/generated/footer.svelte';
    const { dir, load, counts, files } = project(CLEAN, [other]);
    settle();
    expect(load()).toBe(VARIANT);
    expect(load('', other)).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(2);
    // A publication that changes the file names its new hash before the file lands: the old file is not the new one.
    const next = CLEAN.replace('Hero', 'Heroes');
    replace(dir, MANIFEST, JSON.stringify({ ...files, [REL]: sha(next) }));
    expect(load()).toBeNull();
    expect(counts.outsideHashes).toBe(3);
    expect(load('', other)).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
    replace(dir, REL, next);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(4);
    // One that stops naming a file lets go of its digest: named again, the file is read again.
    replace(dir, MANIFEST, JSON.stringify({ [REL]: sha(next) }));
    expect(load('', other)).toBeNull();
    replace(dir, MANIFEST, JSON.stringify({ [REL]: sha(next), [other]: files[other] }));
    expect(load('', other)).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(5);
  });

  it('reads a manifest replaced with the same modification time', () => {
    const { dir, load } = project();
    const when = new Date('2025-01-01T00:00:00Z');
    utimesSync(join(dir, MANIFEST), when, when);
    const was = statSync(join(dir, MANIFEST)).mtimeMs;
    settle();
    expect(load()).toBe(VARIANT);
    replace(dir, MANIFEST, JSON.stringify({ [REL]: sha('something else') }));
    utimesSync(join(dir, MANIFEST), when, when);
    expect(statSync(join(dir, MANIFEST)).mtimeMs).toBe(was);
    expect(load()).toBeNull();
  });

  it('keeps each project’s manifest to its own plugin', () => {
    const when = new Date('2025-01-01T00:00:00Z');
    const a = project();
    const b = project(CLEAN.replace('Hero', 'Other'));
    utimesSync(join(a.dir, MANIFEST), when, when);
    utimesSync(join(b.dir, MANIFEST), when, when);
    expect(a.load()).toBe(VARIANT);
    expect(b.load()).toBe(VARIANT);
    expect(a.load()).toBe(VARIANT);
  });

  it('shadows no project file the editor names no hash for, and starts again from a manifest written later', () => {
    const { dir, load, counts, files } = project();
    settle();
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(1);
    rmSync(join(dir, MANIFEST));
    expect(load()).toBeNull();
    // Written again as it was: nothing kept from before it went is trusted.
    put(dir, MANIFEST, JSON.stringify(files));
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(2);
    // A file named with something other than a hash is not vouched for either.
    replace(dir, MANIFEST, JSON.stringify({ [REL]: 7 }));
    expect(load()).toBeNull();
  });

  it('lets a variant stand in for a file a publication has not written yet', () => {
    const { dir, plugin } = project();
    settle();
    // A publication adding a file writes its variant, then the hashes, then the file: until the hashes name it, only
    // the variant is there.
    const rel = 'src/lib/siteorigin/generated/new-section.svelte';
    put(dir, `.siteorigin/cache/dev/${rel}`, VARIANT);
    expect(plugin.load(`${dir}/${rel}`)).toBe(VARIANT);
    // Anything there with no hash named for it is the project's own: a link to nothing, or a file.
    symlinkSync(join(dir, 'nowhere.svelte'), join(dir, rel));
    expect(plugin.load(`${dir}/${rel}`)).toBeNull();
    rmSync(join(dir, rel));
    put(dir, rel, CLEAN);
    expect(plugin.load(`${dir}/${rel}`)).toBeNull();
  });

  it('checks a file named in another case against the hash the editor names for it, only while it is that file', () => {
    const { dir, load } = project();
    settle();
    const alias = REL.replace('hero.svelte', 'Hero.svelte');
    if (existsSync(join(dir, alias))) {
      // A disk that ignores case: the file and its variant are found by either name, and checked as the file named.
      expect(load('', alias)).toBe(VARIANT);
      replace(dir, alias, CLEAN.replace('Hero', 'Hera'));
      expect(load('', alias)).toBeNull();
      // Gone by either name: deleted, never stood in for.
      rmSync(join(dir, REL));
      expect(load('', alias)).toBeNull();
    } else {
      // A disk that tells case apart: a file by the other name, even with the same bytes, is another file, its own.
      put(dir, alias, CLEAN);
      put(dir, `.siteorigin/cache/dev/${alias}`, VARIANT);
      expect(load('', alias)).toBeNull();
      expect(load()).toBe(VARIANT);
    }
  });

  it('forgets a digest when the watcher reports its file changed or removed, and only that one', () => {
    const other = 'src/lib/siteorigin/generated/footer.svelte';
    const { dir, plugin, load, counts } = project(CLEAN, [other]);
    settle();
    expect(load()).toBe(VARIANT);
    expect(load('', other)).toBe(VARIANT);
    const watchChange = plugin.watchChange as (id: string, change: { event: string }) => void;
    watchChange(join(dir, REL), { event: 'update' });
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
    watchChange(join(dir, REL), { event: 'delete' });
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(4);
    watchChange(join(dir, REL), { event: 'create' });
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(5);
    // Anything else the watcher sees leaves the digests kept.
    watchChange(join(dir, 'src/lib/other.svelte'), { event: 'update' });
    watchChange(join(dir, '.siteorigin/cache/dev', REL), { event: 'update' });
    expect(load()).toBe(VARIANT);
    expect(load('', other)).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(5);
  });

  it('refuses a variant whose folder now leads out of the project, though its file is unchanged', () => {
    const { dir, load } = project();
    settle();
    expect(load()).toBe(VARIANT);
    // The variant's folder moved elsewhere and linked back: the file itself, and its stat, are the same.
    const outside = temp();
    const folder = join(dir, '.siteorigin/cache/dev/src/lib');
    renameSync(folder, join(outside, 'lib'));
    symlinkSync(join(outside, 'lib'), folder);
    expect(load()).toBeNull();
  });

  it('reads no manifest from outside the editor’s cache', () => {
    const { dir, load, files } = project();
    settle();
    expect(load()).toBe(VARIANT);
    // A link to hashes elsewhere in the project, right as they are, is never read: nothing vouches for the file.
    put(dir, 'hashes.json', JSON.stringify(files));
    rmSync(join(dir, MANIFEST));
    symlinkSync(join(dir, 'hashes.json'), join(dir, MANIFEST));
    expect(load()).toBeNull();
    // Nor is one whose cache folder was moved out of the project and linked back.
    rmSync(join(dir, MANIFEST));
    put(dir, MANIFEST, JSON.stringify(files));
    expect(load()).toBe(VARIANT);
    const outside = temp();
    renameSync(join(dir, '.siteorigin/cache'), join(outside, 'cache'));
    symlinkSync(join(outside, 'cache'), join(dir, '.siteorigin/cache'));
    expect(load()).toBeNull();
  });
});
