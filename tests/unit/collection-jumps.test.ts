/**
 * From a section that shows a collection to its collection and entries, and back (#3018). The editor's preview marks
 * each card of a code component's connected list (Foundation's Team grid) by the entry it shows, and only the preview:
 * a clean build carries none of it. A card picked on the canvas, a card of a design's connected list and a row of a
 * collection loop each name the entry they show, and only while the list still shows it. Content's Back finds the same
 * card again while it shows the same entry, and the section once it does not.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ComponentDefinition, ElementRef, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import type { RepeatNode } from '@shared/types';
import { archivePages } from '@shared/archives';
import { CURRENT_COLLECTION, queryEntries } from '@shared/collection-query';
import { itemOverrideClass } from '@shared/item-styles';
import {
  codeTextEntry,
  collectionsShownAt,
  entryAt,
  listSourceCollection,
  returnTarget,
  sectionOf,
  sectionSources,
  type ContentReturn
} from '../../src/renderer/src/lib/entry-source';
import { descOf, isCodePart, refExists, selectionFromChain } from '@shared/model';
import { chainOf } from '../../src/renderer/src/lib/payload';

const homeFile = 'src/routes/+page.svelte';
const BY_TITLE = { collectionId: 'team', sort: [{ field: 'title' }] };

/** A Team collection of three published people and a draft, shown on Home by Foundation's Team grid, sorted by name. */
function teamProject() {
  let s: ProjectState = createStarterState('business', 'Coast Realty', false);
  const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const apply = (...ops: EditOperation[]) => {
    const r = applyOperations(s, ops);
    s = r.state;
    return r.results[0]?.nodeId as string;
  };
  apply({
    type: 'collection.create',
    collectionId: 'team',
    name: 'Team',
    kind: 'structured',
    singularName: 'Team member',
    route: '/team/',
    fields: { role: { type: 'string', label: 'Role' } }
  } as EditOperation);
  for (const [entryId, title] of [
    ['en_hannah', 'Hannah Wells'],
    ['en_marcus', 'Marcus Lee'],
    ['en_ines', 'Ines Park']
  ])
    apply({ type: 'entry.create', collectionId: 'team', entryId, title, draft: false } as EditOperation);
  apply({ type: 'entry.create', collectionId: 'team', entryId: 'en_dana', title: 'Dana Draft' } as EditOperation);
  const grid = apply({ type: 'node.insert', owner, parentId: null, componentId: 'team.grid' } as EditOperation);
  apply({
    type: 'instance.setListSource',
    owner,
    nodeId: grid,
    prop: 'people',
    source: { query: BY_TITLE, fields: { name: 'title', role: 'field.role' } }
  } as EditOperation);
  return { s, owner, grid, apply: (...ops: EditOperation[]) => (apply(...ops), s) };
}

/** Every `so_oi` map a generated file hands a placement, merged. */
function itemClasses(file: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const m of file.matchAll(/so_oi=\{(\{.*?\}\})\}/g)) Object.assign(out, JSON.parse(m[1]));
  return out;
}

const card = (owner: OwnerRef, grid: string, entryId: string): ElementRef => ({
  owner,
  instancePath: [grid],
  nodeId: 'card',
  partId: 'card',
  itemPath: [entryId]
});

describe('a code component’s connected cards on the canvas', () => {
  it('marks each card by its entry in the preview only, and a clean build carries none of it', () => {
    const { s, grid } = teamProject();
    const preview = generateProject(s, { instrument: true }).get(homeFile)!;
    const marks = itemClasses(preview);
    for (const id of ['en_hannah', 'en_ines', 'en_marcus']) expect(marks[id]?.card).toBe(itemOverrideClass(grid, 'card', id));
    // A draft is never shown, so never marked.
    expect(marks.en_dana).toBeUndefined();
    expect(preview).toContain(`\\"${itemOverrideClass(grid, 'card', 'en_hannah')}\\":[\\"card\\",\\"en_hannah\\"]`);
    const clean = generateProject(s, { instrument: false });
    const site = clean.get(homeFile)!;
    expect(site).not.toContain('so_oi');
    expect(site).not.toContain('data-so-');
    expect(site).not.toContain(itemOverrideClass(grid, 'card', 'en_hannah'));
    // No file of the clean build names the editor's item classes.
    for (const [path, text] of clean)
      if (typeof text === 'string') expect(text.includes(itemOverrideClass(grid, 'card', 'en_hannah')), path).toBe(false);
  });

  it('marks only the entries the list shows: none past its limit', () => {
    const { owner, grid, apply } = teamProject();
    const two = apply({
      type: 'instance.setListSource',
      owner,
      nodeId: grid,
      prop: 'people',
      source: { query: { ...BY_TITLE, limit: 2 }, fields: { name: 'title' } }
    } as EditOperation);
    const marks = itemClasses(generateProject(two, { instrument: true }).get(homeFile)!);
    expect(
      Object.keys(marks)
        .filter((id) => id.startsWith('en_'))
        .sort()
    ).toEqual(['en_hannah', 'en_ines']);
  });

  it('picks one card by the entry it shows, and names that entry', () => {
    const { s, owner, grid } = teamProject();
    const hannah = card(owner, grid, 'en_hannah');
    expect(isCodePart(s, hannah)).toBe(true);
    expect(refExists(s, hannah)).toBe(true);
    const desc = descOf(s, hannah);
    expect(desc.partItem).toBe('en_hannah');
    const chain = chainOf([
      { ...desc, tag: 'li' },
      { ...descOf(s, { owner, instancePath: [], nodeId: grid }), code: true }
    ]);
    // The section first, then the card, as every click steps in.
    const first = selectionFromChain(s, chain, null, false);
    expect(first).toEqual({ owner, instancePath: [], nodeId: grid });
    expect(selectionFromChain(s, chain, first, false)).toEqual(hannah);
    const at = entryAt(s, hannah)!;
    expect([at.collection.settings.id, at.entry.id, at.entry.title]).toEqual(['team', 'en_hannah', 'Hannah Wells']);
    // Its name and portrait are the same entry's.
    expect(entryAt(s, { ...hannah, nodeId: 'name', partId: 'name' })?.entry.id).toBe('en_hannah');
  });

  it('names no entry the list does not show: a draft, one filtered out, one past its limit', () => {
    const { s, owner, grid, apply } = teamProject();
    expect(entryAt(s, card(owner, grid, 'en_dana'))).toBeNull();
    expect(isCodePart(s, card(owner, grid, 'en_dana'))).toBe(false);
    const two = apply({
      type: 'instance.setListSource',
      owner,
      nodeId: grid,
      prop: 'people',
      source: { query: { ...BY_TITLE, limit: 2 }, fields: { name: 'title' } }
    } as EditOperation);
    // By name: Hannah, Ines, then Marcus, who no longer shows.
    expect(entryAt(two, card(owner, grid, 'en_ines'))?.entry.id).toBe('en_ines');
    expect(entryAt(two, card(owner, grid, 'en_marcus'))).toBeNull();
    expect(refExists(two, card(owner, grid, 'en_marcus'))).toBe(false);
    // Filtered to Lee: Marcus only.
    const lee = apply({
      type: 'instance.setListSource',
      owner,
      nodeId: grid,
      prop: 'people',
      source: { query: { ...BY_TITLE, where: [{ field: 'title', op: 'contains', value: 'Lee' }] }, fields: { name: 'title' } }
    } as EditOperation);
    expect(entryAt(lee, card(owner, grid, 'en_marcus'))?.entry.id).toBe('en_marcus');
    expect(entryAt(lee, card(owner, grid, 'en_hannah'))).toBeNull();
    // Its own items, once it shows them again, are no entries.
    const own = apply({ type: 'instance.setListSource', owner, nodeId: grid, prop: 'people', source: null } as EditOperation);
    const item =
      (own.pages[owner.id].nodes[grid] as { props: { people?: Array<{ id: string }> } }).props.people ??
      (
        own.components[(own.pages[owner.id].nodes[grid] as { definitionId: string }).definitionId].properties.people as {
          default: Array<{ id: string }>;
        }
      ).default;
    expect(entryAt(own, card(owner, grid, item[0].id))).toBeNull();
  });

  it('lists the collection each list of a section shows, none for one whose collection is gone', () => {
    const { s, owner, grid } = teamProject();
    const node = s.pages[owner.id].nodes[grid];
    expect(node.kind === 'instance' && sectionSources(s, owner, node).map((x) => [x.prop, x.collection.settings.id])).toEqual([
      ['people', 'team']
    ]);
    // Gone from the files on disk (the editor refuses removing a collection a list reads): its source problem says so.
    const gone = structuredClone(s);
    delete gone.collections.team;
    expect(node.kind === 'instance' && sectionSources(gone, owner, node)).toEqual([]);
    expect(entryAt(gone, card(owner, grid, 'en_hannah'))).toBeNull();
  });

  it('names the entry of text the component marks in a card, for one the list shows', () => {
    const { s, owner, grid } = teamProject();
    const ctx = descOf(s, { owner, instancePath: [], nodeId: grid }).ctx;
    expect(codeTextEntry(s, { ctx, node: grid, bind: 'people.name#en_ines' })?.entry.title).toBe('Ines Park');
    expect(codeTextEntry(s, { ctx, node: grid, bind: 'people.name#en_dana' })).toBeNull();
    expect(codeTextEntry(s, { ctx, node: grid, bind: 'heading' })).toBeNull();
  });

  it('in a collection’s layout, picks a card the list shows on the entry the layout is shown on', () => {
    const { s: start } = teamProject();
    let s = applyOperations(start, [{ type: 'collection.update', collectionId: 'team', template: 'start' } as EditOperation]).state;
    const layout: OwnerRef = { kind: 'template', id: 'team' };
    const r = applyOperations(s, [{ type: 'node.insert', owner: layout, parentId: null, componentId: 'team.grid' } as EditOperation]);
    const grid = r.results[0]?.nodeId as string;
    // "The other team members", one of them: on Hannah's page that is Ines, with no entry current it would be Hannah.
    s = applyOperations(r.state, [
      {
        type: 'instance.setListSource',
        owner: layout,
        nodeId: grid,
        prop: 'people',
        source: {
          query: { collectionId: CURRENT_COLLECTION, excludeCurrent: true, sort: [{ field: 'title' }], limit: 1 },
          fields: { name: 'title' }
        }
      } as EditOperation
    ]).state;
    const ines = card(layout, grid, 'en_ines');
    expect(isCodePart(s, ines)).toBe(true);
    expect(refExists(s, ines)).toBe(true);
    expect(entryAt(s, ines, 'en_hannah')?.entry.id).toBe('en_ines');
    // On Ines's own page she is left out.
    expect(entryAt(s, ines, 'en_ines')).toBeNull();
    // Whichever entry the layout is shown on, the list shows Hannah or Ines: Marcus never, nor a draft.
    expect(isCodePart(s, card(layout, grid, 'en_marcus'))).toBe(false);
    expect(isCodePart(s, card(layout, grid, 'en_dana'))).toBe(false);
    // Held to one by the component's own cap instead, the same: Ines on Hannah's page, Hannah elsewhere, never Marcus.
    const capped = structuredClone(
      applyOperations(s, [
        {
          type: 'instance.setListSource',
          owner: layout,
          nodeId: grid,
          prop: 'people',
          source: {
            query: { collectionId: CURRENT_COLLECTION, excludeCurrent: true, sort: [{ field: 'title' }] },
            fields: { name: 'title' }
          }
        } as EditOperation
      ]).state
    );
    const gridDef = (capped.collections.team.settings.template!.nodes[grid] as { definitionId: string }).definitionId;
    (capped.components[gridDef].properties.people as { max?: number }).max = 1;
    expect(entryAt(capped, ines, 'en_hannah')?.entry.id).toBe('en_ines');
    expect([isCodePart(capped, ines), isCodePart(capped, card(layout, grid, 'en_marcus'))]).toEqual([true, false]);
    // A list that shows every entry's page the same entries is held to them.
    const same = applyOperations(s, [
      {
        type: 'instance.setListSource',
        owner: layout,
        nodeId: grid,
        prop: 'people',
        source: { query: { collectionId: CURRENT_COLLECTION, sort: [{ field: 'title' }], limit: 1 }, fields: { name: 'title' } }
      } as EditOperation
    ]).state;
    expect([isCodePart(same, card(layout, grid, 'en_hannah')), isCodePart(same, ines)]).toEqual([true, false]);
  });
});

describe('a design’s connected cards and a collection loop’s rows', () => {
  /** A managed design repeating a card over its `people` list, placed on Home and connected to Team. */
  function managed() {
    const t = teamProject();
    let s = t.s;
    const def: ComponentDefinition = {
      id: 'people.cards',
      name: 'People cards',
      kind: 'managed',
      owner: 'project',
      properties: {
        people: {
          type: 'list',
          label: 'People',
          itemLabel: 'Person',
          titleField: 'name',
          fields: { name: { type: 'string', label: 'Name', default: '' } },
          default: [{ id: 'p1', name: 'Someone' }]
        }
      },
      parts: {
        root: { nodeId: 'root', label: 'Section' },
        card: { nodeId: 'card', label: 'Card' },
        name: { nodeId: 'name', label: 'Name' }
      },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'section', children: ['each'], styles: {} },
          each: { id: 'each', kind: 'repeat', list: { $prop: 'people' }, children: ['card'] },
          card: { id: 'card', kind: 'element', tag: 'article', children: ['name'], styles: {} },
          name: { id: 'name', kind: 'text', tag: 'h3', text: { $item: 'name' }, styles: {} }
        }
      }
    } as unknown as ComponentDefinition;
    s = { ...s, components: { ...s.components, [def.id]: def } };
    const r = applyOperations(s, [{ type: 'node.insert', owner: t.owner, parentId: null, definitionId: def.id } as EditOperation]);
    s = r.state;
    const placed = r.results[0]?.nodeId as string;
    s = applyOperations(s, [
      {
        type: 'instance.setListSource',
        owner: t.owner,
        nodeId: placed,
        prop: 'people',
        source: { query: BY_TITLE, fields: { name: 'title' } }
      } as EditOperation
    ]).state;
    return { s, owner: t.owner, placed };
  }

  it('names the entry of a design’s card, and none for the design’s own items', () => {
    const { s, owner, placed } = managed();
    const name: ElementRef = { owner, instancePath: [placed], nodeId: 'name', partId: 'name', itemPath: ['en_marcus'] };
    expect(entryAt(s, name)?.entry.title).toBe('Marcus Lee');
    expect(entryAt(s, { ...name, nodeId: 'card', partId: 'card' })?.entry.id).toBe('en_marcus');
    // A draft the list leaves out is no card of it.
    expect(entryAt(s, { ...name, itemPath: ['en_dana'] })).toBeNull();
    expect(sectionOf(s, name)).toEqual({ owner, instancePath: [], nodeId: placed });
    // Disconnected, the list shows the design's own items: none is an entry.
    const own = applyOperations(s, [
      { type: 'instance.setListSource', owner, nodeId: placed, prop: 'people', source: null } as EditOperation
    ]).state;
    expect(entryAt(own, { ...name, itemPath: ['p1'] })).toBeNull();
    expect(entryAt(own, name)).toBeNull();
  });

  it('follows a list passed down from the component around it to the collection it is connected to', () => {
    const { s: start, owner } = managed();
    // A section design passing its own People list to the cards inside it.
    const section = {
      id: 'team.section',
      name: 'Team section',
      kind: 'managed',
      owner: 'project',
      properties: {
        people: {
          type: 'list',
          label: 'People',
          itemLabel: 'Person',
          titleField: 'name',
          fields: { name: { type: 'string', label: 'Name', default: '' } },
          default: []
        }
      },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      tree: {
        rootIds: ['root'],
        nodes: {
          root: { id: 'root', kind: 'element', tag: 'section', children: ['cards'], styles: {} },
          cards: { id: 'cards', kind: 'instance', definitionId: 'people.cards', props: { people: { $prop: 'people' } }, styles: {} }
        }
      }
    } as unknown as ComponentDefinition;
    let s: ProjectState = { ...start, components: { ...start.components, [section.id]: section } };
    const r = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, definitionId: section.id } as EditOperation]);
    const placed = r.results[0]?.nodeId as string;
    s = applyOperations(r.state, [
      {
        type: 'instance.setListSource',
        owner,
        nodeId: placed,
        prop: 'people',
        source: { query: { ...BY_TITLE, limit: 2 }, fields: { name: 'title' } }
      } as EditOperation
    ]).state;
    const name: ElementRef = { owner, instancePath: [placed, 'cards'], nodeId: 'name', partId: 'name', itemPath: ['en_ines'] };
    expect(entryAt(s, name)?.entry.title).toBe('Ines Park');
    // Past the outer list's limit.
    expect(entryAt(s, { ...name, itemPath: ['en_marcus'] })).toBeNull();
    expect(sectionOf(s, name)).toEqual({ owner, instancePath: [], nodeId: placed });
  });

  it('names the entry of a loop’s row on a page, and in a layout, the layout’s own collection as “this collection”', () => {
    let { s, owner } = teamProject();
    const insert = (o: OwnerRef, op: Record<string, unknown>) => {
      const r = applyOperations(s, [{ owner: o, ...op } as EditOperation]);
      s = r.state;
      return r.results[0]?.nodeId as string;
    };
    const box = insert(owner, { type: 'node.insert', parentId: null, primitive: 'container' });
    const loop = insert(owner, { type: 'node.insert', parentId: box, primitive: 'repeat', query: BY_TITLE });
    const text = insert(owner, { type: 'node.insert', parentId: loop, primitive: 'paragraph', text: 'x' });
    const row: ElementRef = { owner, instancePath: [], nodeId: text, itemPath: ['en_ines'] };
    expect(entryAt(s, row)?.entry.title).toBe('Ines Park');
    expect(entryAt(s, { ...row, itemPath: ['en_dana'] })).toBeNull();
    expect(collectionsShownAt(s, [descOf(s, row)]).map((c) => c.settings.id)).toEqual(['team']);
    expect(collectionsShownAt(s, [descOf(s, { owner, instancePath: [], nodeId: box })])).toEqual([]);
    expect(sectionOf(s, row)).toEqual({ owner, instancePath: [], nodeId: box });

    // Team's own layout lists the other people: "this collection", leaving out the entry whose page it is.
    s = applyOperations(s, [{ type: 'collection.update', collectionId: 'team', template: 'start' } as EditOperation]).state;
    const layout: OwnerRef = { kind: 'template', id: 'team' };
    const others = insert(layout, {
      type: 'node.insert',
      parentId: null,
      primitive: 'repeat',
      query: { collectionId: CURRENT_COLLECTION, excludeCurrent: true }
    });
    const word = insert(layout, { type: 'node.insert', parentId: others, primitive: 'paragraph', text: 'x' });
    const other: ElementRef = { owner: layout, instancePath: [], nodeId: word, itemPath: ['en_marcus'] };
    expect(entryAt(s, other, 'en_hannah')?.collection.settings.id).toBe('team');
    // Shown on Marcus's own page, the list leaves him out.
    expect(entryAt(s, other, 'en_marcus')).toBeNull();
  });

  it('names the entry of an index layout’s row while the first index page lists it', () => {
    let { s } = teamProject();
    s = applyOperations(s, [
      { type: 'collection.update', collectionId: 'team', pages: { detail: true, archive: true }, pageSize: 2 } as EditOperation
    ]).state;
    s = applyOperations(s, [{ type: 'collection.update', collectionId: 'team', archiveTemplate: 'start' } as EditOperation]).state;
    const layout = s.collections.team.settings.archiveTemplate!;
    const loop = Object.values(layout.nodes).find((n) => n.kind === 'repeat') as RepeatNode;
    expect(loop.list).toEqual({ $archive: true });
    const first = archivePages(s).find((p) => p.collectionId === 'team' && !p.term && p.page === 1)!.entryIds;
    const later = ['en_hannah', 'en_ines', 'en_marcus'].filter((id) => !first.includes(id));
    expect([first.length, later.length]).toEqual([2, 1]);
    const row = (id: string): ElementRef => ({
      owner: { kind: 'archive', id: 'team' },
      instancePath: [],
      nodeId: loop.children[0],
      itemPath: [id]
    });
    expect(entryAt(s, row(first[0]))?.entry.id).toBe(first[0]);
    // One on a later page, and a draft, are no row of the first.
    expect(entryAt(s, row(later[0]))).toBeNull();
    expect(entryAt(s, row('en_dana'))).toBeNull();
  });

  it('reads “this collection” of a layout’s connected list as the layout’s own', () => {
    const { s } = teamProject();
    expect(
      listSourceCollection(
        s,
        { kind: 'template', id: 'team' },
        { listSources: { people: { query: { collectionId: CURRENT_COLLECTION }, fields: {} } } },
        'people'
      )?.settings.id
    ).toBe('team');
    expect(
      listSourceCollection(
        s,
        { kind: 'page', id: s.site.homePageId },
        { listSources: { people: { query: { collectionId: CURRENT_COLLECTION }, fields: {} } } },
        'people'
      )
    ).toBeUndefined();
    // Another collection's layout reads its own.
    const more = applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'projects',
        name: 'Projects',
        kind: 'structured',
        singularName: 'Project',
        route: '/work/',
        fields: {}
      } as EditOperation
    ]).state;
    expect(
      listSourceCollection(
        more,
        { kind: 'template', id: 'projects' },
        { listSources: { people: { query: { collectionId: CURRENT_COLLECTION }, fields: {} } } },
        'people'
      )?.settings.id
    ).toBe('projects');
  });
});

describe('Content’s Back', () => {
  const back = (owner: OwnerRef, grid: string, entryId: string): ContentReturn => ({
    opening: 'w',
    view: { kind: 'page', pageId: owner.id },
    section: { owner, instancePath: [], nodeId: grid },
    item: { ref: card(owner, grid, entryId), entryId }
  });

  it('selects the same card again while it still shows the same entry, wherever the order put it', () => {
    const { owner, grid, apply } = teamProject();
    // Hannah renamed to Zoe goes to the end of a list sorted by name: still her card, by her entry.
    const renamed = apply({ type: 'entry.update', collectionId: 'team', entryId: 'en_hannah', title: 'Zoe Wells' } as EditOperation);
    expect(queryEntries(renamed, BY_TITLE).map((e) => e.id)).toEqual(['en_ines', 'en_marcus', 'en_hannah']);
    expect(returnTarget(renamed, back(owner, grid, 'en_hannah'))).toEqual(card(owner, grid, 'en_hannah'));
  });

  it('selects the section once the entry no longer shows there, and nothing once the section is gone', () => {
    const { owner, grid, apply } = teamProject();
    const hidden = apply({ type: 'entry.update', collectionId: 'team', entryId: 'en_hannah', draft: true } as EditOperation);
    expect(returnTarget(hidden, back(owner, grid, 'en_hannah'))).toEqual({ owner, instancePath: [], nodeId: grid });
    const removed = apply({ type: 'node.remove', owner, nodeId: grid } as EditOperation);
    expect(returnTarget(removed, back(owner, grid, 'en_hannah'))).toBeNull();
  });

  it('selects a loop’s section once the row it began on shows that entry no more, though the row itself still resolves', () => {
    let { s, owner } = teamProject();
    const insert = (op: Record<string, unknown>) => {
      const r = applyOperations(s, [{ owner, ...op } as EditOperation]);
      s = r.state;
      return r.results[0]?.nodeId as string;
    };
    const box = insert({ type: 'node.insert', parentId: null, primitive: 'container' });
    const loop = insert({ type: 'node.insert', parentId: box, primitive: 'repeat', query: BY_TITLE });
    const text = insert({ type: 'node.insert', parentId: loop, primitive: 'paragraph', text: 'x' });
    const row: ElementRef = { owner, instancePath: [], nodeId: text, itemPath: ['en_ines'] };
    const from: ContentReturn = {
      opening: 'w',
      view: { kind: 'page', pageId: owner.id },
      section: { owner, instancePath: [], nodeId: box },
      item: { ref: row, entryId: 'en_ines' }
    };
    expect(returnTarget(s, from)).toEqual(row);
    s = applyOperations(s, [{ type: 'entry.update', collectionId: 'team', entryId: 'en_ines', draft: true } as EditOperation]).state;
    expect(refExists(s, row)).toBe(true);
    expect(returnTarget(s, from)).toEqual({ owner, instancePath: [], nodeId: box });
  });

  it('looks for the card as the layout shows on the entry it is shown on now', () => {
    let { s } = teamProject();
    s = applyOperations(s, [{ type: 'collection.update', collectionId: 'team', template: 'start' } as EditOperation]).state;
    const layout: OwnerRef = { kind: 'template', id: 'team' };
    const r = applyOperations(s, [
      {
        owner: layout,
        type: 'node.insert',
        parentId: null,
        primitive: 'repeat',
        query: { collectionId: CURRENT_COLLECTION, excludeCurrent: true }
      } as EditOperation
    ]);
    const others = r.results[0]?.nodeId as string;
    const t = applyOperations(r.state, [
      { owner: layout, type: 'node.insert', parentId: others, primitive: 'paragraph', text: 'x' } as EditOperation
    ]);
    s = t.state;
    const ines: ElementRef = { owner: layout, instancePath: [], nodeId: t.results[0]?.nodeId as string, itemPath: ['en_ines'] };
    const from: ContentReturn = {
      opening: 'w',
      view: { kind: 'layout', collectionId: 'team', entryId: 'en_hannah', archive: false },
      section: { owner: layout, instancePath: [], nodeId: others },
      item: { ref: ines, entryId: 'en_ines' }
    };
    expect(returnTarget(s, from)).toEqual(ines);
    // Shown on Ines's own page now, the list leaves her out.
    expect(returnTarget(s, from, 'en_ines')).toEqual({ owner: layout, instancePath: [], nodeId: others });
  });
});

describe('the drafts a query leaves out', () => {
  it('counts the drafts its filters match, whatever its limit', () => {
    const { apply } = teamProject();
    const s = apply({ type: 'entry.create', collectionId: 'team', entryId: 'en_eve', title: 'Eve Wells' } as EditOperation);
    expect(queryEntries(s, { ...BY_TITLE, limit: 1 }).map((e) => e.id)).toEqual(['en_hannah']);
    expect(queryEntries(s, { ...BY_TITLE, limit: 1 }, {}, { drafts: true }).map((e) => e.id)).toEqual(['en_dana', 'en_eve']);
    expect(
      queryEntries(s, { ...BY_TITLE, where: [{ field: 'title', op: 'contains', value: 'Wells' }] }, {}, { drafts: true }).map((e) => e.id)
    ).toEqual(['en_eve']);
  });
});
