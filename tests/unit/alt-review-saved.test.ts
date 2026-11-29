/**
 * Alt text checks saved with a project's workspace (#1864): which are offered again as it opens, and how the checks of
 * several replacements of one image read together in its details.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import type { HistoryInfo } from '@shared/api';
import type { AltReview, AssetRecord, OwnerRef, ProjectState } from '@shared/types';
import { readAltReviews } from '../../src/renderer/src/lib/alt-review-saved';
import { altNotes } from '../../src/renderer/src/lib/alt-review';

const OWN = 'The shelf at low water';
const image = (id: string, altSuggestion: string): AssetRecord => ({ id, name: id, file: `static/assets/${id}.jpg`, mime: 'image/jpeg', bytes: 10, hash: id, kind: 'image', createdAt: '2026-01-01T00:00:00.000Z', altSuggestion });

/** The tide photo on Home with words of its own, replaced everywhere by the mussels. */
function replaced() {
  const blank = createStarterState('blank', 'Coast', false);
  const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
  let r = applyOperations(blank, [{ type: 'asset.add', asset: image('a_tide', 'Low tide') }, { type: 'asset.add', asset: image('a_mussels', 'Mussels') }, { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }]);
  r = applyOperations(r.state, [{ type: 'node.insert', owner, parentId: r.results.at(-1)!.nodeId as string, slot: 'content', primitive: 'image' }]);
  const nodeId = r.results[0].nodeId as string;
  const before = applyOperations(r.state, [{ type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: OWN } }]).state;
  const after = applyOperations(before, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_mussels' }]);
  return { before, after: after.state, review: after.results[0].altReview as AltReview[], owner, nodeId };
}

const history = (entries: Array<[string, boolean]> = []): HistoryInfo => ({ canUndo: false, canRedo: false, entries: entries.map(([id, applied]) => ({ id, label: id, source: 'user', time: '', revision: 1, applied })) });
const snap = (state: ProjectState, h = history()) => ({ state, revision: 1, history: h });

describe('alt text checks read back as a project opens', () => {
  it('keeps one with a use still to check, and one undone for Redo', () => {
    const { before, after, review } = replaced();
    const saved = [{ entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review }];
    expect(readAltReviews(snap(after, history([['e1', true]])), saved)).toEqual(saved);
    // History has let the step go: the replacement stands.
    expect(readAltReviews(snap(after), saved)).toEqual(saved);
    expect(readAltReviews(snap(before, history([['e1', false]])), saved)).toEqual(saved);
  });

  it('lets go of one with nothing left to check, and one neither of whose images is left', () => {
    const { after, review, owner, nodeId } = replaced();
    const saved = [{ entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review }];
    const described = applyOperations(after, [{ type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: 'Mussels on the shelf' } }]).state;
    expect(readAltReviews(snap(described), saved)).toEqual([]);
    const decorative = applyOperations(after, [{ type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: OWN, decorative: true } }]).state;
    expect(readAltReviews(snap(decorative), saved)).toEqual([]);
    const gone = applyOperations(after, [{ type: 'node.remove', owner, nodeId }, { type: 'asset.remove', assetId: 'a_tide' }, { type: 'asset.remove', assetId: 'a_mussels' }]).state;
    expect(readAltReviews(snap(gone, history([['e1', false]])), saved)).toEqual([]);
  });

  it('leaves out what is not a check', () => {
    const { after, review } = replaced();
    const good = { entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review };
    expect(readAltReviews(snap(after), 'nonsense')).toEqual([]);
    expect(readAltReviews(snap(after), [null, 3, { entryId: 1 }, { ...good, review: 'x' }, { ...good, entryId: 'e2', review: [{ path: 'image', reason: 'custom', alt: OWN }] }, good])).toEqual([good]);
  });
});

describe('the checks an image’s details show', () => {
  it('shows a check with the replaced image and its replacement, and none before its change arrives', () => {
    const { after, review } = replaced();
    const r = { entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review };
    expect(altNotes(snap(after), 'a_tide', [r]).map((n) => n.checks.map((c) => c.alt))).toEqual([[OWN]]);
    expect(altNotes(snap(after), 'a_mussels', [r])).toHaveLength(1);
    expect(altNotes(snap(after), 'a_mussels', [{ ...r, arrivesAt: 2 }])).toEqual([]);
    expect(altNotes(snap(after, history([['e1', false]])), 'a_mussels', [r])).toEqual([]);
  });

  it('lists a use a newer Locate file listed again with that one only, and with the older once the newer is undone', () => {
    const { after, review } = replaced();
    const older = { entryId: 'e1', assetId: 'a_mussels', withId: 'a_mussels', review };
    const newer = { entryId: 'e2', assetId: 'a_mussels', withId: 'a_mussels', review };
    expect(altNotes(snap(after), 'a_mussels', [older, newer]).map((n) => n.review.entryId)).toEqual(['e2']);
    expect(altNotes(snap(after, history([['e2', false]])), 'a_mussels', [older, newer]).map((n) => n.review.entryId)).toEqual(['e1']);
  });
});
