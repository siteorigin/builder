import { describe, expect, it, vi } from 'vitest';
import type { ComponentDefinition, ElementRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { installComponent, makeInstance } from '@engine/install';
import { generateComponentPreview } from '@generator/preview';
import { PREVIEW_MODULE } from '@shared/component-preview';
import {
  descOf,
  listPropFor,
  needsStudio,
  refExists,
  studioRef,
  studioCtx,
  studioDescOf,
  studioDesignCtx,
  studioPick,
  designCtx,
  type BridgeDesc
} from '@shared/model';
import {
  NEW_STUDIO,
  STUDIO_SETTLE_MS,
  StudioLoads,
  placementOption,
  swapHold,
  studioChoices,
  studioContent,
  studioContentChoice,
  studioContentValue,
  studioPlacements,
  studioPropBase,
  studioPropFits,
  studioProps,
  studioPropSchemas,
  studioSpec,
  studioStates,
  studioVariants
} from '@shared/studio';
import { catalogueComponent } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { mediaBlock, servicesGrid } from './fixtures/component-studio-designs';
import { addEntryList, addPosts } from './fixtures/entry-list-design';

const starter = () => createStarterState('blank', 'Studio Test', false);
const own = (id: string) => ({ kind: 'component' as const, id });

/** Adds a design to the project, as installing it would, and returns its ID. */
const add = (state: ProjectState, def: ComponentDefinition) => {
  state.components[def.id] = def;
  return def.id;
};

/**
 * A theme's managed design (a services grid) in a blank project, unplaced, and its own nodes. Foundation's sections
 * are code, which the studio previews whole; the studio picks the nodes only a design built as a tree has.
 */
function design() {
  const state = starter();
  const id = add(state, servicesGrid());
  const def = state.components[id];
  return { state, id, def, nodes: Object.values(def.tree!.nodes) };
}

/** A design with another managed component placed inside it, as the last child of its root element. */
function nestingDesign(): { state: ProjectState; id: string; nested: string } {
  const state = starter();
  const id = add(state, servicesGrid());
  const inner = state.components[add(state, mediaBlock())];
  const def = state.components[id];
  const root = def.tree!.nodes[def.tree!.rootIds[0]];
  if (root.kind !== 'element' || inner.kind !== 'managed' || !inner.tree) throw new Error('Unexpected fixture');
  const node = makeInstance(inner);
  def.tree!.nodes[node.id] = node;
  root.children.push(node.id);
  return { state, id, nested: node.id };
}

describe('Component Studio: the design in the isolated preview', () => {
  it('renders the design under the context the studio maps', () => {
    const { state, id, def } = design();
    const out = generateComponentPreview(state, { definitionId: id });
    if ('error' in out) throw new Error(out.error);
    // The preview passes the design's context to its one instance; the design's own nodes carry it.
    expect(studioCtx(id)).toBe(`preview:${id}|preview`);
    expect(out.files.get(PREVIEW_MODULE)).toContain(`__so={${JSON.stringify(`preview:${id}|preview`)}}`);
    expect(studioDescOf(state, id, { owner: own(id), instancePath: [], nodeId: def.tree!.rootIds[0] })).toEqual({
      ctx: studioCtx(id),
      node: def.tree!.rootIds[0],
      items: ''
    });
  });

  it('picks the design’s own nodes and gives back the same reference for each', () => {
    const { state, id, def, nodes } = design();
    for (const n of nodes) {
      const ref: ElementRef = { owner: own(id), instancePath: [], nodeId: n.id };
      const desc = studioDescOf(state, id, ref)!;
      // The bridge reports the chain innermost first: what is not the design's (a page's markup) is passed over.
      const picked = studioPick(state, id, [{ ctx: `page:${state.site.homePageId}`, node: n.id, items: '' }, desc]);
      // A component placed in the design is picked whole, by its own root: the same node of the design.
      expect(picked?.nodeId).toBe(n.id);
      expect(picked?.owner).toEqual(own(id));
      expect(picked?.instancePath).toEqual([]);
      const part = Object.entries(def.parts).find(([, p]) => p.nodeId === n.id)?.[0];
      expect(picked?.partId).toBe(part);
    }
  });

  it('keeps an item of the design’s own list, and lets go of one only the sample content has', () => {
    const { state, id, def, nodes } = design();
    const repeated = nodes.find((n) => listPropFor(def, n.id));
    expect(repeated).toBeDefined();
    const list = def.properties[listPropFor(def, repeated!.id)!];
    const itemId = (list.default as Array<{ id: string }>)[0].id;
    const desc = studioDescOf(state, id, { owner: own(id), instancePath: [], nodeId: repeated!.id, itemPath: [itemId] })!;
    expect(desc.items).toBe(descOf(state, { owner: own(id), instancePath: [], nodeId: repeated!.id, itemPath: [itemId] }).items);
    const kept = studioPick(state, id, [desc])!;
    expect(kept.itemPath).toEqual([itemId]);
    expect(refExists(state, kept)).toBe(true);
    const sample = studioPick(state, id, [{ ...desc, items: `${itemId}-sample-3` }])!;
    expect(sample.itemPath).toBeUndefined();
    expect(sample.nodeId).toBe(repeated!.id);
    // One a placement names is the placement's: the preview never shows it, even though the project has it.
    const placed = makeInstance(def);
    const placedId = (placed.props[listPropFor(def, repeated!.id)!] as Array<{ id: string }>)[0].id;
    state.pages[state.site.homePageId].nodes[placed.id] = placed;
    state.pages[state.site.homePageId].rootIds.push(placed.id);
    const elsewhere: ElementRef = { owner: own(id), instancePath: [], nodeId: repeated!.id, itemPath: [placedId] };
    expect(refExists(state, elsewhere)).toBe(true);
    expect(studioPick(state, id, [studioDescOf(state, id, elsewhere)!])!.itemPath).toBeUndefined();
    expect(studioRef(state, id, elsewhere).itemPath).toBeUndefined();
    expect(studioRef(state, id, kept)).toBe(kept);
    // An item inside another list's item may sit in an item only a sample has: let go, so it is outlined in every item.
    expect(studioRef(state, id, { ...kept, itemPath: [`${itemId}-sample-3`, itemId] }).itemPath).toBeUndefined();
  });

  it('picks a component inside the design whole, from anything inside it, and outlines its parts through it', () => {
    const { state, id, nested } = nestingDesign();
    const inner = state.components[(state.components[id].tree!.nodes[nested] as { definitionId: string }).definitionId];
    const deep = Object.keys(inner.tree!.nodes).find((k) => k !== inner.tree!.rootIds[0]) ?? inner.tree!.rootIds[0];
    const chain: BridgeDesc[] = [{ ctx: `${studioCtx(id)}|${nested}`, node: deep, items: '' }];
    expect(studioPick(state, id, chain)).toMatchObject({ owner: own(id), instancePath: [], nodeId: nested });
    // A part of it chosen in Layers is found inside the nested component's own markup.
    const part: ElementRef = { owner: own(id), instancePath: [nested], nodeId: deep };
    expect(studioDescOf(state, id, part)).toEqual({ ctx: `${studioCtx(id)}|${nested}`, node: deep, items: '' });
    expect(studioDesignCtx(state, id, part)).toBe(designCtx(state, part).replace(`component:${id}`, studioCtx(id)));
  });

  it('picks the innermost of the design’s own nodes the bridge reports', () => {
    const { state, id, def, nodes } = design();
    const root = def.tree!.rootIds[0];
    const inner = nodes.find((n) => n.id !== root && !listPropFor(def, n.id))!;
    const chain = [inner.id, root].map((nodeId) => studioDescOf(state, id, { owner: own(id), instancePath: [], nodeId })!);
    expect(studioPick(state, id, chain)?.nodeId).toBe(inner.id);
  });

  it('ignores the page, other components and the code wrapper', () => {
    const { state, id, def } = design();
    const root = def.tree!.rootIds[0];
    expect(studioPick(state, id, [{ ctx: `page:${state.site.homePageId}`, node: root, items: '' }])).toBeNull();
    expect(studioPick(state, id, [{ ctx: 'preview:other|preview', node: root, items: '' }])).toBeNull();
    expect(studioPick(state, id, [{ ctx: `${studioCtx(id)}x`, node: root, items: '' }])).toBeNull();
    expect(studioPick(state, id, [{ ctx: `preview:${id}`, node: 'preview', items: '', code: true }])).toBeNull();
    expect(studioPick(state, id, [{ ctx: studioCtx(id), node: 'gone', items: '' }])).toBeNull();
    // Only the edited component's own references are shown.
    expect(studioDescOf(state, id, { owner: { kind: 'page', id: state.site.homePageId }, instancePath: [], nodeId: root })).toBeNull();
    expect(studioDescOf(state, 'other', { owner: own(id), instancePath: [], nodeId: root })).toBeNull();
  });
});

describe('Component Studio: when editing everywhere needs it', () => {
  it('shows a component the page no longer places on its own, and leaves one placed there on the page', () => {
    const { state, id } = design();
    // The project's own copy, as Edit everywhere makes one.
    state.components[id] = { ...state.components[id], owner: 'project' };
    const theme = state.components[installComponent(state, 'content.media')];
    const home = state.site.homePageId;
    const placed = makeInstance(state.components[id]);
    const page = state.pages[home];
    expect(needsStudio(state, { definitionId: id, returnPageId: home }, home)).toBe(true);
    page.nodes[placed.id] = placed;
    page.rootIds.push(placed.id);
    expect(needsStudio(state, { definitionId: id, returnPageId: home }, home)).toBe(false);
    // Another page, which does not place it, while Home still does.
    const other = { ...page, id: 'other', route: '/other/', title: 'Other', nodes: {}, rootIds: [] };
    state.pages.other = other;
    expect(needsStudio(state, { definitionId: id, returnPageId: home }, 'other')).toBe(true);
    // Already in the studio, not editing, no page, or a theme's original: nothing to do.
    expect(needsStudio(state, { definitionId: id, returnPageId: home, studio: NEW_STUDIO }, home)).toBe(false);
    expect(needsStudio(state, null, home)).toBe(false);
    expect(needsStudio(state, { definitionId: id, returnPageId: home }, null)).toBe(true);
    expect(theme.owner).toBe('theme');
    expect(needsStudio(state, { definitionId: theme.id, returnPageId: home }, home)).toBe(false);
  });
});

describe('Component Studio: what it shows', () => {
  it('shows the chosen option on each axis, the look being styled on its own, and the default for one gone', () => {
    const { def } = design();
    const [[axis, a]] = Object.entries(def.variantAxes!);
    const other = Object.keys(a.options).find((o) => o !== a.default)!;
    expect(studioSpec(def, NEW_STUDIO)).toEqual({ definitionId: def.id });
    expect(studioSpec(def, { ...NEW_STUDIO, variants: { [axis]: other } })).toEqual({ definitionId: def.id, variants: { [axis]: other } });
    // An option removed since (an Undo) falls back to the default, and the request is the plain one again.
    expect(studioSpec(def, { ...NEW_STUDIO, variants: { [axis]: 'gone', nope: 'x' } })).toEqual({ definitionId: def.id });
    // Styling a look shows it, whatever the toolbar says for that axis; another component's look changes nothing.
    expect(
      studioVariants(def, { ...NEW_STUDIO, variants: { [axis]: a.default } }, { definitionId: def.id, axis, variant: other })[axis]
    ).toBe(other);
    expect(studioVariants(def, NEW_STUDIO, { definitionId: 'other', axis, variant: other })[axis]).toBe(a.default);
    // Sample content goes with the request; the design is never changed.
    const before = JSON.stringify(def);
    expect(studioSpec(def, { ...NEW_STUDIO, sample: 'long' }).props).toBeDefined();
    expect(JSON.stringify(def)).toBe(before);
  });
});

describe('Component Studio: the content of a real placement (#1147)', () => {
  /** The services grid placed twice on Home (the second named) and once in the shared footer. */
  function placed() {
    const { state, id, def } = design();
    const home = state.site.homePageId;
    const page = state.pages[home];
    const a = makeInstance(def);
    a.props = { ...a.props, heading: 'A very long product name that wraps across several lines', gone: 'not declared any more' };
    const b = { ...makeInstance(def), name: 'Pricing grid' };
    b.props = { ...b.props, heading: { $prop: 'title' } };
    for (const n of [a, b]) {
      page.nodes[n.id] = n;
      page.rootIds.push(n.id);
    }
    const footer = state.site.shell.footer;
    const c = makeInstance(def);
    footer.nodes[c.id] = c;
    footer.rootIds.push(c.id);
    return { state, id, def, home, a, b, c };
  }

  it('lists every placement by where it is, telling apart several in one place', () => {
    const { state, def, home, a, b, c } = placed();
    const list = studioPlacements(state, def);
    const of = (id: string) => list.find((p) => p.nodeId === id)!;
    expect(list).toHaveLength(3);
    expect(of(a.id).owner).toEqual({ kind: 'page', id: home });
    expect(of(b.id).owner).toEqual({ kind: 'page', id: home });
    expect(of(c.id).owner).toEqual({ kind: 'shell', id: 'footer' });
    const homeLabel = of(a.id).label.split(', ')[0];
    expect(of(a.id).label).toBe(`${homeLabel}, 1 of 2`);
    expect(of(b.id).label).toBe(`${homeLabel}, Pricing grid (2 of 2)`);
    expect(of(c.id).label).not.toContain(',');
    expect(new Set(list.map((p) => p.key)).size).toBe(3);
  });

  it('previews a placement’s own content as it is saved, leaving out what is bound or no longer declared', () => {
    const { state, def, home, a, b } = placed();
    const at = { owner: { kind: 'page' as const, id: home }, nodeId: a.id };
    const before = JSON.stringify(state);
    // The request only names the placement (its content never travels with it, so it never outgrows a request), on
    // top of the author's other choices; the content is read from the project.
    const spec = studioSpec(def, { ...NEW_STUDIO, sample: 'long', placement: at }, null, state);
    expect(spec).toEqual({ definitionId: def.id, placement: at });
    expect(studioContent(state, def, { ...NEW_STUDIO, placement: at })).toEqual({
      heading: a.props.heading,
      items: a.props.items,
      ...Object.fromEntries(Object.entries(a.props).filter(([k]) => k !== 'gone' && k !== 'heading' && k !== 'items'))
    });
    // A bound heading is only known where its design is shown: the starting heading shows instead.
    const bound = studioContent(state, def, { ...NEW_STUDIO, placement: { owner: { kind: 'page', id: home }, nodeId: b.id } });
    expect(bound).not.toHaveProperty('heading');
    expect(bound?.items).toEqual(b.props.items);
    const out = generateComponentPreview(state, spec);
    if ('error' in out) throw new Error(out.error);
    const module = out.files.get(PREVIEW_MODULE)!;
    expect(module).toContain('A very long product name');
    expect(module).not.toContain('not declared any more');
    // Sample values and a placement are never shown together.
    expect(generateComponentPreview(state, { ...spec, props: { heading: 'x' } })).toHaveProperty('error');
    expect(JSON.stringify(state)).toBe(before);
  });

  it('keeps a placement’s picture as it is saved, its file gone included, rather than the starting one', () => {
    const state = starter();
    const id = installComponent(state, 'content.media');
    const def = state.components[id];
    const home = state.site.homePageId;
    const n = makeInstance(def);
    n.props = { ...n.props, image: { assetId: 'as_deleted', alt: 'Gone' } };
    state.pages[home].nodes[n.id] = n;
    state.pages[home].rootIds.push(n.id);
    const view = { ...NEW_STUDIO, placement: { owner: { kind: 'page' as const, id: home }, nodeId: n.id } };
    expect(studioContent(state, def, view)?.image).toEqual({ assetId: 'as_deleted', alt: 'Gone' });
    const out = generateComponentPreview(state, studioSpec(def, view, null, state));
    if ('error' in out) throw new Error(out.error);
    expect(out.files.get(PREVIEW_MODULE)).toContain('Gone');
  });

  it('shows a placement inside a design with its bound content at the starting value, a binding at any depth included', () => {
    const { state, id, nested } = nestingDesign();
    const node = state.components[id].tree!.nodes[nested];
    if (node.kind !== 'instance') throw new Error('Unexpected fixture');
    const inner = state.components[node.definitionId];
    node.props = { ...node.props, heading: { $prop: 'heading' } };
    const [place] = studioPlacements(state, inner);
    expect(place.owner).toEqual({ kind: 'component', id });
    const view = { ...NEW_STUDIO, placement: { owner: place.owner, nodeId: place.nodeId } };
    expect(studioContent(state, inner, view)).not.toHaveProperty('heading');
    const out = generateComponentPreview(state, studioSpec(inner, view, null, state));
    if ('error' in out) throw new Error(out.error);
    expect(out.files.get(PREVIEW_MODULE)).toContain(JSON.stringify((inner.properties.heading as { default: string }).default));
    // A binding inside a list's row leaves the whole list at its starting rows.
    const { state: s2, def, home, a } = placed();
    const rows = a.props.items as Array<Record<string, unknown>>;
    a.props.items = [{ ...rows[0], title: { $item: 'title' } }];
    expect(studioContent(s2, def, { ...NEW_STUDIO, placement: { owner: { kind: 'page', id: home }, nodeId: a.id } })).not.toHaveProperty(
      'items'
    );
  });

  it('settles a hand-edited list of a placement so each row is its own', () => {
    const { state, def, home, a } = placed();
    const rows = a.props.items as Array<Record<string, unknown>>;
    a.props.items = [null, { ...rows[0], id: undefined }, { ...rows[0], id: undefined }];
    const out = generateComponentPreview(state, { definitionId: def.id, placement: { owner: { kind: 'page', id: home }, nodeId: a.id } });
    if ('error' in out) throw new Error(out.error);
    const module = out.files.get(PREVIEW_MODULE)!;
    for (const n of [0, 1, 2]) expect(module).toContain(`"id":"preview-item-${n}"`);
  });

  it('works a computed list out from the collection it lists', () => {
    const state = addPosts(starter(), [{ entryId: 'en_only', title: 'A post title only this post has', publishedAt: '2099-01-02' }]);
    const id = addEntryList(state);
    const def = state.components[id];
    const home = state.site.homePageId;
    const n = makeInstance(def);
    state.pages[home].nodes[n.id] = n;
    state.pages[home].rootIds.push(n.id);
    const view = { ...NEW_STUDIO, placement: { owner: { kind: 'page' as const, id: home }, nodeId: n.id } };
    // The item positions offered are the rows the preview shows, not the none the feed saves.
    const rows = studioContent(state, def, view)?.items as Array<{ id?: unknown; title?: unknown }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ id: 'en_only', title: 'A post title only this post has' });
    const out = generateComponentPreview(state, studioSpec(def, view, null, state));
    if ('error' in out) throw new Error(out.error);
    expect(out.files.get(PREVIEW_MODULE)).toContain('A post title only this post has');
    // A hand-damaged row in another list never reaches the rows worked out for the item positions.
    def.properties.extra = structuredClone(state.components[installComponent(state, 'features.grid')].properties.items);
    n.props = { ...n.props, extra: [null] };
    expect(() => studioContent(state, def, view)).not.toThrow();
    expect(studioContent(state, def, view)?.extra).toEqual([null]);
    const plain = generateComponentPreview(state, { definitionId: id });
    if ('error' in plain) throw new Error(plain.error);
    expect(plain.files.get(PREVIEW_MODULE)).not.toContain('A page title only this page has');
  });

  it('tells apart pages of one title by their addresses', () => {
    const { state, def, home, a } = placed();
    for (const [pid, route] of [
      ['team1', '/team-1/'],
      ['team2', '/team-2/']
    ])
      state.pages[pid] = { ...state.pages[home], id: pid, route, title: 'Team', nodes: { [a.id]: { ...a } }, rootIds: [a.id] };
    state.site.pageOrder.push('team1', 'team2');
    const labels = studioPlacements(state, def).map((p) => p.label);
    expect(new Set(labels).size).toBe(labels.length);
    expect(labels.filter((l) => l.startsWith('Team'))).toEqual(expect.arrayContaining(['Team (/team-1/)', 'Team (/team-2/)']));
  });

  it('lets go of the placement when a sample is chosen, and reads Starting content once it is gone', () => {
    const { state, def, home, a, c } = placed();
    const list = studioPlacements(state, def);
    const pick = list.find((p) => p.nodeId === a.id)!;
    const chose = studioContentChoice(placementOption(pick), list)!;
    expect(chose).toEqual({ sample: 'defaults', placement: { owner: { kind: 'page', id: home }, nodeId: a.id } });
    const view = { ...NEW_STUDIO, ...chose };
    expect(studioContentValue(view, list)).toBe(placementOption(pick));
    // A sample replaces the placement shown, which would otherwise win over it.
    const long = studioContentChoice('long', list)!;
    expect(long).toEqual({ sample: 'long', placement: undefined });
    expect(studioSpec(def, { ...view, ...long }, null, state).placement).toBeUndefined();
    expect(studioSpec(def, { ...view, ...long }, null, state).props).toBeDefined();
    expect(studioContentChoice('placement:gone', list)).toBeNull();
    // Gone from the list (deleted), the select reads Starting content.
    expect(
      studioContentValue(
        view,
        list.filter((p) => p.nodeId !== a.id)
      )
    ).toBe('defaults');
    expect(studioContentValue({ ...NEW_STUDIO, sample: 'empty' }, list)).toBe('empty');
    expect(list.some((p) => p.nodeId === c.id)).toBe(true);
  });

  it('falls back to the starting content once the chosen placement is deleted or retargeted', () => {
    const { state, id, def, home, a, c } = placed();
    const view = { ...NEW_STUDIO, placement: { owner: { kind: 'page' as const, id: home }, nodeId: a.id } };
    expect(studioSpec(def, view, null, state).placement).toBeDefined();
    // The same node ID in another tree is not the placement chosen.
    expect(studioSpec(def, { ...view, placement: { owner: { kind: 'shell', id: 'header' }, nodeId: c.id } }, null, state)).toEqual({
      definitionId: id
    });
    const page = state.pages[home];
    delete page.nodes[a.id];
    page.rootIds = page.rootIds.filter((n) => n !== a.id);
    expect(studioSpec(def, view, null, state)).toEqual({ definitionId: id });
    expect(studioContent(state, def, view)).toBeUndefined();
    // Asked for anyway (a request made before the deletion), the preview shows the starting content.
    const out = generateComponentPreview(state, { definitionId: id, placement: view.placement });
    if ('error' in out) throw new Error(out.error);
    const starting = generateComponentPreview(state, { definitionId: id });
    if ('error' in starting) throw new Error(starting.error);
    expect(out.files.get(PREVIEW_MODULE)).toBe(starting.files.get(PREVIEW_MODULE));
    // The page itself gone: the same.
    const deleted = structuredClone(state);
    delete deleted.pages[home];
    const without = generateComponentPreview(deleted, { definitionId: id, placement: { owner: { kind: 'page', id: home }, nodeId: c.id } });
    if ('error' in without) throw new Error(without.error);
    expect(studioContent(deleted, def, { ...view, placement: { owner: { kind: 'page', id: home }, nodeId: c.id } })).toBeUndefined();
    // Now a placement of another component: no longer this one's.
    const other = state.components[installComponent(state, 'content.media')];
    page.nodes[a.id] = { ...makeInstance(other), id: a.id };
    expect(studioSpec(def, view, null, state)).toEqual({ definitionId: id });
  });
});

describe('Component Studio: the previews its frame is given', () => {
  it('shows only the latest request, and releases every other preview', () => {
    const release = vi.fn();
    const loads = new StudioLoads(release);
    const a = loads.begin();
    const b = loads.begin();
    // B is prepared first and shown; A, older, arrives late and is let go at once.
    expect(loads.prepared(b, 'keyb')).toBe(true);
    expect(loads.prepared(a, 'keya')).toBe(false);
    expect(release.mock.calls).toEqual([['keya']]);
    expect(loads.shows('keyb')).toBe(true);
    expect(loads.shows('keya')).toBe(false);
    expect(loads.shows(undefined)).toBe(false);
    // The next one replaces it in the frame, and the one it replaces goes.
    const c = loads.begin();
    expect(loads.latest(c)).toBe(true);
    expect(loads.latest(b)).toBe(false);
    expect(loads.prepared(c, 'keyc')).toBe(true);
    expect(release.mock.calls).toEqual([['keya'], ['keyb']]);
    // Closing releases what is shown, and a request still being prepared is out of date.
    const d = loads.begin();
    loads.end();
    expect(release.mock.calls).toEqual([['keya'], ['keyb'], ['keyc']]);
    expect(loads.prepared(d, 'keyd')).toBe(false);
    expect(release.mock.calls.at(-1)).toEqual(['keyd']);
    expect(loads.shows('keyc')).toBe(false);
  });

  it('lets go of a request made out of date with no new one, and keeps what the frame shows', () => {
    const release = vi.fn();
    const loads = new StudioLoads(release);
    expect(loads.prepared(loads.begin(), 'shown')).toBe(true);
    const pending = loads.begin();
    // An inline edit opens: the request on its way is out of date, and the frame keeps its preview.
    loads.supersede();
    expect(loads.latest(pending)).toBe(false);
    expect(loads.prepared(pending, 'late')).toBe(false);
    expect(release.mock.calls).toEqual([['late']]);
    expect(loads.shows('shown')).toBe(true);
  });

  it('prepares a single edit at once, and a quick run of edits once it pauses', () => {
    const loads = new StudioLoads(vi.fn());
    // The first preview of a component, then an edit made after a pause: neither waits.
    expect(loads.settle(1000, true)).toBe(0);
    expect(loads.settle(1000 + STUDIO_SETTLE_MS, false)).toBe(0);
    // Edits a moment apart: each waits, and each cancels the wait before it, so the run is one more preview.
    expect(loads.settle(1050 + STUDIO_SETTLE_MS, false)).toBe(STUDIO_SETTLE_MS);
    expect(loads.settle(1100 + STUDIO_SETTLE_MS, false)).toBe(STUDIO_SETTLE_MS);
    // Another component's first preview never waits, even in a run.
    expect(loads.settle(1110 + STUDIO_SETTLE_MS, true)).toBe(0);
    // A pause, counted from the last ask: the next edit is prepared at once again.
    expect(loads.settle(1110 + 2 * STUDIO_SETTLE_MS, false)).toBe(0);
  });

  it('keeps the frame on screen until it has applied the save its replacement was prepared for, never past the settle time', () => {
    // The frame has applied the save already (or a later one): the preview goes in at once.
    expect(swapHold(0, 7, 7)).toBe(0);
    expect(swapHold(0, 7, 8)).toBe(0);
    // Not yet (or no frame has said anything on this server): prepared at once, it waits up to the settle time.
    expect(swapHold(0, 7, 6)).toBe(STUDIO_SETTLE_MS);
    expect(swapHold(0, 7, null)).toBe(STUDIO_SETTLE_MS);
    // Prepared after waiting the settle time, it waits no more: never sooner, nor later, than every preview once was.
    expect(swapHold(STUDIO_SETTLE_MS, 7, 6)).toBe(0);
    // A project with no revision yet has no save to wait for.
    expect(swapHold(0, undefined, null)).toBe(0);
  });
});

/** A design with a Monthly/Annual choice (tabs) and a yes/no state opening a drawer, made as the editor makes one. */
function stateful(): { state: ProjectState; id: string } {
  const none = { type: 'none' as const, target: '' };
  const made = applyOperations(starter(), [
    {
      type: 'component.upsert',
      name: 'Plan switch',
      properties: {},
      state: { plan: { type: 'enum', label: 'Plan', options: ['monthly', 'annual'] }, open: { type: 'boolean', label: 'Details' } },
      nodes: [
        { kind: 'element', id: 'root', tag: 'section', children: ['tabs', 'monthly', 'annual', 'more', 'drawer'] },
        { kind: 'element', id: 'tabs', children: ['monthlyTab', 'annualTab'] },
        { kind: 'link', id: 'monthlyTab', link: none, label: 'Monthly', stateAction: { state: 'plan', op: 'set', value: 'monthly' } },
        { kind: 'link', id: 'annualTab', link: none, label: 'Annual', stateAction: { state: 'plan', op: 'set', value: 'annual' } },
        { kind: 'element', id: 'monthly', children: [], when: { ref: { $state: 'plan' }, eq: 'monthly' } },
        { kind: 'element', id: 'annual', children: [], when: { ref: { $state: 'plan' }, eq: 'annual' } },
        { kind: 'link', id: 'more', link: none, label: 'Details', stateAction: { state: 'open', op: 'toggle' } },
        { kind: 'element', id: 'drawer', overlay: 'drawer-end', children: [], when: { $state: 'open' } }
      ]
    }
  ]);
  return { state: made.state, id: made.results[0].definitionId as string };
}

describe('Component Studio: UI state (#377)', () => {
  it('previews each state at the author’s value while the state can hold it, and asks only for what differs from the start', () => {
    const { state, id } = stateful();
    const def = state.components[id];
    expect(studioStates(def, NEW_STUDIO)).toEqual({ plan: 'monthly', open: false });
    expect(studioSpec(def, NEW_STUDIO)).toEqual({ definitionId: id });
    expect(studioSpec(def, { ...NEW_STUDIO, states: { plan: 'annual' } })).toEqual({ definitionId: id, states: { plan: 'annual' } });
    // Both at once, each kept.
    expect(studioSpec(def, { ...NEW_STUDIO, states: { plan: 'annual', open: true } })).toEqual({
      definitionId: id,
      states: { plan: 'annual', open: true }
    });
    // Off is a value of its own, asked for when the design starts on.
    const startsOpen = { ...def, state: { ...def.state!, open: { type: 'boolean' as const, label: 'Details', initial: true } } };
    expect(studioSpec(startsOpen, { ...NEW_STUDIO, states: { open: false } })).toEqual({ definitionId: id, states: { open: false } });
    expect(studioSpec(startsOpen, { ...NEW_STUDIO, states: { open: true } })).toEqual({ definitionId: id });
    expect(studioStates(startsOpen, NEW_STUDIO).open).toBe(true);
    // An option or a state gone since (an Undo), or a value of the wrong kind, shows where the design starts.
    expect(studioSpec(def, { ...NEW_STUDIO, states: { plan: 'lifetime', gone: true, open: 'yes' as never } })).toEqual({
      definitionId: id
    });
    expect(
      studioStates({ ...def, state: { plan: { type: 'enum', label: 'Plan', options: [], initial: 'x' } as never } }, NEW_STUDIO)
    ).toEqual({});
  });

  it('generates the preview from a copy starting at the previewed values, showing an open drawer in place while editing', () => {
    const { state, id } = stateful();
    const before = JSON.stringify(state.components[id]);
    const out = generateComponentPreview(state, { definitionId: id, states: { plan: 'annual', open: true } });
    if ('error' in out) throw new Error(out.error);
    const file = out.files.get(defFile(state.components[id]))!;
    expect(file).toContain('let so_state_plan = $state("annual");');
    // The drawer starts closed in the design, and open in the preview.
    expect(file).toContain('let so_state_open = $state(true);');
    expect(state.components[id].state!.open.initial).toBe(false);
    // The drawer is marked open in place, and the editor's own Show to edit button steps aside while it is.
    expect(file).toContain(`data-so-overlay-open={so_state_open ? '' : undefined}`);
    expect(file).toMatch(/\{#if !\(so_state_open\)\}\s*<button type="button" class="so-overlay-peek"/);
    expect(JSON.stringify(state.components[id])).toBe(before);
    expect(generateComponentPreview(state, { definitionId: id, states: { period: 'annual' } })).toEqual({
      error: '"Plan switch" has no UI state "period".'
    });
    expect(generateComponentPreview(state, { definitionId: id, states: { plan: 'weekly' } })).toEqual({
      error: '"Plan switch" → Plan: "weekly" is not one of its values.'
    });
    expect(generateComponentPreview(state, { definitionId: id, states: { open: 'yes' } })).toEqual({
      error: '"Plan switch" → Details: "yes" is not one of its values.'
    });
    // A page's placements keep the author's own Show to edit: the project's editor and site variants never mark one open.
    for (const instrument of [true, false])
      expect([...generateProject(state, { instrument }).values()].some((f) => f.includes('data-so-overlay-open'))).toBe(false);
  });

  it('opens in place only the studied design’s own dialogs and drawers, never those of a component placed inside it', () => {
    const { state, id } = stateful();
    // A wrapper placing the switch twice: its preview is the wrapper's, so the switch's drawers keep Show to edit.
    const wrapped = applyOperations(state, [{ type: 'component.create', definitionId: 'proj.wrapper-aaaaa', name: 'Wrapper' }]).state;
    const wrapper = wrapped.components['proj.wrapper-aaaaa'];
    const root = wrapper.tree!.rootIds[0];
    const both = applyOperations(wrapped, [
      { type: 'node.insert', owner: own(wrapper.id), parentId: root, definitionId: id },
      { type: 'node.insert', owner: own(wrapper.id), parentId: root, definitionId: id }
    ]).state;
    const out = generateComponentPreview(both, { definitionId: wrapper.id });
    if ('error' in out) throw new Error(out.error);
    expect(out.files.get(defFile(both.components[id]))).not.toContain('data-so-overlay-open');
    const own_ = generateComponentPreview(both, { definitionId: id });
    if ('error' in own_) throw new Error(own_.error);
    expect(own_.files.get(defFile(both.components[id]))).toContain('data-so-overlay-open');
  });
});

describe('Component Studio: a code component’s properties tried in the preview (#3063)', () => {
  /** A code component of the theme with a choice, a switch, a number, a line of text, a date and text over lines. */
  function coded() {
    const state = starter();
    const base = catalogueComponent(state.site.themeId, 'content.media')!;
    const def: ComponentDefinition = {
      ...base,
      kind: 'code',
      variantAxes: undefined,
      properties: {
        layout: {
          type: 'enum',
          label: 'Layout',
          default: 'grid',
          options: [
            { value: 'grid', label: 'Grid' },
            { value: 'list', label: 'List' }
          ]
        },
        showPrices: { type: 'boolean', label: 'Show prices', default: true },
        limit: { type: 'number', label: 'Limit', default: 6, min: 1, max: 12 },
        itemId: { type: 'string', label: 'Item ID', default: 'abc', maxLength: 8, required: true },
        from: { type: 'string', label: 'From', default: '', format: 'date' },
        notes: { type: 'string', label: 'Notes', default: 'Line', multiline: true },
        items: {
          type: 'list',
          label: 'Items',
          itemLabel: 'Item',
          fields: { label: { type: 'string', label: 'Label', default: '' } },
          default: []
        }
      }
    } as ComponentDefinition;
    state.components[def.id] = def;
    return { state, def };
  }

  it('offers a code component’s choices, switches, numbers and lines of text, and no managed design’s', () => {
    const { def } = coded();
    expect(studioPropSchemas(def).map(([name]) => name)).toEqual(['layout', 'showPrices', 'limit', 'itemId', 'from', 'notes']);
    // A choice with nothing to choose is not offered.
    const none = {
      ...def,
      properties: { ...def.properties, mode: { type: 'enum', label: 'Mode', default: '', options: [] } }
    } as ComponentDefinition;
    expect(studioPropSchemas(none).map(([name]) => name)).not.toContain('mode');
    expect(studioPropSchemas(design().def)).toEqual([]);
  });

  it('asks the preview for each value tried over the sample, never changing the design', () => {
    const { def } = coded();
    const before = JSON.stringify(def);
    expect(studioSpec(def, NEW_STUDIO)).toEqual({ definitionId: def.id });
    const view = { ...NEW_STUDIO, props: { layout: 'list', showPrices: false, limit: 12, itemId: 'xyz', from: '2026-01-31' } };
    expect(studioSpec(def, view)).toEqual({
      definitionId: def.id,
      props: { layout: 'list', showPrices: false, limit: 12, itemId: 'xyz', from: '2026-01-31' }
    });
    expect(studioProps(def, view)).toEqual(view.props);
    expect(JSON.stringify(def)).toBe(before);
    // Tried over a sample, the value tried wins where both set a property.
    const sampled = studioSpec(def, { ...NEW_STUDIO, sample: 'empty', props: { itemId: 'xyz' } }).props!;
    expect(sampled.itemId).toBe('xyz');
    // The rest of the sample stays as the sample fills it.
    expect(sampled.notes).toBe('');
    // Text over several lines keeps its lines; a single line takes none.
    expect(studioProps(def, { ...NEW_STUDIO, props: { notes: 'A\nMISSING\nB', itemId: 'a\nb' } })).toEqual({ notes: 'A\nMISSING\nB' });
  });

  it('shows the starting value for a value the property would refuse, one equal to it, or one no longer declared', () => {
    const { def } = coded();
    const refused = { layout: 'gone', showPrices: 'yes', limit: 13, itemId: '', from: '31/01/2026', gone: 1 } as never;
    expect(studioSpec(def, { ...NEW_STUDIO, props: refused })).toEqual({ definitionId: def.id });
    expect(studioProps(def, { ...NEW_STUDIO, props: { limit: 0, itemId: 'way too long' } })).toEqual({});
    expect(studioSpec(def, { ...NEW_STUDIO, props: { layout: 'grid', showPrices: true, limit: 6 } })).toEqual({ definitionId: def.id });
    expect(studioPropBase(def, NEW_STUDIO, 'limit')).toBe(6);
    expect(studioPropFits(def.properties.from as never, '')).toBe(true);
    // A required choice is never previewed empty, which the preview would refuse.
    const required = {
      type: 'enum',
      label: 'Mode',
      default: 'a',
      required: true,
      options: [
        { value: '', label: 'None' },
        { value: 'a', label: 'A' }
      ]
    } as const;
    expect(studioPropFits(required as never, '')).toBe(false);
    expect(studioPropFits({ ...required, required: undefined } as never, '')).toBe(true);
  });

  it('lets go of the values tried when a placement’s content is shown, which is shown as it is saved', () => {
    const { state, def } = coded();
    const home = state.pages[state.site.homePageId];
    const node = makeInstance(def);
    home.nodes[node.id] = node;
    home.rootIds.push(node.id);
    const [p] = studioPlacements(state, def);
    expect(studioContentChoice(placementOption(p), [p])).toHaveProperty('props', undefined);
    expect(studioProps(def, { ...NEW_STUDIO, placement: { owner: p.owner, nodeId: p.nodeId }, props: { layout: 'list' } })).toEqual({});
    // Even a view still holding them asks only for the placement.
    const spec = studioSpec(
      def,
      { ...NEW_STUDIO, placement: { owner: p.owner, nodeId: p.nodeId }, props: { layout: 'list' } },
      undefined,
      state
    );
    expect(spec.props).toBeUndefined();
    expect(spec.placement).toBeDefined();
  });

  it('renders the preview with the values tried', () => {
    const { state, def } = coded();
    const out = generateComponentPreview(state, studioSpec(def, { ...NEW_STUDIO, props: { layout: 'list', limit: 12 } }));
    if ('error' in out) throw new Error(out.error);
    const plain = generateComponentPreview(state, studioSpec(def, NEW_STUDIO));
    if ('error' in plain) throw new Error(plain.error);
    expect(plain.files.get(PREVIEW_MODULE)).not.toContain('"list"');
    expect(out.files.get(PREVIEW_MODULE)).toContain('"list"');
    expect(plain.files.get(PREVIEW_MODULE)).not.toMatch(/\b12\b/);
    expect(out.files.get(PREVIEW_MODULE)).toMatch(/\b12\b/);
  });

  it('names only the choices the preview bar offers', () => {
    const { state, def } = coded();
    expect(studioChoices(state, def, NEW_STUDIO)).toContain('its properties');
    expect(studioChoices(state, def, NEW_STUDIO)).not.toContain('a variant');
    const bare = { ...def, properties: {} } as ComponentDefinition;
    expect(studioChoices(state, bare, NEW_STUDIO)).toEqual([]);
    // A sample still shown keeps the Sample select, so it is named.
    expect(studioChoices(state, bare, { ...NEW_STUDIO, sample: 'long' })).toEqual(['sample content']);
    expect(studioChoices(state, def, NEW_STUDIO)).toContain('sample content');
    // While a placement's content is shown, no property values are offered over it.
    const placed = { ...NEW_STUDIO, placement: { owner: { kind: 'page' as const, id: state.site.homePageId }, nodeId: 'n' } };
    expect(studioChoices(state, def, placed)).not.toContain('its properties');
  });
});
