/**
 * The image a Project health warning or an alt text check row is about (#4270): a warning that names its field finds
 * that image's alt text field, which one edit describes and the warning then clears; one that names no field (a card
 * showing its page's sharing image) finds none and names its image instead; a picture in a post's text is found by its
 * number; a use a replacement left to check is found by its path; and a field that can't be changed says why.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { planAltText } from '@shared/find-content';
import type { AltReview, AssetRecord, OwnerRef, ProjectState, RichText } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import { altFieldHeld, diagnosticAltField, reviewAltField } from '../../src/renderer/src/lib/alt-targets';

const image = (id: string, altSuggestion?: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}.jpg`,
  mime: 'image/jpeg',
  bytes: 2000,
  width: 1600,
  height: 900,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...(altSuggestion ? { altSuggestion } : {})
});

/** A blank site with a photo on Home that has no alt text, and a post with an undescribed picture in its text. */
function site(): { state: ProjectState; owner: OwnerRef; nodeId: string } {
  const state = createStarterState('blank', 'Coast', false);
  const owner: OwnerRef = { kind: 'page', id: state.site.homePageId };
  let r = applyOperations(state, [
    { type: 'asset.add', asset: image('a_tide') },
    { type: 'asset.add', asset: image('a_mussels') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  r = applyOperations(r.state, [
    { type: 'node.insert', owner, parentId: r.results.at(-1)!.nodeId as string, slot: 'content', primitive: 'image' }
  ]);
  const nodeId = r.results[0].nodeId as string;
  const body: RichText = [
    { type: 'p', spans: [{ text: 'Out on the shelf at dawn.' }] },
    { type: 'image', assetId: 'a_mussels', alt: '' }
  ];
  return {
    state: applyOperations(r.state, [
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: '' } },
      { type: 'collection.create', collectionId: 'posts', name: 'Posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_dawn', title: 'Dawn', body }
    ]).state,
    owner,
    nodeId
  };
}

const missing = (s: ProjectState) => validateState(s).filter((d) => d.code === 'ALT_MISSING');
const written = (s: ProjectState, d: Diagnostic, words: string) => {
  const f = diagnosticAltField(s, d)!;
  const plan = planAltText(s, f, words);
  expect(plan.error).toBeUndefined();
  return applyOperations(s, plan.operations).state;
};

describe('the image a row about missing alt text is about (#4270)', () => {
  it('finds the field a placement’s warning names, and one edit clears the warning', () => {
    const { state, owner, nodeId } = site();
    const d = missing(state).find((x) => x.nodeId === nodeId)!;
    expect(d.at).toEqual({ prop: 'image' });
    const f = diagnosticAltField(state, d)!;
    expect(f.destination).toMatchObject({ kind: 'prop', owner, nodeId, prop: 'image', control: 'alt' });
    expect(f.alt?.image?.assetId).toBe('a_tide');
    expect(altFieldHeld(state, f)).toBeUndefined();
    const after = written(state, d, 'Rock pools at low tide');
    expect(missing(after).some((x) => x.nodeId === nodeId)).toBe(false);
    expect(after.pages[owner.id].nodes[nodeId]).toMatchObject({ image: { assetId: 'a_tide', alt: 'Rock pools at low tide' } });
  });

  it('finds a picture in a post’s text by its number, and one edit clears its warning', () => {
    const { state } = site();
    const d = missing(state).find((x) => x.owner?.kind === 'entry')!;
    expect(d.site).toBe('body|alt|1');
    const f = diagnosticAltField(state, d)!;
    expect(f.entry).toMatchObject({ collectionId: 'posts', entryId: 'en_dawn', field: 'pictureAlt' });
    expect(f.alt?.image?.assetId).toBe('a_mussels');
    const after = written(state, d, 'Mussels packed on a dark rock');
    expect(missing(after).some((x) => x.owner?.kind === 'entry')).toBe(false);
  });

  it('finds no field for a warning that names none, which names its image instead', () => {
    const { state, owner, nodeId } = site();
    const card: Diagnostic = {
      severity: 'warning',
      code: 'ALT_MISSING',
      message: 'Home: the “Kitchens” card shows its page’s sharing image, which has no alt text.',
      owner,
      nodeId,
      assetId: 'a_tide'
    };
    expect(diagnosticAltField(state, card)).toBeNull();
    // Nor for a warning of another kind.
    expect(diagnosticAltField(state, { ...missing(state).find((x) => x.nodeId === nodeId)!, code: 'IMAGE_UNFILLED' })).toBeNull();
  });

  it('says why a locked element’s or a synced post’s alt text can’t be changed', () => {
    const { state, owner, nodeId } = site();
    const locked = applyOperations(state, [{ type: 'node.setLocked', owner, nodeId, locked: true }]).state;
    const d = missing(locked).find((x) => x.nodeId === nodeId)!;
    expect(altFieldHeld(locked, diagnosticAltField(locked, d)!)).toMatch(/locked/);
    const synced = structuredClone(state);
    (synced.collections.posts.settings as { sourceId?: string }).sourceId = 'src_feed';
    const p = missing(synced).find((x) => x.owner?.kind === 'entry')!;
    expect(altFieldHeld(synced, diagnosticAltField(synced, p)!)).toMatch(/synced/);
  });

  it('finds the uses a replacement left to check by their place', () => {
    const { state, owner, nodeId } = site();
    const placed: AltReview = { owner, nodeId, path: ['image'], reason: 'missing', alt: '' };
    expect(reviewAltField(state, placed)?.alt?.image?.assetId).toBe('a_tide');
    const inText: AltReview = { collectionId: 'posts', entryId: 'en_dawn', path: ['body', 1], reason: 'missing', alt: '' };
    expect(reviewAltField(state, inText)?.entry).toMatchObject({ entryId: 'en_dawn', field: 'pictureAlt' });
    // A component's starting image is no field of a page.
    expect(reviewAltField(state, { definitionId: 'x', path: ['image'], reason: 'missing', alt: '' })).toBeNull();
  });
});
