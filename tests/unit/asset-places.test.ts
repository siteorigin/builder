import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { assetPlaceLabel, assetPlaces } from '@engine/asset-places';
import type { ProjectState } from '@shared/types';

const photo = {
  id: 'a_photo0001',
  name: 'p01-archive',
  file: 'static/assets/p01-archive-1a2b.png',
  mime: 'image/png',
  bytes: 1000,
  width: 1200,
  height: 800,
  hash: 'h',
  kind: 'image' as const,
  createdAt: '2026-01-01T00:00:00Z'
};

function placed(): { s: ProjectState; homeTitle: string } {
  const s0 = createStarterState('business', 'Test', false);
  const home = s0.pages[s0.site.homePageId];
  const s = applyOperations(s0, [
    { type: 'asset.add', asset: photo },
    {
      type: 'instance.setProp',
      owner: { kind: 'page', id: home.id },
      nodeId: home.rootIds[0],
      prop: 'image',
      value: { assetId: photo.id, alt: 'Archive' }
    },
    { type: 'page.update', pageId: home.id, socialImage: photo.id },
    { type: 'site.update', favicon: photo.id }
  ]).state;
  return { s, homeTitle: home.title };
}

describe('assetPlaces (#2838)', () => {
  it('names each place an image is used, as many as the engine counts', () => {
    const { s, homeTitle } = placed();
    const places = assetPlaces(s, photo.id);
    expect(places.reduce((n, p) => n + p.count, 0)).toBe(assetUsages(s)[photo.id]);
    expect(places.map(assetPlaceLabel)).toEqual([
      expect.stringMatching(new RegExp(`^the "${homeTitle}" page \\(/\\): `)),
      `the "${homeTitle}" page (/): its sharing image`,
      'the site: its browser tab icon'
    ]);
    // The same places give the same keys in another revision.
    expect(assetPlaces(structuredClone(s), photo.id).map((p) => p.key)).toEqual(places.map((p) => p.key));
    expect(assetPlaces(s, 'a_missing')).toEqual([]);
  });

  it('counts each use in a place, and text that only reads like a library icon as no use', () => {
    const { s } = placed();
    const home = s.pages[s.site.homePageId];
    const next = structuredClone(s) as ProjectState;
    const page = next.pages[home.id];
    const node = page.nodes[home.rootIds[0]] as unknown as { props: Record<string, unknown> };
    node.props.rows = [
      { id: 'r1', image: { assetId: photo.id, alt: '' } },
      { id: 'r2', image: { assetId: photo.id, alt: '' } }
    ];
    page.nodes.n_words = { id: 'n_words', kind: 'text', tag: 'p', text: `asset:${photo.id}` } as never;
    page.rootIds.push('n_words');
    const places = assetPlaces(next, photo.id);
    expect(places.find((p) => p.key === `page/${home.id}/${home.rootIds[0]}`)?.count).toBe(3);
    expect(places.some((p) => p.key.endsWith('/n_words'))).toBe(false);
    expect(places.reduce((n, p) => n + p.count, 0)).toBe(assetUsages(next)[photo.id]);
    expect(assetPlaceLabel(places[0])).toMatch(/ \(3 times\)$/);
  });
});
