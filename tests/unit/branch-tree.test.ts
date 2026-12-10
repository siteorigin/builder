import { describe, expect, it } from 'vitest';
import {
  branchesOf,
  branchForest,
  lineageNote,
  familyBranches,
  findNode,
  forestOfRows,
  indentLevel,
  MAX_INDENT_DEPTH,
  lineageOf,
  pathTo,
  visibleRows,
  type TreeConversation
} from '../../src/renderer/src/lib/branch-tree';

const conv = (id: string, at: string, lineage?: { parentId: string; ancestorIds?: string[]; rootId?: string }): TreeConversation => ({
  id,
  title: id.toUpperCase(),
  createdAt: `2026-12-0${at}T00:00:00.000Z`,
  updatedAt: `2026-12-0${at}T00:00:00.000Z`,
  ...(lineage
    ? {
        lineage: {
          rootId: lineage.rootId ?? lineage.ancestorIds?.at(-1) ?? lineage.parentId,
          parentId: lineage.parentId,
          ancestorIds: lineage.ancestorIds ?? []
        }
      }
    : {})
});

const ids = (rows: ReturnType<typeof visibleRows>) => rows.map((r) => `${'  '.repeat(r.depth)}${r.node.c.id}`);

describe('branch tree (#5173)', () => {
  // root ─┬─ a ── a1
  //       └─ b
  // solo
  const root = conv('root', '1');
  const a = conv('a', '2', { parentId: 'root' });
  const b = conv('b', '3', { parentId: 'root' });
  const a1 = conv('a1', '4', { parentId: 'a', ancestorIds: ['root'] });
  const solo = conv('solo', '5');

  it('nests every fork under its parent, branches in the order they were forked and trees by their newest activity', () => {
    const forest = branchForest([solo, a1, b, a, root]);
    // The family's newest branch (a1, the 4th) is older than solo (the 5th): solo leads.
    expect(forest.map((n) => n.c.id)).toEqual(['solo', 'root']);
    expect(findNode(forest, 'root')!.descendants).toBe(3);
    expect(findNode(forest, 'a')!.descendants).toBe(1);
    expect(ids(visibleRows(forest, new Set(['root', 'a'])))).toEqual(['solo', 'root', '  a', '    a1', '  b']);
    // Collapsed, a row hides every branch under it.
    expect(ids(visibleRows(forest, new Set(['a'])))).toEqual(['solo', 'root']);
    expect(visibleRows(forest, new Set(['root'])).find((r) => r.node.c.id === 'a')).toMatchObject({
      depth: 1,
      parent: 'root',
      expanded: false
    });
  });

  it('puts a family continued in any branch at the top', () => {
    const late = { ...a1, updatedAt: '2026-12-09T00:00:00.000Z' };
    expect(branchForest([solo, late, b, a, root]).map((n) => n.c.id)).toEqual(['root', 'solo']);
  });

  it('hangs a fork whose parent was deleted under its nearest ancestor still listed, or on its own', () => {
    // a deleted: a1 goes under root, its next ancestor.
    const forest = branchForest([root, b, a1]);
    expect(ids(visibleRows(forest, new Set(['root'])))).toEqual(['root', '  b', '  a1']);
    // Every ancestor deleted: a1 is a tree of its own.
    expect(branchForest([a1, solo]).map((n) => n.c.id)).toEqual(['solo', 'a1']);
  });

  it('never loops on a lineage that names itself or its own branch', () => {
    const x = conv('x', '1', { parentId: 'y' });
    const y = conv('y', '2', { parentId: 'x' });
    const self = conv('self', '3', { parentId: 'self' });
    const forest = branchForest([x, y, self]);
    const all = visibleRows(forest, new Set(['x', 'y', 'self']));
    expect(all.map((r) => r.node.c.id).sort()).toEqual(['self', 'x', 'y']);
  });

  it('counts the open conversation the list does not have yet, and finds the rows to expand to show it', () => {
    const open = conv('fresh', '6', { parentId: 'a', ancestorIds: ['root'] });
    const forest = branchForest([root, a, b], open);
    expect(pathTo(forest, 'fresh')).toEqual(['root', 'a']);
    expect(pathTo(forest, 'root')).toEqual([]);
    expect(pathTo(forest, 'missing')).toEqual([]);
    expect(familyBranches(forest, 'fresh')).toBe(3);
    expect(familyBranches(forest, 'root')).toBe(3);
    expect(familyBranches(branchForest([solo]), 'solo')).toBe(0);
  });

  it('says where an open fork came from, and that its parent is deleted only once the list says so', () => {
    const fork = { id: 'a', lineage: { parentId: 'root', parentTitle: 'Old name', turnNumber: 2 } };
    expect(lineageOf(fork, null)).toEqual({ parentId: 'root', title: 'Old name', turnNumber: 2, deleted: false });
    expect(lineageOf(fork, [{ id: 'root', title: 'Renamed' }])).toEqual({
      parentId: 'root',
      title: 'Renamed',
      turnNumber: 2,
      deleted: false
    });
    expect(lineageOf(fork, [{ id: 'other', title: 'Other' }])).toEqual({
      parentId: 'root',
      title: 'Old name',
      turnNumber: 2,
      deleted: true
    });
    expect(lineageOf({ id: 'root' }, [])).toBeNull();
  });

  it('finds every branch a deletion leaves, and words a branch’s place in its family for the manager', () => {
    const list = [root, a, b, a1, solo];
    expect(branchesOf(list, 'root').map((c) => c.id)).toEqual(['a', 'b', 'a1']);
    expect(branchesOf(list, 'a').map((c) => c.id)).toEqual(['a1']);
    expect(branchesOf(list, 'solo')).toEqual([]);
    const named = (c: TreeConversation, parentTitle: string, turnNumber: number) => ({
      ...c,
      lineage: { ...c.lineage!, parentTitle, turnNumber }
    });
    expect(lineageNote(root, list)).toEqual({ from: null, branches: 3 });
    expect(lineageNote(named(a1, 'A at the time', 4), list)).toEqual({ from: 'Forked from “A” at reply 4', branches: 0 });
    // Its parent gone: named as it was when forked.
    expect(lineageNote(named(a1, 'A at the time', 4), [root, a1])).toEqual({
      from: 'Forked from “A at the time” at reply 4, since deleted',
      branches: 0
    });
  });
});

describe('indentLevel (#5405)', () => {
  it('indents each level up to the cap, and no further for deeper branches', () => {
    expect([0, 1, 2, 3, 4].map(indentLevel)).toEqual([0, 1, 2, 3, 4]);
    expect([5, 6, 12].map(indentLevel)).toEqual([MAX_INDENT_DEPTH, MAX_INDENT_DEPTH, MAX_INDENT_DEPTH]);
  });
});

describe('forestOfRows (#5430)', () => {
  const root = conv('root', '1');
  const a = conv('a', '2', { parentId: 'root' });
  const a1 = conv('a1', '6', { parentId: 'a', ancestorIds: ['root'] });
  const b = conv('b', '3', { parentId: 'root' });
  const solo = conv('solo', '5');

  it('folds a group’s rows into trees by their depth, keeping the order they are listed in', () => {
    // As arrange lists them: solo first (the author's order), root's family nested under it, a1 under a.
    const forest = forestOfRows([{ c: solo }, { c: root }, { c: b, depth: 1 }, { c: a, depth: 1 }, { c: a1, depth: 2 }]);
    // Never re-sorted by activity or by when each was forked, as branchForest would.
    expect(forest.map((n) => n.c.id)).toEqual(['solo', 'root']);
    expect(ids(visibleRows(forest, new Set(['root', 'a'])))).toEqual(['solo', 'root', '  b', '  a', '    a1']);
    expect(findNode(forest, 'root')).toMatchObject({ descendants: 3, latest: a1.updatedAt });
    expect(findNode(forest, 'a')!.descendants).toBe(1);
    expect(pathTo(forest, 'a1')).toEqual(['root', 'a']);
    expect(familyBranches(forest, 'a1')).toBe(3);
  });

  it('starts a tree at any row listed at the top, and puts a row deeper than the one before it under that one', () => {
    // A fork listed apart from its parent (in another section, or pinned) is a tree of its own.
    expect(forestOfRows([{ c: a1 }, { c: root, depth: 0 }]).map((n) => n.c.id)).toEqual(['a1', 'root']);
    // A depth that skips a level hangs under the nearest row above it, never lost.
    const skipped = forestOfRows([{ c: root }, { c: a1, depth: 3 }, { c: solo, depth: 0 }]);
    expect(skipped.map((n) => n.c.id)).toEqual(['root', 'solo']);
    expect(skipped[0].children.map((n) => n.c.id)).toEqual(['a1']);
    // Deeper in a family too: under the row just above it, not under the family's root.
    const deep = forestOfRows([{ c: root }, { c: a, depth: 1 }, { c: a1, depth: 3 }, { c: b, depth: 1 }]);
    expect(deep[0].children.map((n) => n.c.id)).toEqual(['a', 'b']);
    expect(findNode(deep, 'a')!.children.map((n) => n.c.id)).toEqual(['a1']);
    // A family is as recent as its newest member, wherever it is listed among them.
    expect(findNode(deep, 'root')).toMatchObject({ descendants: 3, latest: a1.updatedAt });
    expect(forestOfRows([])).toEqual([]);
  });
});
