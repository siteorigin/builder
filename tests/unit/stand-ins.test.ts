/**
 * What the canvas shows of an element inserted or duplicated before its save lands (#4593), planned from the project
 * and the change's own operations: where each new element goes, as the page will find it and its list once saved, and
 * how the page stands in for it meanwhile (built like it with the styles it will have, copied from what it shows, or
 * its place kept for a bar).
 */
import { describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { descOf, treeFor } from '@shared/model';
import { ELEMENT_STUBS } from '@shared/element-stubs';
import { ICONS } from '@shared/icons';
import { insertOps, insertSelection } from '@shared/insert-at';
import { duplicateOps } from '../../src/renderer/src/lib/layer-set';
import {
  earlyDesc,
  earlyPending,
  saveWithStandIns,
  selectEarly,
  selectedEarly,
  setStandInSink,
  shownDesc,
  standInEntries,
  standInReport,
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
  it('builds a Heading where it goes in a section’s content, beside the elements of its list, with its own styles', () => {
    const p = page();
    const ops = insertOps({ owner: p.owner, parentId: p.first, slot: 'content', index: 1 }, { primitive: 'heading' }, 'element', 'n_head1');
    const entries = standInEntries(p.state, ops)!;
    const planned = applyOperations(p.state, ops).state;
    const d = (id: string, slot?: string) => descOf(planned, p.ref(id, slot));
    expect(entries).toEqual([
      {
        id: 'n_head1',
        desc: d('n_head1'),
        to: [d(p.grid), d('n_head1'), d(p.row)],
        at: 1,
        into: d(p.first, 'content'),
        el: { tag: 'h2', desc: { ctx: `page:${p.owner.id}`, node: 'n_head1' }, cls: ['so-n-n_head1'], text: ELEMENT_STUBS.heading },
        css: expect.stringContaining('.so-n-n_head1')
      }
    ]);
    expect(entries[0].into).toMatchObject({ node: p.first, slot: 'content' });
    // The rules are the page's own for the heading: nothing of any other element's.
    expect(entries[0].css).not.toContain(`so-n-${p.a}`);
    expect(shownDesc(entries, 'n_head1')).toEqual(d('n_head1'));
    expect(shownDesc(entries, p.a)).toBeNull();
    // The project is as it was: the change is planned on a copy.
    expect(treeFor(p.state, p.owner)!.nodes).not.toHaveProperty('n_head1');
  });

  it('builds a button, a picture, an icon, an empty Stack and a Badge as the site renders them before anything is chosen', () => {
    const p = page();
    const one = (spec: Parameters<typeof insertOps>[1], id: string) =>
      standInEntries(p.state, insertOps({ owner: p.owner, parentId: p.row, index: 0 }, spec, 'element', id))![0];
    const at = (node: string) => ({ ctx: `page:${p.owner.id}`, node });
    expect(one({ primitive: 'button' }, 'n_btn1').el).toEqual({
      tag: 'span',
      desc: at('n_btn1'),
      cls: ['so-btn', 'so-btn--primary', 'so-n-n_btn1'],
      attrs: { 'data-so-unlinked': '' },
      text: ELEMENT_STUBS.button
    });
    expect(one({ primitive: 'image' }, 'n_img1').el).toEqual({
      tag: 'div',
      desc: at('n_img1'),
      cls: ['so-img', 'so-img--placeholder', 'so-n-n_img1'],
      attrs: { 'aria-hidden': 'true' },
      glyph: 'image'
    });
    // Drawn as the page draws it, at its own size and color (its styles).
    const icon = one({ primitive: 'icon' }, 'n_ico1');
    expect(icon.el).toEqual({ tag: 'svg', desc: at('n_ico1'), cls: ['so-icon', 'so-n-n_ico1'], glyph: 'icon', icon: ICONS.sparkles });
    expect(icon.css).toContain('.so-n-n_ico1');
    expect(one({ primitive: 'stack' }, 'n_stk1').el).toEqual({
      tag: 'div',
      desc: at('n_stk1'),
      cls: ['so-n-n_stk1'],
      attrs: { 'data-so-empty-layout': 'Stack' }
    });
    // A Figure holds its picture and caption, each with its own address and styles.
    const figure = one({ primitive: 'figure' }, 'n_fig1');
    expect(figure.el).toMatchObject({ tag: 'figure', desc: at('n_fig1') });
    expect(figure.el!.children).toEqual([
      expect.objectContaining({ tag: 'div', glyph: 'image', desc: expect.objectContaining({ ctx: at('n').ctx }) }),
      expect.objectContaining({ tag: 'figcaption', text: ELEMENT_STUBS.caption })
    ]);
    for (const c of figure.el!.children!) expect(figure.css).toContain(`.so-n-${c.desc!.node}`);
    // A Badge's pill is its own styles: they go with it.
    const badge = one({ primitive: 'badge' }, 'n_bdg1');
    expect(badge.el).toMatchObject({ tag: 'span', cls: ['so-n-n_bdg1'] });
    expect(badge.css).toContain('.so-n-n_bdg1');
  });

  it('builds an element placed on the page’s top level in a copy of a Section that looks as its own will, else a plain one', () => {
    const p = page();
    const ops = insertOps({ owner: p.owner, parentId: null, index: 2 }, { primitive: 'paragraph' }, 'element', 'n_para1');
    const section = ops[0].type === 'node.insert' ? ops[0].newNodeId! : '';
    const entries = standInEntries(p.state, ops)!;
    const planned = applyOperations(p.state, ops).state;
    const d = (id: string, slot?: string) => descOf(planned, p.ref(id, slot));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: section, desc: d(section), to: [d(p.first), d(p.second), d(section)], at: 2, into: null });
    expect(entries[0].el).toEqual({
      tag: 'section',
      desc: { ctx: d(section).ctx, node: d(section).node },
      children: [{ tag: 'p', desc: { ctx: `page:${p.owner.id}`, node: 'n_para1' }, cls: ['so-n-n_para1'], text: ELEMENT_STUBS.paragraph }]
    });
    expect(entries[0].css).toContain('.so-n-n_para1');
    // Both Sections look as the new one will, whatever they hold: what they hold is named, to be taken out of a copy.
    expect(entries[0].shell).toHaveLength(2);
    expect(entries[0].shell).toEqual(
      expect.arrayContaining([
        { desc: d(p.first), kids: [d(p.grid), d(p.row)], slot: d(p.first, 'content') },
        { desc: d(p.second), kids: [], slot: d(p.second, 'content') }
      ])
    );
    expect(shownDesc(entries, insertSelection(ops, 'n_para1'))).toEqual({ ctx: `page:${p.owner.id}`, node: 'n_para1', items: '' });
  });

  it('keeps the place of a Grid made with its cells: the page lays them out, so nothing stands in for them', () => {
    const p = page();
    const ops = insertOps({ owner: p.owner, parentId: p.row, index: 0 }, { primitive: 'grid', starter: 'bento' }, 'element', 'n_bento');
    const entries = standInEntries(p.state, ops)!;
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: 'n_bento', at: 0, into: descOf(p.state, p.ref(p.row)) });
    expect(entries[0]).not.toHaveProperty('el');
    expect(entries[0]).not.toHaveProperty('clone');
    expect(entries[0]).not.toHaveProperty('css');
    expect(shownDesc(entries, insertSelection(ops, 'n_bento'))).toBeNull();
    // An empty Grid is built, framed as the page frames it.
    const empty = standInEntries(
      p.state,
      insertOps({ owner: p.owner, parentId: p.row, index: 0 }, { primitive: 'grid' }, 'element', 'n_grid2')
    )!;
    expect(empty[0].el).toMatchObject({ attrs: { 'data-so-empty-layout': 'Grid' } });
  });

  it('copies a placement identical to the one inserted, however it keeps an empty slot, and keeps the place of one that has none', () => {
    const p = page();
    const ops: EditOperation[] = [
      { type: 'node.insert', newNodeId: 'n_sec3', owner: p.owner, parentId: null, index: 2, componentId: 'layout.section' }
    ];
    // The second section is empty, as a new one is: what the page shows of it is what it will show of this one.
    const entries = standInEntries(p.state, ops)!;
    expect(entries[0].clone).toEqual([descOf(p.state, p.ref(p.second))]);
    expect(shownDesc(entries, 'n_sec3')).toEqual(entries[0].desc);
    // Given content and emptied again, it renders as a new one still.
    const [h] = p.step([{ type: 'node.insert', owner: p.owner, parentId: p.second, slot: 'content', primitive: 'heading' }]);
    expect(standInEntries(p.state, ops)![0]).not.toHaveProperty('clone');
    p.step([{ type: 'node.remove', owner: p.owner, nodeId: h }]);
    expect(standInEntries(p.state, ops)![0].clone).toEqual([descOf(p.state, p.ref(p.second))]);
    // Given another option (a dark ground), it no longer does: nothing on the page to copy.
    p.step([{ type: 'instance.setVariant', owner: p.owner, nodeId: p.second, axis: 'tone', variant: 'inverse' }]);
    expect(standInEntries(p.state, ops)![0]).not.toHaveProperty('clone');
  });
});

describe('what the canvas shows of an element duplicated', () => {
  it('copies what the page shows of the original, where the copy lands right after it', () => {
    const p = page();
    const ops: EditOperation[] = [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy1' }];
    const d = (id: string) => descOf(p.state, p.ref(id));
    expect(standInEntries(p.state, ops)).toEqual([
      { id: 'n_copy1', desc: d('n_copy1'), to: [d(p.a), d('n_copy1'), d(p.b)], at: 1, into: d(p.grid), clone: [d(p.a)] }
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
    const d = (st: ProjectState, id: string) => descOf(st, p.ref(id));
    const list = [p.first, p.second, ...named].map((id) => d(planned, id));
    expect(entries.map((e) => [e.id, e.desc, e.to, e.at, e.clone])).toEqual([
      [named[0], d(planned, named[0]), list, 2, [d(p.state, p.first)]],
      [named[1], d(planned, named[1]), list, 3, [d(p.state, p.second)]]
    ]);
    // A copy of a placement is found by its design's root: the selection's outline goes there.
    expect(shownDesc(entries, named[0])).toEqual(d(planned, named[0]));
  });

  it('plans nothing for a change the project refuses, or one that reaches into another document', () => {
    const p = page();
    expect(standInEntries(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: 'n_missing' }])).toBeNull();
    const shell: OwnerRef = { kind: 'shell', id: 'footer' };
    const other: OwnerRef = { kind: 'page', id: 'pg_other' };
    for (const elsewhere of [shell, other])
      expect(
        standInEntries(p.state, [
          { type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy2' },
          { type: 'node.insert', owner: elsewhere, parentId: null, primitive: 'heading' }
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
    // Only the copy of the element itself is named: what it holds is copied too, with ids of its own.
    const sec = applyOperations(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: p.first, newNodeId: 'n_named2' }]).state;
    const copy = treeFor(sec, p.owner)!.nodes.n_named2;
    expect(copy).toMatchObject({ kind: 'instance' });
    const held = (copy as { slots: Record<string, string[]> }).slots.content;
    expect(held).toHaveLength(2);
    expect(held).not.toContain(p.grid);
    expect(held).not.toContain(p.row);
    expect(() => applyOperations(p.state, [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: p.b }])).toThrow(
      /already exists/
    );
  });
});

describe('saving with stand-ins', () => {
  it('shows them before the save is sent, selects from what the page says it shows, then hands them over or takes them away', async () => {
    const p = page();
    const ops: EditOperation[] = [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy3' }];
    const log: string[] = [];
    const ids: string[] = [];
    let sent: StandInEntry[] = [];
    setStandInSink({
      show: (id, e) => {
        ids.push(id);
        sent = e;
        log.push(`show ${e.length}`);
        return true;
      },
      handoff: (id, revision) => log.push(`handoff ${id === ids.at(-1)} ${revision}`),
      clear: (id) => log.push(`clear ${id === ids.at(-1)}`)
    });
    try {
      const heard: Array<StandInEntry[] | 'gone'> = [];
      let release!: () => void;
      // Selected as the page shows it, in what it hears: it waits for this save.
      const picked: ElementRef = { owner: p.owner, instancePath: [], nodeId: 'n_copy3' };
      const saving = saveWithStandIns(
        p.state,
        ops,
        async () => {
          log.push('save');
          // The page answers while the save is on its way: it shows the copy.
          standInReport(ids.at(-1)!, [0]);
          await new Promise<void>((r) => (release = r));
          return { ok: true as const, revision: 7 };
        },
        (shown) => {
          heard.push(shown);
          selectEarly(picked, shown[0].desc);
        },
        () => heard.push('gone')
      );
      expect(heard).toEqual([sent]);
      expect(earlyPending(picked)).toBe(true);
      // One selected outside any save waits for none.
      const elsewhere: ElementRef = { ...picked };
      expect(earlyPending(selectEarly(elsewhere, sent[0].desc))).toBe(false);
      release();
      expect(await saving).toEqual({ ok: true, revision: 7 });
      // Its save is over: an update that does not have it lets it go.
      expect(earlyPending(picked)).toBe(false);
      expect(selectedEarly(picked)).toBe(true);
      // Once the save has answered, what the page says is no longer heard.
      standInReport(ids.at(-1)!, null);
      expect(heard).toEqual([sent]);
      // Refused, or the page took them away first: what was selected as they showed waits no longer, and the page's
      // word after that is not heard.
      const second: ElementRef = { ...picked };
      await saveWithStandIns(
        p.state,
        ops,
        async () => {
          standInReport(ids.at(-1)!, [0]);
          expect(earlyPending(second)).toBe(true);
          standInReport(ids.at(-1)!, null);
          expect(earlyPending(second)).toBe(false);
          standInReport(ids.at(-1)!, [0]);
          return { ok: false as const, revision: 0 };
        },
        (shown) => {
          heard.push(shown);
          selectEarly(second, shown[0].desc);
        },
        () => heard.push('gone')
      );
      expect(heard).toEqual([sent, sent, 'gone']);
      // A save that throws takes them away too, and throws on.
      await expect(
        saveWithStandIns(p.state, ops, async () => {
          throw new Error('gone');
        })
      ).rejects.toThrow('gone');
      expect(log).toEqual(['show 1', 'save', 'handoff true 7', 'show 1', 'clear true', 'show 1', 'clear true']);
      // A canvas that cannot show them (Preview) is never asked to hand them over or take them away.
      setStandInSink({ show: () => false, handoff: () => log.push('handoff'), clear: () => log.push('clear') });
      await saveWithStandIns(p.state, ops, async () => ({ ok: true as const, revision: 8 }));
      expect(log).toHaveLength(7);
    } finally {
      setStandInSink(null);
    }
  });

  it('tells the saver only of the entries the page says it shows', async () => {
    const p = page();
    const ops = duplicateOps({ owner: p.owner, parentId: p.grid, list: [p.a, p.b], ids: [p.a, p.b], indexes: [0, 1] });
    let id = '';
    let sent: StandInEntry[] = [];
    setStandInSink({ show: (i, e) => ((id = i), (sent = e), true), handoff: () => undefined, clear: () => undefined });
    try {
      const heard: StandInEntry[][] = [];
      await saveWithStandIns(
        p.state,
        ops,
        async () => {
          standInReport(id, [1]);
          return { ok: true as const, revision: 3 };
        },
        (shown) => heard.push(shown)
      );
      expect(sent).toHaveLength(2);
      expect(heard).toEqual([[sent[1]]]);
      await saveWithStandIns(
        p.state,
        ops,
        async () => {
          standInReport(id, [0, 1]);
          return { ok: true as const, revision: 4 };
        },
        (shown) => heard.push(shown)
      );
      expect(heard.at(-1)).toEqual(sent);
    } finally {
      setStandInSink(null);
    }
  });

  it('lets the stand-ins go when the page never says so and the save never answers', async () => {
    vi.useFakeTimers();
    const p = page();
    const ops: EditOperation[] = [{ type: 'node.duplicate', owner: p.owner, nodeId: p.a, newNodeId: 'n_copy9' }];
    let id = '';
    const log: string[] = [];
    setStandInSink({
      show: (i) => ((id = i), true),
      handoff: (i) => log.push(i === id ? 'handoff' : 'handoff of another'),
      clear: (i) => log.push(i === id ? 'clear' : 'clear of another')
    });
    try {
      const picked: ElementRef = { owner: p.owner, instancePath: [], nodeId: 'n_copy9' };
      let answer!: (r: { ok: true; revision: number }) => void;
      const saving = saveWithStandIns(
        p.state,
        ops,
        () => new Promise<{ ok: true; revision: number }>((r) => (answer = r)),
        (shown) => {
          log.push('shown');
          selectEarly(picked, shown[0].desc);
        },
        () => log.push('gone')
      );
      standInReport(id, [0]);
      expect(earlyPending(picked)).toBe(true);
      // The page's document was replaced, say: no word of its stand-ins comes.
      await vi.advanceTimersByTimeAsync(15000);
      expect(log).toEqual(['shown']);
      // They go, from the page too should it show them late, and what it says after is not heard.
      await vi.advanceTimersByTimeAsync(1500);
      expect(log).toEqual(['shown', 'gone', 'clear']);
      expect(earlyPending(picked)).toBe(false);
      standInReport(id, [0]);
      expect(log).toEqual(['shown', 'gone', 'clear']);
      answer({ ok: true, revision: 5 });
      await saving;
      expect(log).toEqual(['shown', 'gone', 'clear', 'handoff']);
    } finally {
      setStandInSink(null);
      vi.useRealTimers();
    }
  });

  it('marks a selection made as the canvas showed the element, with where the canvas shows it', () => {
    const r: ElementRef = { owner: { kind: 'page', id: 'p' }, instancePath: [], nodeId: 'n_x' };
    const at = { ctx: 'page:p|n_x', node: 'n_root', items: '' };
    expect(selectedEarly(r)).toBe(false);
    expect(earlyDesc(r)).toBeNull();
    expect(selectEarly(r, at)).toBe(r);
    expect(selectedEarly(r)).toBe(true);
    expect(earlyDesc(r)).toBe(at);
    // No save shown with stand-ins is on its way: an update that does not have it lets it go.
    expect(earlyPending(r)).toBe(false);
    expect(selectedEarly({ ...r })).toBe(false);
    expect(selectedEarly(null)).toBe(false);
  });
});
