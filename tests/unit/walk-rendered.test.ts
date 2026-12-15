import { expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { walkRendered } from '@generator/checks';
import type { NodeTree } from '@shared/types';

it('skips only ancestors of this occurrence, even when another walk starts in a visitor', () => {
  const state = createStarterState('blank', 'Nested', false);
  const tree: NodeTree = {
    rootIds: ['one', 'two'],
    nodes: {
      one: { id: 'one', kind: 'element', tag: 'div', children: ['child'] },
      two: { id: 'two', kind: 'element', tag: 'div', children: ['child'] },
      child: { id: 'child', kind: 'element', tag: 'div', children: ['child', 'last'] },
      last: { id: 'last', kind: 'divider' }
    }
  };
  const seen: string[] = [];
  const nested: string[] = [];
  walkRendered(state, tree, {
    enter: (n) => {
      seen.push(n.id);
      if (n.id === 'one') walkRendered(state, tree, { node: (other) => nested.push(other.id), prune: (other) => other.id === 'two' });
    },
    leave: (n) => seen.push('-' + n.id)
  });
  expect(nested).toEqual(['one', 'child', 'last']);
  expect(seen).toEqual(['one', 'child', 'last', '-last', '-child', '-one', 'two', 'child', 'last', '-last', '-child', '-two']);
});

it('visits a deeply nested page without copying the path for every child', () => {
  const state = createStarterState('blank', 'Deep', false);
  const tree: NodeTree = { rootIds: ['n0'], nodes: {} };
  const depth = 120;
  for (let i = 0; i < depth; i++) {
    const id = 'n' + i;
    tree.nodes[id] = { id, kind: 'element', tag: 'div', children: i + 1 < depth ? ['n' + (i + 1)] : [] };
  }
  let seen = 0;
  const iterate = vi.spyOn(Set.prototype, Symbol.iterator);
  let copies: number;
  try {
    walkRendered(state, tree, { node: () => seen++ });
    copies = iterate.mock.calls.length;
  } finally {
    iterate.mockRestore();
  }
  expect(seen).toBe(depth);
  expect(copies).toBe(0);
});
