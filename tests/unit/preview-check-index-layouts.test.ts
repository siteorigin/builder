/**
 * A collection's index layout or ready-made layout the run changed is checked on its index, by its address (#2850),
 * and its other archive pages are said to be unchecked; one whose index the website has not got says so.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { PreviewCheck, checksReached, visibleReach } from '@agent/preview-check';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = () =>
  run(createStarterState('business', 'Riverside Studio', false), { type: 'collection.create', collectionId: 'posts' }, {
    type: 'collection.create',
    collectionId: 'studies',
    name: 'Studies',
    kind: 'structured',
    hasBody: false,
    pages: { detail: true, archive: true },
    route: '/studies/'
  } as EditOperation);
/** The collection's index given a layout of its own: one section. */
const design = (collectionId: string): EditOperation =>
  ({
    type: 'collection.update',
    collectionId,
    archiveTemplate: { rootIds: ['n_arch1'], nodes: { n_arch1: { id: 'n_arch1', kind: 'element', tag: 'section', children: [] } } }
  }) as EditOperation;
/** A style change to the root of a collection's index layout. */
const restyle = (collectionId: string): EditOperation => ({
  type: 'node.setStyle',
  owner: { kind: 'archive', id: collectionId },
  nodeId: 'n_arch1',
  scope: 'base',
  property: 'paddingBlock',
  value: '2rem'
});
const preset = (collectionId: string): EditOperation =>
  ({ type: 'collection.update', collectionId, archivePreset: { layout: 'grid', columns: 3 } }) as EditOperation;

/** What a run's final check measures and the card rows it says it could not check, after landing each batch. */
function planned(s: ProjectState, ...batches: EditOperation[][]) {
  const check = new PreviewCheck(s, 'Tidy the index');
  let state = s;
  for (const ops of batches) {
    const after = run(state, ...ops);
    check.landed(ops, state, after);
    state = after;
  }
  const plan = check.plan(state);
  return {
    pages: [...new Set(plan.targets.map((t) => t.pageId))],
    widths: plan.targets.map((t) => t.viewport),
    unchecked: plan.unchecked.map((r) => r.text),
    check,
    state
  };
}

describe('a changed index layout in the preview check', () => {
  it('names the collection whose index changed', () => {
    const s = run(site(), design('studies'));
    expect([...visibleReach([restyle('studies')], s).unreachable]).toEqual(['index:studies']);
    expect([...visibleReach([design('posts')], s).unreachable]).toEqual(['index:posts']);
    expect([...visibleReach([preset('studies')], s).unreachable]).toEqual(['index:studies']);
    // A collection made with a ready-made layout chosen for its index.
    const made = {
      type: 'collection.create',
      collectionId: 'cases',
      name: 'Cases',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/cases/',
      archivePreset: { layout: 'grid', columns: 3 }
    } as EditOperation;
    expect([...visibleReach([made], s).unreachable]).toEqual(['index:cases']);
    expect(planned(s, [made]).pages).toEqual(['/cases/']);
  });

  it('measures the changed index by its address instead of leaving it unchecked', () => {
    const s = site();
    const r = planned(s, [design('studies')], [restyle('studies')]);
    expect(r.pages).toEqual(['/studies/']);
    // Once per width, however often it changed.
    expect(r.widths).toEqual(['desktop']);
    expect(r.unchecked).toEqual([]);
    // A ready-made layout chosen for the blog's index is measured at /blog/, once however often it changed.
    const blog = planned(s, [preset('posts')], [preset('posts')]);
    expect(blog.pages).toEqual(['/blog/']);
    expect(blog.unchecked).toEqual([]);
    // Phone width is measured too when the request asks for it.
    const phone = new PreviewCheck(s, 'Check /studies/ on phones');
    const after = run(s, design('studies'));
    phone.landed([design('studies')], s, after);
    expect(phone.plan(after).targets).toContainEqual({ pageId: '/studies/', viewport: 'phone' });
  });

  it('says the other archive pages showing the layout are unchecked', () => {
    let s = run(site(), {
      type: 'collection.update',
      collectionId: 'posts',
      taxonomies: { categories: { label: 'Categories', terms: { news: { label: 'News' } } } }
    } as EditOperation);
    s = run(s, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_p1',
      title: 'Opening day',
      publishedAt: '2026-01-02',
      draft: false,
      terms: { categories: ['news'] }
    } as EditOperation);
    const r = planned(s, [design('posts')]);
    expect(r.pages).toEqual(['/blog/']);
    expect(r.unchecked).toEqual(["Didn't check the other Posts archive pages that show the changed index layout in the preview."]);
  });

  it('says so for a collection whose index the website has not got, and nothing for one removed', () => {
    const s = run(site(), design('studies'));
    const off = planned(
      s,
      [restyle('studies')],
      [{ type: 'collection.update', collectionId: 'studies', pages: { detail: true, archive: false } } as EditOperation]
    );
    expect(off).toMatchObject({
      pages: [],
      unchecked: ["Didn't check the changed Studies index layout in the preview: the website has no index page for it."]
    });
    expect(planned(s, [restyle('studies')], [{ type: 'collection.remove', collectionId: 'studies' } as EditOperation])).toMatchObject({
      pages: [],
      unchecked: []
    });
  });

  it('never sends what an index shows back for repair: it has no measurement from before the run', () => {
    const s = site();
    const { check, state } = planned(s, [design('studies')]);
    const report = {
      issues: [{ kind: 'horizontal-overflow', message: 'The page is wider than the screen.' }],
      documentWidth: 900,
      viewportWidth: 390
    };
    expect(check.introduced(state, [{ pageId: '/studies/', viewport: 'desktop', m: { ok: true, content: {}, report } as never }])).toEqual(
      []
    );
  });

  it('outdates an earlier check of the index when its layout changes', () => {
    const s = run(site(), design('studies'));
    expect([...checksReached(visibleReach([restyle('studies')], s), s)]).toEqual(['/studies/']);
  });
});
