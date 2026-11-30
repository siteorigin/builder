/**
 * Entry content's Show control (#2310): a layout element shown only on entries whose field is (or is not) one value
 * reads as that comparison, never as a plain "has a value" test, and saving a rule there never drops a comparison
 * silently. A layout's containers can also hide when everything inside them is hidden.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ElementNode, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { generateProject, publishedState } from '@generator/index';
import { entryRuleOps, readEntryRule } from '../../src/renderer/src/lib/entry-conditions';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/EntryFields';
let Panel: FunctionComponent<{ state: ProjectState; owner: OwnerRef; node: GraphNode }>;

beforeAll(async () => {
  (globalThis as unknown as { localStorage: unknown }).localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  (globalThis as unknown as { window: unknown }).window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
    builder: { platform: 'test' }
  };
  Panel = (await import(PANEL_PATH)).EntryFieldsSection;
});

const POSTS: OwnerRef = { kind: 'template', id: 'posts' };
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const AVAILABILITY = {
  type: 'enum',
  label: 'Availability status',
  default: 'in-stock',
  options: [
    { value: 'in-stock', label: 'In stock' },
    { value: 'lead-time', label: 'Lead time' }
  ]
};
const blog = () =>
  run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.update', collectionId: 'posts', fields: { availability: AVAILABILITY, featured: { type: 'boolean', label: 'Featured', default: false } } } as unknown as EditOperation
  );
const nodes = (s: ProjectState) => s.collections.posts.settings.template.nodes;
const named = (s: ProjectState, name: string) => Object.values(nodes(s)).find((n) => n.name === name) as ElementNode;
const html = (s: ProjectState, node: GraphNode) => renderToStaticMarkup(createElement(Panel, { state: s, owner: POSTS, node }));
/** The value the markup selects in the select with this test id. */
const selected = (markup: string, testId: string) => {
  const select = markup.match(new RegExp(`<select[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)</select>`));
  return select?.[1].match(/<option[^>]*value="([^"]*)"[^>]*selected=""/)?.[1];
};

describe('Entry content Show control', () => {
  it('shows a comparison as one, never as a has-a-value test', () => {
    const s = blog();
    const links = named(s, 'Links');
    const compared = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: links.id, field: 'when', binding: { $entry: 'field.availability' }, eq: 'lead-time' });
    const node = nodes(compared)[links.id];
    expect(node.when).toEqual({ ref: { $entry: 'field.availability' }, eq: 'lead-time' });
    expect(readEntryRule(node, '$entry')).toEqual({ field: 'field.availability', test: 'eq', value: 'lead-time' });
    const markup = html(compared, node);
    expect(selected(markup, 'entry-field-when')).toBe('field.availability');
    expect(selected(markup, 'entry-field-when-test')).toBe('eq');
    expect(selected(markup, 'entry-field-when-value')).toBe('lead-time');
    expect(markup).not.toMatch(/value="with:field\.availability"[^>]*selected/);
  });

  it('saves each test as the matching condition and reads it back', () => {
    const s = blog();
    const id = named(s, 'Links').id;
    const save = (state: ProjectState, rule: Parameters<typeof entryRuleOps>[3]) => run(state, ...entryRuleOps(POSTS, nodes(state)[id], '$entry', rule));
    let t = save(s, { field: 'field.featured', test: 'eq', value: false });
    expect(nodes(t)[id]).toMatchObject({ when: { ref: { $entry: 'field.featured' }, eq: false } });
    expect(nodes(t)[id].unless).toBeUndefined();
    t = save(t, { field: 'field.availability', test: 'unset' });
    expect(nodes(t)[id].when).toBeUndefined();
    expect(nodes(t)[id].unless).toEqual({ $entry: 'field.availability' });
    expect(readEntryRule(nodes(t)[id], '$entry')).toEqual({ field: 'field.availability', test: 'unset' });
    t = save(t, { field: 'field.availability', test: 'ne', value: 'in-stock' });
    expect(nodes(t)[id]).toMatchObject({ when: { ref: { $entry: 'field.availability' }, ne: 'in-stock' } });
    expect(nodes(t)[id].unless).toBeUndefined();
    t = save(t, null);
    expect(nodes(t)[id].when).toBeUndefined();
    expect(nodes(t)[id].unless).toBeUndefined();
  });

  it('shows what it cannot read as one rule as set elsewhere', () => {
    const s = blog();
    const node = structuredClone(named(s, 'Links'));
    node.when = { $entry: 'title' };
    node.unless = { ref: { $entry: 'field.availability' }, eq: 'lead-time' };
    expect(readEntryRule(node, '$entry')).toBe('other');
    expect(selected(html(s, node), 'entry-field-when')).toBe('other');
    delete node.when;
    expect(readEntryRule(node, '$entry')).toBe('other');
  });

  it('lets a layout’s container hide when everything inside is hidden', () => {
    const s = blog();
    const links = named(s, 'Links');
    expect(html(s, links)).toContain(`id="entry-field-collapse-${links.id}"`);
    const off = run(s, { type: 'node.setContent', owner: POSTS, nodeId: links.id, field: 'collapseEmpty', value: false });
    expect(nodes(off)[links.id]).not.toHaveProperty('collapseEmpty');
    const on = run(off, { type: 'node.setContent', owner: POSTS, nodeId: links.id, field: 'collapseEmpty', value: true });
    expect(nodes(on)[links.id]).toMatchObject({ collapseEmpty: true });
  });

  it('shows a has-no-value test, and literals that read as absent, as what they are', () => {
    const s = blog();
    const id = named(s, 'Links').id;
    const without = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'unless', binding: { $entry: 'field.featured' } });
    let markup = html(without, nodes(without)[id]);
    expect(selected(markup, 'entry-field-when')).toBe('field.featured');
    expect(selected(markup, 'entry-field-when-test')).toBe('unset');
    // Off is a value: "is off" never reads as "has a value", which off would fail.
    const off = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $entry: 'field.featured' }, ne: false });
    markup = html(off, nodes(off)[id]);
    expect(selected(markup, 'entry-field-when-test')).toBe('ne');
    expect(selected(markup, 'entry-field-when-value')).toBe('off');
    expect(readEntryRule({ ...nodes(s)[id], when: { ref: { $entry: 'readingTime' }, eq: 0 } } as GraphNode, '$entry')).toEqual({ field: 'readingTime', test: 'eq', value: 0 });
    // Rich text, a link or a picture is only ever tested for having a value.
    const image = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $entry: 'featuredImage' } });
    markup = html(image, nodes(image)[id]);
    expect(markup).toMatch(/data-testid="entry-field-when-test"/);
    expect(markup).not.toMatch(/<option value="eq">/);
  });

  it('reads a collection loop row’s field the same way', () => {
    let s = blog();
    const loopR = applyOperations(s, [{ type: 'node.insert', owner: POSTS, parentId: null, primitive: 'repeat', query: { collectionId: 'posts' } } as EditOperation]);
    const loop = loopR.results[0].nodeId as string;
    const box = applyOperations(loopR.state, [{ type: 'node.insert', owner: POSTS, parentId: loop, primitive: 'container' } as EditOperation]);
    s = box.state;
    const id = box.results[0].nodeId as string;
    s = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $item: 'field.featured' }, eq: false });
    const markup = html(s, nodes(s)[id]);
    expect(selected(markup, 'entry-field-when')).toBe('field.featured');
    expect(selected(markup, 'entry-field-when-test')).toBe('eq');
    expect(selected(markup, 'entry-field-when-value')).toBe('off');
    // A row is settled as the page renders, after the layout's containers: one repeated for each entry never collapses.
    expect(markup).not.toContain('entry-field-collapse');
    expect(() => run(s, { type: 'node.setContent', owner: POSTS, nodeId: id, field: 'collapseEmpty', value: true })).toThrow(/repeated for each entry/);
    const t = entryRuleOps(POSTS, nodes(s)[id], '$item', { field: 'field.availability', test: 'ne', value: 'in-stock' });
    expect(nodes(run(s, ...t))[id].when).toEqual({ ref: { $item: 'field.availability' }, ne: 'in-stock' });
  });

  it('leaves out a layout container whose items an entry’s value hides', () => {
    let s = blog();
    const r = applyOperations(s, [{ type: 'node.insert', owner: POSTS, parentId: null, primitive: 'container' } as EditOperation]);
    const box = r.results[0].nodeId as string;
    const p = applyOperations(r.state, [{ type: 'node.insert', owner: POSTS, parentId: box, primitive: 'paragraph', text: 'Made to order' } as EditOperation]);
    const note = p.results[0].nodeId as string;
    s = run(
      p.state,
      { type: 'node.setBinding', owner: POSTS, nodeId: note, field: 'when', binding: { $entry: 'field.availability' }, eq: 'lead-time' },
      { type: 'node.setContent', owner: POSTS, nodeId: box, field: 'anchor', value: 'lead-box' },
      { type: 'node.setContent', owner: POSTS, nodeId: box, field: 'collapseEmpty', value: true },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_lead', title: 'Oak table', slug: 'oak-table', draft: false, values: { availability: 'lead-time' } },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_stock', title: 'Ash stool', slug: 'ash-stool', draft: false, values: { availability: 'in-stock' } }
    );
    const files = generateProject(publishedState(s));
    const page = (slug: string) => [...files].find(([path]) => path.endsWith(`/${slug}/+page.svelte`))![1];
    expect(page('oak-table')).toContain('Made to order');
    expect(page('oak-table')).toContain('id={"lead-box"}');
    expect(page('ash-stool')).not.toContain('Made to order');
    expect(page('ash-stool')).not.toContain('id={"lead-box"}');
    // Turned off, the empty container stays, spacing and all.
    const kept = generateProject(publishedState(run(s, { type: 'node.setContent', owner: POSTS, nodeId: box, field: 'collapseEmpty', value: false })));
    expect([...kept].find(([path]) => path.endsWith('/ash-stool/+page.svelte'))![1]).toContain('id={"lead-box"}');
  });
});
