/**
 * A record's facts under its title in the Content list (#2869): the facts its card on the index shows (the
 * collection's `cardFields`, else its first few facts), so records that share a title are told apart. Articles keep
 * their date line and get none.
 */
import { describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { postSummaries } from '../../src/renderer/src/lib/posts';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;

/**
 * Tours in two languages, as the issue has them: the guide both share (an entry named), a choice, a line of text, a
 * number and a fourth fact, with a passage that is no fact.
 */
function tours(): ProjectState {
  return run(
    createStarterState('business', 'Riverside Studio', false),
    { type: 'collection.create', collectionId: 'guides', name: 'Guides', kind: 'structured', route: '/guides/' } as EditOperation,
    { type: 'entry.create', collectionId: 'guides', entryId: 'en_anaruiz', title: 'Ana Ruiz', draft: false } as EditOperation,
    {
      type: 'collection.create',
      collectionId: 'tours',
      name: 'Tour cards',
      kind: 'structured',
      route: '/tours/',
      fields: {
        notes: { type: 'string', label: 'Notes', default: '', multiline: true },
        guide: { type: 'reference', label: 'Guide', collection: 'guides', default: '' },
        locale: {
          type: 'enum',
          label: 'Language',
          default: 'en',
          options: [
            { value: 'en', label: 'English' },
            { value: 'fr', label: 'French' }
          ]
        },
        pairKey: { type: 'string', label: 'Pair', default: '' },
        durationMinutes: { type: 'number', label: 'Duration', default: 0 },
        meet: { type: 'string', label: 'Meeting point', default: '' }
      }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'tours',
      entryId: 'en_en',
      title: 'Old town walk',
      draft: false,
      values: { notes: 'Meet at the gate', guide: 'en_anaruiz', locale: 'en', pairKey: 'old-town', durationMinutes: 90, meet: 'The gate' }
    } as EditOperation,
    {
      type: 'entry.create',
      collectionId: 'tours',
      entryId: 'en_fr',
      title: 'Old town walk',
      values: { guide: 'en_anaruiz', locale: 'fr', pairKey: 'old-town', durationMinutes: 90 }
    } as EditOperation,
    { type: 'entry.create', collectionId: 'tours', entryId: 'en_bare', title: 'Bare' } as EditOperation
  );
}

const summary = (s: ProjectState, id: string) => postSummaries(s, s.collections.tours, [id]).get(id);

describe('a record’s summary line in the Content list (#2869)', () => {
  it('shows the first three facts a record holds, skipping a passage and the entries it names, and tells apart records that share a title', () => {
    const s = tours();
    expect(summary(s, 'en_en')).toEqual({ text: 'English · old-town · 90', spoken: 'Language: English, Pair: old-town, Duration: 90' });
    // A draft is summarized the same: its Draft badge is the row's, not the summary's.
    expect(summary(s, 'en_fr')?.text).toBe('French · old-town · 90');
  });

  it('shows the facts the collection chose for its cards, in the collection’s order, an entry named among them', () => {
    let s = run(tours(), { type: 'collection.update', collectionId: 'tours', cardFields: ['durationMinutes', 'locale'] } as EditOperation);
    expect(summary(s, 'en_en')).toEqual({ text: 'English · 90', spoken: 'Language: English, Duration: 90' });
    s = run(s, { type: 'collection.update', collectionId: 'tours', cardFields: ['meet', 'guide'] } as EditOperation);
    expect(summary(s, 'en_en')).toEqual({ text: 'Ana Ruiz · The gate', spoken: 'Guide: Ana Ruiz, Meeting point: The gate' });
    // One chosen fact it lacks leaves the other.
    expect(summary(s, 'en_fr')?.text).toBe('Ana Ruiz');
  });

  it('shows nothing for a record with no fact to show, nor for a chosen fact it lacks', () => {
    let s = tours();
    // Its choice falls to the default, which a card shows; the empty text and the zero it was left at are not.
    expect(summary(s, 'en_bare')?.text).toBe('English');
    s = run(s, { type: 'collection.update', collectionId: 'tours', cardFields: ['pairKey'] } as EditOperation);
    expect(summary(s, 'en_bare')).toBeUndefined();
    expect(postSummaries(s, s.collections.tours, ['en_bare', 'en_missing']).size).toBe(0);
  });

  it('shows none when the collection chose no facts for its cards, and shows a zero the record gives', () => {
    let s = run(tours(), { type: 'collection.update', collectionId: 'tours', cardFields: [] } as EditOperation);
    expect(postSummaries(s, s.collections.tours, ['en_en', 'en_fr', 'en_bare']).size).toBe(0);
    s = run(tours(), {
      type: 'entry.update',
      collectionId: 'tours',
      entryId: 'en_fr',
      values: { locale: 'fr', pairKey: '', durationMinutes: 0, meet: 'The gate' }
    } as EditOperation);
    expect(summary(s, 'en_fr')?.text).toBe('French · 0 · The gate');
  });

  it('gives an article none: it shows its date', () => {
    const s = run(tours(), { type: 'collection.update', collectionId: 'tours', kind: 'editorial' } as EditOperation);
    expect(postSummaries(s, s.collections.tours, ['en_en', 'en_fr']).size).toBe(0);
  });
});
