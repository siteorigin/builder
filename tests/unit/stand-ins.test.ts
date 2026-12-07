/**
 * What the canvas shows of an element inserted or duplicated before its save lands (#4593), planned from the project
 * and the change's own operations: where each new element goes, as the page will find it and its list once saved, and
 * how the page stands in for it meanwhile (built like it, copied from what it shows, or its place kept for a bar).
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { descOf, treeFor } from '@shared/model';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { insertOps, insertSelection } from '@shared/insert-at';
import { duplicateOps } from '../../src/renderer/src/lib/layer-set';
import {
  saveWithStandIns,
  selectEarly,
  selectedEarly,
  setStandInSink,
  showsAtOnce,
  standInEntries,
  type StandInEntry
} from '../../src/renderer/src/lib/stand-ins';

/** Two sections; the first holds a Grid with two paragraphs and an empty Row under it, the second nothing. */
function page() {
  let state: ProjectState = createStarterState('blank', 'Artists', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const out = applyOperations(state, ops);
    state = out.state;
    return out.results.map((r) => r.nodeId as string);
  };
  const [first, second] = step([
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' },
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
  ]);
  const [grid, row] = step([
    { type: 'node.insert', owner, parentId: first, slot: 'content', primitive: 'grid' },
    { type: 'node.insert', owner, parentId: first, slot: 'content', primitive: 'row' }
  ]);
  const [a, b] = step([
    { type: 'node.insert', owner, parentId: grid, primitive: 'paragraph', text: 'Ada' },
    { type: 'node.insert', owner, parentId: grid, primitive: 'paragraph', text: 'Bo' }
  ]);
  const ref = (nodeId: string, slot?: string): ElementRef => ({ owner, instancePath: [], nodeId, ...(slot ? { slot } : {}) });
  return {
    /** The project as the last step left it. */
    get state() {
      return state;
    },
    owner,
    first,
    second,
    grid,
    row,
    a,
    b,
    ref,
    step
  };
}

describe('what the canvas shows of an element inserted', () => {
  it('builds a Heading where it goes in a section’s content, beside the elements of its list', () => {
    const p = page();
    const ops = insertOps({ owner: p.owner, parentId: p.first, slot: 'content', index: 1 }, { primitive: 'heading' }, 'element', 'n_head1');
    const entries = standInEntries(p.state, ops)!;
    const d = (id: string, slot?: string) => descOf(p.state, p.ref(id, slot));
    expect(entries).toEqual([
      {
        desc: d('n_head1'),
        to: [d(p.grid), d('n_head1'), d(p.row)],
        at: 1,
        into: d(p.first, 'content'),
        el: { tag: 'h2', desc: { ctx: `page:${p.owner.id}`, node: 'n_head1' }, text: ELEMENT_STUBS.heading }
      }
    ]);
    expect(entries[0].into).toMatchObject({ node: p.first, slot: 'content' });
    expect(showsAtOnce(entries, 'n_head1')).toBe(true);
    // The project is as it was: the change is planned on a copy.
    expect(treeFor(p.state, p.owner)!.nodes).not.toHaveProperty('n_head1');
  });

  it('builds a button, a picture and an empty Stack as the site renders them before anything is chosen', () => {
    const p = page();
    const one = (spec: Parameters<typeof insertOps>[1], id: string) =>
      standInEntries(p.state, insertOps({ owner: p.owner, parentId: p.row, index: 0 }, spec, 'element', id))![0].el;
    const at = (node: string) => ({ ctx: `page:${p.owner.id}`, node });
    expect(one({ primitive: 'button' }, 'n_btn1')).toEqual({
      tag: 'span',
      desc: at('n_btn1'),
      cls: ['so-btn', 'so-btn--primary'],
      attrs: { 'data-so-unlinked': '' },
      text: ELEMENT_STUBS.button
    });
    expect(one({ primitive: 'image' }, 'n_img1')).toEqual({
      tag: 'div',
      desc: at('n_img1'),
      cls: ['so-img', 'so-img--placeholder'],
      attrs: { 'aria-hidden': 'true' },
      glyph: 'image'
    });
    expect(one({ primitive: 'stack' }, 'n_stk1')).toEqual({ tag: 'div', desc: at('n_stk1'), attrs: { 'data-so-empty-layout': 'Stack' } });
    // A Figure holds its picture and caption, each with its own address.
    expect(one({ primitive: 'figure' }, 'n_fig1')).toMatchObject({
      tag: 'figure',
      desc: at('n_fig1'),
      children: [
        { tag: 'div', glyph: 'image' },
        { tag: 'figcaption', text: ELEMENT_STUBS.caption }
      ]
    });
  });

  it('builds an element placed on the page’s top level inside the section made for it, selected inside it', () => {
    const p = page();
    const ops = insertOps({ owner: p.owner, parentId: null, index: 2 }, { primitive: 'paragraph' }, 'element', 'n_para1');
    const section = ops[0].type === 'node.insert' ? ops[0].newNodeId! : '';
    const entries = standInEntries(p.state, ops)!;
    const planned = applyOperations(p.state, ops).state;
    const d = (id: string) => descOf(planned, p.ref(id));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ desc: d(section), to: [d(p.first), d(p.second), d(section)], at: 2, into: null });
    // The section is found by its design's root, inside the placement: so is its stand-in.
    expect(entries[0].desc.ctx).toBe(`page:${p.owner.id}|${section}`);
    expect(entries[0].el).toEqual({
      tag: 'section',
      desc: { ctx: d(section).ctx, node: d(section).node },
      children: [{ tag: 'p', desc: { ctx: `page:${p.owner.id}`, node: 'n_para1' }, text: ELEMENT_STUBS.paragraph }]
    });
    expect(showsAtOnce(entries, insertSelection(ops, 'n_para1'))).toBe(true);
  });

  it('keeps the place of a Grid made with its cells: the page lays them out, so nothing stands in for them', () => {
    const p = page();
    const ops = insertOps({ owner: p.owner, parentId: p.row, index: 0 }, { primitive: 'grid', starter: 'bento' }, 'element', 'n_bento');
    const entries = standInEntries(p.state, ops)!;
    expect(entries).toHaveLength(1);
    expect(entries[0].desc.node).toBe('n_bento');
    expect(entries[0]).not.toHaveProperty('el');
    expect(entries[0]).not.toHaveProperty('clone');
    expect(showsAtOnce(entries, insertSelection(ops, 'n_bento'))).toBe(false);
  });

  it('copies a placement identical to the one inserted, and keeps the place of one that has none', () => {
    const p = page();
    const ops: EditOperation[] = [
      { type: 'node.insert', newNodeId: 'n_sec3', owner: p.owner, parentId: null, index: 2, componentId: 'layout.section' }
    ];
    // The second section is empty, as a new one is: what the page shows of it is what it will show of this one.
    const entries = standInEntries(p.state, ops)!;
    expect(entries[0].clone).toEqual([descOf(p.state, p.ref(p.second))]);
    expect(showsAtOnce(entries, 'n_sec3')).toBe(true);
    // Given content, it no longer renders as a new one does: nothing on the page to copy.
    p.step([{ type: 'node.insert', owner: p.owner, parentId: p.second, slot: 'content', primitive: 'heading' }]);
    const none = standInEntries(p.state, ops)!;
    expect(none[0]).not.toHaveProperty('clone');
    expect(none[0]).not.toHaveProperty('el');
    expect(showsAtOnce(none, 'n_sec3')).toBe(false);
  });
});

describe('what the canvas shows of an element duplicated', () => {
  it('copies what the page shows of the original, where the copy lands right after it', () => {
    const p = page();
    const ops: EditOperation[] = [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy1' }];
    const d = (id: string) => descOf(p.state, p.ref(id));
    expect(standInEntries(p.state, ops)).toEqual([
      { desc: d('n_copy1'), to: [d(p.a), d('n_copy1'), d(p.b)], at: 1, into: d(p.grid), clone: [d(p.a)] }
    ]);
  });

  it('copies each of the layers duplicated together, each of its own original, in their order after the last', () => {
    const p = page();
    const ops = duplicateOps({ owner: p.owner, parentId: null, list: [p.first, p.second], ids: [p.first, p.second], indexes: [0, 1] });
    const named = ops.map((op) => (op.type === 'node.duplicate' ? op.newNodeId! : ''));
    expect(named.every((id) => /^n_[a-z0-9]{4,32}$/.test(id))).toBe(true);
    const entries = standInEntries(p.state, ops)!;
    const planned = applyOperations(p.state, ops).state;
    expect(treeFor(planned, p.owner)!.rootIds).toEqual([p.first, p.second, ...named]);
    expect(entries.map((e) => [e.desc.ctx, e.at, e.clone])).toEqual([
      [`page:${p.owner.id}|${named[0]}`, 2, [descOf(p.state, p.ref(p.first))]],
      [`page:${p.owner.id}|${named[1]}`, 3, [descOf(p.state, p.ref(p.second))]]
    ]);
  });

  it('plans nothing for a change the project refuses, or one that reaches into another document', () => {
    const p = page();
    expect(standInEntries(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: 'n_missing' }])).toBeNull();
    const shell: OwnerRef = { kind: 'shell', id: 'footer' };
    expect(
      standInEntries(p.state, [
        { type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy2' },
        { type: 'node.insert', owner: shell, parentId: null, primitive: 'heading' }
      ])
    ).toBeNull();
  });
});

describe('node.duplicate naming its copy', () => {
  it('gives the copy the id asked for, and refuses one the document already uses', () => {
    const p = page();
    const out = applyOperations(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_named1' }]);
    expect(out.results[0].nodeId).toBe('n_named1');
    expect(treeFor(out.state, p.owner)!.nodes[p.grid]).toMatchObject({ children: [p.a, 'n_named1', p.b] });
    // Only the copy of the element itself is named: what it holds gets ids of its own.
    const sec = applyOperations(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: p.first, newNodeId: 'n_named2' }]).state;
    const copy = treeFor(sec, p.owner)!.nodes.n_named2;
    expect(copy).toMatchObject({ kind: 'instance' });
    expect(Object.values((copy as { slots: Record<string, string[]> }).slots).flat()).not.toContain(p.grid);
    expect(() => applyOperations(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: p.b }])).toThrow(
      /already exists/
    );
  });
});

describe('saving with stand-ins', () => {
  const entries: StandInEntry[] = [];
  it('shows them before the save is sent, then hands them to its revision, or takes them away when it is refused', async () => {
    const p = page();
    const ops: EditOperation[] = [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy3' }];
    const log: string[] = [];
    setStandInSink({
      show: (id, e) => {
        entries.push(...e);
        log.push(`show ${e.length}`);
        return true;
      },
      handoff: (_id, revision) => log.push(`handoff ${revision}`),
      clear: () => log.push('clear')
    });
    try {
      let heard: StandInEntry[] | null = null;
      const ok = await saveWithStandIns(
        p.state,
        ops,
        async () => {
          log.push('save');
          return { ok: true as const, revision: 7 };
        },
        (shown) => (heard = shown)
      );
      expect(ok).toEqual({ ok: true, revision: 7 });
      expect(heard).toEqual(entries);
      expect(showsAtOnce(heard, 'n_copy3')).toBe(true);
      await saveWithStandIns(p.state, ops, async () => ({ ok: false as const, revision: 0 }));
      // A save that throws takes them away too, and throws on.
      await expect(
        saveWithStandIns(p.state, ops, async () => {
          throw new Error('gone');
        })
      ).rejects.toThrow('gone');
      expect(log).toEqual(['show 1', 'save', 'handoff 7', 'show 1', 'clear', 'show 1', 'clear']);
      // A canvas that cannot show them (Preview) is never asked to hand them over or take them away.
      setStandInSink({ show: () => false, handoff: () => log.push('handoff'), clear: () => log.push('clear') });
      let none: StandInEntry[] | null | undefined;
      await saveWithStandIns(
        p.state,
        ops,
        async () => ({ ok: true as const, revision: 8 }),
        (shown) => (none = shown)
      );
      expect(none).toBeNull();
      expect(log).toHaveLength(7);
    } finally {
      setStandInSink(null);
    }
  });

  it('marks only the selection made as the canvas showed the element', () => {
    const r: ElementRef = { owner: { kind: 'page', id: 'p' }, instancePath: [], nodeId: 'n_x' };
    expect(selectedEarly(r)).toBe(false);
    expect(selectEarly(r)).toBe(r);
    expect(selectedEarly(r)).toBe(true);
    expect(selectedEarly({ ...r })).toBe(false);
    expect(selectedEarly(null)).toBe(false);
  });
});
