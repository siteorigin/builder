import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@engine/apply';
import { assetPlaceLabel, assetPlaces } from '@engine/asset-places';
import type { ProjectState } from '@shared/types';

const photo = { id: 'a_photo0001', name: 'p01-archive', file: 'static/assets/p01-archive-1a2b.png', mime: 'image/png', bytes: 1000, width: 1200, height: 800, hash: 'h', kind: 'image' as const, createdAt: '2026-01-01T00:00:00Z' };

function placed(): { s: ProjectState; homeTitle: string } {
  const s0 = createStarterState('business', 'Test', false);
  const home = s0.pages[s0.site.homePageId];
  const s = applyOperations(s0, [
    { type: 'asset.add', asset: photo },
    { type: 'instance.setProp', owner: { kind: 'page', id: home.id }, nodeId: home.rootIds[0], prop: 'image', value: { assetId: photo.id, alt: 'Archive' } },
    { type: 'page.update', pageId: home.id, socialImage: photo.id },
    { type: 'site.update', favicon: photo.id }
  ]).state;
  return { s, homeTitle: home.title };
}

describe('assetPlaces (#2838)', () => {
  it('names each place an image is used, as many as the engine counts', () => {
    const { s, homeTitle } = placed();
    const places = assetPlaces(s, photo.id);
    expect(places.reduce((n, p) => n + p.uses.length, 0)).toBe(assetUsages(s)[photo.id]);
    expect(places.map(assetPlaceLabel)).toEqual([expect.stringMatching(new RegExp(`^the "${homeTitle}" page \\(/\\): `)), `the "${homeTitle}" page (/): its sharing image`, 'the site: its browser tab icon']);
    // The same uses give the same keys in another revision.
    expect(assetPlaces(structuredClone(s), photo.id).flatMap((p) => p.uses)).toEqual(places.flatMap((p) => p.uses));
    expect(assetPlaces(s, 'a_missing')).toEqual([]);
  });

  it('keys a list item by its ID, and counts text that only reads like a library icon as no use', () => {
    const { s } = placed();
    const home = s.pages[s.site.homePageId];
    const next = structuredClone(s) as ProjectState;
    const page = next.pages[home.id];
    // Two rows showing the photo in one element: each a use of its own, by its row's ID.
    const node = page.nodes[home.rootIds[0]] as unknown as { props: Record<string, unknown> };
    node.props.rows = [
      { id: 'r1', image: { assetId: photo.id, alt: '' } },
      { id: 'r2', image: { assetId: photo.id, alt: '' } }
    ];
    page.nodes.n_words = { id: 'n_words', kind: 'text', tag: 'p', text: `asset:${photo.id}` } as never;
    page.rootIds.push('n_words');
    const uses = assetPlaces(next, photo.id).flatMap((p) => p.uses);
    expect(uses).toEqual(expect.arrayContaining([`page/${home.id}/${home.rootIds[0]}/props/rows/r1/image`, `page/${home.id}/${home.rootIds[0]}/props/rows/r2/image`]));
    expect(uses.some((u) => u.includes('n_words'))).toBe(false);
    // Row r1 going while a new row shows the photo leaves as many uses, but r1's is gone.
    (node.props.rows as unknown[]).splice(0, 1, { id: 'r3', image: { assetId: photo.id, alt: '' } });
    const after = assetPlaces(next, photo.id).flatMap((p) => p.uses);
    expect(after).toHaveLength(uses.length);
    expect(after).not.toContain(`page/${home.id}/${home.rootIds[0]}/props/rows/r1/image`);
  });
});
