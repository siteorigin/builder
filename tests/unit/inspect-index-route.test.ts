/**
 * A layout check of a collection's index (#2850): inspect_layout takes the index's address, the renderer loads that
 * address and reads the sections of the collection's index layout (or none, with the ready-made cards), and the card
 * and activity name the index.
 */
import { describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { executeTool, type ToolHost } from '@agent/tools';
import { InspectionLog } from '@agent/report';
import { activityLabel } from '@agent/activity-label';
import { collectionIndexAt, indexName, indexRoute } from '@shared/inspect-target';
import { measuredTree, missingSections, indexMismatch, elsewhere } from '../../src/shared/inspect-check';

/** A site with a Studies collection whose index is at /studies/, a Team collection with no index, and the blog. */
function site(): ProjectState {
  return applyOperations(createStarterState('business', 'Riverside Studio', false), [
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'collection.create',
      collectionId: 'studies',
      name: 'Studies',
      kind: 'structured',
      hasBody: false,
      route: '/studies/',
      pages: { detail: true, archive: true }
    },
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      hasBody: false,
      route: '/team/',
      pages: { detail: true, archive: false }
    },
    {
      type: 'entry.create',
      collectionId: 'studies',
      entryId: 'en_one',
      title: 'Study One',
      slug: 'study-01',
      publishedAt: '2026-01-02',
      draft: false
    }
  ] as EditOperation[]).state;
}

/** The Studies index with a layout of its own: one section. */
const designed = (s: ProjectState) =>
  applyOperations(s, [
    {
      type: 'collection.update',
      collectionId: 'studies',
      archiveTemplate: { rootIds: ['n_arch1'], nodes: { n_arch1: { id: 'n_arch1', kind: 'element', tag: 'section', children: [] } } }
    }
  ] as EditOperation[]).state;

function hostFor(s: ProjectState) {
  const asked: Array<{ pageId: string; width: number; targets?: ElementRef[] }> = [];
  const host = {
    state: () => s,
    revision: () => 3,
    inspectLayout: async (pageId: string, width: number, opts?: { targets?: ElementRef[] }) => {
      asked.push({ pageId, width, ...(opts?.targets ? { targets: opts.targets } : {}) });
      return opts?.targets
        ? { issues: [], targets: opts.targets.map(() => ({ visible: true, elements: [{ box: { x: 0, y: 0, width: 10, height: 10 } }] })) }
        : { issues: [], documentWidth: width, viewportWidth: width };
    }
  } as unknown as ToolHost;
  return { host, asked };
}

describe("a collection's index", () => {
  it('is found by its address however it is spelled, and never where the website has no index', () => {
    const s = site();
    expect(indexRoute(s, 'studies')).toBe('/studies/');
    expect(indexRoute(s, 'posts')).toBe('/blog/');
    expect(indexRoute(s, 'team')).toBeNull();
    expect(collectionIndexAt(s, ' /Studies ')).toMatchObject({ collectionId: 'studies', route: '/studies/' });
    expect(collectionIndexAt(s, '/blog/')?.collectionId).toBe('posts');
    expect(collectionIndexAt(s, '/team/')).toBeNull();
    expect(collectionIndexAt(s, 'studies')).toBeNull();
    expect(collectionIndexAt(s, '/studies/study-01/')).toBeNull();
    expect(indexName(s, '/studies/')).toBe('the Studies index');
  });

  it('measures actual category, author and later pages at their own public addresses', async () => {
    const s = applyOperations(site(), [
      { type: 'author.create', authorId: 'au_ana1', name: 'Ana Ruiz', slug: 'ana' },
      {
        type: 'collection.update',
        collectionId: 'posts',
        pageSize: 1,
        taxonomies: { categories: { label: 'Categories', terms: { colour: { label: 'Colour' } } }, tags: { label: 'Tags', terms: {} } }
      },
      ...['one', 'two'].map((slug) => ({
        type: 'entry.create',
        collectionId: 'posts',
        entryId: 'en_post_' + slug,
        title: slug,
        slug,
        publishedAt: '2026-01-02',
        draft: false,
        authors: [{ authorId: 'au_ana1' }],
        terms: { categories: ['colour'] }
      }))
    ] as EditOperation[]).state;
    const { host, asked } = hostFor(s);
    const routes = ['/blog/category/colour/', '/blog/author/ana/page/2/', '/blog/page/2/'];
    for (const route of routes) {
      const ref = route.slice(0, -1).toUpperCase();
      expect(collectionIndexAt(s, ref)).toMatchObject({ collectionId: 'posts', route });
      expect(indexName(s, ref)).toContain(route);
      expect(measuredTree(s, ref)).toMatchObject({ route, ctx: 'archive:posts' });
      expect(elsewhere(s, ref, { path: '/blog/' })).toBe(true);
      expect(elsewhere(s, ref, { path: route })).toBe(false);
      expect(indexMismatch(s, ref, { archive: false })).toBe(true);
      expect((await executeTool('inspect_layout', JSON.stringify({ pageId: ref, viewport: 'phone' }), host, ref)).ok).toBe(true);
    }
    expect(indexRoute(s, 'posts')).toBe('/blog/');
    expect(asked).toEqual(routes.map((pageId) => ({ pageId, width: 390 })));
    expect(collectionIndexAt(s, '/blog/page/3/')).toBeNull();
    expect(collectionIndexAt(s, '/blog/category/missing/')).toBeNull();
    s.collections.posts.settings.termArchives = false;
    expect(collectionIndexAt(s, routes[0])).toBeNull();
  });

  it('is measured by inspect_layout at its address, at every width, filed and named as that index', async () => {
    const s = site();
    const { host, asked } = hostFor(s);
    for (const viewport of ['phone', 'tablet', 'desktop'] as const) {
      const r = await executeTool('inspect_layout', JSON.stringify({ pageId: '/Studies', viewport }), host, `c-${viewport}`);
      expect(r.ok).toBe(true);
      expect(r.content).toMatchObject({ pageId: '/studies/', viewport });
    }
    expect(asked).toEqual([
      { pageId: '/studies/', width: 390 },
      { pageId: '/studies/', width: 834 },
      { pageId: '/studies/', width: 1280 }
    ]);
    const blog = await executeTool('inspect_layout', JSON.stringify({ pageId: '/blog/', viewport: 'phone' }), host, 'c-blog');
    expect(blog.ok).toBe(true);
    // A collection with no index has nothing to measure: nothing is asked of the preview.
    const none = hostFor(s);
    expect(await executeTool('inspect_layout', JSON.stringify({ pageId: '/team/', viewport: 'phone' }), none.host, 'c2')).toMatchObject({
      ok: false,
      content: { error: { code: 'INVALID_ARGUMENT' } }
    });
    expect(none.asked).toEqual([]);
    // The card and the activity name the index.
    const r = await executeTool('inspect_layout', JSON.stringify({ pageId: '/studies/', viewport: 'phone' }), host, 'c3');
    const log = new InspectionLog();
    log.record('/studies/', 'phone', true, r.content, (r as { report?: unknown }).report);
    expect(log.checks(s).map((c) => c.text)).toEqual(['Fits the screen at phone width on the Studies index.']);
    expect(
      activityLabel({ name: 'inspect_layout', arguments: JSON.stringify({ pageId: '/studies/', viewport: 'phone' }) }, { state: s })
    ).toBe('Checking the Studies index at phone width');
  });

  it('is measured at its address where a draft page has the same address, and the draft by its ID', async () => {
    const s = structuredClone(site());
    const home = s.pages[s.site.homePageId];
    s.pages.pg_draft = { ...structuredClone(home), id: 'pg_draft', title: 'Old studies', route: '/studies/', draft: true };
    s.site.pageOrder.push('pg_draft');
    // The website shows the index there, not the draft (archivePages).
    expect(indexRoute(s, 'studies')).toBe('/studies/');
    const { host, asked } = hostFor(s);
    expect(await executeTool('inspect_layout', JSON.stringify({ pageId: '/studies/', viewport: 'phone' }), host, 'c1')).toMatchObject({
      ok: true,
      content: { pageId: '/studies/' }
    });
    expect(await executeTool('inspect_layout', JSON.stringify({ pageId: 'pg_draft', viewport: 'phone' }), host, 'c2')).toMatchObject({
      ok: true,
      content: { pageId: 'pg_draft' }
    });
    expect(asked.map((a) => a.pageId)).toEqual(['/studies/', 'pg_draft']);
    expect(indexMismatch(s, 'pg_draft', { archive: true, sections: [] })).toBe(true);
    expect(indexMismatch(s, 'pg_draft', { archive: false, sections: [] })).toBe(false);
    expect(indexMismatch(s, '/studies/', { archive: true, sections: [] })).toBe(false);
  });

  it("takes refs to the collection's index layout, and refuses another collection's", async () => {
    const s = designed(site());
    const { host, asked } = hostFor(s);
    const r = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: '/studies/', viewport: 'phone', refs: [{ owner: { kind: 'archive', id: 'studies' }, nodeId: 'n_arch1' }] }),
      host,
      'c1'
    );
    expect(r.ok).toBe(true);
    expect(asked[0].targets).toEqual([{ owner: { kind: 'archive', id: 'studies' }, instancePath: [], nodeId: 'n_arch1' }]);
    expect(
      await executeTool(
        'inspect_layout',
        JSON.stringify({ pageId: '/studies/', viewport: 'phone', refs: [{ owner: { kind: 'archive', id: 'posts' }, nodeId: 'n_arch1' }] }),
        host,
        'c2'
      )
    ).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
    // With the ready-made cards, the index has no layout of its own to name.
    const cards = hostFor(site());
    expect(
      await executeTool(
        'inspect_layout',
        JSON.stringify({
          pageId: '/studies/',
          viewport: 'phone',
          refs: [{ owner: { kind: 'archive', id: 'studies' }, nodeId: 'n_arch1' }]
        }),
        cards.host,
        'c3'
      )
    ).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
  });

  it("is loaded at its address and read by its index layout's sections in the renderer", () => {
    const s = designed(site());
    const shown = measuredTree(s, '/Studies')!;
    expect(shown).toMatchObject({ route: '/studies/', ctx: 'archive:studies', parts: ['header', 'footer'] });
    expect(shown.tree.rootIds).toEqual(['n_arch1']);
    const rendered = { archive: true, images: { failed: 0, sources: [] }, sections: ['archive:studies|n_arch1'] };
    expect(missingSections(s, '/studies/', rendered)).toEqual([]);
    expect(missingSections(s, '/studies/', { ...rendered, sections: [] })).toEqual(['n_arch1']);
    // With the ready-made cards it has no sections of its own; the index's heading is what says it rendered.
    const cards = site();
    expect(measuredTree(cards, '/studies/')).toMatchObject({ ctx: 'archive:studies', tree: { rootIds: [] } });
    expect(indexMismatch(cards, '/studies/', { ...rendered, sections: [] })).toBe(false);
    // The not-found page at the index's address (a server that has not caught up) is no index.
    expect(indexMismatch(cards, '/studies/', { images: { failed: 0, sources: [] }, sections: [], archive: false })).toBe(true);
    expect(indexMismatch(cards, '/studies/', { error: 'Timed out' })).toBe(false);
    // The bridge should see an index only when an index was requested.
    expect(indexMismatch(cards, cards.site.homePageId, { archive: false })).toBe(false);
    expect(measuredTree(s, '/team/')).toBeNull();
    // A loop at the top of the layout has no element of its own: only the sections around it are looked for.
    const looped = structuredClone(s);
    const t = looped.collections.studies.settings.archiveTemplate!;
    t.nodes.n_loop = { id: 'n_loop', kind: 'repeat', source: { $archive: true }, children: [] } as never;
    t.rootIds.push('n_loop');
    expect(measuredTree(looped, '/studies/')!.tree.rootIds).toEqual(['n_arch1']);
    expect(missingSections(looped, '/studies/', rendered)).toEqual([]);
  });
});
