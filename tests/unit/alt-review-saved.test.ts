/**
 * Alt text checks saved with a project's workspace (#1864): which are offered again as it opens, and how the checks of
 * several replacements of one image read together in its details.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { HistoryInfo } from '@shared/api';
import type { AltReview, AssetRecord, OwnerRef, ProjectState } from '@shared/types';
import { readAltReviews, withoutAltReview } from '../../src/renderer/src/lib/alt-review-saved';
import { altNotes } from '../../src/renderer/src/lib/alt-review';

const OWN = 'The shelf at low water';
const image = (id: string, altSuggestion: string): AssetRecord => ({
  id,
  name: id,
  file: `static/assets/${id}.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  altSuggestion
});

/** The tide photo on Home with words of its own, replaced everywhere by the mussels. */
function replaced() {
  const blank = createStarterState('blank', 'Coast', false);
  const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
  let r = applyOperations(blank, [
    { type: 'asset.add', asset: image('a_tide', 'Low tide') },
    { type: 'asset.add', asset: image('a_mussels', 'Mussels') },
    { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
  ]);
  r = applyOperations(r.state, [
    { type: 'node.insert', owner, parentId: r.results.at(-1)!.nodeId as string, slot: 'content', primitive: 'image' }
  ]);
  const nodeId = r.results[0].nodeId as string;
  const before = applyOperations(r.state, [
    { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: OWN } }
  ]).state;
  const after = applyOperations(before, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_mussels' }]);
  return { before, after: after.state, review: after.results[0].altReview as AltReview[], owner, nodeId };
}

const history = (entries: Array<[string, boolean]> = []): HistoryInfo => ({
  canUndo: entries.some(([, applied]) => applied),
  canRedo: entries.some(([, applied]) => !applied),
  entries: entries.map(([id, applied]) => ({ id, label: id, source: 'user', time: '', revision: 1, applied }))
});
const snap = (state: ProjectState, h = history(), aiBusy = false) => ({ state, revision: 1, history: h, aiBusy });

/** The mussels photo given a new picture by Locate file, `hash` naming it. */
const relink = (state: ProjectState, hash: string) =>
  applyOperations(state, [
    {
      type: 'asset.relink',
      assetId: 'a_mussels',
      file: `static/assets/${hash}.png`,
      mime: 'image/png',
      bytes: 30,
      hash,
      width: 1200,
      height: 800
    }
  ]);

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
    const described = applyOperations(after, [
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: 'Mussels on the shelf' } }
    ]).state;
    expect(readAltReviews(snap(described), saved)).toEqual([]);
    const decorative = applyOperations(after, [
      { type: 'node.setContent', owner, nodeId, field: 'image', value: { assetId: 'a_mussels', alt: OWN, decorative: true } }
    ]).state;
    expect(readAltReviews(snap(decorative), saved)).toEqual([]);
    const gone = applyOperations(after, [
      { type: 'node.remove', owner, nodeId },
      { type: 'asset.remove', assetId: 'a_tide' },
      { type: 'asset.remove', assetId: 'a_mussels' }
    ]).state;
    expect(readAltReviews(snap(gone, history([['e1', false]])), saved)).toEqual([]);
  });

  it('leaves out what is not a check', () => {
    const { after, review } = replaced();
    const good = { entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review };
    expect(readAltReviews(snap(after), 'nonsense')).toEqual([]);
    expect(
      readAltReviews(snap(after), [
        null,
        3,
        { entryId: 1 },
        { ...good, review: 'x' },
        { ...good, entryId: 'e2', review: [{ path: 'image', reason: 'custom', alt: OWN }] },
        good
      ])
    ).toEqual([good]);
    // The same live place with a reason that is neither is left out, and the good one beside it kept.
    expect(readAltReviews(snap(after), [{ ...good, review: [{ ...review[0], reason: 'other' }, review[0]] }])).toEqual([good]);
  });

  it('lets nothing go while the AI works, since what its edits removed may come back when it stops', () => {
    const { after, review, owner, nodeId } = replaced();
    const saved = [{ entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review }];
    const removed = applyOperations(after, [{ type: 'node.remove', owner, nodeId }]).state;
    expect(readAltReviews(snap(removed, history([['e1', true]]), true), saved)).toEqual(saved);
    expect(readAltReviews(snap(removed, history([['e1', true]])), saved)).toEqual([]);
    // Its images removed too, as an AI run can before it is stopped.
    const emptied = applyOperations(removed, [
      { type: 'asset.remove', assetId: 'a_tide' },
      { type: 'asset.remove', assetId: 'a_mussels' }
    ]).state;
    expect(readAltReviews(snap(emptied, history([['e1', true]]), true), saved)).toEqual(saved);
    expect(readAltReviews(snap(emptied, history([['e1', true]])), saved)).toEqual([]);
  });

  it('keeps a Locate file check of a picture since replaced, hidden, for an Undo or Redo to bring back', () => {
    const { after } = replaced();
    const first = relink(after, 'pool');
    const second = relink(first.state, 'kelp');
    const saved = [
      { entryId: 'e1', assetId: 'a_mussels', withId: 'a_mussels', review: first.results[0].altReview as AltReview[], picture: 'pool' }
    ];
    expect(readAltReviews(snap(first.state, history([['e1', true]])), saved)).toEqual(saved);
    // A later Locate file gave it another picture: the first can come back only through Undo.
    expect(
      readAltReviews(
        snap(
          second.state,
          history([
            ['e1', true],
            ['e2', true]
          ])
        ),
        saved
      )
    ).toEqual(saved);
    // History has let go of its step but kept the later one, whose Undo puts this picture back.
    expect(readAltReviews(snap(second.state, history([['e2', true]])), saved)).toEqual(saved);
    // Undone, and its Redo discarded by a later edit: kept, and shown only if the same picture comes back.
    expect(readAltReviews(snap(after), saved)).toEqual(saved);
    expect(altNotes(snap(after), 'a_mussels', saved)).toEqual([]);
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

  it('shows a Locate file check only while its picture is the image’s file: not after Done on a newer one, nor once undone', () => {
    const { after } = replaced();
    const first = relink(after, 'pool');
    const second = relink(first.state, 'kelp');
    const older = {
      entryId: 'e1',
      assetId: 'a_mussels',
      withId: 'a_mussels',
      review: first.results[0].altReview as AltReview[],
      picture: 'pool'
    };
    const newer = {
      entryId: 'e2',
      assetId: 'a_mussels',
      withId: 'a_mussels',
      review: second.results[0].altReview as AltReview[],
      picture: 'kelp'
    };
    const ids = (s: ProjectState, h: HistoryInfo, reviews: (typeof older)[]) =>
      altNotes(snap(s, h), 'a_mussels', reviews).map((n) => n.review.entryId);
    expect(
      ids(
        second.state,
        history([
          ['e1', true],
          ['e2', true]
        ]),
        [older, newer]
      )
    ).toEqual(['e2']);
    // Done with the newer: the older is of a picture no longer shown.
    expect(
      ids(
        second.state,
        history([
          ['e1', true],
          ['e2', true]
        ]),
        [older]
      )
    ).toEqual([]);
    // The newer undone: the older picture is back, and so is its check.
    expect(
      ids(
        first.state,
        history([
          ['e1', true],
          ['e2', false]
        ]),
        [older, newer]
      )
    ).toEqual(['e1']);
    // Both undone, and their Redo discarded: the uses still match the image and its words, but neither picture shows.
    expect(ids(after, history(), [older, newer])).toEqual([]);
  });

  it('ends, with Done on a Locate file check, an older check of the same picture, and nothing else', () => {
    const r = (entryId: string, withId: string, picture?: string) => ({
      entryId,
      assetId: withId,
      withId,
      review: [],
      ...(picture ? { picture } : {})
    });
    const reviews = [
      r('e1', 'a_mussels', 'pool'),
      r('e2', 'a_mussels', 'kelp'),
      r('e3', 'a_tide', 'pool'),
      r('e4', 'a_mussels'),
      r('e5', 'a_mussels', 'pool')
    ];
    expect(withoutAltReview(reviews, 'e5').map((x) => x.entryId)).toEqual(['e2', 'e3', 'e4']);
    expect(withoutAltReview(reviews, 'e4').map((x) => x.entryId)).toEqual(['e1', 'e2', 'e3', 'e5']);
    expect(withoutAltReview(reviews, 'e9')).toEqual(reviews);
  });

  it('lists a use two checks of the same picture both list with the newer only', () => {
    const { after } = replaced();
    const first = relink(after, 'pool');
    const review = first.results[0].altReview as AltReview[];
    const reviews = [
      { entryId: 'e1', assetId: 'a_mussels', withId: 'a_mussels', review, picture: 'pool' },
      { entryId: 'e2', assetId: 'a_mussels', withId: 'a_mussels', review, picture: 'pool' }
    ];
    expect(altNotes(snap(first.state), 'a_mussels', reviews).map((n) => n.review.entryId)).toEqual(['e2']);
  });

  it('shows the checks of two replacements from one image, newest first, each with its replacement', () => {
    const blank = createStarterState('blank', 'Coast', false);
    const owner: OwnerRef = { kind: 'page', id: blank.site.homePageId };
    let r = applyOperations(blank, [
      { type: 'asset.add', asset: image('a_tide', 'Low tide') },
      { type: 'asset.add', asset: image('a_mussels', 'Mussels') },
      { type: 'asset.add', asset: image('a_kelp', 'Kelp') },
      { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' }
    ]);
    const section = r.results.at(-1)!.nodeId as string;
    r = applyOperations(r.state, [
      { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' },
      { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'image' }
    ]);
    const [one, two] = r.results.map((x) => x.nodeId as string);
    const state = applyOperations(r.state, [
      { type: 'node.setContent', owner, nodeId: one, field: 'image', value: { assetId: 'a_tide', alt: 'One' } },
      { type: 'node.setContent', owner, nodeId: two, field: 'image', value: { assetId: 'a_tide', alt: 'Two' } }
    ]).state;
    const target = (nodeId: string) => ({ kind: 'node' as const, owner, nodeId, path: ['image'] });
    const a = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_mussels', uses: [target(one)] }]);
    const b = applyOperations(a.state, [{ type: 'asset.replace', assetId: 'a_tide', withAssetId: 'a_kelp', uses: [target(two)] }]);
    const reviews = [
      { entryId: 'e1', assetId: 'a_tide', withId: 'a_mussels', review: a.results[0].altReview as AltReview[] },
      { entryId: 'e2', assetId: 'a_tide', withId: 'a_kelp', review: b.results[0].altReview as AltReview[] }
    ];
    const alts = (id: string) => altNotes(snap(b.state), id, reviews).map((n) => n.checks.map((c) => c.alt));
    expect(alts('a_tide')).toEqual([['Two'], ['One']]);
    expect(alts('a_mussels')).toEqual([['One']]);
    expect(alts('a_kelp')).toEqual([['Two']]);
  });
});
