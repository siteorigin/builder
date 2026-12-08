/**
 * The image a Project health warning or an alt text check row is about (#4270): a warning that names its field finds
 * that image's alt text field, which one edit describes and the warning then clears; one that names no field (a card
 * showing its page's sharing image) finds none and names its image instead; a picture in a post's text is found by its
 * number; a use a replacement left to check is found by its path; and a field that can't be changed says why.
 */
import { describe, expect, it, vi } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import { planAltText } from '@shared/find-content';
import type { AltReview, AssetRecord, OwnerRef, ProjectState, RichText } from '@shared/types';
import type { Diagnostic } from '@shared/api';
import {
  altFieldHeld,
  diagnosticAltField,
  planRowAlt,
  reviewAltField,
  reviewAltHeld,
  rowPictureWords
} from '../../src/renderer/src/lib/alt-targets';

/** Content mode's checks as the project runs them, counted, and refusing with `refuse` when set. */
const checked = vi.hoisted(() => ({ planned: 0, ops: [] as Array<{ type: string }>, refuse: undefined as string | undefined }));
vi.mock('@pipeline/content-mode', async (actual) => {
  const real = await actual<typeof import('@pipeline/content-mode')>();
  return {
    ...real,
    contentModeRefusal: (...args: Parameters<typeof real.contentModeRefusal>) => {
      checked.planned++;
      return real.contentModeRefusal(...args);
    },
    contentModeChecker: (state: Parameters<typeof real.contentModeChecker>[0]) => {
      const check = real.contentModeChecker(state);
      return (op: Parameters<ReturnType<typeof real.contentModeChecker>>[0]) => {
        checked.ops.push(op);
        return checked.refuse ?? check(op);
      };
    }
  };
});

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

  it('finds the second picture of a post’s text, not the first', () => {
    const { state } = site();
    const two = applyOperations(state, [
      {
        type: 'entry.update',
        collectionId: 'posts',
        entryId: 'en_dawn',
        body: [
          { type: 'image', assetId: 'a_tide', alt: '' },
          { type: 'p', spans: [{ text: 'Out on the shelf at dawn.' }] },
          { type: 'image', assetId: 'a_mussels', alt: '' }
        ]
      }
    ]).state;
    const d = missing(two).find((x) => x.site === 'body|alt|2')!;
    expect(diagnosticAltField(two, d)?.alt?.image?.assetId).toBe('a_mussels');
    const after = written(two, d, 'Mussels packed on a dark rock');
    expect(after.collections.posts.entries.en_dawn.body).toMatchObject([
      { type: 'image', assetId: 'a_tide', alt: '' },
      {},
      { type: 'image', assetId: 'a_mussels', alt: 'Mussels packed on a dark rock' }
    ]);
    const second: AltReview = { collectionId: 'posts', entryId: 'en_dawn', path: ['body', 2], reason: 'missing', alt: '' };
    expect(reviewAltField(two, second)?.alt?.image?.assetId).toBe('a_mussels');
  });

  it('writes a gallery photo’s alt text by its row, leaving the other photos as they are', () => {
    const { state } = site();
    const s = applyOperations(state, [
      { type: 'collection.create', collectionId: 'trips', name: 'Trips', fields: { photos: { type: 'gallery', label: 'Photos' } } },
      {
        type: 'entry.create',
        collectionId: 'trips',
        entryId: 'en_shore',
        title: 'Shore',
        values: {
          photos: [
            { id: 'g1', image: { assetId: 'a_tide', alt: '' }, caption: 'The shelf at dawn' },
            { id: 'g2', image: { assetId: 'a_mussels', alt: '' }, caption: 'Mussels by the steps' }
          ]
        }
      }
    ]).state;
    const use: AltReview = {
      collectionId: 'trips',
      entryId: 'en_shore',
      path: ['values', 'photos', 'g2', 'image'],
      reason: 'missing',
      alt: ''
    };
    const f = reviewAltField(s, use)!;
    expect(f.alt).toMatchObject({ item: 'g2', image: { assetId: 'a_mussels' } });
    expect(altFieldHeld(s, f)).toBeUndefined();
    // Described with its own caption, not its neighbour's.
    expect(rowPictureWords(s, f)).toBe('Mussels by the steps');
    const plan = planRowAlt(s, f, 'Mussels packed on a dark rock');
    expect(plan.error).toBeUndefined();
    const after = applyOperations(s, plan.operations).state;
    expect(after.collections.trips.entries.en_shore.values.photos).toMatchObject([
      { id: 'g1', image: { assetId: 'a_tide', alt: '' }, caption: 'The shelf at dawn' },
      { id: 'g2', image: { assetId: 'a_mussels', alt: 'Mussels packed on a dark rock' }, caption: 'Mussels by the steps' }
    ]);
  });

  it('finds a list row’s picture by its row and cell, and describes it with the row’s words but not its links', () => {
    const { state } = site();
    const s = applyOperations(state, [
      {
        type: 'collection.create',
        collectionId: 'walks',
        name: 'Walks',
        fields: {
          stops: {
            type: 'list',
            label: 'Stops',
            itemLabel: 'Stop',
            fields: {
              photo: { type: 'image', label: 'Photo' },
              note: { type: 'string', label: 'Note' },
              more: { type: 'string', label: 'More' }
            },
            default: []
          }
        }
      },
      {
        type: 'entry.create',
        collectionId: 'walks',
        entryId: 'en_coast',
        title: 'Coast path',
        values: {
          stops: [
            { id: 's1', photo: { assetId: 'a_tide', alt: '' }, note: 'The shelf', more: '' },
            { id: 's2', photo: { assetId: 'a_mussels', alt: '' }, note: 'The harbour steps', more: 'https://example.com/steps' }
          ]
        }
      }
    ]).state;
    const d = missing(s).find((x) => x.site === 'values|stops|s2|photo|alt')!;
    const f = diagnosticAltField(s, d)!;
    expect(f.alt).toMatchObject({ item: 's2|photo', image: { assetId: 'a_mussels' } });
    expect(rowPictureWords(s, f)).toBe('The harbour steps');
    const after = applyOperations(s, planRowAlt(s, f, 'Steps down to the harbour').operations).state;
    expect(after.collections.walks.entries.en_coast.values.stops).toMatchObject([
      { id: 's1', photo: { alt: '' } },
      { id: 's2', photo: { assetId: 'a_mussels', alt: 'Steps down to the harbour' }, note: 'The harbour steps' }
    ]);
    expect(missing(after).some((x) => x.site === 'values|stops|s2|photo|alt')).toBe(false);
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
    // Locked itself, or inside a section that is.
    const section = Object.values(state.pages[owner.id].nodes).find((n) => n.kind === 'instance')!.id;
    for (const id of [nodeId, section]) {
      const locked = applyOperations(state, [{ type: 'node.setLocked', owner, nodeId: id, locked: true }]).state;
      const d = missing(locked).find((x) => x.nodeId === nodeId)!;
      expect(altFieldHeld(locked, diagnosticAltField(locked, d)!)).toMatch(/locked/);
    }
    const synced = structuredClone(state);
    (synced.collections.posts.settings as { sourceId?: string }).sourceId = 'src_feed';
    const p = missing(synced).find((x) => x.owner?.kind === 'entry')!;
    expect(altFieldHeld(synced, diagnosticAltField(synced, p)!)).toMatch(/synced/);
  });

  it('asks Content mode about an element image’s one edit as its row shows, without planning it, and never an entry’s', () => {
    const { state, nodeId } = site();
    const s = structuredClone(state);
    s.manifest.editingMode = 'content';
    const own = diagnosticAltField(
      s,
      missing(s).find((x) => x.nodeId === nodeId)!
    )!;
    const post = diagnosticAltField(
      s,
      missing(s).find((x) => x.owner?.kind === 'entry')!
    )!;
    checked.planned = 0;
    checked.ops = [];
    expect(altFieldHeld(s, own)).toBeUndefined();
    expect(altFieldHeld(s, post)).toBeUndefined();
    expect(checked.ops).toEqual([
      { type: 'node.setContent', owner: own.owner, nodeId, field: 'image', value: { assetId: 'a_tide', alt: 'Alt text' } }
    ]);
    expect(checked.planned).toBe(0);
    // A picture a component's design repeats from a list is written to the placement's list, and asked about there.
    checked.ops = [];
    const repeated = { ...own, source: { kind: 'prop' as const, prop: 'photos', itemId: 'p1', field: 'photo' }, defNodeId: 'd_img' };
    altFieldHeld(s, repeated);
    expect(checked.ops).toMatchObject([{ type: 'instance.setProp', nodeId, prop: 'photos', itemId: 'p1', field: 'photo' }]);
    expect(checked.planned).toBe(0);
    // What Content mode says of that edit is the row's reason.
    checked.refuse = 'That is part of the design.';
    try {
      expect(altFieldHeld(s, own)).toBe('That is part of the design.');
    } finally {
      checked.refuse = undefined;
    }
    expect(checked.planned).toBe(0);
  });

  it('finds the uses a replacement left to check by their place', () => {
    const { state, owner, nodeId } = site();
    const placed: AltReview = { owner, nodeId, path: ['image'], reason: 'missing', alt: '' };
    expect(reviewAltField(state, placed)?.alt?.image?.assetId).toBe('a_tide');
    const inText: AltReview = { collectionId: 'posts', entryId: 'en_dawn', path: ['body', 1], reason: 'missing', alt: '' };
    expect(reviewAltField(state, inText)?.entry).toMatchObject({ entryId: 'en_dawn', field: 'pictureAlt' });
    // A component's starting image is no field of a page: a project component's says where it is changed.
    const def = Object.values(state.components)[0];
    const start: AltReview = { definitionId: def.id, path: ['image'], reason: 'missing', alt: '' };
    expect(reviewAltField(state, start)).toBeNull();
    const own = structuredClone(state);
    own.components[def.id].owner = 'project';
    expect(reviewAltHeld(own, start)).toMatch(/Component Studio/);
    expect(reviewAltHeld({ ...own, components: { ...own.components, [def.id]: { ...def, owner: 'theme' } } }, start)).toBeUndefined();
  });
});
