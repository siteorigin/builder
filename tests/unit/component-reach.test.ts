import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { instancesOf } from '@engine/tree';
import { withManaged } from './fixtures/component-contract-designs';
import { editReach, emptyContentNote, emptyContentWays, sharedReach } from '../../src/renderer/src/lib/component-reach';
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

const reach = (s: ProjectState, defId: string, owner: OwnerRef) => sharedReach(s, s.components[defId], owner);

describe('sharedReach (#2147)', () => {
  it('names each page a project component is used on', () => {
    const { s, home, defId, pageIds } = made(['About', 'Contact']);
    const placed = pageIds.reduce((st, id) => place(st, page(id), defId), s);
    expect(reach(placed, defId, home)).toEqual({ title: 'Shared component.', text: 'Used on 3 pages: Home, About and Contact. Edit everywhere changes every one.' });
  });

  it('says nothing of a single placement', () => {
    const { s, home, defId } = made([]);
    expect(Object.values(s.pages[home.id].nodes).filter((n) => n.kind === 'instance' && n.definitionId === defId)).toHaveLength(1);
    expect(reach(s, defId, home)).toBeNull();
  });

  it('counts two placements on one page as two placements, on one page', () => {
    const { s, home, defId } = made([]);
    expect(reach(place(s, home, defId), defId, home)?.text).toBe('2 placements, on Home. Edit everywhere changes every one.');
  });

  it('lists up to four places in full, and shortens a longer list', () => {
    const four = made(['A', 'B', 'C']);
    const placedFour = four.pageIds.reduce((st, id) => place(st, page(id), four.defId), four.s);
    expect(reach(placedFour, four.defId, four.home)?.text).toBe('Used on 4 pages: Home, A, B and C. Edit everywhere changes every one.');
    const five = made(['A', 'B', 'C', 'D']);
    const placedFive = five.pageIds.reduce((st, id) => place(st, page(id), five.defId), five.s);
    expect(reach(placedFive, five.defId, five.home)?.text).toBe('Used on 5 pages: Home, A, B and 2 more. Edit everywhere changes every one.');
  });

  it('names a placement inside another component, or in the shared footer, as such', () => {
    const { s, home, defId } = made([]);
    // Another component holding a placement of this one: a Section around it, made into "Wrapper" on Home.
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Wrapper' }]);
    expect(reach(r.state, defId, home)?.text).toBe('2 placements, on Home and inside Wrapper. Edit everywhere changes every one.');
    const footer: OwnerRef = { kind: 'shell', id: 'footer' };
    const inFooter = applyOperations(s, [{ type: 'node.insert', owner: footer, parentId: null, definitionId: defId }]).state;
    expect(reach(inFooter, defId, home)?.text).toMatch(/^2 placements, on (Home and the shared footer|the shared footer and Home)\./);
    // The shared footer's own scope line says who it reaches.
    expect(reach(inFooter, defId, footer)).toBeNull();
  });

  it('says a theme design shared by several placements becomes the project’s own copy when edited everywhere', () => {
    const { s, home, pageIds } = made(['About']);
    const withSection = withManaged(s, 'layout.section');
    const def = Object.values(withSection.components).find((d) => d.owner === 'theme' && d.kind === 'managed')!;
    const placed = [home, page(pageIds[0])].reduce((st, owner) => place(st, owner, def.id), withSection);
    // Uses inside the theme's own designs, and the project component's copy of the Section, are not the theme design's.
    const direct = instancesOf(placed, def.id).filter((u) => u.owner.kind === 'page');
    expect(direct).toHaveLength(2);
    expect(sharedReach(placed, def, home)?.title).toBe('Theme design.');
    expect(sharedReach(placed, def, home)?.text).toMatch(/Edit everywhere makes your own copy and changes every one\.$/);
  });

  it('leaves code components to their own Component section', () => {
    const { s, home, defId } = made([]);
    const twice = place(s, home, defId);
    expect(sharedReach(twice, { ...twice.components[defId], kind: 'code' } as ComponentDefinition, home)).toBeNull();
  });
});

const slot = (over: Partial<SlotOverview>): SlotOverview => ({ slot: 'content', label: 'Content', description: '', contract: '', children: [], count: 0, max: undefined, closed: null, damaged: null, shared: null, ...over });
const note = (over: Partial<Parameters<typeof emptyContentNote>[0]>) => emptyContentNote({ noun: 'section', slots: [], managed: true, canMakeUnique: true, locked: false, placements: 3, wide: true, ...over });
const FULL = 'Full. Take something out to add more.';

describe('emptyContentWays (#3106)', () => {
  const args = { noun: 'section', slots: [], managed: true, canMakeUnique: true, locked: false, placements: 3, wide: true };
  it('offers the buttons the note names', () => {
    expect(emptyContentWays(args)).toEqual({ everywhere: true, unique: true });
    expect(emptyContentWays({ ...args, managed: false })).toEqual({ everywhere: false, unique: true });
  });
  it('offers none when locked or when Slots is the place to go', () => {
    expect(emptyContentWays({ ...args, locked: true })).toEqual({ everywhere: false, unique: false });
    expect(emptyContentWays({ ...args, slots: [slot({})] })).toEqual({ everywhere: false, unique: false });
  });
  it('offers no Make unique button for a design placed only here, but keeps it for a code component (#3166)', () => {
    expect(emptyContentWays({ ...args, placements: 1, wide: false })).toEqual({ everywhere: true, unique: false });
    expect(emptyContentWays({ ...args, managed: false, placements: 1, wide: false })).toEqual({ everywhere: false, unique: true });
  });
});

describe('emptyContentNote (#2147)', () => {
  it('points a component with no slots at Edit everywhere and Make unique, never Insert', () => {
    expect(note({})).toBe('This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears, or Make unique… to change a copy for this placement alone.');
    expect(note({})).not.toMatch(/Insert/);
  });

  it('offers only what the component allows', () => {
    expect(note({ noun: 'component', managed: false })).toBe('This component has no settings of its own: its content is part of its design. Choose Make unique… to change a copy for this placement alone.');
    expect(note({ canMakeUnique: false })).toBe('This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears.');
    expect(note({ noun: 'component', managed: false, canMakeUnique: false })).toBe('This component has no settings of its own.');
  });

  it('never offers to copy, or speaks of every page, for a design placed only here (#3166)', () => {
    const once = note({ placements: 1, wide: false });
    expect(once).toBe('This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change its design.');
    expect(once).not.toMatch(/Make unique|every page/);
    // One placement in the shared footer still shows everywhere, but a copy of it would show everywhere too.
    expect(note({ placements: 1, wide: true })).toBe('This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears.');
    // A code component's copy is how its source becomes the project's own, so it is still offered there.
    expect(note({ noun: 'component', managed: false, placements: 1, wide: false })).toBe('This component has no settings of its own: its content is part of its design. Choose Make unique… to change a copy for this placement alone.');
    // A second placement, even on the same page, is what a copy sets this one apart from.
    expect(note({ placements: 2, wide: true })).toMatch(/or Make unique… to change a copy for this placement alone/);
  });

  it('offers no actions when the design is locked', () => {
    expect(note({ locked: true })).toBe('This section has no settings of its own: its content is part of its design.');
    expect(note({ locked: true, slots: [slot({})] })).toBe('This section has no settings of its own. What it holds is listed in Slots.');
  });

  it('sends a placement with a slot that has room to Slots', () => {
    expect(note({ slots: [slot({ closed: FULL, children: ['n1'] }), slot({ slot: 'aside' })] })).toBe('This section has no settings of its own. Add elements inside it with Add in Slots.');
  });

  it('lists what full slots hold rather than offering to add to them', () => {
    expect(note({ slots: [slot({ closed: FULL, children: ['n1'], count: 1, max: 1 }), slot({ damaged: 'What “Aside” holds is damaged.' })] })).toBe('This section has no settings of its own, and its slots are full. What they hold is listed in Slots.');
  });

  it('does not call a slot the placement hides full', () => {
    expect(note({ slots: [slot({ closed: 'This component doesn’t show this slot here, so nothing added to it would appear.', children: ['n1'], count: 1 })] })).toMatch(/its content is part of its design/);
  });

  it('treats slots that can never take content as no slots', () => {
    expect(note({ slots: [slot({ closed: 'This slot takes no content.', max: 0 }), slot({ damaged: 'The slot “x” is damaged.' })] })).toMatch(/its content is part of its design\. Choose Edit everywhere…/);
  });
});

describe('editReach (#3166)', () => {
  it('counts a single placement on one page as reaching only it', () => {
    const { s, defId } = made([]);
    expect(editReach(s, s.components[defId])).toMatchObject({ count: 1, staying: 0, wide: false });
  });

  it('reaches past one placement on a second page, a second placement on one page, or the shared footer', () => {
    const { s, home, defId, pageIds } = made(['About']);
    expect(editReach(place(s, page(pageIds[0]), defId), s.components[defId])).toMatchObject({ count: 2, wide: true });
    expect(editReach(place(s, home, defId), s.components[defId])).toMatchObject({ count: 2, wide: true });
    // Moved to the footer: one placement, shown on every page.
    const onHome = Object.values(s.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!.id;
    const footer: OwnerRef = { kind: 'shell', id: 'footer' };
    const moved = applyOperations(place(s, footer, defId), [{ type: 'node.remove', owner: home, nodeId: onHome }]).state;
    expect(editReach(moved, moved.components[defId])).toMatchObject({ count: 1, wide: true });
  });

  it('reaches past one placement inside another component that shows twice on one page', () => {
    const { s, home, defId } = made([]);
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Wrapper' }]);
    const wrapper = r.results[0].definitionId as string;
    const onHome = Object.values(r.state.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!.id;
    // Only the one inside Wrapper is left, and Wrapper is placed twice on Home.
    const nested = applyOperations(place(r.state, home, wrapper), [{ type: 'node.remove', owner: home, nodeId: onHome }]).state;
    expect(editReach(nested, nested.components[defId])).toMatchObject({ count: 1, wide: true, reach: { pages: 1, appears: 2 } });
  });

  it('leaves a theme design’s uses inside the theme’s own designs out, as staying on the original', () => {
    const { s, home } = made([]);
    const withSection = withManaged(s, 'layout.section');
    const def = Object.values(withSection.components).find((d) => d.owner === 'theme' && d.kind === 'managed')!;
    const placed = place(withSection, home, def.id);
    const r = editReach(placed, def);
    expect(r.places.every((p) => !(p.owner.kind === 'component' && placed.components[p.owner.id]?.owner !== 'project'))).toBe(true);
    expect(r.count + r.staying).toBe(instancesOf(placed, def.id).length);
  });
});
