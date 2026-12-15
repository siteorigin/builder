/**
 * The Content workspace's own list of a collection's entries, shown in the writer's place while none is open
 * (lib/entry-list, panels/EntryList): its find and status filter, its order, and what it says.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { starterCollectionOps } from '@shared/content';
import {
  emptyCollectionNote,
  emptyCollectionTitle,
  emptyNeedsFields,
  NO_FIELDS_NOTE,
  entryListAnnouncement,
  entryListCountLine,
  entryListNoMatch,
  entryListSort,
  entryListView,
  firstEntryLabel
} from '../../src/renderer/src/lib/entry-list';

const run = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;

function site() {
  const s = createStarterState('business', 'Riverside Studio', false);
  return run(s, [
    ...starterCollectionOps(s, 'team')!.ops,
    {
      type: 'entry.create',
      collectionId: 'team',
      entryId: 'en_ana',
      title: 'Ana Ruiz',
      draft: false,
      values: { role: 'Associate Director' }
    },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_ben', title: 'Ben Okafor', draft: false, values: { role: 'Potter' } },
    { type: 'entry.create', collectionId: 'team', entryId: 'en_cleo', title: 'Cleo Tane', draft: true, values: { role: 'Studio Manager' } },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_old',
      title: 'Winter hours',
      publishedAt: '2026-06-01',
      draft: false,
      excerpt: 'Closing early in July.'
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_new',
      title: 'Spring open studio',
      publishedAt: '2026-11-02',
      draft: false
    },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_draft', title: 'A new kiln', publishedAt: '2026-11-20', draft: true }
  ]);
}

const ids = (v: { rows: Array<{ id: string }> }) => v.rows.map((r) => r.id);

describe('the collection entry list (Content’s main pane)', () => {
  it('shows only the entries filed under every chosen term, one of each grouping (#6199)', () => {
    let s = createStarterState('business', 'Riverside Studio', false);
    s = run(s, [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_a', title: 'Harbour cottage', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_b', title: 'Bay flat', draft: false },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_c', title: 'Hill house', draft: false }
    ] as EditOperation[]);
    const posts = s.collections.posts;
    posts.entries.en_a.terms = { categories: ['kalk-bay'], tags: ['garden'] };
    posts.entries.en_b.terms = { categories: ['kalk-bay'], tags: ['garage'] };
    posts.entries.en_c.terms = { categories: ['muizenberg'], tags: ['garden'] };
    const kalkBay = { taxonomyId: 'categories', termId: 'kalk-bay' };
    const garden = { taxonomyId: 'tags', termId: 'garden' };
    const listed = (groupings: Array<{ taxonomyId: string; termId: string }>) =>
      ids(entryListView(posts, '', 'all', s.collections, {}, groupings, 'title'));
    expect(listed([kalkBay, garden])).toEqual(['en_a']);
    expect(listed([garden])).toEqual(['en_a', 'en_c']);
    expect(ids(entryListView(posts, '', 'drafts', s.collections, {}, [garden]))).toEqual([]);
    const both = entryListView(posts, 'house', 'all', s.collections, {}, [kalkBay, garden]);
    expect(both.rows).toEqual([]);
    expect(both.found).toBe(1);
    expect(both.filtered).toBe(true);
  });

  it('lists a record collection in its own order and an article collection newest first', () => {
    const s = site();
    expect(entryListSort(s.collections.team)).toBe('order');
    expect(entryListSort(s.collections.posts)).toBe('newest');
    expect(ids(entryListView(s.collections.team, '', 'all', s.collections))).toEqual(['en_ana', 'en_ben', 'en_cleo']);
    expect(ids(entryListView(s.collections.posts, '', 'all', s.collections))).toEqual(['en_draft', 'en_new', 'en_old']);
    // An editorial order chosen for each: the records follow it, the articles still read newest first.
    const ordered = (c: ProjectState['collections'][string], entryOrder: string[]) => ({ ...c, settings: { ...c.settings, entryOrder } });
    expect(ids(entryListView(ordered(s.collections.team, ['en_cleo', 'en_ana', 'en_ben']), '', 'all', s.collections))).toEqual([
      'en_cleo',
      'en_ana',
      'en_ben'
    ]);
    expect(ids(entryListView(ordered(s.collections.posts, ['en_old', 'en_draft', 'en_new']), '', 'all', s.collections))).toEqual([
      'en_draft',
      'en_new',
      'en_old'
    ]);
  });

  it('finds entries by title, ignoring case and accents, and by their address, excerpt and fields', () => {
    const s = site();
    const team = (q: string) => ids(entryListView(s.collections.team, q, 'all', s.collections));
    expect(team('RUIZ')).toEqual(['en_ana']);
    // Words anywhere in a fact count too: "Manager" holds "ana".
    expect(team('ana')).toEqual(['en_ana', 'en_cleo']);
    expect(team('  CLÉO ')).toEqual(['en_cleo']);
    // A field's value: what a record is, not only its name.
    const potter = entryListView(s.collections.team, 'potter', 'all', s.collections);
    expect(ids(potter)).toEqual(['en_ben']);
    expect(potter.rows[0]).toMatchObject({ matched: 'values', matchedLabel: 'Role' });
    // The address (slug), and an article's excerpt.
    expect(team('ben-okafor')).toEqual(['en_ben']);
    expect(ids(entryListView(s.collections.posts, 'closing early', 'all', s.collections))).toEqual(['en_old']);
    expect(team('nobody here')).toEqual([]);
  });

  it('narrows to published entries or drafts, with counts of what the find leaves', () => {
    const s = site();
    const all = entryListView(s.collections.team, '', 'all', s.collections);
    expect(all.totals).toEqual({ all: 3, published: 2, scheduled: 0, drafts: 1 });
    expect(all.counts).toEqual(all.totals);
    expect(all.showStatus).toBe(true);
    expect(all.filtered).toBe(false);
    expect(ids(entryListView(s.collections.team, '', 'published', s.collections))).toEqual(['en_ana', 'en_ben']);
    const drafts = entryListView(s.collections.team, '', 'drafts', s.collections);
    expect(ids(drafts)).toEqual(['en_cleo']);
    expect(drafts.filtered).toBe(true);
    // A find and a filter together: each filter counts only what the find leaves, the totals stay the collection's.
    const found = entryListView(s.collections.team, 'o', 'drafts', s.collections);
    expect(found.counts).toEqual({ all: 3, published: 2, scheduled: 0, drafts: 1 });
    const okafor = entryListView(s.collections.team, 'okafor', 'drafts', s.collections);
    expect(okafor.rows).toEqual([]);
    expect(okafor.counts).toEqual({ all: 1, published: 1, scheduled: 0, drafts: 0 });
    expect(okafor.totals).toEqual({ all: 3, published: 2, scheduled: 0, drafts: 1 });
    // A find alone narrows the list: the filter stays offered by the collection's drafts, not the ones found.
    const okaforAll = entryListView(s.collections.team, 'okafor', 'all', s.collections);
    expect(okaforAll).toMatchObject({ filtered: true, showStatus: true });
    expect(ids(okaforAll)).toEqual(['en_ben']);
    // "ana" finds Ana and Cleo (a Studio Manager); Drafts keeps Cleo, counting both found.
    const anaDrafts = entryListView(s.collections.team, 'ana', 'drafts', s.collections);
    expect(ids(anaDrafts)).toEqual(['en_cleo']);
    expect(anaDrafts.counts).toEqual({ all: 2, published: 1, scheduled: 0, drafts: 1 });
  });

  it('offers the status filter only to a collection with drafts, or while one is chosen', () => {
    const s = run(site(), [{ type: 'entry.update', collectionId: 'team', entryId: 'en_cleo', draft: false }]);
    expect(entryListView(s.collections.team, '', 'all', s.collections).showStatus).toBe(false);
    // Kept while chosen, so the way back to All never disappears under the author.
    expect(entryListView(s.collections.team, '', 'drafts', s.collections).showStatus).toBe(true);
  });

  it('says how many entries and drafts a collection holds, by its own noun', () => {
    const s = site();
    expect(entryListCountLine(s.collections.team, { all: 3, published: 2, scheduled: 0, drafts: 1 })).toBe(
      '3 team members, including 1 draft'
    );
    expect(entryListCountLine(s.collections.team, { all: 5, published: 2, scheduled: 0, drafts: 3 })).toBe(
      '5 team members, including 3 drafts'
    );
    expect(entryListCountLine(s.collections.team, { all: 1, published: 1, scheduled: 0, drafts: 0 })).toBe('1 team member');
    expect(entryListCountLine(s.collections.posts, { all: 2, published: 0, scheduled: 0, drafts: 2 })).toBe('2 posts, all drafts');
    expect(entryListCountLine(s.collections.posts, { all: 1, published: 0, scheduled: 0, drafts: 1 })).toBe('1 post, a draft');
    expect(entryListCountLine(s.collections.posts, { all: 0, published: 0, scheduled: 0, drafts: 0 })).toBe('0 posts');
  });

  it('says what a find or filter that leaves nothing asked for, and offers the way back that keeps the rest', () => {
    const s = site();
    const none = { all: 0, published: 0, scheduled: 0, drafts: 0 };
    // Nothing anywhere: the find goes, the filter stays.
    expect(entryListNoMatch(s.collections.team, ' zed ', 'all', none)).toEqual({
      text: 'No team members match “zed”.',
      action: { label: 'Clear find', to: 'unfind' }
    });
    expect(entryListNoMatch(s.collections.team, 'zed', 'drafts', none)).toEqual({
      text: 'No team members match “zed”.',
      action: { label: 'Clear find', to: 'unfind' }
    });
    // Matches under another status: they are shown, the find stays.
    expect(entryListNoMatch(s.collections.team, 'okafor', 'drafts', { all: 1, published: 1, scheduled: 0, drafts: 0 })).toEqual({
      text: 'No draft team members match “okafor”, but 1 ready team member does.',
      action: { label: 'Show all matches', to: 'all' }
    });
    expect(entryListNoMatch(s.collections.team, 'ana', 'published', { all: 2, published: 0, scheduled: 0, drafts: 2 }).text).toBe(
      'No ready team members match “ana”, but 2 draft team members do.'
    );
    // A filter alone: the whole collection.
    expect(entryListNoMatch(s.collections.posts, '', 'published', none)).toEqual({
      text: 'No ready posts yet.',
      action: { label: 'Show all posts', to: 'all' }
    });
  });

  it('announces what a find or filter shows, and the whole list once neither narrows it', () => {
    const s = site();
    const team = s.collections.team;
    const none = { all: 0, published: 0, scheduled: 0, drafts: 0 };
    expect(entryListAnnouncement(team, '', 'all', none, 3, 3, false)).toBe('');
    expect(entryListAnnouncement(team, 'arch', 'all', none, 3, 7, true)).toBe('3 team members match “arch”');
    expect(entryListAnnouncement(team, 'arch', 'drafts', none, 1, 7, true)).toBe('1 draft team member matches “arch”');
    expect(entryListAnnouncement(team, '', 'published', none, 5, 7, true)).toBe('5 ready team members');
    expect(entryListAnnouncement(team, 'zebra', 'all', none, 0, 7, true)).toBe('No team members match “zebra”.');
    // Matches under another status are said, as the no-match block says them: never a find that failed.
    expect(entryListAnnouncement(team, 'okafor', 'drafts', { all: 1, published: 1, scheduled: 0, drafts: 0 }, 0, 7, true)).toBe(
      'No draft team members match “okafor”, but 1 ready team member does.'
    );
    // Cleared: said, so a list put back is never silent.
    expect(entryListAnnouncement(team, '', 'all', none, 7, 7, true)).toBe('All 7 team members shown');
    expect(entryListAnnouncement(team, '', 'all', none, 1, 1, true)).toBe('The 1 team member shown');
  });

  it('says how an empty collection starts, and never offers a synced one’s first entry', () => {
    const s = run(site(), [{ type: 'collection.create', collectionId: 'faqs', name: 'FAQs', singularName: 'FAQ', kind: 'structured' }]);
    expect(emptyCollectionTitle(s.collections.faqs)).toBe('No FAQs yet');
    expect(firstEntryLabel(s.collections.faqs)).toBe('Add the first FAQ');
    expect(firstEntryLabel(s.collections.posts)).toBe('Write the first post');
    // No fields yet: its entries are made of them, so the note says so (#4129); with one, the button says it all.
    expect(emptyCollectionNote(s.collections.faqs)).toBe(NO_FIELDS_NOTE);
    expect(emptyNeedsFields(s.collections.faqs, true, false)).toBe(true);
    // A guest can't open Collection settings, so is never sent there.
    expect(emptyCollectionNote(s.collections.faqs, true, false, undefined, false)).toBeNull();
    expect(emptyNeedsFields(s.collections.faqs, false, false)).toBe(false);
    expect(emptyNeedsFields(s.collections.faqs, true, true)).toBe(false);
    expect(emptyNeedsFields(s.collections.posts, true, false)).toBe(false);
    const withField = {
      ...s.collections.faqs,
      settings: { ...s.collections.faqs.settings, fields: { answer: { label: 'Answer', kind: 'text' } } }
    } as unknown as typeof s.collections.faqs;
    expect(emptyNeedsFields(withField, true, false)).toBe(false);
    expect(emptyCollectionNote(withField)).toBeNull();
    expect(emptyCollectionNote(s.collections.faqs, false)).toBe('FAQs show here once they are added.');
    const synced = { ...s.collections.faqs, settings: { ...s.collections.faqs.settings, sourceId: 'src_1' } };
    expect(emptyCollectionNote(synced)).toBe('These FAQs come from an outside source, and show here once it syncs.');
    // Synced wins over whether this person could add one.
    expect(emptyCollectionNote(synced, false)).toBe('These FAQs come from an outside source, and show here once it syncs.');
    // Connected to a source whose first sync hasn't come in: named, when it is known.
    expect(emptyCollectionNote(s.collections.faqs, true, true)).toBe(
      'These FAQs come from an outside source, and show here once it syncs.'
    );
    expect(emptyCollectionNote(s.collections.faqs, true, true, 'Help desk feed')).toBe(
      'FAQs come in from Help desk feed with its first sync.'
    );
  });
});
