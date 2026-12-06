/**
 * An entry layout the run changed is checked on the page of its collection's first published entry (#2738), and the
 * rest of its entry pages are said to be unchecked by its own collection (#2695): the blog's posts as posts, and any
 * other collection's (a Team, a Properties list) as that collection's entry pages, never as "posts".
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { PreviewCheck, checksReached, visibleReach } from '@agent/preview-check';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const site = () =>
  run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/team/',
      fields: { role: { type: 'string', label: 'Role' } }
    }
  );
/** Published entries (and a draft, which has no page on the website) in a collection. */
const entries = (s: ProjectState, collectionId: string, ...titles: string[]) =>
  run(
    s,
    ...titles.map(
      (title, i): EditOperation =>
        ({
          type: 'entry.create',
          collectionId,
          entryId: `en_${collectionId.replace(/\W/g, '')}${i}`,
          title,
          publishedAt: `2026-01-0${i + 1}`,
          draft: false
        }) as EditOperation
    ),
    {
      type: 'entry.create',
      collectionId,
      entryId: `en_${collectionId.replace(/\W/g, '')}draft`,
      title: `${collectionId} draft`,
      publishedAt: '2026-01-09'
    } as EditOperation
  );
/** A style change to the root of a collection's entry layout. */
const restyle = (s: ProjectState, collectionId: string): EditOperation => ({
  type: 'node.setStyle',
  owner: { kind: 'template', id: collectionId },
  nodeId: s.collections[collectionId].settings.template.rootIds[0],
  scope: 'base',
  property: 'paddingBlock',
  value: '2rem'
});

/** What a run's final check measures and the card rows it says it could not check, after landing each batch. */
function planned(s: ProjectState, ...batches: EditOperation[][]) {
  const check = new PreviewCheck(s, 'Tidy the layouts');
  let state = s;
  for (const ops of batches) {
    const after = run(state, ...ops);
    check.landed(ops, state, after);
    state = after;
  }
  const plan = check.plan(state);
  return { pages: [...new Set(plan.targets.map((t) => t.pageId))], unchecked: plan.unchecked.map((r) => r.text), state };
}
const unchecked = (s: ProjectState, ...batches: EditOperation[][]) => planned(s, ...batches).unchecked;

describe('a changed entry layout in the preview check', () => {
  it('names the collection whose entry layout changed', () => {
    const s = site();
    expect([...visibleReach([restyle(s, 'team')], s).unreachable]).toEqual(['entries:team']);
    expect([...visibleReach([restyle(s, 'posts')], s).unreachable]).toEqual(['entries:posts']);
  });

  it('measures the first published entry’s page, by its address, and says the rest are unchecked (#2738)', () => {
    const s = entries(entries(site(), 'team', 'Hannah Wells', 'Omar Reyes'), 'posts', 'Opening day');
    const team = planned(s, [restyle(s, 'team')]);
    const first = s.collections.team.entries[s.collections.team.settings.entryOrder?.[0] ?? 'en_team1'];
    expect(team.pages).toEqual([`/team/${first.slug}/`]);
    expect(team.unchecked).toEqual(["Didn't check the other Team entry pages that show the changed entry layout in the preview."]);
    // A collection with one published entry has no other page to leave unchecked.
    const posts = planned(s, [restyle(s, 'posts')]);
    expect(posts.pages).toEqual([`/blog/${s.collections.posts.entries.en_posts0.slug}/`]);
    expect(posts.unchecked).toEqual([]);
  });

  it('says the blog’s posts for the posts layout, and the collection’s entry pages for any other', () => {
    const s = entries(entries(site(), 'posts', 'Opening day', 'Spring hours'), 'team', 'Hannah Wells', 'Omar Reyes');
    expect(unchecked(s, [restyle(s, 'posts')])).toEqual(["Didn't check the other posts that show the changed post layout in the preview."]);
    const team = unchecked(s, [restyle(s, 'team')]);
    expect(team).toEqual(["Didn't check the other Team entry pages that show the changed entry layout in the preview."]);
    expect(team.join(' ')).not.toMatch(/post/);
    // Only the blog's entries are posts: another editorial collection is named for its own entry pages.
    const news = entries(run(s, { type: 'collection.create', collectionId: 'news', name: 'News' }), 'news', 'One', 'Two');
    expect(news.collections.news.settings.kind ?? 'editorial').toBe('editorial');
    expect(unchecked(news, [restyle(news, 'news')])).toEqual([
      "Didn't check the other News entry pages that show the changed entry layout in the preview."
    ]);
  });

  it('says each collection once, by name as the Pages panel lists them, and measures one entry of each', () => {
    // Advisers sorts first by name and last by ID: the order is the names'.
    let s = run(site(), {
      type: 'collection.create',
      collectionId: 'zz-board',
      name: 'Advisers',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: false },
      route: '/advisers/'
    });
    s = entries(entries(entries(s, 'team', 'Hannah Wells', 'Omar Reyes'), 'posts', 'Opening day', 'Spring hours'), 'zz-board', 'Ada', 'Bo');
    const r = planned(s, [restyle(s, 'team')], [restyle(s, 'posts'), restyle(s, 'zz-board'), restyle(s, 'team')]);
    expect(r.unchecked).toEqual([
      "Didn't check the other Advisers entry pages that show the changed entry layout in the preview.",
      "Didn't check the other posts that show the changed post layout in the preview.",
      "Didn't check the other Team entry pages that show the changed entry layout in the preview."
    ]);
    expect(r.pages.map((p) => p.split('/')[1])).toEqual(['advisers', 'blog', 'team']);
  });

  it('measures and says nothing for a collection with only drafts, entry pages turned off, or removed', () => {
    const bare = site();
    const s = entries(bare, 'team', 'Hannah Wells');
    // No entry at all: nothing shows the layout.
    expect(planned(bare, [restyle(bare, 'team')])).toMatchObject({ pages: [], unchecked: [] });
    // Only a draft, whose page is not on the website: the layout is said to be unchecked.
    const drafts = run(bare, {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_d',
      title: 'Draft',
      publishedAt: '2026-01-02'
    } as EditOperation);
    expect(planned(drafts, [restyle(drafts, 'team')])).toMatchObject({
      pages: [],
      unchecked: ["Didn't check the changed Team entry layout in the preview: no entry is published yet."]
    });
    expect(
      planned(
        s,
        [restyle(s, 'team')],
        [{ type: 'collection.update', collectionId: 'team', pages: { detail: false, archive: false } } as EditOperation]
      )
    ).toMatchObject({ pages: [], unchecked: [] });
    expect(planned(s, [restyle(s, 'team')], [{ type: 'collection.remove', collectionId: 'team' } as EditOperation])).toMatchObject({
      pages: [],
      unchecked: []
    });
  });

  it('never sends what an entry’s page shows back for repair: it has no measurement from before the run', () => {
    const s = entries(site(), 'team', 'Hannah Wells');
    const { state } = planned(s, [restyle(s, 'team')]);
    const check = new PreviewCheck(s, 'Tidy the layouts');
    const after = run(s, restyle(s, 'team'));
    check.landed([restyle(s, 'team')], s, after);
    const route = check.plan(state).targets[0].pageId;
    const report = {
      issues: [{ kind: 'horizontal-overflow', message: 'The page is wider than the screen.' }],
      documentWidth: 900,
      viewportWidth: 390
    };
    expect(check.introduced(after, [{ pageId: route, viewport: 'desktop', m: { ok: true, content: {}, report } as never }])).toEqual([]);
  });

  it('outdates an earlier check of every published entry’s page when the layout changes', () => {
    const s = entries(site(), 'team', 'Hannah Wells', 'Omar Reyes');
    const reached = checksReached(visibleReach([restyle(s, 'team')], s), s);
    expect([...reached].sort()).toEqual(
      Object.values(s.collections.team.entries)
        .filter((e) => !e.draft)
        .map((e) => `/team/${e.slug}/`)
        .sort()
    );
  });
});
