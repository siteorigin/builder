import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { instancesOf, placesOf } from '@engine/tree';
import { withManaged } from './fixtures/component-contract-designs';
import {
  componentReachText,
  editReach,
  emptyContentNote,
  emptyContentWays,
  lookName,
  lookReach,
  placementsReached,
  reachOf,
  styleKeptOn,
  sharedReach
} from '../../src/renderer/src/lib/component-reach';
import type { SlotOverview } from '../../src/renderer/src/lib/slot-overview';

/** A Section holding a Callout made into a component on Home, with `titles` pages added. */
function made(titles: string[]) {
  const s0 = createStarterState('blank', 'Expo', false);
  const home: OwnerRef = { kind: 'page', id: s0.site.homePageId };
  const pages = applyOperations(
    s0,
    titles.map((title) => ({ type: 'page.create' as const, title }))
  );
  let r = applyOperations(pages.state, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
  const section = r.results[0].nodeId as string;
  r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: section, slot: 'content', componentId: 'block.callout' }]);
  r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: section, name: 'Promo' }]);
  return { s: r.state, home, defId: r.results[0].definitionId as string, pageIds: pages.results.map((p) => p.pageId as string) };
}

const place = (s: ProjectState, owner: OwnerRef, definitionId: string) =>
  applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId }]).state;
const page = (id: string): OwnerRef => ({ kind: 'page', id });

const reach = (s: ProjectState, defId: string, owner: OwnerRef) => sharedReach(s, s.components[defId], owner);

describe('sharedReach (#2147)', () => {
  it('names each page a project component is used on', () => {
    const { s, home, defId, pageIds } = made(['About', 'Contact']);
    const placed = pageIds.reduce((st, id) => place(st, page(id), defId), s);
    expect(reach(placed, defId, home)).toEqual({
      title: 'Shared component.',
      text: 'Used on 3 pages: Home, About and Contact. Edit everywhere changes every one.'
    });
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
    expect(reach(placedFive, five.defId, five.home)?.text).toBe(
      'Used on 5 pages: Home, A, B and 2 more. Edit everywhere changes every one.'
    );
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

const slot = (over: Partial<SlotOverview>): SlotOverview => ({
  slot: 'content',
  label: 'Content',
  description: '',
  contract: '',
  children: [],
  count: 0,
  max: undefined,
  closed: null,
  damaged: null,
  shared: null,
  ...over
});
const note = (over: Partial<Parameters<typeof emptyContentNote>[0]>) =>
  emptyContentNote({ noun: 'section', slots: [], managed: true, canMakeUnique: true, locked: false, placements: 3, wide: true, ...over });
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
    expect(note({})).toBe(
      'This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears, or Make unique… to change a copy for this placement alone.'
    );
    expect(note({})).not.toMatch(/Insert/);
  });

  it('offers only what the component allows', () => {
    expect(note({ noun: 'component', managed: false })).toBe(
      'This component has no settings of its own: its content is part of its design. Choose Make unique… to change a copy for this placement alone.'
    );
    expect(note({ canMakeUnique: false })).toBe(
      'This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears.'
    );
    expect(note({ noun: 'component', managed: false, canMakeUnique: false })).toBe('This component has no settings of its own.');
  });

  it('never offers to copy, or speaks of every page, for a design placed only here (#3166)', () => {
    const once = note({ placements: 1, wide: false });
    expect(once).toBe(
      'This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change its design.'
    );
    expect(once).not.toMatch(/Make unique|every page/);
    // One placement in the shared footer still shows everywhere, but a copy of it would show everywhere too.
    expect(note({ placements: 1, wide: true })).toBe(
      'This section has no settings of its own: its content is part of its design. Choose Edit everywhere… to change it wherever it appears.'
    );
    // A code component's copy is how its source becomes the project's own, so it is still offered there.
    expect(note({ noun: 'component', managed: false, placements: 1, wide: false })).toBe(
      'This component has no settings of its own: its content is part of its design. Choose Make unique… to change a copy for this placement alone.'
    );
    // A second placement, even on the same page, is what a copy sets this one apart from.
    expect(note({ placements: 2, wide: true })).toMatch(/or Make unique… to change a copy for this placement alone/);
  });

  it('offers no actions when the design is locked', () => {
    expect(note({ locked: true })).toBe('This section has no settings of its own: its content is part of its design.');
    expect(note({ locked: true, slots: [slot({})] })).toBe('This section has no settings of its own. What it holds is listed in Slots.');
  });

  it('sends a placement with a slot that has room to Slots', () => {
    expect(note({ slots: [slot({ closed: FULL, children: ['n1'] }), slot({ slot: 'aside' })] })).toBe(
      'This section has no settings of its own. Add elements inside it with Add in Slots.'
    );
  });

  it('lists what full slots hold rather than offering to add to them', () => {
    expect(
      note({ slots: [slot({ closed: FULL, children: ['n1'], count: 1, max: 1 }), slot({ damaged: 'What “Aside” holds is damaged.' })] })
    ).toBe('This section has no settings of its own, and its slots are full. What they hold is listed in Slots.');
  });

  it('does not call a slot the placement hides full', () => {
    expect(
      note({
        slots: [
          slot({ closed: 'This component doesn’t show this slot here, so nothing added to it would appear.', children: ['n1'], count: 1 })
        ]
      })
    ).toMatch(/its content is part of its design/);
  });

  it('treats slots that can never take content as no slots', () => {
    expect(
      note({ slots: [slot({ closed: 'This slot takes no content.', max: 0 }), slot({ damaged: 'The slot “x” is damaged.' })] })
    ).toMatch(/its content is part of its design\. Choose Edit everywhere…/);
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

describe('reachOf through a collection’s layouts (#3460)', () => {
  const POSTS: OwnerRef = { kind: 'template', id: 'posts' };
  const INDEX: OwnerRef = { kind: 'archive', id: 'posts' };
  /**
   * Promo, made on Home and taken off it again, with a Posts collection (entry pages, and an index of its own listing
   * two entries a page, with a News category) holding `entries` published entries, the first two in News.
   */
  function posts(entries: number) {
    const { s, home, defId } = made([]);
    const onHome = Object.values(s.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!.id;
    const ops: EditOperation[] = [
      { type: 'node.remove', owner: home, nodeId: onHome },
      {
        type: 'collection.create',
        collectionId: 'posts',
        name: 'Posts',
        kind: 'editorial',
        route: '/posts/',
        pages: { detail: true, archive: true },
        pageSize: 2,
        taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' } } } }
      } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' },
      ...Array.from(
        { length: entries },
        (_, i): EditOperation =>
          ({
            type: 'entry.create',
            collectionId: 'posts',
            entryId: `en_post${i}`,
            title: `Post ${i}`,
            publishedAt: `2026-01-0${i + 1}`,
            draft: false,
            ...(i < 2 ? { terms: { categories: ['news'] } } : {})
          }) as EditOperation
      )
    ];
    return { s: applyOperations(s, ops).state, home, defId };
  }
  const reachAll = (s: ProjectState, defId: string) => reachOf(s, placesOf(s, defId));

  it('counts each entry page a placement in the entry layout shows on', () => {
    const { s, defId } = posts(2);
    const r = reachAll(place(s, POSTS, defId), defId);
    expect(r).toMatchObject({ placements: 1, appears: 2, pages: 2, everyPage: false, titles: ['the Posts entries'] });
    expect(r.text).toBe('1 placement, shown 2 times on 2 pages');
  });

  it('follows a design nested in the entry layout out to its pages, naming the layout once however it is reached', () => {
    const { s, home, defId } = posts(3);
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Wrapper' }]);
    const wrapper = r.results[0].definitionId as string;
    // Wrapper only in the entry layout: one placement, on each of the three entries' pages.
    const onHome = Object.values(r.state.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === wrapper)!.id;
    const nested = applyOperations(place(r.state, POSTS, wrapper), [{ type: 'node.remove', owner: home, nodeId: onHome }]).state;
    expect(editReach(nested, nested.components[defId])).toMatchObject({
      count: 1,
      wide: true,
      reach: { pages: 3, appears: 3, titles: ['the Posts entries'] }
    });
    // Wrapper on Home as well, and Promo straight in the layout too: Home and the three entries, the layout named once.
    const both = place(place(nested, home, wrapper), POSTS, defId);
    expect(reachAll(both, defId)).toMatchObject({
      placements: 2,
      pages: 4,
      appears: 7,
      titles: [both.pages[home.id].title, 'the Posts entries']
    });
  });

  it('reaches no page through an entry layout with no entries yet, or with entries but no pages of their own', () => {
    const empty = posts(0);
    const r = reachAll(place(empty.s, POSTS, empty.defId), empty.defId);
    expect(r).toMatchObject({ placements: 1, appears: 0, pages: 0, titles: [] });
    expect(r.text).toBe('1 placement on no page yet');
    const two = posts(2);
    const off = structuredClone(place(two.s, POSTS, two.defId));
    off.collections.posts.settings.pages = { detail: false, archive: false };
    expect(reachAll(off, two.defId)).toMatchObject({ placements: 1, appears: 0, pages: 0, titles: [] });
  });

  it('counts every archive page a placement in the archive layout shows on, never the entry pages', () => {
    // Five entries two a page make three index pages; the two in News make News's own archive page.
    const { s, home, defId } = posts(5);
    const r = reachAll(place(place(s, INDEX, defId), home, defId), defId);
    expect(r).toMatchObject({ placements: 2, pages: 5, appears: 5, titles: [s.pages[home.id].title, 'the Posts archive'] });
  });

  it('never fails on a collection whose name a hand edit damaged', () => {
    const { s, defId } = posts(1);
    const damaged = structuredClone(place(s, POSTS, defId));
    (damaged.collections.posts.settings as unknown as Record<string, unknown>).name = 42;
    expect(reachAll(damaged, defId).titles).toEqual(['the posts entries']);
  });

  it('counts a design that holds itself, which only a hand edit can make, without running away', () => {
    const { s, home, defId } = made([]);
    const looped = structuredClone(s);
    // Placed inside its own design: instancesOf reads every node of a tree, wherever it hangs.
    looped.components[defId].tree!.nodes.self = { id: 'self', kind: 'instance', definitionId: defId, props: {} } as never;
    expect(reachAll(looped, defId)).toMatchObject({ placements: 2, pages: 1, titles: [looped.pages[home.id].title] });
  });
});

describe('componentReachText (#3471)', () => {
  it('counts placements and the pages they show on', () => {
    // A fourth page it is never placed on is never counted.
    const { s, home, defId, pageIds } = made(['About', 'Contact', 'Elsewhere']);
    expect(componentReachText(s, defId)).toBe('1 placement on 1 page');
    const wide = place(place(place(place(s, home, defId), page(pageIds[0]), defId), page(pageIds[1]), defId), page(pageIds[1]), defId);
    expect(componentReachText(wide, defId)).toBe('5 placements on 3 pages');
  });

  it('says a design in the shared header or footer reaches every page', () => {
    const { s, home, defId } = made([]);
    const onHome = Object.values(s.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!.id;
    const moved = applyOperations(place(s, { kind: 'shell', id: 'footer' }, defId), [
      { type: 'node.remove', owner: home, nodeId: onHome }
    ]).state;
    expect(componentReachText(moved, defId)).toBe('every page');
    // The shared header's own design, as a starter places it.
    const business = createStarterState('business', 'Harbour', false);
    const header = Object.values(business.components).find(
      (d) => d.category === 'shell' && placesOf(business, d.id).some((p) => p.owner.kind === 'shell' && p.owner.id === 'header')
    );
    expect(header).toBeTruthy();
    expect(componentReachText(business, header!.id)).toBe('every page');
  });

  it('says a component used nowhere is not placed yet', () => {
    const { s, home, defId } = made([]);
    const onHome = Object.values(s.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!.id;
    const unused = applyOperations(s, [{ type: 'node.remove', owner: home, nodeId: onHome }]).state;
    expect(componentReachText(unused, defId)).toBe('not placed anywhere yet');
    // Placed nowhere but needed by code that is.
    const coded = applyOperations(unused, [{ type: 'component.createCode', name: 'Badge', source: '<span>New</span>\n' }]);
    const needed = structuredClone(coded.state);
    needed.components[coded.results[0].definitionId as string].dependencies = [defId];
    expect(componentReachText(needed, defId)).toBe('needed by code');
    // A storefront template shows on every page of its kind without a placement of its own, while the store is connected.
    const template = structuredClone(unused);
    template.site.storefront = { ...template.site.storefront, collectionTemplate: defId } as never;
    expect(componentReachText(template, defId)).toBe('not placed anywhere yet');
    const connected = structuredClone(template);
    connected.site.shopify = {
      connectionId: 'store',
      provider: 'shopify',
      mode: 'live',
      shopDomain: 'harbour-lane.myshopify.com',
      apiVersion: '2026-10'
    } as never;
    expect(componentReachText(connected, defId)).toBe('every collection page');
  });

  it('says how often nesting shows a design placed once', () => {
    const { s, home, defId } = made([]);
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Wrapper' }]);
    const wrapper = r.results[0].definitionId as string;
    const onHome = Object.values(r.state.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === defId)!.id;
    const nested = applyOperations(place(r.state, home, wrapper), [{ type: 'node.remove', owner: home, nodeId: onHome }]).state;
    expect(componentReachText(nested, defId)).toBe('1 placement, shown 2 times on 1 page');
  });
});

describe('a shared part a page hides (#4159)', () => {
  const inFooter = () => {
    const { s, defId, home, pageIds } = made(['About', 'Contact']);
    const footer: OwnerRef = { kind: 'shell', id: 'footer' };
    return { s: place(s, footer, defId), defId, home, pageIds, footer };
  };
  const hide = (s: ProjectState, id: string, part: 'showHeader' | 'showFooter' = 'showFooter') =>
    applyOperations(s, [{ type: 'page.update', pageId: id, [part]: false } as unknown as EditOperation]).state;

  it('keeps "every page" while no page hides it', () => {
    const { s, defId } = inFooter();
    const r = reachOf(
      s,
      placesOf(s, defId).filter((p) => p.owner.kind === 'shell')
    );
    expect(r.everyPage).toBe(true);
    expect(componentReachText(s, defId)).toContain('every page');
  });

  it('names the pages that show it once one hides it', () => {
    const { s, defId, pageIds } = inFooter();
    const hidden = hide(s, pageIds[1]);
    expect(hidden.pages[pageIds[1]].showFooter).toBe(false);
    const r = reachOf(
      hidden,
      placesOf(hidden, defId).filter((p) => p.owner.kind === 'shell')
    );
    expect(r.everyPage).toBe(false);
    expect(r.pages).toBe(2);
    expect(r.titles).toEqual(['Home', 'About']);
    expect(r.text).toBe('1 placement on 2 pages');
    expect(componentReachText(hidden, defId)).not.toContain('every page');
  });

  it('still says every page for the header while only the footer is hidden', () => {
    const { s, pageIds } = inFooter();
    const hidden = hide(s, pageIds[0]);
    const header = { kind: 'shell', id: 'header' } as OwnerRef;
    expect(reachOf(hidden, [{ owner: header, label: 'Header', nodeIds: ['x'] }]).everyPage).toBe(true);
    const hiddenHeader = hide(s, pageIds[0], 'showHeader');
    expect(reachOf(hiddenHeader, [{ owner: header, label: 'Header', nodeIds: ['x'] }]).everyPage).toBe(false);
  });

  it('counts a nested placement in the part once for each page that shows it', () => {
    const { s, defId, home, pageIds } = made(['About', 'Contact']);
    let r = applyOperations(s, [{ type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' }]);
    const outer = r.results[0].nodeId as string;
    r = applyOperations(r.state, [{ type: 'node.insert', owner: home, parentId: outer, slot: 'content', definitionId: defId }]);
    r = applyOperations(r.state, [{ type: 'component.createFromNode', owner: home, nodeId: outer, name: 'Wrapper' }]);
    const wrapperId = r.results[0].definitionId as string;
    const inFooterToo = place(r.state, { kind: 'shell', id: 'footer' }, wrapperId);
    const hidden = hide(inFooterToo, pageIds[1]);
    // Promo on Home twice (alone, and inside Wrapper), and inside the footer’s Wrapper on Home and About.
    expect(reachOf(hidden, placesOf(hidden, defId)).appears).toBe(2 + 2);
  });
});

describe('who a look’s style changes reach (#6873)', () => {
  /** Promo with a Tone choice (Default, Paper, Ink; placements start on Paper) and a Spacing choice (Default, Roomy). */
  function looks(chosen: Array<Record<string, unknown> | undefined>) {
    const m = made([]);
    let s = m.s;
    for (let i = 1; i < chosen.length; i++) s = place(s, m.home, m.defId);
    s = structuredClone(s);
    s.components[m.defId].variantAxes = {
      tone: {
        label: 'Tone',
        default: 'paper',
        options: { default: { label: 'Default' }, paper: { label: 'Paper' }, ink: { label: 'Ink' } }
      },
      spacing: { label: 'Spacing', default: 'default', options: { default: { label: 'Default' }, roomy: { label: 'Roomy' } } }
    };
    instancesOf(s, m.defId).forEach((p, i) => {
      if (chosen[i]) (p.node as { variants?: unknown }).variants = chosen[i];
    });
    return { s, def: s.components[m.defId] };
  }

  it('counts the placements that chose an option, and those that start on it', () => {
    const { s, def } = looks([undefined, { tone: 'ink', spacing: 'roomy' }]);
    expect(lookReach(s, def, { axis: 'tone', variant: 'ink' })).toEqual({ showing: 1, maybe: 0, of: 2 });
    expect(lookReach(s, def, { axis: 'tone', variant: 'paper' })).toEqual({ showing: 1, maybe: 0, of: 2 });
    expect(lookReach(s, def, { axis: 'tone', variant: 'default' })).toEqual({ showing: 0, maybe: 0, of: 2 });
    expect(lookReach(s, def, { axis: 'spacing', variant: 'default' })).toEqual({ showing: 1, maybe: 0, of: 2 });
  });

  it('counts a placement whose choice a property makes as maybe, never as showing none', () => {
    const { s, def } = looks([{ tone: 'ink' }, { tone: { $prop: 'mood' } }, undefined]);
    expect(lookReach(s, def, { axis: 'tone', variant: 'ink' })).toEqual({ showing: 1, maybe: 1, of: 3 });
    expect(lookReach(s, def, { axis: 'spacing', variant: 'roomy' })).toEqual({ showing: 0, maybe: 0, of: 3 });
  });

  it('names an option by its choice only where another choice has an option of the same name', () => {
    const { def } = looks([undefined]);
    expect(lookName(def, { axis: 'tone', variant: 'ink' })).toBe('Ink');
    expect(lookName(def, { axis: 'spacing', variant: 'default' })).toBe('Default spacing');
    expect(lookName(def, { axis: 'tone', variant: 'default' })).toBe('Default tone');
  });

  it('says the reach as a phrase, keeping each count in one piece', () => {
    expect(placementsReached(1, 2)).toBe('1\u00a0of\u00a02 placements');
    expect(placementsReached(2, 2)).toBe('both placements');
    expect(placementsReached(3, 3)).toBe('all 3 placements');
    expect(placementsReached(1, 1)).toBe('1 placement');
    expect(placementsReached(0, 2)).toBe('no placement yet');
    expect(placementsReached(1, 3, 1)).toBe('1\u00a0of\u00a03 placements, and maybe 1\u00a0more');
    expect(placementsReached(0, 3, 1)).toBe('maybe 1\u00a0of\u00a03 placements');
  });
});

describe('who a style change to one property misses (#6873)', () => {
  /** Promo's root carrying Tone (Paper, Ink) and Spacing (Default, Roomy) styles, placed `chosen.length` times. */
  function design(chosen: Array<Record<string, unknown> | undefined>, styles: { ink?: object; roomy?: object } = {}) {
    const m = made([]);
    let s = m.s;
    for (let i = 1; i < chosen.length; i++) s = place(s, m.home, m.defId);
    s = structuredClone(s);
    const def = s.components[m.defId];
    const root = def.tree!.rootIds[0];
    def.variantAxes = {
      tone: {
        label: 'Tone',
        default: 'paper',
        options: { paper: { label: 'Paper' }, ink: { label: 'Ink', styles: { [root]: { base: { paddingBlock: '8px' }, ...styles.ink } } } }
      },
      spacing: {
        label: 'Spacing',
        default: 'default',
        options: {
          default: { label: 'Default' },
          roomy: { label: 'Roomy', styles: { [root]: styles.roomy ?? { base: { paddingBlock: '48px' } } } }
        }
      }
    } as typeof def.variantAxes;
    const placed = instancesOf(s, m.defId);
    placed.forEach((p, i) => {
      if (chosen[i]) (p.node as { variants?: unknown }).variants = chosen[i];
    });
    return { s, def, root, placed: placed.map((p) => p.node as { overrides?: Record<string, object> }) };
  }
  const ink = { axis: 'tone', variant: 'ink' };

  it('names the option that overrides a property on the placements a look reaches, and says nothing where none does', () => {
    const { s, def, root } = design([undefined, { tone: 'ink', spacing: 'roomy' }]);
    const kept = styleKeptOn(s, def, root, ink)!;
    expect(kept('paddingBlockStart', 'base')).toEqual({
      who: ['Roomy'],
      on: 'the only Ink placement',
      whole: true,
      text: 'Roomy overrides this on the only Ink placement'
    });
    expect(kept('color', 'base')).toBeUndefined();
    // The base design reaches both placements; Roomy is on one of them.
    expect(styleKeptOn(s, def, root, null)!('paddingBlock', 'base')?.text).toBe('Roomy overrides this on 1\u00a0of\u00a02 placements');
    // An option of the last choice has no later choice to lose to, only a placement's own changes.
    expect(styleKeptOn(s, def, root, { axis: 'spacing', variant: 'roomy' })!('paddingBlock', 'base')).toBeUndefined();
  });

  it('says which sizes an option sets a property at, and checks the size being edited', () => {
    const { s, def, root } = design([{ tone: 'ink', spacing: 'roomy' }], { roomy: { phone: { paddingBlock: '48px' } } });
    const kept = styleKeptOn(s, def, root, ink)!;
    expect(kept('paddingBlock', 'base')).toMatchObject({
      whole: false,
      text: 'Roomy overrides this on the only Ink placement, at phone size only'
    });
    expect(kept('paddingBlock', 'phone')).toMatchObject({ whole: true, text: 'Roomy overrides this on the only Ink placement' });
    expect(kept('paddingBlock', 'desktop')).toBeUndefined();
  });

  it('names the option that wins at every size, whatever a later one sets at some sizes', () => {
    const { s, def, root } = design([{ tone: 'ink', spacing: 'roomy' }], { roomy: { phone: { paddingBlock: '48px' } } });
    expect(styleKeptOn(s, def, root, null)!('paddingBlock', 'base')).toMatchObject({
      who: ['Ink'],
      whole: true,
      text: 'Ink overrides this on the only placement'
    });
  });

  it('counts a placement that changed the property itself as keeping its own value', () => {
    const { s, def, root, placed } = design([{ tone: 'ink' }, { tone: 'ink', spacing: 'roomy' }]);
    placed[0].overrides = { root: { base: { paddingBlock: '0' } } };
    const kept = styleKeptOn(s, def, root, ink)!;
    expect(kept('paddingBlock', 'base')).toMatchObject({
      whole: false,
      text: 'Roomy overrides this on 1\u00a0of\u00a02 Ink placements, and 1 keeps its own value'
    });
    expect(kept('color', 'base')).toBeUndefined();
    placed[1].overrides = { root: { base: { paddingBlock: '0' } } };
    expect(styleKeptOn(s, def, root, ink)!('paddingBlock', 'base')?.text).toBe('Both Ink placements keep their own value');
  });

  it('counts a placement whose later choice a property makes as maybe, and never calls the known ones all of them', () => {
    const { s, def, root } = design([
      { tone: 'ink', spacing: 'roomy' },
      { tone: 'ink', spacing: { $prop: 'room' } }
    ]);
    expect(styleKeptOn(s, def, root, ink)!('paddingBlock', 'base')).toMatchObject({
      whole: false,
      text: 'Roomy overrides this on 1\u00a0of\u00a02 Ink placements, and maybe 1\u00a0more'
    });
    const unsure = design([{ tone: 'ink', spacing: 'roomy' }, { tone: { $prop: 'mood' } }]);
    expect(styleKeptOn(unsure.s, unsure.def, unsure.root, ink)!('paddingBlock', 'base')?.text).toBe(
      'Roomy overrides this on 1 Ink placement'
    );
    const onlyMaybe = design([{ tone: 'ink', spacing: { $prop: 'room' } }]);
    expect(styleKeptOn(onlyMaybe.s, onlyMaybe.def, onlyMaybe.root, ink)!('paddingBlock', 'base')?.text).toBe(
      'An option a property chooses may override this on 1 Ink placement'
    );
  });
});
