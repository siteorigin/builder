/**
 * The lists a move dropped on the canvas leaves and lands in (#4507), read from the project before its save, as the
 * page's bridge places its copy of the element by them: the destination as node.move will leave it.
 */
import { describe, expect, it } from 'vitest';
import { moveLists } from '../../src/renderer/src/lib/move-preview';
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
  });
});
