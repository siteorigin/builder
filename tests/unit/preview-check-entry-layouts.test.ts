/**
 * An entry layout the run changed is said to be unchecked by its own collection (#2695): the blog's posts as posts,
 * and any other collection's (a Team, a Properties list) as that collection's entry pages, never as "posts".
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { PreviewCheck, visibleReach } from '@agent/preview-check';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = () =>
  run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'collection.create', collectionId: 'team', name: 'Team', kind: 'structured', hasBody: false, pages: { detail: true, archive: true }, route: '/team/', fields: { role: { type: 'string', label: 'Role' } } }
  );
/** A style change to the root of a collection's entry layout. */
const restyle = (s: ProjectState, collectionId: string): EditOperation => ({ type: 'node.setStyle', owner: { kind: 'template', id: collectionId }, nodeId: s.collections[collectionId].settings.template.rootIds[0], scope: 'base', property: 'paddingBlock', value: '2rem' });

/** The card rows a run says it could not check, after landing each batch. */
function unchecked(s: ProjectState, ...batches: EditOperation[][]) {
  const check = new PreviewCheck(s, 'Tidy the layouts');
  let state = s;
  for (const ops of batches) {
    const after = run(state, ...ops);
    check.landed(ops, state, after);
    state = after;
  }
  return check.plan(state).unchecked.map((r) => r.text);
}

describe('an entry layout the preview check cannot reach', () => {
  it('names the collection whose entry layout changed', () => {
    const s = site();
    expect([...visibleReach([restyle(s, 'team')], s).unreachable]).toEqual(['entries:team']);
    expect([...visibleReach([restyle(s, 'posts')], s).unreachable]).toEqual(['entries:posts']);
  });

  it('says the blog’s posts for the posts layout, and the collection’s entry pages for any other', () => {
    const s = site();
    expect(unchecked(s, [restyle(s, 'posts')])).toEqual(["Didn't check the posts that show the changed post layout in the preview."]);
    const team = unchecked(s, [restyle(s, 'team')]);
    expect(team).toEqual(["Didn't check the Team entry pages that show the changed entry layout in the preview."]);
    expect(team.join(' ')).not.toMatch(/post/);
    // Only the blog's entries are posts: another editorial collection is named for its own entry pages.
    const news = run(s, { type: 'collection.create', collectionId: 'news', name: 'News' });
    expect(news.collections.news.settings.kind ?? 'editorial').toBe('editorial');
    expect(unchecked(news, [restyle(news, 'news')])).toEqual(["Didn't check the News entry pages that show the changed entry layout in the preview."]);
  });

  it('says each collection once, by name as the Pages panel lists them', () => {
    // Advisers sorts first by name and last by ID: the order is the names'.
    const s = run(site(), { type: 'collection.create', collectionId: 'zz-board', name: 'Advisers', kind: 'structured', hasBody: false, pages: { detail: true, archive: false }, route: '/advisers/' });
    expect(unchecked(s, [restyle(s, 'team')], [restyle(s, 'posts'), restyle(s, 'zz-board'), restyle(s, 'team')])).toEqual([
      "Didn't check the Advisers entry pages that show the changed entry layout in the preview.",
      "Didn't check the posts that show the changed post layout in the preview.",
      "Didn't check the Team entry pages that show the changed entry layout in the preview."
    ]);
  });

  it('says nothing for a collection whose entry pages the run turned off after changing its layout', () => {
    const s = site();
    expect(unchecked(s, [restyle(s, 'team')], [{ type: 'collection.update', collectionId: 'team', pages: { detail: false, archive: false } } as EditOperation])).toEqual([]);
  });

  it('says nothing for a collection the run removed after changing its layout', () => {
    const s = site();
    expect(unchecked(s, [restyle(s, 'team')], [{ type: 'collection.remove', collectionId: 'team' } as EditOperation])).toEqual([]);
  });
});
