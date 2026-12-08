/**
 * The preview serves the editor's instrumented variant of a generated file only while the project's own file is the one
 * the editor generated (.siteorigin/cache/dev/.clean-hashes.json). Each module load used to read and hash the project
 * file again; a digest is now kept while the file's stat stays the same and is old enough to stand for its bytes
 * (#4401), and anything that changes the file, its expected hash or where the cache leads still shows the edit.
 */
import { createHash } from 'node:crypto';
import {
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

  it('hashes again while the file’s stat is too new to stand for its bytes', () => {
    const { load, counts } = project();
    expect(load()).toBe(VARIANT);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(2);
  });

  it('shows an edit made outside the app in place of the variant, and the variant again once it is undone', () => {
    const { dir, load } = project();
    settle();
    expect(load()).toBe(VARIANT);
    // The same number of bytes, so only the file's times tell the edit apart.
    writeFileSync(join(dir, REL), CLEAN.replace('Hero', 'Hera'));
    expect(load()).toBeNull();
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

  it('never keeps bytes read before a rename for the file that replaced them', () => {
    const { dir, load, counts } = project();
    settle();
    // Replaced, with as many bytes, just after its old bytes were read: they were never the new file's.
    const { ino } = statSync(join(dir, REL));
    hooks.afterRead = (fd) => {
      if (fstatSync(fd).ino !== ino) return false;
      replace(dir, REL, CLEAN.replace('Hero', 'Hera'));
      return true;
    };
    expect(load()).toBeNull();
    expect(load()).toBeNull();
    expect(counts.outsideHashes).toBe(1);
  });

  it('shows something that is not a regular file in a generated file’s place as edited', () => {
    const { dir, load } = project();
    settle();
    expect(load()).toBe(VARIANT);
    rmSync(join(dir, REL));
    mkdirSync(join(dir, REL));
    expect(load()).toBeNull();
  });

  it('keeps a bounded number of digests, letting go of the least recently used', () => {
    const others = Array.from({ length: DIGESTS_KEPT }, (_, i) => `src/lib/siteorigin/generated/c${i}.svelte`);
    const { load, counts } = project(CLEAN, others);
    settle();
    for (const rel of [REL, ...others]) expect(load('', rel)).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT + 1);
    // The first was let go of to keep the last; the last is still kept.
    expect(load()).toBe(VARIANT);
    expect(load('', others.at(-1))).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(DIGESTS_KEPT + 2);
  });

  it('never shadows a file deleted outside the app with the variant', () => {
    const { dir, load } = project();
    settle();
    expect(load()).toBe(VARIANT);
    rmSync(join(dir, REL));
    expect(load()).toBeNull();
    put(dir, REL, CLEAN);
    expect(load()).toBe(VARIANT);
  });

  it('lets go of a digest when a publication changes what the editor expects of its file, and keeps the rest', () => {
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
    expect(load('', other)).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
    replace(dir, REL, next);
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(4);
  });

  it('reads a manifest replaced with the same modification time', () => {
    const { dir, load } = project();
    const when = new Date('2025-01-01T00:00:00Z');
    utimesSync(join(dir, MANIFEST), when, when);
    expect(load()).toBe(VARIANT);
    replace(dir, MANIFEST, JSON.stringify({ [REL]: sha('something else') }));
    utimesSync(join(dir, MANIFEST), when, when);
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

  it('serves the variant without a manifest, and reads one written later', () => {
    const { dir, load } = project();
    settle();
    rmSync(join(dir, MANIFEST));
    expect(load()).toBe(VARIANT);
    put(dir, MANIFEST, JSON.stringify({ [REL]: sha('something else') }));
    expect(load()).toBeNull();
  });

  it('forgets a digest when the watcher reports its file changed or removed', () => {
    const { dir, plugin, load, counts } = project();
    settle();
    expect(load()).toBe(VARIANT);
    const watchChange = plugin.watchChange as (id: string, change: { event: string }) => void;
    watchChange(join(dir, REL), { event: 'update' });
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(2);
    watchChange(join(dir, REL), { event: 'delete' });
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
    // Anything else the watcher sees leaves the digest kept.
    watchChange(join(dir, 'src/lib/other.svelte'), { event: 'update' });
    watchChange(join(dir, '.siteorigin/cache/dev', REL), { event: 'update' });
    expect(load()).toBe(VARIANT);
    expect(counts.outsideHashes).toBe(3);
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
    const { dir, load } = project();
    settle();
    expect(load()).toBe(VARIANT);
    // A manifest that is a link elsewhere is never read: what it says of the file does not count.
    const outside = temp();
    put(outside, 'hashes.json', JSON.stringify({ [REL]: sha('something else') }));
    rmSync(join(dir, MANIFEST));
    symlinkSync(join(outside, 'hashes.json'), join(dir, MANIFEST));
    expect(load()).toBe(VARIANT);
    // Nor is one whose cache folder was moved out of the project and linked back.
    rmSync(join(dir, MANIFEST));
    put(dir, MANIFEST, JSON.stringify({ [REL]: sha('something else') }));
    renameSync(join(dir, '.siteorigin/cache'), join(outside, 'cache'));
    symlinkSync(join(outside, 'cache'), join(dir, '.siteorigin/cache'));
    expect(load()).toBeNull();
  });
});
