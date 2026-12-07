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
/** The copies kept of a page, oldest first. */
const copiesOf = (dir: string, id: string) => {
  const d = join(dir, PAGE_RECOVERY_DIR, id);
  return existsSync(d)
    ? readdirSync(d)
        .filter((n) => n.endsWith('.json'))
        .sort()
    : [];
};
const allCopies = (dir: string) => {
  const root = join(dir, PAGE_RECOVERY_DIR);
  return existsSync(root) ? readdirSync(root).flatMap((id) => copiesOf(dir, id).map((n) => `${id}/${n}`)) : [];
};
const removeRoots = (s: ProjectSession, pageId: string, nodeIds: string[], label = 'Remove sections') =>
  s.apply(
    { operations: nodeIds.map((nodeId) => ({ type: 'node.remove' as const, owner: { kind: 'page' as const, id: pageId }, nodeId })) },
    { label }
  );
/** A full disk, for every file written under the recovery folder; everything else writes as it does. */
function fullDiskForCopies() {
  const real = fsp.open.bind(fsp);
  return vi.spyOn(fsp, 'open').mockImplementation(((path: Parameters<typeof fsp.open>[0], ...rest: unknown[]) => {
    if (String(path).includes(`${sep}recovery${sep}pages${sep}`))
      return Promise.reject(Object.assign(new Error('ENOSPC: no space left on device, open'), { code: 'ENOSPC' }));
    return (real as (...a: unknown[]) => ReturnType<typeof fsp.open>)(path, ...rest);
  }) as typeof fsp.open);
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
    // Its content replaced by new nodes takes the old ones away as surely as removing them.
    expect(wipesPage(before, tree(['e', 'f', 'g', 'h']))).toBe(true);
    expect(wipesPage(before, tree(['a', 'b', 'c', 'd', 'e']))).toBe(false);
    // Every section gone, whatever nodes are left behind.
    expect(wipesPage(before, tree(['a', 'b', 'c'], []))).toBe(true);
  });

  it('is never a change to a page that held nothing, or a new page', () => {
    expect(wipesPage(tree([], []), tree([], []))).toBe(false);
    expect(wipesPage(tree([], []), undefined)).toBe(false);
    expect(wipesPage(undefined, tree(['a']))).toBe(false);
  });
});

describe('recovery copies of a page a save wipes (#4572)', () => {
  it('keeps the page’s file as it was on disk, byte for byte, before a save empties it, and keeps it once the project is closed', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    // The same page, laid out differently on disk: the copy is the file's own bytes, not the app's serialization.
    const onDisk = `${JSON.stringify(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')), null, 4)}\n`;
    writeFileSync(join(dir, pageFile(home)), onDisk);
    expect(copiesOf(dir, home)).toEqual([]);
    const r = await removeRoots(s, home, [...s.state.pages[home].rootIds], 'Clear page');
    expect(r.error?.message).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')).rootIds).toEqual([]);
    const [copy] = copiesOf(dir, home);
    expect(copiesOf(dir, home)).toHaveLength(1);
    expect(readFileSync(join(dir, PAGE_RECOVERY_DIR, home, copy), 'utf8')).toBe(onDisk);
    await s.close();
    open.splice(open.indexOf(s), 1);
    // The project opens again as it was left, with its copy where it was.
    const again = await ProjectSession.open(dir, 'test');
    open.push(again);
    expect(again.state.pages[home].rootIds).toEqual([]);
    expect(readFileSync(join(dir, PAGE_RECOVERY_DIR, home, copy), 'utf8')).toBe(onDisk);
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
    expect(copiesOf(dir, home).map((n) => readFileSync(join(dir, PAGE_RECOVERY_DIR, home, n), 'utf8'))).toEqual([before]);
  });

  it('keeps a page that holds anything before it is deleted', async () => {
    const { dir, s } = await make();
    const made = await s.apply({ operations: [{ type: 'page.create', title: 'Spare' }] }, { label: 'Add page' });
    const other = made.results![0].pageId as string;
    const owner = { kind: 'page' as const, id: other };
    expect(
      (await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }] }, { label: 'Add' })).ok
    ).toBe(true);
    const before = readFileSync(join(dir, pageFile(other)), 'utf8');
    const r = await s.apply({ operations: [{ type: 'page.remove', pageId: other }] }, { label: 'Delete page' });
    expect(r.error?.message).toBeUndefined();
    expect(existsSync(join(dir, pageFile(other)))).toBe(false);
    expect(copiesOf(dir, other).map((n) => readFileSync(join(dir, PAGE_RECOVERY_DIR, other, n), 'utf8'))).toEqual([before]);
  });

  it('keeps a page an Undo empties', async () => {
    const { dir, s } = await make();
    const made = await s.apply({ operations: [{ type: 'page.create', title: 'Fresh' }] }, { label: 'Add page' });
    expect(made.ok).toBe(true);
    const fresh = made.results![0].pageId as string;
    expect(s.state.pages[fresh].rootIds).toEqual([]);
    const owner = { kind: 'page' as const, id: fresh };
    expect(
      (await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }] }, { label: 'Add' })).ok
    ).toBe(true);
    const filled = readFileSync(join(dir, pageFile(fresh)), 'utf8');
    expect(copiesOf(dir, fresh)).toEqual([]);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.pages[fresh].rootIds).toEqual([]);
    expect(copiesOf(dir, fresh).map((n) => readFileSync(join(dir, PAGE_RECOVERY_DIR, fresh, n), 'utf8'))).toEqual([filled]);
  });

  it('logs a copy a full disk refuses, and the save and its Undo still land', async () => {
    const { dir, s } = await make();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const made = await s.apply({ operations: [{ type: 'page.create', title: 'Fresh' }] }, { label: 'Add page' });
    const fresh = made.results![0].pageId as string;
    const owner = { kind: 'page' as const, id: fresh };
    expect(
      (await s.apply({ operations: [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }] }, { label: 'Add' })).ok
    ).toBe(true);
    const home = s.state.site.homePageId;
    const full = fullDiskForCopies();
    // A save that empties a page.
    const cleared = await removeRoots(s, home, [...s.state.pages[home].rootIds], 'Clear page');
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
    expect(full).toHaveBeenCalled();
    expect(allCopies(dir)).toEqual([]);
    // Once the disk has room, the next wipe is kept again.
    full.mockRestore();
    expect((await removeRoots(s, home, [...s.state.pages[home].rootIds], 'Clear page')).ok).toBe(true);
    expect(copiesOf(dir, home)).toHaveLength(1);
  });

  it('never writes through a recovery folder that is a link out of the project, and still saves', async () => {
    const { dir, s } = await make();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const outside = temp();
    mkdirSync(join(dir, dirname(PAGE_RECOVERY_DIR)), { recursive: true });
    symlinkSync(outside, join(dir, PAGE_RECOVERY_DIR), 'dir');
    const home = s.state.site.homePageId;
    expect((await removeRoots(s, home, [...s.state.pages[home].rootIds], 'Clear page')).ok).toBe(true);
    expect(JSON.parse(readFileSync(join(dir, pageFile(home)), 'utf8')).rootIds).toEqual([]);
    expect(readdirSync(outside)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/recovery copy of .*escapes the project/));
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
  const keep = (dir: string, ids: string[], now: () => number) =>
    keepPageCopies(
      dir,
      ids.map((pageId) => ({ path: pageFile(pageId), pageId })),
      new Map(ids.map((id) => [pageFile(id), readFileSync(join(dir, pageFile(id)), 'utf8')])),
      now
    );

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

  it('keeps the newest hundred in all, removing the oldest first and a page’s folder left empty', async () => {
    const ids = Array.from({ length: PAGE_COPIES_PER_PROJECT + 1 }, (_, i) => `pg_${String(i).padStart(3, '0')}`);
    const dir = project(ids);
    let t = 1000;
    for (const id of ids) await keep(dir, [id], () => t++);
    expect(allCopies(dir)).toHaveLength(PAGE_COPIES_PER_PROJECT);
    expect(existsSync(join(dir, PAGE_RECOVERY_DIR, ids[0]))).toBe(false);
    expect(copiesOf(dir, ids[1])).toHaveLength(1);
    expect(copiesOf(dir, ids[PAGE_COPIES_PER_PROJECT])).toHaveLength(1);
  });

  it('counts and removes only copies it made: anything else in the folder stays', async () => {
    const dir = project(['pg_a']);
    const mine = join(dir, PAGE_RECOVERY_DIR, 'pg_a', 'notes.txt');
    mkdirSync(dirname(mine), { recursive: true });
    writeFileSync(mine, 'mine');
    for (let i = 0; i < PAGE_COPIES_PER_PAGE + 1; i++) await keep(dir, ['pg_a'], () => 1000 + i);
    expect(copiesOf(dir, 'pg_a')).toHaveLength(PAGE_COPIES_PER_PAGE);
    expect(readFileSync(mine, 'utf8')).toBe('mine');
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
