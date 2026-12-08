/**
 * Issue 4395: reopening a settled project takes its website files as the last publication left them, proven by the
 * record that publication kept (reopen-record.ts), without generating them again or reading them back; anything the
 * record cannot prove falls back to the full publication, which decides as it always has.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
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
import { createStarterState } from '@catalogue/starters';
import { generateProject } from '@generator/index';
import { STATIC_PAGE_JS } from '@generator/static-pages';
import { ProjectSession } from '../../src/main/project/session';
import { stateToAuthoredSources } from '../../src/main/project/documents';
import { sha } from '../../src/main/project/fsutil';
import { REOPEN_RECORD, ReopenMemo, reopenKey, setReopenRecords } from '../../src/main/project/reopen-record';
import { setSiteIconRenderer, type SiteIconRenderer } from '../../src/main/project/site-icons';

const dirs: string[] = [];
const sessions: ProjectSession[] = [];
let profile: string;
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-reopen-'));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  profile = tmp();
  setReopenRecords({ id: 'test build', records: join(profile, 'reopen-records') });
  // Icons drawn at once, the same bytes for the same input, as the media worker draws them under one renderer.
  const draw: SiteIconRenderer = async (data, _mime, icons) => ({
    ok: true,
    icons: icons.map((i) => Buffer.from(`icon ${i.size} ${sha(data)}`))
  });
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

/** A project made and saved once, then closed: its record written by that save's publication. */
async function project(state: ProjectState = createStarterState('business', 'Reopen', false)) {
  const dir = tmp();
  const s = await ProjectSession.create(dir, state);
  // Files here were all written moments ago; waiting seconds for them to settle would only slow the test down.
  s.settleMs = 0;
  await new Promise((r) => setTimeout(r, 5));
  expect((await s.apply({ operations: [{ type: 'site.update', name: 'Reopened' }] }, { label: 'Rename' })).ok).toBe(true);
  await s.close();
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
  const website = (p: string) => p.startsWith('src/') || p.startsWith('static/') || (p.startsWith('dev:') && p !== 'dev:.clean-hashes.json');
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

/** A page of the site, by its generated file. */
const pageOf = (dir: string) => Object.keys(manifest(dir).files).find((p) => /^src\/routes\/.+\/\+page\.svelte$/.test(p))!;

describe('reopening a settled project (#4395)', () => {
  it('takes its website files as the last publication left them, generating nothing and reading none back', async () => {
    const dir = await project();
    // Opened again once every file has been left alone: the files the last save wrote are read once, since their stats
    // were too new to stand for them, and nothing is generated.
    later(10_000);
    const first = await open(dir);
    expect(first.generated).toBe(0);
    expect(first.s.conflicts).toEqual([]);
    expectFullOutput(dir, first.s);
    expect(first.s.cleanRecord).toBe(readFileSync(join(devRoot(dir), '.clean-hashes.json'), 'utf8'));
    await first.s.close();
    // The next opening takes every file by its stat alone.
    later(20_000);
    const second = await open(dir);
    expect(second.generated).toBe(0);
    expect(second.reads).toEqual([]);
    expect(second.s.conflicts).toEqual([]);
    expect(second.s.keptPageModules).toEqual(first.s.keptPageModules);
    expect(second.s.siteIconsPublished).toBe(first.s.siteIconsPublished);
  });

  it('leaves the first edit after it working as ever, reading and writing only what the edit changes', async () => {
    const dir = await project();
    later(10_000);
    await (await open(dir)).s.close();
    later(20_000);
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
    // Only files whose generated bytes changed are read before they are replaced: never every file of the site.
    const after = manifest(dir).files;
    const changed = Object.keys(after).filter((p) => after[p] !== before[p]);
    const generatedReads = reads.map((p) => relative(dir, p)).filter((p) => Object.hasOwn(before, p) && !p.startsWith('.'));
    expect(generatedReads.length).toBeLessThan(Object.keys(before).length / 2);
    for (const p of generatedReads) expect(changed).toContain(p);
  });

  it('falls back to the full publication for a generated file edited outside the app, even one its stat would hide', async () => {
    const dir = await project();
    const path = pageOf(dir);
    const file = join(dir, path);
    const was = statSync(file);
    // The same size, its modification time put back: only its change time says it changed.
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.replace(/[a-z]/, (c) => (c === 'x' ? 'y' : 'x')));
    utimesSync(file, was.atime, was.mtime);
    later(10_000);
    const { s, generated } = await open(dir);
    expect(generated).toBeGreaterThan(0);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path, kind: 'generated' }));
    expect(readFileSync(file, 'utf8')).not.toBe(text);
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
    const dir = await project();
    const module = pageModule(dir);
    // A loader beside a page served as plain HTML: the page runs as it says, and the generated module goes.
    writeFileSync(join(dir, dirname(module), '+page.server.js'), 'export const load = () => ({});\n');
    later(10_000);
    let opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(opened.s.keptPageModules).toEqual([module]);
    expect(existsSync(join(dir, module))).toBe(false);
    await opened.s.close();
    // A server hook of the project's own: SvelteKit runs one, so the generated one goes.
    expect(manifest(dir).files['src/hooks.server.js']).toBeDefined();
    writeFileSync(join(dir, 'src/hooks.server.ts'), 'export const handle = ({ event, resolve }) => resolve(event);\n');
    later(20_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(existsSync(join(dir, 'src/hooks.server.js'))).toBe(false);
    await opened.s.close();
    // That hook replaced by one at the generated hook's own path, which the app does not claim now: still the project's.
    rmSync(join(dir, 'src/hooks.server.ts'));
    writeFileSync(join(dir, 'src/hooks.server.js'), 'export const handle = ({ event, resolve }) => resolve(event);\n');
    later(30_000);
    opened = await open(dir);
    expect(opened.generated).toBeGreaterThan(0);
    expect(readFileSync(join(dir, 'src/hooks.server.js'), 'utf8')).toContain('resolve(event)');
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
    setReopenRecords(null);
    const dir = await project();
    expect(existsSync(join(dir, '.siteorigin', 'cache', REOPEN_RECORD))).toBe(false);
    later(10_000);
    expect((await open(dir)).generated).toBeGreaterThan(0);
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
    setReopenRecords({ id: 'another build', records: join(profile, 'reopen-records') });
    expect(reopenKey(memo, state, [], '2026-12-08')).not.toBe(key);
    setReopenRecords(null);
    expect(reopenKey(memo, state, [], '2026-12-08')).toBeNull();
  });
});
