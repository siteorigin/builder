import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative as nativeRelative, sep } from 'node:path';
import type { InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { isSampleFinding } from '@pipeline/sample-content';
import type { Diagnostic } from '@pipeline/validate';
import { generateProject, packFileCopies, pageFile } from '@generator/index';
import { ProjectSession, statTrusted, type SessionEvent } from '../../src/main/project/session';
import { stateToAuthoredSources } from '../../src/main/project/documents';
import { packFileInfo, readPackFile } from '../../src/main/packs/files';

const dirs: string[] = [];
/** A path relative to a folder as the project names its files, with forward slashes on every platform. */
const relative = (from: string, to: string) => nativeRelative(from, to).split(sep).join('/');
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** An 18-page site, open in a session that trusts a file's stat as soon as it has been read once. */
async function make() {
  let state = createStarterState('business', 'Publish', false);
  const [, about, contact] = state.site.pageOrder;
  for (let i = 0; i < 15; i++)
    state = applyOperations(state, [{ type: 'page.duplicate', pageId: i % 2 ? about : contact, title: `Service ${i}` }]).state;
  const dir = mkdtempSync(join(tmpdir(), 'so-publish-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, state);
  // Files here were all written moments ago; waiting seconds for them to settle would only slow the test down.
  s.settleMs = 0;
  return { dir, s, about, contact };
}

const page = (id: string) => ({ kind: 'page' as const, id });
function headingEdit(s: ProjectState, pageId: string, value: string): EditOperation {
  const inst = Object.values(s.pages[pageId].nodes).find(
    (n) => n.kind === 'instance' && Object.values(s.components[n.definitionId].properties).some((p) => p.type === 'string')
  ) as InstanceNode;
  const prop = Object.entries(s.components[inst.definitionId].properties).find(([, p]) => p.type === 'string')![0];
  return { type: 'instance.setProp', owner: page(pageId), nodeId: inst.id, prop, value };
}

/** What `fn` reads and replaces among generated files, as project-relative paths (dev variants under `dev:`). */
async function watchFiles(dir: string, fn: () => Promise<unknown>) {
  const devRoot = join(dir, '.siteorigin', 'cache', 'dev');
  const name = (p: unknown) => {
    const abs = String(p);
    if (abs.startsWith(devRoot)) return 'dev:' + relative(devRoot, abs);
    return relative(dir, abs);
  };
  const reads: string[] = [];
  const replaced: string[] = [];
  const readFile = fsp.readFile.bind(fsp);
  const open = fsp.open.bind(fsp) as typeof fsp.open;
  const rename = fsp.rename.bind(fsp);
  vi.spyOn(fsp, 'readFile').mockImplementation(((p: Parameters<typeof fsp.readFile>[0], ...rest: unknown[]) => {
    reads.push(name(p));
    return (readFile as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
  }) as typeof fsp.readFile);
  // Bytes read through a handle count against the path it was opened on; a handle only asked for its stat does not.
  const opened = new Map<number, string>();
  vi.spyOn(fsp, 'open').mockImplementation((async (p: Parameters<typeof fsp.open>[0], ...rest: unknown[]) => {
    const handle = await (open as (...a: unknown[]) => Promise<Awaited<ReturnType<typeof fsp.open>>>)(p, ...rest);
    opened.set(handle.fd, name(p));
    return handle;
  }) as typeof fsp.open);
  const probe = await open(join(dir, 'siteorigin', 'site.json'), 'r');
  const handleProto = Object.getPrototypeOf(probe) as { readFile: (...a: unknown[]) => Promise<unknown> };
  await probe.close();
  const handleRead = handleProto.readFile;
  vi.spyOn(handleProto, 'readFile').mockImplementation(function (this: { fd: number }, ...a: unknown[]) {
    reads.push(opened.get(this.fd) ?? '?');
    return handleRead.apply(this, a);
  });
  vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
    replaced.push(name(to));
    return rename(from, to);
  });
  await fn();
  vi.restoreAllMocks();
  return { reads, replaced };
}

/** Every generated file on disk is what a full generation of the session's state gives. */
function expectFullOutput(dir: string, s: ProjectSession) {
  const authored = new Set(stateToAuthoredSources(s.state).keys());
  for (const [path, content] of generateProject(s.state))
    if (!authored.has(path)) expect(readFileSync(join(dir, path), 'utf8'), path).toBe(content);
  for (const [path, content] of generateProject(s.state, { instrument: true }))
    if (!authored.has(path)) expect(readFileSync(join(dir, '.siteorigin', 'cache', 'dev', path), 'utf8'), path).toBe(content);
}

describe('publishing only what an edit changes (#183)', () => {
  it('reads, writes and reports only the edited page among the generated files', async () => {
    const { dir, s, about } = await make();
    // The first edits after opening look at every file once.
    for (const v of ['Warm one', 'Warm two'])
      expect((await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v })).ok).toBe(true);
    // The theme's font files, copied in beside the generated text, are looked at the same way.
    const copies = packFileCopies(s.state).map((c) => c.path);
    expect(copies.length).toBeGreaterThan(0);
    const generated = new Set([...generateProject(s.state).keys(), ...copies].flatMap((p) => [p, 'dev:' + p]));
    let event: SessionEvent | undefined;
    s.on('changed', (e: SessionEvent) => (event = e));
    const { reads, replaced } = await watchFiles(dir, () =>
      s.apply({ operations: [headingEdit(s.state, about, 'A new heading')] }, { label: 'Edit heading' })
    );
    const aboutFile = pageFile(s.state.pages[about]);
    // The edited page is read once, to be sure no one else changed it before it is replaced; nothing else is.
    expect(reads.filter((p) => generated.has(p))).toEqual([aboutFile]);
    expect(replaced.filter((p) => generated.has(p)).sort()).toEqual([aboutFile, 'dev:' + aboutFile].sort());
    expect(event?.changedFiles).toEqual([aboutFile]);
    expectFullOutput(dir, s);
  });

  it('reads no theme font from its pack for an edit that changes none, and reads it again to put back a copy that went', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const copies = packFileCopies(s.state);
    const source = (c: (typeof copies)[number]) => packFileInfo(c.pack, c.file)!.abs;
    const sources = new Set(copies.map(source));
    expect(sources.size).toBe(copies.length);
    /** The pack files `fn` opens (each read of one opens it, to check it is still the file the pack lists). */
    const packOpens = async (fn: () => Promise<unknown>) => {
      const open = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
      const opened: string[] = [];
      vi.spyOn(fsp, 'open').mockImplementation(((p: unknown, ...rest: unknown[]) => {
        if (sources.has(String(p))) opened.push(String(p));
        return open(p, ...rest);
      }) as typeof fsp.open);
      await fn();
      vi.restoreAllMocks();
      return opened;
    };
    expect(
      await packOpens(() => s.apply({ operations: [headingEdit(s.state, about, 'No font changed')] }, { label: 'Edit heading' }))
    ).toEqual([]);
    // A copy that went is read from its pack again, checked as ever, and put back byte for byte.
    const gone = copies[0];
    rmSync(join(dir, gone.path));
    expect(await packOpens(() => s.apply({ operations: [headingEdit(s.state, about, 'Font back')] }, { label: 'Edit heading' }))).toEqual([
      source(gone)
    ]);
    expect(readFileSync(join(dir, gone.path)).equals(await readPackFile(gone.pack, gone.file))).toBe(true);
    // Written just now, it is read once more by the next publication before its stat stands for its bytes, but not from its pack.
    expect(
      await packOpens(() => s.apply({ operations: [headingEdit(s.state, about, 'Font settled')] }, { label: 'Edit heading' }))
    ).toEqual([]);
    // A copy edited outside the app is never mistaken for the pack's: the pack is read, and the copy kept as theirs.
    const edited = copies[1];
    writeFileSync(join(dir, edited.path), Buffer.from('wOF2 my own'));
    expect(await packOpens(() => s.apply({ operations: [headingEdit(s.state, about, 'Font edited')] }, { label: 'Edit heading' }))).toEqual(
      [source(edited)]
    );
    expect(readFileSync(join(dir, edited.path)).toString()).toBe('wOF2 my own');
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: edited.path, kind: 'generated' }));
    expectFullOutput(dir, s);
  });

  it('reads a font from its pack once, as it is copied in, not again in the save after', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const before = new Set(packFileCopies(s.state).map((c) => c.path));
    const opened: string[] = [];
    const open = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    vi.spyOn(fsp, 'open').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      opened.push(String(p));
      return open(p, ...rest);
    }) as typeof fsp.open);
    // A theme font the site did not use: its faces are read from the pack, checked, and copied in.
    expect(
      (
        await s.apply(
          { operations: [{ type: 'token.set', tokenId: 'font.display', value: "'Lora Variable', 'Lora', Georgia, serif" }] },
          { label: 'Choose font' }
        )
      ).ok
    ).toBe(true);
    const lora = packFileCopies(s.state).filter((c) => !before.has(c.path));
    expect(lora.length).toBeGreaterThan(0);
    const sources = new Set(lora.map((c) => packFileInfo(c.pack, c.file)!.abs));
    expect(opened.filter((p) => sources.has(p)).sort()).toEqual([...sources].sort());
    // The save right after reads none of them from the pack again; each copy is the pack's file, byte for byte.
    opened.length = 0;
    expect((await s.apply({ operations: [headingEdit(s.state, about, 'After the font')] }, { label: 'Edit heading' })).ok).toBe(true);
    vi.restoreAllMocks();
    expect(opened.filter((p) => sources.has(p))).toEqual([]);
    for (const c of lora) expect(readFileSync(join(dir, c.path)).equals(await readPackFile(c.pack, c.file)), c.path).toBe(true);
    expectFullOutput(dir, s);
  });

  it('still keeps and reports an untouched route edited outside the app', async () => {
    const { dir, s, about, contact } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[contact]);
    const file = join(dir, rel);
    // The same length, so only the file's times tell it changed.
    const external = readFileSync(file, 'utf8').replace('Generated', 'Hand-made');
    expect(external.length).toBe(readFileSync(file, 'utf8').length);
    writeFileSync(file, external);
    await s.apply({ operations: [headingEdit(s.state, about, 'After the outside edit')] }, { label: 'Edit heading' });
    expect(readFileSync(file, 'utf8')).toBe(external);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
    // The preview shows the external version, as the exported site would.
    expect(existsSync(join(dir, '.siteorigin', 'cache', 'dev', rel))).toBe(false);
    // Reported on every later save too, and restored on request.
    await s.apply({ operations: [headingEdit(s.state, about, 'Later')] }, { label: 'Edit heading' });
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
    await s.restoreGeneratedFile(rel);
    expect(s.conflicts.some((c) => c.path === rel)).toBe(false);
    expectFullOutput(dir, s);
  });

  it('notices a file replaced outside the app even when its size and times match', async () => {
    const { dir, s, about, contact } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[contact]);
    const file = join(dir, rel);
    const before = await fsp.stat(file);
    // Saved by an editor that writes a new file and renames it into place, keeping the old times.
    const external = readFileSync(file, 'utf8').replace('Generated', 'Hand-made');
    writeFileSync(file + '.new', external);
    await fsp.utimes(file + '.new', before.atime, before.mtime);
    await fsp.rename(file + '.new', file);
    await s.apply({ operations: [headingEdit(s.state, about, 'After the swap')] }, { label: 'Edit heading' });
    expect(readFileSync(file, 'utf8')).toBe(external);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
  });

  it('puts back a generated file that was deleted, and a deleted preview variant', async () => {
    const { dir, s, about, contact } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[contact]);
    rmSync(join(dir, rel));
    rmSync(join(dir, '.siteorigin', 'cache', 'dev', rel));
    let event: SessionEvent | undefined;
    s.on('changed', (e: SessionEvent) => (event = e));
    await s.apply({ operations: [headingEdit(s.state, about, 'After the delete')] }, { label: 'Edit heading' });
    expect(event?.changedFiles).toContain(rel);
    expectFullOutput(dir, s);
  });

  it('reads a file before replacing or removing it, whatever its stat says', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const [edited, removed] = s.state.site.pageOrder.slice(3, 5);
    const files = [edited, removed].map((id) => join(dir, pageFile(s.state.pages[id])));
    // Changed outside the app by something that leaves the stat as it was (a clock set back, a remote disk).
    const stats = new Map(await Promise.all(files.map(async (f) => [f, await fsp.stat(f, { bigint: true })] as const)));
    const external = files.map((f) => readFileSync(f, 'utf8').replace('Generated', 'Hand-made'));
    files.forEach((f, i) => writeFileSync(f, external[i]));
    const stat = fsp.stat.bind(fsp);
    vi.spyOn(fsp, 'stat').mockImplementation(((p: string, ...rest: unknown[]) =>
      stats.has(p) ? Promise.resolve(stats.get(p)) : (stat as (...a: unknown[]) => unknown)(p, ...rest)) as typeof fsp.stat);
    // Its page changes, so its file would be replaced; the other page goes, so its file would be removed.
    await s.apply({ operations: [headingEdit(s.state, edited, 'Replaced?')] }, { label: 'Edit heading' });
    await s.apply(
      { operations: [{ type: 'page.remove', pageId: removed, replacementPageId: about } as EditOperation] },
      { label: 'Remove page' }
    );
    vi.restoreAllMocks();
    files.forEach((f, i) => expect(readFileSync(f, 'utf8')).toBe(external[i]));
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: relative(dir, files[0]), kind: 'generated' }));
  });

  it('reads a file whose generated bytes change, even when its stat says it already holds them', async () => {
    const { dir, s, about, contact } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[contact]);
    const file = join(dir, rel);
    // Someone writes exactly what the next edit will generate; it is reported, and read (and remembered) as theirs.
    const next = applyOperations(s.state, [headingEdit(s.state, contact, 'Later')]).state;
    writeFileSync(file, generateProject(next).get(rel)!);
    // Left alone long enough for its stat to stand for its bytes once read.
    await new Promise((r) => setTimeout(r, 20));
    await s.apply({ operations: [headingEdit(s.state, about, 'Read it')] }, { label: 'Edit heading' });
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel }));
    // Keeping it touches it once, for the preview; the next save reads it again and remembers it.
    await new Promise((r) => setTimeout(r, 20));
    await s.apply({ operations: [headingEdit(s.state, about, 'Read it again')] }, { label: 'Edit heading' });
    const remembered = await fsp.stat(file, { bigint: true });
    // Then changes it again, leaving its stat as it was.
    const external = readFileSync(file, 'utf8').replace('Generated', 'Hand-made');
    writeFileSync(file, external);
    const stat = fsp.stat.bind(fsp);
    vi.spyOn(fsp, 'stat').mockImplementation(((p: string, ...rest: unknown[]) =>
      p === file ? Promise.resolve(remembered) : (stat as (...a: unknown[]) => unknown)(p, ...rest)) as typeof fsp.stat);
    // The edit that generates those first bytes still looks at the file, and finds it changed.
    await s.apply({ operations: [headingEdit(s.state, contact, 'Later')] }, { label: 'Edit heading' });
    vi.restoreAllMocks();
    expect(readFileSync(file, 'utf8')).toBe(external);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
  });

  /** Runs `during` while the new version of `file` is being written, before it takes the path. */
  function whileWriting(file: string, during: () => void) {
    const open = fsp.open.bind(fsp) as (...a: unknown[]) => Promise<unknown>;
    let fired = false;
    vi.spyOn(fsp, 'open').mockImplementation((async (p: string, flags?: unknown, ...rest: unknown[]) => {
      if (!fired && flags === 'wx' && dirname(String(p)) === dirname(file) && String(p).endsWith('.tmp')) {
        fired = true;
        during();
      }
      return open(p, flags, ...rest);
    }) as typeof fsp.open);
    return () => fired;
  }

  it('keeps a save made while its replacement was being written', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[about]);
    const file = join(dir, rel);
    const saved = readFileSync(file, 'utf8').replace('Generated', 'Hand-made');
    const fired = whileWriting(file, () => writeFileSync(file, saved));
    await s.apply({ operations: [headingEdit(s.state, about, 'Mine?')] }, { label: 'Edit heading' });
    vi.restoreAllMocks();
    expect(fired()).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe(saved);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
    expect(existsSync(join(dir, '.siteorigin', 'cache', 'dev', rel))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('keeps a link put in place of a file while its replacement was being written', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[about]);
    const file = join(dir, rel);
    const fired = whileWriting(file, () => {
      rmSync(file);
      symlinkSync(join(dir, 'nowhere.svelte'), file);
    });
    await s.apply({ operations: [headingEdit(s.state, about, 'Linked?')] }, { label: 'Edit heading' });
    vi.restoreAllMocks();
    expect(fired()).toBe(true);
    expect(lstatSync(file).isSymbolicLink()).toBe(true);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
  });

  /** Moves the folder of `rel` out of the project and leaves a link to it in its place: its files are the very same. */
  function linkOut(dir: string, rel: string) {
    const outside = mkdtempSync(join(tmpdir(), 'so-outside-'));
    dirs.push(outside);
    const folder = dirname(join(dir, rel));
    const moved = join(outside, 'moved');
    renameSync(folder, moved);
    symlinkSync(moved, folder);
    return join(moved, basename(rel));
  }

  it.skipIf(process.platform === 'win32')(
    'refuses a save while an untouched route reaches out of the project through a link made since it opened',
    async () => {
      const { dir, s, about, contact } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      const file = linkOut(dir, pageFile(s.state.pages[contact]));
      const before = readFileSync(file, 'utf8');
      await expect(s.apply({ operations: [headingEdit(s.state, about, 'Through a link?')] }, { label: 'Edit heading' })).rejects.toThrow(
        /escapes the project through a link/
      );
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'never replaces a file through a link put in place of its folder after it was looked at',
    async () => {
      const { dir, s, about } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      const rel = pageFile(s.state.pages[about]);
      let file = '';
      let before = '';
      // While the claim on the new files is being written, after every file was looked at, the page's folder is moved
      // out of the project and a link to it left in its place.
      const fired = whileWriting(join(dir, 'siteorigin', 'generated-manifest.json'), () => {
        file = linkOut(dir, rel);
        before = readFileSync(file, 'utf8');
      });
      await expect(s.apply({ operations: [headingEdit(s.state, about, 'Through a link?')] }, { label: 'Edit heading' })).rejects.toThrow(
        /escapes the project through a link/
      );
      vi.restoreAllMocks();
      expect(fired()).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'never replaces a file through a link put in place of its folder while its replacement was being written',
    async () => {
      const { dir, s, about } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      const rel = pageFile(s.state.pages[about]);
      let file = '';
      let before = '';
      const fired = whileWriting(join(dir, rel), () => {
        file = linkOut(dir, rel);
        before = readFileSync(file, 'utf8');
      });
      await expect(s.apply({ operations: [headingEdit(s.state, about, 'Through a link?')] }, { label: 'Edit heading' })).rejects.toThrow(
        /escapes the project through a link/
      );
      vi.restoreAllMocks();
      expect(fired()).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(before);
      // Nor is the new version left beside it.
      expect(readdirSync(dirname(file))).toEqual([basename(file)]);
    }
  );

  it('keeps a file put in place of a generated folder, and still saves', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[about]);
    const folder = dirname(join(dir, rel));
    // While the claim on the new files is being written, the page's folder becomes a file.
    const fired = whileWriting(join(dir, 'siteorigin', 'generated-manifest.json'), () => {
      rmSync(folder, { recursive: true });
      writeFileSync(folder, 'in the way');
    });
    expect((await s.apply({ operations: [headingEdit(s.state, about, 'Blocked?')] }, { label: 'Edit heading' })).ok).toBe(true);
    vi.restoreAllMocks();
    expect(fired()).toBe(true);
    expect(readFileSync(folder, 'utf8')).toBe('in the way');
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
  });

  it('still replaces a file that was only touched meanwhile', async () => {
    const { dir, s, about } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[about]);
    const file = join(dir, rel);
    const later = new Date(Date.now() + 5000);
    const fired = whileWriting(file, () => utimesSync(file, later, later));
    await s.apply({ operations: [headingEdit(s.state, about, 'Touched')] }, { label: 'Edit heading' });
    vi.restoreAllMocks();
    expect(fired()).toBe(true);
    expect(s.conflicts.some((c) => c.path === rel)).toBe(false);
    expectFullOutput(dir, s);
  });

  it.skipIf(process.platform === 'win32')(
    'leaves a pipe at a generated path alone instead of waiting on it',
    async () => {
      const { dir, s, about, contact } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      const rel = pageFile(s.state.pages[contact]);
      rmSync(join(dir, rel));
      execFileSync('mkfifo', [join(dir, rel)]);
      expect((await s.apply({ operations: [headingEdit(s.state, contact, 'Piped')] }, { label: 'Edit heading' })).ok).toBe(true);
      expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
      await expect(s.restoreGeneratedFile(rel)).rejects.toThrow(/could not be read/);
    },
    10_000
  );

  it('compares the bytes on disk, not the text they decode to', async () => {
    const { dir, s, about, contact } = await make();
    // A heading holding the replacement character, which invalid bytes also decode to.
    await s.apply({ operations: [headingEdit(s.state, contact, 'Before \uFFFD after')] }, { label: 'Odd heading' });
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const rel = pageFile(s.state.pages[contact]);
    const file = join(dir, rel);
    const bytes = readFileSync(file);
    const at = bytes.indexOf(Buffer.from('\uFFFD'));
    expect(at).toBeGreaterThan(0);
    const external = Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff, 0xfe, 0xfd]), bytes.subarray(at + 3)]);
    expect(external.toString('utf8')).toBe(bytes.toString('utf8').replace('\uFFFD', '\uFFFD\uFFFD\uFFFD'));
    const sameText = Buffer.concat([bytes.subarray(0, at), Buffer.from([0xff]), bytes.subarray(at + 3)]);
    expect(sameText.toString('utf8')).toBe(bytes.toString('utf8'));
    writeFileSync(file, sameText);
    await s.apply({ operations: [headingEdit(s.state, about, 'After the bytes')] }, { label: 'Edit heading' });
    expect(readFileSync(file).equals(sameText)).toBe(true);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: rel, kind: 'generated' }));
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'leaves a file it cannot read as it is, reported, and never restores over it',
    async () => {
      const { dir, s, about, contact } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      const [, , , other] = s.state.site.pageOrder;
      const rels = [contact, other].map((id) => pageFile(s.state.pages[id]));
      const before = rels.map((r) => readFileSync(join(dir, r), 'utf8'));
      rels.forEach((r) => chmodSync(join(dir, r), 0o000));
      try {
        // One page changes; the other goes. Neither file is read, replaced or removed, and the save still succeeds.
        expect((await s.apply({ operations: [headingEdit(s.state, contact, 'Unreadable')] }, { label: 'Edit heading' })).ok).toBe(true);
        expect(s.conflicts).toContainEqual(
          expect.objectContaining({ path: rels[0], kind: 'generated', reason: expect.stringMatching(/could not be read/) })
        );
        expect(
          (
            await s.apply(
              { operations: [{ type: 'page.remove', pageId: other, replacementPageId: about } as EditOperation] },
              { label: 'Remove page' }
            )
          ).ok
        ).toBe(true);
        expect(existsSync(join(dir, rels[1]))).toBe(true);
        await expect(s.restoreGeneratedFile(rels[0])).rejects.toThrow(/could not be read/);
      } finally {
        rels.forEach((r) => chmodSync(join(dir, r), 0o644));
      }
      rels.forEach((r, i) => expect(readFileSync(join(dir, r), 'utf8')).toBe(before[i]));
    }
  );

  it('reads a file again when anything in its stat differs, its inode included', async () => {
    const { dir, s, about, contact } = await make();
    for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
    const file = join(dir, pageFile(s.state.pages[contact]));
    const warmed = await fsp.stat(file, { bigint: true });
    const external = readFileSync(file, 'utf8').replace('Generated', 'Hand-made');
    writeFileSync(file, external);
    // A different file now, with the same size and times as the one read before.
    const swapped = { dev: warmed.dev, ino: warmed.ino + 1n, size: warmed.size, mtimeNs: warmed.mtimeNs, ctimeNs: warmed.ctimeNs };
    const stat = fsp.stat.bind(fsp);
    vi.spyOn(fsp, 'stat').mockImplementation(((p: string, ...rest: unknown[]) =>
      p === file ? Promise.resolve(swapped) : (stat as (...a: unknown[]) => unknown)(p, ...rest)) as typeof fsp.stat);
    await s.apply({ operations: [headingEdit(s.state, about, 'After the swap')] }, { label: 'Edit heading' });
    vi.restoreAllMocks();
    expect(readFileSync(file, 'utf8')).toBe(external);
    expect(s.conflicts).toContainEqual(expect.objectContaining({ path: relative(dir, file), kind: 'generated' }));
  });

  it('trusts a stat only once the file has settled, and never one without a change time of its own', () => {
    const now = Date.parse('2026-11-24T10:00:00Z');
    const ns = (ms: number, extra = 0) => BigInt(ms) * 1_000_000n + BigInt(extra);
    expect(statTrusted({ mtimeNs: ns(now - 10_000, 123), ctimeNs: ns(now - 9_000, 456) }, now, 3000)).toBe(true);
    // Changed moments ago: a later change could share its timestamps.
    expect(statTrusted({ mtimeNs: ns(now - 10_000, 123), ctimeNs: ns(now - 1_000, 456) }, now, 3000)).toBe(false);
    expect(statTrusted({ mtimeNs: ns(now - 1_000, 123), ctimeNs: ns(now - 10_000, 456) }, now, 3000)).toBe(false);
    // Times ahead of this clock (another machine's disk) are never trusted.
    expect(statTrusted({ mtimeNs: ns(now + 60_000), ctimeNs: ns(now + 60_000, 1) }, now, 3000)).toBe(false);
    // Exactly at the threshold is not past it.
    expect(statTrusted({ mtimeNs: ns(now - 3000, 1), ctimeNs: ns(now - 3000, 2) }, now, 3000)).toBe(false);
    // SSHFS and FAT report the modification time as the change time, in whole seconds.
    expect(statTrusted({ mtimeNs: ns(now - 60_000), ctimeNs: ns(now - 60_000) }, now, 3000)).toBe(false);
    expect(statTrusted({ mtimeNs: ns(now - 60_000), ctimeNs: ns(now - 59_000) }, now, 3000)).toBe(true);
  });

  it('works out the checks a snapshot shows once per state, and again for a new one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-publish-'));
    dirs.push(dir);
    const pictured = await ProjectSession.create(dir, createStarterState('business', 'Pictures', true));
    const usages = pictured.assetUsages();
    const [assetId, count] = Object.entries(usages).find(([, n]) => n > 0)!;
    const home = pictured.state.pages[pictured.state.site.homePageId];
    const user = Object.values(home.nodes).find((n) => JSON.stringify(n).includes(`"${assetId}"`))!;
    expect(
      (await pictured.apply({ operations: [{ type: 'node.remove', owner: page(home.id), nodeId: user.id }] }, { label: 'Remove section' }))
        .ok
    ).toBe(true);
    expect(pictured.assetUsages()[assetId] ?? 0).toBeLessThan(count);
  });

  it('works out the checks a snapshot shows once per state', async () => {
    const { s, about } = await make();
    const diagnostics = s.diagnostics();
    const usages = s.assetUsages();
    const updates = s.themeUpdates();
    expect(s.diagnostics()).toBe(diagnostics);
    expect(s.assetUsages()).toBe(usages);
    expect(s.themeUpdates()).toBe(updates);
    const edit = headingEdit(s.state, about, 'Changed') as Extract<EditOperation, { type: 'instance.setProp' }>;
    await s.apply({ operations: [edit] }, { label: 'Edit heading' });
    expect(s.diagnostics()).not.toBe(diagnostics);
    // The edit writes over the starter's sample text in that field (#1640), and changes nothing else Project health says.
    const at = (d: Diagnostic) => isSampleFinding(d) && d.nodeId === edit.nodeId && d.site?.includes(`"prop":"${edit.prop}"`);
    expect(diagnostics.some(at)).toBe(true);
    expect(s.diagnostics()).toEqual(diagnostics.filter((d) => !at(d)));
    expect(s.assetUsages()).not.toBe(usages);
    // With no theme update to offer, an edit that changed only a page keeps the answer it had (#966).
    expect(s.themeUpdates()).toBe(updates);
  });

  describe("the record of which files are the app's own (#4394)", () => {
    const record = (dir: string) => join(dir, '.siteorigin', 'cache', 'dev', '.clean-hashes.json');
    const publishAgain = (s: ProjectSession) =>
      (s as unknown as { publishGenerated(initial: boolean): Promise<string[]> }).publishGenerated(false);
    const recordWrites = (replaced: string[]) => replaced.filter((p) => p === 'dev:.clean-hashes.json');
    /** One publication made while the record is as `prepare` leaves it, and what it replaced. */
    async function publishAfter(prepare: (dir: string, text: string) => void) {
      const { dir, s, about } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      prepare(dir, readFileSync(record(dir), 'utf8'));
      const { replaced } = await watchFiles(dir, () => publishAgain(s));
      return { dir, s, replaced };
    }

    it('writes it when a generated file changed, and leaves it alone when its bytes are already there', async () => {
      const { dir, s, about } = await make();
      for (const v of ['Warm one', 'Warm two']) await s.apply({ operations: [headingEdit(s.state, about, v)] }, { label: v });
      const changed = await watchFiles(dir, () => s.apply({ operations: [headingEdit(s.state, about, 'Another')] }, { label: 'Edit' }));
      expect(recordWrites(changed.replaced)).toHaveLength(1);
      const before = readFileSync(record(dir), 'utf8');
      // Publishing again with no generated change keeps the record, and its mtime for the preview server.
      const stamp = statSync(record(dir)).mtimeMs;
      const same = await watchFiles(dir, () => publishAgain(s));
      expect(recordWrites(same.replaced)).toEqual([]);
      expect(readFileSync(record(dir), 'utf8')).toBe(before);
      expect(statSync(record(dir)).mtimeMs).toBe(stamp);
    });

    it('writes it again when it is missing, tampered with, or a link', async () => {
      for (const prepare of [
        (dir: string) => rmSync(record(dir)),
        (dir: string, text: string) => writeFileSync(record(dir), text.replace('{', '{ ')),
        (dir: string, text: string) => writeFileSync(record(dir), text.replace(/.$/, 'x')), // same size, other bytes
        (dir: string) => {
          // The cache folder is a link to a copy holding the very same bytes.
          const cache = join(dir, '.siteorigin', 'cache', 'dev');
          const copy = join(dir, 'dev-copy');
          cpSync(cache, copy, { recursive: true });
          rmSync(cache, { recursive: true });
          symlinkSync(copy, cache);
        },
        (dir: string, text: string) => {
          const target = join(dir, 'elsewhere.json');
          writeFileSync(target, text);
          rmSync(record(dir));
          symlinkSync(target, record(dir));
        }
      ]) {
        const { dir, s, replaced } = await publishAfter(prepare);
        expect(recordWrites(replaced)).toHaveLength(1);
        const text = JSON.stringify(JSON.parse(readFileSync(record(dir), 'utf8')));
        expect(readFileSync(record(dir), 'utf8')).toBe(text);
        expect(lstatSync(record(dir)).isSymbolicLink()).toBe(false);
        expect(s.cleanRecord).toBe(text);
      }
    });
  });
});
