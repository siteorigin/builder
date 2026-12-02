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
import { applyOperations } from '@engine/apply';
import { generateProject } from '@generator/index';
import { CURRENT_COLLECTION, queryEntries } from '@shared/collection-query';
import { itemOverrideClass } from '@shared/item-styles';
import { entryAt, listSourceCollection, sectionSources, type ContentReturn } from '../../src/renderer/src/lib/entry-source';
import { returnTarget, sectionOf } from '../../src/renderer/src/lib/collection-jumps';
import { descOf, isCodePart, refExists, selectionFromChain } from '../../src/renderer/src/lib/model';
import { chainOf } from '../../src/renderer/src/lib/payload';
import { elementMenu } from '../../src/renderer/src/lib/element-menu';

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
  apply({ type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured', singularName: 'Team member', route: '/team/', fields: { role: { type: 'string', label: 'Role' } } } as EditOperation);
  for (const [entryId, title] of [
    ['en_hannah', 'Hannah Wells'],
    ['en_marcus', 'Marcus Lee'],
    ['en_ines', 'Ines Park']
  ])
    apply({ type: 'entry.create', collectionId: 'team', entryId, title, draft: false } as EditOperation);
  apply({ type: 'entry.create', collectionId: 'team', entryId: 'en_dana', title: 'Dana Draft' } as EditOperation);
  const grid = apply({ type: 'node.insert', owner, parentId: null, componentId: 'team.grid' } as EditOperation);
  apply({ type: 'instance.setListSource', owner, nodeId: grid, prop: 'people', source: { query: BY_TITLE, fields: { name: 'title', role: 'field.role' } } } as EditOperation);
  return { s, owner, grid, apply: (...ops: EditOperation[]) => (apply(...ops), s) };
}

/** Every `so_oi` map a generated file hands a placement, merged. */
function itemClasses(file: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const m of file.matchAll(/so_oi=\{(\{.*?\}\})\}/g)) Object.assign(out, JSON.parse(m[1]));
  return out;
}

const card = (owner: OwnerRef, grid: string, entryId: string): ElementRef => ({ owner, instancePath: [grid], nodeId: 'card', partId: 'card', itemPath: [entryId] });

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
    for (const [path, text] of clean) if (typeof text === 'string') expect(text.includes(itemOverrideClass(grid, 'card', 'en_hannah')), path).toBe(false);
  });

  it('picks one card by the entry it shows, and names that entry', () => {
    const { s, owner, grid } = teamProject();
    const hannah = card(owner, grid, 'en_hannah');
    expect(isCodePart(s, hannah)).toBe(true);
    expect(refExists(s, hannah)).toBe(true);
    const desc = descOf(s, hannah);
    expect(desc.partItem).toBe('en_hannah');
    const chain = chainOf([{ ...desc, tag: 'li' }, { ...descOf(s, { owner, instancePath: [], nodeId: grid }), code: true }]);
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
    const two = apply({ type: 'instance.setListSource', owner, nodeId: grid, prop: 'people', source: { query: { ...BY_TITLE, limit: 2 }, fields: { name: 'title' } } } as EditOperation);
    // By name: Hannah, Ines, then Marcus, who no longer shows.
    expect(entryAt(two, card(owner, grid, 'en_ines'))?.entry.id).toBe('en_ines');
    expect(entryAt(two, card(owner, grid, 'en_marcus'))).toBeNull();
    expect(refExists(two, card(owner, grid, 'en_marcus'))).toBe(false);
    // Its own items, once it shows them again, are no entries.
    const own = apply({ type: 'instance.setListSource', owner, nodeId: grid, prop: 'people', source: null } as EditOperation);
    const item = (own.pages[owner.id].nodes[grid] as { props: { people?: Array<{ id: string }> } }).props.people ?? (own.components[(own.pages[owner.id].nodes[grid] as { definitionId: string }).definitionId].properties.people as { default: Array<{ id: string }> }).default;
    expect(entryAt(own, card(owner, grid, item[0].id))).toBeNull();
  });

  it('lists the collection each list of a section shows, none for one whose collection is gone', () => {
    const { s, owner, grid } = teamProject();
    const node = s.pages[owner.id].nodes[grid];
    expect(node.kind === 'instance' && sectionSources(s, owner, node).map((x) => [x.prop, x.collection.settings.id])).toEqual([['people', 'team']]);
    // Gone from the files on disk (the editor refuses removing a collection a list reads): its source problem says so.
    const gone = structuredClone(s);
    delete gone.collections.team;
    expect(node.kind === 'instance' && sectionSources(gone, owner, node)).toEqual([]);
    expect(entryAt(gone, card(owner, grid, 'en_hannah'))).toBeNull();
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
      properties: { people: { type: 'list', label: 'People', itemLabel: 'Person', titleField: 'name', fields: { name: { type: 'string', label: 'Name', default: '' } }, default: [{ id: 'p1', name: 'Someone' }] } },
      parts: { root: { nodeId: 'root', label: 'Section' }, card: { nodeId: 'card', label: 'Card' }, name: { nodeId: 'name', label: 'Name' } },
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
    s = applyOperations(s, [{ type: 'instance.setListSource', owner: t.owner, nodeId: placed, prop: 'people', source: { query: BY_TITLE, fields: { name: 'title' } } } as EditOperation]).state;
    return { s, owner: t.owner, placed };
  }

  it('names the entry of a design’s card, and none for the design’s own items', () => {
    const { s, owner, placed } = managed();
    const name: ElementRef = { owner, instancePath: [placed], nodeId: 'name', partId: 'name', itemPath: ['en_marcus'] };
    expect(entryAt(s, name)?.entry.title).toBe('Marcus Lee');
    expect(entryAt(s, { ...name, nodeId: 'card', partId: 'card' })?.entry.id).toBe('en_marcus');
    expect(entryAt(s, { ...name, itemPath: ['p1'] })).toBeNull();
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
    expect(sectionOf(s, row)).toEqual({ owner, instancePath: [], nodeId: box });

    // Team's own layout lists the other people: "this collection", leaving out the entry whose page it is.
    s = applyOperations(s, [{ type: 'collection.update', collectionId: 'team', template: 'start' } as EditOperation]).state;
    const layout: OwnerRef = { kind: 'template', id: 'team' };
    const others = insert(layout, { type: 'node.insert', parentId: null, primitive: 'repeat', query: { collectionId: CURRENT_COLLECTION, excludeCurrent: true } });
    const word = insert(layout, { type: 'node.insert', parentId: others, primitive: 'paragraph', text: 'x' });
    const other: ElementRef = { owner: layout, instancePath: [], nodeId: word, itemPath: ['en_marcus'] };
    expect(entryAt(s, other, 'en_hannah')?.collection.settings.id).toBe('team');
    // Shown on Marcus's own page, the list leaves him out.
    expect(entryAt(s, other, 'en_marcus')).toBeNull();
  });

  it('reads “this collection” of a layout’s connected list as the layout’s own', () => {
    const { s } = teamProject();
    expect(listSourceCollection(s, { kind: 'template', id: 'team' }, { listSources: { people: { query: { collectionId: CURRENT_COLLECTION }, fields: {} } } }, 'people')?.settings.id).toBe('team');
    expect(listSourceCollection(s, { kind: 'page', id: s.site.homePageId }, { listSources: { people: { query: { collectionId: CURRENT_COLLECTION }, fields: {} } } }, 'people')).toBeUndefined();
  });
});

describe('Content’s Back', () => {
  const back = (owner: OwnerRef, grid: string, entryId: string): ContentReturn => ({ opening: 'w', view: { kind: 'page', pageId: owner.id }, section: { owner, instancePath: [], nodeId: grid }, item: { ref: card(owner, grid, entryId), entryId } });

  it('selects the same card again while it still shows the same entry, wherever the order put it', () => {
    const { owner, grid, apply } = teamProject();
    // Hannah renamed to Zoe goes to the end of a list sorted by name: still her card, by her entry.
    const renamed = apply({ type: 'entry.update', collectionId: 'team', entryId: 'en_hannah', title: 'Zoe Wells' } as EditOperation);
    expect(returnTarget(renamed, back(owner, grid, 'en_hannah'))).toEqual(card(owner, grid, 'en_hannah'));
  });

  it('selects the section once the entry no longer shows there, and nothing once the section is gone', () => {
    const { owner, grid, apply } = teamProject();
    const hidden = apply({ type: 'entry.update', collectionId: 'team', entryId: 'en_hannah', draft: true } as EditOperation);
    expect(returnTarget(hidden, back(owner, grid, 'en_hannah'))).toEqual({ owner, instancePath: [], nodeId: grid });
    const removed = apply({ type: 'node.remove', owner, nodeId: grid } as EditOperation);
    expect(returnTarget(removed, back(owner, grid, 'en_hannah'))).toBeNull();
  });
});

describe('the drafts a query leaves out', () => {
  it('counts the drafts its filters match, before its limit', () => {
    const { s } = teamProject();
    expect(queryEntries(s, { ...BY_TITLE, limit: 1 }).map((e) => e.id)).toEqual(['en_hannah']);
    expect(queryEntries(s, { ...BY_TITLE, limit: 1 }, {}, { drafts: true }).map((e) => e.id)).toEqual(['en_dana']);
    expect(queryEntries(s, { ...BY_TITLE, where: [{ field: 'title', op: 'contains', value: 'Wells' }] }, {}, { drafts: true })).toEqual([]);
  });
});

describe('the canvas menu', () => {
  it('puts a card’s Edit entry after Edit text, before the way to its section', () => {
    const item = (label: string) => ({ label, onSelect: () => undefined });
    const parts = { heading: { heading: 'Card' }, editText: [item('Edit text')], selectParent: [item('Select Team')], inspect: item('Inspect'), ask: item('Edit with AI…'), style: [], structure: [], lock: [] };
    const labels = (entry?: ReturnType<typeof item>[]) => elementMenu({ ai: false, structure: false }, { ...parts, entry }).map((m) => ('label' in m ? m.label : 'heading' in m ? m.heading : '-'));
    expect(labels([item('Edit Hannah Wells')])).toEqual(['Card', 'Edit text', 'Edit Hannah Wells', 'Select Team', 'Inspect']);
    expect(labels()).toEqual(['Card', 'Edit text', 'Select Team', 'Inspect']);
  });
});
