/**
 * The lists a move dropped on the canvas leaves and lands in (#4507), read from the project before its save, as the
 * page's bridge places its copy of the element by them: the destination as node.move will leave it.
 */
import { describe, expect, it } from 'vitest';
import { moveLists, moveShow, saveShown, type MoveShow } from '../../src/renderer/src/lib/move-preview';
import type { BridgeDesc } from '@shared/model';
import type { NodeTree, ProjectState } from '@shared/types';

const state = { components: { card: { slots: { body: {}, aside: {} } }, plain: {} } } as unknown as ProjectState;
const tree = (): NodeTree =>
  ({
    rootIds: ['a', 'b', 'c'],
    nodes: {
      a: { id: 'a', kind: 'element', children: ['a1', 'a2', 'a3'] },
      a1: { id: 'a1', kind: 'text' },
      a2: { id: 'a2', kind: 'text' },
      a3: { id: 'a3', kind: 'text' },
      b: { id: 'b', kind: 'element', children: [] },
      c: { id: 'c', kind: 'instance', definitionId: 'card', slots: { body: ['c1'] } },
      c1: { id: 'c1', kind: 'text' },
      p: { id: 'p', kind: 'instance', definitionId: 'plain' }
    }
  }) as unknown as NodeTree;

describe('the lists a canvas move leaves and lands in', () => {
  it('reads a move among siblings as the list once saved, the index counted with the node taken out', () => {
    // a1 to the end, and a3 to the front, as node.move reads the index.
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'a', index: 2 })).toEqual({
      to: ['a2', 'a3', 'a1'],
      at: 2,
      into: { nodeId: 'a' },
      out: { nodeId: 'a' }
    });
    expect(moveLists(state, tree(), { nodeId: 'a3', parentId: 'a', index: 0 })?.to).toEqual(['a3', 'a1', 'a2']);
    // A section among the page's sections: its top level, held by nothing.
    expect(moveLists(state, tree(), { nodeId: 'a', parentId: null, index: 1 })).toEqual({
      to: ['b', 'a', 'c'],
      at: 1,
      into: null,
      out: null
    });
    // An index past the end lands last.
    expect(moveLists(state, tree(), { nodeId: 'b', index: 9 })).toMatchObject({ to: ['a', 'c', 'b'], at: 2 });
    // No parent named, or an empty one, is the top level, as node.move reads it.
    expect(moveLists(state, tree(), { nodeId: 'b', parentId: '', index: 0 })).toMatchObject({ to: ['b', 'a', 'c'], into: null });
    // Within a placement's slot, named or not, the same list: nothing is left elsewhere.
    expect(moveLists(state, tree(), { nodeId: 'c1', parentId: 'c', index: 0 })).not.toHaveProperty('from');
  });

  it('takes the node out at its own place, as node.move does, from a list that names it twice', () => {
    const t = tree();
    (t.nodes.a as { children: string[] }).children = ['a1', 'a2', 'a3', 'a2'];
    // node.move takes out the first a2 only and puts it in at 0: the later one stays where it is.
    expect(moveLists(state, t, { nodeId: 'a2', parentId: 'a', index: 0 })).toMatchObject({ to: ['a2', 'a1', 'a3', 'a2'], at: 0 });
    expect(moveLists(state, t, { nodeId: 'a2', parentId: 'b', index: 0 })).toMatchObject({ to: ['a2'], from: ['a1', 'a3', 'a2'] });
  });

  it('names the list it leaves when it lands in another, an empty container’s and a placement’s slot included', () => {
    expect(moveLists(state, tree(), { nodeId: 'a2', parentId: 'b', index: 0 })).toEqual({
      to: ['a2'],
      at: 0,
      from: ['a1', 'a3'],
      into: { nodeId: 'b' },
      out: { nodeId: 'a' }
    });
    expect(moveLists(state, tree(), { nodeId: 'a2', parentId: 'c', slot: 'body', index: 1 })).toEqual({
      to: ['c1', 'a2'],
      at: 1,
      from: ['a1', 'a3'],
      into: { nodeId: 'c', slot: 'body' },
      out: { nodeId: 'a' }
    });
    // Unnamed, the placement's first slot; a slot it holds nothing in yet is an empty list.
    expect(moveLists(state, tree(), { nodeId: 'c1', parentId: 'c', index: 0 })).toMatchObject({
      to: ['c1'],
      into: { nodeId: 'c', slot: 'body' }
    });
    expect(moveLists(state, tree(), { nodeId: 'c1', parentId: 'c', slot: 'aside', index: 0 })).toEqual({
      to: ['c1'],
      at: 0,
      from: [],
      into: { nodeId: 'c', slot: 'aside' },
      out: { nodeId: 'c', slot: 'body' }
    });
  });

  it('is none for a node or a place node.move would refuse', () => {
    expect(moveLists(state, tree(), { nodeId: 'nope', parentId: null, index: 0 })).toBeNull();
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'gone', index: 0 })).toBeNull();
    // An element has no slots; a text holds no list; a component without slots takes nothing.
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'b', slot: 'body', index: 0 })).toBeNull();
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'c1', index: 0 })).toBeNull();
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'p', index: 0 })).toBeNull();
    // A slot the component does not declare, a node listed but gone, a node into itself, an index before the start.
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'c', slot: 'nope', index: 0 })).toBeNull();
    const t = tree();
    (t.nodes.a as { children: string[] }).children.push('ghost');
    expect(moveLists(state, t, { nodeId: 'ghost', parentId: 'b', index: 0 })).toBeNull();
    expect(moveLists(state, tree(), { nodeId: 'a', parentId: 'a', index: 0 })).toBeNull();
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'a', index: -1 })).toBeNull();
    expect(moveLists(state, tree(), { nodeId: 'a1', parentId: 'a', index: 0.5 })).toBeNull();
    // Inside itself, however deep.
    const deep = tree();
    deep.nodes.a3 = { id: 'a3', kind: 'element', children: ['a4'] } as unknown as NodeTree['nodes'][string];
    deep.nodes.a4 = { id: 'a4', kind: 'element', children: [] } as unknown as NodeTree['nodes'][string];
    expect(moveLists(state, deep, { nodeId: 'a', parentId: 'a4', index: 0 })).toBeNull();
  });
});

describe('a canvas move shown on the page while it saves', () => {
  const desc = (nodeId: string, slot?: string): BridgeDesc | null =>
    nodeId === 'hidden' ? null : { ctx: 'page:p', node: nodeId, items: 'r2', ...(slot ? { slot } : {}) };
  const lists = { to: ['b', 'a', 'hidden'], at: 1, from: ['x'], into: { nodeId: 'c', slot: 'body' }, out: { nodeId: 'x0' } };

  it('names each element of the lists as the page finds it, and shows nothing for an element it has none of', () => {
    expect(moveShow(lists, 'a', desc)).toEqual({
      at: 1,
      to: [desc('b'), desc('a'), null],
      from: [desc('x')],
      into: { ctx: 'page:p', node: 'c', items: 'r2', slot: 'body' },
      out: desc('x0')
    });
    // Within one list, nothing is named for a list it leaves.
    expect(moveShow({ to: ['b', 'a'], at: 1, into: null, out: null }, 'a', desc)).toEqual({
      at: 1,
      to: [desc('b'), desc('a')],
      into: null,
      out: null
    });
    expect(moveShow({ ...lists, to: ['hidden'], at: 0 }, 'hidden', desc)).toBeNull();
  });

  /** A save that answers when told to. */
  const deferred = <R>() => {
    let answer!: (r: R) => void;
    let fail!: (e: Error) => void;
    const promise = new Promise<R>((res, rej) => ((answer = res), (fail = rej)));
    return { promise, answer, fail };
  };
  const show = moveShow(lists, 'a', desc) as MoveShow;
  /** The page's messages in order, each with its type. */
  const recorder = () => {
    const posted: Array<[string, unknown]> = [];
    return { posted, post: (t: 'movePreview', p: unknown) => void posted.push([t, p]) };
  };

  it('shows the move before the save is sent, then hands it to the revision the save made', async () => {
    const { posted, post } = recorder();
    const save = deferred<{ ok: boolean; revision: number }>();
    let shownFirst = -1;
    const done = saveShown(post, show, () => ((shownFirst = posted.length), save.promise), 'm1');
    expect(shownFirst).toBe(1);
    expect(posted).toEqual([['movePreview', { id: 'm1', ...show }]]);
    save.answer({ ok: true, revision: 42 });
    expect(await done).toEqual({ ok: true, revision: 42 });
    expect(posted[1]).toEqual(['movePreview', { id: 'm1', handoff: 42 }]);
  });

  it('puts the element back when the save is refused, answers nothing, or fails', async () => {
    for (const end of [{ ok: false, revision: 7 }, null, new Error('gone')]) {
      const { posted, post } = recorder();
      const save = deferred<{ ok: boolean; revision: number } | null>();
      const done = saveShown(post, show, () => save.promise, 'm2');
      if (end instanceof Error) {
        save.fail(end);
        await expect(done).rejects.toThrow('gone');
      } else {
        save.answer(end);
        expect(await done).toEqual(end);
      }
      expect(posted).toEqual([
        ['movePreview', { id: 'm2', ...show }],
        ['movePreview', { id: 'm2', clear: true }]
      ]);
    }
  });

  it('only saves a move it has nothing to show for', async () => {
    const { posted, post } = recorder();
    expect(await saveShown(post, null, async () => ({ ok: true, revision: 3 }))).toEqual({ ok: true, revision: 3 });
    expect(posted).toEqual([]);
  });
});
