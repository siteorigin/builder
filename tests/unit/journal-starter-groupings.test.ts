/**
 * The Journal starter's blog (#4077) starts with Categories and Tags like the ready-made Posts blog, and its sample
 * posts are filed under terms that exist, so the site has working category and tag archives from the start.
 */
import { describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { archivePages } from '@shared/archives';
import { publishedState } from '@engine/published-state';

describe('the Journal starter’s groupings', () => {
  const state = createStarterState('journal', 'Harbor Studio', true);
  const journal = state.collections.journal;

  it('has Categories and Tags', () => {
    expect(Object.keys(journal.settings.taxonomies).sort()).toEqual(['categories', 'tags']);
  });

  it('files every sample post under a category and tags that exist', () => {
    const entries = Object.values(journal.entries);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.terms?.categories?.length).toBeGreaterThan(0);
      expect(entry.terms?.tags?.length).toBeGreaterThan(0);
      for (const [grouping, ids] of Object.entries(entry.terms ?? {}))
        for (const id of ids) expect(Object.keys(journal.settings.taxonomies[grouping].terms)).toContain(id);
    }
  });

  it('gives the site category and tag archive pages', () => {
    const taxonomies = new Set(
      archivePages(publishedState(state))
        .filter((p) => p.collectionId === 'journal')
        .flatMap((p) => (p.term ? [p.term.taxonomy] : []))
    );
    expect(taxonomies).toEqual(new Set(['categories', 'tags']));
  });
});
