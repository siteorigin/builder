/**
 * Issue 4395: reopening a settled project takes its website files as the last publication left them, proven by the
 * record that publication kept (reopen-record.ts), without generating them again or reading them back; anything the
 * record cannot prove falls back to the full publication, which decides as it always has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  linkSync,
  mkdtempSync,
  promises as fsp,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative as nativeRelative, sep } from 'node:path';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { createStarterState } from '@catalogue/starters';
import { generateProject, packFileCopies } from '@generator/index';
import { STATIC_PAGE_JS } from '@generator/static-pages';
import { yieldsToOwnFile } from '@generator/host-redirects';
import { ProjectSession } from '../../src/main/project/session';
import { stateToAuthoredSources } from '../../src/main/project/documents';
import { sha } from '../../src/main/project/fsutil';
import { packFileInfo } from '../../src/main/packs/files';
import { REOPEN_RECORD, ReopenMemo, reopenKey, setReopenRecords } from '../../src/main/project/reopen-record';
import { setSiteIconRenderer, SITE_ICON_PATHS, type SiteIconRenderer } from '../../src/main/project/site-icons';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
let profile: string;
/** How many times the icons were drawn. */
let draws = 0;
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-reopen-'));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  profile = tmp();
  setReopenRecords({ id: 'test build', records: join(profile, 'reopen-records') });
  // Icons drawn at once, the same bytes for the same input, as the media worker draws them under one renderer.
  draws = 0;
  const draw: SiteIconRenderer = async (data, _mime, icons) => {
    draws++;
    return { ok: true, icons: icons.map((i) => Buffer.from(`icon ${i.size} ${sha(data)}`)) };
  };
  setSiteIconRenderer(draw, { id: 'test renderer', records: join(profile, 'site-icons') });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  setReopenRecords(null);
  setSiteIconRenderer(null);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const realNow = Date.now.bind(Date);
/** The clock `ms` ahead of the real one, as if every file had been left alone that long. */
const later = (ms: number) => vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ms);
const relative = (from: string, to: string) => nativeRelative(from, to).split(sep).join('/');
const devRoot = (dir: string) => join(dir, '.siteorigin', 'cache', 'dev');
const manifest = (dir: string) =>
  JSON.parse(readFileSync(join(dir, 'siteorigin', 'generated-manifest.json'), 'utf8')) as {
    files: Record<string, string>;
    pending?: Record<string, string>;
  };

/**
 * A project made, closed, then opened once its files were left alone (the clock moved on) and closed again: that
 * opening's full publication, reading every file, keeps the record the next opening takes. (A project as a starter
 * makes it holds its pages and components in another order than it reads them back in, so the first opening after it
 * was made is always a full one.)
 */
async function project(state: ProjectState = createStarterState('business', 'Reopen', false)) {
  const dir = tmp();
  const s = await ProjectSession.create(dir, state);
  await s.close();
  later(5_000);
  const opened = await open(dir);
  expect(opened.generated).toBeGreaterThan(0);
  await opened.s.close();
  sessions.splice(sessions.indexOf(opened.s), 1);
  return dir;
}

/**
 * Open the project in `dir`, noting how many times the session generated the website and which generated files (and
 * preview variants, as `dev:`) it read.
 */
async function open(dir: string) {
  const generate = vi.spyOn(ProjectSession.prototype as unknown as { generate: (...a: unknown[]) => unknown }, 'generate');
  const reads: string[] = [];
  const name = (p: unknown) => {
    const abs = String(p);
    return abs.startsWith(devRoot(dir)) ? 'dev:' + relative(devRoot(dir), abs) : relative(dir, abs);
  };
  const open = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof fsp.open>>>;
  const opened = new Map<number, string>();
  const spy = vi.spyOn(fsp, 'open').mockImplementation((async (p: unknown, ...rest: unknown[]) => {
    const handle = await open(p, ...rest);
    opened.set(handle.fd, name(p));
    return handle;
  }) as typeof fsp.open);
  const probe = await open(join(dir, 'siteorigin', 'site.json'), 'r');
  const proto = Object.getPrototypeOf(probe) as { readFile: (...a: unknown[]) => Promise<unknown> };
  await probe.close();
  const readFile = proto.readFile;
  const readSpy = vi.spyOn(proto, 'readFile').mockImplementation(function (this: { fd: number }, ...a: unknown[]) {
    reads.push(opened.get(this.fd) ?? '?');
    return readFile.apply(this, a);
  });
  const s = await ProjectSession.open(dir, 'test');
  sessions.push(s);
  const generated = generate.mock.calls.length;
  for (const m of [generate, spy, readSpy]) m.mockRestore();
  const website = (p: string) =>
    p.startsWith('src/') || p.startsWith('static/') || (p.startsWith('dev:') && p !== 'dev:.clean-hashes.json');
  return { s, generated, reads: reads.filter(website) };
}

/** Every generated file on disk is what a full generation of the session's state gives. */
function expectFullOutput(dir: string, s: ProjectSession) {
  const authored = new Set(stateToAuthoredSources(s.state).keys());
  const kept = new Set(s.keptPageModules);
  for (const [path, content] of generateProject(s.state))
    if (!authored.has(path) && !kept.has(path)) expect(readFileSync(join(dir, path), 'utf8'), path).toBe(content);
  for (const [path, content] of generateProject(s.state, { instrument: true }))
    if (!authored.has(path) && !kept.has(path)) expect(readFileSync(join(devRoot(dir), path), 'utf8'), path).toBe(content);
}

/** A page's route module the generation writes for a page served as plain HTML. */
function pageModule(dir: string): string {
  const found = Object.keys(manifest(dir).files).find(
    (p) => /^src\/routes\/(?:.+\/)?\+page\.js$/.test(p) && readFileSync(join(dir, p), 'utf8') === STATIC_PAGE_JS
  );
  expect(found).toBeDefined();
  return found!;
}

/** The business starter with a landing page that asks for plain HTML, which it gets: nothing on it needs scripts. */
function landing(): ProjectState {
  const page = { kind: 'page' as const, id: 'pg_landing' };
  return applyOperations(createStarterState('business', 'Plain Studio', false), [
    { type: 'page.create', pageId: page.id, title: 'Landing', route: '/landing/' },
    { type: 'node.insert', owner: page, componentId: 'hero.centered', index: 0 } as EditOperation,
    { type: 'page.update', pageId: page.id, showHeader: false, preferStaticHtml: true }
  ]).state;
}

/** A page of the site, by its generated file. */
const pageOf = (dir: string) => Object.keys(manifest(dir).files).find((p) => /^src\/routes\/.+\/\+page\.svelte$/.test(p))!;

describe('reopening a settled project (#4395)', () => {
  it('takes its website files as the last publication left them, generating nothing and reading none back', async () => {
    const dir = await project();
    const record = readFileSync(join(dir, '.siteorigin', 'cache', REOPEN_RECORD), 'utf8');
    later(10_000);
    const first = await open(dir);
    expect(first.generated).toBe(0);
    expect(first.reads).toEqual([]);
    expect(first.s.conflicts).toEqual([]);
    expect(first.s.keptPageModules).toEqual([]);
    expect(first.s.siteIconsPublished).not.toBeNull();
    expectFullOutput(dir, first.s);
    // What the preview reads is the session's, unwritten: a server started as the project opened is taken over.
    expect(first.s.cleanRecord).toBe(readFileSync(join(devRoot(dir), '.clean-hashes.json'), 'utf8'));
    expect(readFileSync(join(dir, '.siteorigin', 'cache', REOPEN_RECORD), 'utf8')).toBe(record);
    // An edit's publication writes a few files, whose stats are too new to stand for them yet: the next opening reads
    // those (and only those) once, and still generates nothing.
    first.s.settleMs = 0;
    const page = Object.values(first.s.state.pages).find((p) => p.title !== 'Home') ?? Object.values(first.s.state.pages)[0];
    expect(
      (await first.s.apply({ operations: [{ type: 'page.update', pageId: page.id, title: 'Renamed page' }] }, { label: 'Rename' })).ok
    ).toBe(true);
    await first.s.close();
    later(20_000);
    const second = await open(dir);
    expect(second.generated).toBe(0);
    const files = Object.keys(manifest(dir).files).length;
    expect(second.reads.length).toBeGreaterThan(0);
    expect(second.reads.length).toBeLessThan(files / 2);
    expectFullOutput(dir, second.s);
    await second.s.close();
    // Their stats, read then, went in: the next opening reads none.
    later(30_000);
    const third = await open(dir);
    expect(third.generated).toBe(0);
    expect(third.reads).toEqual([]);
  });

  it('leaves the first edit after it working as ever, reading and writing only what the edit changes', async () => {
    const dir = await project();
    later(10_000);
    const { s, generated } = await open(dir);
    expect(generated).toBe(0);
    s.settleMs = 0;
    const page = Object.values(s.state.pages).find((p) => p.title !== 'Home') ?? Object.values(s.state.pages)[0];
    const reads: string[] = [];
    const readFile = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof fsp.open>>>;
    vi.spyOn(fsp, 'open').mockImplementation((async (p: unknown, ...rest: unknown[]) => {
      reads.push(String(p));
      return readFile(p, ...rest);
    }) as typeof fsp.open);
    const before = manifest(dir).files;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: page.id, title: 'Renamed page' }] }, { label: 'Rename' })).ok).toBe(
      true
    );
    vi.restoreAllMocks();
    expect(s.conflicts).toEqual([]);
    expectFullOutput(dir, s);
    // Only files whose generated bytes changed are read before they are replaced, never every file of the site; and
    // the icons, once, to take them as the drawing the record of them names (recallSiteIcons).
    const after = manifest(dir).files;
    const changed = Object.keys(after).filter((p) => after[p] !== before[p]);
    const generatedReads = reads.map((p) => relative(dir, p)).filter((p) => Object.hasOwn(before, p) && !SITE_ICON_PATHS.includes(p));
    expect(generatedReads.length).toBeLessThan(Object.keys(before).length / 2);
    for (const p of generatedReads) expect(changed).toContain(p);
  });

  it('falls back to the full publication for a generated file edited outside the app, even one its stat would hide', async () => {
    const dir = await project();
    const path = pageOf(dir);
    const file = join(dir, path);
    // Its modification time set to a whole second, which can be put back exactly; the next opening reads it once and
    // takes it, its new stat with it.
    const second = Math.floor(realNow() / 1000) - 60;
    utimesSync(file, second, second);
    later(10_000);
    let opened = await open(dir);
    expect(opened.generated).toBe(0);
    await opened.s.close();
    const was = statSync(file, { bigint: true });
    // Edited in place at the same size, its modification time put back: only its change time says it changed.
    const edited = readFileSync(file, 'utf8').replace(/[a-z]/, (c) => (c === 'x' ? 'y' : 'x'));
    writeFileSync(file, edited);
    utimesSync(file, second, second);
    const now = statSync(file, { bigint: true });
    expect([now.dev, now.ino, now.size, now.mtimeNs]).toEqual([was.dev, was.ino, was.size, was.mtimeNs]);
    expect(now.ctimeNs).not.toBe(was.ctimeNs);
    later(20_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(opened.s.conflicts).toContainEqual(expect.objectContaining({ path, kind: 'generated' }));
    expect(readFileSync(file, 'utf8')).toBe(edited);
  });

  it('falls back to the full publication when a file it read is not the file found there after', async () => {
    const dir = await project();
    const file = join(dir, pageOf(dir));
    // Its stat changed, so the opening reads it: the read comes back with the right bytes, but of another file than the
    // one at its path (a folder on the way swapped for the read and back).
    const second = Math.floor(realNow() / 1000) - 60;
    utimesSync(file, second, second);
    type ReadHash = (abs: string, keep?: unknown) => Promise<{ hash: string | null; stamp: string | null }>;
    const proto = ProjectSession.prototype as unknown as { readHash: ReadHash };
    const readHash = proto.readHash;
    let swapped = false;
    vi.spyOn(proto, 'readHash').mockImplementation(async function (this: unknown, abs: string, keep?: unknown) {
      const got = await readHash.call(this, abs, keep);
      if (abs !== file || swapped || !got.stamp) return got;
      swapped = true;
      return { ...got, stamp: got.stamp.replace(/^\d+/, (dev) => String(Number(dev) + 1)) };
    });
    later(10_000);
    const { s, generated } = await open(dir);
    expect(swapped).toBe(true);
    expect(generated).toBeGreaterThan(0);
    expect(s.conflicts).toEqual([]);
  });

  it('falls back to the full publication for a generated file or preview variant deleted while it was closed', async () => {
    const dir = await project();
    const path = pageOf(dir);
    rmSync(join(dir, path));
    later(10_000);
    let opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(opened.s.conflicts).toEqual([]);
    expectFullOutput(dir, opened.s);
    await opened.s.close();
    rmSync(join(devRoot(dir), path));
    later(20_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expectFullOutput(dir, opened.s);
  });

  it('falls back to the full publication for a route loader or server hook of the project’s own added while it was closed', async () => {
    const dir = await project(landing());
    const module = pageModule(dir);
    // A loader beside a page served as plain HTML: the page runs as it says, and the generated module goes.
    writeFileSync(join(dir, dirname(module), '+page.server.js'), 'export const load = () => ({});\n');
    later(10_000);
    let opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(opened.s.keptPageModules).toEqual([module]);
    expect(existsSync(join(dir, module))).toBe(false);
    await opened.s.close();
    // Taken as it is by the next opening, the loader with it.
    later(20_000);
    opened = await open(dir);
    expect(opened.generated).toBe(0);
    expect(opened.s.keptPageModules).toEqual([module]);
    await opened.s.close();
    // A preview variant of the kept module put back: the publication removes it, so no opening takes the record over it.
    writeFileSync(join(devRoot(dir), module), STATIC_PAGE_JS);
    later(25_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(existsSync(join(devRoot(dir), module))).toBe(false);
    await opened.s.close();
    // A server hook of the project's own: SvelteKit runs one, so the generated one goes.
    expect(manifest(dir).files['src/hooks.server.js']).toBeDefined();
    const hook = 'export const handle = ({ event, resolve }) => resolve(event);\n';
    writeFileSync(join(dir, 'src/hooks.server.ts'), hook);
    later(30_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(existsSync(join(dir, 'src/hooks.server.js'))).toBe(false);
    await opened.s.close();
    later(40_000);
    opened = await open(dir);
    expect(opened.generated).toBe(0);
    await opened.s.close();
    // That hook replaced by one at the generated hook's own path, which the app no longer claims: the project's own.
    rmSync(join(dir, 'src/hooks.server.ts'));
    writeFileSync(join(dir, 'src/hooks.server.js'), hook);
    later(50_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'src/hooks.server.js'), 'utf8')).toBe(hook);
    expect(manifest(dir).files['src/hooks.server.js']).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    'falls back to the full publication when a folder on the way became a link, even to the very same files',
    async () => {
      const dir = await project();
      // The same files, under the same inodes, reached through a link: every file's stat is as recorded.
      renameSync(join(dir, 'src', 'routes'), join(dir, 'routes-moved'));
      symlinkSync(join(dir, 'routes-moved'), join(dir, 'src', 'routes'), 'dir');
      later(10_000);
      const { generated } = await open(dir);
      expect(generated).toBeGreaterThan(0);
    }
  );

  it('falls back to the full publication after one that stopped part way, which finishes it', async () => {
    const dir = await project();
    const path = pageOf(dir);
    // A publication that claimed a newer version of a page (pending) and wrote it before stopping.
    const landed = readFileSync(join(dir, path), 'utf8') + '\n<!-- a newer version -->\n';
    writeFileSync(join(dir, path), landed);
    const m = manifest(dir);
    writeFileSync(
      join(dir, 'siteorigin', 'generated-manifest.json'),
      JSON.stringify({ ...m, pending: { [path]: sha(landed) } }, null, 2) + '\n'
    );
    later(10_000);
    const { s, generated } = await open(dir);
    expect(generated).toBeGreaterThan(0);
    // The page the stopped publication left was the app's own: replaced, not reported, and nothing pending any more.
    expect(s.conflicts).toEqual([]);
    expect(manifest(dir).pending).toBeUndefined();
    expectFullOutput(dir, s);
  });

  it('falls back to the full publication once a file of the project’s own it gave way to becomes what it generates', async () => {
    const dir = await project();
    const m = manifest(dir);
    const path = Object.keys(m.files).find(yieldsToOwnFile);
    expect(path).toBeDefined();
    const file = join(dir, path!);
    const generatedText = readFileSync(file, 'utf8');
    // The project's own file there, which the app does not claim: given way to, unnamed.
    writeFileSync(file, '# The project’s own\n');
    const { [path!]: _gone, ...rest } = m.files;
    void _gone;
    writeFileSync(join(dir, 'siteorigin', 'generated-manifest.json'), JSON.stringify({ ...m, files: rest }, null, 2) + '\n');
    later(10_000);
    let opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(opened.s.conflicts).toEqual([]);
    expect(manifest(dir).files[path!]).toBeUndefined();
    await opened.s.close();
    later(20_000);
    opened = await open(dir);
    expect(opened.generated).toBe(0);
    await opened.s.close();
    // Now exactly what the app generates there: the full publication claims it as its own again.
    writeFileSync(file, generatedText);
    later(30_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(manifest(dir).files[path!]).toBe(sha(generatedText));
  });

  it.skipIf(process.platform === 'win32')(
    'falls back to the full publication when the record the preview reads became a link, even to the same text',
    async () => {
      const dir = await project();
      const record = join(devRoot(dir), '.clean-hashes.json');
      const outside = join(tmp(), 'clean-hashes.json');
      writeFileSync(outside, readFileSync(record));
      rmSync(record);
      symlinkSync(outside, record);
      later(10_000);
      const { s, generated } = await open(dir);
      expect(generated).toBeGreaterThan(0);
      expect(s.cleanRecord).toBe(readFileSync(record, 'utf8'));
    }
  );

  it('takes the record the preview reads under another name too, as the full publication leaves it', async () => {
    const dir = await project();
    linkSync(join(devRoot(dir), '.clean-hashes.json'), join(tmp(), 'clean-hashes.json'));
    later(10_000);
    expect((await open(dir)).generated).toBe(0);
  });

  it('takes no record it cannot prove this app wrote, or whose icons it cannot recall', async () => {
    const dir = await project();
    const record = join(dir, '.siteorigin', 'cache', REOPEN_RECORD);
    const text = readFileSync(record, 'utf8');
    // The record changed, however well formed: this app's digest of it no longer matches.
    writeFileSync(record, text.trimEnd() + ' \n');
    later(10_000);
    let opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    await opened.s.close();
    // Written again by that full publication: taken by the next opening.
    later(20_000);
    opened = await open(dir);
    expect(opened.generated).toBe(0);
    await opened.s.close();
    // The record of the icons gone from the app's profile: the full publication draws them again.
    rmSync(join(profile, 'site-icons'), { recursive: true, force: true });
    later(30_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
  });

  it('keeps no record without a build to name, and takes none then', async () => {
    // One kept by a build that named itself is not taken by one that cannot.
    const kept = await project();
    const record = readFileSync(join(kept, '.siteorigin', 'cache', REOPEN_RECORD), 'utf8');
    setReopenRecords(null);
    later(10_000);
    expect((await open(kept)).generated).toBeGreaterThan(0);
    // Left as it is: a build that keeps none neither writes nor removes one.
    expect(readFileSync(join(kept, '.siteorigin', 'cache', REOPEN_RECORD), 'utf8')).toBe(record);
    const dir = await project();
    expect(existsSync(join(dir, '.siteorigin', 'cache', REOPEN_RECORD))).toBe(false);
  });

  it('falls back to the full publication when a theme font the website copies changed in its pack, even at the same size', async () => {
    const state = createStarterState('business', 'Reopen', false);
    const [font] = packFileCopies(state);
    expect(font).toBeDefined();
    const info = packFileInfo(font.pack, font.file)!;
    const original = info.abs;
    // The pack's file as a copy the test can change, as a pack's files can be after it was loaded.
    const copy = join(tmp(), 'font');
    writeFileSync(copy, readFileSync(original));
    info.abs = copy;
    try {
      const dir = await project(state);
      later(10_000);
      let opened = await open(dir);
      expect(opened.generated).toBe(0);
      await opened.s.close();
      const bytes = readFileSync(copy);
      bytes[bytes.length - 1] ^= 0xff;
      writeFileSync(copy, bytes);
      later(20_000);
      opened = await open(dir);
      expect(opened.generated).toBeGreaterThan(0);
      // The copy the project holds stays, still claimed; the record of the preview's own files no longer names it.
      expect(manifest(dir).files[font.path]).toBe(info.sha256);
      expect(JSON.parse(opened.s.cleanRecord!)[font.path]).toBeUndefined();
    } finally {
      info.abs = original;
    }
  });

  it('readies the icons for an export after it without drawing them again or publishing anything', async () => {
    const dir = await project();
    later(10_000);
    const { s, generated } = await open(dir);
    expect(generated).toBe(0);
    const drawn = draws;
    const generate = vi.spyOn(ProjectSession.prototype as unknown as { generate: (...a: unknown[]) => unknown }, 'generate');
    await s.prepareSiteIcons();
    expect(await s.refreshSiteIcons()).toMatchObject({ published: true, drawing: false });
    expect(draws).toBe(drawn);
    expect(generate).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform === 'win32')('writes and removes no record through a cache folder that is a link elsewhere', async () => {
    const theirs = 'not the app’s\n';
    /** The project's cache folder moved elsewhere, a link to it in its place, and a file of the record's name there. */
    const linkCache = (dir: string) => {
      const elsewhere = join(tmp(), 'cache');
      renameSync(join(dir, '.siteorigin', 'cache'), elsewhere);
      symlinkSync(elsewhere, join(dir, '.siteorigin', 'cache'), 'dir');
      writeFileSync(join(elsewhere, REOPEN_RECORD), theirs);
      return join(elsewhere, REOPEN_RECORD);
    };
    // Opened with the link there: the full publication keeps no record through it.
    const linked = await project();
    const outside = linkCache(linked);
    later(10_000);
    expect((await open(linked)).generated).toBeGreaterThan(0);
    expect(readFileSync(outside, 'utf8')).toBe(theirs);
    // The link put there while a session that took the record is open: a conflict leaves no record to keep, and the
    // one it took is not removed through the link.
    const dir = await project();
    later(20_000);
    const { s, generated } = await open(dir);
    expect(generated).toBe(0);
    const there = linkCache(dir);
    writeFileSync(join(dir, pageOf(dir)), 'edited outside\n');
    await s.checkGeneratedFiles();
    expect(s.conflicts.length).toBeGreaterThan(0);
    expect(readFileSync(there, 'utf8')).toBe(theirs);
  });

  it('keeps no record while a generated file is in conflict, and removes the one it had', async () => {
    const dir = await project();
    const record = join(dir, '.siteorigin', 'cache', REOPEN_RECORD);
    expect(existsSync(record)).toBe(true);
    const path = pageOf(dir);
    writeFileSync(join(dir, path), 'edited outside\n');
    later(10_000);
    const { s } = await open(dir);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path }));
    expect(existsSync(record)).toBe(false);
  });

  it('names every input in its key', () => {
    const memo = new ReopenMemo();
    const state = createStarterState('business', 'Key', false);
    const key = reopenKey(memo, state, [], '2026-12-08');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(reopenKey(memo, state, [], '2026-12-08')).toBe(key);
    expect(reopenKey(memo, state, [], '2026-12-09')).not.toBe(key);
    expect(reopenKey(memo, state, ['src/lib/siteorigin/custom/Missing.svelte'], '2026-12-08')).not.toBe(key);
    const renamed: ProjectState = { ...state, site: { ...state.site, name: 'Another' } };
    expect(reopenKey(memo, renamed, [], '2026-12-08')).not.toBe(key);
    // The same documents read in another order.
    const reordered: ProjectState = { ...state, pages: Object.fromEntries(Object.entries(state.pages).reverse()) };
    expect(reopenKey(memo, reordered, [], '2026-12-08')).not.toBe(key);
    const components: ProjectState = { ...state, components: Object.fromEntries(Object.entries(state.components).reverse()) };
    expect(reopenKey(memo, components, [], '2026-12-08')).not.toBe(key);
    setReopenRecords({ id: 'another build', records: join(profile, 'reopen-records') });
    expect(reopenKey(memo, state, [], '2026-12-08')).not.toBe(key);
    setReopenRecords(null);
    expect(reopenKey(memo, state, [], '2026-12-08')).toBeNull();
  });
});
