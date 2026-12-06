/**
 * The content a theme section's parts show is reached by clicking it (#3761): a click inside a code placement goes
 * past the parts that only lay out others (the hero's Container and its row of Actions) to the button or picture
 * under the pointer, as it does in a component with a design of its own.
 */
import { describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { descOf, selectionFromChain } from '../../src/renderer/src/lib/model';

function hero() {
  const s: ProjectState = createStarterState('business', 'Hero Content', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const node = Object.values(s.pages[owner.id].nodes).find((n) => n.kind === 'instance' && s.components[n.definitionId]?.name === 'Split hero')!;
  const placement: ElementRef = { owner, instancePath: [], nodeId: node.id };
  const part = (partId: string): ElementRef => ({ owner, instancePath: [node.id], nodeId: partId, partId });
  // What the bridge reports for a click: the parts under the pointer, innermost first, then their placement.
  const chain = (...parts: [string, string][]) => [...parts.map(([p, tag]) => ({ ...descOf(s, part(p)), tag })), { ...descOf(s, placement), tag: 'section', code: true }];
  return { s, placement, part, chain };
}

describe('a click inside a theme section reaches the content under the pointer', () => {
  it('goes from the hero straight to its button, past the Container and the row of Actions', () => {
    const { s, placement, part, chain } = hero();
    const button = chain(['action', 'a'], ['actions', 'div'], ['container', 'div']);
    const first = selectionFromChain(s, button, null, false);
    expect(first).toEqual(placement);
    expect(selectionFromChain(s, button, first, false)).toEqual(part('action'));
    // From one part to another of the same hero, the click stays at the parts.
    expect(selectionFromChain(s, chain(['media', 'img'], ['container', 'div']), part('action'), false)).toEqual(part('media'));
  });

  it('goes from the hero straight to its picture', () => {
    const { s, placement, part, chain } = hero();
    expect(selectionFromChain(s, chain(['media', 'img'], ['container', 'div']), placement, false)).toEqual(part('media'));
  });

  it('still selects a layout part clicked on its own space', () => {
    const { s, placement, part, chain } = hero();
    expect(selectionFromChain(s, chain(['container', 'div']), placement, false)).toEqual(part('container'));
    expect(selectionFromChain(s, chain(['actions', 'div'], ['container', 'div']), placement, false)).toEqual(part('actions'));
    // And from the Container, selected in Layers or its Parts menu, a click on the button inside it selects the button.
    expect(selectionFromChain(s, chain(['action', 'a'], ['actions', 'div'], ['container', 'div']), part('container'), false)).toEqual(part('action'));
  });
});
