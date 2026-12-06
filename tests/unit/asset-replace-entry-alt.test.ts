import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { altStillToCheck } from '@engine/alt-review';
import type { EditOperation } from '@shared/ops';
import type { AltReview, AssetRecord, ImageNode, OwnerRef, ProjectState } from '@shared/types';
import { altChecks } from '../../src/renderer/src/lib/alt-review';
import { readAltReviews } from '../../src/renderer/src/lib/alt-review-saved';

/**
 * Issue #3115: Replace everywhere lists an entry's featured image and the pictures of its picture fields, galleries
 * and lists for the author to check, as it lists a page's pictures, and Locate file does too.
 */

const image = (id: string, altSuggestion?: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...(altSuggestion !== undefined ? { altSuggestion } : {})
});

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

const OLD = 'The old entrance';
const NEW = 'The new entrance';

const FIELDS = {
  hero: { type: 'image', label: 'Hero', default: { assetId: 'a_old', alt: 'Our usual hero' } },
  photos: { type: 'gallery', label: 'Photos' },
  steps: {
    type: 'list',
    label: 'Steps',
    itemLabel: 'Step',
    fields: { title: { type: 'string', label: 'Title' }, shot: { type: 'image', label: 'Shot' } }
  }
};

/** A page with the old entrance as a manual image, and a Projects collection showing it on two entries. */
function studio() {
  const base = createStarterState('business', 'Harbour Studio', false);
  const home = base.site.homePageId;
  const owner: OwnerRef = { kind: 'page', id: home };
  let r = applyOperations(base, [
    { type: 'asset.add', asset: image('a_old', OLD) },
    { type: 'asset.add', asset: image('a_new', NEW) },
    { type: 'asset.add', asset: image('a_bare') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  r = applyOperations(r.state, [
    {
      type: 'node.insert',
      owner,
      parentId: r.results.at(-1)!.nodeId as string,
      slot: 'content',
      primitive: 'image',
      newNodeId: 'n_p1_image'
    }
  ]);
  const imageId = r.results[0].nodeId as string;
  const state = run(
    r.state,
    { type: 'node.setContent', owner, nodeId: imageId, field: 'image', value: { assetId: 'a_old', alt: 'Our front door' } },
    {
      type: 'collection.create',
      collectionId: 'projects',
      kind: 'structured',
      singularName: 'Project',
      route: '/projects/',
      fields: FIELDS
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_hall',
      title: 'Town hall',
      draft: false,
      featuredImage: 'a_old',
      featuredImageAlt: 'The hall at dusk',
      values: {
        hero: { assetId: 'a_old', alt: '' },
        photos: [
          { id: 'p1', image: { assetId: 'a_old', alt: OLD }, caption: '' },
          { id: 'p2', image: { assetId: 'a_old', alt: 'The doors, open' }, caption: '' },
          { id: 'p3', image: { assetId: 'a_old', alt: 'Shown as nothing', decorative: true }, caption: '' }
        ],
        steps: [
          { id: 's1', title: 'Survey', shot: { assetId: 'a_old', alt: 'Surveying the steps' } },
          { id: 's2', title: 'Build' }
        ]
      }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_shop',
      title: 'Corner shop',
      draft: true,
      featuredImage: 'a_old'
    } as unknown as EditOperation,
    // Already described as the new picture, and shown as nothing: neither needs checking.
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_new',
      title: 'New wing',
      draft: true,
      featuredImage: 'a_old',
      featuredImageAlt: NEW,
      values: { hero: { assetId: 'a_old', alt: NEW } }
    } as unknown as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'projects',
      entryId: 'en_plain',
      title: 'Plain',
      draft: true,
      featuredImage: 'a_old',
      featuredImageAlt: 'Unseen',
      featuredImageDecorative: true
    } as unknown as EditOperation
  );
  return { state, owner, imageId };
}

const entryRows = (review: AltReview[]) => review.filter((x) => 'collectionId' in x);

describe('replacing an image everywhere lists its uses in collection entries for checking (#3115)', () => {
  it('lists a featured image and picture fields keeping words of their own, next to the page that does', () => {
    const { state, owner, imageId } = studio();
    const r = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_new' }]);
    const review = r.results[0].altReview as AltReview[];
    expect(review).toEqual([
      { owner, nodeId: imageId, path: ['image'], reason: 'custom', alt: 'Our front door' },
      { collectionId: 'projects', entryId: 'en_hall', path: ['featuredImage'], reason: 'custom', alt: 'The hall at dusk' },
      { collectionId: 'projects', entryId: 'en_hall', path: ['values', 'photos', 'p2', 'image'], reason: 'custom', alt: 'The doors, open' },
      {
        collectionId: 'projects',
        entryId: 'en_hall',
        path: ['values', 'steps', 's1', 'shot'],
        reason: 'custom',
        alt: 'Surveying the steps'
      }
    ]);
    // The featured image keeps its entry's words; the photo that had the old suggestion takes the new one, unlisted;
    // the cover with no words of its own and the empty hero show the new suggestion, so neither needs checking.
    const hall = r.state.collections.projects.entries.en_hall;
    expect([hall.featuredImage, hall.featuredImageAlt]).toEqual(['a_new', 'The hall at dusk']);
    expect((hall.values.photos as Array<{ image: unknown }>).map((p) => p.image)).toEqual([
      { assetId: 'a_new', alt: NEW },
      { assetId: 'a_new', alt: 'The doors, open' },
      { assetId: 'a_new', alt: 'Shown as nothing', decorative: true }
    ]);
    // Each is named as the Assets panel names its use, and opens its entry at the control for its words.
    expect(altChecks(r.state, 'a_new', review).map((c) => [c.icon, c.where, c.what, c.post])).toEqual([
      ['page', 'Home', expect.any(String), undefined],
      ['post', 'Town hall', 'Featured image', { collectionId: 'projects', entryId: 'en_hall', field: 'featuredImageAlt' }],
      ['post', 'Town hall', 'Photos: photo 2', { collectionId: 'projects', entryId: 'en_hall' }],
      ['post', 'Town hall', 'Steps › Shot: row 1', { collectionId: 'projects', entryId: 'en_hall' }]
    ]);
    // A field's default is in no one entry: it shows the new picture, keeps its words, and is not listed.
    expect(r.state.collections.projects.settings.fields!.hero.default).toEqual({ assetId: 'a_new', alt: 'Our usual hero' });
    expect(r.state.collections.projects.entries.en_new.values.hero).toEqual({ assetId: 'a_new', alt: NEW });
  });

  it('lists the ones left with no description when the new image suggests none', () => {
    const { state } = studio();
    const r = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_bare' }]);
    expect(entryRows(r.results[0].altReview as AltReview[]).map((x) => [x.entryId, x.path, x.reason, x.alt])).toEqual([
      ['en_hall', ['featuredImage'], 'custom', 'The hall at dusk'],
      ['en_shop', ['featuredImage'], 'missing', ''],
      ['en_new', ['featuredImage'], 'custom', NEW],
      ['en_hall', ['values', 'hero'], 'missing', ''],
      ['en_new', ['values', 'hero'], 'custom', NEW],
      ['en_hall', ['values', 'photos', 'p1', 'image'], 'missing', ''],
      ['en_hall', ['values', 'photos', 'p2', 'image'], 'custom', 'The doors, open'],
      ['en_hall', ['values', 'steps', 's1', 'shot'], 'custom', 'Surveying the steps']
    ]);
    const checks = altChecks(r.state, 'a_bare', r.results[0].altReview as AltReview[]);
    expect(checks.map((c) => `${c.where}: ${c.what}`)).toEqual(
      expect.arrayContaining(['Corner shop: Featured image', 'Town hall: Hero', 'Town hall: Photos: photo 1'])
    );
    // A picture field opens at its own control.
    expect(checks.find((c) => c.what === 'Hero' && c.where === 'Town hall')?.post).toEqual({
      collectionId: 'projects',
      entryId: 'en_hall',
      value: 'hero'
    });
  });

  it('drops a check once it is written, the image suggests a description, or the photos are reordered it still holds', () => {
    const { state } = studio();
    const r = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_bare' }]);
    const review = r.results[0].altReview as AltReview[];
    const left = (s: ProjectState) => entryRows(altStillToCheck(s, 'a_bare', review)).map((x) => `${x.entryId}:${x.path.join('.')}`);
    expect(left(r.state)).toHaveLength(8);
    // Reordered, each photo is found by its own ID and still listed.
    const photos = r.state.collections.projects.entries.en_hall.values.photos as unknown[];
    const reordered = run(r.state, {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_hall',
      values: { photos: [...photos].reverse() }
    } as unknown as EditOperation);
    expect(left(reordered)).toHaveLength(8);
    const firstPhoto = entryRows(review).find((r) => r.entryId === 'en_hall' && r.path.join('.') === 'values.photos.p1.image');
    expect(altChecks(reordered, 'a_bare', review).find((c) => c.key === JSON.stringify(firstPhoto))?.what).toBe('Photos: photo 3');
    // The cover's words rewritten, or marked decorative, drop out.
    const written = run(r.state, {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_hall',
      featuredImageAlt: 'The hall at night'
    } as unknown as EditOperation);
    expect(left(written)).not.toContain('en_hall:featuredImage');
    const decorative = run(r.state, {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_shop',
      featuredImageDecorative: true
    } as unknown as EditOperation);
    expect(left(decorative)).not.toContain('en_shop:featuredImage');
    // Once the image suggests a description, the uses with none show it: only the ones with words of their own are left.
    const suggested = structuredClone(r.state);
    suggested.assets.assets.a_bare.altSuggestion = 'A bare wall';
    expect(left(suggested)).toEqual([
      'en_hall:featuredImage',
      'en_new:featuredImage',
      'en_new:values.hero',
      'en_hall:values.photos.p2.image',
      'en_hall:values.steps.s1.shot'
    ]);
    // Given another picture, a use drops out too.
    const other = run(r.state, {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_hall',
      values: { hero: { assetId: 'a_new', alt: '' } }
    } as unknown as EditOperation);
    expect(left(other)).not.toContain('en_hall:values.hero');
  });

  it('keeps every description and lists nothing for a copy of the same picture, or a replacement in some places only', () => {
    const { state, owner, imageId } = studio();
    const copy = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_bare', keepAlt: true }]);
    expect(copy.results[0].altReview).toEqual([]);
    const hall = copy.state.collections.projects.entries.en_hall;
    expect([hall.featuredImage, hall.featuredImageAlt, hall.values.hero]).toEqual([
      'a_bare',
      'The hall at dusk',
      { assetId: 'a_bare', alt: '' }
    ]);
    expect((hall.values.photos as Array<{ image: unknown }>)[0].image).toEqual({ assetId: 'a_bare', alt: OLD });
    const some = applyOperations(state, [
      { type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_bare', uses: [{ kind: 'node', owner, nodeId: imageId, path: ['image'] }] }
    ]);
    expect(entryRows(some.results[0].altReview as AltReview[])).toEqual([]);
    expect(some.state.collections).toEqual(state.collections);
    expect(((some.state.pages[owner.id].nodes[imageId] as ImageNode).image as { assetId: string }).assetId).toBe('a_bare');
  });

  it('comes back with the workspace, its malformed places left out', () => {
    const { state } = studio();
    const r = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_bare' }]);
    const review = entryRows(r.results[0].altReview as AltReview[]);
    const snap = { revision: 1, history: { entries: [] }, state: r.state, aiBusy: false } as unknown as Parameters<
      typeof readAltReviews
    >[0];
    const bad = [
      { ...review[0], path: ['featuredImage', 'x'] },
      { ...review[0], path: ['values', 0] },
      { ...review[0], path: ['values', 'photos', 'p1'] },
      { ...review[0], path: ['values', 'photos', '', 'image'] },
      { ...review[0], path: ['values', 'photos', 'p 1', 'image'] },
      { ...review[0], path: ['values', 'hero'], definitionId: 'def' }
    ];
    expect(readAltReviews(snap, [{ entryId: 'h1', assetId: 'a_old', withId: 'a_bare', review: [...review, ...bad] }])[0]?.review).toEqual(
      review
    );
  });
});

describe('Locate file lists the uses in collection entries for checking (#3115)', () => {
  it('lists each featured image and picture field value with its words, or with none', () => {
    const { state } = studio();
    const r = applyOperations(state, [
      { type: 'asset.relink', assetId: 'a_old', file: 'static/assets/a_old-9f8e7d6c.png', mime: 'image/png', bytes: 12, hash: 'hash-next' }
    ]);
    expect(entryRows(r.results[0].altReview as AltReview[]).map((x) => [x.entryId, x.path, x.reason, x.alt])).toEqual([
      ['en_hall', ['featuredImage'], 'custom', 'The hall at dusk'],
      ['en_shop', ['featuredImage'], 'missing', ''],
      ['en_new', ['featuredImage'], 'custom', NEW],
      ['en_hall', ['values', 'hero'], 'missing', ''],
      ['en_new', ['values', 'hero'], 'custom', NEW],
      ['en_hall', ['values', 'photos', 'p1', 'image'], 'custom', OLD],
      ['en_hall', ['values', 'photos', 'p2', 'image'], 'custom', 'The doors, open'],
      ['en_hall', ['values', 'steps', 's1', 'shot'], 'custom', 'Surveying the steps']
    ]);
  });
});

describe('a gallery holding one photo ID twice (#3115)', () => {
  it('lists only the photo its ID finds again', () => {
    const { state } = studio();
    const hall = state.collections.projects.entries.en_hall;
    const rows = hall.values.photos as Array<Record<string, unknown>>;
    hall.values.photos = [{ id: 'p2', image: { assetId: 'a_old', alt: 'A copy' }, caption: '' }, ...rows] as typeof hall.values.photos;
    const r = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_old', withAssetId: 'a_new' }]);
    const photos = entryRows(r.results[0].altReview as AltReview[]).filter((x) => x.path[1] === 'photos');
    expect(photos.map((x) => [x.path, x.alt])).toEqual([[['values', 'photos', 'p2', 'image'], 'A copy']]);
  });
});
