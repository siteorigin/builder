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
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { entryRuleOps, readEntryRule } from '../../src/renderer/src/lib/entry-conditions';
import { checkHeld, readFields } from '@shared/held';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const PANEL_PATH = '../../src/renderer/src/panels/EntryFields';
let Panel: FunctionComponent<{ state: ProjectState; owner: OwnerRef; node: GraphNode }>;

beforeAll(async () => {
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined
  };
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
  default: 'retired',
  options: [
    { value: 'in-stock', label: 'In stock' },
    { value: 'lead-time', label: 'Lead time' },
    { value: 'retired', label: 'Retired' }
  ]
};
const blog = () =>
  run(createStarterState('business', 'Riverside Studio', false), { type: 'collection.create', collectionId: 'posts' }, {
    type: 'collection.update',
    collectionId: 'posts',
    fields: { availability: AVAILABILITY, featured: { type: 'boolean', label: 'Featured', default: false } }
  } as unknown as EditOperation);
const nodes = (s: ProjectState) => s.collections.posts.settings.template.nodes;
const named = (s: ProjectState, name: string) => Object.values(nodes(s)).find((n) => n.name === name) as ElementNode;
const html = (s: ProjectState, node: GraphNode) => renderToStaticMarkup(createElement(Panel, { state: s, owner: POSTS, node }));
/** The value the markup selects in the select with this test id. */
/** Whether the collapse switch of a node is shown, and on: undefined when it is not shown. */
const collapseOn = (markup: string, id: string) =>
  markup
    .match(
      new RegExp(
        `id="entry-field-collapse-${id}"[^>]*aria-checked="(true|false)"|aria-checked="(true|false)"[^>]*id="entry-field-collapse-${id}"`
      )
    )
    ?.slice(1)
    .find(Boolean);
const selected = (markup: string, testId: string) => {
  const select = markup.match(new RegExp(`<select[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)</select>`));
  return select?.[1].match(/<option[^>]*value="([^"]*)"[^>]*selected=""/)?.[1];
};

describe('Entry content Show control', () => {
  it('shows a comparison as one, never as a has-a-value test', () => {
    const s = blog();
    const links = named(s, 'Links');
    const compared = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: links.id,
      field: 'when',
      binding: { $entry: 'field.availability' },
      eq: 'lead-time'
    });
    const node = nodes(compared)[links.id];
    expect(node.when).toEqual({ ref: { $entry: 'field.availability' }, eq: 'lead-time' });
    expect(readEntryRule(node, '$entry')).toEqual({ field: 'field.availability', test: 'eq', value: 'lead-time' });
    const markup = html(compared, node);
    // The field is chosen on its own (#6854), the comparison beside it.
    expect(selected(markup, 'entry-field-when')).toBe('field.availability');
    expect(selected(markup, 'entry-field-when-test')).toBe('eq');
    expect(selected(markup, 'entry-field-when-value')).toBe('lead-time');
    const other = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: links.id,
      field: 'when',
      binding: { $entry: 'field.availability' },
      ne: 'in-stock'
    });
    const otherMarkup = html(other, nodes(other)[links.id]);
    expect(selected(otherMarkup, 'entry-field-when-test')).toBe('ne');
    expect(selected(otherMarkup, 'entry-field-when-value')).toBe('in-stock');
  });

  it('saves each test as the matching condition and reads it back', () => {
    const s = blog();
    const id = named(s, 'Links').id;
    const save = (state: ProjectState, rule: Parameters<typeof entryRuleOps>[3]) =>
      run(state, ...entryRuleOps(POSTS, nodes(state)[id], '$entry', rule));
    let t = save(s, { field: 'title', test: 'set' });
    expect(nodes(t)[id].when).toEqual({ $entry: 'title' });
    expect(readEntryRule(nodes(t)[id], '$entry')).toEqual({ field: 'title', test: 'set' });
    t = save(t, { field: 'field.featured', test: 'eq', value: false });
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
    expect(readEntryRule(nodes(t)[id], '$entry')).toBeNull();
    // Both set (by hand): either choice replaces both.
    const both = run(
      s,
      { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $entry: 'title' } },
      { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'unless', binding: { $entry: 'excerpt' } }
    );
    expect(nodes(save(both, null))[id]).not.toHaveProperty('when');
    expect(nodes(save(both, null))[id]).not.toHaveProperty('unless');
    const replaced = nodes(save(both, { field: 'excerpt', test: 'unset' }))[id];
    expect(replaced.when).toBeUndefined();
    expect(replaced.unless).toEqual({ $entry: 'excerpt' });
    // From "has no value" back to "has a value", the "unless" goes.
    const back = nodes(save(save(s, { field: 'title', test: 'unset' }), { field: 'title', test: 'set' }))[id];
    expect(back).toMatchObject({ when: { $entry: 'title' } });
    expect(back.unless).toBeUndefined();
  });

  it('saves a whole rule even when planned against the node as it was before the last save', () => {
    const s = blog();
    const id = named(s, 'Links').id;
    const shown = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $entry: 'title' } });
    const stale = nodes(shown)[id];
    // "Has no value" chosen, then another field before that was answered: both are planned against `stale`.
    const first = run(shown, ...entryRuleOps(POSTS, stale, '$entry', { field: 'title', test: 'unset' }));
    const second = nodes(run(first, ...entryRuleOps(POSTS, stale, '$entry', { field: 'excerpt', test: 'set' })))[id];
    expect(second.when).toEqual({ $entry: 'excerpt' });
    expect(second.unless).toBeUndefined();
    expect(readEntryRule(second, '$entry')).toEqual({ field: 'excerpt', test: 'set' });
    // A value picked in the control shown for a comparison that a pending save has since moved to "has no value".
    const compared = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: id,
      field: 'when',
      binding: { $entry: 'field.availability' },
      eq: 'in-stock'
    });
    const before = nodes(compared)[id];
    const moved = run(compared, ...entryRuleOps(POSTS, before, '$entry', { field: 'field.availability', test: 'unset' }));
    const picked = nodes(
      run(moved, ...entryRuleOps(POSTS, before, '$entry', { field: 'field.availability', test: 'eq', value: 'lead-time' }))
    )[id];
    expect(picked.when).toEqual({ ref: { $entry: 'field.availability' }, eq: 'lead-time' });
    expect(picked.unless).toBeUndefined();
  });

  it('clears a page loop row’s rule, with nothing set in the other test', () => {
    let s = blog();
    const home: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const loopR = applyOperations(s, [
      { type: 'node.insert', owner: home, parentId: null, primitive: 'repeat', query: { collectionId: 'posts' } } as EditOperation
    ]);
    const box = applyOperations(loopR.state, [
      { type: 'node.insert', owner: home, parentId: loopR.results[0].nodeId as string, primitive: 'container' } as EditOperation
    ]);
    const id = box.results[0].nodeId as string;
    const tree = (st: ProjectState) => st.pages[home.id].nodes;
    s = run(box.state, ...entryRuleOps(home, tree(box.state)[id], '$item', { field: 'field.featured', test: 'eq', value: true }));
    expect(tree(s)[id].when).toEqual({ ref: { $item: 'field.featured' }, eq: true });
    s = run(s, ...entryRuleOps(home, tree(s)[id], '$item', { field: 'field.featured', test: 'unset' }));
    expect(tree(s)[id].when).toBeUndefined();
    expect(tree(s)[id].unless).toEqual({ $item: 'field.featured' });
    s = run(s, ...entryRuleOps(home, tree(s)[id], '$item', null));
    expect(tree(s)[id].when).toBeUndefined();
    expect(tree(s)[id].unless).toBeUndefined();
  });

  it('shows what it cannot read as one rule as set by hand', () => {
    const s = blog();
    const node = structuredClone(named(s, 'Links'));
    node.when = { $entry: 'title' };
    node.unless = { $entry: 'excerpt' };
    expect(readEntryRule(node, '$entry')).toBe('other');
    const markup = html(s, node);
    expect(selected(markup, 'entry-field-when')).toBe('other');
    expect(markup).toMatch(/<option value="other" disabled="" selected="">/);
    expect(markup).not.toContain('entry-field-when-test');
    // A comparison in "unless", or a read of a loop row's field in the layout itself.
    delete node.when;
    node.unless = { ref: { $entry: 'field.availability' }, eq: 'lead-time' };
    expect(readEntryRule(node, '$entry')).toBe('other');
    node.unless = { ref: { $entry: 'field.availability' }, ne: 'lead-time' };
    expect(readEntryRule(node, '$entry')).toBe('other');
    delete node.unless;
    node.when = { $item: 'title' };
    expect(readEntryRule(node, '$entry')).toBe('other');
    expect(selected(html(s, node), 'entry-field-when')).toBe('other');
    expect(node.when).toEqual({ $item: 'title' });
  });

  it('lets a layout’s container hide when everything inside is hidden', () => {
    const s = blog();
    const links = named(s, 'Links');
    expect(links.collapseEmpty).toBe(true);
    expect(collapseOn(html(s, links), links.id)).toBe('true');
    const off = run(s, { type: 'node.setContent', owner: POSTS, nodeId: links.id, field: 'collapseEmpty', value: false });
    expect(nodes(off)[links.id]).not.toHaveProperty('collapseEmpty');
    expect(collapseOn(html(off, nodes(off)[links.id]), links.id)).toBe('false');
    const on = run(off, { type: 'node.setContent', owner: POSTS, nodeId: links.id, field: 'collapseEmpty', value: true });
    expect(nodes(on)[links.id]).toMatchObject({ collapseEmpty: true });
    // Only a container has one.
    const text = Object.values(nodes(s)).find((n) => n.kind === 'text')!;
    expect(html(s, text)).not.toContain('entry-field-collapse');
    expect(() => run(s, { type: 'node.setContent', owner: POSTS, nodeId: text.id, field: 'collapseEmpty', value: true })).toThrow(
      /Only containers/
    );
    // Grouping what it holds, the new container hides with it, so the outer one still can.
    const child = links.children[0];
    const wrapped = applyOperations(s, [{ type: 'node.wrap', owner: POSTS, nodeIds: [child], primitive: 'stack' } as EditOperation]);
    expect(nodes(wrapped.state)[wrapped.results[0].nodeId as string]).toMatchObject({ collapseEmpty: true });
  });

  it('shows a has-no-value test, and literals that read as absent, as what they are', () => {
    const s = blog();
    const id = named(s, 'Links').id;
    const without = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'unless', binding: { $entry: 'field.featured' } });
    let markup = html(without, nodes(without)[id]);
    // Has or has no value is the field's test, with no value beside it; a yes/no field's says on or off (off is no value).
    expect(selected(markup, 'entry-field-when')).toBe('field.featured');
    expect(selected(markup, 'entry-field-when-test')).toBe('unset');
    expect(markup).toContain('<option value="unset" selected="">is off</option>');
    expect(markup).not.toContain('entry-field-when-value');
    // Off is a value: "is not off" or "is off" never reads as "has a value", which off fails.
    const notOff = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: id,
      field: 'when',
      binding: { $entry: 'field.featured' },
      ne: false
    });
    markup = html(notOff, nodes(notOff)[id]);
    expect(selected(markup, 'entry-field-when')).toBe('field.featured');
    expect(selected(markup, 'entry-field-when-test')).toBe('ne');
    expect(selected(markup, 'entry-field-when-value')).toBe('off');
    const on = run(s, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: id,
      field: 'when',
      binding: { $entry: 'field.featured' },
      eq: true
    });
    markup = html(on, nodes(on)[id]);
    expect(selected(markup, 'entry-field-when-test')).toBe('eq');
    expect(selected(markup, 'entry-field-when-value')).toBe('on');
    // Zero is a number compared with, saved and read back as zero.
    const zero = run(s, ...entryRuleOps(POSTS, nodes(s)[id], '$entry', { field: 'readingTime', test: 'eq', value: 0 }));
    expect(nodes(zero)[id].when).toEqual({ ref: { $entry: 'readingTime' }, eq: 0 });
    expect(readEntryRule({ ...nodes(s)[id], when: { ref: { $entry: 'readingTime' }, eq: 0 } } as GraphNode, '$entry')).toEqual({
      field: 'readingTime',
      test: 'eq',
      value: 0
    });
    // Rich text, a link or a picture is only ever tested for having a value.
    const image = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $entry: 'featuredImage' } });
    markup = html(image, nodes(image)[id]);
    expect(selected(markup, 'entry-field-when')).toBe('featuredImage');
    expect(selected(markup, 'entry-field-when-test')).toBe('set');
    const tests = markup.match(/<select[^>]*data-testid="entry-field-when-test"[^>]*>([\s\S]*?)<\/select>/)![1];
    expect([...tests.matchAll(/value="([^"]*)"/g)].map((m) => m[1])).toEqual(['set', 'unset']);
  });

  it('offers the visibility switch for an archive row and the page group holding a list', () => {
    const s = run(blog(), { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' });
    const archive: OwnerRef = { kind: 'archive', id: 'posts' };
    const tree = s.collections.posts.settings.archiveTemplate!;
    const loop = Object.values(tree.nodes).find((n) => n.kind === 'repeat');
    if (loop?.kind !== 'repeat') throw new Error('Expected an archive loop');
    const add = applyOperations(s, [{ type: 'node.insert', owner: archive, parentId: loop.id, primitive: 'container' }]);
    const id = add.results[0].nodeId as string;
    const view = (state: ProjectState, owner: OwnerRef, node: GraphNode) =>
      renderToStaticMarkup(createElement(Panel, { state, owner, node }));
    const changed = run(add.state, { type: 'node.setContent', owner: archive, nodeId: id, field: 'collapseEmpty', value: true });
    expect(collapseOn(view(changed, archive, changed.collections.posts.settings.archiveTemplate!.nodes[id]), id)).toBe('true');
    const owner: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const page = applyOperations(s, [{ type: 'node.insert', owner, parentId: null, primitive: 'container' }]);
    const parentId = page.results[0].nodeId as string;
    const outer = (state: ProjectState) => view(state, owner, state.pages[owner.id].nodes[parentId]);
    expect(collapseOn(outer(page.state), parentId)).toBeUndefined();
    const withList = run(page.state, { type: 'node.insert', owner, parentId, primitive: 'repeat', query: { collectionId: 'posts' } });
    expect(collapseOn(outer(withList), parentId)).toBe('false');
  });

  it('reads a collection loop row’s field the same way', () => {
    let s = blog();
    const loopR = applyOperations(s, [
      { type: 'node.insert', owner: POSTS, parentId: null, primitive: 'repeat', query: { collectionId: 'posts' } } as EditOperation
    ]);
    const loop = loopR.results[0].nodeId as string;
    const box = applyOperations(loopR.state, [
      { type: 'node.insert', owner: POSTS, parentId: loop, primitive: 'container' } as EditOperation
    ]);
    s = box.state;
    const id = box.results[0].nodeId as string;
    s = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $item: 'field.featured' }, eq: false });
    const markup = html(s, nodes(s)[id]);
    expect(selected(markup, 'entry-field-when')).toBe('field.featured');
    expect(selected(markup, 'entry-field-when-test')).toBe('eq');
    expect(selected(markup, 'entry-field-when-value')).toBe('off');
    // A row is settled as the page renders, after the layout's containers: one repeated for each entry never collapses.
    expect(markup).not.toContain('entry-field-collapse');
    expect(() => run(s, { type: 'node.setContent', owner: POSTS, nodeId: id, field: 'collapseEmpty', value: true })).toThrow(
      /repeated for each entry/
    );
    // One moved in with it on shows its switch, and can be turned off.
    const stranded = structuredClone(s);
    (nodes(stranded)[id] as ElementNode).collapseEmpty = true;
    expect(collapseOn(html(stranded, nodes(stranded)[id]), id)).toBe('true');
    expect(
      nodes(run(stranded, { type: 'node.setContent', owner: POSTS, nodeId: id, field: 'collapseEmpty', value: false }))[id]
    ).not.toHaveProperty('collapseEmpty');
    const t = entryRuleOps(POSTS, nodes(s)[id], '$item', { field: 'field.availability', test: 'ne', value: 'in-stock' });
    expect(nodes(run(s, ...t))[id].when).toEqual({ ref: { $item: 'field.availability' }, ne: 'in-stock' });
  });

  it('leaves out a layout container whose items an entry’s value hides', () => {
    let s = blog();
    const r = applyOperations(s, [{ type: 'node.insert', owner: POSTS, parentId: null, primitive: 'container' } as EditOperation]);
    const box = r.results[0].nodeId as string;
    const p = applyOperations(r.state, [
      { type: 'node.insert', owner: POSTS, parentId: box, primitive: 'paragraph', text: 'Made to order' } as EditOperation
    ]);
    const note = p.results[0].nodeId as string;
    s = run(
      p.state,
      { type: 'node.setBinding', owner: POSTS, nodeId: note, field: 'when', binding: { $entry: 'field.availability' }, eq: 'lead-time' },
      { type: 'node.setContent', owner: POSTS, nodeId: box, field: 'anchor', value: 'lead-box' },
      { type: 'node.setContent', owner: POSTS, nodeId: box, field: 'collapseEmpty', value: true },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_lead',
        title: 'Oak table',
        slug: 'oak-table',
        draft: false,
        values: { availability: 'lead-time' }
      },
      {
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_stock',
        title: 'Ash stool',
        slug: 'ash-stool',
        draft: false,
        values: { availability: 'in-stock' }
      }
    );
    const files = generateProject(publishedState(s));
    const page = (slug: string) => [...files].find(([path]) => path.endsWith(`/${slug}/+page.svelte`))![1];
    expect(page('oak-table')).toContain('Made to order');
    expect(page('oak-table')).toContain('id={"lead-box"}');
    expect(page('ash-stool')).not.toContain('Made to order');
    expect(page('ash-stool')).not.toContain('id={"lead-box"}');
    // Turned off, the empty container stays, spacing and all.
    const kept = generateProject(
      publishedState(run(s, { type: 'node.setContent', owner: POSTS, nodeId: box, field: 'collapseEmpty', value: false }))
    );
    const keptStool = [...kept].find(([path]) => path.endsWith('/ash-stool/+page.svelte'))![1];
    expect(keptStool).toContain('id={"lead-box"}');
    expect(keptStool).not.toContain('Made to order');
  });

  it('guards a value typed for a layout’s comparison like one typed for a component’s', () => {
    const s = blog();
    const id = named(s, 'Links').id;
    const base = run(s, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'when', binding: { $entry: 'title' }, eq: 'Draft' });
    const ops = entryRuleOps(POSTS, nodes(base)[id], '$entry', { field: 'title', test: 'eq', value: 'Ready' });
    // The typed comparison first (what the edit is known by), then the other slot it clears.
    expect(ops.map((o) => (o as { field: string }).field)).toEqual(['when', 'unless']);
    const reads = readFields(base, ops)!;
    expect(reads.map((r) => r.found)).toEqual([true, true]);
    const before = reads.map((r) => (r.found ? r.value : undefined));
    expect(checkHeld(base, ops, before)).toEqual({ kind: 'apply' });
    // Changed meanwhile (another window, the AI) in either slot, it is not written over.
    const moved = run(base, {
      type: 'node.setBinding',
      owner: POSTS,
      nodeId: id,
      field: 'when',
      binding: { $entry: 'title' },
      eq: 'Elsewhere'
    });
    expect(checkHeld(moved, ops, before)).toMatchObject({ kind: 'changed' });
    const added = run(base, { type: 'node.setBinding', owner: POSTS, nodeId: id, field: 'unless', binding: { $entry: 'excerpt' } });
    expect(checkHeld(added, ops, before)).toMatchObject({ kind: 'changed' });
    // A clear on its own stays a gesture, never held.
    expect(readFields(base, entryRuleOps(POSTS, nodes(base)[id], '$entry', null))).toBeNull();
  });
});
