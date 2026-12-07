/**
 * Moving a header menu link in the Inspector (#4084): a top-level link moves with the links under it and passes each
 * top-level link with its submenu, so no link changes which link it shows under as a side effect; a submenu link still
 * moves one row, into or out of a submenu. Each move is planned on the rows shown (planRowMove) and made as the engine's
 * single-row moves in one step (moveOperations), checked here against the engine itself.
 */
import { describe, expect, it } from 'vitest';
import type { ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { headerMenu, shownUnder } from '@engine/tree';
import { dropSlot, moveOperations, moveRuns, moveStep, planRowMove, runMoves } from '../../src/renderer/src/lib/list-editor';

const header = { kind: 'shell', id: 'header' } as const;
/** Menu rows from a short spec: a leading "-" marks a link to show under the link above. */
const rows = (...spec: string[]): ListItem[] =>
  spec.map((s) => ({ id: s.replace(/^-/, ''), label: s.replace(/^-/, ''), sub: s.startsWith('-') }));
/** The menu as the website shows it: each link, indented when it shows under another. */
const shown = (items: ReadonlyArray<ListItem>) => {
  const under = shownUnder(items);
  return items.map((it, i) => `${under[i] ? '  ' : ''}${it.id}`);
};
/** The link each row shows under, by ID (null at the top level). */
const parents = (items: ReadonlyArray<ListItem>) => {
  const under = shownUnder(items);
  const out: Record<string, string | null> = {};
  let top: string | null = null;
  items.forEach((it, i) => {
    if (!under[i]) top = it.id;
    out[it.id] = under[i] ? top : null;
  });
  return out;
};

/** The business starter with its header menu set to `items`. */
function withMenu(items: ListItem[]): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  headerMenu(s)!.node.props.links = items.map((it) => ({ ...it, link: { type: 'url', target: `https://example.com/${it.id}` } }));
  return s;
}
const menuOf = (s: ProjectState) => headerMenu(s)!.node.props.links as ListItem[];

/** Moves row `id` up or down one place as the Inspector does, through the engine: the menu after it. */
function press(s: ProjectState, id: string, direction: 'up' | 'down'): ListItem[] {
  const items = menuOf(s);
  const i = items.findIndex((x) => x.id === id);
  const to = moveStep(items, true, i, direction);
  if (to === null) throw new Error(`${id} has no move ${direction}`);
  const plan = planRowMove(items, true, i, to)!;
  const ops = moveOperations(
    header,
    headerMenu(s)!.node.id,
    'links',
    items.map((x) => x.id),
    plan
  );
  return menuOf(applyOperations(s, ops).state);
}

describe('moving a header menu link with its submenu (#4084)', () => {
  it('moves Services above Contact with Web still under it', () => {
    const s = withMenu(rows('Home', 'Contact', 'Services', '-Web', 'About'));
    const after = press(s, 'Services', 'up');
    expect(shown(after)).toEqual(['Home', 'Services', '  Web', 'Contact', 'About']);
    expect(parents(after).Web).toBe('Services');
  });

  it('passes a whole group, moving up and down', () => {
    const start = rows('A', '-a1', '-a2', 'B', '-b1', 'C');
    const s = withMenu(start);
    const up = press(s, 'B', 'up');
    expect(shown(up)).toEqual(['B', '  b1', 'A', '  a1', '  a2', 'C']);
    const down = press(s, 'A', 'down');
    expect(shown(down)).toEqual(['B', '  b1', 'A', '  a1', '  a2', 'C']);
    // A link without a submenu passes a group whole too, and every link keeps the link it shows under.
    expect(shown(press(s, 'C', 'up'))).toEqual(['A', '  a1', '  a2', 'C', 'B', '  b1']);
    expect(shown(press(withMenu(up), 'B', 'down'))).toEqual(shown(start));
    for (const after of [up, down]) expect(parents(after)).toEqual(parents(start));
  });

  it('still moves a submenu link one row, into and out of a submenu', () => {
    const s = withMenu(rows('A', '-a1', '-a2', 'B', '-b1'));
    expect(shown(press(s, 'a1', 'down'))).toEqual(['A', '  a2', '  a1', 'B', '  b1']);
    expect(shown(press(s, 'a2', 'down'))).toEqual(['A', '  a1', 'B', '  a2', '  b1']);
    expect(shown(press(s, 'b1', 'up'))).toEqual(['A', '  a1', '  a2', '  b1', 'B']);
  });

  it('keeps a first link marked to show under the one above at the top level, even with the top level full', () => {
    // A* shows at the top level only while it is first: moving it, or putting a link above it, would take it (and its
    // submenu) into another link's. Its switch goes off first, while it is still first, so the menu never shows more
    // top-level links than it allows, even for a moment.
    const s = withMenu([...rows('-A', '-a1'), ...rows('B', '-b1', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J')]);
    expect(headerMenu(s)!.schema.maxTopLevel).toBe(10);
    const down = press(s, 'A', 'down');
    expect(shown(down).slice(0, 4)).toEqual(['B', '  b1', 'A', '  a1']);
    expect(down.find((x) => x.id === 'A')!.sub).toBe(false);
    const up = press(s, 'B', 'up');
    expect(shown(up).slice(0, 4)).toEqual(['B', '  b1', 'A', '  a1']);
    // A submenu link moved above it becomes a top-level link of its own, which a full top level has no room for: the
    // first link no longer makes room by joining its submenu.
    const items = menuOf(s);
    const promote = planRowMove(items, true, 1, 0)!;
    expect(promote.top).toEqual(['A']);
    expect(() =>
      applyOperations(
        s,
        moveOperations(
          header,
          headerMenu(s)!.node.id,
          'links',
          items.map((x) => x.id),
          promote
        )
      )
    ).toThrow(/at most 10 items at the top level/);
  });

  it('moves a group on a menu still showing its design’s links', () => {
    const s = createStarterState('business', 'Test Studio', false);
    const menu = headerMenu(s)!;
    delete menu.node.props.links;
    // A design of its own whose menu has a submenu, on a copy, so the catalogue's own stays as it is.
    const items = rows('One', 'Two', '-Three', 'Four').map((it) => ({
      ...it,
      link: { type: 'url', target: `https://example.com/${it.id}` }
    }));
    const def = s.components[menu.node.definitionId];
    s.components[def.id] = { ...def, properties: { ...def.properties, links: { ...menu.schema, default: items } } };
    const plan = planRowMove(items, true, 1, 0)!;
    expect(plan.with).toEqual(['Three']);
    const r = applyOperations(
      s,
      moveOperations(
        header,
        menu.node.id,
        'links',
        items.map((x) => x.id),
        plan
      )
    );
    expect(shown(menuOf(r.state).map((x) => ({ ...x, id: x.label as string })))).toEqual(['Two', '  Three', 'One', 'Four']);
  });
});

describe('the moves a menu row offers', () => {
  const items = rows('A', '-a1', '-a2', 'B', '-b1', 'C');

  it('takes a top-level link’s submenu along, and moves every other row alone', () => {
    expect(moveRuns(items, true)).toEqual([
      { start: 0, end: 3 },
      { start: 1, end: 2 },
      { start: 2, end: 3 },
      { start: 3, end: 5 },
      { start: 4, end: 5 },
      { start: 5, end: 6 }
    ]);
    expect(moveRuns(items, false).every((r) => r.end === r.start + 1)).toBe(true);
    // A first link marked to show under the one above is at the top level, with the links after it.
    expect(moveRuns(rows('-X', '-x1', 'B'), true)[0]).toEqual({ start: 0, end: 2 });
  });

  it('is first or last by the group it moves, not by its row', () => {
    expect(moveStep(items, true, 0, 'up')).toBeNull();
    expect(moveStep(items, true, 0, 'down')).toBe(2);
    expect(moveStep(items, true, 3, 'up')).toBe(0);
    expect(moveStep(items, true, 3, 'down')).toBe(4);
    expect(moveStep(items, true, 5, 'down')).toBeNull();
    // The last group's link is last, though rows follow it.
    expect(moveStep(rows('A', 'B', '-b1'), true, 1, 'down')).toBeNull();
    // A menu of one group has nowhere to move it.
    expect(moveStep(rows('A', '-a1'), true, 0, 'down')).toBeNull();
    expect(moveStep(rows('A', '-a1'), true, 0, 'up')).toBeNull();
    // A submenu link and a flat list's row move one row, and stop only at either end.
    expect(moveStep(items, true, 1, 'up')).toBe(0);
    expect(moveStep(items, true, 4, 'down')).toBe(5);
    expect(moveStep(items, false, 0, 'down')).toBe(1);
    expect(moveStep(items, false, 3, 'up')).toBe(2);
  });

  it('drops a link with its submenu only between top-level groups, at the nearer edge of a submenu', () => {
    // Before B (3): A lands after B's group.
    expect(dropSlot(items, true, 5, 3)).toEqual({ at: 3, index: 3 });
    // Into A's submenu: before a2 is nearer A's end, before a1 nearer its start.
    expect(dropSlot(items, true, 5, 2)).toEqual({ at: 3, index: 3 });
    expect(dropSlot(items, true, 5, 1)).toEqual({ at: 0, index: 0 });
    // Inside or right beside its own group: no move.
    expect(dropSlot(items, true, 3, 4)).toBeNull();
    expect(dropSlot(items, true, 3, 3)).toBeNull();
    expect(dropSlot(items, true, 3, 5)).toBeNull();
    expect(dropSlot(items, true, 0, 6)).toEqual({ at: 6, index: 3 });
    // A submenu link drops anywhere.
    expect(dropSlot(items, true, 4, 1)).toEqual({ at: 1, index: 1 });
    expect(dropSlot(items, true, 1, 5)).toEqual({ at: 5, index: 4 });
    // A row of a flat list drops anywhere too: before row 3, moving down, it lands at 2.
    expect(dropSlot(items, false, 0, 3)).toEqual({ at: 3, index: 2 });
    expect(dropSlot(items, false, 0, 1)).toBeNull();
  });

  it('plans no move that would split another link’s submenu', () => {
    expect(planRowMove(items, true, 5, 1)).toBeNull();
    expect(planRowMove(items, true, 5, 4)).toBeNull();
    expect(planRowMove(items, true, 0, 1)).toBeNull();
    expect(planRowMove(items, true, 5, 3)).toMatchObject({ itemId: 'C', index: 3, with: [], top: [] });
    expect(planRowMove(items, true, 0, 3)).toMatchObject({ itemId: 'A', index: 3, with: ['a1', 'a2'], top: [] });
  });

  it('moves nothing in a menu whose rows can’t be told apart by ID', () => {
    const twins = rows('A', '-a1', 'B', '-b1').map((it) => (it.id === 'b1' ? { ...it, id: 'a1' } : it));
    expect(planRowMove(twins, true, 2, 0)).toBeNull();
    // A flat list moves one row by its ID, as before.
    expect(planRowMove(twins, false, 2, 0)).toMatchObject({ itemId: 'B', index: 0 });
  });

  it('keeps the old first link at the top level when a submenu link moves above it', () => {
    const plan = planRowMove(rows('-X', '-x1', 'B'), true, 1, 0);
    expect(plan).toMatchObject({ itemId: 'x1', index: 0, with: [], top: ['X'] });
  });

  it('orders the single-row moves so each finds the rows it has not moved yet', () => {
    const order = ['A', 'a1', 'B', 'b1', 'b2'];
    const apply = (steps: Array<{ itemId: string; index: number }>, from: string[] = order) =>
      steps.reduce((list, st) => {
        const next = list.filter((x) => x !== st.itemId);
        next.splice(Math.min(st.index, next.length), 0, st.itemId);
        return next;
      }, from);
    expect(apply(runMoves(order, ['A', 'a1'], 3))).toEqual(['B', 'b1', 'b2', 'A', 'a1']);
    expect(apply(runMoves(order, ['B', 'b1', 'b2'], 0))).toEqual(['B', 'b1', 'b2', 'A', 'a1']);
    // Past a link of one row, either way.
    expect(apply(runMoves(['A', 'a1', 'B'], ['A', 'a1'], 1), ['A', 'a1', 'B'])).toEqual(['B', 'A', 'a1']);
    expect(apply(runMoves(['B', 'A', 'a1'], ['A', 'a1'], 0), ['B', 'A', 'a1'])).toEqual(['A', 'a1', 'B']);
  });
});
