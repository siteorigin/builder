/**
 * A change to a placed component shows only where it is placed (#2834): once every page that shows it is checked, the
 * card says nothing about the site's other pages. A change every page shows still says the rest were not checked.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { MAX_SAMPLED_PAGES, PreviewCheck } from '@agent/preview-check';
import { defFile } from '@shared/component-paths';

const OTHERS = 'Some pages that show this change were not checked in the preview.';

const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops);
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!.id;

/** The business starter with Alpha, Beta and Gamma beside Home, About and Contact, and a design made on Beta only. */
function site() {
  let s = createStarterState('business', 'Riverside Studio', false);
  for (const title of ['Alpha', 'Beta', 'Gamma']) s = apply(s, { type: 'page.create', title }).state;
  const beta = { kind: 'page' as const, id: byTitle(s, 'Beta') };
  s = apply(s, { type: 'node.insert', owner: beta, parentId: null, index: 0, primitive: 'stack' }).state;
  const made = apply(s, { type: 'component.createFromNode', owner: beta, nodeId: s.pages[beta.id].rootIds[0], name: 'Promo' });
  const definitionId = made.results[0].definitionId as string;
  return { s: made.state, definitionId };
}
it('bounds checks of a new navigation link on larger sites and prioritizes pages the author named', () => {
  const { s } = site();
  const { pages, unchecked } = planned(
    s,
    [{ type: 'page.create', title: 'Services', addToNavigation: true }],
    'Link Services and check Gamma'
  );
  expect(pages).toHaveLength(1 + MAX_SAMPLED_PAGES);
  expect(pages).toEqual(expect.arrayContaining(['Services', 'Gamma', 'Home']));
  expect(unchecked).toEqual([OTHERS]);
});

/** Places the design on these pages too. */
const place = (s: ProjectState, definitionId: string, ...titles: string[]) =>
  apply(
    s,
    ...titles.map((t): EditOperation => ({
      type: 'node.insert',
      owner: { kind: 'page', id: byTitle(s, t) },
      parentId: null,
      index: 0,
      definitionId
    }))
  ).state;
/** A style change to the root of the design. */
const restyle = (s: ProjectState, definitionId: string): EditOperation => ({
  type: 'node.setStyle',
  owner: { kind: 'component', id: definitionId },
  nodeId: s.components[definitionId].tree!.rootIds[0],
  scope: 'base',
  property: 'paddingBlock',
  value: '2rem'
});

/** The pages a run's final check measures, and the card rows it says it could not check, after one batch. */
function planned(s: ProjectState, ops: EditOperation[], request = 'Give the promo more room') {
  const check = new PreviewCheck(s, request);
  const after = apply(s, ...ops).state;
  check.landed(ops, s, after);
  const plan = check.plan(after);
  return {
    pages: [...new Set(plan.targets.map((t) => after.pages[t.pageId]?.title ?? t.pageId))],
    unchecked: plan.unchecked.map((r) => r.text)
  };
}

describe('a changed component in the preview check', () => {
  it('checks the one page that shows a single-use design, and leaves no other page unchecked', () => {
    const { s, definitionId } = site();
    expect(planned(s, [restyle(s, definitionId)])).toEqual({ pages: ['Beta'], unchecked: [] });
  });

  it('checks both pages a design is placed on, whatever the other pages show', () => {
    const { s: one, definitionId } = site();
    const s = place(one, definitionId, 'Alpha');
    expect(planned(s, [restyle(s, definitionId)])).toEqual({ pages: ['Alpha', 'Beta'], unchecked: [] });
  });

  it('checks the pages that show a design through another design placed on them', () => {
    const { s: one, definitionId } = site();
    const gamma = { kind: 'page' as const, id: byTitle(one, 'Gamma') };
    let s = apply(one, { type: 'node.insert', owner: gamma, parentId: null, index: 0, primitive: 'stack' }).state;
    const stack = s.pages[gamma.id].rootIds[0];
    s = apply(s, { type: 'node.insert', owner: gamma, parentId: stack, index: 0, definitionId }).state;
    s = apply(s, { type: 'component.createFromNode', owner: gamma, nodeId: stack, name: 'Outer' }).state;
    expect(planned(s, [restyle(s, definitionId)])).toEqual({ pages: ['Beta', 'Gamma'], unchecked: [] });
  });

  it('checks the pages that show a design through code that imports it', () => {
    const { s: one, definitionId } = site();
    const file = defFile(one.components[definitionId]).split('/').pop();
    const made = apply(one, {
      type: 'component.createCode',
      name: 'Wrapper',
      source: `<script>\n  import Promo from '../generated/${file}';\n</script>\n\n<Promo />\n`
    });
    const s = place(made.state, made.results[0].definitionId as string, 'Gamma');
    expect(planned(s, [restyle(s, definitionId)])).toEqual({ pages: ['Beta', 'Gamma'], unchecked: [] });
  });

  it('says the other pages were not checked when code’s own source changed, which can reach past where it is placed', () => {
    const { s: one } = site();
    const made = apply(one, { type: 'component.createCode', name: 'Banner', source: '<p>Hi</p>\n' });
    const definitionId = made.results[0].definitionId as string;
    const s = place(made.state, definitionId, 'Beta');
    expect(planned(s, [{ type: 'component.updateSource', definitionId, source: '<p>Hello</p>\n' } as EditOperation]).unchecked).toEqual([
      OTHERS
    ]);
  });

  it('says the rest were not checked when a design shows on more pages than are sampled', () => {
    const { s: one, definitionId } = site();
    const s = place(one, definitionId, 'Home', 'About', 'Contact', 'Alpha', 'Gamma');
    const { pages, unchecked } = planned(s, [restyle(s, definitionId)]);
    expect(pages).toHaveLength(4);
    expect(unchecked).toEqual([OTHERS]);
  });

  it('says the other pages were not checked when the design is in the layout of published entry pages, and not before', () => {
    const { s: one, definitionId } = site();
    let s = apply(one, { type: 'collection.create', collectionId: 'posts' }).state;
    s = apply(s, { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, parentId: null, index: 0, definitionId }).state;
    const draft = apply(s, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_draft',
      title: 'Coming soon',
      publishedAt: '2026-01-02'
    } as EditOperation).state;
    expect(planned(draft, [restyle(draft, definitionId)])).toEqual({ pages: ['Beta'], unchecked: [] });
    const published = apply(draft, {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_open',
      title: 'Opening day',
      publishedAt: '2026-01-01',
      draft: false
    } as EditOperation).state;
    expect(planned(published, [restyle(published, definitionId)])).toEqual({ pages: ['Beta'], unchecked: [OTHERS] });
  });

  it('says the other pages were not checked when the design is in the shared header', () => {
    const { s: one, definitionId } = site();
    const s = apply(one, { type: 'node.insert', owner: { kind: 'shell', id: 'header' }, parentId: null, index: 0, definitionId }).state;
    expect(planned(s, [restyle(s, definitionId)]).unchecked).toEqual([OTHERS]);
  });

  it('says the other pages were not checked when the change also reaches what every page shows', () => {
    const { s, definitionId } = site();
    expect(planned(s, [restyle(s, definitionId), { type: 'token.set', tokenId: 'color.brand', value: '#000080' }]).unchecked).toEqual([
      OTHERS
    ]);
    expect(planned(s, [{ type: 'token.set', tokenId: 'color.brand', value: '#000080' }]).unchecked).toEqual([OTHERS]);
  });
});
