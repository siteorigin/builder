import { describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { emptyContentNote, sharedReach } from '../../src/renderer/src/lib/component-reach';
import type { SlotOverview } from '../../src/renderer/src/lib/slot-overview';

/** A Section holding a Callout made into a component on Home, with `titles` pages added. */
function made(titles: string[]) {
  const s0 = createStarterState('blank', 'Expo', false);
  const home: OwnerRef = { kind: 'page', id: s0.site.homePageId };
  const pages = applyOperations(s0, titles.map((title) => ({ type: 'page.create' as const, title })));
  let r = applyOperations(pages.state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  const section = r.results[0].nodeId as string;
  r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: section, slot: 'content', componentId: 'block.callout' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: section, name: 'Promo' }]);
  return { s: r.state, home, defId: r.results[0].definitionId as string, pageIds: pages.results.map((p) => p.pageId as string) };
}

const place = (s: ProjectState, owner: OwnerRef, definitionId: string) => applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId }]).state;
const page = (id: string): OwnerRef => ({ kind: 'page', id });

describe('sharedReach (#2147)', () => {
  it('names each page a project component is used on', () => {
    const { s, home, defId, pageIds } = made(['About', 'Contact']);
    const placed = pageIds.reduce((st, id) => place(st, page(id), defId), s);
    expect(sharedReach(placed, placed.components[defId], home)).toBe('Used on 3 pages: Home, About and Contact.');
  });

  it('says nothing of a single placement', () => {
    const { s, home, defId } = made([]);
    expect(sharedReach(s, s.components[defId], home)).toBeNull();
  });

  it('counts two placements on one page as two uses of that page', () => {
    const { s, home, defId } = made([]);
    const twice = place(s, home, defId);
    expect(sharedReach(twice, twice.components[defId], home)).toBe('Used 2 times, on Home.');
  });

  it('shortens a long list of pages', () => {
    const { s, home, defId, pageIds } = made(['A', 'B', 'C', 'D', 'E']);
    const placed = pageIds.reduce((st, id) => place(st, page(id), defId), s);
    expect(sharedReach(placed, placed.components[defId], home)).toBe('Used on 6 pages: Home, A, B and 3 more.');
  });

  it('names a placement inside another component as such', () => {
    const { s, home, defId } = made([]);
    // Another component holding a placement of this one: a Section around it, made into "Wrapper" on Home.
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Wrapper' }]);
    expect(sharedReach(r.state, r.state.components[defId], home)).toBe('Used 2 times, on Home and inside Wrapper.');
  });

  it('leaves theme designs and placements outside a page to their own scope line', () => {
    const { s, home, defId } = made([]);
    const twice = place(s, home, defId);
    // Two theme Sections on Home: each holds its own content, so their design is not called shared.
    const sections = applyOperations(twice, [
      { type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' },
      { type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }
    ]);
    const sectionNode = sections.state.pages[home.id].nodes[sections.results[0].nodeId as string] as { definitionId: string };
    const themeDef = sections.state.components[sectionNode.definitionId];
    expect(themeDef.owner).toBe('theme');
    expect(sharedReach(twice, themeDef, home)).toBeNull();
    expect(sharedReach(twice, twice.components[defId], { kind: 'shell', id: 'header' })).toBeNull();
  });
});

const slot = (over: Partial<SlotOverview>): SlotOverview => ({ slot: 'content', label: 'Content', description: '', contract: '', children: [], count: 0, max: undefined, closed: null, damaged: null, shared: null, ...over });

describe('emptyContentNote (#2147)', () => {
  it('points a component with no slots at Edit everywhere and Make unique, never Insert', () => {
    const note = emptyContentNote({ noun: 'section', slots: [], managed: true, canMakeUnique: true });
    expect(note).toBe('This section has no settings of its own: its content is part of its design. Choose Edit everywhere to change it on every page that uses it, or Make unique to change a copy for this placement alone.');
    expect(note).not.toMatch(/Insert/);
  });

  it('offers only what the component allows', () => {
    expect(emptyContentNote({ noun: 'component', slots: [], managed: false, canMakeUnique: true })).toBe('This component has no settings of its own: its content is part of its design. Choose Make unique to change a copy for this placement alone.');
    expect(emptyContentNote({ noun: 'component', slots: [], managed: false, canMakeUnique: false })).toBe('This component has no settings of its own.');
  });

  it('sends a placement with a slot that has room to Slots', () => {
    expect(emptyContentNote({ noun: 'section', slots: [slot({ closed: 'Full. Take something out to add more.' }), slot({ slot: 'aside' })], managed: true, canMakeUnique: true })).toBe('This section has no settings of its own. Add elements inside it with Add in Slots.');
  });

  it('does not offer to add to slots that take nothing more', () => {
    expect(emptyContentNote({ noun: 'section', slots: [slot({ closed: 'Full. Take something out to add more.' }), slot({ damaged: 'What “Aside” holds is damaged.' })], managed: true, canMakeUnique: true })).toBe('This section has no settings of its own, and its slots take nothing more. What they hold is listed in Slots.');
  });
});
