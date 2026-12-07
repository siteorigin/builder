/**
 * Where the copies of text typed and not saved yet are kept (#3838): in the app's own data folder, one private file per
 * project, never in the project; read back only for the project they were typed in; written whole and in order, so a
 * late write from an editor that has since been reloaded never brings back a copy that was settled.
 */
import { mkdtempSync, promises as fs, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DraftCopy } from '@shared/draft-copies';
import { createDraftCopies, draftCopyFile, type DraftCopyProject } from '../../src/main/draft-copies';

let tmp: string;
let root: string;
let projectDir: string;
let open: { opening: string; project: DraftCopyProject } | null;

const copy = (key: string, text: string): DraftCopy => ({ key, label: `Edit ${key}`, text, base: 'saved', revision: 4, at: 1 });
const store = () => createDraftCopies({ root: () => root, project: (opening) => (open && opening === open.opening ? open.project : null) });
const filesIn = async (dir: string) => (await fs.readdir(dir).catch(() => [] as string[])).sort();

beforeEach(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'draft-copies-'));
  root = join(tmp, 'userData', 'editor-drafts');
  projectDir = join(tmp, 'Bakery');
  await fs.mkdir(projectDir);
  open = { opening: `${projectDir}#1`, project: { dir: projectDir, projectId: 'p-1' } };
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

describe('the copies kept for a project', () => {
  it('are read back by the next editor to open it, from a private file outside the project', async () => {
    const first = store();
    const read = await first.list(open!.opening);
    expect(read).toMatchObject({ copies: [] });
    expect(await first.keep(open!.opening, read!.token, 1, [copy('field:page:p1:title', 'Our story so far')])).toBe(true);
    const file = await draftCopyFile(root, open!.project);
    // Windows keeps no such mode: the data folder's own permissions apply there.
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await filesIn(projectDir)).toEqual([]);
    // The app killed and opened again: a new store reads the file.
    open = { opening: `${projectDir}#1`, project: { dir: projectDir, projectId: 'p-1' } };
    const again = await store().list(open.opening);
    expect(again?.copies.map((c) => c.text)).toEqual(['Our story so far']);
  });

  it('go once nothing is left in them', async () => {
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    await s.keep(open!.opening, token, 1, [copy('field:a', 'one')]);
    await s.keep(open!.opening, token, 2, []);
    expect(await filesIn(root)).toEqual([]);
  });

  it('are offered to that project alone: not another project made later in the same folder, nor another folder', async () => {
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    await s.keep(open!.opening, token, 1, [copy('field:a', 'one')]);
    open = { opening: `${projectDir}#2`, project: { dir: projectDir, projectId: 'p-2' } };
    const second = store();
    const read = (await second.list(open.opening))!;
    expect(read.copies).toEqual([]);
    // Each keeps its own file: the second project's copies never replace the first's.
    await second.keep(open.opening, read.token, 1, [copy('field:a', 'two')]);
    expect(await filesIn(root)).toHaveLength(2);
    open = { opening: `${projectDir}#3`, project: { dir: projectDir, projectId: 'p-1' } };
    expect((await store().list(open.opening))?.copies.map((c) => c.text)).toEqual(['one']);
    const other = join(tmp, 'Florist');
    await fs.mkdir(other);
    open = { opening: `${other}#3`, project: { dir: other, projectId: 'p-1' } };
    expect((await store().list(open.opening))?.copies).toEqual([]);
  });

  it('are the same project’s under another name for its folder (a link to it)', async () => {
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    await s.keep(open!.opening, token, 1, [copy('field:a', 'one')]);
    const alias = join(tmp, 'Bakery link');
    symlinkSync(projectDir, alias);
    open = { opening: `${alias}#2`, project: { dir: alias, projectId: 'p-1' } };
    expect((await store().list(open.opening))?.copies.map((c) => c.text)).toEqual(['one']);
  });

  it('are not read or written for an opening that is not the local project open now', async () => {
    const s = store();
    expect(await s.list('/elsewhere#9')).toBeNull();
    const { token } = (await s.list(open!.opening))!;
    expect(await s.keep('/elsewhere#9', token, 1, [copy('field:a', 'one')])).toBe(false);
    open = null;
    expect(await s.keep(`${projectDir}#1`, token, 1, [copy('field:a', 'one')])).toBe(false);
    expect(await filesIn(root)).toEqual([]);
  });
});

describe('writes', () => {
  it('from an editor that has since been loaded again are dropped, so a settled copy never comes back', async () => {
    const s = store();
    const before = (await s.list(open!.opening))!;
    await s.keep(open!.opening, before.token, 1, [copy('field:a', 'typed before the crash')]);
    const after = (await s.list(open!.opening))!;
    expect(after.copies.map((c) => c.text)).toEqual(['typed before the crash']);
    await s.keep(open!.opening, after.token, 1, []);
    expect(await s.keep(open!.opening, before.token, 2, [copy('field:a', 'typed before the crash')])).toBe(false);
    expect((await s.list(open!.opening))!.copies).toEqual([]);
  });

  it('out of order are dropped, and those queued for one file go as the newest', async () => {
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    const writes = [
      s.keep(open!.opening, token, 1, [copy('field:a', 'a')]),
      s.keep(open!.opening, token, 2, [copy('field:a', 'ab')]),
      s.keep(open!.opening, token, 3, [copy('field:a', 'abc')])
    ];
    expect(await s.keep(open!.opening, token, 2, [copy('field:a', 'stale')])).toBe(false);
    expect(await s.keep(open!.opening, token, 3, [copy('field:a', 'again')])).toBe(false);
    expect(await Promise.all(writes)).toEqual([true, true, true]);
    expect((await store().list(open!.opening))!.copies.map((c) => c.text)).toEqual(['abc']);
  });

  it('still on their way are waited for before the set is read back', async () => {
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    void s.keep(open!.opening, token, 1, [copy('field:a', 'just typed')]);
    expect((await s.list(open!.opening))!.copies.map((c) => c.text)).toEqual(['just typed']);
  });

  it('refuse a set that is not well formed', async () => {
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    expect(await s.keep(open!.opening, token, 1, 'not a list')).toBe(false);
    expect(await s.keep(open!.opening, token, 1.5, [])).toBe(false);
    expect(await s.keep(open!.opening, 'guess', 2, [])).toBe(false);
  });
});

describe('reading the set back', () => {
  it('from an editor that has since been loaded again never takes the writer back, however late it finishes', async () => {
    const s = store();
    const first = (await s.list(open!.opening))!;
    await s.keep(open!.opening, first.token, 1, [copy('field:a', 'kept')]);
    // The departed editor's read stalls in the file; the new editor's read begins after it and finishes first.
    const real = fs.readFile.bind(fs);
    let release = () => {};
    const stalled = new Promise<void>((r) => (release = r));
    let calls = 0;
    vi.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (calls++ === 0) await stalled;
      return real(...args);
    }) as typeof fs.readFile);
    const departed = s.list(open!.opening);
    await vi.waitFor(() => expect(calls).toBe(1));
    const shown = s.list(open!.opening);
    const read = (await shown)!;
    release();
    expect(await departed).toBeNull();
    expect(read.copies.map((c) => c.text)).toEqual(['kept']);
    expect(await s.keep(open!.opening, read.token, 1, [copy('field:a', 'typed on')])).toBe(true);
  });
});

describe('a write that fails', () => {
  it('says so, and the next set tries again', async () => {
    const blocker = join(tmp, 'blocker');
    writeFileSync(blocker, 'a file where the folder would go');
    root = join(blocker, 'editor-drafts');
    const s = store();
    const { token } = (await s.list(open!.opening))!;
    expect(await s.keep(open!.opening, token, 1, [copy('field:a', 'one')])).toBe(false);
    rmSync(blocker);
    expect(await s.keep(open!.opening, token, 2, [copy('field:a', 'one')])).toBe(true);
  });
});

describe('a file that cannot be read as written', () => {
  it('reads as nothing kept, and a write that never finished leaves nothing behind once read', async () => {
    const file = await draftCopyFile(root, open!.project);
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(file, '{ not json');
    await fs.writeFile(join(root, `.${basename(file)}.abcdef.tmp`), 'half');
    expect((await store().list(open!.opening))!.copies).toEqual([]);
    expect(await filesIn(root)).toEqual([basename(file)]);
  });
});
