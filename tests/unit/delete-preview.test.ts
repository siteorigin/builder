/**
 * An element deleted, taken off the canvas before its save (#4506), the editor's side: what the page is asked to take
 * off, read from the project before the save, and the one answer each deletion gives the page however many tries its
 * save takes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deletionAddress,
  deletionShow,
  placementsShown,
  setDeletionSink,
  showDeletion,
  type DeletionShow
} from '../../src/renderer/src/lib/delete-preview';
import { throughPlacement } from '@shared/model';
import type { ElementRef, OwnerRef, ProjectState } from '@shared/types';

const page: OwnerRef = { kind: 'page', id: 'p' };
const stack = { base: { layout: 'stack' } };
const state = () =>
  ({
    pages: {
      p: {
        id: 'p',
        rootIds: ['s', 'h'],
        nodes: {
          s: {
            id: 's',
            kind: 'element',
            tag: 'section',
            children: ['box', 'named', 'plain', 'track', 'picked', 'two', 'wide', 'folds', 'list']
          },
          box: { id: 'box', kind: 'element', tag: 'div', styles: stack, children: ['only'] },
          only: { id: 'only', kind: 'text', tag: 'p', text: 'Only' },
          named: { id: 'named', kind: 'element', tag: 'div', name: ' Column 1 ', styles: stack, children: ['n1'] },
          n1: { id: 'n1', kind: 'text', tag: 'p', text: 'One' },
          plain: { id: 'plain', kind: 'element', tag: 'div', children: ['p1'] },
          p1: { id: 'p1', kind: 'text', tag: 'p', text: 'One' },
          track: { id: 'track', kind: 'element', tag: 'ul', carousel: true, styles: { base: { layout: 'row' } }, children: ['t1'] },
          t1: { id: 't1', kind: 'element', tag: 'li', children: [] },
          picked: { id: 'picked', kind: 'element', tag: { $prop: 'tag' }, children: ['k1'] },
          k1: { id: 'k1', kind: 'text', tag: 'p', text: 'One' },
          two: { id: 'two', kind: 'element', tag: 'div', styles: stack, children: ['w1', 'w2'] },
          w1: { id: 'w1', kind: 'text', tag: 'p', text: 'One' },
          w2: { id: 'w2', kind: 'text', tag: 'p', text: 'Two' },
          // A Stack laid out only on wide screens, and one an entry layout drops when it holds nothing.
          wide: { id: 'wide', kind: 'element', tag: 'div', styles: { desktop: { layout: 'row' } }, children: ['wd1'] },
          wd1: { id: 'wd1', kind: 'text', tag: 'p', text: 'One' },
          folds: { id: 'folds', kind: 'element', tag: 'div', styles: stack, collapseEmpty: true, children: ['f1'] },
          f1: { id: 'f1', kind: 'text', tag: 'p', text: 'One' },
          // A list whose rows each render a title and a nested list's items: the list itself renders no element.
          list: { id: 'list', kind: 'repeat', children: ['title', 'mid', 'inner'] },
          title: { id: 'title', kind: 'text', tag: 'h3', text: 'Title' },
          mid: { id: 'mid', kind: 'text', tag: 'p', text: 'Middle' },
          inner: { id: 'inner', kind: 'repeat', children: ['item'] },
          item: { id: 'item', kind: 'element', tag: 'div', children: ['in1'] },
          in1: { id: 'in1', kind: 'text', tag: 'p', text: 'Item' },
          h: { id: 'h', kind: 'instance', definitionId: 'hero', props: {}, slots: { body: ['g1', 'g2', 'g3'] } },
          g1: { id: 'g1', kind: 'text', tag: 'p', text: 'One' },
          g2: { id: 'g2', kind: 'text', tag: 'p', text: 'Two' },
          g3: { id: 'g3', kind: 'text', tag: 'p', text: 'Three' }
        }
      }
    },
    components: {
      hero: {
        id: 'hero',
        kind: 'managed',
        name: 'Hero',
        properties: {},
        tree: {
          rootIds: ['hr'],
          nodes: {
            hr: { id: 'hr', kind: 'element', tag: 'section', children: ['sl'] },
            sl: { id: 'sl', kind: 'slot', slot: 'body', children: ['fb'] },
            fb: { id: 'fb', kind: 'text', tag: 'p', text: 'Fallback' }
          }
        }
      }
    }
  }) as unknown as ProjectState;

describe('what the page takes off for a deletion', () => {
  it('names each element as the page finds it in every row, a placement by the root its design renders', () => {
    expect(deletionShow(state(), page, ['w1'])).toEqual({ descs: [{ ctx: 'page:p', node: 'w1' }], empty: [] });
    expect(deletionShow(state(), page, ['h'])?.descs).toEqual([{ ctx: 'page:p|h', node: 'hr' }]);
    // A list by the elements each of its rows renders, nested lists' too, each one of what a row renders.
    expect(deletionShow(state(), page, ['list'])?.descs).toEqual([
      { ctx: 'page:p', node: 'title', edge: true },
      { ctx: 'page:p', node: 'mid', edge: true },
      { ctx: 'page:p', node: 'item', edge: true }
    ]);
    expect(deletionShow(state(), page, ['mid'])?.descs).toEqual([{ ctx: 'page:p', node: 'mid', edge: true }]);
    // One a row's element holds is inside the row, and is taken out.
    expect(deletionShow(state(), page, ['in1'])?.descs).toEqual([{ ctx: 'page:p', node: 'in1' }]);
    // What a placement's slot renders, and a slot's own content, likewise; an element an element holds is none.
    expect(deletionShow(state(), page, ['g2'])?.descs).toEqual([{ ctx: 'page:p', node: 'g2', edge: true }]);
    expect(deletionShow(state(), page, ['w2'])?.descs).toEqual([{ ctx: 'page:p', node: 'w2' }]);
    // What a container renders through a component or a snippet of its own: a carousel's track, a tag a property picks.
    expect(deletionShow(state(), page, ['t1'])?.descs).toEqual([{ ctx: 'page:p', node: 't1', edge: true }]);
    expect(deletionShow(state(), page, ['k1'])?.descs).toEqual([{ ctx: 'page:p', node: 'k1', edge: true }]);
    const hero = { kind: 'component', id: 'hero' } as const;
    expect(deletionShow(state(), hero, ['fb'], (r) => [{ ctx: 'x', node: r.nodeId }])?.descs).toEqual([
      { ctx: 'x', node: 'fb', edge: true }
    ]);
    // Where else the canvas shows them (a design edited everywhere, through each placement).
    const through = (ref: ElementRef) => [
      { ctx: `page:p|one`, node: ref.nodeId },
      { ctx: `page:p|two`, node: ref.nodeId }
    ];
    expect(deletionShow(state(), page, ['only'], through)).toEqual({
      descs: [
        { ctx: 'page:p|one', node: 'only' },
        { ctx: 'page:p|two', node: 'only' }
      ],
      empty: [
        { ctx: 'page:p|one', node: 'box', label: 'Stack' },
        { ctx: 'page:p|two', node: 'box', label: 'Stack' }
      ]
    });
    // Several elements through several placements: every element in the nearest placement first.
    expect(deletionShow(state(), page, ['w1', 'w2'], through)?.descs.map((x) => `${x.ctx} ${x.node}`)).toEqual([
      'page:p|one w1',
      'page:p|one w2',
      'page:p|two w1',
      'page:p|two w2'
    ]);
    // A card with an action of its own renders its elements in place; one without, through its link's snippet.
    const cards = state();
    const nodesOf = cards.pages.p.nodes as Record<string, unknown>;
    nodesOf.card = { id: 'card', kind: 'element', tag: 'div', link: { type: 'url', url: '/x' }, children: ['c1', 'c2'] };
    nodesOf.c1 = { id: 'c1', kind: 'text', tag: 'p', text: 'One' };
    nodesOf.c2 = { id: 'c2', kind: 'text', tag: 'p', text: 'Two' };
    (nodesOf.s as { children: string[] }).children.push('card');
    expect(deletionShow(cards, page, ['c2'])?.descs).toEqual([{ ctx: 'page:p', node: 'c2', edge: true }]);
    (nodesOf.card as { action?: string }).action = 'link';
    expect(deletionShow(cards, page, ['c2'])?.descs).toEqual([{ ctx: 'page:p', node: 'c2' }]);
    // Shown nowhere: nothing to take off.
    expect(deletionShow(state(), page, ['w1'], () => [])).toBeNull();
    // A part or a slot is no element of the tree's own.
    expect(deletionAddress(state(), { owner: page, instancePath: [], nodeId: 'h', slot: 'body' })).toEqual([]);
    // Nothing for a node the project does not hold, or nothing at all.
    expect(deletionShow(state(), page, ['w1', 'gone'])).toBeNull();
    expect(deletionShow(state(), page, [])).toBeNull();
    expect(deletionShow(state(), { kind: 'page', id: 'nope' }, ['w1'])).toBeNull();
  });

  it('frames a container it leaves empty as the page names it, and only one laid out as a container', () => {
    expect(deletionShow(state(), page, ['only'])?.empty).toEqual([{ ctx: 'page:p', node: 'box', label: 'Stack' }]);
    expect(deletionShow(state(), page, ['n1'])?.empty).toEqual([{ ctx: 'page:p', node: 'named', label: 'Column 1' }]);
    // Laid out at one width only is laid out all the same.
    expect(deletionShow(state(), page, ['wd1'])?.empty).toEqual([{ ctx: 'page:p', node: 'wide', label: 'Container' }]);
    // One that collapses when it holds nothing stays framed on a page, which keeps it; an entry's page drops it.
    expect(deletionShow(state(), page, ['f1'])?.empty).toEqual([{ ctx: 'page:p', node: 'folds', label: 'Stack' }]);
    const entry = { ...state(), collections: { posts: { settings: { template: state().pages.p } } } } as unknown as ProjectState;
    expect(deletionShow(entry, { kind: 'template', id: 'posts' }, ['f1'])?.empty).toEqual([]);
    expect(deletionShow(entry, { kind: 'template', id: 'posts' }, ['only'])?.empty).toEqual([
      { ctx: 'template:posts', node: 'box', label: 'Stack' }
    ]);
    // Something left in it, no layout of its own, a carousel's track: no frame.
    expect(deletionShow(state(), page, ['w1'])?.empty).toEqual([]);
    expect(deletionShow(state(), page, ['p1'])?.empty).toEqual([]);
    expect(deletionShow(state(), page, ['t1'])?.empty).toEqual([]);
    // Every element of it going together empties it; one that goes itself is not framed.
    expect(deletionShow(state(), page, ['w1', 'w2'])?.empty).toEqual([{ ctx: 'page:p', node: 'two', label: 'Stack' }]);
    expect(deletionShow(state(), page, ['two', 'w1', 'w2'])?.empty).toEqual([]);
  });
});

describe('where a design edited everywhere shows on a page', () => {
  it('finds each placement, those inside other designs placed on the page and in its header included', () => {
    const el = (id: string, children: string[] = []) => ({ id, kind: 'element', tag: 'div', children });
    const place = (id: string, definitionId: string) => ({ id, kind: 'instance', definitionId, props: {} });
    const st = {
      site: {
        shell: { header: { rootIds: ['hc'], nodes: { hc: place('hc', 'card') } }, footer: { rootIds: [], nodes: {} } }
      },
      pages: {
        p: {
          id: 'p',
          rootIds: ['c1', 's1', 'self'],
          nodes: { c1: place('c1', 'card'), s1: place('s1', 'section'), self: place('self', 'loop') }
        }
      },
      components: {
        card: { id: 'card', kind: 'managed', tree: { rootIds: ['cr'], nodes: { cr: el('cr', ['ci']), ci: el('ci') } } },
        // A section's design that places the card twice, once inside a row.
        section: {
          id: 'section',
          kind: 'managed',
          tree: {
            rootIds: ['sr'],
            nodes: { sr: el('sr', ['in', 'row']), in: place('in', 'card'), row: el('row', ['in2']), in2: place('in2', 'card') }
          }
        },
        // A design that places itself (refused by validation) is walked once.
        loop: { id: 'loop', kind: 'managed', tree: { rootIds: ['lr'], nodes: { lr: place('lr', 'loop') } } }
      }
    } as unknown as ProjectState;
    const found = placementsShown(st, 'card', 'p');
    expect(found.map((r) => `${r.owner.kind}:${[...r.instancePath, r.nodeId].join('|')}`).sort()).toEqual([
      'page:c1',
      'page:s1|in',
      'page:s1|in2',
      'shell:hc'
    ]);
    // The design's element through each, as the page names it.
    const ci: ElementRef = { owner: { kind: 'component', id: 'card' }, instancePath: [], nodeId: 'ci' };
    expect(
      found
        .flatMap((pl) => deletionAddress(st, throughPlacement(ci, pl)))
        .map((d) => d.ctx)
        .sort()
    ).toEqual(['page:p|c1', 'page:p|s1|in', 'page:p|s1|in2', 'shell:header|hc']);
    expect(placementsShown(st, 'card', 'nope')).toEqual([]);
  });
});

describe('a walk of the designs a page places', () => {
  const place = (id: string, definitionId: string) => ({ id, kind: 'instance', definitionId, props: {} });
  const design = (id: string, nodes: Array<{ id: string }>) => ({
    id,
    kind: 'managed',
    tree: { rootIds: nodes.map((x) => x.id), nodes: Object.fromEntries(nodes.map((x) => [x.id, x])) }
  });

  it('stays quick over designs that repeat one another many times without placing the one edited', () => {
    // Ten levels of designs, each placing ten copies of the next: ten billion paths, none to the card.
    const components: Record<string, unknown> = { card: design('card', [{ id: 'cr', kind: 'element', children: [] } as never]) };
    for (let k = 0; k < 10; k++)
      components[`d${k}`] = design(
        `d${k}`,
        Array.from({ length: 10 }, (_, j) => place(`d${k}n${j}`, k < 9 ? `d${k + 1}` : 'leaf'))
      );
    components.leaf = design('leaf', []);
    const st = {
      site: { shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } } },
      pages: { p: { id: 'p', rootIds: ['top', 'c'], nodes: { top: place('top', 'd0'), c: place('c', 'card') } } },
      components
    } as unknown as ProjectState;
    const started = Date.now();
    expect(placementsShown(st, 'card', 'p').map((r) => r.nodeId)).toEqual(['c']);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('reaches placements past any number of other placements that lead nowhere', () => {
    // Thirty-one wrappers, each with 165 unrelated placements and one inner wrapper holding the card.
    const unrelated = Array.from({ length: 165 }, (_, j) => place(`u${j}`, 'plain'));
    const st = {
      site: { shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } } },
      pages: {
        p: { id: 'p', rootIds: [], nodes: Object.fromEntries(Array.from({ length: 31 }, (_, k) => [`o${k}`, place(`o${k}`, 'outer')])) }
      },
      components: {
        card: design('card', []),
        plain: design('plain', []),
        inner: design('inner', [place('c', 'card')]),
        outer: design('outer', [...unrelated, place('in', 'inner')])
      }
    } as unknown as ProjectState;
    expect(placementsShown(st, 'card', 'p')).toHaveLength(31);
  });

  it('finds every placement reached through a long chain of designs, however many copies of the chain', () => {
    // 199 copies of a chain of ten designs, the last placing the card.
    const components: Record<string, unknown> = { card: design('card', []) };
    for (let k = 0; k < 10; k++) components[`c${k}`] = design(`c${k}`, [place(`c${k}n`, k < 9 ? `c${k + 1}` : 'card')]);
    const st = {
      site: { shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } } },
      pages: {
        p: { id: 'p', rootIds: [], nodes: Object.fromEntries(Array.from({ length: 199 }, (_, k) => [`o${k}`, place(`o${k}`, 'c0')])) }
      },
      components
    } as unknown as ProjectState;
    const found = placementsShown(st, 'card', 'p');
    expect(found).toHaveLength(199);
    expect(found[0].instancePath).toHaveLength(10);
  });

  it('finds the page’s own placements before those deep inside other designs, however many those are', () => {
    // Ten wrappers of thirty cards each come first in the page's order, then a card of the page's own.
    const wrapper = design(
      'wrap',
      Array.from({ length: 30 }, (_, j) => place(`w${j}`, 'card'))
    );
    const st = {
      site: { shell: { header: { rootIds: [], nodes: {} }, footer: { rootIds: [], nodes: {} } } },
      pages: {
        p: {
          id: 'p',
          rootIds: [],
          nodes: Object.fromEntries([
            ...Array.from({ length: 10 }, (_, k) => [`wr${k}`, place(`wr${k}`, 'wrap')]),
            ['mine', place('mine', 'card')]
          ])
        }
      },
      components: { card: design('card', []), wrap: wrapper }
    } as unknown as ProjectState;
    const found = placementsShown(st, 'card', 'p');
    expect(found).toHaveLength(200);
    expect(found[0]).toEqual({ owner: { kind: 'page', id: 'p' }, instancePath: [], nodeId: 'mine' });
  });
});

describe('a deletion shown while it saves', () => {
  afterEach(() => setDeletionSink(null));
  const sinkWith = (canShow = true) => {
    const sink = {
      addresses: (st: ProjectState, ref: ElementRef) => deletionAddress(st, ref),
      show: vi.fn((_id: string, _show: DeletionShow) => canShow),
      handoff: vi.fn(),
      clear: vi.fn()
    };
    setDeletionSink(sink);
    return sink;
  };

  it('hands the page the revision a save made, once, however many times it is answered', () => {
    const sink = sinkWith();
    const done = showDeletion(state(), page, ['w1']);
    expect(sink.show).toHaveBeenCalledWith(expect.any(String), { descs: [{ ctx: 'page:p', node: 'w1' }], empty: [] });
    const id = sink.show.mock.calls[0][0];
    done({ ok: true, revision: 7 });
    done({ ok: true, revision: 8 });
    done(null);
    expect(sink.handoff).toHaveBeenCalledExactlyOnceWith(id, 7);
    expect(sink.clear).not.toHaveBeenCalled();
  });

  it('has the page put the elements back when the save is refused or fails', () => {
    const sink = sinkWith();
    const refused = showDeletion(state(), page, ['w1']);
    const failed = showDeletion(state(), page, ['w2']);
    const [first, second] = sink.show.mock.calls.map((c) => c[0]);
    expect(first).not.toBe(second);
    refused({ ok: false, revision: 3 });
    failed(null);
    // Each put back by its own id, once, whatever comes after.
    refused({ ok: true, revision: 4 });
    expect(sink.clear.mock.calls).toEqual([[first], [second]]);
    expect(sink.handoff).not.toHaveBeenCalled();
  });

  it('says nothing more to a page that could not show it, nor without a canvas', () => {
    const sink = sinkWith(false);
    showDeletion(state(), page, ['w1'])({ ok: true, revision: 2 });
    showDeletion(state(), page, ['w2'])({ ok: false, revision: 2 });
    expect(sink.show).toHaveBeenCalledTimes(2);
    expect(sink.handoff).not.toHaveBeenCalled();
    expect(sink.clear).not.toHaveBeenCalled();
    setDeletionSink(null);
    expect(() => showDeletion(state(), page, ['w1'])({ ok: true, revision: 2 })).not.toThrow();
    // Nothing the page can find: nothing is sent.
    const other = sinkWith();
    showDeletion(state(), page, ['gone'])(null);
    expect(other.show).not.toHaveBeenCalled();
    expect(other.clear).not.toHaveBeenCalled();
  });
});
