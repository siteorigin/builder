/**
 * Recovery copies of pages a save wipes (#4572): a change that empties a page holding anything, or takes away more
 * than half of its nodes, keeps the page's file as it was on disk in `.siteorigin/recovery/pages/<page ID>/` first,
 * bounded to five copies a page and a hundred in all, and a copy that cannot be kept never stops the save or Undo.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import type { NodeTree } from '@shared/types';
import { subtreeIds } from '@engine/tree';
import { ProjectSession } from '../../src/main/project/session';
import {
  keepPageCopies,
  PAGE_COPIES_PER_PAGE,
  PAGE_COPIES_PER_PROJECT,
  PAGE_RECOVERY_DIR,
  wipesPage
} from '../../src/main/project/page-recovery';
import { captureSnapshotInventory } from '../../src/main/project/snapshot-inventory';
import { copyProjectSource } from '../../src/main/export';

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-page-recovery-'));
  dirs.push(d);
  return d;
};
async function make() {
  const dir = temp();
  const s = await ProjectSession.create(dir, createStarterState('business', 'Persist', false));
  open.push(s);
  return { dir, s };
}
const pageFile = (id: string) => `siteorigin/pages/${id}.json`;
/** A copy's name: when it was kept, and a random part. */
const COPY = /^\d{1,16}-[0-9a-f]{12}\.json$/;
/** The copies kept of a page, oldest first. */
const copiesOf = (dir: string, id: string) => {
  const d = join(dir, PAGE_RECOVERY_DIR, id);
  return existsSync(d)
    ? readdirSync(d)
        .filter((n) => COPY.test(n))
        .sort((a, b) => Number(a.split('-')[0]) - Number(b.split('-')[0]))
    : [];
};
const copyText = (dir: string, id: string) => copiesOf(dir, id).map((n) => readFileSync(join(dir, PAGE_RECOVERY_DIR, id, n), 'utf8'));
const allCopies = (dir: string) => {
  const root = join(dir, PAGE_RECOVERY_DIR);
  return existsSync(root) ? readdirSync(root).flatMap((id) => copiesOf(dir, id).map((n) => `${id}/${n}`)) : [];
};
const removeRoots = (
  s: ProjectSession,
  pageId: string,
  nodeIds: string[],
  opts: { label?: string; source?: 'ai'; runId?: string; history?: false } = {}
) =>
  s.apply(
    { operations: nodeIds.map((nodeId) => ({ type: 'node.remove' as const, owner: { kind: 'page' as const, id: pageId }, nodeId })) },
    { label: 'Remove sections', ...opts }
  );
/** A new page holding `count` containers, each a section of its own. */
async function pageWith(s: ProjectSession, count: number) {
  const made = await s.apply({ operations: [{ type: 'page.create', title: 'Fresh' }] }, { label: 'Add page' });
  expect(made.error?.message).toBeUndefined();
  const id = made.results![0].pageId as string;
  expect(s.state.pages[id].rootIds).toEqual([]);
  const owner = { kind: 'page' as const, id };
  for (let i = 0; i < count; i++)
    expect(
      (await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }] }, { label: 'Add' })).ok
    ).toBe(true);
  expect(s.state.pages[id].rootIds).toHaveLength(count);
  return id;
}
/** A full disk for the temporary files copies are written through, in `dir`'s recovery folder alone. */
function fullDiskForCopies(dir: string) {
  const real = fsp.open.bind(fsp);
  const refused: string[] = [];
  const spy = vi.spyOn(fsp, 'open').mockImplementation(((path: Parameters<typeof fsp.open>[0], flags?: unknown, ...rest: unknown[]) => {
    if (flags === 'wx' && String(path).startsWith(join(dir, PAGE_RECOVERY_DIR) + sep)) {
      refused.push(String(path));
      return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, open'), { code: 'ENOSPC' }));
    }
    return (real as (...a: unknown[]) => ReturnType<typeof fsp.open>)(path, flags, ...rest);
  }) as typeof fsp.open);
  return { spy, refused };
}

describe('what wipes a page', () => {
  const tree = (ids: string[], roots = ids.slice(0, 1)): NodeTree => ({
    rootIds: roots,
    nodes: Object.fromEntries(ids.map((id) => [id, { id } as never]))
  });

  it('is emptying it, deleting it, or taking away more than half of its nodes, never half or less', () => {
    const before = tree(['a', 'b', 'c', 'd']);
    expect(wipesPage(before, tree([], []))).toBe(true);
    expect(wipesPage(before, undefined)).toBe(true);
    expect(wipesPage(before, tree(['a', 'b']))).toBe(false);
    expect(wipesPage(before, tree(['a']))).toBe(true);
    // An odd count: one of three gone is less than half, two of three more.
    expect(wipesPage(tree(['a', 'b', 'c']), tree(['a', 'b']))).toBe(false);
    expect(wipesPage(tree(['a', 'b', 'c']), tree(['a']))).toBe(true);
    // Its content replaced by new nodes takes the old ones away as surely as removing them.
    expect(wipesPage(before, tree(['e', 'f', 'g', 'h']))).toBe(true);
    expect(wipesPage(before, tree(['a', 'b', 'c', 'd', 'e']))).toBe(false);
    // Every section gone, whatever nodes are left behind.
    expect(wipesPage(before, tree(['a', 'b', 'c'], []))).toBe(true);
    // Nodes with no section to show them still hold something.
    expect(wipesPage(tree(['a'], []), tree([], []))).toBe(true);
  });

  it('is never a change to a page that held nothing, or a new page', () => {
    expect(wipesPage(tree([], []), tree([], []))).toBe(false);
    expect(wipesPage(tree([], []), undefined)).toBe(false);
    expect(wipesPage(undefined, tree(['a']))).toBe(false);
  });
});

describe('recovery copies of a page a save wipes (#4572)', () => {
  it('keeps the page’s file as it was on disk, byte for byte, before the save’s journal, and keeps it once the project is closed', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    // The same page, laid out differently on disk: the copy is the file's own bytes, not the app's serialization.
    const written = readFileSync(join(dir, pageFile(home)));
    const onDisk = Buffer.from(`${JSON.stringify(JSON.parse(written.toString('utf8')), null, 4)}\n`);
    expect(onDisk.equals(written)).toBe(false);
    writeFileSync(join(dir, pageFile(home)), onDisk);
    expect(copiesOf(dir, home)).toEqual([]);
    // What is kept by the time the save's journal takes its place.
    let keptAtJournal: number | undefined;
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === join(dir, '.siteorigin', 'journal.json')) keptAtJournal ??= copiesOf(dir, home).length;
      return rename(from, to);
    });
    const r = await removeRoots(s, home, [...s.state.pages[home].rootIds], { label: 'Clear page' });
    expect(r.error?.message).toBeUndefined();
    expect(keptAtJournal).toBe(1);
    expect(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')).rootIds).toEqual([]);
    const [copy] = copiesOf(dir, home);
    expect(copiesOf(dir, home)).toHaveLength(1);
    expect(readFileSync(join(dir, PAGE_RECOVERY_DIR, home, copy)).equals(onDisk)).toBe(true);
    await s.close();
    open.splice(open.indexOf(s), 1);
    // The project opens again as it was left, with its copy where it was.
    const again = await ProjectSession.open(dir, 'test');
    open.push(again);
    expect(again.state.pages[home].rootIds).toEqual([]);
    expect(readFileSync(join(dir, PAGE_RECOVERY_DIR, home, copy)).equals(onDisk)).toBe(true);
  });

  it('keeps nothing for a change that leaves at least half of the page, and a copy once more than half goes', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const page = s.state.pages[home];
    const total = Object.keys(page.nodes).length;
    const bySize = [...page.rootIds].sort((a, b) => subtreeIds(page, a).length - subtreeIds(page, b).length);
    // The smallest sections, as many as take half of the page's nodes or less.
    const small: string[] = [];
    let taken = 0;
    for (const id of bySize) {
      const n = subtreeIds(page, id).length;
      if ((taken + n) * 2 > total) break;
      small.push(id);
      taken += n;
    }
    expect(small.length).toBeGreaterThan(0);
    expect((await removeRoots(s, home, small)).ok).toBe(true);
    expect(copiesOf(dir, home)).toEqual([]);
    const before = readFileSync(join(dir, pageFile(home)), 'utf8');
    expect((await removeRoots(s, home, [...s.state.pages[home].rootIds])).ok).toBe(true);
    expect(copyText(dir, home)).toEqual([before]);
  });

  it('keeps a page an AI request takes more than half of, though it still holds something', async () => {
    const { dir, s } = await make();
    const fresh = await pageWith(s, 4);
    const before = readFileSync(join(dir, pageFile(fresh)), 'utf8');
    await s.beginRun('run_wipe');
    const [keep, ...rest] = s.state.pages[fresh].rootIds;
    const r = await removeRoots(s, fresh, rest, { label: 'AI', source: 'ai', runId: 'run_wipe', history: false });
    expect(r.error?.message).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, pageFile(fresh)), 'utf8')).rootIds).toEqual([keep]);
    expect(copyText(dir, fresh)).toEqual([before]);
  });

  it('keeps a page that holds anything before it is deleted', async () => {
    const { dir, s } = await make();
    const other = await pageWith(s, 1);
    const before = readFileSync(join(dir, pageFile(other)), 'utf8');
    const r = await s.apply({ operations: [{ type: 'page.remove', pageId: other }] }, { label: 'Delete page' });
    expect(r.error?.message).toBeUndefined();
    expect(existsSync(join(dir, pageFile(other)))).toBe(false);
    expect(copyText(dir, other)).toEqual([before]);
  });

  it('keeps a page an Undo empties', async () => {
    const { dir, s } = await make();
    const fresh = await pageWith(s, 1);
    const filled = readFileSync(join(dir, pageFile(fresh)), 'utf8');
    expect(copiesOf(dir, fresh)).toEqual([]);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.pages[fresh].rootIds).toEqual([]);
    expect(copyText(dir, fresh)).toEqual([filled]);
  });

  it('logs a copy a full disk refuses, and the save and its Undo still land', async () => {
    const { dir, s } = await make();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fresh = await pageWith(s, 1);
    const home = s.state.site.homePageId;
    const full = fullDiskForCopies(dir);
    // A save that empties a page.
    const cleared = await removeRoots(s, home, [...s.state.pages[home].rootIds], { label: 'Clear page' });
    expect(cleared.error?.message).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')).rootIds).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`recovery copy of ${pageFile(home)}.*ENOSPC`)));
    // An Undo that empties a page: Undo the clear first, then the container added to the new page.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.pages[home].rootIds.length).toBeGreaterThan(0);
    const undone = await s.undo();
    expect(undone.error?.message).toBeUndefined();
    // The Undo moved History back a step: the added container is what Redo would put back.
    expect(s.historyInfo().redoLabel).toContain('Add');
    expect(JSON.parse(readFileSync(join(dir, pageFile(fresh)), 'utf8')).rootIds).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(new RegExp(`recovery copy of ${pageFile(fresh)}.*ENOSPC`)));
    expect(full.refused.map((p) => dirname(p))).toEqual([join(dir, PAGE_RECOVERY_DIR, home), join(dir, PAGE_RECOVERY_DIR, fresh)]);
    expect(allCopies(dir)).toEqual([]);
    // Once the disk has room, the next wipe is kept again.
    full.spy.mockRestore();
    expect((await removeRoots(s, home, [...s.state.pages[home].rootIds], { label: 'Clear page' })).ok).toBe(true);
    expect(copiesOf(dir, home)).toHaveLength(1);
  });

  it('loses none of a page’s five copies to one a full disk refuses', async () => {
    const { dir, s } = await make();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const home = s.state.site.homePageId;
    mkdirSync(join(dir, PAGE_RECOVERY_DIR, home), { recursive: true });
    const seeded = Array.from({ length: PAGE_COPIES_PER_PAGE }, (_, i) => `${1000 + i}-00000000000${i}.json`);
    for (const n of seeded) writeFileSync(join(dir, PAGE_RECOVERY_DIR, home, n), n);
    fullDiskForCopies(dir);
    expect((await removeRoots(s, home, [...s.state.pages[home].rootIds], { label: 'Clear page' })).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')).rootIds).toEqual([]);
    expect(copiesOf(dir, home)).toEqual(seeded);
  });

  it('never writes through a recovery folder that is a link, out of the project or into it, and still saves', async () => {
    const { dir, s } = await make();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const home = s.state.site.homePageId;
    const clear = async () => {
      expect((await removeRoots(s, home, [...s.state.pages[home].rootIds], { label: 'Clear page' })).ok).toBe(true);
      expect(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')).rootIds).toEqual([]);
      expect((await s.undo()).ok).toBe(true);
    };
    // Out of the project.
    const outside = temp();
    mkdirSync(join(dir, dirname(PAGE_RECOVERY_DIR)), { recursive: true });
    symlinkSync(outside, join(dir, PAGE_RECOVERY_DIR), 'dir');
    await clear();
    expect(readdirSync(outside)).toEqual([]);
    // Into the website's public files, which an export would publish.
    rmSync(join(dir, PAGE_RECOVERY_DIR));
    const published = join(dir, 'static', 'kept');
    mkdirSync(published, { recursive: true });
    symlinkSync(published, join(dir, PAGE_RECOVERY_DIR), 'dir');
    await clear();
    expect(readdirSync(published)).toEqual([]);
    // A page's own folder, linked into them.
    rmSync(join(dir, PAGE_RECOVERY_DIR));
    mkdirSync(join(dir, PAGE_RECOVERY_DIR));
    symlinkSync(published, join(dir, PAGE_RECOVERY_DIR, home), 'dir');
    await clear();
    expect(readdirSync(published)).toEqual([]);
    expect(warn.mock.calls.filter(([m]) => String(m).includes(`recovery copy of ${pageFile(home)}`))).toHaveLength(3);
  });
});

describe('the recovery folder’s bounds', () => {
  /** A project folder with a page document for each id, holding `text`. */
  const project = (ids: string[], text = (id: string) => `{"id":"${id}"}`) => {
    const dir = temp();
    mkdirSync(join(dir, 'siteorigin/pages'), { recursive: true });
    for (const id of ids) writeFileSync(join(dir, pageFile(id)), text(id));
    return dir;
  };
  const keep = (dir: string, ids: string[], now: () => number, docs?: Map<string, string>) =>
    keepPageCopies(
      dir,
      ids.map((pageId) => ({ path: pageFile(pageId), pageId })),
      docs ?? new Map(ids.map((id) => [pageFile(id), readFileSync(join(dir, pageFile(id)), 'utf8')])),
      now
    );
  /** Copies put in the folder as kept earlier, each `[page ID, when]`, in the order given. */
  const seed = (dir: string, copies: Array<[string, number]>) =>
    copies.map(([id, at], i) => {
      const name = `${at}-${i.toString(16).padStart(12, '0')}.json`;
      mkdirSync(join(dir, PAGE_RECOVERY_DIR, id), { recursive: true });
      writeFileSync(join(dir, PAGE_RECOVERY_DIR, id, name), `{"id":"${id}"}`);
      return `${id}/${name}`;
    });

  it('keeps the newest five copies of a page, in the order they were kept, whatever the clock says', async () => {
    const dir = project(['pg_a']);
    for (let i = 0; i < PAGE_COPIES_PER_PAGE + 2; i++) {
      writeFileSync(join(dir, pageFile('pg_a')), `{"id":"pg_a","n":${i}}`);
      // A clock that stands still, then goes back: each copy is still later than the one before.
      await keep(dir, ['pg_a'], () => (i < 4 ? 5000 : 1000));
    }
    const kept = copiesOf(dir, 'pg_a');
    expect(kept.map((n) => Number(n.split('-')[0]))).toEqual([5002, 5003, 5004, 5005, 5006]);
    expect(kept.map((n) => JSON.parse(readFileSync(join(dir, PAGE_RECOVERY_DIR, 'pg_a', n), 'utf8')).n)).toEqual([2, 3, 4, 5, 6]);
  });

  it('keeps the newest hundred in all, by when they were kept, removing the oldest first and a page’s folder left empty', async () => {
    expect(PAGE_COPIES_PER_PROJECT).toBe(100);
    // A hundred and one pages' copies (one more than the bound, as a prune that failed leaves), kept from 950 to 1050
    // and put in the folder out of order: the oldest, from 950, sort last by name, so only by time are they first to go.
    const ids = Array.from({ length: 101 }, (_, i) => `pg_${String(i).padStart(3, '0')}`);
    const dir = project([...ids, 'pg_new']);
    const seeded = seed(dir, ids.map((id, i) => [id, 950 + i] as [string, number]).reverse());
    await keep(dir, ['pg_new'], () => 0);
    const [made] = copiesOf(dir, 'pg_new');
    expect(made).toMatch(/^1051-[0-9a-f]{12}\.json$/);
    const gone = (p: string) => p.startsWith('pg_000/') || p.startsWith('pg_001/');
    expect(allCopies(dir).sort()).toEqual([...seeded.filter((p) => !gone(p)), `pg_new/${made}`].sort());
    expect(existsSync(join(dir, PAGE_RECOVERY_DIR, 'pg_000'))).toBe(false);
    expect(existsSync(join(dir, PAGE_RECOVERY_DIR, 'pg_001'))).toBe(false);
  });

  it('makes room for a page’s sixth copy from its own when the folder is full', async () => {
    const ids = Array.from({ length: 95 }, (_, i) => `pg_${String(i).padStart(3, '0')}`);
    const dir = project(['pg_a', ...ids]);
    // The page's five copies are not the oldest in the folder, but its own oldest goes: the project's bound then holds.
    const seeded = seed(dir, [
      ...ids.map((id, i) => [id, 100 + i] as [string, number]),
      ...Array.from({ length: 5 }, (_, i) => ['pg_a', 500 + i] as [string, number])
    ]);
    await keep(dir, ['pg_a'], () => 0);
    const kept = allCopies(dir);
    expect(kept).toHaveLength(PAGE_COPIES_PER_PROJECT);
    expect(kept).not.toContain(seeded.find((p) => p.startsWith('pg_a/500-')));
    expect(kept).toContain(seeded[0]);
    expect(copiesOf(dir, 'pg_a').map((n) => Number(n.split('-')[0]))).toEqual([501, 502, 503, 504, 505]);
  });

  it('counts and removes only copies it made: anything else in the folder stays', async () => {
    const dir = project(['pg_a']);
    const page = join(dir, PAGE_RECOVERY_DIR, 'pg_a');
    mkdirSync(page, { recursive: true });
    writeFileSync(join(page, 'notes.txt'), 'mine');
    // Named as copies, but a folder, and a link to a file of the project's.
    mkdirSync(join(page, '1-000000000000.json'));
    symlinkSync(join(dir, pageFile('pg_a')), join(page, '2-000000000001.json'));
    // Copies in a folder no page could be named.
    mkdirSync(join(dir, PAGE_RECOVERY_DIR, 'not a page'));
    writeFileSync(join(dir, PAGE_RECOVERY_DIR, 'not a page', '3-000000000002.json'), '{}');
    for (let i = 0; i < PAGE_COPIES_PER_PAGE + 1; i++) await keep(dir, ['pg_a'], () => 1000 + i);
    expect(copiesOf(dir, 'pg_a').filter((n) => Number(n.split('-')[0]) >= 1000)).toHaveLength(PAGE_COPIES_PER_PAGE);
    expect(readFileSync(join(page, 'notes.txt'), 'utf8')).toBe('mine');
    expect(existsSync(join(page, '1-000000000000.json'))).toBe(true);
    expect(readFileSync(join(page, '2-000000000001.json'), 'utf8')).toBe('{"id":"pg_a"}');
    expect(existsSync(join(dir, PAGE_RECOVERY_DIR, 'not a page', '3-000000000002.json'))).toBe(true);
  });

  it('keeps the app’s last version when the file on disk is no longer it, and nothing for a page it never wrote', async () => {
    const dir = project(['pg_a', 'pg_b']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // pg_a's file holds something else; pg_b's document is not one the app wrote.
    await keep(dir, ['pg_a', 'pg_b'], () => 1000, new Map([[pageFile('pg_a'), '{"id":"pg_a","title":"Ours"}']]));
    expect(copyText(dir, 'pg_a')).toEqual(['{"id":"pg_a","title":"Ours"}']);
    expect(copiesOf(dir, 'pg_b')).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the recovery folder stays the project’s own', () => {
  it('is left out of the Git snapshot of a version and of an exported project', async () => {
    const dir = temp();
    mkdirSync(join(dir, 'siteorigin/pages'), { recursive: true });
    writeFileSync(join(dir, pageFile('pg_home')), '{"id":"pg_home"}');
    mkdirSync(join(dir, PAGE_RECOVERY_DIR, 'pg_home'), { recursive: true });
    writeFileSync(join(dir, PAGE_RECOVERY_DIR, 'pg_home', '1000-0123456789ab.json'), '{"id":"pg_home"}');
    const inventory = await captureSnapshotInventory(dir, { settleMs: 0 });
    expect(inventory.tree.map((f) => f.path)).toContain(pageFile('pg_home'));
    expect([...inventory.tree, ...inventory.attachments].filter((f) => f.path.startsWith('.siteorigin'))).toEqual([]);
    const dest = join(temp(), 'copy');
    await copyProjectSource(dir, dest);
    expect(existsSync(join(dest, pageFile('pg_home')))).toBe(true);
    expect(existsSync(join(dest, '.siteorigin'))).toBe(false);
  });
});
