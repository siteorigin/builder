import { describe, expect, it } from 'vitest';
import type { ElementNode, ElementRef, InstanceNode, OwnerRef, PageDoc, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { blocksSaving, introducedDiagnostics, refusalText, validateState } from '@pipeline/validate';
import { catalogueRole, inferredRole, placementRole } from '@engine/insert-role';
import { findParent } from '@engine/tree';
import { quickItems } from '../../src/renderer/src/lib/inline-insert';
import { dropRefusal } from '../../src/renderer/src/lib/insert-drop';
import { generateProject, generateSiteCss } from '@generator/index';
import { STICKY_BELOW_HEADER } from '@shared/styles';
import {
  besideClosed,
  closedSection,
  definitionRole,
  elementWhere,
  heldSlot,
  insertAt,
  insertOps,
  insertRole,
  insertSelection,
  LAYOUT_STARTERS,
  nodeBefore,
  nodeLabel,
  placeFor,
  placeRefusal,
  placementOf,
  sectionWhere,
  specInline,
  specPlace,
  whereFor,
  type InsertAt
} from '@shared/insert-at';
import { BASICS, basicSpec, type InsertSpec, type LayoutStarter } from '@shared/insert-search';
import { getTheme } from '@catalogue/index';
import { projectDesign } from './fixtures/packs';
import { SECTION } from './fixtures/insert-at-designs';

/**
 * Where Insert puts a project component (#52): a card made inside a grid goes beside the selected card in that grid,
 * like the element it was made from, and a component made from a whole section still goes beside the page's sections.
 */

const home = (s: ProjectState): PageDoc => s.pages[s.site.homePageId];
const ref = (owner: OwnerRef, nodeId: string): ElementRef => ({ owner, instancePath: [], nodeId });

function apply(state: ProjectState, ops: EditOperation[]) {
  return applyOperations(state, ops);
}

/** The issue's page: Intro section, then a Section holding an Exhibitors grid with one Exhibitor card made from a stack
 *  holding a paragraph, then a closing Section made into a "Closing band" component. */
function exhibitors() {
  let state = createStarterState('blank', 'Expo', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  const step = (ops: EditOperation[]) => {
    const out = apply(state, ops);
    state = out.state;
    return out.results;
  };
  const [intro, section, closing] = step([
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' },
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' },
    { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
  ]).map((r) => r.nodeId as string);
  const [grid] = step([{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'grid' }]).map(
    (r) => r.nodeId as string
  );
  const [stack] = step([{ type: 'node.insert', owner, parentId: grid, primitive: 'stack' }]).map((r) => r.nodeId as string);
  step([
    { type: 'node.insert', owner, parentId: stack, primitive: 'paragraph', text: 'Hall A, stand 12' },
    { type: 'node.insert', owner, parentId: closing, slot: 'content', primitive: 'heading', text: 'See you there' }
  ]);
  const [made] = step([{ type: 'component.createFromNode', owner, nodeId: stack, name: 'Exhibitor card' }]);
  const [band] = step([{ type: 'component.createFromNode', owner, nodeId: closing, name: 'Closing band' }]);
  return {
    state,
    owner,
    intro,
    section,
    grid,
    card: made.nodeId as string,
    cardDef: made.definitionId as string,
    band: band.nodeId as string,
    bandDef: band.definitionId as string
  };
}

describe('Create component records where its source sat (#52)', () => {
  it('a node from inside a layout inserts as an element; a section of the page as a section', () => {
    const p = exhibitors();
    expect(p.state.components[p.cardDef].insertAs).toBe('element');
    expect(p.state.components[p.bandDef].insertAs).toBe('section');
    expect(insertRole(p.state, { definitionId: p.cardDef })).toBe('element');
    expect(insertRole(p.state, { definitionId: p.bandDef })).toBe('section');
    // Basic elements and the theme's sections keep their own ways.
    expect(insertRole(p.state, { primitive: 'paragraph' })).toBe('element');
    expect(insertRole(p.state, { componentId: 'layout.section' })).toBe('section');
  });

  it('reads it from the design for a component made before it was recorded, and copies carry it on', () => {
    const p = exhibitors();
    delete p.state.components[p.cardDef].insertAs;
    delete p.state.components[p.bandDef].insertAs;
    // A card's root is a stack; a section made into a component is rooted in the Section it was.
    expect(definitionRole(p.state, p.cardDef)).toBe('element');
    expect(definitionRole(p.state, p.bandDef)).toBe('section');
    const copied = apply(p.state, [{ type: 'component.makeUnique', owner: p.owner, nodeId: p.card, name: 'Sponsor card' }]);
    const copyId = copied.results[0].definitionId as string;
    expect(copied.state.components[copyId].provenance?.forkedFrom).toBe(p.cardDef);
    expect(definitionRole(copied.state, copyId)).toBe('element');
    // A theme's own component, and a project copy of one, are sections.
    const theme = Object.values(p.state.components).find((d) => d.owner === 'theme' && d.category !== 'shell')!;
    expect(definitionRole(p.state, theme.id)).toBe('section');
  });

  it('keeps an unknown or self-referencing definition a section, without looping', () => {
    const p = exhibitors();
    const def = p.state.components[p.bandDef];
    delete def.insertAs;
    def.provenance = { ...def.provenance, forkedFrom: def.id };
    expect(definitionRole(p.state, def.id)).toBe('section');
    expect(definitionRole(p.state, 'missing')).toBe('section');
    // Two unplaced copies made from each other.
    const a = structuredClone(p.state.components[p.cardDef]);
    const b = structuredClone(a);
    for (const [d, id, from] of [
      [a, 'proj.a', 'proj.b'],
      [b, 'proj.b', 'proj.a']
    ] as const) {
      Object.assign(d, { id, insertAs: undefined, provenance: { forkedFrom: from } });
      d.tree!.nodes[d.tree!.rootIds[0]] = { ...(d.tree!.nodes[d.tree!.rootIds[0]] as ElementNode), tag: 'section' };
      p.state.components[id] = d;
    }
    expect(definitionRole(p.state, 'proj.a')).toBe('section');
  });

  it('a component made from a filled Section inside the grid is an element, and so is a copy of the card', () => {
    const p = exhibitors();
    const nested = apply(p.state, [{ type: 'node.insert', owner: p.owner, parentId: p.grid, componentId: 'layout.section' }]);
    const inner = nested.results[0].nodeId as string;
    const filled = apply(nested.state, [
      { type: 'node.insert', owner: p.owner, parentId: inner, slot: 'content', primitive: 'heading', text: 'Hall B' }
    ]);
    const made = apply(filled.state, [{ type: 'component.createFromNode', owner: p.owner, nodeId: inner, name: 'Hall band' }]);
    expect(made.state.components[made.results[0].definitionId as string].insertAs).toBe('element');
    const copy = apply(p.state, [{ type: 'component.makeUnique', owner: p.owner, nodeId: p.card, name: 'Sponsor card' }]);
    expect(copy.state.components[copy.results[0].definitionId as string].insertAs).toBe('element');
  });

  it('an older card rooted in a section element goes where it is placed, and by its design when placed nowhere', () => {
    const p = exhibitors();
    const def = p.state.components[p.cardDef];
    delete def.insertAs;
    (def.tree!.nodes[def.tree!.rootIds[0]] as ElementNode).tag = 'section';
    // Its one placement is in the grid: an element, whatever its tag.
    expect(definitionRole(p.state, p.cardDef)).toBe('element');
    // Placed nowhere: its root says section.
    const page = home(p.state);
    (page.nodes[p.grid] as ElementNode).children = [];
    delete page.nodes[p.card];
    expect(definitionRole(p.state, p.cardDef)).toBe('section');
  });

  it('an older card placed only among the page’s sections (as Insert used to put it) is still read from its design', () => {
    const p = exhibitors();
    delete p.state.components[p.cardDef].insertAs;
    const out = apply(p.state, [{ type: 'node.insert', owner: p.owner, parentId: null, definitionId: p.cardDef }]);
    const page = home(out.state);
    (page.nodes[p.grid] as ElementNode).children = [];
    delete page.nodes[p.card];
    // Its root is a stack: an element, wherever its copies ended up.
    expect(definitionRole(out.state, p.cardDef)).toBe('element');
  });
});

describe('a reusable card inserts inside the selected layout (#52)', () => {
  it('goes beside the selected card in its grid, not after the section, and names the grid', () => {
    const p = exhibitors();
    const role = insertRole(p.state, { definitionId: p.cardDef });
    const at = placeFor(p.state, p.owner, role, ref(p.owner, p.card), p.cardDef)!;
    expect(at).toEqual({ owner: p.owner, parentId: p.grid, slot: undefined, index: 1 });
    const where = whereFor(p.state, at, role)!;
    expect(where.lead).toBe('after');
    expect(where.target).toBe('Exhibitor card');
    expect(where.within).toBe(p.state.pages[p.owner.id].nodes[p.grid].name ?? 'Grid');

    const roots = [...home(p.state).rootIds];
    const out = apply(p.state, insertOps(at, { definitionId: p.cardDef }, role));
    const grid = home(out.state).nodes[p.grid];
    expect(grid.kind === 'element' && grid.children).toHaveLength(2);
    const second = out.results.at(-1)!.nodeId as string;
    expect(grid.kind === 'element' && grid.children[1]).toBe(second);
    expect((home(out.state).nodes[second] as InstanceNode).definitionId).toBe(p.cardDef);
    // The page's sections are as they were: nothing new at the top level.
    expect(home(out.state).rootIds).toEqual(roots);
  });

  it('asks for a sibling of a selected card that takes content, and goes inside one of another kind', () => {
    const p = exhibitors();
    // The card gets a slot its design shows.
    const def = p.state.components[p.cardDef];
    def.slots = { extra: { label: 'Extra' } };
    def.tree!.nodes.slotNode = { id: 'slotNode', kind: 'slot', slot: 'extra' };
    (def.tree!.nodes[def.tree!.rootIds[0]] as ElementNode).children.push('slotNode');
    expect(placeFor(p.state, p.owner, 'element', ref(p.owner, p.card), p.cardDef)).toEqual({
      owner: p.owner,
      parentId: p.grid,
      slot: undefined,
      index: 1
    });
    // A basic element (or another component) goes into the card's slot.
    expect(placeFor(p.state, p.owner, 'element', ref(p.owner, p.card))).toEqual({ owner: p.owner, parentId: p.card, slot: 'extra' });
  });

  it('goes at the end of a selected grid, and into the last section with nothing selected', () => {
    const p = exhibitors();
    expect(placeFor(p.state, p.owner, 'element', ref(p.owner, p.grid), p.cardDef)).toEqual({ owner: p.owner, parentId: p.grid });
    // Nothing selected: the last section that holds content (the closing band is a component with no slot).
    expect(placeFor(p.state, p.owner, 'element', null, p.cardDef)).toEqual({ owner: p.owner, parentId: p.section, slot: 'content' });
    // A selected section takes it inside, at the end of its content.
    expect(placeFor(p.state, p.owner, 'element', ref(p.owner, p.intro), p.cardDef)).toEqual({
      owner: p.owner,
      parentId: p.intro,
      slot: 'content'
    });
  });

  it('beside a section that takes no content, it goes into a new section after it, in one change', () => {
    const p = exhibitors();
    const at = placeFor(p.state, p.owner, 'element', ref(p.owner, p.band), p.cardDef)!;
    expect(at).toEqual({ owner: p.owner, parentId: null, slot: undefined, index: 3 });
    expect(elementWhere(p.state, at)).toMatchObject({ lead: 'in a new section after', target: 'Closing band' });
    const ops = insertOps(at, { definitionId: p.cardDef }, 'element');
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ type: 'node.insert', parentId: null, index: 3, componentId: 'layout.section' });
    expect(ops[1]).toMatchObject({ type: 'node.insert', slot: 'content', definitionId: p.cardDef });
    const out = apply(p.state, ops);
    expect(home(out.state).rootIds).toHaveLength(4);
    // At the top of the page too.
    const top = apply(p.state, insertOps({ owner: p.owner, parentId: null, index: 0 }, { definitionId: p.cardDef }, 'element'));
    const wrapper = home(top.state).nodes[home(top.state).rootIds[0]] as InstanceNode;
    expect(wrapper.definitionId).toBe('foundation.layout.section');
    expect(wrapper.slots?.content).toEqual([top.results.at(-1)!.nodeId]);
  });
});

describe('a full-page section component still inserts beside the page’s sections (#52)', () => {
  it('goes after the top-level section holding a nested selection', () => {
    const p = exhibitors();
    const role = insertRole(p.state, { definitionId: p.bandDef });
    const at = placeFor(p.state, p.owner, role, ref(p.owner, p.card), p.bandDef)!;
    expect(at).toEqual({ owner: p.owner, parentId: null, index: 2 });
    expect(sectionWhere(p.state, at)).toMatchObject({ lead: 'after', target: 'Section' });
    const out = apply(p.state, insertOps(at, { definitionId: p.bandDef }, role));
    expect(home(out.state).rootIds).toHaveLength(4);
    expect(home(out.state).rootIds[2]).toBe(out.results.at(-1)!.nodeId);
    expect((home(out.state).nodes[home(out.state).rootIds[2]] as InstanceNode).definitionId).toBe(p.bandDef);
  });

  it('carries a chosen variant into the inserted placement', () => {
    const p = exhibitors();
    const ops = insertOps(
      { owner: p.owner, parentId: null, index: 0 },
      { componentId: 'layout.section', variants: { tone: 'inverse' }, text: undefined },
      'section'
    );
    expect(ops).toEqual([
      {
        type: 'node.insert',
        owner: p.owner,
        parentId: null,
        slot: undefined,
        index: 0,
        componentId: 'layout.section',
        variants: { tone: 'inverse' }
      }
    ]);
  });
});

describe('a part picked inside a placement counts as the placement, in the slot it holds (#185)', () => {
  /** A part of a placement, as Layers picks it (Section › Parts › Container). */
  const partOf = (owner: OwnerRef, placement: string, nodeId: string, partId?: string): ElementRef => ({
    owner,
    instancePath: [placement],
    nodeId,
    ...(partId ? { partId } : {})
  });

  it('a Section’s Container takes a card, an element and a section as the Section itself would, not the page’s last Section', () => {
    const p = exhibitors();
    // The intro placed from a managed Section's design, whose Container is a part Layers can pick.
    const def = projectDesign(p.state, SECTION);
    (home(p.state).nodes[p.intro] as InstanceNode).definitionId = def.id;
    const container = partOf(p.owner, p.intro, def.parts.container.nodeId, 'container');
    expect(heldSlot(p.state, container)).toBe('content');
    expect(insertAt(p.state, p.owner, 'element', container, p.cardDef)).toEqual({ owner: p.owner, parentId: p.intro, slot: 'content' });
    expect(insertAt(p.state, p.owner, 'element', container)).toEqual({ owner: p.owner, parentId: p.intro, slot: 'content' });
    expect(insertAt(p.state, p.owner, 'section', container, p.bandDef)).toEqual({
      owner: p.owner,
      parentId: null,
      slot: undefined,
      index: 1
    });
    // Nothing selected still goes into the last Section that holds content.
    expect(insertAt(p.state, p.owner, 'element', null, p.cardDef)).toEqual({ owner: p.owner, parentId: p.section, slot: 'content' });
  });

  it('reads anything inside a placement, however deep, as the outermost placement on the page', () => {
    const p = exhibitors();
    expect(placementOf({ owner: p.owner, instancePath: [p.intro, 'nested'], nodeId: 'deep' })).toEqual(ref(p.owner, p.intro));
    expect(placementOf(ref(p.owner, p.card))).toEqual(ref(p.owner, p.card));
    expect(placementOf(null)).toBeNull();
    // Inside a component placed in the Section's design, nothing the page fills is picked: the Section's own first slot.
    expect(heldSlot(p.state, { owner: p.owner, instancePath: [p.intro, 'nested'], nodeId: 'deep' })).toBeUndefined();
    expect(insertAt(p.state, p.owner, 'element', { owner: p.owner, instancePath: [p.intro, 'nested'], nodeId: 'deep' })).toEqual({
      owner: p.owner,
      parentId: p.intro,
      slot: 'content'
    });
  });

  it('a part that holds the second of two slots picks it; the placement, its root or another part, the first', () => {
    const p = exhibitors();
    // The card gets an images-only Media slot declared first and an open Body slot, shown in a Wrap in the other
    // order (Body in a box of its own, then Media), and an Extra slot shown only through a repeat.
    const def = p.state.components[p.cardDef];
    const root = def.tree!.rootIds[0];
    def.slots = { media: { label: 'Media', primitives: ['image'] }, body: { label: 'Body' }, extra: { label: 'Extra' } };
    def.tree!.nodes.mediaSlot = { id: 'mediaSlot', kind: 'slot', slot: 'media' };
    def.tree!.nodes.bodySlot = { id: 'bodySlot', kind: 'slot', slot: 'body' };
    def.tree!.nodes.extraSlot = { id: 'extraSlot', kind: 'slot', slot: 'extra' };
    def.tree!.nodes.bodyBox = { id: 'bodyBox', kind: 'element', tag: 'div', children: ['bodySlot'] };
    def.tree!.nodes.wrap = { id: 'wrap', kind: 'element', tag: 'div', children: ['bodyBox', 'mediaSlot'] };
    def.tree!.nodes.rows = { id: 'rows', kind: 'repeat', list: { $prop: 'rows' }, children: ['extraSlot'] };
    def.tree!.nodes.rowsBox = { id: 'rowsBox', kind: 'element', tag: 'div', children: ['rows'] };
    (def.tree!.nodes[root] as ElementNode).children.push('wrap', 'rowsBox');
    const para = (def.tree!.nodes[root] as ElementNode).children[0];
    expect(heldSlot(p.state, partOf(p.owner, p.card, 'bodyBox'))).toBe('body');
    expect(insertAt(p.state, p.owner, 'element', partOf(p.owner, p.card, 'bodyBox'))).toEqual({
      owner: p.owner,
      parentId: p.card,
      slot: 'body'
    });
    // Another component goes there too.
    expect(insertAt(p.state, p.owner, 'element', partOf(p.owner, p.card, 'bodyBox'), p.bandDef)).toEqual({
      owner: p.owner,
      parentId: p.card,
      slot: 'body'
    });
    // Holding both, the Wrap picks the one declared first, as the card itself does.
    expect(heldSlot(p.state, partOf(p.owner, p.card, 'wrap'))).toBe('media');
    // A slot shown once per item of a list is not where one insert goes.
    expect(heldSlot(p.state, partOf(p.owner, p.card, 'rowsBox'))).toBeUndefined();
    for (const from of [
      ref(p.owner, p.card),
      partOf(p.owner, p.card, root, 'root'),
      partOf(p.owner, p.card, para),
      partOf(p.owner, p.card, 'rowsBox')
    ]) {
      expect(insertAt(p.state, p.owner, 'element', from)).toEqual({ owner: p.owner, parentId: p.card, slot: 'media' });
    }
    // A card inserted beside its own placement stays beside it, whichever part is picked.
    expect(insertAt(p.state, p.owner, 'element', partOf(p.owner, p.card, 'bodyBox'), p.cardDef)).toEqual({
      owner: p.owner,
      parentId: p.grid,
      slot: undefined,
      index: 1
    });
    // And what the Body takes lands there.
    const out = apply(
      p.state,
      insertOps(insertAt(p.state, p.owner, 'element', partOf(p.owner, p.card, 'bodyBox'))!, { definitionId: p.bandDef }, 'element')
    );
    expect((home(out.state).nodes[p.card] as InstanceNode).slots?.body).toEqual([out.results.at(-1)!.nodeId]);
  });
});

describe('a part or repeated item inside a placed section inserts beside that section, never at the page end (#510)', () => {
  /** The exhibitors page (Intro, a Section holding a grid and its card, the slotless Closing band), with one more
   *  flexible Section after the band when `tail`: the page's last section that takes content, where the insert used to go. */
  function page(tail: boolean) {
    const p = exhibitors();
    if (!tail) return { ...p, tail: undefined };
    const out = apply(p.state, [{ type: 'node.insert', owner: p.owner, parentId: null, componentId: 'layout.section' }]);
    return { ...p, state: out.state, tail: out.results[0].nodeId as string };
  }
  type Page = ReturnType<typeof page>;
  const placement = (p: Page, id: string) => p.state.components[(home(p.state).nodes[id] as InstanceNode).definitionId];
  /** A part of a placement, as Layers or the canvas picks it, from inside the placement's own design. */
  const part = (p: Page, id: string, nodeId: string, extra: Partial<ElementRef> = {}): ElementRef => ({
    owner: p.owner,
    instancePath: [id],
    nodeId,
    ...extra
  });
  const container = (p: Page, id: string) => part(p, id, placement(p, id).parts.container.nodeId, { partId: 'container' });
  /** Something inside the Closing band's design that is not its root. */
  const inBand = (p: Page, extra: Partial<ElementRef> = {}) => {
    const def = placement(p, p.band);
    return part(
      p,
      p.band,
      Object.keys(def.tree!.nodes).find((id) => id !== def.tree!.rootIds[0] && def.tree!.nodes[id].kind !== 'slot')!,
      extra
    );
  };
  const after = (p: Page, at: NonNullable<ReturnType<typeof insertAt>>) => nodeBefore(p.state, p.owner, at.parentId, at.slot, at.index);

  for (const tail of [false, true]) {
    describe(tail ? 'with a flexible Section after the last component' : 'with a component as the last section', () => {
      it('puts a section right after the section holding the part, and the Insert line says so', () => {
        const p = page(tail);
        const picks: Array<[string, ElementRef, string]> = [
          ['a part of the first Section', container(p, p.intro), p.intro],
          ['a part of a card inside the second Section’s grid', part(p, p.card, placement(p, p.card).tree!.rootIds[0]), p.section],
          ['a part of the Closing band', inBand(p), p.band]
        ];
        for (const [name, from, enclosing] of picks) {
          const at = insertAt(p.state, p.owner, 'section', from)!;
          expect(at, name).toEqual({ owner: p.owner, parentId: null, index: home(p.state).rootIds.indexOf(enclosing) + 1 });
          expect(after(p, at)).toBe(enclosing);
          expect(sectionWhere(p.state, at)).toEqual({ lead: 'after', target: nodeLabel(p.state, p.owner, enclosing) });
          // The placement itself picked says the same.
          expect(insertAt(p.state, p.owner, 'section', ref(p.owner, enclosing))).toEqual(at);
        }
        // It lands there, and the page's last section stays last.
        const at = insertAt(p.state, p.owner, 'section', container(p, p.intro))!;
        const out = apply(p.state, insertOps(at, { componentId: 'layout.section' }, 'section'));
        expect(home(out.state).rootIds).toHaveLength(home(p.state).rootIds.length + 1);
        expect(home(out.state).rootIds[1]).toBe(out.results.at(-1)!.nodeId);
        expect(home(out.state).rootIds.at(-1)).toBe(p.tail ?? p.band);
      });

      it('puts an element into the slot of the section holding the part, not the last section that takes content', () => {
        const p = page(tail);
        for (const from of [container(p, p.intro), part(p, p.intro, placement(p, p.intro).parts.root.nodeId, { partId: 'root' })]) {
          const at = insertAt(p.state, p.owner, 'element', from)!;
          expect(at).toEqual({ owner: p.owner, parentId: p.intro, slot: 'content' });
          expect(elementWhere(p.state, at)).toEqual({ lead: 'inside', target: nodeLabel(p.state, p.owner, p.intro), node: true });
          const out = apply(p.state, insertOps(at, { primitive: 'heading' }, 'element'));
          expect((home(out.state).nodes[p.intro] as InstanceNode).slots?.content).toEqual([out.results.at(-1)!.nodeId]);
          expect(home(out.state).rootIds).toEqual(home(p.state).rootIds);
          for (const other of [p.section, p.tail])
            if (other)
              expect((home(out.state).nodes[other] as InstanceNode).slots?.content ?? []).toEqual(
                (home(p.state).nodes[other] as InstanceNode).slots?.content ?? []
              );
        }
        // Beside a card inside a grid, an element goes next to the card, in its grid.
        const card = insertAt(p.state, p.owner, 'element', part(p, p.card, placement(p, p.card).tree!.rootIds[0]))!;
        expect(card).toEqual({ owner: p.owner, parentId: p.grid, index: 1 });
      });

      it('wraps an element for a part of a section that takes no content in a new section right after it', () => {
        const p = page(tail);
        const from = inBand(p);
        const at = insertAt(p.state, p.owner, 'element', from)!;
        const index = home(p.state).rootIds.indexOf(p.band) + 1;
        expect(at).toEqual({ owner: p.owner, parentId: null, index });
        expect(elementWhere(p.state, at)).toEqual({ lead: 'in a new section after', target: 'Closing band', node: true });
        const ops = insertOps(at, { primitive: 'heading' }, 'element');
        expect(ops[0]).toMatchObject({ type: 'node.insert', parentId: null, index, componentId: 'layout.section' });
        const out = apply(p.state, ops);
        const rootIds = home(out.state).rootIds;
        expect(rootIds).toHaveLength(home(p.state).rootIds.length + 1);
        expect(rootIds[index - 1]).toBe(p.band);
        expect((home(out.state).nodes[rootIds[index]] as InstanceNode).slots?.content).toEqual([out.results.at(-1)!.nodeId]);
        // The flexible Section after it, when there is one, takes nothing.
        if (p.tail) {
          expect(rootIds.at(-1)).toBe(p.tail);
          expect((home(out.state).nodes[p.tail] as InstanceNode).slots?.content ?? []).toEqual([]);
        }
      });

      it('says why an element lands after a section that takes no content, and nothing where it goes in (#6365)', () => {
        const p = page(tail);
        const why = (from: ElementRef, role: 'element' | 'section' = 'element') =>
          besideClosed(p.state, insertAt(p.state, p.owner, role, from), role, from);
        expect(why(inBand(p))).toBe('Closing band has no place for extra content');
        expect(why(ref(p.owner, p.band))).toBe('Closing band has no place for extra content');
        // A slot its component declares but its design leaves out shows nothing put in it: no place either.
        const declared = structuredClone(p.state);
        declared.components[p.bandDef].slots = { content: { label: 'Content' } };
        expect(closedSection(declared, p.owner, p.band)).toBe('Closing band has no place for extra content');
        // A section goes between sections whatever they hold, and a Section takes the element in its Content.
        expect(why(inBand(p), 'section')).toBeNull();
        expect(why(container(p, p.intro))).toBeNull();
        expect(closedSection(p.state, p.owner, p.intro)).toBeNull();
        // A card inside a section is not a section of the page: what is added beside it goes in the same grid.
        expect(closedSection(p.state, p.owner, p.card)).toBeNull();
        expect(why(part(p, p.card, placement(p, p.card).tree!.rootIds[0]))).toBeNull();
        // With nothing selected, or the place somewhere other than right after the selection, no section is the reason.
        expect(besideClosed(p.state, { owner: p.owner, parentId: null }, 'element', null)).toBeNull();
        expect(besideClosed(p.state, { owner: p.owner, parentId: null, index: 0 }, 'element', inBand(p))).toBeNull();
      });

      it('reads a repeated item of a placed section as the section too', () => {
        const p = page(tail);
        const item = ['row-1'];
        for (const role of ['section', 'element'] as const) {
          expect(insertAt(p.state, p.owner, role, inBand(p, { itemPath: item }))).toEqual(insertAt(p.state, p.owner, role, inBand(p)));
          expect(insertAt(p.state, p.owner, role, container(p, p.intro))).toEqual(
            insertAt(p.state, p.owner, role, { ...container(p, p.intro), itemPath: item })
          );
        }
        expect(insertAt(p.state, p.owner, 'section', inBand(p, { itemPath: item }))).toEqual({
          owner: p.owner,
          parentId: null,
          index: home(p.state).rootIds.indexOf(p.band) + 1
        });
        // Two levels deep (a repeated item of a component placed in a section's design) is still the outer placement.
        const deep: ElementRef = { owner: p.owner, instancePath: [p.intro, 'nested'], nodeId: 'deep', itemPath: item };
        expect(insertAt(p.state, p.owner, 'section', deep)).toEqual({ owner: p.owner, parentId: null, index: 1 });
        expect(insertAt(p.state, p.owner, 'element', deep)).toEqual({ owner: p.owner, parentId: p.intro, slot: 'content' });
      });
    });
  }

  it('does the same inside a component edited everywhere: a part of a section placed in its design counts as that section', () => {
    const p = page(false);
    const owner: OwnerRef = { kind: 'component', id: p.cardDef };
    const root = p.state.components[p.cardDef].tree!.rootIds[0];
    const out = apply(p.state, [{ type: 'node.insert', owner, parentId: root, componentId: 'layout.section' }]);
    const state = out.state;
    const first = out.results[0].nodeId as string;
    const def = state.components[(state.components[p.cardDef].tree!.nodes[first] as InstanceNode).definitionId];
    const from: ElementRef = { owner, instancePath: [first], nodeId: def.parts.container.nodeId, partId: 'container' };
    // An element goes into the nested section's slot, and a section at the end of the component's one root: the
    // same places as with the nested section itself picked.
    expect(insertAt(state, owner, 'element', from)).toEqual({ owner, parentId: first, slot: 'content' });
    expect(insertAt(state, owner, 'section', from)).toEqual({ owner, parentId: root });
    expect(insertAt(state, owner, 'section', from)).toEqual(insertAt(state, owner, 'section', ref(owner, first)));
    expect(insertAt(state, owner, 'element', from)).toEqual(insertAt(state, owner, 'element', ref(owner, first)));
    // A repeated item of it too.
    for (const role of ['section', 'element'] as const)
      expect(insertAt(state, owner, role, { ...from, itemPath: ['row-1'] })).toEqual(insertAt(state, owner, role, from));
  });
});

describe('a column layout comes with its empty columns, in one change (#514)', () => {
  /** The Grid a batch made, its columns, and the page after it. */
  const made = (state: ProjectState, gridId: string) => {
    const page = home(state);
    const grid = page.nodes[gridId] as ElementNode;
    return { grid, columns: grid.children.map((id) => page.nodes[id] as ElementNode) };
  };

  for (const n of [2, 3, 4])
    it(`${n} columns: a Grid holding ${n} empty Stacks, named for their places, side by side on desktop`, () => {
      const p = exhibitors();
      const at = insertAt(p.state, p.owner, 'element', ref(p.owner, p.intro))!;
      expect(at).toEqual({ owner: p.owner, parentId: p.intro, slot: 'content' });
      const ops = insertOps(at, { primitive: 'grid', columns: n }, 'element', 'n_columns');
      expect(ops[0]).toEqual({
        type: 'node.insert',
        newNodeId: 'n_columns',
        owner: p.owner,
        parentId: p.intro,
        slot: 'content',
        index: undefined,
        primitive: 'grid',
        // Its columns on tablet and desktop are how it starts, not a change made to it (#4172).
        startStyles: { tablet: { columns: 2 }, desktop: { columns: n } }
      });
      const { state } = apply(p.state, ops);
      expect((home(state).nodes[p.intro] as InstanceNode).slots?.content).toEqual(['n_columns']);
      const { grid, columns } = made(state, 'n_columns');
      // One column above the other on phones, as any Grid starts; two to a row on tablets; all side by side on desktop.
      expect(grid).toMatchObject({
        kind: 'element',
        name: 'Columns',
        styles: { base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { columns: n } }
      });
      expect(new Set(grid.children).size).toBe(n);
      expect(columns.map((c) => c.name)).toEqual(Array.from({ length: n }, (_, i) => `Column ${i + 1}`));
      for (const c of columns) expect(c).toMatchObject({ kind: 'element', children: [], styles: { base: { layout: 'stack' } } });
      // Each starts as it was made, so none of it is a change (#4172).
      for (const c of [grid, ...columns]) expect(c.startStyles).toEqual(c.styles);
      expect(validateState(state).filter((d) => d.severity === 'error')).toEqual([]);
      // The first column is what Insert selects, so the next element fills it rather than adding a fourth cell.
      expect(insertSelection(ops, 'n_columns')).toBe(grid.children[0]);
    });

  it('on a page with nowhere to put it, comes in a new Section; each insert names its own Grid', () => {
    let state = createStarterState('blank', 'Plain', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    const at = insertAt(state, owner, 'element', null)!;
    expect(at.parentId).toBeNull();
    const ops = insertOps(at, { primitive: 'grid', columns: 2 }, 'element');
    expect(ops[0]).toMatchObject({ type: 'node.insert', parentId: null, componentId: 'layout.section' });
    const gridId = (ops[1] as { newNodeId?: string }).newNodeId!;
    expect(gridId).toMatch(/^n_/);
    state = apply(state, ops).state;
    const section = home(state).nodes[home(state).rootIds[0]] as InstanceNode;
    expect(section.slots?.content).toEqual([gridId]);
    expect(made(state, gridId).columns).toHaveLength(2);
    // Planned again, it is another Grid with other columns.
    const again = insertOps(at, { primitive: 'grid', columns: 2 }, 'element');
    expect((again[1] as { newNodeId?: string }).newNodeId).not.toBe(gridId);
  });

  it('a count that is not a column layout, or a spec that is no Grid, inserts as it did', () => {
    const p = exhibitors();
    const at: InsertAt = { owner: p.owner, parentId: p.grid };
    for (const columns of [1, 2.5, 9])
      expect(insertOps(at, { primitive: 'grid', columns }, 'element')).toEqual([
        { type: 'node.insert', owner: p.owner, parentId: p.grid, slot: undefined, index: undefined, primitive: 'grid' }
      ]);
    // Anything else inserted is itself what is selected, a new section around it or not.
    expect(insertSelection(insertOps(at, { primitive: 'grid' }, 'element', 'n_plain'), 'n_plain')).toBe('n_plain');
    expect(insertSelection(insertOps({ owner: p.owner, parentId: null }, { primitive: 'heading' }, 'element', 'n_title'), 'n_title')).toBe(
      'n_title'
    );
    expect(insertOps(at, { primitive: 'stack', columns: 2 }, 'element')).toEqual([
      { type: 'node.insert', owner: p.owner, parentId: p.grid, slot: undefined, index: undefined, primitive: 'stack' }
    ]);
  });
});

describe('A component’s placement role, chosen in Component Studio (#661)', () => {
  it('component.setInsertAs sets where Insert and + put it, and changes nothing else', () => {
    const p = exhibitors();
    const offered = (st: ProjectState, role: 'section' | 'element') => quickItems(st, role).some((i) => i.spec.definitionId === p.cardDef);
    expect(offered(p.state, 'element')).toBe(true);
    const out = apply(p.state, [{ type: 'component.setInsertAs', definitionId: p.cardDef, insertAs: 'section' }]);
    const { insertAs, ...rest } = out.state.components[p.cardDef];
    const { insertAs: was, ...restBefore } = p.state.components[p.cardDef];
    expect([was, insertAs]).toEqual(['element', 'section']);
    expect(rest).toEqual(restBefore);
    expect(out.state.pages).toEqual(p.state.pages);
    expect(validateState(out.state)).toEqual(validateState(p.state));
    expect(insertRole(out.state, { definitionId: p.cardDef })).toBe('section');
    expect(offered(out.state, 'section')).toBe(true);
    expect(offered(out.state, 'element')).toBe(false);
    // With a card in the grid selected, it went beside the card; now it goes after the section holding the grid.
    const at = (st: ProjectState) => insertAt(st, p.owner, insertRole(st, { definitionId: p.cardDef }), ref(p.owner, p.card), p.cardDef);
    expect(at(p.state)).toMatchObject({ owner: p.owner, parentId: p.grid });
    expect(at(out.state)).toEqual({ owner: p.owner, parentId: null, index: home(out.state).rootIds.indexOf(p.section) + 1 });
  });

  it('null hands it back to the editor, which tells it from the design (Automatic)', () => {
    const p = exhibitors();
    const chosen = apply(p.state, [{ type: 'component.setInsertAs', definitionId: p.cardDef, insertAs: 'section' }]).state;
    // What Automatic would say, while the author's choice stands.
    expect(inferredRole(chosen, p.cardDef)).toBe('element');
    expect(chosen.components[p.cardDef].insertAs).toBe('section');
    const cleared = apply(chosen, [{ type: 'component.setInsertAs', definitionId: p.cardDef, insertAs: null }]).state;
    expect(Object.hasOwn(cleared.components[p.cardDef], 'insertAs')).toBe(false);
    expect(definitionRole(cleared, p.cardDef)).toBe('element');
    expect(inferredRole(cleared, p.bandDef)).toBe('section');
  });

  it('Automatic reads the design even with no placement to go on', () => {
    const p = exhibitors();
    const unplaced = apply(p.state, [
      { type: 'node.remove', owner: p.owner, nodeId: p.card },
      { type: 'component.setInsertAs', definitionId: p.cardDef, insertAs: null }
    ]).state;
    // A design rooted in a stack, not a section element: inside layouts.
    expect(inferredRole(unplaced, p.cardDef)).toBe('element');
    const chosen = apply(unplaced, [{ type: 'component.setInsertAs', definitionId: p.cardDef, insertAs: 'section' }]).state;
    expect(inferredRole(chosen, p.cardDef)).toBe('element');
    expect(definitionRole(chosen, p.cardDef)).toBe('section');
  });

  it('is the project’s own components only', () => {
    const p = exhibitors();
    const themeDef = home(p.state).nodes[p.intro] as InstanceNode;
    expect(() => apply(p.state, [{ type: 'component.setInsertAs', definitionId: themeDef.definitionId, insertAs: 'element' }])).toThrow(
      /belongs to the theme/
    );
    expect(() => apply(p.state, [{ type: 'component.setInsertAs', definitionId: 'nope', insertAs: 'element' }])).toThrow(/does not exist/);
  });
});

describe('What the Inspector calls a placement (#661)', () => {
  it('a component inside a layout or a slot is a component; one of the page’s sections is a section', () => {
    const p = exhibitors();
    expect(placementRole(p.state, p.owner, p.card)).toBe('element');
    expect(placementRole(p.state, p.owner, p.band)).toBe('section');
    expect(placementRole(p.state, p.owner, p.intro)).toBe('section');
  });

  it('reads where each placement sits: one definition can be a section on the page and a component in a slot', () => {
    const p = exhibitors();
    // The band, a section by choice, placed again inside the middle section's slot.
    const { state, results } = apply(p.state, [
      { type: 'node.insert', owner: p.owner, parentId: p.section, slot: 'content', definitionId: p.bandDef }
    ]);
    const nested = results[0];
    expect(definitionRole(state, p.bandDef)).toBe('section');
    expect(placementRole(state, p.owner, nested.nodeId as string)).toBe('element');
    expect(placementRole(state, p.owner, p.band)).toBe('section');
    // And as a plain child of the grid, beside the card.
    const inGrid = apply(state, [{ type: 'node.insert', owner: p.owner, parentId: p.grid, definitionId: p.bandDef }]);
    expect(placementRole(inGrid.state, p.owner, inGrid.results[0].nodeId as string)).toBe('element');
  });

  it('reads the shared header’s own tree', () => {
    const p = exhibitors();
    const header: OwnerRef = { kind: 'shell', id: 'header' };
    const top = p.state.site.shell.header.rootIds[0];
    expect(placementRole(p.state, header, top)).toBe('section');
    // The band, a section by choice, inside a section of the header.
    const holder = apply(p.state, [{ type: 'node.insert', owner: header, parentId: null, componentId: 'layout.section' }]);
    const holderId = holder.results[0].nodeId as string;
    const out = apply(holder.state, [{ type: 'node.insert', owner: header, parentId: holderId, slot: 'content', definitionId: p.bandDef }]);
    const inner = out.results[0].nodeId as string;
    expect(findParent(out.state.site.shell.header, inner)?.parentId).toBe(holderId);
    expect(placementRole(out.state, header, inner)).toBe('element');
    expect(placementRole(out.state, header, holderId)).toBe('section');
  });

  it('a component set to insert inside layouts is a component even at the top of the page', () => {
    const p = exhibitors();
    const state = apply(p.state, [{ type: 'component.setInsertAs', definitionId: p.bandDef, insertAs: 'element' }]).state;
    expect(placementRole(state, p.owner, p.band)).toBe('element');
  });

  it('anything placed in a component’s design is a component', () => {
    const p = exhibitors();
    const owner: OwnerRef = { kind: 'component', id: p.bandDef };
    const rootId = p.state.components[p.bandDef].tree!.rootIds[0];
    expect(placementRole(p.state, owner, rootId)).toBe('element');
  });
});

describe('the uneven layout starters come with their empty cells, in one change (#665)', () => {
  /** A blank page with `starter` inserted at its top level, the Grid it made and its cells, and the site's CSS. */
  const inserted = (starter: LayoutStarter) => {
    const blank = createStarterState('blank', 'Plain', false);
    const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
    const ops = insertOps(insertAt(blank, owner, 'element', null)!, { primitive: 'grid', starter }, 'element', 'n_starter');
    const { state } = apply(blank, ops);
    const page = home(state);
    const grid = page.nodes.n_starter as ElementNode;
    const css = generateSiteCss(state);
    /** The declarations a class gets inside one media block, or outside any. */
    const rule = (id: string, media: string | null) => {
      const scope =
        media === null
          ? css.slice(0, css.indexOf('@media'))
          : css.slice(css.indexOf(`@media ${media} {`), css.indexOf('\n}', css.indexOf(`@media ${media} {`)));
      const at = scope.indexOf(`.so-n-${id} {`);
      return at < 0 ? '' : scope.slice(at, scope.indexOf('}', at));
    };
    return { state, ops, page, grid, cells: grid.children.map((id) => page.nodes[id] as ElementNode), rule, css };
  };
  const PHONE = '(max-width: 767.98px)';
  const TABLET_UP = '(min-width: 768px)';
  const DESKTOP = '(min-width: 1024px)';
  const TABLET = '(min-width: 768px) and (max-width: 1023.98px)';

  it('Insert offers each one among the column layouts, after the even ones, and the command menu with them', () => {
    const layouts = BASICS.filter((b) => b.layout).map((b) => b.name);
    expect(layouts).toEqual([
      '2 columns',
      '3 columns',
      '4 columns',
      '5 / 7 split',
      '7 / 5 split',
      '4 / 8 sidebar',
      'Twelve-column grid',
      'Bento grid',
      'Row',
      'Grid'
    ]);
    expect(BASICS.filter((b) => b.starter).map(basicSpec)).toEqual([
      { primitive: 'grid', starter: 'columns-4' },
      { primitive: 'grid', starter: 'split-5-7' },
      { primitive: 'grid', starter: 'split-7-5' },
      { primitive: 'grid', starter: 'sidebar-4-8' },
      { primitive: 'grid', starter: 'grid-12' },
      { primitive: 'grid', starter: 'bento' }
    ]);
  });

  for (const starter of Object.keys(LAYOUT_STARTERS) as LayoutStarter[])
    it(`${starter}: a named Grid in a new Section, holding its empty Stacks, the first selected, in one valid batch`, () => {
      const { state, ops, page, grid, cells } = inserted(starter);
      const layout = LAYOUT_STARTERS[starter];
      expect(ops[0]).toMatchObject({ type: 'node.insert', parentId: null, componentId: 'layout.section' });
      expect(ops[1]).toMatchObject({ type: 'node.insert', newNodeId: 'n_starter', primitive: 'grid' });
      // The spec's own fields never reach the operation.
      expect(ops[1]).not.toHaveProperty('starter');
      expect((page.nodes[page.rootIds[0]] as InstanceNode).slots?.content).toEqual(['n_starter']);
      expect(grid.name).toBe(layout.name);
      expect(cells.map((c) => c.name)).toEqual(
        {
          bento: ['Featured tile', 'Tall tile', 'Tile 3', 'Tile 4'],
          'grid-12': ['Column 1'],
          'split-5-7': ['Column 1', 'Column 2'],
          'split-7-5': ['Column 1', 'Column 2'],
          'sidebar-4-8': ['Sidebar', 'Main'],
          'columns-4': ['Column 1', 'Column 2', 'Column 3', 'Column 4']
        }[starter]
      );
      // Each cell is a Stack inserted into the Grid.
      expect(
        ops.filter((op) => op.type === 'node.insert' && op.parentId === 'n_starter').map((op) => op.type === 'node.insert' && op.primitive)
      ).toEqual(cells.map(() => 'stack'));
      for (const c of cells) expect(c).toMatchObject({ kind: 'element', children: [], styles: { base: { layout: 'stack' } } });
      expect(validateState(state).filter((d) => d.severity === 'error')).toEqual([]);
      expect(insertSelection(ops, 'n_starter')).toBe(grid.children[0]);
    });

  it('bento: three columns on desktop, a featured tile two wide and a tall tile two high filling them, one column on phones and two on tablets', () => {
    const { grid, cells, rule } = inserted('bento');
    expect(grid.styles).toMatchObject({ base: { layout: 'grid', columns: 1 }, tablet: { columns: 2 }, desktop: { columns: 3 } });
    const [featured, tall, third, fourth] = cells;
    expect([featured.styles?.desktop, tall.styles?.desktop, third.styles?.desktop, fourth.styles?.desktop]).toEqual([
      { columnSpan: '2' },
      { rowSpan: '2' },
      undefined,
      undefined
    ]);
    // Spans only on desktop: a phone keeps one column and a tablet two, with no tracks grown to fit a span.
    expect(rule(grid.id, null)).toContain('grid-template-columns: repeat(1, minmax(0, 1fr))');
    expect(rule(grid.id, DESKTOP)).toContain('grid-template-columns: repeat(3, minmax(0, 1fr))');
    expect(rule(featured.id, DESKTOP)).toContain('grid-column-start: var(--_so-full-start, var(--_so-column-line, auto));');
    expect(rule(featured.id, DESKTOP)).toContain(
      'grid-column-end: span max(1, min(2, var(--_so-grid-cap, 999) + 1 - var(--_so-column-from, 1)));'
    );
    expect(rule(tall.id, DESKTOP)).toContain('grid-row: span 2 / span 2');
    for (const media of [null, PHONE, TABLET_UP, TABLET])
      for (const c of cells) expect(rule(c.id, media)).not.toMatch(/grid-(column(-start|-end)?|row):/);
    // Tablets go two to a row, with the spans left to desktop.
    expect(rule(grid.id, TABLET)).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))');
  });

  // Twelve tracks from tablet up, each cell spanning its share, so its edges fall on the site's twelve-column grid (#4898).
  const SPANS: Record<Exclude<LayoutStarter, 'bento'>, number[]> = {
    'grid-12': [12],
    'split-5-7': [5, 7],
    'split-7-5': [7, 5],
    'sidebar-4-8': [4, 8],
    'columns-4': [3, 3, 3, 3]
  };
  for (const [starter, spans] of Object.entries(SPANS) as Array<[LayoutStarter, number[]]>)
    it(`${starter}: twelve even tracks from tablet up with a 24px gutter, its cells spanning ${spans.join(' and ')}, one above another on phones`, () => {
      const { grid, cells, rule, css } = inserted(starter);
      expect(grid.styles).toEqual({
        base: { layout: 'grid', columns: 1, gap: { token: 'space.lg' } },
        tablet: { columns: 12 },
        desktop: { columns: 12 }
      });
      // How it starts, not changes of the author's: a reset goes back to it.
      expect(grid.startStyles).toEqual(grid.styles);
      expect(cells.map((c) => [c.styles?.tablet?.columnSpan, c.styles?.desktop?.columnSpan])).toEqual(
        spans.map((n) => [String(n), String(n)])
      );
      expect(spans.reduce((a, b) => a + b, 0)).toBe(12);
      expect(rule(grid.id, null)).toContain('grid-template-columns: repeat(1, minmax(0, 1fr))');
      for (const media of [TABLET, DESKTOP]) expect(rule(grid.id, media)).toContain('grid-template-columns: repeat(12, minmax(0, 1fr))');
      expect(css).not.toContain('2fr');
      cells.forEach((c, i) => {
        for (const media of [TABLET, DESKTOP]) {
          expect(rule(c.id, media)).toContain(
            `grid-column-end: span max(1, min(${spans[i]}, var(--_so-grid-cap, 999) + 1 - var(--_so-column-from, 1)));`
          );
          // Placed by its span alone, never pinned to a line.
          expect(c.styles?.[media === TABLET ? 'tablet' : 'desktop']).not.toHaveProperty('columnStart');
        }
        // Phones keep the one column: no span there, nor for all sizes.
        for (const media of [null, PHONE]) expect(rule(c.id, media)).not.toMatch(/grid-(column(-start|-end)?|row):/);
      });
    });

  it('5 / 7 split: two Stacks spanning 5 and 7 of a twelve-column grid', () => {
    const { grid, cells } = inserted('split-5-7');
    expect(grid.name).toBe('5 / 7 split');
    expect(cells).toHaveLength(2);
    expect(cells[0].styles).toMatchObject({ base: { layout: 'stack' }, tablet: { columnSpan: '5' }, desktop: { columnSpan: '5' } });
    expect(cells[1].styles).toMatchObject({ base: { layout: 'stack' }, tablet: { columnSpan: '7' }, desktop: { columnSpan: '7' } });
  });

  it('4 / 8 sidebar: the sidebar is pinned below the site header from tablet up, and scrolls with the page on phones', () => {
    const { cells, rule } = inserted('sidebar-4-8');
    const [sidebar, main] = cells;
    expect([main.styles?.tablet, main.styles?.desktop]).toEqual([{ columnSpan: '8' }, { columnSpan: '8' }]);
    expect([sidebar.styles?.tablet?.columnSpan, sidebar.styles?.desktop?.columnSpan]).toEqual(['4', '4']);
    for (const media of [TABLET, DESKTOP]) expect(rule(main.id, media)).not.toContain('sticky');
    expect(sidebar.styles).toMatchObject({ tablet: STICKY_BELOW_HEADER, desktop: STICKY_BELOW_HEADER });
    for (const media of [TABLET, DESKTOP]) {
      expect(rule(sidebar.id, media)).toContain('position: sticky');
      expect(rule(sidebar.id, media)).toContain('top: calc(var(--so-header-offset, 4.5rem) + 1.5rem)');
      expect(rule(sidebar.id, media)).toContain('align-self: start');
    }
    expect(rule(sidebar.id, null)).not.toContain('sticky');
    expect(rule(sidebar.id, PHONE)).toBe('');
  });

  it('inside a selected container, a starter goes into it without a new Section; a starter that is not one inserts a plain Grid', () => {
    const p = exhibitors();
    const at = insertAt(p.state, p.owner, 'element', ref(p.owner, p.intro))!;
    const ops = insertOps(at, { primitive: 'grid', starter: 'bento' }, 'element', 'n_bento');
    expect(ops[0]).toEqual({
      type: 'node.insert',
      newNodeId: 'n_bento',
      owner: p.owner,
      parentId: p.intro,
      slot: 'content',
      index: undefined,
      primitive: 'grid',
      startStyles: { tablet: { columns: 2 }, desktop: { columns: 3 } }
    });
    const page = home(apply(p.state, ops).state);
    const bento = page.nodes.n_bento as ElementNode;
    expect(bento.name).toBe('Bento grid');
    expect(bento.children.map((id) => page.nodes[id].kind === 'element' && page.nodes[id].name)).toEqual([
      'Featured tile',
      'Tall tile',
      'Tile 3',
      'Tile 4'
    ]);
    // Its tiles start with their spans, as no change (#4172).
    const [featured, tall] = bento.children.map((id) => page.nodes[id]);
    expect(featured.styles?.desktop).toEqual({ columnSpan: '2' });
    expect(tall.styles?.desktop).toEqual({ rowSpan: '2' });
    for (const id of [bento.id, ...bento.children]) expect(page.nodes[id].startStyles).toEqual(page.nodes[id].styles);
    expect(insertSelection(ops, 'n_bento')).toBe(bento.children[0]);
    expect(insertOps(at, { primitive: 'grid', starter: 'toString' as LayoutStarter }, 'element')).toEqual([
      { type: 'node.insert', owner: p.owner, parentId: p.intro, slot: 'content', index: undefined, primitive: 'grid' }
    ]);
    // A starter on something that is no Grid is no layout.
    expect(insertOps(at, { primitive: 'stack', starter: 'bento' }, 'element')).toEqual([
      { type: 'node.insert', owner: p.owner, parentId: p.intro, slot: 'content', index: undefined, primitive: 'stack' }
    ]);
  });
});

describe('the theme’s blocks go inside a layout (#664)', () => {
  const BLOCKS = ['block.feature', 'block.stat', 'block.testimonial', 'block.callout', 'block.signup', 'block.video'];

  /** The exhibitors page with two empty columns in its intro Section, and the first column's ID. */
  function columns() {
    const p = exhibitors();
    const at = insertAt(p.state, p.owner, 'element', ref(p.owner, p.intro))!;
    const ops = insertOps(at, { primitive: 'grid', columns: 2 }, 'element', 'n_columns');
    const state = apply(p.state, ops).state;
    return { ...p, state, column: (home(state).nodes.n_columns as ElementNode).children[0] };
  }

  it('reads a block as an element before and after it is installed; a theme section stays a section', () => {
    const p = exhibitors();
    for (const componentId of BLOCKS) {
      expect(Object.values(p.state.components).some((d) => d.componentId === componentId)).toBe(false);
      expect(insertRole(p.state, { componentId })).toBe('element');
      expect(catalogueRole(p.state, componentId)).toBe('element');
    }
    expect(insertRole(p.state, { componentId: 'features.grid' })).toBe('section');
    expect(insertRole(p.state, { componentId: 'contact.form' })).toBe('section');
    // A component the theme does not have has nothing to go on.
    expect(insertRole(p.state, { componentId: 'no.such' })).toBe('section');
    const { state } = apply(p.state, [
      { type: 'node.insert', owner: p.owner, parentId: p.intro, slot: 'content', componentId: 'block.stat' }
    ]);
    expect(state.components['foundation.block.stat'].insertAs).toBe('element');
    expect(insertRole(state, { componentId: 'block.stat' })).toBe('element');
    expect(definitionRole(state, 'foundation.block.stat')).toBe('element');
  });

  it('goes into a selected column, installing the theme’s block, and leaves the page’s sections as they were', () => {
    const c = columns();
    const spec = { componentId: 'block.feature' };
    const role = insertRole(c.state, spec);
    const at = insertAt(c.state, c.owner, role, ref(c.owner, c.column))!;
    expect(at).toEqual({ owner: c.owner, parentId: c.column });
    const ops = insertOps(at, spec, role, 'n_feature');
    expect(ops).toEqual([
      {
        type: 'node.insert',
        newNodeId: 'n_feature',
        owner: c.owner,
        parentId: c.column,
        slot: undefined,
        index: undefined,
        componentId: 'block.feature'
      }
    ]);
    const before = [...home(c.state).rootIds];
    const { state } = apply(c.state, ops);
    expect(home(state).rootIds).toEqual(before);
    expect((home(state).nodes[c.column] as ElementNode).children).toEqual(['n_feature']);
    expect(home(state).nodes.n_feature).toMatchObject({ kind: 'instance', definitionId: 'foundation.block.feature' });
    expect(elementWhere(state, insertAt(state, c.owner, role, ref(c.owner, 'n_feature')))).toMatchObject({
      lead: 'after',
      within: 'Column 1'
    });
    expect(validateState(state).filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('beside a selected block goes after it in its column, never inside it', () => {
    const c = columns();
    const state = apply(c.state, [
      { type: 'node.insert', newNodeId: 'n_stat', owner: c.owner, parentId: c.column, componentId: 'block.stat' }
    ]).state;
    expect(insertAt(state, c.owner, 'element', ref(c.owner, 'n_stat'))).toEqual({
      owner: c.owner,
      parentId: c.column,
      slot: undefined,
      index: 1
    });
  });

  it('goes into a Section’s content slot, and on a page with no section into a new Section of its own', () => {
    const p = exhibitors();
    const at = insertAt(p.state, p.owner, 'element', ref(p.owner, p.intro))!;
    expect(at).toEqual({ owner: p.owner, parentId: p.intro, slot: 'content' });
    const inSlot = apply(p.state, insertOps(at, { componentId: 'block.testimonial' }, 'element', 'n_quote')).state;
    expect((home(inSlot).nodes[p.intro] as InstanceNode).slots?.content).toEqual(['n_quote']);

    let blank = createStarterState('blank', 'Plain', false);
    const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
    const role = insertRole(blank, { componentId: 'block.callout' });
    const where = insertAt(blank, owner, role, null)!;
    expect(where.parentId).toBeNull();
    const ops = insertOps(where, { componentId: 'block.callout' }, role, 'n_callout');
    expect(ops.map((op) => (op.type === 'node.insert' ? [op.componentId, op.slot] : op.type))).toEqual([
      ['layout.section', undefined],
      ['block.callout', 'content']
    ]);
    blank = apply(blank, ops).state;
    const section = home(blank).nodes[home(blank).rootIds[0]] as InstanceNode;
    expect(section.slots?.content).toEqual(['n_callout']);
  });

  it('exports as plain Svelte styled from the site’s tokens, with no section shell around it', () => {
    const c = columns();
    const state = apply(
      c.state,
      BLOCKS.map((componentId): EditOperation => ({ type: 'node.insert', owner: c.owner, parentId: c.column, componentId }))
    ).state;
    const files = generateProject(state);
    // Each block is the theme's own Svelte, exported as it ships.
    for (const componentId of BLOCKS) {
      const file = files.get(`src/lib/siteorigin/generated/foundation-${componentId.replace('.', '-')}.svelte`);
      expect(file, componentId).toBe(getTheme('foundation').components.find((d) => d.componentId === componentId)!.source);
      expect(file, componentId).not.toContain('<section');
    }
    const feature = files.get('src/lib/siteorigin/generated/foundation-block-feature.svelte')!;
    const style = feature.slice(feature.indexOf('<style'));
    const root = style.slice(style.indexOf('.feature {'), style.indexOf('}', style.indexOf('.feature {')));
    expect(root).toContain('var(--so-color-surface)');
    expect(root).toContain('var(--so-radius-lg)');
    expect(style).not.toMatch(/padding-block: var\(--so-space-section\)|max-width: var\(--so-container/);
    // The code blocks keep their own markup and styles: the compact video's player, and the signup card's form.
    expect(files.get('src/lib/siteorigin/generated/foundation-block-video.svelte')).toContain(
      "import VideoPlayer from '../runtime/VideoPlayer.svelte';"
    );
    const signup = files.get('src/lib/siteorigin/generated/foundation-block-signup.svelte')!;
    expect(signup).toContain("<div class={['so-form', `so-form--tone-${variant_tone}`");
    expect(signup).toContain('padding: var(--so-space-lg);');
  });
});

describe('an element inserted with a repeat selected goes inside the loop (#3117)', () => {
  /** A page whose Container holds a heading and a loop over a collection's entries, made as the editor makes them. */
  function looped() {
    let state = apply(createStarterState('blank', 'Homes', false), [
      {
        type: 'collection.create',
        collectionId: 'homes',
        name: 'Homes',
        kind: 'structured',
        route: '/homes/',
        fields: { price: { type: 'number', label: 'Price' } }
      } as EditOperation
    ]).state;
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    let out = apply(state, [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }]);
    const box = out.results[0].nodeId as string;
    out = apply(out.state, [
      { type: 'node.insert', owner, parentId: box, primitive: 'heading', text: 'Homes' },
      { type: 'node.insert', owner, parentId: box, primitive: 'repeat', query: { collectionId: 'homes' } }
    ]);
    const loop = out.results[1].nodeId as string;
    out = apply(out.state, [{ type: 'node.insert', owner, parentId: loop, primitive: 'paragraph', text: 'A home' }]);
    state = out.state;
    return { state, owner, box, loop, item: out.results[0].nodeId as string };
  }
  const errors = (st: ProjectState) => validateState(st).filter((d) => d.severity === 'error');

  it('a selected repeat takes the element at the end of what each item shows, not beside the loop', () => {
    const p = looped();
    expect(errors(p.state)).toEqual([]);
    expect(placeFor(p.state, p.owner, 'element', ref(p.owner, p.loop))).toEqual({ owner: p.owner, parentId: p.loop });
    const at = insertAt(p.state, p.owner, 'element', ref(p.owner, p.loop))!;
    expect(at).toEqual({ owner: p.owner, parentId: p.loop });
    expect(elementWhere(p.state, at)).toMatchObject({ lead: 'inside', target: nodeLabel(p.state, p.owner, p.loop) });
    const out = apply(p.state, insertOps(at, { primitive: 'heading', text: 'Price' }, 'element'));
    expect(home(out.state).nodes[p.loop]).toMatchObject({ kind: 'repeat', children: [p.item, out.results.at(-1)!.nodeId] });
    expect(errors(out.state)).toEqual([]);
    // A repeated item selected still takes the new element beside it, inside the loop.
    expect(insertAt(p.state, p.owner, 'element', ref(p.owner, p.item))).toEqual({
      owner: p.owner,
      parentId: p.loop,
      slot: undefined,
      index: 1
    });
    // A section still goes among the page's sections.
    expect(insertAt(p.state, p.owner, 'section', ref(p.owner, p.loop))).toEqual({ owner: p.owner, parentId: null, index: 1 });
  });

  it('a list goes just after a selected repeat instead, since one list cannot hold another', () => {
    const p = looped();
    const at = insertAt(p.state, p.owner, 'element', ref(p.owner, p.loop));
    const spec = { primitive: 'stack' as const, loop: 'homes' };
    const beside = specPlace(p.state, at, spec)!;
    expect(beside).toEqual({ owner: p.owner, parentId: p.box, slot: undefined, index: 2 });
    const out = apply(p.state, insertOps(beside, spec, 'element'));
    expect((home(out.state).nodes[p.box] as ElementNode).children).toEqual([expect.any(String), p.loop, out.results[0].nodeId]);
    expect(errors(out.state)).toEqual([]);
    // Put into the loop itself, the engine refuses it: what the move beside it avoids.
    expect(() => apply(p.state, insertOps(at!, spec, 'element'))).toThrow(/another list/);
    // Anything else, and anywhere else, keeps its place.
    expect(specPlace(p.state, at, { primitive: 'heading' })).toBe(at);
    const inBox = insertAt(p.state, p.owner, 'element', ref(p.owner, p.box));
    expect(specPlace(p.state, inBox, spec)).toBe(inBox);
  });
});

describe('a block inserted with a span or paragraph container selected goes beside it, never inside (#4135)', () => {
  /** A page whose Section holds a Stack with a Badge (a span container) in it, made as Insert makes them. */
  function badged() {
    let state = createStarterState('blank', 'Badges', false);
    const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
    let out = apply(state, [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }]);
    const section = out.results[0].nodeId as string;
    out = apply(out.state, [{ type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'stack' }]);
    const stack = out.results[0].nodeId as string;
    out = apply(out.state, [
      { type: 'node.insert', owner, parentId: stack, primitive: 'heading', text: 'Offers' },
      { type: 'node.insert', owner, parentId: stack, primitive: 'badge' }
    ]);
    const [heading, badge] = out.results.map((r) => r.nodeId as string);
    state = out.state;
    const label = (home(state).nodes[badge] as ElementNode).children[0];
    return { state, owner, section, stack, heading, badge, label };
  }
  const errors = (st: ProjectState) => validateState(st).filter((d) => d.severity === 'error');
  /** Where a click on `spec`'s tile puts it, with `nodeId` selected (see insertPlan). */
  const clicked = (st: ProjectState, owner: OwnerRef, nodeId: string | null, spec: InsertSpec) =>
    specPlace(st, insertAt(st, owner, insertRole(st, spec), nodeId ? ref(owner, nodeId) : null, spec.definitionId), spec);
  const BLOCKS: InsertSpec[] = [
    { primitive: 'grid', columns: 2 },
    { primitive: 'image' },
    { primitive: 'stack' },
    { primitive: 'figure' },
    { primitive: 'divider' },
    { primitive: 'richtext', text: '- One' },
    { componentId: 'block.feature' }
  ];
  const INLINE: InsertSpec[] = [
    { primitive: 'heading' },
    { primitive: 'paragraph' },
    { primitive: 'button' },
    { primitive: 'icon' },
    { primitive: 'badge' }
  ];

  it('puts a block just after a selected Badge, in its own list, and it lands with no problem', () => {
    const p = badged();
    expect(errors(p.state)).toEqual([]);
    const beside = { owner: p.owner, parentId: p.stack, slot: undefined, index: 2 };
    for (const spec of BLOCKS) {
      const at = clicked(p.state, p.owner, p.badge, spec);
      expect(at, JSON.stringify(spec)).toEqual(beside);
      expect(placeRefusal(p.state, at, spec)).toBeNull();
      expect(elementWhere(p.state, at)).toMatchObject({ lead: 'after', target: nodeLabel(p.state, p.owner, p.badge) });
      const out = apply(p.state, insertOps(at!, spec, 'element'));
      expect(errors(out.state), JSON.stringify(spec)).toEqual([]);
      expect((home(out.state).nodes[p.stack] as ElementNode).children.indexOf(p.badge)).toBe(1);
    }
    // With the Badge's own label selected, the same: beside the Badge, not beside its label.
    expect(clicked(p.state, p.owner, p.label, { primitive: 'image' })).toEqual(beside);
  });

  it('still puts text, a button, an icon and another badge inside the Badge', () => {
    const p = badged();
    for (const spec of INLINE) {
      const at = clicked(p.state, p.owner, p.badge, spec);
      expect(at, JSON.stringify(spec)).toEqual({ owner: p.owner, parentId: p.badge });
      expect(placeRefusal(p.state, at, spec)).toBeNull();
      const out = apply(p.state, insertOps(at!, spec, 'element'));
      expect(errors(out.state), JSON.stringify(spec)).toEqual([]);
      expect((home(out.state).nodes[p.badge] as ElementNode).children).toHaveLength(2);
    }
    // A component of the project's own made from a Badge is inline too, so it goes inside; one made from a Stack does not.
    const made = apply(p.state, [{ type: 'component.createFromNode', owner: p.owner, nodeId: p.badge, name: 'Pill' }]);
    const pill = made.results[0].definitionId as string;
    expect(specInline(made.state, { definitionId: pill })).toBe(true);
    expect(specInline(made.state, { componentId: 'block.feature' })).toBe(false);
    const again = apply(made.state, [{ type: 'node.insert', owner: p.owner, parentId: p.stack, primitive: 'badge' }]);
    const second = again.results[0].nodeId as string;
    expect(clicked(again.state, p.owner, second, { definitionId: pill })).toEqual({ owner: p.owner, parentId: second });
    expect(errors(apply(again.state, insertOps({ owner: p.owner, parentId: second }, { definitionId: pill }, 'element')).state)).toEqual(
      []
    );
  });

  it('goes beside the outermost paragraph container around a selected Badge, before a figure’s caption', () => {
    const p = badged();
    // The Stack made a paragraph container, holding inline text and the Badge, with a Container after it.
    const para = apply(p.state, [
      { type: 'node.insert', owner: p.owner, parentId: p.section, slot: 'content', primitive: 'container' },
      { type: 'node.setContent', owner: p.owner, nodeId: p.heading, field: 'tag', value: 'strong' },
      { type: 'node.setContent', owner: p.owner, nodeId: p.stack, field: 'tag', value: 'p' }
    ]);
    expect(errors(para.state)).toEqual([]);
    const after = { owner: p.owner, parentId: p.section, slot: 'content', index: 1 };
    expect(clicked(para.state, p.owner, p.badge, { primitive: 'image' })).toEqual(after);
    expect(clicked(para.state, p.owner, p.label, { primitive: 'grid', columns: 2 })).toEqual(after);
    expect(clicked(para.state, p.owner, p.stack, { primitive: 'grid', columns: 2 })).toEqual(after);
    // Inline content still goes in.
    expect(clicked(para.state, p.owner, p.stack, { primitive: 'button' })).toEqual({ owner: p.owner, parentId: p.stack });
    // A Badge in a figure goes before the figure's caption, and a block beside it stays before the caption too.
    const fig = apply(p.state, [{ type: 'node.insert', owner: p.owner, parentId: p.stack, primitive: 'figure' }]);
    const figure = fig.results[0].nodeId as string;
    const inFig = apply(
      fig.state,
      insertOps(insertAt(fig.state, p.owner, 'element', ref(p.owner, figure))!, { primitive: 'badge' }, 'element')
    );
    const figBadge = inFig.results[0].nodeId as string;
    const kids = (home(inFig.state).nodes[figure] as ElementNode).children;
    expect(kids.indexOf(figBadge)).toBe(kids.length - 2);
    const at = clicked(inFig.state, p.owner, figBadge, { primitive: 'image' })!;
    expect(at).toEqual({ owner: p.owner, parentId: figure, slot: undefined, index: kids.length - 1 });
    expect(errors(apply(inFig.state, insertOps(at, { primitive: 'image' }, 'element')).state)).toEqual([]);
  });

  it('says up front why a block can’t go into a design whose root is a span container, where there is no beside', () => {
    const p = badged();
    const made = apply(p.state, [{ type: 'component.createFromNode', owner: p.owner, nodeId: p.badge, name: 'Pill' }]);
    const design: OwnerRef = { kind: 'component', id: made.results[0].definitionId as string };
    const root = made.state.components[design.id].tree!.rootIds[0];
    for (const spec of BLOCKS) {
      const at = clicked(made.state, design, null, spec);
      expect(at, JSON.stringify(spec)).toEqual({ owner: design, parentId: root });
      expect(placeRefusal(made.state, at, spec)).toBe(
        'It would be inside a span container, which holds only inline text, buttons, links and icons.'
      );
    }
    // Even with its label selected: nothing goes beside the design's one root.
    expect(
      clicked(made.state, design, (made.state.components[design.id].tree!.nodes[root] as ElementNode).children[0], { primitive: 'image' })
    ).toMatchObject({
      owner: design,
      parentId: root
    });
    for (const spec of INLINE) expect(placeRefusal(made.state, clicked(made.state, design, null, spec), spec)).toBeNull();
    // A saved component, whose design isn't known until it is imported, is a block there too.
    expect(placeRefusal(made.state, { owner: design, parentId: root }, {})).toMatch(/inside a span container/);
    expect(specPlace(p.state, { owner: p.owner, parentId: p.badge }, {})).toEqual({
      owner: p.owner,
      parentId: p.stack,
      slot: undefined,
      index: 2
    });
  });

  it('keeps the slot of the list it climbs into, and says a paragraph container by name', () => {
    const p = badged();
    // A Badge right in the Section's Content: a block goes after it, still in that slot.
    const out = apply(p.state, [{ type: 'node.insert', owner: p.owner, parentId: p.section, slot: 'content', primitive: 'badge' }]);
    const direct = out.results[0].nodeId as string;
    expect(clicked(out.state, p.owner, direct, { primitive: 'image' })).toEqual({
      owner: p.owner,
      parentId: p.section,
      slot: 'content',
      index: 2
    });
    // A design whose root is a paragraph container refuses a block in its own words.
    const box = apply(p.state, [{ type: 'node.insert', owner: p.owner, parentId: p.stack, primitive: 'container' }]);
    const boxId = box.results[0].nodeId as string;
    const para = apply(box.state, [
      { type: 'node.insert', owner: p.owner, parentId: boxId, primitive: 'button' },
      { type: 'node.setContent', owner: p.owner, nodeId: boxId, field: 'tag', value: 'p' }
    ]);
    const made = apply(para.state, [{ type: 'component.createFromNode', owner: p.owner, nodeId: boxId, name: 'Line' }]);
    const design: OwnerRef = { kind: 'component', id: made.results[0].definitionId as string };
    const at = clicked(made.state, design, null, { primitive: 'image' });
    expect(placeRefusal(made.state, at, { primitive: 'image' })).toBe(
      'It would be inside a paragraph container, which holds only inline text, buttons, links and icons.'
    );
  });

  it('a collection list goes beside the Badge too', () => {
    const p = badged();
    const withList = apply(p.state, [
      {
        type: 'collection.create',
        collectionId: 'news',
        name: 'News',
        kind: 'structured',
        route: '/news/',
        fields: {}
      } as EditOperation
    ]);
    const spec: InsertSpec = { primitive: 'stack', loop: 'news' };
    const at = clicked(withList.state, p.owner, p.badge, spec)!;
    expect(at).toEqual({ owner: p.owner, parentId: p.stack, slot: undefined, index: 2 });
    expect(errors(apply(withList.state, insertOps(at, spec, 'element')).state)).toEqual([]);
    // A Badge in a Stack inside a list: another list goes after that list, never anywhere inside it.
    const looped = apply(withList.state, [
      {
        type: 'node.insert',
        newNodeId: 'n_loop4135',
        owner: p.owner,
        parentId: p.stack,
        primitive: 'repeat',
        query: { collectionId: 'news' }
      },
      { type: 'node.insert', newNodeId: 'n_item4135', owner: p.owner, parentId: 'n_loop4135', primitive: 'stack' },
      { type: 'node.insert', newNodeId: 'n_pill4135', owner: p.owner, parentId: 'n_item4135', primitive: 'badge' }
    ]);
    expect(errors(looped.state)).toEqual([]);
    const outside = clicked(looped.state, p.owner, 'n_pill4135', spec)!;
    expect(outside).toEqual({ owner: p.owner, parentId: p.stack, slot: undefined, index: 3 });
    expect(errors(apply(looped.state, insertOps(outside, spec, 'element')).state)).toEqual([]);
    // Anything else still goes beside the Badge, inside the list's item.
    expect(clicked(looped.state, p.owner, 'n_pill4135', { primitive: 'image' })).toEqual({
      owner: p.owner,
      parentId: 'n_item4135',
      slot: undefined,
      index: 1
    });
  });

  it('a refusal that does happen names the layout once, not once for each column inside it', () => {
    const p = badged();
    const spec: InsertSpec = { primitive: 'grid', columns: 2 };
    // Put inside the Badge anyway (as a drop or the assistant can ask), the change is refused.
    const out = apply(p.state, insertOps({ owner: p.owner, parentId: p.badge }, spec, 'element'));
    const saving = (st: ProjectState) => validateState(st, { sectionLinks: false }).filter(blocksSaving);
    const introduced = introducedDiagnostics(saving(p.state), saving(out.state));
    expect(introduced.map((d) => d.site?.split('|')[1])).toEqual(['in-span', 'in-span', 'in-span']);
    expect(refusalText(out.state, introduced)).toBe(
      'Home: “Columns” can’t go inside a span container, which holds only inline text, buttons, links and icons.'
    );
    // Two blocks side by side are each named.
    const two = apply(p.state, [
      { type: 'node.insert', owner: p.owner, parentId: p.badge, primitive: 'image' },
      { type: 'node.insert', owner: p.owner, parentId: p.badge, primitive: 'divider' }
    ]);
    const both = introducedDiagnostics(saving(p.state), saving(two.state));
    expect(both.filter((d) => d.code === 'TAG_NESTING')).toHaveLength(2);
    expect(refusalText(two.state, both)).toBe(both.map((d) => d.message).join(' '));
    // A block inside a span container of its own inside the layout is named too: it stays wrong wherever the layout goes.
    const nested = apply(p.state, [
      { type: 'node.insert', newNodeId: 'n_box4135', owner: p.owner, parentId: p.badge, primitive: 'stack' },
      { type: 'node.insert', newNodeId: 'n_tag4135', owner: p.owner, parentId: 'n_box4135', primitive: 'badge' },
      { type: 'node.insert', newNodeId: 'n_img4135', owner: p.owner, parentId: 'n_tag4135', primitive: 'image' }
    ]);
    const deep = introducedDiagnostics(saving(p.state), saving(nested.state)).filter((d) => d.code === 'TAG_NESTING');
    expect(deep.map((d) => d.nodeId)).toEqual(['n_box4135', 'n_img4135']);
    expect(refusalText(nested.state, deep)).toBe(deep.map((d) => d.message).join(' '));
    // A drop on the canvas says it the same way.
    expect(dropRefusal(p.state, insertOps({ owner: p.owner, parentId: p.badge }, spec, 'element'), () => saving(p.state))).toBe(
      'Home: “Columns” can’t go inside a span container, which holds only inline text, buttons, links and icons.'
    );
  });
});

describe('the Card starts as a padded box holding a heading, its text and a button, in one change (#4898)', () => {
  const inserted = () => {
    const blank = createStarterState('blank', 'Plain', false);
    const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
    const spec = basicSpec(BASICS.find((b) => b.id === 'card')!);
    const ops = insertOps(insertAt(blank, owner, 'element', null)!, spec, 'element', 'n_card');
    const { state } = apply(blank, ops);
    return { state, ops, page: home(state), spec };
  };

  it('is a named Stack on the site surface, with the border, corners and padding of the theme, selected whole', () => {
    const { state, ops, page, spec } = inserted();
    expect(spec).toEqual({ primitive: 'stack', preset: 'card' });
    expect(ops[1]).toMatchObject({ type: 'node.insert', newNodeId: 'n_card', primitive: 'stack' });
    expect(ops[1]).not.toHaveProperty('preset');
    const card = page.nodes.n_card as ElementNode;
    expect(card.name).toBe('Card');
    expect(card.styles?.base).toEqual({
      layout: 'stack',
      gap: { token: 'space.md' },
      paddingBlock: { token: 'space.lg' },
      paddingInline: { token: 'space.lg' },
      radius: { token: 'radius.md' },
      background: { token: 'color.surface' },
      border: { token: 'border.default' }
    });
    expect(card.startStyles).toEqual(card.styles);
    const kids = card.children.map((id) => page.nodes[id]);
    expect(kids.map((k) => [k.kind, 'tag' in k ? k.tag : undefined])).toEqual([
      ['text', 'h3'],
      ['text', 'p'],
      ['link', undefined]
    ]);
    expect(kids[0].styles?.base).toEqual({ textStyle: { token: 'text.h3' } });
    expect(kids[2]).toMatchObject({ kind: 'link', appearance: 'primary' });
    expect(validateState(state).filter((d) => d.severity === 'error')).toEqual([]);
    expect(insertSelection(ops, 'n_card')).toBe('n_card');
  });
});
