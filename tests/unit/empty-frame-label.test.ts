/**
 * The name the editor writes in an empty container's frame (#4942), which the canvas keeps its grip off: a container's
 * own name or kind, and for a selected component placement, its design's one top-level element's.
 */
import { describe, expect, it } from 'vitest';
import type { ElementNode, GraphNode, InstanceNode, ProjectState } from '@shared/types';
import { emptyFrameLabel, selectedFrameLabel } from '@engine/card-links';
import { elementKind } from '@engine/tree';

const column = (over: Partial<ElementNode> = {}): ElementNode =>
  ({
    id: 'n_col',
    kind: 'element',
    tag: 'div',
    name: 'Column 1',
    children: [],
    styles: { base: { layout: 'stack' } },
    ...over
  }) as ElementNode;
const state = (root: GraphNode, rootIds = [root.id]) =>
  ({ components: { c_card: { id: 'c_card', tree: { rootIds, nodes: { [root.id]: root } } } } }) as unknown as ProjectState;
const placement = { id: 'n_place', kind: 'instance', definitionId: 'c_card' } as InstanceNode;

describe('the name in an empty container’s frame', () => {
  it('is an empty layout’s own name, else its kind, and nothing for a container with items or no layout', () => {
    expect(emptyFrameLabel(column())).toBe('Column 1');
    expect(emptyFrameLabel(column({ name: '  ' }))).toBe(elementKind(column()));
    expect(elementKind(column())).toBeTruthy();
    expect(emptyFrameLabel(column({ children: ['n_x'] }))).toBeNull();
    expect(emptyFrameLabel(column({ styles: {} }))).toBeNull();
    expect(emptyFrameLabel(undefined)).toBeNull();
  });

  it('is, for a selected placement, its design’s top-level element’s', () => {
    expect(selectedFrameLabel(state(column({ name: 'Card' })), placement)).toBe('Card');
    expect(selectedFrameLabel(state(column({ children: ['n_x'] })), placement)).toBeNull();
    expect(selectedFrameLabel(state(column(), ['n_col', 'n_other']), placement)).toBeNull();
    expect(selectedFrameLabel(state(column()), { ...placement, definitionId: 'c_gone' })).toBeNull();
    expect(selectedFrameLabel(state(column()), column({ name: 'Column 2' }))).toBe('Column 2');
    // A design whose top level is itself a placement: the one it places draws the frame.
    const nested = {
      components: {
        c_outer: { id: 'c_outer', tree: { rootIds: ['n_inner'], nodes: { n_inner: { ...placement, id: 'n_inner' } } } },
        c_card: { id: 'c_card', tree: { rootIds: ['n_col'], nodes: { n_col: column({ name: 'Inner' }) } } }
      }
    } as unknown as ProjectState;
    expect(selectedFrameLabel(nested, { ...placement, definitionId: 'c_outer' })).toBe('Inner');
    // Designs that place each other in a loop name nothing, and end.
    const loop = {
      components: { c_a: { id: 'c_a', tree: { rootIds: ['n_b'], nodes: { n_b: { ...placement, id: 'n_b', definitionId: 'c_a' } } } } }
    } as unknown as ProjectState;
    expect(selectedFrameLabel(loop, { ...placement, definitionId: 'c_a' })).toBeNull();
  });
});
