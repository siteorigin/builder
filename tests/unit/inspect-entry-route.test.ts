/**
 * A layout check of a published collection entry's page (#2738): inspect_layout takes the entry's address, the
 * renderer loads that address and reads the sections of the collection's entry layout as the entry shows them, and the
 * card and activity name the entry.
 */
import { describe, expect, it } from 'vitest';
import type { ElementRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { executeTool, type ToolHost } from '@agent/tools';
import { InspectionLog } from '@agent/report';
import { activityLabel } from '@agent/activity-label';
import { previewedEntry, publishedEntryAt } from '@shared/inspect-target';
import { NOT_CAUGHT_UP, NO_SUCH_PAGE, inspectLayoutPage, type LayoutLoad } from '../../src/main/layout-inspection';
import { elsewhere, measuredTree, missingImages, missingSections, staleImages } from '../../src/shared/inspect-check';

const asset = (id: string, file: string): EditOperation =>
  ({
    type: 'asset.add',
    asset: {
      id,
      name: id,
      file,
      mime: 'image/jpeg',
      bytes: 1,
      width: 1600,
      height: 900,
      hash: id,
      kind: 'image',
      createdAt: '2026-01-01T00:00:00Z'
    }
  }) as EditOperation;

/** A site with a Team collection under About: Hannah published with a portrait, Omar a draft. */
function site(): ProjectState {
  return applyOperations(createStarterState('business', 'Riverside Studio', false), [
    asset('as_portrait', 'static/assets/hannah-11111111.jpg'),
    asset('as_old', 'static/assets/old-22222222.jpg'),
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      hasBody: false,
      route: '/about/team/',
      pages: { detail: true, archive: false }
    },
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_hannah',
      title: 'Hannah Wells',
      slug: 'hannah-wells',
      publishedAt: '2026-01-02',
      draft: false,
      featuredImage: 'as_portrait'
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_omar', title: 'Omar Reyes', slug: 'omar-reyes', publishedAt: '2026-01-03' }
  ] as EditOperation[]).state;
}

const ROUTE = '/about/team/hannah-wells/';

function hostFor(s: ProjectState, report: (pageId: string) => unknown = () => ({ issues: [], documentWidth: 390, viewportWidth: 390 })) {
  const asked: Array<{ pageId: string; width: number; targets?: ElementRef[] }> = [];
  const host = {
    state: () => s,
    revision: () => 3,
    inspectLayout: async (pageId: string, width: number, opts?: { targets?: ElementRef[] }) => {
      asked.push({ pageId, width, ...(opts?.targets ? { targets: opts.targets } : {}) });
      return opts?.targets
        ? { issues: [], targets: opts.targets.map(() => ({ visible: true, elements: [{ box: { x: 0, y: 0, width: 10, height: 10 } }] })) }
        : report(pageId);
    }
  } as unknown as ToolHost;
  return { host, asked };
}

describe("a published collection entry's page", () => {
  it('is found by its address however it is spelled, and never as a draft', () => {
    const s = site();
    expect(publishedEntryAt(s, ROUTE)?.entry.id).toBe('en_hannah');
    expect(publishedEntryAt(s, ' /About/Team/hannah-wells ')?.route).toBe(ROUTE);
    expect(publishedEntryAt(s, '/about/team/omar-reyes/')).toBeNull();
    expect(publishedEntryAt(s, 'en_hannah')).toBeNull();
    expect(publishedEntryAt(s, '/about/team/nobody/')).toBeNull();
  });

  it('is measured by inspect_layout at its address, filed and named as that entry', async () => {
    const s = site();
    const { host, asked } = hostFor(s);
    const r = await executeTool('inspect_layout', JSON.stringify({ pageId: '/About/Team/hannah-wells', viewport: 'phone' }), host, 'c1');
    expect(r.ok).toBe(true);
    expect(asked).toEqual([{ pageId: ROUTE, width: 390 }]);
    expect(r.content).toMatchObject({ pageId: ROUTE, viewport: 'phone' });
    // A draft's page is not on the website: nothing is asked of the preview.
    const draft = hostFor(s);
    expect(
      await executeTool('inspect_layout', JSON.stringify({ pageId: '/about/team/omar-reyes/', viewport: 'phone' }), draft.host, 'c2')
    ).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
    expect(draft.asked).toEqual([]);
    // The card and the activity name the entry.
    const log = new InspectionLog();
    log.record(ROUTE, 'phone', true, r.content, (r as { report?: unknown }).report);
    expect(log.checks(s).map((c) => c.text)).toEqual(['Fits the screen at phone width on Hannah Wells.']);
    expect(activityLabel({ name: 'inspect_layout', arguments: JSON.stringify({ pageId: ROUTE, viewport: 'phone' }) }, { state: s })).toBe(
      'Checking Hannah Wells at phone width'
    );
  });

  it('is measured for Project health by its ID, a draft included, at the address it has then (#6369)', async () => {
    let s = site();
    expect(previewedEntry(s, 'en_hannah')?.route).toBe(ROUTE);
    expect(previewedEntry(s, 'en_nobody')).toBeNull();
    expect(measuredTree(s, 'en_hannah')).toEqual(measuredTree(s, ROUTE));
    expect(measuredTree(s, 'en_omar')).toMatchObject({ route: '/about/team/omar-reyes/', ctx: 'template:team' });
    // The AI's check still takes no entry by its ID.
    const ai = hostFor(s);
    expect((await executeTool('inspect_layout', JSON.stringify({ pageId: 'en_omar', viewport: 'phone' }), ai.host, 'c1')).ok).toBe(false);
    expect(ai.asked).toEqual([]);

    const loads: LayoutLoad[] = [];
    const inspect = (report: (l: LayoutLoad) => unknown) =>
      inspectLayoutPage(
        { requestId: 'r1', pageId: 'en_omar', width: 390 },
        {
          state: () => s,
          preview: () => 'http://127.0.0.1:5173',
          scheme: () => undefined,
          pause: async () => undefined,
          load: async (_attempt, prepare) => {
            const l = prepare();
            if ('answer' in l) return l.answer;
            loads.push(l);
            return report(l);
          }
        }
      );
    const shown = (l: LayoutLoad) => ({
      issues: [],
      path: new URL(l.url).pathname,
      sections: measuredTree(s, 'en_omar')!.tree.rootIds.map((id) => `template:team|${id}`)
    });
    expect(await inspect(shown)).toMatchObject({ issues: [] });
    expect(loads.map((l) => l.url)).toEqual(['http://127.0.0.1:5173/about/team/omar-reyes/']);
    // Another entry's page is never taken for it.
    expect(await inspect((l) => ({ ...shown(l), path: ROUTE }))).toHaveProperty('error');
    // Moved between the two loads: what the preview serves at its new address may still be another entry's page.
    const before = s;
    expect(
      await inspect((l) => {
        if (s !== before) return shown(l);
        s = applyOperations(s, [{ type: 'entry.update', collectionId: 'team', entryId: 'en_omar', slug: 'omar' }] as EditOperation[]).state;
        return { ...shown(l), path: new URL(l.url).pathname };
      })
    ).toEqual({ error: NOT_CAUGHT_UP });
    expect(loads.at(-1)!.url).toBe('http://127.0.0.1:5173/about/team/omar/');
    // Moved before the first load, while it waited for the preview: measured at its new address.
    let moved = false;
    const waited = await inspectLayoutPage(
      { requestId: 'r2', pageId: 'en_omar', width: 390 },
      {
        state: () => s,
        preview: () => 'http://127.0.0.1:5173',
        scheme: () => undefined,
        pause: async () => undefined,
        load: async (_attempt, prepare) => {
          prepare();
          if (!moved)
            s = applyOperations(s, [
              { type: 'entry.update', collectionId: 'team', entryId: 'en_omar', slug: 'omar-r' }
            ] as EditOperation[]).state;
          moved = true;
          return shown(prepare() as LayoutLoad);
        }
      }
    );
    expect(waited).toMatchObject({ issues: [], path: '/about/team/omar-r/' });
    // Deleted while it was measured: not a clean page.
    expect(
      await inspect((l) => {
        const report = shown(l);
        s = applyOperations(s, [{ type: 'entry.remove', collectionId: 'team', entryId: 'en_omar' }] as EditOperation[]).state;
        return report;
      })
    ).toEqual({ error: NO_SUCH_PAGE });
  });

  it("takes refs to the collection's entry layout, and refuses another collection's", async () => {
    let s = site();
    s = applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'projects',
        name: 'Projects',
        kind: 'structured',
        hasBody: false,
        route: '/projects/',
        pages: { detail: true, archive: false }
      }
    ] as EditOperation[]).state;
    const root = s.collections.team.settings.template.rootIds[0];
    const { host, asked } = hostFor(s);
    const r = await executeTool(
      'inspect_layout',
      JSON.stringify({ pageId: ROUTE, viewport: 'phone', refs: [{ owner: { kind: 'template', id: 'team' }, nodeId: root }] }),
      host,
      'c1'
    );
    expect(r.ok).toBe(true);
    expect(asked[0].targets).toEqual([{ owner: { kind: 'template', id: 'team' }, instancePath: [], nodeId: root }]);
    const other = s.collections.projects.settings.template.rootIds[0];
    expect(
      await executeTool(
        'inspect_layout',
        JSON.stringify({ pageId: ROUTE, viewport: 'phone', refs: [{ owner: { kind: 'template', id: 'projects' }, nodeId: other }] }),
        host,
        'c2'
      )
    ).toMatchObject({ ok: false, content: { error: { code: 'INVALID_ARGUMENT' } } });
  });

  it("is loaded at its address and read by its entry layout's sections in the renderer", () => {
    const s = site();
    const shown = measuredTree(s, ROUTE)!;
    expect(shown).toMatchObject({ route: ROUTE, ctx: 'template:team', parts: ['header', 'footer'] });
    expect(shown.tree.rootIds.length).toBeGreaterThan(0);
    // The entry layout as Hannah's page shows it, her own words in place of its bindings, not the bare layout.
    expect(JSON.stringify(shown.tree)).toContain('Hannah Wells');
    expect(JSON.stringify(s.collections.team.settings.template)).not.toContain('Hannah Wells');
    // A load that rendered the entry layout's sections is current; one that rendered none (a stale or missing route) is behind.
    const rendered = { images: { failed: 0, sources: [] }, sections: shown.tree.rootIds.map((id) => `template:team|${id}`) };
    expect(missingSections(s, ROUTE, rendered)).toEqual([]);
    expect(missingSections(s, ROUTE, { ...rendered, sections: [] })).toEqual(shown.tree.rootIds);
    // Sections of a page's tree say nothing of an entry's page.
    expect(missingSections(s, ROUTE, { ...rendered, sections: shown.tree.rootIds.map((id) => `page:x|${id}`) })).toEqual(
      shown.tree.rootIds
    );
    // The entry's portrait is current; a library image nothing uses any more is stale.
    expect(staleImages(s, ROUTE, { images: { failed: 0, sources: ['/assets/hannah-11111111.jpg'] } })).toEqual([]);
    expect(staleImages(s, ROUTE, { images: { failed: 0, sources: ['/assets/old-22222222.jpg'] } })).toEqual(['/assets/old-22222222.jpg']);
    // A load that ended at another address (a redirect to a sibling entry, which renders the same sections) measured
    // another page; one at the entry's own address, however the browser spells it, did not. A page is never second-guessed.
    expect(elsewhere(s, ROUTE, { ...rendered, path: '/about/team/omar-reyes/' })).toBe(true);
    expect(elsewhere(s, ROUTE, { ...rendered, path: '/About/Team/hannah-wells' })).toBe(false);
    expect(elsewhere(s, ROUTE, { ...rendered, path: ROUTE })).toBe(false);
    expect(elsewhere(s, s.site.homePageId, { ...rendered, path: '/somewhere/' })).toBe(false);
    // A fixed picture in the entry layout is expected; inside a repeat (a list of the other entries, which the only
    // published one shows no rows of) it is not.
    const withImage = structuredClone(s);
    const t = withImage.collections.team.settings.template;
    t.nodes.n_pic = { id: 'n_pic', kind: 'image', image: { assetId: 'as_old' } } as never;
    t.rootIds.push('n_pic');
    const none = { images: { failed: 0, sources: [] } };
    // Hannah's portrait, which the layout binds to her featured image, is expected too.
    expect(missingImages(withImage, ROUTE, none)).toEqual(['/assets/hannah-11111111.jpg', '/assets/old-22222222.jpg']);
    t.nodes.n_others = { id: 'n_others', kind: 'repeat', children: ['n_pic'] } as never;
    t.rootIds[t.rootIds.length - 1] = 'n_others';
    expect(missingImages(withImage, ROUTE, none)).toEqual(['/assets/hannah-11111111.jpg']);
    // A draft's or an unknown address has nothing to measure.
    expect(measuredTree(s, '/about/team/omar-reyes/')).toBeNull();
    expect(missingSections(s, '/about/team/omar-reyes/', rendered)).toEqual([]);
  });
});
